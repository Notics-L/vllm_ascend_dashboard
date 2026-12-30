"""Migration: widen job_failure_analysis.problem_category from VARCHAR(20) to VARCHAR(64)."""

from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("widen_job_failure_analysis_problem_category_migration")
MIGRATION_VERSION = "20261230_01_widen_job_failure_analysis_problem_category"

_CHECK_COLUMN_SQL = """
    SELECT CHARACTER_MAXIMUM_LENGTH
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'job_failure_analysis'
      AND COLUMN_NAME = 'problem_category'
"""


async def run() -> dict[str, int]:
    changed = 0
    async with SessionLocal() as db:
        result = await db.execute(text(_CHECK_COLUMN_SQL))
        row = result.first()
        if row is not None and row[0] is not None and int(row[0]) < 64:
            await db.execute(
                text(
                    "ALTER TABLE job_failure_analysis "
                    "MODIFY COLUMN problem_category VARCHAR(64) NULL"
                )
            )
            await db.commit()
            changed = 1
            logger.info("Widened job_failure_analysis.problem_category to VARCHAR(64)")
    return {"job_failure_analysis.problem_category": changed}
