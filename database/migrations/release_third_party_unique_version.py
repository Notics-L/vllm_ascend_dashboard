"""Add a unique index for third-party component versions per build run.

The collector historically inserted duplicate rows when the same component was
detected in multiple log lines/jobs. The service now normalizes and dedupes
versions, and this migration enforces the same rule at the storage layer.
"""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("release_third_party_unique_version_migration")
MIGRATION_VERSION = "20261201_release_third_party_unique_version"
INDEX_NAME = "uq_release_tp_run_component_version"


async def run() -> dict[str, int]:
    done: dict[str, int] = {}
    async with SessionLocal() as db:
        def _index_exists(sync_session) -> bool:
            rows = sync_session.execute(text(
                "SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS "
                "WHERE TABLE_SCHEMA = DATABASE() "
                "AND TABLE_NAME = 'release_third_party_versions' "
                "AND INDEX_NAME = :name"
            ), {"name": INDEX_NAME}).fetchall()
            return bool(rows)

        exists = await db.run_sync(_index_exists)
        if not exists:
            logger.info("Deduplicating release_third_party_versions before adding unique index")
            result = await db.execute(text("""
                DELETE dup FROM release_third_party_versions dup
                INNER JOIN release_third_party_versions keep
                    ON dup.run_id = keep.run_id
                    AND dup.component_name = keep.component_name
                    AND dup.component_version = keep.component_version
                    AND dup.id > keep.id
            """))
            done["deduplicated_rows"] = result.rowcount or 0

            await db.execute(text(
                "ALTER TABLE release_third_party_versions "
                f"ADD UNIQUE KEY {INDEX_NAME} "
                "(run_id, component_name, component_version)"
            ))
            done["index_added"] = 1

        try:
            await db.execute(text("""
                INSERT INTO migration_history (version) VALUES (:version)
                ON DUPLICATE KEY UPDATE version = VALUES(version)
            """), {"version": MIGRATION_VERSION})
        except Exception as exc:
            logger.error("Failed to record migration version: %s", exc)

        await db.commit()

    logger.info(
        "Applied release_third_party_unique_version migration %s: %s",
        MIGRATION_VERSION, done,
    )
    return done


if __name__ == "__main__":
    import asyncio

    asyncio.run(run())
