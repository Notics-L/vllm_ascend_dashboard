"""Add size / download / image-size metric columns for release third-party."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("release_metric_fields_migration")
MIGRATION_VERSION = "20261225_release_metric_fields"


async def run() -> dict[str, int]:
    done: dict[str, int] = {}
    async with SessionLocal() as db:
        def _get_columns(sync_session, table: str):
            rows = sync_session.execute(text(
                "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table"
            ), {"table": table}).fetchall()
            return [r[0] for r in rows]

        dep_cols = await db.run_sync(lambda s: _get_columns(s, "release_third_party_dependencies"))
        for name, ddl in (
            ("size_bytes", "ADD COLUMN size_bytes BIGINT DEFAULT NULL"),
            ("download_count", "ADD COLUMN download_count BIGINT DEFAULT NULL"),
            ("download_count_at", "ADD COLUMN download_count_at DATETIME DEFAULT NULL"),
        ):
            if name not in dep_cols:
                logger.info("Adding column %s to release_third_party_dependencies", name)
                await db.execute(text(
                    f"ALTER TABLE release_third_party_dependencies {ddl}"
                ))
                done[f"dependencies.{name}"] = 1

        run_cols = await db.run_sync(lambda s: _get_columns(s, "release_build_runs"))
        if "image_size_bytes" not in run_cols:
            logger.info("Adding column image_size_bytes to release_build_runs")
            await db.execute(text(
                "ALTER TABLE release_build_runs "
                "ADD COLUMN image_size_bytes BIGINT DEFAULT NULL"
            ))
            done["release_build_runs.image_size_bytes"] = 1

        try:
            await db.execute(text("""
                INSERT INTO migration_history (version) VALUES (:version)
                ON DUPLICATE KEY UPDATE version = VALUES(version)
            """), {"version": MIGRATION_VERSION})
        except Exception as exc:
            logger.error("Failed to record migration version: %s", exc)

        await db.commit()

    logger.info(
        "Applied release_metric_fields migration %s: %d columns added",
        MIGRATION_VERSION, len(done),
    )
    return done
