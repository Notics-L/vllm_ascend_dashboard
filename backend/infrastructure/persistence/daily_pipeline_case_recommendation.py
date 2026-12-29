"""Resolve the recommendation window shared by Daily scheduling and the case catalog."""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients.daily_pipeline_config import DAILY_WORKFLOW
from infrastructure.persistence.models import DailyCaseRecommendationBatch as Batch
from infrastructure.persistence.models import DailyPipelineTriggerHistory as History
from infrastructure.persistence.models import DailyScheduledDispatch as Dispatch

WAITING = "waiting"
DISPATCHING = "dispatching"
IN_FLIGHT = (WAITING, DISPATCHING)


async def active_dispatch(db: AsyncSession, repository: str, branch: str):
    return await db.scalar(select(Dispatch).where(
        Dispatch.repository == repository, Dispatch.branch == branch,
        Dispatch.status.in_(IN_FLIGHT),
    ).order_by(Dispatch.scheduled_at).limit(1))


async def latest_batch(db: AsyncSession, repository: str, branch: str, window_start: datetime | None = None):
    query = select(Batch).where(
        Batch.repository == repository, Batch.branch == branch, Batch.status != "superseded",
    )
    if window_start is not None:
        query = query.where(Batch.window_start == window_start)
    return await db.scalar(query.order_by(Batch.id.desc()).limit(1))


async def window_start_for(db: AsyncSession, repository: str, branch: str, now: datetime) -> datetime:
    covered = await db.scalar(select(Batch.scanned_at).join(Dispatch, Dispatch.batch_id == Batch.id).where(
        Dispatch.repository == repository, Dispatch.branch == branch, Dispatch.status == "completed",
    ).order_by(Dispatch.scheduled_at.desc()).limit(1))
    if covered is not None:
        return covered
    # Keep an existing unconsumed recommendation batch intact even if a manual Daily
    # trigger runs without consuming recommended cases before the first consumed dispatch.
    latest = await latest_batch(db, repository, branch)
    if latest is not None:
        return latest.window_start
    previous = await db.scalar(select(History.triggered_at).where(
        History.repository == repository, History.source_branch == branch, History.workflow == DAILY_WORKFLOW,
        History.run_id.is_not(None),
    ).order_by(History.triggered_at.desc()).limit(1))
    if previous is not None:
        return previous
    return now


async def current_recommendation(db: AsyncSession, settings: dict, now: datetime | None = None):
    """Use the locked batch, even when Daily deliberately locked an empty selection."""
    repository, branch = settings.get("repository"), settings.get("source_branch")
    if not (repository and branch):
        return None, None
    dispatch = await active_dispatch(db, repository, branch)
    if dispatch:
        batch = await db.get(Batch, dispatch.batch_id) if dispatch.batch_id is not None else None
        return dispatch, batch
    start = await window_start_for(db, repository, branch, now or datetime.now(UTC).replace(tzinfo=None))
    batch = await latest_batch(db, repository, branch, start)
    if batch and batch.catalog_path != settings.get("nightly_config_path"):
        return None, None
    return None, batch
