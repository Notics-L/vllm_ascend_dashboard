"""Create third-party dependency tree table (P1)."""
from __future__ import annotations

import logging

from infrastructure.db.base import SessionLocal
from sqlalchemy import text

logger = logging.getLogger("release_third_party_dependency_tree_migration")
MIGRATION_VERSION = "20261207_release_third_party_dependency_tree"


async def run() -> dict[str, int]:
    done: dict[str, int] = {}
    async with SessionLocal() as db:
        await db.execute(text("""
            CREATE TABLE IF NOT EXISTS release_third_party_dependencies (
                id BIGINT NOT NULL AUTO_INCREMENT,
                run_id BIGINT NOT NULL,
                name VARCHAR(255) NOT NULL,
                version VARCHAR(100) NULL,
                version_constraint VARCHAR(255) NULL,
                parent_name VARCHAR(255) NULL,
                parent_path VARCHAR(700) NULL,
                path VARCHAR(700) NOT NULL,
                depth INT DEFAULT 0,
                is_root TINYINT(1) DEFAULT 0,
                status VARCHAR(50) DEFAULT 'resolved',
                extras VARCHAR(255) NULL,
                requires_python VARCHAR(100) NULL,
                summary TEXT NULL,
                source_type VARCHAR(50) DEFAULT 'pypi',
                resolved_at DATETIME NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_release_tp_dependency_run_path (run_id, path(255)),
                KEY ix_release_tp_dependency_run_id (run_id),
                KEY ix_release_tp_dependency_name (name),
                KEY ix_release_tp_dependency_run_parent (run_id, parent_path(255)),
                CONSTRAINT fk_release_tp_dependency_run
                    FOREIGN KEY (run_id) REFERENCES release_build_runs(id)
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
        "Applied release_third_party_dependency_tree migration %s: %s",
        MIGRATION_VERSION, done,
    )
    return done


if __name__ == "__main__":
    import asyncio

    asyncio.run(run())
