"""Collect PR batches, publish results and persist scheduled Daily handoffs."""

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import quote

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from daily_pipeline.case_recommendation.selection import recommended_rows
from daily_pipeline.case_recommendation.source import collect_batch_pulls
from daily_pipeline.cases import CaseRecommendationSchedule, case_key
from daily_pipeline.cron import schedule_trigger
from daily_pipeline.harness_config import model_config
from daily_pipeline.trigger_config import TRIGGER_TASK
from infrastructure.clients.daily_pipeline_collection import (
    CollectionSourceError,
    DailyCollectionClient,
)
from infrastructure.core.github_credentials import daily_github_credential
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.daily_pipeline_case_recommendation import (
    DISPATCHING,
    WAITING,
    active_dispatch,
    current_recommendation,
    latest_batch,
    window_start_for,
)
from infrastructure.persistence.daily_pipeline_cases import (
    CASE_RECOMMENDATION_KEY,
    CASE_RECOMMENDATION_SCHEDULE_KEY,
    DailyCaseRepository,
)
from infrastructure.persistence.daily_pipeline_schedules import enabled_schedule
from infrastructure.persistence.daily_pipeline_settings import read_settings
from infrastructure.persistence.daily_pipeline_tracking import active_daily_failure_times
from infrastructure.persistence.models import DailyCaseRecommendationBatch as Batch
from infrastructure.persistence.models import DailyScheduledDispatch as Dispatch

logger = logging.getLogger(__name__)
ACTIVE_BATCH = ("queued", "running", "failed")
STALE_DISPATCH = timedelta(minutes=5)
RECOMMENDATION_WAIT_TIMEOUT = timedelta(minutes=30)
MAX_SCHEDULED_DISPATCH_DELAY = timedelta(minutes=60)
PRE_DAILY_SCAN_RETRY_SECONDS = 60
MANUAL_SCAN_TIMEOUT_SECONDS = 45


class RecommendationConflict(Exception):
    """An active Daily dispatch or changed configuration prevents a manual scan."""


def utcnow() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


async def scope_settings(db: AsyncSession) -> dict:
    return await read_settings(
        db, "repository", "source_branch", "nightly_config_path", "github_token",
        CASE_RECOMMENDATION_KEY, CASE_RECOMMENDATION_SCHEDULE_KEY,
    )


def pre_daily_slot(policy, cron, now: datetime) -> tuple[datetime | None, datetime | None]:
    if policy.strategy != "before_daily" or cron is None:
        return None, None
    next_run = schedule_trigger(*cron).get_next_fire_time(None, now.replace(tzinfo=UTC))
    if next_run is None:
        return None, None
    scheduled_at = next_run.astimezone(UTC).replace(tzinfo=None)
    scan_from = scheduled_at - timedelta(minutes=policy.leadMinutes)
    return scheduled_at, scan_from


def next_check(policy, cron, latest, now: datetime) -> tuple[bool, datetime | None]:
    if policy.strategy == "interval":
        return latest is None or (now - latest.checked_at).total_seconds() >= policy.intervalMinutes * 60, None
    scheduled_at, scan_from = pre_daily_slot(policy, cron, now)
    if scheduled_at is None or scan_from is None:
        return False, None
    # A scan (scheduled or manual) that already ran inside [scan_from, scheduled_at)
    # satisfies this pre-Daily slot, whereas an earlier manual scan must still be rechecked.
    already_checked = (
        latest is not None
        and latest.checked_at >= scan_from
        and (latest.planned_for == scheduled_at or latest.requested_manually)
    )
    return now >= scan_from and not already_checked, scheduled_at


@dataclass
class ScanRetry:
    scope: tuple | None = None
    attempted_at: datetime | None = None


