"""Independent opt-in collector tasks. Task payloads cannot choose a source or credentials."""

import asyncio
import logging
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal

from apscheduler.triggers.cron import CronTrigger  # type: ignore[import-untyped]
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.core.github_config import bugfix_token_status
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models.main2main_bugfix import ClosureCheck, SyncState
from infrastructure.tasks.task_manager import TaskManager
from main2main_bugfix import closure, sync
from main2main_bugfix.fields import BEIJING, now

logger = logging.getLogger(__name__)
SYNC = "main2main_bugfix_sync"
CLOSURE = "main2main_bugfix_closure"


def sync_mode() -> Literal["off", "local", "queue", "database"]:
    offline = os.getenv("BUGFIX_OFFLINE") == "1"
    local = os.getenv("BUGFIX_LOCAL_SCHEDULER") == "1"
    directory = os.getenv("BUGFIX_DATA_DIR")
    switch = os.getenv("BUGFIX_SYNC_ENABLED")
    # The production template defaults to 0. A saved token opts in independently
    # of the legacy file/SSH switch, never in offline or local-directory mode.
    if switch in (None, "0") and not (offline or local or directory):
        return "database"
    if switch != "1" or (offline and not directory):
        return "off"
    if local:
        return "local" if offline else "off"
    return "queue"


async def sync_enabled(db: AsyncSession) -> bool:
    mode = sync_mode()
    return mode == "queue" or (mode == "database" and bool(await bugfix_token_status(db)))


def enabled(task: str) -> bool:
    """Register the database check even before the first token is saved."""
    if task == SYNC:
        return sync_mode() in ("queue", "database")
    return (
        task == CLOSURE
        and os.getenv("BUGFIX_CLOSURE_ENABLED") == "1"
        and os.getenv("BUGFIX_OFFLINE") != "1"
    )


def schedule(scheduler, task: str, callback, *args) -> None:
    # Check for a missed daily run after restart. Recheck every half-hour on failure.
    immediate = {"next_run_time": datetime.now(UTC)} if task == SYNC else {}
    scheduler.add_job(
        callback,
        trigger=CronTrigger(minute="0,30" if task == SYNC else "*", timezone=BEIJING),
        id=task,
        args=args,
        replace_existing=True,
        **immediate,
    )


def register(scheduler) -> None:
    for task in (SYNC, CLOSURE):
        if not enabled(task):
            continue
        try:
            schedule(scheduler, task, enqueue, task)
        except Exception:
            logger.exception("Failed to schedule %s", task)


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
    if task_id is None:
        return False
    await db.commit()
    return True


async def enqueue(task: str) -> None:
    if not enabled(task):
        return
    async with SessionLocal() as db:
        if task == SYNC:
            if not await sync_enabled(db) or not await sync_due(db):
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
        await sync.receive(factory, Path(path) if path else None, database_token=sync_mode() == "database")
    else:
        await closure.retry_one(factory)
