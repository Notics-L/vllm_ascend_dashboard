"""Create runtime signal table (P1-B)."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal, engine
from infrastructure.persistence.models import ReleaseRuntimeSignal

logger = logging.getLogger("release_runtime_signal_migration")
MIGRATION_VERSION = "20261218_release_runtime_signals"


async def _already_applied() -> bool:
    try:
        async with SessionLocal() as db:
            row = (await db.execute(
                text("SELECT 1 FROM migration_history WHERE version = :version LIMIT 1"),
                {"version": MIGRATION_VERSION},
            )).first()
            return row is not None
    except Exception:
        return False


async def run() -> dict[str, int]:
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync: ReleaseRuntimeSignal.__table__.create(sync, checkfirst=True)
        )

    if await _already_applied():
        logger.info("Runtime signal migration already applied; skipping")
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

    logger.info("Runtime signal table created")
    return {"created": 1}
