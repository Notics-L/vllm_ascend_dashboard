"""Add block_finding_types column to release_gate_configs."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("release_gate_block_types_migration")
MIGRATION_VERSION = "20261225_release_gate_block_types"


async def run() -> dict[str, int]:
    done: dict[str, int] = {}
    async with SessionLocal() as db:
        def _get_columns(sync_session, table: str):
            rows = sync_session.execute(text(
                "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table"
            ), {"table": table}).fetchall()
            return [row[0] for row in rows]

        columns = await db.run_sync(lambda s: _get_columns(s, "release_gate_configs"))
        if "block_finding_types" not in columns:
            logger.info("Adding block_finding_types to release_gate_configs")
            await db.execute(text(
                "ALTER TABLE release_gate_configs "
                "ADD COLUMN block_finding_types JSON NULL"
            ))
            done["release_gate_configs.block_finding_types"] = 1

        try:
            await db.execute(text("""
                INSERT INTO migration_history (version) VALUES (:version)
                ON DUPLICATE KEY UPDATE version = VALUES(version)
            """), {"version": MIGRATION_VERSION})
        except Exception as exc:  # noqa: BLE001
            logger.error("Failed to record migration version: %s", exc)

        await db.commit()

    logger.info(
        "Applied release_gate_block_types migration %s: %s",
        MIGRATION_VERSION, done,
    )
    return done


if __name__ == "__main__":
    import asyncio

    asyncio.run(run())
