"""Contributor review events and per-repository sync cursors.

Adds:
- ``contributor_review_events``: idempotent GitHub review event storage.
- ``contributor_sync_cursors``: one sync watermark per repository.

The cursor table is seeded from the latest successful global profile sync so
the first scheduled run after deployment does not fall back to a full resync
for every repository.
"""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("contributor_board_review_events_migration")
MIGRATION_VERSION = "20261225_02_contributor_review_events"


async def run() -> dict[str, int]:
    applied: dict[str, int] = {}
    async with SessionLocal() as db:
        await db.execute(text("""
            CREATE TABLE IF NOT EXISTS contributor_review_events (
                id INT AUTO_INCREMENT PRIMARY KEY,
                repo_name VARCHAR(200) NOT NULL,
                pr_number INT NOT NULL,
                reviewer VARCHAR(100) NOT NULL,
                review_id BIGINT NULL,
                state VARCHAR(30) NOT NULL,
                submitted_at TIMESTAMP NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY uq_review_event_repo_pr_reviewer_time
                    (repo_name, pr_number, reviewer, submitted_at),
                INDEX idx_review_event_repo_reviewer (repo_name, reviewer),
                INDEX idx_review_event_review_id (review_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        """))
        applied["contributor_review_events"] = 1

        await db.execute(text("""
            CREATE TABLE IF NOT EXISTS contributor_sync_cursors (
                repo_name VARCHAR(200) PRIMARY KEY,
                last_success_at TIMESTAMP NULL,
                last_since_date DATE NULL,
                last_until_date DATE NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        """))
        applied["contributor_sync_cursors"] = 1

        # Seed one cursor per existing profile repository from the latest
        # successful global profile sync. This avoids an unnecessary full
        # resync immediately after rollout.
        try:
            await db.execute(text("""
                INSERT IGNORE INTO contributor_sync_cursors
                    (repo_name, last_success_at, last_since_date, last_until_date)
                SELECT p.repo_name, r.synced_at, r.since_date, r.until_date
                FROM (SELECT DISTINCT repo_name FROM contributor_profiles WHERE repo_name IS NOT NULL) p
                CROSS JOIN (
                    SELECT synced_at, since_date, until_date
                    FROM contributor_sync_records
                    WHERE status IN ('completed', 'partial')
                      AND sync_type IN ('full', 'incremental')
                      AND repo_name IS NULL
                      AND synced_at IS NOT NULL
                    ORDER BY synced_at DESC
                    LIMIT 1
                ) r
            """))
            applied["seeded_cursors"] = 1
        except Exception as exc:
            logger.warning("Seed contributor sync cursors skipped: %s", exc)
            applied["seeded_cursors"] = 0

        try:
            await db.execute(
                text(
                    "INSERT INTO migration_history (version) VALUES (:version) "
                    "ON DUPLICATE KEY UPDATE version = VALUES(version)"
                ),
                {"version": MIGRATION_VERSION},
            )
        except Exception as exc:
            logger.error("Failed to record migration version: %s", exc)

        await db.commit()

    logger.info("Applied contributor review event migration %s: %s", MIGRATION_VERSION, applied)
    return applied
