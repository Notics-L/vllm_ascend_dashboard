"""镜像构建监控与通知服务。

基于发布件管理已采集的 release_workflows / release_build_runs 数据做规则判定，
不额外调用 GitHub API。异常按 failure / missing / stuck 三类落库并通过邮件通知。
"""
from __future__ import annotations

import json
import logging
import re
from datetime import UTC, date, datetime, timedelta
from io import BytesIO
from typing import Any
from zipfile import BadZipFile, ZipFile
from zoneinfo import ZoneInfo

from apscheduler.triggers.cron import CronTrigger
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from image_build import collection_source as image_build_source
from image_build_monitor.analysis_service import (
    STALE_AFTER,
    ImageBuildRunAnalysisService,
    load_analysis_map,
)
from image_build_monitor.email_template import render_alert_email
from image_build_monitor.registry_sources import (
    filter_smoke_binding,
    serialize_images_for_view,
)
from infrastructure.clients.github_client import GitHubClient
from infrastructure.core.config import settings
from infrastructure.core.github_credentials import global_github_configured
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import (
    ImageBuildAlert,
    ImageBuildMonitorArchive,
    ImageBuildMonitorPublication,
    ImageBuildMonitorRetryEvent,
    ImageBuildMonitorTarget,
    ReleaseBuildGroup,
    ReleaseBuildRun,
    ReleaseWorkflow,
    WorkflowActionLog,
)
from notifications.service import NotificationDispatcher
from workflow_actions.credentials import get_github_credential
from workflow_actions.function_policy import (
    check_github_request_allowed,
    get_github_policy,
)
from workflow_actions.service import _github_request, _UncertainSubmission

logger = logging.getLogger(__name__)

FAILED_STATUSES = {"failure", "timed_out", "startup_failure"}
CANCELLED_STATUSES = {"cancelled"}
ACTIVE_STATUSES = {"queued", "in_progress", "waiting", "requested", "pending"}
SUCCESS_STATUSES = {"success", "completed"}
TARGET_KIND_BUILD = "build"
TARGET_KIND_SMOKE = "smoke"
IMAGE_TARGETS = ("a2", "a3", "310p", "a5")


def _infer_target_kind(target: Any, wf: ReleaseWorkflow | None = None) -> str:
    kind = getattr(target, "target_kind", None)
    if kind in (TARGET_KIND_BUILD, TARGET_KIND_SMOKE):
        return str(kind)
    path = (getattr(wf, "workflow_path", None) or "").lower()
    name = (getattr(wf, "workflow_name", None) or "").lower()
    if "schedule_nightly_test_" in path or name.startswith("nightly-"):
        return TARGET_KIND_SMOKE
    return TARGET_KIND_BUILD


def _infer_image_target(wf: ReleaseWorkflow | None) -> str | None:
    path = (getattr(wf, "workflow_path", None) or "").lower()
    name = (getattr(wf, "workflow_name", None) or "").lower()
    text_value = f"{path} {name}"
    if "310p" in text_value:
        return "310p"
    if "560t" in text_value or "a3" in text_value:
        return "a3"
    if "a2" in text_value:
        return "a2"
    if "a5" in text_value:
        return "a5"
    return None


def _local_date(value: datetime | None, tz_name: str | None) -> date | None:
    utc_value = _as_utc(value)
    if utc_value is None:
        return None
    try:
        return utc_value.astimezone(ZoneInfo(tz_name or "Asia/Shanghai")).date()
    except Exception:  # noqa: BLE001
        return utc_value.date()


def _is_scheduled_smoke_run(run: ReleaseBuildRun) -> bool:
    """Nightly 冒烟归档只接受定时触发的运行，排除 PR 预检。"""
    event = (run.event or "").lower()
    if event in {"pull_request", "pull_request_target"}:
        return False
    title = (getattr(run, "display_title", None) or "").lower()
    if "(pr)" in title or "presmoke" in title:
        return False
    if event == "schedule":
        return True
    if "scheduled" in title or "(daily)" in title or "daily-" in title:
        return True
    # Legacy rows synced before display_title existed: only trust workflow_dispatch
    # when no PR marker is present.
    return event == "workflow_dispatch" and not title


_UNIQUE_IMAGE_TAG_SUFFIX = re.compile(r"-cann[^-]+-\d{8}-r\d+$")


def _stable_image_tag(tag: str | None) -> str | None:
    """Derive the stable nightly tag that smoke workflows consume."""
    if not tag:
        return None
    return _UNIQUE_IMAGE_TAG_SUFFIX.sub("", tag)


def _enrich_publication_images(images: Any) -> list[dict[str, Any]]:
    """Add the stable tag and stable SWR refs to build-info images."""
    if not isinstance(images, list):
        return []
    enriched: list[dict[str, Any]] = []
    for raw in images:
        if not isinstance(raw, dict):
            continue
        image = dict(raw)
        stable_tag = image.get("stable_tag") or _stable_image_tag(image.get("tag"))
        image["stable_tag"] = stable_tag
        repositories = image.get("repositories") or []
        image["stable_refs"] = [
            f"{repository}:{stable_tag}"
            for repository in repositories
            if isinstance(repository, str) and repository and stable_tag
        ]
        enriched.append(image)
    return enriched


def _image_binding_for_target(
    images: list[dict[str, Any]],
    image_target: str | None,
) -> dict[str, Any] | None:
    """Resolve the build image consumed by one smoke chip target."""
    if not image_target:
        return None
    images = _enrich_publication_images(images)
    wanted = image_target.lower()

    def chip_of(image: dict[str, Any]) -> str:
        return str(image.get("chip") or "").lower()

    candidates = [
        image
        for image in images
        if chip_of(image) == wanted
        and str(image.get("layer") or "").lower() == "nightly"
    ]
    if not candidates:
        return None
    candidates.sort(
        key=lambda image: 0
        if "ubuntu" in str(image.get("os") or "").lower()
        else 1
    )
    image = candidates[0]
    stable_tag = image.get("stable_tag") or _stable_image_tag(image.get("tag"))
    stable_refs = image.get("stable_refs") or []
    image_ref = next(
        (
            ref
            for ref in stable_refs
            if "/base_image/ascend-ci/" in str(ref)
        ),
        stable_refs[0] if stable_refs else None,
    )
    return {
        "image_tag": stable_tag,
        "image_unique_tag": image.get("tag"),
        "image_ref": image_ref,
        "image_refs": stable_refs,
        "image_digest": image.get("digest"),
        "image_chip": image.get("chip"),
        "image_os": image.get("os"),
        "image_layer": image.get("layer"),
    }


def _looks_like_presmoke_run(
    artifact_names: set[str],
    status: str | None,
) -> bool:
    """PR presmoke builds skip collect-build-info, so no build-info-run bundle exists."""
    if (status or "").lower() not in SUCCESS_STATUSES:
        return False
    return (
        not any(name.startswith("build-info-run-") for name in artifact_names)
        and any(name.startswith("build-info-image-") for name in artifact_names)
    )


_PRESMOKE_OS_LABELS = {"ubuntu": "Ubuntu", "openeuler": "openEuler"}
_ATLAS_INFERENCE_REPO = (
    "swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend"
)
_PATCH_TAG_PATTERN = re.compile(
    r"Adding patch tag:\s*(\S+?):(\S+)"
)


