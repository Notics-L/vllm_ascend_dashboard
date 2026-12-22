"""Persist periodic runner health aggregates for trend charts."""
from __future__ import annotations

from infrastructure.db.base import SessionLocal
from sqlalchemy import text

MIGRATION_VERSION = "20261222_02_runner_health_snapshots"


async def run() -> str:
    async with SessionLocal() as db:
        exists = await db.execute(
            text(
                "SELECT 1 FROM information_schema.tables "
                "WHERE table_schema = DATABASE() AND table_name = 'runner_health_snapshots' LIMIT 1"
            )
        )
        if exists.scalar_one_or_none() is None:
            await db.execute(
                text(
                    """
                    CREATE TABLE runner_health_snapshots (
                        id BIGINT PRIMARY KEY AUTO_INCREMENT,
                        captured_at TIMESTAMP NOT NULL,
                        repository VARCHAR(255) NOT NULL,
                        live_total INT NOT NULL DEFAULT 0,
                        idle INT NOT NULL DEFAULT 0,
                        busy INT NOT NULL DEFAULT 0,
                        offline INT NOT NULL DEFAULT 0,
                        unknown INT NOT NULL DEFAULT 0,
                        queued_jobs INT NOT NULL DEFAULT 0,
                        utilization FLOAT NOT NULL DEFAULT 0,
                        INDEX ix_runner_health_captured (captured_at),
                        INDEX ix_runner_health_repo_captured (repository, captured_at)
                    )
                    """
                )
            )
        await db.execute(
            text(
                "INSERT INTO migration_history (version) VALUES (:version) "
                "ON DUPLICATE KEY UPDATE version = VALUES(version)"
            ),
            {"version": MIGRATION_VERSION},
        )
        await db.commit()
    return MIGRATION_VERSION
