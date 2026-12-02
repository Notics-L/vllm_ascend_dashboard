"""为 contributor_ai_reports 增加质量与重试诊断字段。幂等，仅加列。"""
from __future__ import annotations

import asyncio
import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("contributor_ai_report_quality_migration")
MIGRATION_VERSION = "20261202_contributor_ai_report_quality"

COLUMNS = [
    ("quality_status", "VARCHAR(20) NOT NULL DEFAULT 'unknown' AFTER report_content"),
    ("quality_issues", "JSON NULL AFTER quality_status"),
    ("report_source", "VARCHAR(20) NULL AFTER quality_issues"),
    ("attempts", "INT NOT NULL DEFAULT 1 AFTER report_source"),
]


async def run() -> dict[str, int]:
    added: dict[str, int] = {}
    async with SessionLocal() as db:
        for col_name, col_def in COLUMNS:
            result = await db.execute(text("""
                SELECT COUNT(*) FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'contributor_ai_reports'
                  AND COLUMN_NAME = :column
            """), {"column": col_name})
            if int(result.scalar_one()) == 0:
                try:
                    await db.execute(text(
                        f"ALTER TABLE contributor_ai_reports ADD COLUMN {col_name} {col_def}"
                    ))
                    added[col_name] = 1
                    logger.info("Added column %s to contributor_ai_reports", col_name)
                except Exception as exc:  # noqa: BLE001
                    logger.error("Failed to add %s: %s", col_name, exc)
        try:
            await db.execute(text("""
                INSERT INTO migration_history (version) VALUES (:version)
                ON DUPLICATE KEY UPDATE version = VALUES(version)
            """), {"version": MIGRATION_VERSION})
        except Exception as exc:  # noqa: BLE001
            logger.error("Failed to record migration version: %s", exc)
        await db.commit()
    logger.info("Applied contributor AI report quality migration %s: %s", MIGRATION_VERSION, added)
    return added


if __name__ == "__main__":
    asyncio.run(run())