async def scan_recommendations(retry: ScanRetry | None = None, *, manual: bool = False) -> dict | None:
    checked = utcnow()
    async with SessionLocal() as db:
        settings = await scope_settings(db)
        repository, branch = settings.get("repository"), settings.get("source_branch")
        path = settings.get("nightly_config_path")
        if not (repository and branch and path):
            if manual:
                raise ValueError("请先配置 Daily 仓库、分支和 Nightly 用例目录")
            return
        if not manual and settings.get(CASE_RECOMMENDATION_KEY) != "true":
            return
        if await active_dispatch(db, repository, branch):
            if manual:
                raise RecommendationConflict("Daily 已锁定本轮推荐批次，触发完成后可手动分析")
            return
        if manual and not (await model_config(db)).get("key"):
            raise ValueError("请先配置分析模型和 API Key")
        start = await window_start_for(db, repository, branch, checked)
        latest = await latest_batch(db, repository, branch, start)
        policy = CaseRecommendationSchedule.model_validate_json(settings.get(CASE_RECOMMENDATION_SCHEDULE_KEY) or "{}")
        schedule = await enabled_schedule(db, TRIGGER_TASK)
        # Only a scheduled scan may mark its Daily slot as checked. A manual
        # batch remains available for reuse after that scan compares the PRs.
        planned_for = None
        if not manual:
            due, planned_for = next_check(policy, schedule, latest, checked)
            if not due:
                return
    retry_scope = (repository, branch, path, policy.model_dump_json(), schedule, planned_for)
    retry_seconds = policy.intervalMinutes * 60 if policy.strategy == "interval" else PRE_DAILY_SCAN_RETRY_SECONDS
    if retry and retry.scope == retry_scope and retry.attempted_at and (
        checked - retry.attempted_at
    ).total_seconds() < retry_seconds:
        return
    token = daily_github_credential(settings)
    if manual and token is None:
        raise ValueError("请先配置 Daily GitHub Token")
    try:
        if token is None:
            raise ValueError("用例推荐需要 Daily GitHub Token")
        async with asyncio.timeout(MANUAL_SCAN_TIMEOUT_SECONDS if manual else None):
            async with DailyCollectionClient(repository, token, audit_source="daily_case_recommendation") as client:
                head = await client.json(f"{client.prefix}/commits/{quote(branch, safe='')}")
                cutoff = utcnow()
                pulls = await collect_batch_pulls(client, branch, start, cutoff)
    except Exception as exc:
        if manual:
            if isinstance(exc, CollectionSourceError):
                raise
            raise CollectionSourceError("合入 PR 扫描失败，请稍后重试") from None
        if retry is not None:
            retry.scope, retry.attempted_at = retry_scope, checked
        logger.warning("Daily recommendation scan failed scope=%s@%s error_type=%s", repository, branch, type(exc).__name__)
        return
    if retry is not None:
        retry.scope, retry.attempted_at = None, None

    async with SessionLocal.begin() as db:
        await DailyCaseRepository(db).lock_recommendation_state()
        current = await scope_settings(db)
        if await active_dispatch(db, repository, branch):
            if manual:
                raise RecommendationConflict("Daily 已锁定本轮推荐批次，触发完成后可手动分析")
            return
        scope_keys = ("repository", "source_branch", "nightly_config_path")
        if not manual:
            scope_keys += (CASE_RECOMMENDATION_KEY, CASE_RECOMMENDATION_SCHEDULE_KEY)
        same_config = all(current.get(key) == settings.get(key) for key in scope_keys)
        same_window = await window_start_for(db, repository, branch, checked) == start
        if not same_config or not same_window:
            if manual:
                raise RecommendationConflict("Daily 配置或 PR 窗口已更新，请重试")
            return
        if not manual and await enabled_schedule(db, TRIGGER_TASK) != schedule:
            return
        latest = await latest_batch(db, repository, branch, start)
        if latest is not None and latest.checked_at > cutoff:
            if manual:
                raise RecommendationConflict("PR 推荐批次已更新，请重试")
            return
        if manual:
            current_policy = CaseRecommendationSchedule.model_validate_json(
                current.get(CASE_RECOMMENDATION_SCHEDULE_KEY) or "{}"
            )
            current_schedule = await enabled_schedule(db, TRIGGER_TASK)
            scheduled_at, scan_from = pre_daily_slot(current_policy, current_schedule, cutoff)
            if scheduled_at is not None and scan_from is not None and cutoff >= scan_from:
                planned_for = scheduled_at
        else:
            due_now, planned_for = next_check(policy, schedule, latest, cutoff)
            if not due_now:
                return
        current_prs = [(pull["number"], pull["sha"]) for pull in pulls]
        same_pulls = latest is not None and latest.catalog_path == path and current_prs == [
            (pull["number"], pull["sha"]) for pull in latest.pulls
        ]
        if same_pulls and (not manual or latest.status in ("queued", "running")):
            latest.checked_at = cutoff
            if planned_for is not None:
                latest.planned_for = planned_for
            if manual:
                latest.requested_manually = True
                return {"status": latest.status}
            if latest.status == "completed":
                latest.scanned_at = cutoff
            if planned_for is not None:
                logger.info(
                    "Daily scheduled scan unchanged: batch_id=%s status=%s PRs=%d planned_for=%s",
                    latest.id, latest.status, len(pulls), planned_for,
                )
            return
        if latest is not None and latest.status in ACTIVE_BATCH:
            latest.status = "superseded"
            latest.claim = None
            latest.lease_until = None
        batch = Batch(
            repository=repository, branch=branch, catalog_path=path, source_sha=head["sha"],
            window_start=start, scanned_at=cutoff, checked_at=cutoff, planned_for=planned_for,
            pulls=pulls, status="queued" if pulls else "completed", candidates=None if pulls else [],
            requested_manually=manual,
        )
        db.add(batch)
        # A replacement batch invalidates the previous selection even while analysis runs.
        await DailyCaseRepository(db).clear_recommendations(branch)
        logger.info("Daily recommendation scan PRs=%d scope=%s@%s manual=%s", len(pulls), repository, branch, manual)
        if manual:
            return {"status": batch.status}


