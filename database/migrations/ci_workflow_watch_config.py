"""Idempotent migration for CI workflow watch rules and run inputs cache tables."""

from __future__ import annotations

import logging

from sqlalchemy import inspect, text

from infrastructure.db.base import engine
from infrastructure.persistence.models.ci_workflow_watch import (
    CIBranchCardArchive,
    CIRunInputsCache,
    CIWorkflowWatchConfig,
)

logger = logging.getLogger(__name__)


def _ensure_columns(sync_conn) -> int:
    CIWorkflowWatchConfig.__table__.create(sync_conn, checkfirst=True)
    CIRunInputsCache.__table__.create(sync_conn, checkfirst=True)
    CIBranchCardArchive.__table__.create(sync_conn, checkfirst=True)
    col_info = {col["name"]: col for col in inspect(sync_conn).get_columns("ci_workflow_watch_config")}
    cols = set(col_info)
    added = 0
    if "sync_interval_minutes" not in cols:
        sync_conn.execute(
            text(
                "ALTER TABLE ci_workflow_watch_config "
                "ADD COLUMN sync_interval_minutes INT NULL DEFAULT NULL "
                "AFTER default_repository"
            )
        )
        added += 1
    if "nightly_sync_interval_minutes" not in cols:
        sync_conn.execute(
            text(
                "ALTER TABLE ci_workflow_watch_config "
                "ADD COLUMN nightly_sync_interval_minutes INT NULL DEFAULT NULL "
                "AFTER sync_interval_minutes"
            )
        )
        added += 1
    if "nightly_sync_branch_patterns" not in cols:
        sync_conn.execute(
            text(
                "ALTER TABLE ci_workflow_watch_config "
                "ADD COLUMN nightly_sync_branch_patterns VARCHAR(500) NULL DEFAULT NULL "
                "AFTER nightly_sync_interval_minutes"
            )
        )
        added += 1
    if "sync_days_back" not in cols:
        sync_conn.execute(
            text(
                "ALTER TABLE ci_workflow_watch_config "
                "ADD COLUMN sync_days_back INT NULL DEFAULT NULL "
                "AFTER nightly_sync_branch_patterns"
            )
        )
        added += 1
    if "sync_since_at" not in cols:
        sync_conn.execute(
            text(
                "ALTER TABLE ci_workflow_watch_config "
                "ADD COLUMN sync_since_at DATETIME NULL "
                "AFTER sync_days_back"
            )
        )
        added += 1
    if "retention_days" not in cols:
        sync_conn.execute(
            text(
                "ALTER TABLE ci_workflow_watch_config "
                "ADD COLUMN retention_days INT NULL DEFAULT NULL "
                "AFTER sync_since_at"
            )
        )
        added += 1
    if "failure_tracking_retention_days" not in cols:
        sync_conn.execute(
            text(
                "ALTER TABLE ci_workflow_watch_config "
                "ADD COLUMN failure_tracking_retention_days INT NULL DEFAULT NULL "
                "AFTER retention_days"
            )
        )
        added += 1

    # Ensure config fields allow NULL so fresh installations start completely blank
    nullable_specs = [
        ("default_repository", "VARCHAR(255) NULL DEFAULT NULL"),
        ("sync_interval_minutes", "INT NULL DEFAULT NULL"),
        ("nightly_sync_interval_minutes", "INT NULL DEFAULT NULL"),
        ("nightly_sync_branch_patterns", "VARCHAR(500) NULL DEFAULT NULL"),
        ("sync_days_back", "INT NULL DEFAULT NULL"),
        ("retention_days", "INT NULL DEFAULT NULL"),
        ("failure_tracking_retention_days", "INT NULL DEFAULT NULL"),
    ]
    refreshed = {col["name"]: col for col in inspect(sync_conn).get_columns("ci_workflow_watch_config")}
    for name, ddl in nullable_specs:
        if name in refreshed and not refreshed[name].get("nullable", True):
            sync_conn.execute(
                text(f"ALTER TABLE ci_workflow_watch_config MODIFY COLUMN {name} {ddl}")
            )
    return added


async def run() -> dict[str, int]:
    async with engine.begin() as conn:
        columns_added = await conn.run_sync(_ensure_columns)
    logger.info("Applied ci_workflow_watch_config migration (columns_added=%s)", columns_added)
    return {"tables_ready": 3, "columns_added": columns_added}
