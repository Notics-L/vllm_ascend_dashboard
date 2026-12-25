"""Create daily package download history table."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("release_package_download_history_migration")
MIGRATION_VERSION = "20261225_release_package_download_history"


async def run() -> dict[str, int]:
    done: dict[str, int] = {}
    async with SessionLocal() as db:
        await db.execute(text("""
            CREATE TABLE IF NOT EXISTS release_package_download_history (
                id BIGINT NOT NULL AUTO_INCREMENT,
                package_name VARCHAR(255) NOT NULL,
                stat_date DATE NOT NULL,
                downloads BIGINT NOT NULL DEFAULT 0,
                collected_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id),
                UNIQUE KEY uq_release_pkg_download_history (package_name, stat_date),
                KEY ix_release_pkg_download_history_package (package_name),
                KEY ix_release_pkg_download_history_date (stat_date)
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
        "Applied release_package_download_history migration %s: %s",
        MIGRATION_VERSION, done,
    )
    return done


if __name__ == "__main__":
    import asyncio

    asyncio.run(run())