async def publish_recommendations(db: AsyncSession, branch: str, candidates: list[dict]) -> None:
    repo = DailyCaseRepository(db)
    rows = await repo.list_cases(for_update=True)
    limits = await repo.selection_limits()
    failures = await active_daily_failure_times(db)
    scoped = [row for row in rows if row.is_daily or row.source_branch == branch]
    picked = {case_key(row) for row in recommended_rows(
        scoped, (candidate["caseId"] for candidate in candidates), limits, failures
    )}
    for row in rows:
        row.is_agent_recommended = row.source_branch == branch and case_key(row) in picked


async def queue_scheduled_dispatch(cron: str, scheduled_at: datetime) -> bool:
    """Return True when the configured recommendation flow owns this dispatch."""
    async with SessionLocal.begin() as db:
        await DailyCaseRepository(db).lock_recommendation_state()
        config = await scope_settings(db)
        repository, branch = config.get("repository"), config.get("source_branch")
        if config.get(CASE_RECOMMENDATION_KEY) != "true" or not (repository and branch):
            return False
        dispatch, batch = await current_recommendation(db, config, scheduled_at)
        if dispatch:
            logger.info("Daily already has a pending scheduled dispatch scope=%s@%s", repository, branch)
            return True
        existing = await db.scalar(select(Dispatch.id).where(
            Dispatch.repository == repository, Dispatch.branch == branch, Dispatch.scheduled_at == scheduled_at,
        ))
        if existing:
            return True
        db.add(Dispatch(
            repository=repository, branch=branch, cron=cron, scheduled_at=scheduled_at, status=WAITING,
            batch_id=batch.id if batch else None,
        ))
        if batch and batch.status != "completed":
            logger.info("Scheduled Daily waiting for recommendation batch_id=%s scheduled_at=%s", batch.id, scheduled_at)
        return True


