"""Create cached fallback dependency graph table."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("release_dependency_fallbacks_migration")
MIGRATION_VERSION = "20261225_release_dependency_fallbacks"


async def run() -> dict[str, int]:
    done: dict[str, int] = {}
    async with SessionLocal() as db:
        await db.execute(text("""
            CREATE TABLE IF NOT EXISTS release_dependency_fallbacks (
                id BIGINT NOT NULL AUTO_INCREMENT,
                snapshot_id BIGINT NOT NULL,
                snapshot_hash VARCHAR(64) NULL,
                resolved_versions JSON NULL,
                edges JSON NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id),
                UNIQUE KEY uq_release_dep_fallback_snapshot (snapshot_id),
                CONSTRAINT fk_release_dep_fallback_snapshot
                    FOREIGN KEY (snapshot_id) REFERENCES release_snapshots(id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        """))
        done["table_ready"] = 1

        try:
            await db.execute(text("""
                INSERT INTO migration_history (version) VALUES (:version)
                ON DUPLICATE KEY UPDATE version = VALUES(version)
            """), {"version": MIGRATION_VERSION})
        except Exception as exc:  # noqa: BLE001
            logger.error("Failed to record migration version: %s", exc)

        await db.commit()

    logger.info(
        "Applied release_dependency_fallbacks migration %s: %s",
        MIGRATION_VERSION, done,
    )
    return done


if __name__ == "__main__":
    import asyncio

    asyncio.run(run())
