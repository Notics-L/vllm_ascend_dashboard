"""Idempotent migration to add ``pl`` / ``owner_group_pl`` columns for Nightly case PL mapping.

Adds:
- ``model_fo_mappings.pl``: case-level PL persisted alongside ``model_fo``
- ``nightly_test_cases.pl``: mirrored PL on the latest Nightly case table
- ``daily_failure_records.owner_group_pl``: materialized PL snapshot on failure tracking rows
"""

from __future__ import annotations

import logging

from sqlalchemy import inspect, text

from infrastructure.db.base import engine

logger = logging.getLogger(__name__)


def _add_column_if_missing(
    sync_conn,
    table_name: str,
    column_name: str,
    column_def: str,
    after_column: str | None = None,
) -> int:
    inspector = inspect(sync_conn)
    if table_name not in inspector.get_table_names():
        return 0
    cols = {c["name"] for c in inspector.get_columns(table_name)}
    if column_name in cols:
        return 0
    after_clause = (
        f" AFTER {after_column}"
        if after_column and after_column in cols and sync_conn.dialect.name == "mysql"
        else ""
    )
    sync_conn.execute(
        text(f"ALTER TABLE {table_name} ADD COLUMN {column_name} {column_def}{after_clause}")
    )
    return 1


def _migrate_sync(sync_conn) -> dict[str, int]:
    added = 0
    added += _add_column_if_missing(
        sync_conn,
        "model_fo_mappings",
        "pl",
        "VARCHAR(100) NULL",
        after_column="model_fo",
    )
    added += _add_column_if_missing(
        sync_conn,
        "nightly_test_cases",
        "pl",
        "VARCHAR(100) NULL",
        after_column="model_fo",
    )
    added += _add_column_if_missing(
        sync_conn,
        "daily_failure_records",
        "owner_group_pl",
        "VARCHAR(100) NULL",
        after_column="model_fo",
    )
    return {"columns_added": added}


async def run() -> dict[str, int]:
    async with engine.begin() as conn:
        stats = await conn.run_sync(_migrate_sync)
    logger.info("Applied add_nightly_case_pl migration: %s", stats)
    return stats
