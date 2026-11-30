"""为 job_failure_analysis / collection_tasks 增加质量与重试诊断字段。

幂等迁移：仅新增可空列，不重建表、不修改/删除已有数据。
"""
from __future__ import annotations

import asyncio
import logging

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


async def _ensure_columns(db, table: str, columns: list[tuple[str, str]]) -> dict[str, int]:
    added: dict[str, int] = {}
    for col_name, col_def in columns:
        result = await db.execute(text("""
            SELECT COUNT(*) AS cnt FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column
        """), {"table": table, "column": col_name})
        if int(result.scalar_one()) == 0:
            try:
                await db.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}"
                ))
                added[col_name] = 1
                logger.info("Added column %s to %s", col_name, table)
            except Exception as exc:
                logger.error("Failed to add column %s to %s: %s", col_name, table, exc)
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
        try:
            await db.execute(text("""
                INSERT INTO migration_history (version) VALUES (:version)
                ON DUPLICATE KEY UPDATE version = VALUES(version)
            """), {"version": MIGRATION_VERSION})
        except Exception as exc:
            logger.error("Failed to record migration version: %s", exc)
        await db.commit()

    logger.info(
        "Applied failure analysis quality migration %s: %s",
        MIGRATION_VERSION,
        {table: len(cols) for table, cols in added.items()},
    )
    return added


if __name__ == "__main__":
    asyncio.run(run())
