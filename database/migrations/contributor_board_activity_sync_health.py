"""Contributor board activity metrics and sync task liveness columns.

Adds:
- ``contributor_profiles.code_additions`` / ``code_deletions`` for real line
  counts.
- ``contributor_profiles.active_dates_90`` so incremental syncs can recompute
  the rolling 90-day activity window instead of accumulating forever.
- ``contributor_sync_records.heartbeat_at`` / ``lease_expires_at`` so a task
  whose process disappeared can be detected and recovered.

Also backfills code line counts from the existing daily commit table for rows
that have no line data yet.

Idempotent: safe to repeat.
"""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal

logger = logging.getLogger("contributor_board_activity_sync_health_migration")
MIGRATION_VERSION = "20261225_01_contributor_activity_sync_health"


async def _ensure_column(
    db, table: str, column: str, definition: str, after: str | None = None
) -> bool:
    result = await db.execute(
        text(
            "SELECT COUNT(*) FROM information_schema.COLUMNS "
            "WHERE TABLE_SCHEMA = DATABASE() "
            "AND TABLE_NAME = :table AND COLUMN_NAME = :column"
        ),
        {"table": table, "column": column},
    )
    if int(result.scalar_one()) > 0:
        return False
    after_clause = f" AFTER {after}" if after else ""
    await db.execute(
        text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}{after_clause}")
    )
    return True


async def run() -> dict[str, int]:
    applied: dict[str, int] = {}
    async with SessionLocal() as db:
        applied["code_additions"] = int(
            await _ensure_column(
                db,
                "contributor_profiles",
                "code_additions",
                "INT NOT NULL DEFAULT 0",
                after="doc_files",
            )
        )
        applied["code_deletions"] = int(
            await _ensure_column(
                db,
                "contributor_profiles",
                "code_deletions",
                "INT NOT NULL DEFAULT 0",
                after="code_additions",
            )
        )
        applied["active_dates_90"] = int(
            await _ensure_column(
                db,
                "contributor_profiles",
                "active_dates_90",
                "JSON NULL",
                after="active_days_90",
            )
        )
        applied["heartbeat_at"] = int(
            await _ensure_column(
                db,
                "contributor_sync_records",
                "heartbeat_at",
                "TIMESTAMP NULL",
                after="progress_message",
            )
        )
        applied["lease_expires_at"] = int(
            await _ensure_column(
                db,
                "contributor_sync_records",
                "lease_expires_at",
                "TIMESTAMP NULL",
                after="heartbeat_at",
            )
        )

        try:
            await db.execute(
                text(
                    "ALTER TABLE contributor_sync_records "
                    "ADD INDEX idx_sync_lease (status, lease_expires_at)"
                )
            )
        except Exception:
            pass

        # Backfill real line counts once for rows that still only have the old
        # file-count-derived implementation. Only touches zero-valued rows.
        try:
            await db.execute(
                text(
                    """
                    UPDATE contributor_profiles p
                    JOIN (
                        SELECT c.project, c.author,
                               SUM(COALESCE(c.additions, 0)) AS additions,
                               SUM(COALESCE(c.deletions, 0)) AS deletions
                        FROM daily_commits c
                        LEFT JOIN daily_prs pr
                          ON pr.project = c.project AND pr.pr_number = c.pr_number
                        WHERE c.pr_number IS NULL
                           OR pr.state = 'merged'
                           OR pr.merged_at IS NOT NULL
                        GROUP BY c.project, c.author
                    ) d
                      ON d.project = p.repo_name AND d.author = p.login
                    SET p.code_additions = d.additions,
                        p.code_deletions = d.deletions
                    WHERE COALESCE(p.code_additions, 0) = 0
                      AND COALESCE(p.code_deletions, 0) = 0
                    """
                )
            )
            applied["backfilled_code_lines"] = 1
        except Exception as exc:
            logger.warning("Backfill contributor code lines skipped: %s", exc)
            applied["backfilled_code_lines"] = 0

        # Backfill recent active dates for authors from the existing daily facts.
        # Reviewer review dates were never stored separately, so those rows keep
        # their previous aggregate until the next full sync repopulates them.
        try:
            await db.execute(
                text(
                    """
                    UPDATE contributor_profiles p
                    JOIN (
                        SELECT project, author,
                               JSON_ARRAYAGG(d) AS dates
                        FROM (
                            SELECT DISTINCT project, author, DATE(data_date) AS d
                            FROM daily_commits
                            WHERE data_date >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
                            UNION
                            SELECT DISTINCT project, author, DATE(created_at) AS d
                            FROM daily_prs
                            WHERE created_at >= DATE_SUB(NOW(), INTERVAL 90 DAY)
                        ) a
                        GROUP BY project, author
                    ) x
                      ON x.project = p.repo_name AND x.author = p.login
                    SET p.active_dates_90 = x.dates
                    WHERE p.active_dates_90 IS NULL
                    """
                )
            )
            applied["backfilled_active_dates"] = 1
        except Exception as exc:
            logger.warning("Backfill contributor active dates skipped: %s", exc)
            applied["backfilled_active_dates"] = 0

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

    logger.info("Applied contributor activity/sync health migration %s: %s", MIGRATION_VERSION, applied)
    return applied
