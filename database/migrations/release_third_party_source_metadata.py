"""Add source metadata columns to third-party version records.

P0 多源采集需要在版本记录上保存来源文件与版本约束表达式。
"""
from __future__ import annotations

import logging

from infrastructure.db.base import SessionLocal
from sqlalchemy import text

logger = logging.getLogger("release_third_party_source_metadata_migration")
MIGRATION_VERSION = "20261207_release_third_party_source_metadata"

COLUMNS = {
    "source_file": "VARCHAR(500) NULL",
    "version_constraint": "VARCHAR(255) NULL",
}


async def run() -> dict[str, int]:
    done: dict[str, int] = {}
    async with SessionLocal() as db:
        def _existing_columns(sync_session) -> set[str]:
            rows = sync_session.execute(text(
                "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() "
                "AND TABLE_NAME = 'release_third_party_versions'"
            )).fetchall()
            return {row[0] for row in rows}

        existing = await db.run_sync(_existing_columns)
        for name, ddl in COLUMNS.items():
            if name in existing:
                continue
            logger.info("Adding column %s to release_third_party_versions", name)
            await db.execute(text(
                f"ALTER TABLE release_third_party_versions ADD COLUMN {name} {ddl}"
            ))
            done[name] = 1

        try:
            await db.execute(text("""
                INSERT INTO migration_history (version) VALUES (:version)
                ON DUPLICATE KEY UPDATE version = VALUES(version)
            """), {"version": MIGRATION_VERSION})
        except Exception as exc:  # noqa: BLE001
            logger.error("Failed to record migration version: %s", exc)

        await db.commit()

    logger.info(
        "Applied release_third_party_source_metadata migration %s: %s",
        MIGRATION_VERSION, done,
    )
    return done


if __name__ == "__main__":
    import asyncio

    asyncio.run(run())