async def _read_presmoke_images(
    client: GitHubClient,
    artifacts: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Parse build-info-image-* reports produced by an isolated presmoke run."""
    images: dict[tuple[str, str, str], dict[str, Any]] = {}
    for artifact in artifacts:
        name = str(artifact.get("name") or "")
        if (
            not name.startswith("build-info-image-")
            or artifact.get("expired")
            or not artifact.get("id")
        ):
            continue
        try:
            content = await client.download_artifact(int(artifact["id"]))
            with ZipFile(BytesIO(content)) as archive:
                for entry in archive.namelist():
                    if not entry.endswith(".json"):
                        continue
                    info = archive.getinfo(entry)
                    if info.file_size > 1024 * 1024:
                        continue
                    report = json.loads(archive.read(info))
                    if not isinstance(report, dict):
                        continue
                    chip = str(report.get("hardware") or "").upper()
                    os_name = _PRESMOKE_OS_LABELS.get(
                        str(report.get("os") or "").lower(),
                        str(report.get("os") or ""),
                    )
                    tag = str(report.get("tag") or "")
                    digest = str(report.get("digest") or "")
                    repositories = report.get("repositories")
                    if (
                        not chip
                        or not os_name
                        or not tag
                        or not digest.startswith("sha256:")
                        or not isinstance(repositories, list)
                    ):
                        continue
                    commits = report.get("commits")
                    images[(chip, os_name, tag)] = {
                        "chip": chip,
                        "os": os_name,
                        "layer": "Nightly",
                        "repositories": [
                            str(repo)
                            for repo in repositories
                            if isinstance(repo, str) and repo
                        ],
                        "tag": tag,
                        "digest": digest,
                        "commits": commits if isinstance(commits, dict) else {},
                    }
        except (BadZipFile, KeyError, OSError, RuntimeError, ValueError):
            logger.warning(
                "Failed to parse presmoke image artifact %s",
                name,
                exc_info=True,
            )
            continue
        except Exception:  # noqa: BLE001
            logger.warning(
                "Failed to download presmoke image artifact %s",
                name,
                exc_info=True,
            )
            continue
    return list(images.values())


async def _read_published_presmoke_tags(
    client: GitHubClient,
    run_id: int,
) -> set[str]:
    """Find unique tags that --publish additionally pushed to atlas_inference."""
    tags: set[str] = set()
    try:
        jobs = await client.get_job_list(run_id)
    except Exception:  # noqa: BLE001
        return tags
    for job in jobs:
        name = str(job.get("name") or "")
        job_id = job.get("id")
        if "merge" not in name.lower() or not job_id:
            continue
        try:
            logs = await client.get_job_logs(int(job_id))
        except Exception:  # noqa: BLE001
            continue
        for match in _PATCH_TAG_PATTERN.finditer(logs):
            repository, tag = match.groups()
            if "/atlas_inference/vllm-ascend" in repository:
                tags.add(tag)
    return tags


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _iso(value: datetime | None) -> str | None:
    dt = _as_utc(value)
    return dt.isoformat() if dt else None


def _parse_gh_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return _as_utc(datetime.fromisoformat(value.replace("Z", "+00:00")))
    except ValueError:
        return None


def _normalize_emails(value: Any) -> list[str]:
    if not value:
        return []
    if isinstance(value, str):
        parts = value.replace(";", ",").replace("\n", ",").split(",")
        return [p.strip() for p in parts if p.strip()]
    if isinstance(value, (list, tuple, set)):
        return [str(p).strip() for p in value if str(p).strip()]
    return []


def _run_url(workflow: ReleaseWorkflow, run: ReleaseBuildRun | None) -> str | None:
    if run is None:
        return None
    return f"https://github.com/{workflow.repo_owner}/{workflow.repo_name}/actions/runs/{run.github_run_id}"


def _friendly_job_summary(raw: Any) -> str:
    """Render a job summary (JSON string or dict) as '总 x / 成功 y / ...'."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except (TypeError, ValueError):
            return raw or "-"
    if not isinstance(raw, dict):
        return "-"
    labels = (
        ("total", "总"),
        ("success", "成功"),
        ("failure", "失败"),
        ("skipped", "跳过"),
        ("other", "其他"),
    )
    parts = []
    for key, label in labels:
        try:
            parts.append(f"{label} {int(raw.get(key) or 0)}")
        except (TypeError, ValueError):
            parts.append(f"{label} 0")
    return " / ".join(parts)


def _humanize_alert_text(text: str | None) -> str:
    """Replace raw JSON job summaries stored in legacy alert messages."""
    if not text:
        return "-"
    match = re.search(r"Job 汇总：(\{.*\})\s*$", text)
    if match:
        text = text[: match.start()] + "Job 汇总：" + _friendly_job_summary(match.group(1))
    return text


def _previous_fire_time(cron: str, tz_name: str, now: datetime) -> datetime | None:
    """返回严格早于 now 的上一次 cron 触发时间（UTC）。"""
    if not cron:
        return None
    try:
        trigger = CronTrigger.from_crontab(cron, timezone=ZoneInfo(tz_name or "Asia/Shanghai"))
    except Exception as exc:
        logger.warning("Invalid schedule_cron '%s': %s", cron, exc)
        return None
    try:
        for window_days in (2, 40):
            cursor = trigger.get_next_fire_time(None, now - timedelta(days=window_days))
            previous = None
            for _ in range(3000):
                if cursor is None:
                    break
                cursor_utc = _as_utc(cursor)
                if cursor_utc is None or cursor_utc > now:
                    break
                previous = cursor_utc
                cursor = trigger.get_next_fire_time(cursor, cursor + timedelta(seconds=1))
            if previous is not None:
                return previous
        return None
    except Exception as exc:
        logger.warning("Failed to compute previous fire time for cron '%s': %s", cron, exc)
        return None


def _parse_hhmm(value: str | None, default: str) -> int:
    """将 HH:MM 解析为当天分钟数，非法时返回默认值。"""
    raw = (value or default).strip()
    try:
        hour, minute = raw.split(":", 1)
        h, m = int(hour), int(minute)
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h * 60 + m
    except (ValueError, TypeError):
        pass
    h, m = default.split(":", 1)
    return int(h) * 60 + int(m)


def _in_monitor_window(value: datetime | None, target: Any) -> bool:
    """判断时间是否落在监控时间窗口内（支持跨天，如 20:00-08:00）。"""
    if value is None:
        return False
    enabled = getattr(target, "notify_window_enabled", True)
    if enabled is not None and not bool(enabled):
        return True
    tz_name = getattr(target, "timezone", None) or "Asia/Shanghai"
    try:
        local = _as_utc(value).astimezone(ZoneInfo(tz_name))
    except Exception:  # noqa: BLE001
        local = _as_utc(value)
    minutes = local.hour * 60 + local.minute
    start = _parse_hhmm(getattr(target, "notify_window_start", None), "20:00")
    end = _parse_hhmm(getattr(target, "notify_window_end", None), "08:00")
    if start == end:
        return True
    if start < end:
        return start <= minutes < end
    return minutes >= start or minutes < end


def _window_label(target: Any) -> str:
    enabled = getattr(target, "notify_window_enabled", True)
    if enabled is not None and not bool(enabled):
        return "全天"
    start = getattr(target, "notify_window_start", None) or "20:00"
    end = getattr(target, "notify_window_end", None) or "08:00"
    tz_name = getattr(target, "timezone", None) or "Asia/Shanghai"
    return f"{start}-{end} ({tz_name})"


class ImageBuildMonitorService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    # ------------------------------------------------------------------
    # Target CRUD helpers
    # ------------------------------------------------------------------

    async def list_targets(self) -> list[dict[str, Any]]:
        rows = (
            await self.db.execute(
                select(ImageBuildMonitorTarget, ReleaseWorkflow)
                .join(ReleaseWorkflow, ReleaseWorkflow.id == ImageBuildMonitorTarget.release_workflow_id)
                .order_by(ReleaseWorkflow.repo_name, ReleaseWorkflow.workflow_name)
            )
        ).all()
        target_ids = [t.id for t, _ in rows]
        open_counts: dict[int, int] = {}
        if target_ids:
            count_rows = (
                await self.db.execute(
                    select(ImageBuildAlert.target_id, func.count(ImageBuildAlert.id))
                    .where(
                        ImageBuildAlert.target_id.in_(target_ids),
                        ImageBuildAlert.status != "resolved",
                    )
                    .group_by(ImageBuildAlert.target_id)
                )
            ).all()
            open_counts = {int(tid): int(cnt) for tid, cnt in count_rows}

        result = []
        for target, wf in rows:
            latest_run = (
                await self.db.execute(
                    select(ReleaseBuildRun)
                    .where(ReleaseBuildRun.workflow_id == wf.id)
                    .order_by(ReleaseBuildRun.created_at_remote.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
            result.append(
                self._serialize_target(target, wf, open_counts.get(target.id, 0), latest_run)
            )
        return result

    async def list_candidates(self) -> list[dict[str, Any]]:
        workflows = (
            await self.db.execute(
                select(ReleaseWorkflow).order_by(ReleaseWorkflow.repo_name, ReleaseWorkflow.workflow_name)
            )
        ).scalars().all()
        linked = {
            int(row[0])
            for row in (
                await self.db.execute(select(ImageBuildMonitorTarget.release_workflow_id))
            ).all()
        }
        return [
            {
                "id": wf.id,
                "repo_owner": wf.repo_owner,
                "repo_name": wf.repo_name,
                "workflow_id": wf.workflow_id,
                "workflow_name": wf.workflow_name,
                "workflow_path": wf.workflow_path,
                "workflow_type": wf.workflow_type,
                "enabled": wf.enabled,
                "already_monitored": int(wf.id) in linked,
            }
            for wf in workflows
        ]

    @staticmethod
    def _serialize_target(
        target: ImageBuildMonitorTarget,
        wf: ReleaseWorkflow,
        open_alert_count: int,
        latest_run: ReleaseBuildRun | None,
    ) -> dict[str, Any]:
        target_kind = _infer_target_kind(target, wf)
        return {
            "id": target.id,
            "release_workflow_id": target.release_workflow_id,
            "repo_owner": wf.repo_owner,
            "repo_name": wf.repo_name,
            "workflow_name": wf.workflow_name,
            "workflow_path": wf.workflow_path,
            "workflow_type": wf.workflow_type,
            "enabled": target.enabled,
            "target_kind": target_kind,
            "parent_target_id": target.parent_target_id,
            "image_target": target.image_target or _infer_image_target(wf),
            "required_for_archive": bool(
                getattr(target, "required_for_archive", True) is not False
            ),
            "schedule_cron": target.schedule_cron,
            "timezone": target.timezone,
            "grace_minutes": target.grace_minutes,
            "lookback_days": target.lookback_days,
            "notify_emails": _normalize_emails(target.notify_emails),
            "notify_on_failure": target.notify_on_failure,
            "notify_on_missing": target.notify_on_missing,
            "notify_on_stuck": target.notify_on_stuck,
            "notify_window_enabled": bool(
                getattr(target, "notify_window_enabled", True) is not False
            ),
            "notify_window_start": getattr(target, "notify_window_start", None) or "20:00",
            "notify_window_end": getattr(target, "notify_window_end", None) or "08:00",
            "stuck_threshold_minutes": target.stuck_threshold_minutes,
            "cooldown_minutes": target.cooldown_minutes,
            "auto_retry_enabled": bool(getattr(target, "auto_retry_enabled", False)),
            "auto_retry_max_attempts": int(
                getattr(target, "auto_retry_max_attempts", 2) or 0
            ),
            "auto_retry_delay_minutes": int(
                getattr(target, "auto_retry_delay_minutes", 5) or 0
            ),
            "last_checked_at": _iso(target.last_checked_at),
            "last_check_success_at": _iso(
                getattr(target, "last_check_success_at", None)
            ),
            "last_check_error": getattr(target, "last_check_error", None),
            "open_alert_count": open_alert_count,
            "latest_run": (
                {
                    "github_run_id": latest_run.github_run_id,
                    "status": latest_run.status,
                    "event": latest_run.event,
                    "branch": latest_run.branch,
                    "created_at": _iso(latest_run.created_at_remote),
                    "wall_duration": latest_run.wall_duration,
                    "url": _run_url(wf, latest_run),
                }
                if latest_run
                else None
            ),
        }

    async def list_target_runs(
        self,
        target_id: int,
        *,
        branch: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> dict[str, Any]:
        target = await self.db.get(ImageBuildMonitorTarget, target_id)
        if not target:
            return {"items": [], "total": 0, "page": page, "page_size": page_size, "branches": []}
        wf = await self.db.get(ReleaseWorkflow, target.release_workflow_id)
        if not wf:
            return {"items": [], "total": 0, "page": page, "page_size": page_size, "branches": []}

        branches = [
            str(value)
            for value in (
                await self.db.execute(
                    select(ReleaseBuildRun.branch)
                    .where(
                        ReleaseBuildRun.workflow_id == wf.id,
                        ReleaseBuildRun.branch.is_not(None),
                        ReleaseBuildRun.branch != "",
                    )
                    .distinct()
                    .order_by(ReleaseBuildRun.branch)
                )
            ).scalars().all()
        ]
        conditions = [ReleaseBuildRun.workflow_id == wf.id]
        if branch:
            conditions.append(ReleaseBuildRun.branch == branch)
        total = int(
            (
                await self.db.execute(
                    select(func.count(ReleaseBuildRun.id)).where(*conditions)
                )
            ).scalar_one()
        )
        runs = (
            await self.db.execute(
                select(ReleaseBuildRun)
                .where(*conditions)
                .order_by(ReleaseBuildRun.created_at_remote.desc())
                .offset(max(page - 1, 0) * page_size)
                .limit(page_size)
            )
        ).scalars().all()
        analysis_map = await load_analysis_map(
            self.db,
            target_id,
            github_run_ids=[int(run.github_run_id) for run in runs],
        )
        publication_rows = (
            await self.db.execute(
                select(ImageBuildMonitorPublication).where(
                    ImageBuildMonitorPublication.target_id == target.id,
                    ImageBuildMonitorPublication.github_run_id.in_(
                        [int(run.github_run_id) for run in runs]
                    ),
                )
            )
        ).scalars().all() if runs else []
        publication_map = {
            (int(row.github_run_id), int(row.run_attempt or 1)): row
            for row in publication_rows
        }
        retry_rows = (
            await self.db.execute(
                select(ImageBuildMonitorRetryEvent)
                .where(
                    ImageBuildMonitorRetryEvent.target_id == target.id,
                    ImageBuildMonitorRetryEvent.github_run_id.in_(
                        [int(run.github_run_id) for run in runs]
                    ),
                )
                .order_by(ImageBuildMonitorRetryEvent.created_at.asc())
            )
        ).scalars().all() if runs else []
        retry_map: dict[int, list[ImageBuildMonitorRetryEvent]] = {}
        for event in retry_rows:
            retry_map.setdefault(int(event.github_run_id), []).append(event)
        items = []
        for run in runs:
            item = self._serialize_target_run(wf, run)
            item["analysis"] = analysis_map.get(
                (int(run.github_run_id), int(run.run_attempt or 1))
            )
            publication = publication_map.get(
                (int(run.github_run_id), int(run.run_attempt or 1))
            )
            item["is_presmoke"] = bool(
                publication is not None
                and getattr(publication, "is_presmoke", False)
            )
            item["publication_status"] = (
                publication.status if publication is not None else "pending"
            )
            item["retry_events"] = [
                self._serialize_retry_event(event)
                for event in retry_map.get(int(run.github_run_id), [])
            ]
            items.append(item)
        return {
            "items": items,
            "total": total,
            "page": page,
            "page_size": page_size,
            "branches": branches,
        }

    async def get_target_runs(self, target_id: int, limit: int = 20) -> list[dict[str, Any]]:
        result = await self.list_target_runs(target_id, page=1, page_size=limit)
        return result["items"]

    async def list_run_attempts(
        self,
        target_id: int,
        github_run_id: int,
    ) -> dict[str, Any] | None:
        """Return the GitHub re-run attempt history for a monitored run."""
        target = await self.db.get(ImageBuildMonitorTarget, target_id)
        if not target:
            return None
        wf = await self.db.get(ReleaseWorkflow, target.release_workflow_id)
        if not wf:
            return None
        run = (
            await self.db.execute(
                select(ReleaseBuildRun).where(
                    ReleaseBuildRun.workflow_id == wf.id,
                    ReleaseBuildRun.github_run_id == github_run_id,
                )
            )
        ).scalar_one_or_none()

        run_url = _run_url(wf, run)
        attempt_rows: list[dict[str, Any]] = []
        client = GitHubClient(owner=wf.repo_owner, repo=wf.repo_name)
        try:
            attempt_rows = await client.get_workflow_run_attempts(github_run_id)
        except Exception as exc:  # noqa: BLE001 - fall back to local data
            logger.warning("Failed to fetch attempts for run %s: %s", github_run_id, exc)
        finally:
            await client.close()

        retry_events = (
            await self.db.execute(
                select(ImageBuildMonitorRetryEvent)
                .where(
                    ImageBuildMonitorRetryEvent.target_id == target.id,
                    ImageBuildMonitorRetryEvent.github_run_id == github_run_id,
                )
                .order_by(ImageBuildMonitorRetryEvent.created_at.asc())
            )
        ).scalars().all()
        retry_by_attempt: dict[int, ImageBuildMonitorRetryEvent] = {}
        for event in retry_events:
            to_attempt = getattr(event, "to_attempt", None)
            if to_attempt:
                retry_by_attempt[int(to_attempt)] = event

        items: list[dict[str, Any]] = []
        for row in attempt_rows:
            number = int(row.get("attempt") or 1)
            retry_event = retry_by_attempt.get(number)
            items.append(
                {
                    "attempt": number,
                    "status": row.get("status"),
                    "conclusion": row.get("conclusion"),
                    "created_at": _iso(_parse_gh_dt(row.get("created_at"))),
                    "started_at": _iso(_parse_gh_dt(row.get("run_started_at"))),
                    "completed_at": _iso(_parse_gh_dt(row.get("updated_at"))),
                    "url": (
                        f"https://github.com/{wf.repo_owner}/{wf.repo_name}"
                        f"/actions/runs/{github_run_id}/attempts/{number}"
                    ),
                    "is_current": number == int(run.run_attempt or 1) if run else False,
                    "trigger_type": retry_event.trigger_type if retry_event else None,
                    "retry_status": retry_event.status if retry_event else None,
                    "requested_by": retry_event.requested_by if retry_event else None,
                    "retry_error": retry_event.error if retry_event else None,
                }
            )

        if not items and run:
            current = int(run.run_attempt or 1)
            retry_event = retry_by_attempt.get(current)
            items.append(
                {
                    "attempt": current,
                    "status": run.status,
                    "conclusion": run.status,
                    "created_at": _iso(run.created_at_remote),
                    "started_at": _iso(run.started_at_remote),
                    "completed_at": _iso(run.completed_at_remote),
                    "url": f"{run_url}/attempts/{current}" if run_url else None,
                    "is_current": True,
                    "trigger_type": retry_event.trigger_type if retry_event else None,
                    "retry_status": retry_event.status if retry_event else None,
                    "requested_by": retry_event.requested_by if retry_event else None,
                    "retry_error": retry_event.error if retry_event else None,
                }
            )

        current_attempt = int(run.run_attempt or 1) if run else 1
        analysis_map = await load_analysis_map(
            self.db,
            target_id,
            github_run_ids=[github_run_id],
        )
        items.sort(key=lambda item: int(item["attempt"]), reverse=True)
        for item in items:
            item["analysis"] = analysis_map.get(
                (int(github_run_id), int(item["attempt"]))
            )
        return {
            "github_run_id": github_run_id,
            "current_attempt": current_attempt,
            "is_rerun": current_attempt > 1,
            "items": items,
        }

    @staticmethod
    def _serialize_target_run(wf: ReleaseWorkflow, run: ReleaseBuildRun) -> dict[str, Any]:
        return {
            "id": run.id,
            "github_run_id": run.github_run_id,
            "run_attempt": int(run.run_attempt or 1),
            "is_rerun": int(run.run_attempt or 1) > 1,
            "status": run.status,
            "event": run.event,
            "branch": run.branch,
            "commit_sha": run.commit_sha,
            "created_at": _iso(run.created_at_remote),
            "completed_at": _iso(run.completed_at_remote),
            "wall_duration": run.wall_duration,
            "num_jobs": run.num_jobs,
            "job_summary": ImageBuildMonitorService._parse_job_summary(
                run.conclusion_summary
            ),
            "url": _run_url(wf, run),
        }

    async def refresh_target_runs(self, target_id: int) -> int | None:
        """实时从 GitHub 拉取该目标最近运行并写入本地，返回同步条数。"""
        target = await self.db.get(ImageBuildMonitorTarget, target_id)
        if not target:
            return None
        wf = await self.db.get(ReleaseWorkflow, target.release_workflow_id)
        if not wf:
            return None
        synced = await self._sync_recent_runs(wf, target_id=target.id)
        target.last_checked_at = datetime.now(UTC)
        target.last_check_success_at = datetime.now(UTC)
        target.last_check_error = None
        await self.db.commit()
        return synced

    # ------------------------------------------------------------------
    # Image publications / lineage / archives
    # ------------------------------------------------------------------

    @staticmethod
    def _serialize_publication(
        row: ImageBuildMonitorPublication | None,
        *,
        include_internal: bool = True,
    ) -> dict[str, Any] | None:
        if row is None:
            return None
        return {
            "status": row.status,
            "is_presmoke": bool(getattr(row, "is_presmoke", False)),
            "source_branch": row.source_branch,
            "report_url": row.report_url,
            "images": serialize_images_for_view(
                _enrich_publication_images(row.images),
                include_internal=include_internal,
            ),
            "error": row.error,
            "run_attempt": row.run_attempt,
            "fetched_at": _iso(row.fetched_at),
        }

    async def _get_publication_row(
        self,
        target_id: int,
        github_run_id: int,
        run_attempt: int,
    ) -> ImageBuildMonitorPublication | None:
        return (
            await self.db.execute(
                select(ImageBuildMonitorPublication).where(
                    ImageBuildMonitorPublication.target_id == target_id,
                    ImageBuildMonitorPublication.github_run_id == github_run_id,
                    ImageBuildMonitorPublication.run_attempt == run_attempt,
                )
            )
        ).scalar_one_or_none()

    async def _ensure_publication(
        self,
        target: ImageBuildMonitorTarget,
        wf: ReleaseWorkflow,
        run: ReleaseBuildRun,
        *,
        force: bool = False,
    ) -> ImageBuildMonitorPublication | None:
        """Fetch and cache build-info artifact for a successful image build run."""
        if _infer_target_kind(target, wf) != TARGET_KIND_BUILD:
            return None
        run_id = int(run.github_run_id)
        attempt = max(int(run.run_attempt or 1), 1)
        row = await self._get_publication_row(int(target.id), run_id, attempt)
        now = datetime.now(UTC)
        if row is not None and not force:
            if bool(getattr(row, "is_presmoke", False)):
                return row
            if row.status in {"published", "skipped"}:
                return row
            fetched_at = _as_utc(row.fetched_at)
            if row.status == "unavailable" and fetched_at:
                created_at = _as_utc(run.created_at_remote)
                if now - fetched_at < timedelta(minutes=5):
                    return row
                if created_at is not None and now - created_at > timedelta(hours=6):
                    return row
        if row is None:
            row = ImageBuildMonitorPublication(
                target_id=target.id,
                github_run_id=run_id,
                run_attempt=attempt,
            )
            self.db.add(row)
        run_url = (
            f"https://github.com/{wf.repo_owner}/{wf.repo_name}/actions/runs/{run_id}"
        )
        if not global_github_configured():
            row.status = "unavailable"
            row.is_presmoke = False
            row.source_branch = run.branch
            row.report_url = None
            row.images = []
            row.error = "GitHub 数据源不可用，无法读取镜像发布汇总"
            row.fetched_at = now
            await self.db.flush()
            return row
        client = GitHubClient(owner=wf.repo_owner, repo=wf.repo_name)
        try:
            artifacts = await client.get_artifacts(run_id)
            artifact_name = f"build-info-run-{run_id}-{attempt}"
            matches = [
                item
                for item in artifacts
                if item.get("name") == artifact_name
                and not item.get("expired")
                and item.get("id")
            ]
            if not matches:
                artifact_names = {
                    str(item.get("name") or "") for item in artifacts
                }
                is_presmoke = _looks_like_presmoke_run(artifact_names, run.status)
                if is_presmoke:
                    presmoke_images = await _read_presmoke_images(client, artifacts)
                    published_tags = (
                        await _read_published_presmoke_tags(client, run_id)
                        if presmoke_images
                        else set()
                    )
                    for image in presmoke_images:
                        published = image.get("tag") in published_tags
                        image["presmoke_published"] = published
                        if published and _ATLAS_INFERENCE_REPO not in image["repositories"]:
                            image["repositories"].append(_ATLAS_INFERENCE_REPO)
                    row.status = "presmoke" if presmoke_images else "unavailable"
                    row.is_presmoke = True
                    row.source_branch = run.branch
                    row.report_url = None
                    row.images = _enrich_publication_images(presmoke_images)
                    row.error = (
                        None
                        if presmoke_images
                        else "未获取到预冒烟（presmoke）镜像构建产物"
                    )
                    row.fetched_at = now
                    await self.db.flush()
                    return row
                raise LookupError("未找到镜像发布汇总产物（build-info）")
            artifact = max(matches, key=lambda item: int(item.get("id") or 0))
            content = await client.download_artifact(int(artifact["id"]))
            report_url = artifact.get("html_url") or f"{run_url}/artifacts/{artifact['id']}"
            parsed = image_build_source.parse_publication(
                content,
                run_id,
                str(report_url),
            )
            row.status = "published"
            row.is_presmoke = False
            row.source_branch = parsed.get("sourceBranch") or run.branch
            row.report_url = parsed.get("reportUrl")
            row.images = _enrich_publication_images(parsed.get("images"))
            row.error = None
        except Exception as exc:  # noqa: BLE001
            row.status = "unavailable"
            row.is_presmoke = False
            row.source_branch = run.branch
            row.report_url = None
            row.images = []
            row.error = str(exc)[:1000]
            logger.warning(
                "Failed to load image publication for run %s attempt %s: %s",
                run_id,
                attempt,
                exc,
            )
        finally:
            await client.close()
        row.fetched_at = now
        await self.db.flush()
        return row

    async def get_run_publication(
        self,
        target_id: int,
        github_run_id: int,
        *,
        can_refresh: bool,
        force: bool = False,
        include_internal: bool = True,
    ) -> dict[str, Any] | None:
        target = await self.db.get(ImageBuildMonitorTarget, target_id)
        if not target:
            return None
        wf = await self.db.get(ReleaseWorkflow, target.release_workflow_id)
        if not wf:
            return None
        if _infer_target_kind(target, wf) != TARGET_KIND_BUILD:
            raise ValueError("仅镜像构建工作流提供镜像发布信息")
        run = (
            await self.db.execute(
                select(ReleaseBuildRun).where(
                    ReleaseBuildRun.workflow_id == wf.id,
                    ReleaseBuildRun.github_run_id == github_run_id,
                )
            )
        ).scalar_one_or_none()
        if run is None:
            raise LookupError("运行记录不存在")
        if not can_refresh:
            # Read-only callers cannot fetch GitHub artifacts or populate the cache.
            cached = await self._get_publication_row(target_id, github_run_id, max(int(run.run_attempt or 1), 1))
            return self._serialize_publication(cached)
        row = await self._ensure_publication(target, wf, run, force=force)
        await self.db.commit()
        return self._serialize_publication(row, include_internal=include_internal)

    async def _child_run_for_window(
        self,
        child_wf: ReleaseWorkflow,
        branch: str | None,
        start: datetime,
        end: datetime,
    ) -> ReleaseBuildRun | None:
        conditions = [
            ReleaseBuildRun.workflow_id == child_wf.id,
            ReleaseBuildRun.created_at_remote >= start,
            ReleaseBuildRun.created_at_remote < end,
        ]
        if branch:
            conditions.append(ReleaseBuildRun.branch == branch)
        runs = (
            await self.db.execute(
                select(ReleaseBuildRun)
                .where(*conditions)
                .order_by(ReleaseBuildRun.created_at_remote.desc())
                .limit(80)
            )
        ).scalars().all()
        scheduled = [run for run in runs if _is_scheduled_smoke_run(run)]
        if not scheduled:
            return None
        return max(
            scheduled,
            key=lambda run: _as_utc(run.created_at_remote)
            or datetime(1970, 1, 1, tzinfo=UTC),
        )

    async def _match_smoke_children(
        self,
        children: list[tuple[ImageBuildMonitorTarget, ReleaseWorkflow]],
        build_run: ReleaseBuildRun,
        window_end: datetime,
        publication_images: list[dict[str, Any]] | None = None,
    ) -> tuple[list[dict[str, Any]], bool]:
        start = _as_utc(build_run.created_at_remote) or _as_utc(build_run.started_at_remote)
        if start is None:
            return [], False
        branch = build_run.branch or None
        images = _enrich_publication_images(publication_images or [])
        items: list[dict[str, Any]] = []
        has_required = False
        required_ok = True
        for child, child_wf in children:
            run = await self._child_run_for_window(child_wf, branch, start, window_end)
            status = (run.status or "").lower() if run else None
            required = bool(getattr(child, "required_for_archive", True) is not False)
            success = status in SUCCESS_STATUSES
            image_target = child.image_target or _infer_image_target(child_wf)
            binding = _image_binding_for_target(images, image_target)
            image_bound = binding is not None
            if required:
                has_required = True
                if not success or not image_bound:
                    required_ok = False
            items.append(
                {
                    "target_id": child.id,
                    "release_workflow_id": child_wf.id,
                    "workflow_name": child_wf.workflow_name,
                    "image_target": image_target,
                    "required": required,
                    "status": status,
                    "success": success,
                    "image_bound": image_bound,
                    "matched": bool(success and image_bound),
                    **(binding or {}),
                    "github_run_id": run.github_run_id if run else None,
                    "run_attempt": int(run.run_attempt or 1) if run else None,
                    "created_at": _iso(run.created_at_remote) if run else None,
                    "url": _run_url(child_wf, run) if run else None,
                }
            )
        return items, has_required and required_ok

    async def _evaluate_lineage(self, summary: dict[str, Any]) -> None:
        rows = (
            await self.db.execute(
                select(ImageBuildMonitorTarget, ReleaseWorkflow)
                .join(ReleaseWorkflow, ReleaseWorkflow.id == ImageBuildMonitorTarget.release_workflow_id)
                .where(ImageBuildMonitorTarget.enabled.is_(True), ReleaseWorkflow.enabled.is_(True))
            )
        ).all()
        builds: list[tuple[ImageBuildMonitorTarget, ReleaseWorkflow]] = []
        children_by_parent: dict[int, list[tuple[ImageBuildMonitorTarget, ReleaseWorkflow]]] = {}
        for target, wf in rows:
            if _infer_target_kind(target, wf) == TARGET_KIND_BUILD:
                builds.append((target, wf))
            elif target.parent_target_id:
                children_by_parent.setdefault(int(target.parent_target_id), []).append((target, wf))

        now = datetime.now(UTC)
        for build_target, build_wf in builds:
            children = children_by_parent.get(int(build_target.id), [])
            can_archive = bool(children) and any(
                bool(getattr(child, "required_for_archive", True) is not False)
                for child, _ in children
            )
            runs = (
                await self.db.execute(
                    select(ReleaseBuildRun)
                    .where(
                        ReleaseBuildRun.workflow_id == build_wf.id,
                        ReleaseBuildRun.created_at_remote >= now - timedelta(days=14),
                        ReleaseBuildRun.status.in_(list(SUCCESS_STATUSES)),
                    )
                    .order_by(ReleaseBuildRun.created_at_remote.desc())
                    .limit(40)
                )
            ).scalars().all()
            standard_runs: list[
                tuple[ReleaseBuildRun, ImageBuildMonitorPublication | None]
            ] = []
            for run in runs:
                publication = await self._ensure_publication(build_target, build_wf, run)
                if publication is not None and bool(
                    getattr(publication, "is_presmoke", False)
                ):
                    continue
                standard_runs.append((run, publication))
            if not can_archive:
                continue
            for index, (run, publication) in enumerate(standard_runs):
                if publication is None or publication.status != "published":
                    continue
                next_newer = standard_runs[index - 1][0] if index > 0 else None
                window_end = (
                    _as_utc(next_newer.created_at_remote)
                    if next_newer is not None
                    else None
                ) or now + timedelta(hours=36)
                smoke_items, all_green = await self._match_smoke_children(
                    children,
                    run,
                    window_end,
                    publication.images or [],
                )
                if not all_green:
                    continue
                archive_date = _local_date(
                    run.created_at_remote,
                    build_target.timezone,
                ) or now.date()
                branch = publication.source_branch or run.branch or "main"
                images = _enrich_publication_images(publication.images)
                image_tag = images[0].get("tag") if images else None
                archive = (
                    await self.db.execute(
                        select(ImageBuildMonitorArchive).where(
                            ImageBuildMonitorArchive.build_target_id == build_target.id,
                            ImageBuildMonitorArchive.build_run_id == run.github_run_id,
                        )
                    )
                ).scalar_one_or_none()
                is_new = archive is None
                if archive is None:
                    archive = ImageBuildMonitorArchive(
                        build_target_id=build_target.id,
                        build_run_id=run.github_run_id,
                    )
                    self.db.add(archive)
                archive.archive_date = archive_date
                archive.branch = branch
                archive.build_release_workflow_id = build_wf.id
                archive.build_run_attempt = max(int(run.run_attempt or 1), 1)
                archive.build_commit_sha = run.commit_sha
                archive.build_run_url = _run_url(build_wf, run)
                archive.image_tag = image_tag
                archive.report_url = publication.report_url
                archive.images = images
                archive.smoke_summary = smoke_items
                archive.archived_at = now
                await self.db.flush()
                if is_new:
                    summary["archives_created"] = summary.get("archives_created", 0) + 1

    async def get_lineage(
        self,
        days: int = 14,
        *,
        include_internal: bool = True,
    ) -> dict[str, Any]:
        rows = (
            await self.db.execute(
                select(ImageBuildMonitorTarget, ReleaseWorkflow)
                .join(ReleaseWorkflow, ReleaseWorkflow.id == ImageBuildMonitorTarget.release_workflow_id)
                .order_by(ReleaseWorkflow.repo_name, ReleaseWorkflow.workflow_name)
            )
        ).all()
        builds: list[tuple[ImageBuildMonitorTarget, ReleaseWorkflow]] = []
        children_by_parent: dict[int, list[tuple[ImageBuildMonitorTarget, ReleaseWorkflow]]] = {}
        for target, wf in rows:
            if _infer_target_kind(target, wf) == TARGET_KIND_BUILD:
                builds.append((target, wf))
            elif target.parent_target_id:
                children_by_parent.setdefault(int(target.parent_target_id), []).append((target, wf))

        now = datetime.now(UTC)
        start = now - timedelta(days=days)
        items: list[dict[str, Any]] = []
        failure_remote_budget = 4
        for build_target, build_wf in builds:
            children = children_by_parent.get(int(build_target.id), [])
            runs = (
                await self.db.execute(
                    select(ReleaseBuildRun)
                    .where(
                        ReleaseBuildRun.workflow_id == build_wf.id,
                        ReleaseBuildRun.created_at_remote >= start,
                    )
                    .order_by(ReleaseBuildRun.created_at_remote.desc())
                    .limit(40)
                )
            ).scalars().all()
            publication_by_run = {}
            for run in runs:
                publication_by_run[int(run.github_run_id)] = (
                    await self._get_publication_row(
                        int(build_target.id),
                        int(run.github_run_id),
                        max(int(run.run_attempt or 1), 1),
                    )
                )
            runs = [
                run
                for run in runs
                if not (
                    publication_by_run.get(int(run.github_run_id)) is not None
                    and bool(
                        getattr(
                            publication_by_run[int(run.github_run_id)],
                            "is_presmoke",
                            False,
                        )
                    )
                )
            ]
            archive_rows = (
                await self.db.execute(
                    select(ImageBuildMonitorArchive).where(
                        ImageBuildMonitorArchive.build_target_id == build_target.id,
                        ImageBuildMonitorArchive.build_run_id.in_(
                            [run.github_run_id for run in runs]
                        )
                        if runs
                        else [],
                    )
                )
            ).scalars().all() if runs else []
            archive_by_run = {row.build_run_id: row for row in archive_rows}
            analysis_map = await load_analysis_map(
                self.db,
                int(build_target.id),
                github_run_ids=[int(run.github_run_id) for run in runs],
            ) if runs else {}
            batches: list[dict[str, Any]] = []
            for index, run in enumerate(runs):
                publication = publication_by_run.get(int(run.github_run_id))
                next_newer = runs[index - 1] if index > 0 else None
                window_end = (
                    _as_utc(next_newer.created_at_remote)
                    if next_newer is not None
                    else None
                ) or now + timedelta(hours=36)
                smoke_items, all_green = await self._match_smoke_children(
                    children,
                    run,
                    window_end,
                    publication.images if publication is not None else [],
                )
                publication_ready = publication is not None and publication.status == "published"
                archive = archive_by_run.get(run.github_run_id)
                failure_summary = None
                if (run.status or "").lower() in {"failure", "timed_out", "startup_failure"}:
                    allow_remote = failure_remote_budget > 0
                    failure_summary = await self._build_failure_summary(
                        build_wf,
                        run,
                        allow_remote=allow_remote,
                    )
                    if allow_remote:
                        failure_remote_budget -= 1
                batches.append(
                    {
                        "archive_date": (
                            _local_date(run.created_at_remote, build_target.timezone)
                            or now.date()
                        ).isoformat(),
                        "branch": (
                            publication.source_branch
                            if publication is not None
                            else None
                        )
                        or run.branch
                        or "main",
                        "build_run": {
                            "github_run_id": run.github_run_id,
                            "run_attempt": max(int(run.run_attempt or 1), 1),
                            "status": run.status,
                            "display_title": run.display_title,
                            "commit_sha": run.commit_sha,
                            "created_at": _iso(run.created_at_remote),
                            "completed_at": _iso(run.completed_at_remote),
                            "url": _run_url(build_wf, run),
                        },
                        "publication": self._serialize_publication(
                            publication,
                            include_internal=include_internal,
                        ),
                        "failure_summary": failure_summary,
                        "analysis": analysis_map.get(
                            (
                                int(run.github_run_id),
                                max(int(run.run_attempt or 1), 1),
                            )
                        ),
                        "smoke_runs": [
                            filter_smoke_binding(
                                item,
                                include_internal=include_internal,
                            )
                            for item in smoke_items
                        ],
                        "all_green": bool(
                            publication_ready
                            and all_green
                            and (run.status or "").lower() in SUCCESS_STATUSES
                        ),
                        "archived": archive is not None,
                        "archive_id": archive.id if archive is not None else None,
                    }
                )
            items.append(
                {
                    "build_target_id": build_target.id,
                    "release_workflow_id": build_wf.id,
                    "repo_owner": build_wf.repo_owner,
                    "repo_name": build_wf.repo_name,
                    "workflow_name": build_wf.workflow_name,
                    "workflow_path": build_wf.workflow_path,
                    "children": [
                        {
                            "target_id": child.id,
                            "workflow_name": child_wf.workflow_name,
                            "image_target": child.image_target or _infer_image_target(child_wf),
                            "required": bool(
                                getattr(child, "required_for_archive", True) is not False
                            ),
                        }
                        for child, child_wf in children
                    ],
                    "batches": batches,
                }
            )
        return {"items": items}

    async def get_history(
        self,
        *,
        page: int = 1,
        page_size: int = 10,
        days_back: int = 365,
        include_internal: bool = True,
        archive_date: date | None = None,
        branch: str | None = None,
        search: str | None = None,
    ) -> dict[str, Any]:
        """Paginated daily image build history, including unarchived batches."""
        rows = (
            await self.db.execute(
                select(ImageBuildMonitorTarget, ReleaseWorkflow)
                .join(ReleaseWorkflow, ReleaseWorkflow.id == ImageBuildMonitorTarget.release_workflow_id)
                .order_by(ReleaseWorkflow.repo_name, ReleaseWorkflow.workflow_name)
            )
        ).all()
        builds: list[tuple[ImageBuildMonitorTarget, ReleaseWorkflow]] = []
        children_by_parent: dict[int, list[tuple[ImageBuildMonitorTarget, ReleaseWorkflow]]] = {}
        for target, wf in rows:
            if _infer_target_kind(target, wf) == TARGET_KIND_BUILD:
                builds.append((target, wf))
            elif target.parent_target_id:
                children_by_parent.setdefault(int(target.parent_target_id), []).append((target, wf))

        now = datetime.now(UTC)
        start = now - timedelta(days=max(int(days_back), 1))
        entries: list[dict[str, Any]] = []
        for build_target, build_wf in builds:
            children = children_by_parent.get(int(build_target.id), [])
            runs = (
                await self.db.execute(
                    select(ReleaseBuildRun)
                    .where(
                        ReleaseBuildRun.workflow_id == build_wf.id,
                        ReleaseBuildRun.created_at_remote >= start,
                    )
                    .order_by(ReleaseBuildRun.created_at_remote.desc())
                    .limit(600)
                )
            ).scalars().all()
            publication_rows = (
                await self.db.execute(
                    select(ImageBuildMonitorPublication).where(
                        ImageBuildMonitorPublication.target_id == build_target.id,
                        ImageBuildMonitorPublication.github_run_id.in_(
                            [int(run.github_run_id) for run in runs]
                        )
                        if runs
                        else [],
                    )
                )
            ).scalars().all() if runs else []
            publication_map = {
                (int(row.github_run_id), int(row.run_attempt or 1)): row
                for row in publication_rows
            }
            standard_runs: list[tuple[ReleaseBuildRun, ImageBuildMonitorPublication | None]] = []
            for run in runs:
                publication = publication_map.get(
                    (int(run.github_run_id), int(run.run_attempt or 1))
                )
                if publication is not None and bool(
                    getattr(publication, "is_presmoke", False)
                ):
                    continue
                standard_runs.append((run, publication))
            for index, (run, publication) in enumerate(standard_runs):
                next_newer = standard_runs[index - 1][0] if index > 0 else None
                window_end = (
                    _as_utc(next_newer.created_at_remote)
                    if next_newer is not None
                    else None
                ) or now + timedelta(hours=36)
                entries.append(
                    {
                        "created_at": _as_utc(run.created_at_remote),
                        "archive_date": (
                            _local_date(run.created_at_remote, build_target.timezone)
                            or now.date()
                        ),
                        "branch": (
                            (publication.source_branch if publication is not None else None)
                            or run.branch
                            or "main"
                        ),
                        "target": build_target,
                        "workflow": build_wf,
                        "children": children,
                        "run": run,
                        "publication": publication,
                        "window_end": window_end,
                    }
                )
        entries.sort(
            key=lambda item: item["created_at"]
            or datetime(1970, 1, 1, tzinfo=UTC),
            reverse=True,
        )
        all_dates = sorted(
            {item["archive_date"].isoformat() for item in entries},
            reverse=True,
        )
        all_branches = sorted({item["branch"] for item in entries})
        if archive_date is not None:
            entries = [item for item in entries if item["archive_date"] == archive_date]
        if branch:
            entries = [item for item in entries if item["branch"] == branch]
        if search and search.strip():
            term = search.strip().lower()
            filtered_entries = []
            for item in entries:
                run = item["run"]
                workflow = item["workflow"]
                haystack = " ".join([
                    str(workflow.workflow_name or ""),
                    str(workflow.workflow_path or ""),
                    str(workflow.repo_owner or ""),
                    str(workflow.repo_name or ""),
                    str(item["branch"] or ""),
                    str(run.display_title or ""),
                    str(run.commit_sha or ""),
                    str(item["archive_date"]),
                ]).lower()
                if term in haystack:
                    filtered_entries.append(item)
            entries = filtered_entries
        total = len(entries)
        start_index = max(page - 1, 0) * page_size
        page_entries = entries[start_index:start_index + page_size]

        page_target_ids = {int(item["target"].id) for item in page_entries}
        page_run_ids = {int(item["run"].github_run_id) for item in page_entries}
        archive_rows = (
            await self.db.execute(
                select(ImageBuildMonitorArchive).where(
                    ImageBuildMonitorArchive.build_target_id.in_(page_target_ids),
                    ImageBuildMonitorArchive.build_run_id.in_(page_run_ids),
                )
            )
        ).scalars().all() if page_entries else []
        archive_map = {
            (int(row.build_target_id), int(row.build_run_id)): row
            for row in archive_rows
        }
        analysis_by_target: dict[int, dict[tuple[int, int], dict[str, Any]]] = {}
        for target_id in page_target_ids:
            run_ids = [
                int(entry["run"].github_run_id)
                for entry in page_entries
                if int(entry["target"].id) == target_id
            ]
            analysis_by_target[target_id] = await load_analysis_map(
                self.db,
                target_id,
                github_run_ids=run_ids,
            )

        items: list[dict[str, Any]] = []
        failure_remote_budget = 6
        for entry in page_entries:
            build_target = entry["target"]
            build_wf = entry["workflow"]
            run = entry["run"]
            publication = entry["publication"]
            children = entry["children"]
            smoke_items, all_green = await self._match_smoke_children(
                children,
                run,
                entry["window_end"],
                publication.images if publication is not None else [],
            )
            publication_ready = (
                publication is not None and publication.status == "published"
            )
            archive = archive_map.get(
                (int(build_target.id), int(run.github_run_id))
            )
            failure_summary = None
            if (run.status or "").lower() in {"failure", "timed_out", "startup_failure"}:
                allow_remote = failure_remote_budget > 0
                failure_summary = await self._build_failure_summary(
                    build_wf,
                    run,
                    allow_remote=allow_remote,
                )
                if allow_remote:
                    failure_remote_budget -= 1
            items.append(
                {
                    "group": {
                        "build_target_id": build_target.id,
                        "release_workflow_id": build_wf.id,
                        "repo_owner": build_wf.repo_owner,
                        "repo_name": build_wf.repo_name,
                        "workflow_name": build_wf.workflow_name,
                        "workflow_path": build_wf.workflow_path,
                        "children": [
                            {
                                "target_id": child.id,
                                "workflow_name": child_wf.workflow_name,
                                "image_target": child.image_target
                                or _infer_image_target(child_wf),
                                "required": bool(
                                    getattr(child, "required_for_archive", True)
                                    is not False
                                ),
                            }
                            for child, child_wf in children
                        ],
                    },
                    "batch": {
                        "archive_date": (
                            _local_date(run.created_at_remote, build_target.timezone)
                            or now.date()
                        ).isoformat(),
                        "branch": (
                            publication.source_branch
                            if publication is not None
                            else None
                        )
                        or run.branch
                        or "main",
                        "build_run": {
                            "github_run_id": run.github_run_id,
                            "run_attempt": max(int(run.run_attempt or 1), 1),
                            "status": run.status,
                            "display_title": run.display_title,
                            "commit_sha": run.commit_sha,
                            "created_at": _iso(run.created_at_remote),
                            "completed_at": _iso(run.completed_at_remote),
                            "url": _run_url(build_wf, run),
                        },
                        "publication": self._serialize_publication(
                            publication,
                            include_internal=include_internal,
                        ),
                        "failure_summary": failure_summary,
                        "analysis": analysis_by_target.get(
                            int(build_target.id), {}
                        ).get(
                            (
                                int(run.github_run_id),
                                max(int(run.run_attempt or 1), 1),
                            )
                        ),
                        "smoke_runs": [
                            filter_smoke_binding(
                                item,
                                include_internal=include_internal,
                            )
                            for item in smoke_items
                        ],
                        "all_green": bool(
                            publication_ready
                            and all_green
                            and (run.status or "").lower() in SUCCESS_STATUSES
                        ),
                        "archived": archive is not None,
                        "archive_id": archive.id if archive is not None else None,
                    },
                }
            )
        return {
            "total": total,
            "page": page,
            "page_size": page_size,
            "items": items,
            "branches": all_branches,
            "dates": all_dates,
        }

    @staticmethod
    def _serialize_archive(
        archive: ImageBuildMonitorArchive,
        target: ImageBuildMonitorTarget,
        wf: ReleaseWorkflow,
        *,
        include_internal: bool = True,
    ) -> dict[str, Any]:
        return {
            "id": archive.id,
            "archive_date": archive.archive_date.isoformat() if archive.archive_date else None,
            "branch": archive.branch,
            "build_target_id": target.id,
            "repo_owner": wf.repo_owner,
            "repo_name": wf.repo_name,
            "build_workflow_name": wf.workflow_name,
            "build_release_workflow_id": archive.build_release_workflow_id,
            "build_run_id": archive.build_run_id,
            "build_run_attempt": int(archive.build_run_attempt or 1),
            "build_commit_sha": archive.build_commit_sha,
            "build_run_url": archive.build_run_url,
            "image_tag": archive.image_tag,
            "report_url": archive.report_url,
            "images": serialize_images_for_view(
                _enrich_publication_images(archive.images),
                include_internal=include_internal,
            ),
            "smoke_summary": [
                filter_smoke_binding(
                    item,
                    include_internal=include_internal,
                )
                for item in (archive.smoke_summary or [])
                if isinstance(item, dict)
            ],
            "archived_at": _iso(archive.archived_at),
        }

    async def list_archives(
        self,
        *,
        page: int = 1,
        page_size: int = 20,
        include_internal: bool = True,
    ) -> dict[str, Any]:
        total = int(
            (
                await self.db.execute(
                    select(func.count(ImageBuildMonitorArchive.id))
                )
            ).scalar_one()
        )
        rows = (
            await self.db.execute(
                select(ImageBuildMonitorArchive, ImageBuildMonitorTarget, ReleaseWorkflow)
                .join(
                    ImageBuildMonitorTarget,
                    ImageBuildMonitorTarget.id == ImageBuildMonitorArchive.build_target_id,
                )
                .join(
                    ReleaseWorkflow,
                    ReleaseWorkflow.id == ImageBuildMonitorTarget.release_workflow_id,
                )
                .order_by(
                    ImageBuildMonitorArchive.archive_date.desc(),
                    ImageBuildMonitorArchive.archived_at.desc(),
                )
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        ).all()
        return {
            "total": total,
            "page": page,
            "page_size": page_size,
            "items": [
                self._serialize_archive(
                    archive,
                    target,
                    wf,
                    include_internal=include_internal,
                )
                for archive, target, wf in rows
            ],
        }

    @staticmethod
    def _parse_job_summary(raw: Any) -> dict[str, Any]:
        if isinstance(raw, dict):
            return raw
        try:
            parsed = json.loads(raw or "{}")
        except (TypeError, ValueError):
            return {}
        return parsed if isinstance(parsed, dict) else {}

    # ------------------------------------------------------------------
    # Alert queries
    # ------------------------------------------------------------------

    async def list_alerts(
        self,
        *,
        status: str | None = None,
        alert_type: str | None = None,
        release_workflow_id: int | None = None,
        start_time: str | None = None,
        end_time: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> dict[str, Any]:
        conditions = []
        if status:
            if status == "unresolved":
                conditions.append(ImageBuildAlert.status != "resolved")
            else:
                conditions.append(ImageBuildAlert.status == status)
        if alert_type:
            conditions.append(ImageBuildAlert.alert_type == alert_type)
        if release_workflow_id:
            conditions.append(ImageBuildAlert.release_workflow_id == release_workflow_id)
        start_dt = _parse_gh_dt(start_time)
        if start_dt:
            conditions.append(ImageBuildAlert.first_detected_at >= start_dt)
        end_dt = _parse_gh_dt(end_time)
        if end_dt:
            conditions.append(ImageBuildAlert.first_detected_at <= end_dt)

        total = int(
            (
                await self.db.execute(
                    select(func.count(ImageBuildAlert.id)).where(*conditions)
                )
            ).scalar_one()
        )
        rows = (
            await self.db.execute(
                select(ImageBuildAlert, ReleaseWorkflow)
                .join(ReleaseWorkflow, ReleaseWorkflow.id == ImageBuildAlert.release_workflow_id)
                .where(*conditions)
                .order_by(ImageBuildAlert.first_detected_at.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        ).all()
        return {
            "total": total,
            "page": page,
            "page_size": page_size,
            "items": [self._serialize_alert(alert, wf) for alert, wf in rows],
        }

    @staticmethod
    def _serialize_alert(alert: ImageBuildAlert, wf: ReleaseWorkflow) -> dict[str, Any]:
        return {
            "id": alert.id,
            "target_id": alert.target_id,
            "release_workflow_id": alert.release_workflow_id,
            "repo_owner": wf.repo_owner,
            "repo_name": wf.repo_name,
            "workflow_name": wf.workflow_name,
            "github_run_id": alert.github_run_id,
            "alert_type": alert.alert_type,
            "severity": alert.severity,
            "status": alert.status,
            "title": alert.title,
            "message": alert.message,
            "run_url": alert.run_url,
            "branch": alert.branch,
            "event": alert.event,
            "first_detected_at": _iso(alert.first_detected_at),
            "last_detected_at": _iso(alert.last_detected_at),
            "resolved_at": _iso(alert.resolved_at),
            "resolved_by": alert.resolved_by,
            "notified_at": _iso(alert.notified_at),
            "last_notified_at": _iso(alert.last_notified_at),
            "notification_success": alert.notification_success,
            "notification_error": alert.notification_error,
            "details": alert.details,
        }

    async def _run_for_alert(self, alert: ImageBuildAlert) -> ReleaseBuildRun | None:
        if not alert.github_run_id:
            return None
        return (
            await self.db.execute(
                select(ReleaseBuildRun).where(
                    ReleaseBuildRun.workflow_id == alert.release_workflow_id,
                    ReleaseBuildRun.github_run_id == alert.github_run_id,
                )
            )
        ).scalar_one_or_none()

    @staticmethod
    def _failed_steps(raw_steps: Any) -> list[dict[str, Any]]:
        if isinstance(raw_steps, str):
            try:
                raw_steps = json.loads(raw_steps or "[]")
            except (TypeError, ValueError):
                raw_steps = []
        if not isinstance(raw_steps, list):
            return []
        result = []
        for step in raw_steps:
            if not isinstance(step, dict):
                continue
            status = str(step.get("conclusion") or step.get("status") or "").lower()
            if status in FAILED_STATUSES:
                result.append(
                    {
                        "name": step.get("name") or "",
                        "number": step.get("number"),
                        "status": status,
                        "duration": step.get("duration") or 0,
                    }
                )
        return result

    @classmethod
    def _group_to_failed_job(cls, group: ReleaseBuildGroup) -> dict[str, Any]:
        return {
            "name": group.group_name or group.sub_job_name or "未命名 Job",
            "target": group.target,
            "os": group.os_name,
            "phase": group.phase,
            "architecture": group.architecture,
            "status": group.status,
            "url": None,
            "failed_steps": cls._failed_steps(group.steps_json),
        }

    async def _failed_jobs_for_run(
        self,
        wf: ReleaseWorkflow,
        run: ReleaseBuildRun | None,
        *,
        allow_remote: bool = True,
    ) -> list[dict[str, Any]]:
        if run is None:
            return []
        groups = (
            await self.db.execute(
                select(ReleaseBuildGroup).where(ReleaseBuildGroup.run_id == run.id)
            )
        ).scalars().all()
        failed = [
            self._group_to_failed_job(group)
            for group in groups
            if str(group.status or "").lower() in FAILED_STATUSES
        ]
        if failed or not allow_remote or not run.github_run_id or not global_github_configured():
            return failed

        client = GitHubClient(
            owner=wf.repo_owner,
            repo=wf.repo_name,
        )
        try:
            jobs = await client.get_job_list(int(run.github_run_id))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Failed to fetch jobs for run %s: %s", run.github_run_id, exc)
            return []
        finally:
            await client.close()

        return [
            {
                "name": job.get("name") or "未命名 Job",
                "target": None,
                "os": None,
                "phase": None,
                "architecture": None,
                "status": str(job.get("conclusion") or job.get("status") or "").lower(),
                "url": job.get("html_url"),
                "failed_steps": self._failed_steps(job.get("steps") or []),
            }
            for job in jobs
            if str(job.get("conclusion") or job.get("status") or "").lower() in FAILED_STATUSES
        ]

    async def _build_failure_summary(
        self,
        wf: ReleaseWorkflow,
        run: ReleaseBuildRun,
        *,
        allow_remote: bool = True,
    ) -> dict[str, Any] | None:
        status = (run.status or "").lower()
        if status not in FAILED_STATUSES and status != "timed_out":
            return None
        failed_jobs = await self._failed_jobs_for_run(
            wf,
            run,
            allow_remote=allow_remote,
        )
        job_summary = self._parse_job_summary(run.conclusion_summary)
        parts: list[str] = []
        for job in failed_jobs[:6]:
            name = str(job.get("name") or "未命名 Job")
            job_status = str(job.get("status") or "-")
            steps = "、".join(
                str(step.get("name") or "-")
                for step in (job.get("failed_steps") or [])
                if step.get("name")
            )
            part = f"{name}[{job_status}]"
            if steps:
                part += f" 失败步骤：{steps}"
            parts.append(part)
        if len(failed_jobs) > 6:
            parts.append(f"另有 {len(failed_jobs) - 6} 个失败 Job")
        message = "；".join(parts)
        if not message:
            message = (
                f"run #{run.github_run_id} 执行失败"
                f"（状态 {run.status}，分支 {run.branch or '-'}）"
            )
        return {
            "status": run.status,
            "message": message,
            "failed_jobs": failed_jobs[:10],
            "job_summary": job_summary,
        }

    async def get_alert_detail(self, alert_id: int) -> dict[str, Any] | None:
        alert = await self.db.get(ImageBuildAlert, alert_id)
        if not alert:
            return None
        wf = await self.db.get(ReleaseWorkflow, alert.release_workflow_id)
        if not wf:
            return None
        run = await self._run_for_alert(alert)
        job_summary: dict[str, Any] = {}
        failed_jobs: list[dict[str, Any]] = []
        if alert.alert_type == "failure" and run is not None:
            try:
                job_summary = json.loads(run.conclusion_summary or "{}")
            except (TypeError, ValueError):
                job_summary = {}
            failed_jobs = await self._failed_jobs_for_run(wf, run)
        return {
            **self._serialize_alert(alert, wf),
            "job_summary": job_summary,
            "failed_jobs": failed_jobs,
            "run": (
                {
                    "github_run_id": run.github_run_id,
                    "status": run.status,
                    "event": run.event,
                    "branch": run.branch,
                    "commit_sha": run.commit_sha,
                    "created_at": _iso(run.created_at_remote),
                    "completed_at": _iso(run.completed_at_remote),
                    "wall_duration": run.wall_duration,
                    "num_jobs": run.num_jobs,
                    "url": _run_url(wf, run),
                }
                if run is not None
                else None
            ),
        }

    async def ack_alert(self, alert_id: int, operator: str) -> dict[str, Any] | None:
        alert = await self.db.get(ImageBuildAlert, alert_id)
        if not alert:
            return None
        if alert.status == "open":
            alert.status = "acknowledged"
        await self.db.commit()
        return await self._alert_with_workflow(alert)

    async def resolve_alert(self, alert_id: int, operator: str) -> dict[str, Any] | None:
        alert = await self.db.get(ImageBuildAlert, alert_id)
        if not alert:
            return None
        alert.status = "resolved"
        alert.resolved_at = datetime.now(UTC)
        alert.resolved_by = operator
        await self.db.commit()
        return await self._alert_with_workflow(alert)

    async def renotify_alert(self, alert_id: int) -> dict[str, Any] | None:
        alert = await self.db.get(ImageBuildAlert, alert_id)
        if not alert:
            return None
        target = await self.db.get(ImageBuildMonitorTarget, alert.target_id)
        wf = await self.db.get(ReleaseWorkflow, alert.release_workflow_id)
        if not target or not wf:
            return None
        await self._send_alerts_email(target, wf, [alert])
        await self.db.commit()
        return await self._alert_with_workflow(alert)

    async def send_test_email(
        self, recipients: list[str], target_id: int | None = None
    ) -> dict[str, Any]:
        """发送一封真实的测试告警邮件，用于本地校验邮件内容。"""
        target = await self.db.get(ImageBuildMonitorTarget, target_id) if target_id else None
        wf = (
            await self.db.get(ReleaseWorkflow, target.release_workflow_id)
            if target
            else None
        )
        if wf is None:
            wf = (
                await self.db.execute(
                    select(ReleaseWorkflow)
                    .where(
                        (ReleaseWorkflow.workflow_name.ilike("%image%"))
                        | (ReleaseWorkflow.workflow_path.ilike("%image%"))
                    )
                    .order_by(ReleaseWorkflow.id.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
        if wf is None:
            wf = (await self.db.execute(select(ReleaseWorkflow).limit(1))).scalar_one_or_none()
        if wf is None:
            wf = ReleaseWorkflow(
                repo_owner=settings.GITHUB_OWNER,
                repo_name=settings.GITHUB_REPO,
                workflow_name="Image Build Monitor Test",
                workflow_path=".github/workflows/schedule_image_build_and_push.yaml",
                workflow_id=0,
            )
        if target is None:
            target = ImageBuildMonitorTarget(
                release_workflow_id=wf.id or 0,
                notify_emails=recipients,
                cooldown_minutes=60,
            )
        else:
            target.notify_emails = recipients

        now = datetime.now(UTC)
        sample = ImageBuildAlert(
            target_id=target.id or 0,
            release_workflow_id=wf.id or 0,
            github_run_id=None,
            alert_type="failure",
            severity="critical",
            status="open",
            title=f"【测试】Workflow 执行失败：{wf.workflow_name}",
            message=(
                "这是一封测试邮件，用于验证定时 Workflow 监控告警的邮件格式与收件配置。"
                "真实告警会包含失败 run、分支、Job 汇总及 GitHub 链接。"
            ),
            run_url=f"https://github.com/{wf.repo_owner}/{wf.repo_name}/actions",
            branch="main",
            event="schedule",
            dedupe_key=f"test:{now.isoformat()}",
            first_detected_at=now,
            last_detected_at=now,
        )
        # 测试邮件必须走邮件通道，避免短信/语音渠道成功后被误判为“邮件已发送”
        await self._send_alerts_email(target, wf, [sample], force_email=True)
        return {
            "success": bool(sample.notification_success),
            "recipients": recipients,
            "error": sample.notification_error,
            "subject": (
                f"[vLLM Ascend Workflow 告警] {wf.repo_name}/{wf.workflow_name} - 执行失败"
            ),
        }

    async def _alert_with_workflow(self, alert: ImageBuildAlert) -> dict[str, Any]:
        wf = await self.db.get(ReleaseWorkflow, alert.release_workflow_id)
        assert wf is not None
        return self._serialize_alert(alert, wf)

    # ------------------------------------------------------------------
    # Overview
    # ------------------------------------------------------------------

    async def get_overview(self, days_back: int = 7) -> dict[str, Any]:
        since = datetime.now(UTC) - timedelta(days=days_back)
        targets = (
            await self.db.execute(
                select(ImageBuildMonitorTarget, ReleaseWorkflow)
                .join(ReleaseWorkflow, ReleaseWorkflow.id == ImageBuildMonitorTarget.release_workflow_id)
                .order_by(ReleaseWorkflow.repo_name, ReleaseWorkflow.workflow_name)
            )
        ).all()
        wf_ids = [wf.id for _, wf in targets]

        run_count = 0
        failed_count = 0
        if wf_ids:
            run_count = int(
                (
                    await self.db.execute(
                        select(func.count(ReleaseBuildRun.id)).where(
                            ReleaseBuildRun.workflow_id.in_(wf_ids),
                            ReleaseBuildRun.created_at_remote >= since,
                        )
                    )
                ).scalar_one()
            )
            failed_count = int(
                (
                    await self.db.execute(
                        select(func.count(ReleaseBuildRun.id)).where(
                            ReleaseBuildRun.workflow_id.in_(wf_ids),
                            ReleaseBuildRun.created_at_remote >= since,
                            ReleaseBuildRun.status.in_(FAILED_STATUSES),
                        )
                    )
                ).scalar_one()
            )

        alert_rows = (
            await self.db.execute(
                select(ImageBuildAlert).where(ImageBuildAlert.first_detected_at >= since)
            )
        ).scalars().all()
        by_type: dict[str, int] = {}
        by_status: dict[str, int] = {}
        for alert in alert_rows:
            by_type[alert.alert_type] = by_type.get(alert.alert_type, 0) + 1
            by_status[alert.status] = by_status.get(alert.status, 0) + 1

        total_open = int(
            (
                await self.db.execute(
                    select(func.count(ImageBuildAlert.id)).where(
                        ImageBuildAlert.status == "open"
                    )
                )
            ).scalar_one()
        )
        total_unresolved = int(
            (
                await self.db.execute(
                    select(func.count(ImageBuildAlert.id)).where(
                        ImageBuildAlert.status != "resolved"
                    )
                )
            ).scalar_one()
        )

        target_health = []
        for target, wf in targets:
            latest_run = (
                await self.db.execute(
                    select(ReleaseBuildRun)
                    .where(ReleaseBuildRun.workflow_id == wf.id)
                    .order_by(ReleaseBuildRun.created_at_remote.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
            open_count = int(
                (
                    await self.db.execute(
                        select(func.count(ImageBuildAlert.id)).where(
                            ImageBuildAlert.target_id == target.id,
                            ImageBuildAlert.status != "resolved",
                        )
                    )
                ).scalar_one()
            )
            target_health.append(
                self._serialize_target(target, wf, open_count, latest_run)
            )

        recent_alerts = (
            await self.db.execute(
                select(ImageBuildAlert, ReleaseWorkflow)
                .join(ReleaseWorkflow, ReleaseWorkflow.id == ImageBuildAlert.release_workflow_id)
                .order_by(ImageBuildAlert.first_detected_at.desc())
                .limit(10)
            )
        ).all()

        return {
            "days_back": days_back,
            "targets_total": len(targets),
            "targets_enabled": sum(1 for target, _ in targets if target.enabled),
            "runs_total": run_count,
            "failed_runs": failed_count,
            "alerts_total": len(alert_rows),
            "open_alerts": total_open,
            "unresolved_alerts": total_unresolved,
            "by_type": by_type,
            "by_status": by_status,
            "monitor_health": {
                "last_checked_at": _iso(
                    max(
                        (_as_utc(t.last_checked_at) for t, _ in targets if t.last_checked_at),
                        default=None,
                    )
                ),
                "last_success_at": _iso(
                    max(
                        (
                            _as_utc(t.last_check_success_at)
                            for t, _ in targets
                            if getattr(t, "last_check_success_at", None)
                        ),
                        default=None,
                    )
                ),
                "targets_with_error": sum(
                    1 for t, _ in targets if getattr(t, "last_check_error", None)
                ),
            },
            "target_health": target_health,
            "recent_alerts": [self._serialize_alert(a, wf) for a, wf in recent_alerts],
        }

    # ------------------------------------------------------------------
    # Evaluation
    # ------------------------------------------------------------------

    async def evaluate_all(self, sync_remote: bool = False) -> dict[str, Any]:
        all_targets = (
            await self.db.execute(
                select(ImageBuildMonitorTarget, ReleaseWorkflow)
                .join(ReleaseWorkflow, ReleaseWorkflow.id == ImageBuildMonitorTarget.release_workflow_id)
                .where(ReleaseWorkflow.enabled.is_(True))
            )
        ).all()
        targets = [(target, wf) for target, wf in all_targets if target.enabled]
        summary = {
            "targets": len(targets),
            "synced_runs": 0,
            "created": 0,
            "notified": 0,
            "resolved": 0,
            "archives_created": 0,
            "errors": [],
        }
        health_errors: dict[int, str | None] = {}
        for target, wf in all_targets:
            enabled = bool(target.enabled)
            target_id = target.id
            target_error: str | None = None
            try:
                if sync_remote:
                    try:
                        summary["synced_runs"] += await self._sync_recent_runs(
                            wf,
                            days_back=max(int(target.lookback_days or 2), 2),
                            target_id=target.id,
                        )
                    except Exception as exc:  # noqa: BLE001
                        logger.warning(
                            "Failed to refresh GitHub runs for workflow %s: %s",
                            wf.id,
                            exc,
                        )
                        target_error = f"GitHub 同步失败: {exc}"
                        summary["errors"].append(f"{wf.workflow_name} 同步 GitHub 失败: {exc}")
                if enabled:
                    stats = await self._evaluate_target(target, wf)
                    summary["created"] += stats["created"]
                    summary["notified"] += stats["notified"]
                    summary["resolved"] += stats["resolved"]
            except Exception as exc:  # noqa: BLE001
                target_error = str(exc)
                logger.error(
                    "Image build monitor evaluation failed for workflow %s: %s",
                    wf.id,
                    exc,
                    exc_info=True,
                )
                summary["errors"].append(f"{wf.workflow_name}: {exc}")
                await self.db.rollback()
            if enabled:
                health_errors[target_id] = target_error

        try:
            await self._evaluate_lineage(summary)
            await self.db.commit()
        except Exception as exc:  # noqa: BLE001
            logger.error("Image build monitor archive evaluation failed: %s", exc, exc_info=True)
            summary["errors"].append(f"归档评估失败: {exc}")
            await self.db.rollback()

        now = datetime.now(UTC)
        for target_id, error in health_errors.items():
            row = await self.db.get(ImageBuildMonitorTarget, target_id)
            if not row:
                continue
            row.last_checked_at = now
            if error:
                row.last_check_error = error
            else:
                row.last_check_success_at = now
                row.last_check_error = None
        await self.db.commit()
        return summary

    @staticmethod
    def _serialize_retry_event(event: ImageBuildMonitorRetryEvent) -> dict[str, Any]:
        return {
            "id": event.id,
            "from_attempt": event.from_attempt,
            "to_attempt": event.to_attempt,
            "trigger_type": event.trigger_type,
            "status": event.status,
            "requested_by": event.requested_by,
            "error": event.error,
            "created_at": _iso(event.created_at),
            "updated_at": _iso(event.updated_at),
        }

    async def _record_observed_retry(
        self,
        target_id: int,
        wf: ReleaseWorkflow,
        github_run_id: int,
        from_attempt: int,
        to_attempt: int,
    ) -> None:
        existing = (
            await self.db.execute(
                select(ImageBuildMonitorRetryEvent).where(
                    ImageBuildMonitorRetryEvent.target_id == target_id,
                    ImageBuildMonitorRetryEvent.github_run_id == github_run_id,
                    ImageBuildMonitorRetryEvent.from_attempt == from_attempt,
                )
            )
        ).scalars().first()
        if existing is not None:
            return
        action_log = (
            await self.db.execute(
                select(WorkflowActionLog)
                .where(
                    WorkflowActionLog.action == "失败用例重跑",
                    WorkflowActionLog.workflow_path.like(
                        f'%"run_id":"{github_run_id}"%'
                    ),
                )
                .order_by(WorkflowActionLog.created_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        event = ImageBuildMonitorRetryEvent(
            target_id=target_id,
            release_workflow_id=wf.id,
            github_run_id=github_run_id,
            from_attempt=from_attempt,
            to_attempt=to_attempt,
            trigger_type="manual" if action_log is not None else "external",
            status="observed",
            requested_by=action_log.username if action_log is not None else None,
            details={
                "action_log_id": action_log.id if action_log is not None else None
            },
        )
        try:
            async with self.db.begin_nested():
                self.db.add(event)
                await self.db.flush()
        except IntegrityError:
            logger.info(
                "Retry event already recorded for run %s attempt %s",
                github_run_id,
                from_attempt,
            )

    async def _maybe_auto_retry_failure(
        self,
        target: ImageBuildMonitorTarget,
        wf: ReleaseWorkflow,
        run: ReleaseBuildRun,
        now: datetime,
    ) -> str:
        if not bool(getattr(target, "auto_retry_enabled", False)):
            return "disabled"
        max_attempts = max(int(getattr(target, "auto_retry_max_attempts", 2) or 0), 0)
        if max_attempts <= 0:
            return "disabled"
        if (run.status or "").lower() not in {"failure", "timed_out"}:
            return "ineligible"
        attempt = max(int(run.run_attempt or 1), 1)
        events = (
            await self.db.execute(
                select(ImageBuildMonitorRetryEvent)
                .where(
                    ImageBuildMonitorRetryEvent.target_id == target.id,
                    ImageBuildMonitorRetryEvent.github_run_id == run.github_run_id,
                )
                .order_by(ImageBuildMonitorRetryEvent.created_at.asc())
            )
        ).scalars().all()
        auto_events = [event for event in events if event.trigger_type == "auto"]
        if len(auto_events) >= max_attempts:
            return "exhausted"
        current = next(
            (
                event
                for event in auto_events
                if int(event.from_attempt) == attempt
            ),
            None,
        )
        if current is not None:
            if current.status in {"requested", "submitted", "uncertain", "accepted"}:
                created = _as_utc(current.created_at)
                if (
                    current.status in {"requested", "submitted", "uncertain"}
                    and created is not None
                    and now - created > timedelta(minutes=30)
                ):
                    current.status = "failed"
                    current.error = "未观察到 GitHub run_attempt 增加"
                    await self.db.commit()
                    return "failed"
                return "retrying"
            return "failed"
        completed = _as_utc(run.completed_at_remote) or _as_utc(run.created_at_remote)
        delay = timedelta(
            minutes=max(int(getattr(target, "auto_retry_delay_minutes", 5) or 0), 0)
        )
        if completed is not None and now < completed + delay:
            return "waiting"
        endpoint = (
            f"/repos/{wf.repo_owner}/{wf.repo_name}/actions/runs/"
            f"{int(run.github_run_id)}/rerun-failed-jobs"
        )
        try:
            credential = await get_github_credential(self.db)
            check_github_request_allowed("POST", endpoint, await get_github_policy(self.db))
        except Exception as exc:  # noqa: BLE001
            event = ImageBuildMonitorRetryEvent(
                target_id=target.id,
                release_workflow_id=wf.id,
                github_run_id=run.github_run_id,
                from_attempt=attempt,
                to_attempt=attempt + 1,
                trigger_type="auto",
                status="failed",
                requested_by="system:image-monitor",
                error=str(exc)[:1000],
            )
            try:
                async with self.db.begin_nested():
                    self.db.add(event)
                    await self.db.flush()
            except IntegrityError:
                return "retrying"
            await self.db.commit()
            return "failed"

        event = ImageBuildMonitorRetryEvent(
            target_id=target.id,
            release_workflow_id=wf.id,
            github_run_id=run.github_run_id,
            from_attempt=attempt,
            to_attempt=attempt + 1,
            trigger_type="auto",
            status="requested",
            requested_by="system:image-monitor",
        )
        try:
            async with self.db.begin_nested():
                self.db.add(event)
                await self.db.flush()
        except IntegrityError:
            return "retrying"
        await self.db.commit()

        status_code, body, error = await _github_request(
            credential,
            "POST",
            endpoint,
            audit_source="image_build_monitor_auto_retry",
        )
        uncertain = isinstance(error, _UncertainSubmission)
        if status_code is not None and 200 <= status_code < 300 and not error:
            event.status = "submitted"
            event.error = None
        elif uncertain or status_code is None:
            event.status = "uncertain"
            event.error = str(error)[:1000] if error else "提交状态未确认"
        else:
            reason = ""
            if isinstance(body, dict) and body.get("message"):
                reason = str(body["message"])
            elif error:
                reason = str(error)
            elif status_code is not None:
                reason = f"HTTP {status_code}"
            event.status = "failed"
            event.error = reason[:1000] or "GitHub 拒绝了自动重试请求"
        self.db.add(
            WorkflowActionLog(
                username="system:image-monitor",
                action="自动重试失败Job",
                workflow_path=json.dumps(
                    {
                        "repository": f"{wf.repo_owner}/{wf.repo_name}",
                        "workflow": wf.workflow_name[:200],
                        "run_id": str(run.github_run_id),
                        "from_attempt": attempt,
                        "to_attempt": attempt + 1,
                        "status": event.status,
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                )[:500],
                command_text=(
                    f"自动重试镜像构建 · {wf.workflow_name} "
                    f"(Run #{run.github_run_id}, Attempt {attempt} -> {attempt + 1})"
                ),
            )
        )
        await self.db.commit()
        logger.info(
            "Auto retry requested target=%s run=%s attempt=%s status=%s",
            target.id,
            run.github_run_id,
            attempt,
            event.status,
        )
        return "retrying" if event.status in {"submitted", "uncertain"} else "failed"

    async def _maybe_auto_analyze_latest_failure(
        self,
        target: ImageBuildMonitorTarget,
        wf: ReleaseWorkflow,
        runs: list[ReleaseBuildRun],
        retry_hold_runs: set[int],
        now: datetime,
    ) -> bool:
        if not settings.IMAGE_BUILD_MONITOR_AUTO_ANALYZE_ENABLED:
            return False
        if _infer_target_kind(target, wf) != TARGET_KIND_BUILD:
            return False
        latest = max(
            runs,
            key=lambda run: (
                _as_utc(run.completed_at_remote)
                or _as_utc(run.created_at_remote)
                or datetime(1970, 1, 1, tzinfo=UTC)
            ),
            default=None,
        )
        if latest is None:
            return False
        status = (latest.status or "").lower()
        if status not in {"failure", "timed_out", "startup_failure"}:
            return False
        if int(latest.github_run_id) in retry_hold_runs:
            return False
        finished_at = _as_utc(latest.completed_at_remote) or _as_utc(
            latest.created_at_remote
        )
        max_age = timedelta(
            hours=max(int(settings.IMAGE_BUILD_MONITOR_AUTO_ANALYZE_MAX_AGE_HOURS or 24), 1)
        )
        if finished_at is None or finished_at < now - max_age:
            return False
        attempt = max(int(latest.run_attempt or 1), 1)
        try:
            async with SessionLocal() as analysis_db:
                service = ImageBuildRunAnalysisService(analysis_db)
                existing = await service.get_analysis(
                    int(target.id),
                    int(latest.github_run_id),
                    attempt,
                )
                if existing is not None:
                    status = str(existing.get("status") or "")
                    updated = None
                    if existing.get("updated_at"):
                        try:
                            updated = _as_utc(datetime.fromisoformat(str(existing["updated_at"])))
                        except ValueError:
                            updated = None
                    if status == "completed":
                        return False
                    if status in {"pending", "analyzing"}:
                        if updated is None or now - updated <= STALE_AFTER:
                            return False
                    elif status == "failed":
                        error_text = str(existing.get("error") or "")
                        retryable = any(
                            marker in error_text
                            for marker in ("超时", "执行进程", "重启", "租约", "timeout", "interrupted")
                        )
                        if not retryable:
                            return False
                        if updated is not None and now - updated < timedelta(minutes=10):
                            return False
                await service.start_analysis(
                    int(target.id),
                    int(latest.github_run_id),
                    attempt,
                    user="system:image-monitor-auto",
                )
            logger.info(
                "Auto AI analysis queued target=%s run=%s attempt=%s",
                target.id,
                latest.github_run_id,
                attempt,
            )
            return True
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Failed to queue auto AI analysis target=%s run=%s: %s",
                target.id,
                latest.github_run_id,
                exc,
            )
            return False

    async def _sync_recent_runs(
        self,
        wf: ReleaseWorkflow,
        days_back: int = 2,
        *,
        target_id: int | None = None,
    ) -> int:
        """通过真实 GitHub API 拉取目标 workflow 最近运行并落库。"""
        client = GitHubClient(
            owner=wf.repo_owner,
            repo=wf.repo_name,
        )
        try:
            runs = await client.get_workflow_runs(
                str(wf.workflow_id),
                per_page=50,
                days_back=days_back,
            )
        finally:
            await client.close()

        synced = 0
        for run in runs:
            github_run_id = run.get("id")
            if not github_run_id:
                continue
            try:
                run_attempt = max(int(run.get("run_attempt") or 1), 1)
            except (TypeError, ValueError):
                run_attempt = 1
            record = (
                await self.db.execute(
                    select(ReleaseBuildRun).where(
                        ReleaseBuildRun.workflow_id == wf.id,
                        ReleaseBuildRun.github_run_id == github_run_id,
                    )
                )
            ).scalar_one_or_none()
            previous_attempt = (
                max(int(record.run_attempt or 1), 1)
                if record is not None
                else None
            )
            created_at = _parse_gh_dt(run.get("created_at"))
            started_at = _parse_gh_dt(run.get("run_started_at") or run.get("created_at"))
            completed_at = _parse_gh_dt(run.get("updated_at"))
            status = run.get("conclusion") or run.get("status") or ""
            wall_duration = (
                max(0.0, (completed_at - created_at).total_seconds())
                if completed_at and created_at
                else 0.0
            )
            if record is None:
                record = ReleaseBuildRun(
                    workflow_id=wf.id,
                    github_run_id=github_run_id,
                )
                self.db.add(record)
            record.run_attempt = run_attempt
            record.status = status
            record.event = run.get("event") or ""
            record.display_title = (
                run.get("display_title") or run.get("name") or ""
            )[:500]
            record.branch = run.get("head_branch") or run.get("head_tag") or ""
            record.commit_sha = run.get("head_sha") or ""
            record.created_at_remote = created_at
            record.started_at_remote = started_at
            record.completed_at_remote = completed_at
            record.wall_duration = wall_duration
            record.num_jobs = record.num_jobs or 0
            record.conclusion_summary = record.conclusion_summary or "{}"
            if (
                target_id is not None
                and previous_attempt is not None
                and run_attempt > previous_attempt
            ):
                await self._record_observed_retry(
                    target_id,
                    wf,
                    github_run_id,
                    previous_attempt,
                    run_attempt,
                )
            synced += 1
        wf.last_sync_at = datetime.now(UTC)
        await self.db.commit()
        return synced

    async def _evaluate_target(
        self, target: ImageBuildMonitorTarget, wf: ReleaseWorkflow
    ) -> dict[str, int]:
        now = datetime.now(UTC)
        lookback = max(int(target.lookback_days or 2), 1)
        window_start = now - timedelta(days=lookback)

        # 首次启用只回看最近 24h 的失败，避免一次性刷出历史告警。
        failure_since = window_start
        # 失败判定以「完成时间」为准，避免长时间构建（创建早、失败晚）
        # 因创建时间落后于上次检测窗口而永远漏报；同时只在最近 24h 内补报，
        # 防止首次启用时刷出大量历史告警（dedupe_key 已保证不重复）。
        failure_since = max(window_start, now - timedelta(hours=24))

        runs = (
            await self.db.execute(
                select(ReleaseBuildRun)
                .where(
                    ReleaseBuildRun.workflow_id == wf.id,
                    or_(
                        ReleaseBuildRun.created_at_remote >= window_start,
                        ReleaseBuildRun.completed_at_remote >= failure_since,
                    ),
                )
                .order_by(ReleaseBuildRun.created_at_remote.desc())
            )
        ).scalars().all()

        open_alerts = (
            await self.db.execute(
                select(ImageBuildAlert).where(
                    ImageBuildAlert.target_id == target.id,
                    ImageBuildAlert.status != "resolved",
                )
            )
        ).scalars().all()
        open_by_key = {alert.dedupe_key: alert for alert in open_alerts}

        all_keys = set((
                await self.db.execute(
                    select(ImageBuildAlert.dedupe_key).where(
                        ImageBuildAlert.target_id == target.id
                    )
                )
            ).scalars().all())

        created = 0
        to_notify: list[ImageBuildAlert] = []
        retry_hold_runs: set[int] = set()
        if bool(getattr(target, "auto_retry_enabled", False)):
            for run in runs:
                status = (run.status or "").lower()
                created_at = _as_utc(run.created_at_remote)
                event_time = _as_utc(run.completed_at_remote) or created_at
                if (
                    status not in {"failure", "timed_out"}
                    or event_time is None
                    or event_time < failure_since
                ):
                    continue
                if not _in_monitor_window(event_time, target):
                    continue
                outcome = await self._maybe_auto_retry_failure(target, wf, run, now)
                if outcome in {"retrying", "waiting"}:
                    retry_hold_runs.add(int(run.github_run_id))
        await self._maybe_auto_analyze_latest_failure(
            target,
            wf,
            runs,
            retry_hold_runs,
            now,
        )

        # ---- failure ----
        if target.notify_on_failure:
            for run in runs:
                status = (run.status or "").lower()
                created_at = _as_utc(run.created_at_remote)
                event_time = _as_utc(run.completed_at_remote) or created_at
                if status not in FAILED_STATUSES or event_time is None or event_time < failure_since:
                    continue
                if not _in_monitor_window(event_time, target):
                    continue
                if int(run.github_run_id) in retry_hold_runs:
                    continue
                key = f"failure:{wf.id}:{run.github_run_id}"
                existing = open_by_key.get(key)
                if existing:
                    existing.last_detected_at = now
                    self._maybe_collect_notification(existing, target, now, to_notify)
                    continue
                if key in all_keys:
                    continue
                auto_retry_count = int(
                    (
                        await self.db.execute(
                            select(func.count(ImageBuildMonitorRetryEvent.id)).where(
                                ImageBuildMonitorRetryEvent.target_id == target.id,
                                ImageBuildMonitorRetryEvent.github_run_id
                                == run.github_run_id,
                                ImageBuildMonitorRetryEvent.trigger_type == "auto",
                            )
                        )
                    ).scalar_one()
                )
                failure_message = self._failure_message(wf, run)
                if auto_retry_count > 0:
                    failure_message += f" 已自动重试 {auto_retry_count} 次仍失败。"
                alert = ImageBuildAlert(
                    target_id=target.id,
                    release_workflow_id=wf.id,
                    github_run_id=run.github_run_id,
                    alert_type="failure",
                    severity="critical",
                    status="open",
                    title=f"Workflow 执行失败：{wf.workflow_name}",
                    message=failure_message,
                    run_url=_run_url(wf, run),
                    branch=run.branch,
                    event=run.event,
                    dedupe_key=key,
                    first_detected_at=now,
                    last_detected_at=now,
                    details={
                        "status": run.status,
                        "commit_sha": run.commit_sha,
                        "conclusion_summary": run.conclusion_summary,
                        "run_attempt": int(run.run_attempt or 1),
                        "auto_retry_count": auto_retry_count,
                    },
                )
                self.db.add(alert)
                await self.db.flush()
                all_keys.add(key)
                open_by_key[key] = alert
                to_notify.append(alert)
                created += 1

        # ---- stuck ----
        if target.notify_on_stuck:
            stuck_before = now - timedelta(minutes=max(int(target.stuck_threshold_minutes or 180), 5))
            for run in runs:
                status = (run.status or "").lower()
                created_at = _as_utc(run.created_at_remote)
                if status not in ACTIVE_STATUSES or not created_at or created_at > stuck_before:
                    continue
                if not _in_monitor_window(created_at, target):
                    continue
                key = f"stuck:{wf.id}:{run.github_run_id}"
                existing = open_by_key.get(key)
                if existing:
                    existing.last_detected_at = now
                    self._maybe_collect_notification(existing, target, now, to_notify)
                    continue
                if key in all_keys:
                    continue
                minutes = int((now - created_at).total_seconds() // 60)
                alert = ImageBuildAlert(
                    target_id=target.id,
                    release_workflow_id=wf.id,
                    github_run_id=run.github_run_id,
                    alert_type="stuck",
                    severity="warning",
                    status="open",
                    title=f"Workflow 长时间未完成：{wf.workflow_name}",
                    message=f"run #{run.github_run_id} 已持续 {minutes} 分钟（状态 {run.status}），超过阈值 {target.stuck_threshold_minutes} 分钟。",
                    run_url=_run_url(wf, run),
                    branch=run.branch,
                    event=run.event,
                    dedupe_key=key,
                    first_detected_at=now,
                    last_detected_at=now,
                    details={"status": run.status, "running_minutes": minutes},
                )
                self.db.add(alert)
                await self.db.flush()
                all_keys.add(key)
                open_by_key[key] = alert
                to_notify.append(alert)
                created += 1

        # ---- missing schedule ----
        prev_fire = None
        has_scheduled_run = False
        if target.notify_on_missing and target.schedule_cron:
            prev_fire = _previous_fire_time(target.schedule_cron, target.timezone, now)
            if prev_fire and _in_monitor_window(prev_fire, target):
                grace_end = prev_fire + timedelta(minutes=max(int(target.grace_minutes or 30), 0))
                has_scheduled_run = self._schedule_fulfilled(runs, prev_fire)
                if now >= grace_end and not has_scheduled_run:
                    key = f"missing:{wf.id}:{prev_fire.isoformat()}"
                    existing = open_by_key.get(key)
                    if existing is None:
                        # 同一 workflow 已存在未恢复的 missing 告警时复用，
                        # 避免每天同一个未触发问题重复生成新告警。
                        existing = next(
                            (
                                a
                                for a in open_by_key.values()
                                if a.alert_type == "missing"
                                and a.release_workflow_id == wf.id
                                and a.status != "resolved"
                            ),
                            None,
                        )
                    if existing:
                        existing.last_detected_at = now
                        existing.message = (
                            f"期望触发时间 {prev_fire.isoformat()}（{target.timezone}），"
                            f"已超过 {target.grace_minutes} 分钟容忍窗口，未发现 event=schedule 的运行记录。"
                        )
                        existing.details = {
                            "schedule_cron": target.schedule_cron,
                            "expected_fire_at": prev_fire.isoformat(),
                            "grace_minutes": target.grace_minutes,
                        }
                        self._maybe_collect_notification(existing, target, now, to_notify)
                    elif key not in all_keys:
                        alert = ImageBuildAlert(
                            target_id=target.id,
                            release_workflow_id=wf.id,
                            github_run_id=None,
                            alert_type="missing",
                            severity="critical",
                            status="open",
                            title=f"定时 Workflow 未启动：{wf.workflow_name}",
                            message=(
                                f"期望触发时间 {prev_fire.isoformat()}（{target.timezone}），"
                                f"已超过 {target.grace_minutes} 分钟容忍窗口，未发现 event=schedule 的运行记录。"
                            ),
                            run_url=None,
                            dedupe_key=key,
                            first_detected_at=now,
                            last_detected_at=now,
                            details={
                                "schedule_cron": target.schedule_cron,
                                "expected_fire_at": prev_fire.isoformat(),
                                "grace_minutes": target.grace_minutes,
                            },
                        )
                        self.db.add(alert)
                        await self.db.flush()
                        all_keys.add(key)
                        open_by_key[key] = alert
                        to_notify.append(alert)
                        created += 1

        # ---- resolve ----
        resolved = 0
        for alert in open_alerts:
            if alert.status == "resolved":
                continue
            if alert.alert_type == "failure":
                alert_first = _as_utc(alert.first_detected_at)
                failure_run = next(
                    (r for r in runs if r.github_run_id == alert.github_run_id), None
                )
                baseline = (
                    _as_utc(failure_run.created_at_remote)
                    if failure_run is not None
                    else alert_first
                )
                alert_branch = alert.branch or (
                    failure_run.branch if failure_run is not None else None
                )
                failure_attempt = int((alert.details or {}).get("run_attempt") or 1)
                recovered = any(
                    (run.status or "").lower() in SUCCESS_STATUSES
                    and (
                        (
                            _as_utc(run.created_at_remote) is not None
                            and baseline is not None
                            and _as_utc(run.created_at_remote) > baseline
                        )
                        or (
                            run.github_run_id == alert.github_run_id
                            and int(run.run_attempt or 1) > failure_attempt
                        )
                    )
                    and (not alert_branch or run.branch == alert_branch)
                    for run in runs
                )
                if recovered:
                    self._resolve(alert, now)
                    resolved += 1
            elif alert.alert_type == "stuck":
                run = next(
                    (r for r in runs if r.github_run_id == alert.github_run_id), None
                )
                if run is not None and (run.status or "").lower() not in ACTIVE_STATUSES:
                    self._resolve(alert, now)
                    resolved += 1
            elif alert.alert_type == "missing":
                details = alert.details or {}
                expected = details.get("expected_fire_at")
                if expected:
                    try:
                        expected_dt = _as_utc(datetime.fromisoformat(expected))
                    except ValueError:
                        expected_dt = None
                    if expected_dt and self._schedule_fulfilled(runs, expected_dt):
                        self._resolve(alert, now)
                        resolved += 1

        # 对仍未恢复且超过冷却时间的告警做重复提醒（即使对应 run 已超出扫描窗口）。
        notified_ids = {alert.id for alert in to_notify if alert.id}
        for alert in open_alerts:
            if alert.status == "resolved" or alert.id in notified_ids:
                continue
            before = len(to_notify)
            self._maybe_collect_notification(alert, target, now, to_notify)
            if len(to_notify) > before:
                notified_ids.add(alert.id)

        target.last_checked_at = now
        await self.db.flush()

        notified = 0
        if to_notify:
            notified = await self._send_alerts_email(target, wf, to_notify)

        await self.db.commit()
        return {"created": created, "notified": notified, "resolved": resolved}

    @staticmethod
    def _maybe_collect_notification(
        alert: ImageBuildAlert,
        target: ImageBuildMonitorTarget,
        now: datetime,
        bucket: list[ImageBuildAlert],
    ) -> None:
        if alert.status != "open":
            return
        last = _as_utc(alert.last_notified_at)
        cooldown = timedelta(minutes=max(int(target.cooldown_minutes or 60), 5))
        if alert.notified_at is None or last is None or now - last >= cooldown:
            bucket.append(alert)

    @staticmethod
    def _schedule_fulfilled(runs: list[ReleaseBuildRun], expected: datetime) -> bool:
        """定时任务是否已完成。

        被取消的定时运行不算完成；但如果取消后有人工重新触发的新运行，
        则视为调度已被后续运行接管，避免误报“定时未触发”。
        """
        scheduled = [
            run
            for run in runs
            if (run.event or "").lower() == "schedule"
            and _as_utc(run.created_at_remote) is not None
            and _as_utc(run.created_at_remote) >= expected - timedelta(minutes=5)
        ]
        if not scheduled:
            return False
        if any((run.status or "").lower() not in CANCELLED_STATUSES for run in scheduled):
            return True
        latest = max(scheduled, key=lambda run: _as_utc(run.created_at_remote))
        latest_at = _as_utc(latest.created_at_remote)
        return any(
            (run.status or "").lower() not in CANCELLED_STATUSES
            and _as_utc(run.created_at_remote) is not None
            and latest_at is not None
            and _as_utc(run.created_at_remote) > latest_at
            for run in runs
        )

    @staticmethod
    def _resolve(alert: ImageBuildAlert, now: datetime) -> None:
        alert.status = "resolved"
        alert.resolved_at = now

    @staticmethod
    def _failure_message(wf: ReleaseWorkflow, run: ReleaseBuildRun) -> str:
        summary = _friendly_job_summary(run.conclusion_summary)
        return (
            f"run #{run.github_run_id} 执行失败（状态 {run.status}，分支 {run.branch or '-'}，"
            f"event {run.event or '-'}）。Job 汇总：{summary}"
        )

    async def build_alert_email(
        self,
        target: ImageBuildMonitorTarget,
        wf: ReleaseWorkflow,
        alerts: list[ImageBuildAlert],
    ) -> tuple[str, str]:
        type_zh = {"failure": "执行失败", "missing": "定时未触发", "stuck": "执行卡住"}
        subject = (
            f"[vLLM Ascend Workflow 告警] {wf.repo_name}/{wf.workflow_name} - "
            + "/".join(sorted({type_zh.get(a.alert_type, a.alert_type) for a in alerts}))
        )
        window_label = _window_label(target)

        rows_data: list[dict[str, Any]] = []
        aggregate = {"total": 0, "success": 0, "failure": 0, "skipped": 0, "other": 0}
        for index, alert in enumerate(alerts):
            run = await self._run_for_alert(alert) if alert.github_run_id else None
            summary = self._parse_job_summary(run.conclusion_summary) if run else {}
            failed_jobs: list[dict[str, Any]] = []
            if alert.alert_type == "failure" and run is not None:
                failed_jobs = await self._failed_jobs_for_run(
                    wf, run, allow_remote=index < 3
                )
            if run is not None and alert.alert_type == "failure":
                for key in aggregate:
                    try:
                        aggregate[key] += int(summary.get(key) or 0)
                    except (TypeError, ValueError):
                        continue

            if alert.alert_type == "failure":
                if failed_jobs:
                    error_parts = []
                    for job in failed_jobs[:8]:
                        steps = "、".join(
                            str(step.get("name") or "-")
                            for step in (job.get("failed_steps") or [])
                        )
                        part = f"{job.get('name') or '未命名 Job'}[{job.get('status') or '-'}]"
                        if steps:
                            part += f" 失败步骤：{steps}"
                        error_parts.append(part)
                    if len(failed_jobs) > 8:
                        error_parts.append(f"…其余 {len(failed_jobs) - 8} 个失败 Job")
                    error_text = "；".join(error_parts)
                else:
                    error_text = alert.message or alert.title
            else:
                error_text = alert.message or alert.title

            sort_dt = (
                _as_utc(run.created_at_remote) if run is not None else None
            ) or _as_utc(alert.first_detected_at)
            if run is None and alert.alert_type == "missing":
                expected_raw = (alert.details or {}).get("expected_fire_at")
                try:
                    expected_dt = _as_utc(datetime.fromisoformat(expected_raw))
                except (TypeError, ValueError):
                    expected_dt = None
                if expected_dt:
                    sort_dt = expected_dt
            rows_data.append(
                {
                    "alert": alert,
                    "run": run,
                    "summary": summary,
                    "error_text": error_text,
                    "failed_jobs": failed_jobs,
                    "sort_dt": sort_dt,
                    "started_at": sort_dt,
                }
            )

        rows_data.sort(
            key=lambda item: item["sort_dt"]
            or datetime.min.replace(tzinfo=UTC),
            reverse=True,
        )

        type_counts = {
            key: sum(1 for alert in alerts if alert.alert_type == key)
            for key in ("failure", "missing", "stuck")
        }
        html = render_alert_email(
            target, wf, rows_data, type_counts, aggregate, window_label
        )
        return subject, html

    async def _send_alerts_email(
        self,
        target: ImageBuildMonitorTarget,
        wf: ReleaseWorkflow,
        alerts: list[ImageBuildAlert],
        *,
        force_email: bool = False,
    ) -> int:
        if not alerts:
            return 0
        recipients = _normalize_emails(target.notify_emails)
        now = datetime.now(UTC)
        if not recipients:
            for alert in alerts:
                alert.last_notified_at = now
                alert.notification_success = False
                alert.notification_error = "未配置收件人邮箱"
            return 0

        dispatcher = NotificationDispatcher(self.db)
        smtp_config = await dispatcher.get_email_config()
        if not smtp_config or not smtp_config.get("smtp_host"):
            for alert in alerts:
                alert.last_notified_at = now
                alert.notification_success = False
                alert.notification_error = (
                    "SMTP 未配置：请先在「管理 → 通知服务」填写 SMTP 服务器、"
                    "端口、账号和发件人邮箱后再测试"
                )
            return 0

        subject, html = await self.build_alert_email(target, wf, alerts)

        severity = "critical" if any(a.severity == "critical" for a in alerts) else "warning"
        sms_text = (
            f"【Workflow 告警】{wf.workflow_name} 共 {len(alerts)} 条："
            + "；".join(a.title for a in alerts[:2])
        )[:180]
        try:
            result = await dispatcher.dispatch(
                email_subject=subject,
                email_html=html,
                email_recipients=recipients,
                config=smtp_config,
                sms_text=sms_text,
                channels=["email"] if force_email else await dispatcher.resolve_channels(severity),
                source="image_build_monitor",
                event_type="/".join(sorted({a.alert_type for a in alerts})),
                severity=severity,
                title=f"{wf.repo_name}/{wf.workflow_name} Workflow 告警",
                summary="；".join(a.title for a in alerts),
                payload={
                    "workflow_id": wf.id,
                    "alert_ids": [a.id for a in alerts],
                    "run_ids": [a.github_run_id for a in alerts if a.github_run_id],
                },
                dedupe_key=(
                    f"image_build_monitor:{wf.id}:"
                    + ",".join(str(a.id) for a in sorted(alerts, key=lambda item: item.id or 0))
                ),
            )
            success = bool(result.get("success"))
            error = result.get("error")
        except Exception as exc:  # noqa: BLE001
            success = False
            error = str(exc)

        for alert in alerts:
            alert.notified_at = alert.notified_at or now
            alert.last_notified_at = now
            alert.notification_success = success
            alert.notification_error = None if success else error
        if success:
            return len(alerts)
        logger.warning("Image build alert email failed for workflow %s: %s", wf.id, error)
        return 0

    async def preview_test_email(self, target_id: int | None = None) -> dict[str, Any]:
        """构建一封示例告警邮件 HTML，不发送、不落库，用于前端预览样式。"""
        target = await self.db.get(ImageBuildMonitorTarget, target_id) if target_id else None
        wf = (
            await self.db.get(ReleaseWorkflow, target.release_workflow_id)
            if target
            else None
        )
        if wf is None:
            wf = (
                await self.db.execute(
                    select(ReleaseWorkflow)
                    .where(
                        (ReleaseWorkflow.workflow_name.ilike("%image%"))
                        | (ReleaseWorkflow.workflow_path.ilike("%image%"))
                    )
                    .order_by(ReleaseWorkflow.id.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
        if wf is None:
            wf = (await self.db.execute(select(ReleaseWorkflow).limit(1))).scalar_one_or_none()
        if wf is None:
            wf = ReleaseWorkflow(
                repo_owner=settings.GITHUB_OWNER,
                repo_name=settings.GITHUB_REPO,
                workflow_name="Image Build Monitor Preview",
                workflow_path=".github/workflows/schedule_image_build_and_push.yaml",
                workflow_id=0,
            )
        if target is None:
            target = ImageBuildMonitorTarget(
                release_workflow_id=wf.id or 0,
                notify_emails=[],
                cooldown_minutes=60,
                timezone="Asia/Shanghai",
                notify_window_enabled=True,
                notify_window_start="20:00",
                notify_window_end="08:00",
            )

        now = datetime.now(UTC)

        def make_alert(
            alert_type: str,
            title: str,
            message: str,
            run_id: int | None,
            branch: str,
            event: str,
            severity: str = "critical",
            details: dict[str, Any] | None = None,
        ) -> ImageBuildAlert:
            return ImageBuildAlert(
                target_id=target.id or 0,
                release_workflow_id=wf.id or 0,
                github_run_id=run_id,
                alert_type=alert_type,
                severity=severity,
                status="open",
                title=title,
                message=message,
                run_url=(
                    f"https://github.com/{wf.repo_owner}/{wf.repo_name}/actions/runs/{run_id}"
                    if run_id
                    else None
                ),
                branch=branch,
                event=event,
                dedupe_key=f"preview:{alert_type}:{run_id or alert_type}",
                first_detected_at=now,
                last_detected_at=now,
                details=details or {},
            )

        failure = make_alert(
            "failure",
            f"Workflow 执行失败：{wf.workflow_name}",
            "run #45732960642 执行失败（分支 main，event workflow_dispatch）。",
            45732960642,
            "main",
            "workflow_dispatch",
            details={
                "status": "failure",
                "commit_sha": "3f9a2c7b1d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a",
                "run_attempt": 2,
                "auto_retry_count": 1,
            },
        )
        missing = make_alert(
            "missing",
            f"定时 Workflow 未启动：{wf.workflow_name}",
            "期望触发时间已超过容忍窗口，未发现 event=schedule 的运行记录。",
            None,
            "",
            "schedule",
            details={
                "expected_fire_at": now.isoformat(),
                "grace_minutes": 30,
                "schedule_cron": target.schedule_cron or "0 2 * * *",
            },
        )
        stuck = make_alert(
            "stuck",
            f"Workflow 长时间未完成：{wf.workflow_name}",
            "run #45728000001 已持续 210 分钟（状态 in_progress），超过阈值 180 分钟。",
            45728000001,
            "releases/v0.32.0rc",
            "schedule",
            severity="warning",
            details={"status": "in_progress", "running_minutes": 210},
        )
        failure_summary = {"total": 40, "success": 31, "failure": 7, "skipped": 0, "other": 2}
        rows_data = [
            {
                "alert": failure,
                "run": None,
                "summary": failure_summary,
                "failed_jobs": [
                    {
                        "name": "a2-openeuler",
                        "status": "failure",
                        "url": (
                            f"https://github.com/{wf.repo_owner}/{wf.repo_name}"
                            "/actions/runs/45732960642/job/111111111"
                        ),
                        "failed_steps": [{"name": "Build and push", "status": "failure"}],
                    },
                    {
                        "name": "a5-openeuler",
                        "status": "failure",
                        "url": (
                            f"https://github.com/{wf.repo_owner}/{wf.repo_name}"
                            "/actions/runs/45732960642/job/222222222"
                        ),
                        "failed_steps": [{"name": "Build and push", "status": "failure"}],
                    },
                    {
                        "name": "collect-build-info",
                        "status": "failure",
                        "url": (
                            f"https://github.com/{wf.repo_owner}/{wf.repo_name}"
                            "/actions/runs/45732960642/job/333333333"
                        ),
                        "failed_steps": [{"name": "Assemble info", "status": "failure"}],
                    },
                ],
                "error_text": (
                    "a2-openeuler[failure] 失败步骤：Build and push；"
                    "a5-openeuler[failure] 失败步骤：Build and push；"
                    "collect-build-info[failure] 失败步骤：Assemble info"
                ),
                "sort_dt": now,
                "started_at": now,
            },
            {
                "alert": stuck,
                "run": None,
                "summary": {},
                "error_text": stuck.message,
                "sort_dt": now - timedelta(hours=2),
                "started_at": now - timedelta(hours=2),
            },
            {
                "alert": missing,
                "run": None,
                "summary": {},
                "error_text": missing.message,
                "sort_dt": now - timedelta(hours=5),
                "started_at": now - timedelta(hours=5),
            },
        ]
        type_counts = {"failure": 1, "missing": 1, "stuck": 1}
        aggregate = dict(failure_summary)
        html = render_alert_email(
            target, wf, rows_data, type_counts, aggregate, _window_label(target)
        )
        subject = (
            f"[vLLM Ascend Workflow 告警] {wf.repo_name}/{wf.workflow_name} - "
            "执行失败/定时未触发/执行卡住（预览）"
        )
        return {"subject": subject, "html": html, "window": _window_label(target)}
