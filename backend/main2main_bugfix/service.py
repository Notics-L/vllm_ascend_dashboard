"""Read models and transaction boundary for Bugfix edits."""

from collections import Counter
from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models.main2main_bugfix import (
    Applied,
    Audit,
    Batch,
    ClosureCheck,
    Item,
    Snapshot,
    SyncState,
)
from main2main_bugfix import closure
from main2main_bugfix.fields import (
    BEIJING,
    CONCLUSIONS,
    EDITABLE,
    LIST_FIELDS,
    STATUSES,
    areas,
    now,
    protected_fields,
)


def display(value):
    return value.isoformat() + "Z" if isinstance(value, datetime) else value


def present(item: Item, job: ClosureCheck | None) -> dict:
    data = {name: display(getattr(item, name)) for name in ("id", "revision", *LIST_FIELDS)}
    data["areas"] = areas(item.responsibility_area)
    data["check"] = ("pending" if job.retry_at else "unavailable") if job else None
    return data


async def summary(db: AsyncSession) -> dict:
    rows = (
        await db.execute(
            select(
                Item.ascend_conclusion,
                Item.status,
                Item.owner,
                Item.special_owner,
                Item.responsibility_area,
                Item.first_seen_at,
                Item.status_changed_at,
            )
        )
    ).all()
    latest = (
        await db.execute(
            select(Item.merge_time, Item.merge_sha, Item.upstream_pr_url)
            .where(Item.merge_time.is_not(None))
            .order_by(Item.merge_time.desc(), Item.id.desc())
            .limit(1)
        )
    ).first()
    state = await db.get(SyncState, 1)
    today = now().replace(tzinfo=UTC).astimezone(BEIJING).date()

    def today_in_beijing(value):
        return value is not None and value.replace(tzinfo=UTC).astimezone(BEIJING).date() == today

    new_rows = [r for r in rows if today_in_beijing(r.first_seen_at)]
    conclusions = Counter(r.ascend_conclusion for r in rows)
    statuses = Counter(r.status for r in rows)
    return {
        "total": len(rows),
        "batches": await db.scalar(select(func.count()).select_from(Batch)),
        "sequence": await db.scalar(select(func.max(Applied.sequence))) or 0,
        "synced_at": display(state.last_success_at) if state else None,
        "failed": bool(state and state.last_failure_at),
        "latest": {k: display(v) for k, v in latest._mapping.items()} if latest else None,
        "today": {
            "new": len(new_rows),
            "adapt": sum(r.status == "待适配" for r in new_rows),
            "pending": sum(r.status == "待确认" for r in new_rows),
            "closed": sum(
                r.status == "静态闭环" and today_in_beijing(r.status_changed_at) for r in rows
            ),
        },
        "conclusions": {k: conclusions[k] for k in CONCLUSIONS},
        "statuses": {k: statuses[k] for k in STATUSES},
        "tracked": sum(
            r.status == "待适配" and bool((r.special_owner or "").strip()) for r in rows
        ),
        "options": {
            "owner": sorted({r.owner for r in rows if r.owner}),
            "special_owner": sorted({r.special_owner for r in rows if r.special_owner}),
            "responsibility_area": sorted({v for r in rows for v in areas(r.responsibility_area)}),
        },
    }


