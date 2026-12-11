"""Run and cancel recommendation analysis in its own scheduler lane."""

import asyncio
import json
import logging
import os
import signal
import sys
from datetime import timedelta
from uuid import uuid4

from daily_pipeline.case_recommendation.service import (
    active_dispatch,
    latest_batch,
    publish_recommendations,
    scope_settings,
    utcnow,
    window_start_for,
)
from daily_pipeline.harness_runtime import AnalysisError
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.daily_pipeline_cases import (
    CASE_RECOMMENDATION_KEY,
    DailyCaseRepository,
)
from infrastructure.persistence.models import DailyCaseRecommendationBatch as Batch

LEASE = timedelta(minutes=3)
ANALYSIS_TIMEOUT = timedelta(minutes=20)
CANCELLATION_POLL_SECONDS = 2
CLOSE_TIMEOUT_SECONDS = 8
MAX_RETRY_MINUTES = 10
logger = logging.getLogger(__name__)


async def claim_batch():
    now = utcnow()
    async with SessionLocal.begin() as db:
        await DailyCaseRepository(db).lock_recommendation_state()
        settings = await scope_settings(db)
        repository, branch = settings.get("repository"), settings.get("source_branch")
        if not (repository and branch):
            return None
        dispatch = await active_dispatch(db, repository, branch)
        if dispatch and dispatch.batch_id is not None:
            batch = await db.get(Batch, dispatch.batch_id)
        else:
            start = await window_start_for(db, repository, branch, now)
            batch = await latest_batch(db, repository, branch, start)
        automatic = settings.get(CASE_RECOMMENDATION_KEY) == "true" or (
            dispatch is not None and dispatch.batch_id is not None
        )
        if batch is None or not (automatic or batch.requested_manually):
            return None
        if not (
            batch.status == "queued"
            or (automatic and batch.status == "failed" and batch.retry_at <= now)
            or (batch.status == "running" and batch.lease_until <= now)
        ):
            return None
        batch.status = "running"
        batch.claim = uuid4().hex
        batch.lease_until = now + LEASE
        batch.attempts += 1
        return batch


async def current_claim(db, batch):
    row = await db.get(Batch, batch.id)
    if row is None or row.claim != batch.claim or row.status != "running":
        return None
    settings = await scope_settings(db)
    dispatch = await active_dispatch(db, batch.repository, batch.branch)
    locked = dispatch is not None and dispatch.batch_id == row.id
    if not locked and (
        (settings.get(CASE_RECOMMENDATION_KEY) != "true" and not row.requested_manually)
        or (settings.get("repository"), settings.get("source_branch"), settings.get("nightly_config_path"))
        != (row.repository, row.branch, row.catalog_path)
    ):
        row.status = "superseded"
        row.claim = None
        row.lease_until = None
        return None
    return row


async def heartbeat(batch) -> bool:
    async with SessionLocal.begin() as db:
        await DailyCaseRepository(db).lock_recommendation_state()
        row = await current_claim(db, batch)
        if row is None:
            return False
        row.lease_until = utcnow() + LEASE
        return True


async def store_result(batch, payload: dict) -> None:
    async with SessionLocal.begin() as db:
        await DailyCaseRepository(db).lock_recommendation_state()
        row = await current_claim(db, batch)
        if row is None:
            return
        row.claim = None
        row.lease_until = None
        row.events = payload.get("events") or []
        row.error = payload.get("error")
        if row.error:
            row.status = "failed"
            row.retry_at = utcnow() + timedelta(minutes=min(row.attempts, MAX_RETRY_MINUTES))
            logger.warning("Daily recommendation batch failed batch_id=%s", row.id)
            return
        row.status = "completed"
        row.candidates = payload["candidates"]
        row.retry_at = None
        settings = await scope_settings(db)
        if (settings.get(CASE_RECOMMENDATION_KEY) == "true" or row.requested_manually) and (
            settings.get("repository"), settings.get("source_branch"), settings.get("nightly_config_path")
        ) == (row.repository, row.branch, row.catalog_path):
            await publish_recommendations(db, row.branch, row.candidates)
        logger.info("Daily recommendation ready batch_id=%s candidates=%s", row.id, len(row.candidates))


async def stop_agent(process, communication) -> None:
    if process.returncode is None:
        try:
            process.terminate()
        except ProcessLookupError:
            pass
    try:
        await asyncio.wait_for(asyncio.shield(communication), timeout=CLOSE_TIMEOUT_SECONDS)
    except TimeoutError:
        if process.returncode is None:
            try:
                if os.name == "posix":
                    os.killpg(process.pid, signal.SIGKILL)
                else:
                    process.kill()
            except ProcessLookupError:
                pass
        await communication


async def analyze_batch(batch) -> dict | None:
    request = {
        "repository": batch.repository,
        "branch": batch.branch,
        "source_sha": batch.source_sha,
        "catalog_path": batch.catalog_path,
        "pulls": batch.pulls,
    }
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "daily_pipeline.case_recommendation.agent",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        start_new_session=os.name == "posix",
    )
    communication = asyncio.create_task(process.communicate(json.dumps(request).encode("utf-8")))
    deadline = utcnow() + ANALYSIS_TIMEOUT
    try:
        while not communication.done():
            await asyncio.wait({communication}, timeout=CANCELLATION_POLL_SECONDS)
            if not await heartbeat(batch):
                return None
            if utcnow() >= deadline:
                raise AnalysisError("用例推荐分析超时")
        output, _ = await communication
        if process.returncode != 0:
            raise AnalysisError("用例推荐 Agent 异常退出")
        return json.loads(output)
    finally:
        if not communication.done():
            await stop_agent(process, communication)


async def drain_recommendation_queue() -> None:
    while batch := await claim_batch():
        try:
            payload = await analyze_batch(batch)
            if payload is not None:
                await store_result(batch, payload)
        except Exception as exc:
            message = str(exc) if isinstance(exc, AnalysisError) else "用例推荐执行失败，请查看后台日志"
            logger.warning("Daily recommendation worker failed batch_id=%s error_type=%s", batch.id, type(exc).__name__)
            await store_result(batch, {"error": message})
