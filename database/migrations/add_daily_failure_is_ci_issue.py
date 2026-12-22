"""Idempotent migration to add nullable ``is_ci_issue`` column to ``daily_failure_records``.

- ``NULL``: 未标记（AI 尚未分析或未得出明确判定，且人工未修改）
- ``1`` (True): 是 CI 问题导致失败（如未走到用例测试、workflow 执行问题、环境问题等）
- ``0`` (False): 非 CI 问题导致失败
"""

from __future__ import annotations

import logging

from sqlalchemy import inspect, text

from infrastructure.db.base import engine

logger = logging.getLogger(__name__)


def _migrate_sync(sync_conn) -> dict[str, int]:
    inspector = inspect(sync_conn)
    if "daily_failure_records" not in inspector.get_table_names():
        return {"columns_added": 0, "indexes_added": 0}

    cols = {c["name"] for c in inspector.get_columns("daily_failure_records")}
    columns_added = 0
    indexes_added = 0

    if "is_ci_issue" not in cols:
        sync_conn.execute(
            text(
                "ALTER TABLE daily_failure_records "
                "ADD COLUMN is_ci_issue BOOLEAN NULL AFTER problem_category"
            )
        )
        columns_added += 1

    existing_indexes = {
        idx["name"] for idx in inspect(sync_conn).get_indexes("daily_failure_records")
    }
    if "ix_daily_failure_records_is_ci_issue" not in existing_indexes:
        sync_conn.execute(
            text(
                "ALTER TABLE daily_failure_records "
                "ADD INDEX ix_daily_failure_records_is_ci_issue (is_ci_issue)"
            )
        )
        indexes_added += 1

    return {"columns_added": columns_added, "indexes_added": indexes_added}


async def run() -> dict[str, int]:
    async with engine.begin() as conn:
        stats = await conn.run_sync(_migrate_sync)
    logger.info("Applied add_daily_failure_is_ci_issue migration: %s", stats)
    return stats