async def search(db: AsyncSession, *, q: str, page: int, page_size: int, **filters) -> dict:
    conditions = []
    for key, value in filters.items():
        if not value:
            continue
        if key == "responsibility_area":
            conditions.append(
                func.instr(func.concat("；", Item.responsibility_area, "；"), "；" + value + "；")
                > 0
            )
        else:
            conditions.append(getattr(Item, key) == value)
    term = q.strip().removeprefix("#")
    if term:
        conditions.append(
            or_(
                *(
                    field.contains(term, autoescape=True)
                    for field in (
                        Item.business_key,
                        Item.pr_number,
                        Item.pr_title,
                        Item.bugfix_summary,
                        Item.merge_sha,
                        Item.upstream_pr_url,
                    )
                )
            )
        )
    total = await db.scalar(select(func.count()).select_from(Item).where(*conditions)) or 0
    page = min(page, max(1, (total + page_size - 1) // page_size))
    stmt = (
        select(Item, ClosureCheck)
        .outerjoin(ClosureCheck)
        .where(*conditions)
        .order_by(Item.merge_time.desc(), Item.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return {
        "page": page,
        "page_size": page_size,
        "total": total,
        "items": [present(i, j) for i, j in await db.execute(stmt)],
    }


async def details(db: AsyncSession, item_id: int) -> dict:
    item = await db.get(Item, item_id)
    if not item:
        raise HTTPException(404, "工单不存在")
    audits = await db.scalars(
        select(Audit).where(Audit.item_id == item_id).order_by(Audit.id.desc())
    )
    snaps = await db.scalars(
        select(Snapshot).where(Snapshot.item_id == item_id).order_by(Snapshot.id.desc())
    )
    return {
        **present(item, await db.get(ClosureCheck, item_id)),
        "analysis": item.analysis,
        "audit": [
            {"id": a.id, "at": display(a.changed_at), "actor": a.actor, "changes": a.changes}
            for a in audits
        ],
        "snapshots": [
            {
                "id": s.id,
                "batch": s.batch_id,
                "at": display(s.observed_at),
                "type": s.change_type,
                "data": s.data,
            }
            for s in snaps
        ],
    }


async def update(db: AsyncSession, item_id: int, revision: int, changes: dict, actor: str) -> dict:
    if not changes or not changes.keys() <= set(EDITABLE):
        raise HTTPException(422, "请提交有变动的可编辑字段")
    values = {k: (v or "").strip() or None for k, v in changes.items()}
    if "status" in values and values["status"] not in STATUSES:
        raise HTTPException(422, "未知工单状态")
    if "responsibility_area" in values:
        values["responsibility_area"] = "；".join(areas(values["responsibility_area"]))
    if any(len(v or "") > 500 for v in values.values()):
        raise HTTPException(422, "单项内容不能超过 500 个字符")

    async def get(lock=False):
        record = await db.get(Item, item_id, with_for_update=lock, populate_existing=True)
        if not record:
            raise HTTPException(404, "工单不存在")
        if record.revision != revision:
            raise HTTPException(409, "工单已更新，请核对最新内容后再保存")
        return record

    result = closure.Result()
    if "closure_pr" in values:
        if values["closure_pr"]:
            before = await get()
            if not values.get("archive_scenario", before.archive_scenario):
                raise HTTPException(422, "填写闭环 PR 时必须同时填写归档场景")
            try:
                url = closure.reference(values["closure_pr"])
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
            result = await closure.lookup(url)
            if result.missing:
                raise HTTPException(422, "找不到此 PR，请核对链接和可见性")
            values["closure_pr"] = url
        else:
            values.setdefault("archive_scenario", None)
    item = await get(lock=True)
    if values.get("closure_pr", item.closure_pr) and not values.get(
        "archive_scenario", item.archive_scenario
    ):
        raise HTTPException(422, "填写闭环 PR 时必须同时填写归档场景")
    if "status" in values and values["status"] != item.status:
        item.status_changed_at = now()
    changed = {k: [getattr(item, k), v] for k, v in values.items()}
    if "closure_pr" in values:
        if values["closure_pr"] != item.closure_pr or not item.closed_at:
            if item.closed_at != result.merged_at:
                changed["closed_at"] = [display(item.closed_at), display(result.merged_at)]
            item.closed_at = result.merged_at
    for k, v in values.items():
        setattr(item, k, v)
    if "closure_pr" in values:
        await closure.replace_check(db, item, result)
    item.protected = sorted(set(item.protected) | protected_fields(values))
    item.revision += 1
    db.add(Audit(item_id=item.id, actor=actor, changed_at=now(), changes=changed))
    await db.flush()
    response = present(item, await db.get(ClosureCheck, item.id))
    await db.commit()
    return response
