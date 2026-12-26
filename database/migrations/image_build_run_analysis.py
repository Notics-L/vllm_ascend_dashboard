"""Create image_build_run_analyses table for monitor AI analysis."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal, engine
from infrastructure.persistence.models import ImageBuildRunAnalysis

logger = logging.getLogger("image_build_run_analysis_migration")
MIGRATION_VERSION = "20261226_image_build_run_analysis"


async def _already_applied() -> bool:
    try:
        async with SessionLocal() as db:
            row = (
                await db.execute(
                    text(
                        "SELECT 1 FROM migration_history WHERE version = :version LIMIT 1"
                    ),
                    {"version": MIGRATION_VERSION},
                )
            ).first()
            return row is not None
    except Exception:  # noqa: BLE001
        return False


async def run() -> dict[str, int]:
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync: ImageBuildRunAnalysis.__table__.create(sync, checkfirst=True)
        )

    if await _already_applied():
        logger.info("image_build_run_analyses migration already applied; skipping")
        return {"skipped": 1}

    async with SessionLocal() as db:
        await db.execute(
            text(
                "INSERT INTO migration_history (version) VALUES (:version) "
                "ON DUPLICATE KEY UPDATE version = VALUES(version)"
            ),
            {"version": MIGRATION_VERSION},
        )
        await db.commit()

    logger.info("image_build_run_analyses table created")
    return {"created": 1}