async def claim_scheduled_dispatch():
    now = utcnow()
    async with SessionLocal.begin() as db:
        await DailyCaseRepository(db).lock_recommendation_state()
        stale = (await db.scalars(select(Dispatch).where(
            Dispatch.status == DISPATCHING, Dispatch.claimed_at < now - STALE_DISPATCH,
        ))).all()
        for row in stale:
            row.status = "uncertain"
            row.error = "触发结果未确认，请查看 GitHub Actions 记录"

        settings = await scope_settings(db)
        current = (settings.get("repository"), settings.get("source_branch"))
        waiting = (await db.scalars(select(Dispatch).where(Dispatch.status == WAITING))).all()
        for dispatch in waiting:
            if (dispatch.repository, dispatch.branch) != current:
                dispatch.status = "failed"
                dispatch.error = "Daily 仓库或分支已变更"
            elif now >= dispatch.scheduled_at + MAX_SCHEDULED_DISPATCH_DELAY:
                dispatch.status = "failed"
                dispatch.error = "已超过计划触发窗口，跳过补发"
                logger.warning(
                    "Skipping expired scheduled Daily dispatch id=%s scheduled_at=%s",
                    dispatch.id, dispatch.scheduled_at,
                )
        await db.flush()
        wait_cutoff = now - RECOMMENDATION_WAIT_TIMEOUT
        row = (await db.execute(select(Dispatch, Batch).outerjoin(Batch, Batch.id == Dispatch.batch_id).where(
            Dispatch.status == WAITING,
            or_(
                Dispatch.batch_id.is_(None),
                Batch.status == "completed",
                Dispatch.scheduled_at <= wait_cutoff,
            ),
        ).order_by(Dispatch.scheduled_at).limit(1))).one_or_none()
        if row is None:
            return None
        dispatch, batch = row
        dispatch.status = DISPATCHING
        dispatch.claimed_at = now
        if batch is not None and batch.status == "completed":
            ranked_ids = [candidate["caseId"] for candidate in batch.candidates or []]
        else:
            if dispatch.batch_id is not None:
                logger.warning(
                    "Recommendation batch_id=%s not ready within %s for scheduled_at=%s; dispatching without recommended cases",
                    dispatch.batch_id, RECOMMENDATION_WAIT_TIMEOUT, dispatch.scheduled_at,
                )
                dispatch.batch_id = None
            ranked_ids = []
        return dispatch, ranked_ids


async def recommendation_preview(db: AsyncSession) -> dict:
    repo = DailyCaseRepository(db)
    enabled, dispatch, current = await repo.visible_recommendation()
    if not enabled:
        return {"status": "disabled", "cases": [], "analysisLocked": False}
    completed = current if current and current.status == "completed" else None
    cases = await repo.recommended_cases(completed) if completed else []
    reasons = {item["caseId"]: item for item in (completed.candidates or [])} if completed else {}
    for case in cases:
        candidate = reasons.get(f'{case["hardware"].lower()}:{case["name"]}')
        if candidate:
            case.update(reason=candidate["reason"], prNumbers=candidate["prNumbers"])
    return {
        "status": current.status if current else "idle",
        "cases": cases,
        "analysisLocked": dispatch is not None,
        "scannedAt": completed.scanned_at.replace(tzinfo=UTC).isoformat() if completed else None,
        "scheduledAt": dispatch.scheduled_at.replace(tzinfo=UTC).isoformat() if dispatch else None,
        "error": current.error if current and current.status == "failed" else None,
    }


async def dispatch_uncertain(dispatch_id: int) -> None:
    async with SessionLocal.begin() as db:
        row = await db.get(Dispatch, dispatch_id, with_for_update=True)
        if row is not None and row.status == DISPATCHING:
            row.status = "uncertain"
            row.error = "触发结果未确认，请查看 GitHub Actions 记录"
