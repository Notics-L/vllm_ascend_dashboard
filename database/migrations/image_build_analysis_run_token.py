"""Add execution token to image build AI analysis records.

The token prevents a stale in-process analysis from overwriting the result of a
new retry after timeout recovery or process restart.
"""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("image_build_analysis_run_token_migration")
MIGRATION_VERSION = "20261230_01_image_build_analysis_run_token"


async def run() -> dict[str, int]:
    applied: dict[str, int] = {}
    async with SessionLocal() as db:
        result = await db.execute(
            text(
                "SELECT COUNT(*) FROM information_schema.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'image_build_run_analyses' "
                "AND COLUMN_NAME = 'run_token'"
            )
        )
        if int(result.scalar_one()) == 0:
            await db.execute(
                text(
                    "ALTER TABLE image_build_run_analyses "
                    "ADD COLUMN run_token VARCHAR(36) NULL AFTER triggered_by"
                )
            )
            applied["run_token"] = 1
        else:
            applied["run_token"] = 0
        try:
            await db.execute(
                text(
                    "INSERT INTO migration_history (version) VALUES (:version) "
                    "ON DUPLICATE KEY UPDATE version = VALUES(version)"
                ),
                {"version": MIGRATION_VERSION},
            )
        except Exception as exc:
            logger.error("Failed to record migration version: %s", exc)
        await db.commit()
    logger.info("Applied image build analysis run token migration: %s", applied)
    return applied
