"""Bugfix uses the dashboard's authenticated session, including the editor's identity."""

import os
from contextlib import asynccontextmanager
from typing import Annotated

from apscheduler.schedulers.asyncio import AsyncIOScheduler  # type: ignore[import-untyped]
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request
from sqlalchemy import select

from api.deps import DbSession
from contracts.schemas.main2main_bugfix import BugfixPatch
from infrastructure.persistence.models.main2main_bugfix import Batch
from main2main_bugfix import jobs, service


@asynccontextmanager
async def lifespan(app: FastAPI):
    if not (jobs.local_mode() and os.getenv("BUGFIX_OFFLINE") == "1" and jobs.enabled(jobs.SYNC)):
        yield
        return
    receiver = jobs.LocalReceiver()
    scheduler = AsyncIOScheduler()
    jobs.schedule_sync(scheduler, receiver.receive)
    scheduler.start()
    app.state.bugfix_receiver = receiver
    try:
        yield
    finally:
        scheduler.shutdown(wait=False)
        del app.state.bugfix_receiver


router = APIRouter(lifespan=lifespan)
Filter = Annotated[str, Query(max_length=500)]


@router.get("/summary")
async def overview(request: Request, db: DbSession):
    data = await service.summary(db)
    local = getattr(request.app.state, "bugfix_receiver", None)
    use_queue = jobs.enabled(jobs.SYNC) and not jobs.local_mode()
    data["sync_enabled"] = local is not None or use_queue
    data["sync_running"] = local.lock.locked() if local else use_queue and await jobs.queued(db)
    return data


@router.post("/sync")
async def manual_sync(request: Request, db: DbSession):
    """The browser cannot override the configured source, ref or credentials."""
    local = getattr(request.app.state, "bugfix_receiver", None)
    if local:
        try:
            result = await local.receive(manual=True)
        except RuntimeError:
            raise HTTPException(503, "同步失败，已保留原数据。请检查本地数据源和增量链。") from None
        return {"status": "completed", **result} if result else {"status": "running"}
    if not jobs.enabled(jobs.SYNC) or jobs.local_mode():
        raise HTTPException(503, "当前环境未启用 Bugfix 同步")
    created = await jobs.submit(db, jobs.SYNC)
    return {"status": "queued" if created else "running"}


@router.get("/items")
async def items(
    db: DbSession,
    q: Filter = "",
    ascend_conclusion: Filter = "",
    status: Filter = "",
    owner: Filter = "",
    responsibility_area: Filter = "",
    special_owner: Filter = "",
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=100),
):
    return await service.search(
        db,
        q=q,
        page=page,
        page_size=page_size,
        ascend_conclusion=ascend_conclusion,
        status=status,
        owner=owner,
        responsibility_area=responsibility_area,
        special_owner=special_owner,
    )


@router.get("/items/{item_id}")
async def item_detail(item_id: int, db: DbSession):
    return await service.details(db, item_id)


@router.patch("/items/{item_id}")
async def edit(item_id: int, patch: BugfixPatch, request: Request, db: DbSession):
    return await service.update(
        db,
        item_id,
        patch.revision,
        patch.model_dump(exclude_unset=True, exclude={"revision"}),
        request.state.authenticated_user.username,
    )


@router.get("/imports")
async def imports(db: DbSession):
    batches = await db.scalars(select(Batch).order_by(Batch.id.desc()))
    return [
        {
            "id": b.id,
            "filename": b.filename,
            "imported_at": service.display(b.imported_at),
            **b.counts,
        }
        for b in batches
    ]
