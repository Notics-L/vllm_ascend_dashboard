"""Create release dependency constraint edge table."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("release_dependency_edges_migration")
MIGRATION_VERSION = "20261225_release_dependency_edges"


async def run() -> dict[str, int]:
    done: dict[str, int] = {}
    async with SessionLocal() as db:
        await db.execute(text("""
            CREATE TABLE IF NOT EXISTS release_dependency_edges (
                id BIGINT NOT NULL AUTO_INCREMENT,
                snapshot_id BIGINT NOT NULL,
                parent_name VARCHAR(255) NOT NULL,
                parent_version VARCHAR(100) NULL,
                child_name VARCHAR(255) NOT NULL,
                child_specifier VARCHAR(255) NULL,
                marker VARCHAR(500) NULL,
                source_type VARCHAR(50) DEFAULT 'lockfile',
                source_file VARCHAR(500) NULL,
                confidence FLOAT DEFAULT 1.0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id),
                KEY ix_release_dep_edge_snapshot (snapshot_id),
                KEY ix_release_dep_edge_snapshot_child (snapshot_id, child_name),
                CONSTRAINT fk_release_dep_edge_snapshot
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
        "Applied release_dependency_edges migration %s: %s",
        MIGRATION_VERSION, done,
    )
    return done


if __name__ == "__main__":
    import asyncio

    asyncio.run(run())
