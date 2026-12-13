"""Persist the GitHub workflow ``run_attempt`` for build runs.

GitHub keeps the same ``run_id`` when a workflow is re-run and only bumps
``run_attempt``. Storing it lets the dashboard tell whether a run was re-run
and which attempt the displayed status belongs to.
"""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("release_build_run_attempt_migration")
MIGRATION_VERSION = "20261213_01_release_build_run_attempt"


async def _column_exists(db, table: str, column: str) -> bool:
    result = await db.execute(
        text(
            """
            SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = :table
              AND COLUMN_NAME = :column
            """
        ),
        {"table": table, "column": column},
    )
    return int(result.scalar_one()) > 0


async def run() -> str:
    async with SessionLocal() as db:
        applied = await db.scalar(
            text("SELECT 1 FROM migration_history WHERE version = :version"),
            {"version": MIGRATION_VERSION},
        )
        if applied:
            return MIGRATION_VERSION
        if not await _column_exists(db, "release_build_runs", "run_attempt"):
            await db.execute(
                text(
                    "ALTER TABLE release_build_runs "
                    "ADD COLUMN run_attempt INT NOT NULL DEFAULT 1 AFTER github_run_id"
                )
            )
        await db.execute(
            text("INSERT INTO migration_history (version) VALUES (:version)"),
            {"version": MIGRATION_VERSION},
        )
        await db.commit()
    logger.info("Applied release build run_attempt migration %s", MIGRATION_VERSION)
    return MIGRATION_VERSION
