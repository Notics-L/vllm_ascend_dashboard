"""Independent opt-in collector tasks. Task payloads cannot choose a source or credentials."""

import asyncio
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

from apscheduler.triggers.cron import CronTrigger  # type: ignore[import-untyped]
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models.main2main_bugfix import ClosureCheck, SyncState
from infrastructure.tasks.task_manager import TaskManager
from main2main_bugfix import closure, sync
from main2main_bugfix.fields import BEIJING, now

SYNC = "main2main_bugfix_sync"
CLOSURE = "main2main_bugfix_closure"


def enabled(task: str) -> bool:
    if task == SYNC:
        return os.getenv("BUGFIX_SYNC_ENABLED") == "1" and (
            bool(os.getenv("BUGFIX_DATA_DIR")) or os.getenv("BUGFIX_OFFLINE") != "1"
        )
    return (
        task == CLOSURE
        and os.getenv("BUGFIX_CLOSURE_ENABLED") == "1"
        and os.getenv("BUGFIX_OFFLINE") != "1"
    )


def schedule_sync(scheduler, callback, *args) -> None:
    # Check for a missed daily run after restart. Recheck every half-hour on failure.
    scheduler.add_job(
        callback,
        trigger=CronTrigger(minute="0,30", timezone=BEIJING),
        id=SYNC,
        args=args,
        replace_existing=True,
        next_run_time=datetime.now(UTC),
    )


def register(scheduler) -> None:
    if enabled(SYNC) and not local_mode():
        schedule_sync(scheduler, enqueue, SYNC)
    if enabled(CLOSURE):
        scheduler.add_job(
            enqueue,
            trigger=CronTrigger(minute="*", timezone=BEIJING),
            id=CLOSURE,
            args=[CLOSURE],
            replace_existing=True,
        )


async def sync_due(db: AsyncSession) -> bool:
    clock = now().replace(tzinfo=UTC).astimezone(BEIJING)
    due = clock.replace(hour=10, minute=30, second=0, microsecond=0)
    if clock < due:
        due -= timedelta(days=1)
    state = await db.get(SyncState, 1)
    return (
        not state
        or not state.last_success_at
        or state.last_success_at < due.astimezone(UTC).replace(tzinfo=None)
    )


def local_mode() -> bool:
    return os.getenv("BUGFIX_LOCAL_SCHEDULER") == "1"


class LocalReceiver:
    """Single-process offline preview. Never start unrelated collectors or use network credentials."""

    def __init__(self):
        self.source = Path(os.environ["BUGFIX_DATA_DIR"])
        self.lock = asyncio.Lock()

    async def receive(self, *, manual: bool = False) -> dict | None:
        # A due-time check alone must not block a manual request or display "同步中".
        if not manual:
            async with SessionLocal() as db:
                if not await sync_due(db):
                    return None
        if self.lock.locked():
            return None
        async with self.lock:
            return await sync.receive(SessionLocal, self.source)


async def queued(db: AsyncSession) -> bool:
    return bool(
        await db.scalar(
            text("SELECT 1 FROM collection_tasks WHERE active_dedupe_key = :key LIMIT 1"),
            {"key": SYNC + ":active"},
        )
    )


async def submit(db: AsyncSession, task: str) -> bool:
    task_id = await TaskManager.create_task(
        db, task, {}, task + ":active", required_capability="python"
    )
    await db.commit()
    return task_id is not None


async def enqueue(task: str) -> None:
    if not enabled(task):
        return
    async with SessionLocal() as db:
        if task == SYNC:
            if not await sync_due(db):
                return
        elif not await db.scalar(
            select(ClosureCheck.item_id).where(ClosureCheck.retry_at <= now()).limit(1)
        ):
            return
        await submit(db, task)


async def run(task: str, factory) -> None:
    if not enabled(task):
        raise RuntimeError("Bugfix 任务未在此节点启用")
    if task == SYNC:
        path = os.getenv("BUGFIX_DATA_DIR")
        await sync.receive(factory, Path(path) if path else None)
    else:
        await closure.retry_one(factory)
