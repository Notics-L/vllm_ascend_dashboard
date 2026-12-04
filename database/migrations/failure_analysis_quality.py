"""为 job_failure_analysis / collection_tasks 增加质量与重试诊断字段。

幂等迁移：仅补缺失列；如有兼容视图，也向它暴露对应字段。
"""
from __future__ import annotations

import asyncio
import logging
import re

from database.migrations.mysql_schema import _resolve_table_target
from database.migrations.view_backed_user_permissions import qualified_table_name
from infrastructure.db.base import SessionLocal
from sqlalchemy import text

logger = logging.getLogger("failure_analysis_quality_migration")
MIGRATION_VERSION = "20261130_failure_analysis_quality"

JOB_ANALYSIS_COLUMNS = [
    ("error_category", "VARCHAR(30) NULL AFTER error_message"),
    ("error_phase", "VARCHAR(30) NULL AFTER error_category"),
    ("error_detail", "TEXT NULL AFTER error_phase"),
    ("attempts", "INT NOT NULL DEFAULT 1 AFTER error_detail"),
    ("next_retry_at", "DATETIME NULL AFTER attempts"),
    ("quality_status", "VARCHAR(20) NOT NULL DEFAULT 'unknown' AFTER next_retry_at"),
    ("quality_issues", "JSON NULL AFTER quality_status"),
    ("report_source", "VARCHAR(20) NULL AFTER quality_issues"),
    ("phase_durations", "JSON NULL AFTER report_source"),
]

COLLECTION_TASK_COLUMNS = [
    ("error_category", "VARCHAR(30) NULL AFTER last_error"),
    ("last_phase", "VARCHAR(30) NULL AFTER error_category"),
]


async def _column_names(db, schema: str | None, table: str) -> set[str]:
    result = await db.execute(text("""
        SELECT COLUMN_NAME FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = COALESCE(:schema, DATABASE()) AND TABLE_NAME = :table
    """), {"schema": schema, "table": table})
    return set(result.scalars())


async def _ensure_columns(db, table: str, columns: list[tuple[str, str]]) -> dict[str, int]:
    target = await _resolve_table_target(db, table)
    if target.physical_table != table:
        raise RuntimeError(f"Unexpected base table for {table}: {target.physical_table}")
    physical = qualified_table_name(target.physical_schema, table)
    logical = qualified_table_name(None, table)
    existing = await _column_names(db, target.physical_schema, table)
    view_ddl = None
    if target.is_view:
        visible = await _column_names(db, None, table)
        missing = [name for name, _ in columns if name not in visible]
        if missing:
            # MySQL freezes SELECT * at view creation. Extend the stored projection,
            # preserving the original DEFINER, SQL SECURITY and existing columns.
            result = await db.execute(text(f"SHOW CREATE VIEW {logical}"))
            ddl = result.mappings().one()["Create View"]
            source = re.search(r"\s+FROM\s+" + re.escape(physical) + r"\s*$", ddl, re.I)
            if (not ddl.startswith("CREATE ") or not source
                    or len(re.findall(r"\bSELECT\b", ddl, re.I)) != 1):
                raise RuntimeError(f"Not a simple forwarding view: {table}")
            extra = ", ".join(qualified_table_name(None, name) for name in missing)
            view_ddl = "ALTER " + ddl[len("CREATE "):source.start()] + ", " + extra + ddl[source.start():]

    added: dict[str, int] = {}
    for name, definition in columns:
        if name not in existing:
            column = qualified_table_name(None, name)
            await db.execute(text(f"ALTER TABLE {physical} ADD COLUMN {column} {definition}"))
            added[name] = 1
    if view_ddl:
        await db.execute(text(view_ddl))
    required = {name for name, _ in columns}
    for schema in dict.fromkeys((target.physical_schema, None)):
        missing_after = required - await _column_names(db, schema, table)
        if missing_after:
            raise RuntimeError(f"{qualified_table_name(schema, table)} missing columns: {sorted(missing_after)}")
    return added


async def run() -> dict[str, dict[str, int]]:
    added = {"job_failure_analysis": {}, "collection_tasks": {}}
    async with SessionLocal() as db:
        added["job_failure_analysis"] = await _ensure_columns(
            db, "job_failure_analysis", JOB_ANALYSIS_COLUMNS
        )
        added["collection_tasks"] = await _ensure_columns(
            db, "collection_tasks", COLLECTION_TASK_COLUMNS
        )
        # Reconcile actual columns even if an earlier release already wrote this version.
        await db.execute(text("""
            INSERT INTO migration_history (version) VALUES (:version)
            ON DUPLICATE KEY UPDATE version = VALUES(version)
        """), {"version": MIGRATION_VERSION})
        await db.commit()

    logger.info(
        "Applied failure analysis quality migration %s: %s",
        MIGRATION_VERSION,
        {table: len(cols) for table, cols in added.items()},
    )
    return added


if __name__ == "__main__":
    asyncio.run(run())
