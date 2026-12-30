"""Verify a local delivery, then apply only new sequences in one transaction."""

import argparse
import asyncio
import json
from collections.abc import Sequence
from pathlib import Path
from typing import cast

from sqlalchemy import func, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.core.github_config import bugfix_token_file
from infrastructure.persistence.models.main2main_bugfix import (
    Applied,
    Batch,
    Item,
    Snapshot,
    SyncState,
)
from main2main_bugfix.feed import BATCH, ITEM, SNAP, Feed, check, load
from main2main_bugfix.fields import (
    ANALYSIS,
    LIST_FIELDS,
    areas,
    now,
    protected_fields,
    utc,
)


def merge_item(item: Item, row: dict) -> None:
    """Incoming data owns the analysis. Local edits own complete field groups."""
    if item.business_key is not None:
        check(item.business_key == row["business_key"], "工单业务键不匹配")
        item.revision += 1
    keep = protected_fields(item.protected or ())
    for field in (
        *LIST_FIELDS,
        "business_key",
        "latest_batch_id",
        "first_seen_at",
        "status_changed_at",
    ):
        if field in keep:
            continue
        value = row[field]
        if field in ("first_seen_at", "status_changed_at", "merge_time", "closed_at"):
            value = utc(value)
        if field == "responsibility_area":
            value = "；".join(areas(value))
        setattr(item, field, value)
    # Source-side manual flags are replayed in feed.load. This column belongs only to local editors.
    item.protected = sorted(keep)
    item.analysis = {key: row.get(key) for key in ANALYSIS}


async def lock_state(db: AsyncSession) -> SyncState:
    stmt = insert(SyncState).values(id=1)
    await db.execute(stmt.on_duplicate_key_update(id=1))
    return (await db.scalars(select(SyncState).where(SyncState.id == 1).with_for_update())).one()


async def apply(db: AsyncSession, feed: Feed) -> dict:
    state = await lock_state(db)
    prior = list(
        (await db.scalars(select(Applied).order_by(Applied.sequence).with_for_update())).all()
    )
    check(
        len(prior) <= len(feed.chain)
        and all(p.sequence == i and p.digest == feed.chain[i][0] for i, p in enumerate(prior)),
        "数据源基线或已处理的历史发生变化",
    )
    tables: tuple[tuple[type[Batch] | type[Item] | type[Snapshot], str], ...] = (
        (Batch, BATCH),
        (Item, ITEM),
        (Snapshot, SNAP),
    )
    if not prior:
        for model, _ in tables:
            check((await db.scalar(select(model.id).limit(1))) is None, "已有数据缺少接收基线")
    counts = {}
    for model, table in tables:
        ids = sorted(key for key, seq in feed.touched[table].items() if seq >= len(prior))
        counts[table] = len(ids)
        for offset in range(0, len(ids), 250):
            keys = ids[offset : offset + 250]
            current = {}
            if prior:
                # Re-read locked rows after any concurrent user save, in stable ID order.
                locked = (
                    select(model).where(model.id.in_(keys)).order_by(model.id).with_for_update()
                )
                records = cast(Sequence[Batch | Item | Snapshot], (await db.scalars(locked)).all())
                current = {record.id: record for record in records}
            for key in keys:
                row = feed.tables[table][key]
                obj = current.get(key)
                if obj is None:
                    obj = model(id=key)
                    db.add(obj)
                if isinstance(obj, Batch):
                    check(obj.digest in (None, row["file_sha256"]), "批次摘要冲突")
                    obj.digest = row["file_sha256"]
                    obj.filename = row["filename"]
                    imported_at = utc(row["imported_at"])
                    if imported_at is None:
                        raise ValueError("批次缺少入库时间")
                    obj.imported_at = imported_at
                    obj.counts = {
                        k: row[k]
                        for k in ("row_count", "new_count", "changed_count", "unchanged_count")
                    }
                    obj.counts["warnings"] = len(json.loads(row["warnings_json"] or "[]"))
                elif isinstance(obj, Item):
                    merge_item(obj, row)
                else:
                    check(
                        obj.item_id in (None, row["item_id"])
                        and obj.batch_id in (None, row["batch_id"]),
                        "历史快照冲突",
                    )
                    obj.batch_id = row["batch_id"]
                    obj.item_id = row["item_id"]
                    observed_at = utc(row["observed_at"])
                    if observed_at is None:
                        raise ValueError("快照缺少时间")
                    obj.observed_at = observed_at
                    obj.change_type = row["change_type"]
                    data = json.loads(row["data_json"])
                    obj.data = {k: data.get(k) for k in (*LIST_FIELDS, *ANALYSIS)}
            await db.flush()
        check(
            await db.scalar(select(func.count()).select_from(model)) == len(feed.tables[table]),
            "接收后记录数量不一致",
        )
    for seq in range(len(prior), len(feed.chain)):
        digest, day = feed.chain[seq]
        db.add(Applied(sequence=seq, digest=digest, report_day=day))
    state.last_success_at = now()
    state.last_failure_at = None
    return {
        "sequence": len(feed.chain) - 1,
        "applied": len(feed.chain) - max(1, len(prior)),
        "rows": counts,
    }


async def receive(factory, source: Path | None = None, *, database_token: bool = False) -> dict:
    try:
        if source is None:
            from main2main_bugfix.delivery import fetch

            if database_token:
                async with bugfix_token_file(factory) as token_file:
                    if token_file is None:
                        return {}
                    feed = await asyncio.to_thread(fetch, token_file)
            else:
                feed = await asyncio.to_thread(fetch)
        else:
            feed = await asyncio.to_thread(load, source)
        async with factory.begin() as db:
            return await apply(db, feed)
    except Exception:
        async with factory.begin() as db:
            state = await lock_state(db)
            state.last_failure_at = now()
        # Do not send SQL parameters, file contents or private Git locations to job logs.
        raise RuntimeError(
            "Bugfix 接收失败，已保留原数据。请核对数据源、增量链与数据库。"
        ) from None


async def main():
    from infrastructure.db.base import SessionLocal, engine

    parser = argparse.ArgumentParser(description="将本机已取得的 Bugfix 数据应用到开发库")
    parser.add_argument("--source", type=Path, required=True)
    args = parser.parse_args()
    try:
        print(await receive(SessionLocal, args.source))
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
