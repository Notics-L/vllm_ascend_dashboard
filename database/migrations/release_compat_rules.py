"""Create compatibility rule tables (P0-2 step A)."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal, engine
from infrastructure.persistence.models import (
    ReleaseCompatFinding,
    ReleaseCompatRule,
)

logger = logging.getLogger("release_compat_rules_migration")
MIGRATION_VERSION = "20261216_release_compat_rules"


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
        for table in (ReleaseCompatRule.__table__, ReleaseCompatFinding.__table__):
            await conn.run_sync(
                lambda sync, table=table: table.create(sync, checkfirst=True)
            )

    if await _already_applied():
        logger.info("Compatibility rule migration already applied; skipping")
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

    logger.info("Compatibility rule tables created")
    return {"created": 1}
