"""Add repo scope to compat rules and gate configs (P2-C)."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal, engine

logger = logging.getLogger("release_multi_repo_migration")
MIGRATION_VERSION = "20261218_release_multi_repo_scope"

COLUMNS = (
    ("release_compat_rules", "repo_owner", "VARCHAR(100) NULL"),
    ("release_compat_rules", "repo_name", "VARCHAR(100) NULL"),
    ("release_gate_configs", "repo_owner", "VARCHAR(100) NULL"),
    ("release_gate_configs", "repo_name", "VARCHAR(100) NULL"),
)
INDEXES = (
    ("release_compat_rules", "ix_release_compat_rule_repo"),
    ("release_gate_configs", "ix_release_gate_config_repo"),
)


async def _already_applied() -> bool:
    try:
        async with SessionLocal() as db:
            row = (await db.execute(
                text("SELECT 1 FROM migration_history WHERE version = :version LIMIT 1"),
                {"version": MIGRATION_VERSION},
            )).first()
            return row is not None
    except Exception:
        return False


async def _column_exists(conn, table: str, column: str) -> bool:
    row = (await conn.execute(
        text(
            "SELECT 1 FROM information_schema.COLUMNS "
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column"
        ),
        {"table": table, "column": column},
    )).first()
    return row is not None


async def _index_exists(conn, table: str, index: str) -> bool:
    row = (await conn.execute(
        text(
            "SELECT 1 FROM information_schema.STATISTICS "
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND INDEX_NAME = :index"
        ),
        {"table": table, "index": index},
    )).first()
    return row is not None


async def run() -> dict[str, int]:
    if await _already_applied():
        logger.info("Multi-repo scope migration already applied; skipping")
        return {"skipped": 1}

    added = 0
    async with engine.begin() as conn:
        for table, column, definition in COLUMNS:
            if not await _column_exists(conn, table, column):
                await conn.execute(
                    text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
                )
                added += 1
        for table, index in INDEXES:
            if not await _index_exists(conn, table, index):
                await conn.execute(
                    text(f"ALTER TABLE {table} ADD INDEX {index} (repo_owner, repo_name)")
                )
        if await _index_exists(conn, "release_gate_configs", "uq_release_gate_config_scope"):
            await conn.execute(
                text("ALTER TABLE release_gate_configs DROP INDEX uq_release_gate_config_scope")
            )
        await conn.execute(text(
            "ALTER TABLE release_gate_configs "
            "ADD UNIQUE KEY uq_release_gate_config_scope "
            "(repo_owner, repo_name, workflow_id, branch_pattern)"
        ))

    async with SessionLocal() as db:
        await db.execute(
            text(
                "INSERT INTO migration_history (version) VALUES (:version) "
                "ON DUPLICATE KEY UPDATE version = VALUES(version)"
            ),
            {"version": MIGRATION_VERSION},
        )
        await db.commit()

    logger.info("Multi-repo scope migration applied")
    return {"columns_added": added, "done": 1}
