"""Migration: create user_oauth_accounts table for third-party OAuth bindings (e.g. GitHub)."""
from __future__ import annotations

import logging

from sqlalchemy import text

from database.migrations.view_backed_user_permissions import (
    qualified_table_name,
    resolve_view_backed_users_table,
)
from infrastructure.db.base import SessionLocal

logger = logging.getLogger("user_oauth_accounts_migration")
MIGRATION_VERSION = "20261226_01_user_oauth_accounts"

_CHECK_TABLE_SQL = """
    SELECT COUNT(*)
    FROM INFORMATION_SCHEMA.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = :table
"""

_TABLE_DDL = """
    CREATE TABLE IF NOT EXISTS user_oauth_accounts (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        provider VARCHAR(32) NOT NULL,
        provider_user_id VARCHAR(64) NOT NULL,
        provider_login VARCHAR(100) NOT NULL,
        provider_email VARCHAR(255) DEFAULT NULL,
        avatar_url VARCHAR(500) DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_user_oauth_provider_uid (provider, provider_user_id),
        UNIQUE KEY uq_user_oauth_user_provider (user_id, provider),
        KEY ix_user_oauth_accounts_user_id (user_id),
        CONSTRAINT fk_user_oauth_accounts_user FOREIGN KEY (user_id)
            REFERENCES {users_table}(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='第三方 OAuth 账号绑定表'
"""


async def _table_exists(db, table: str) -> bool:
    result = await db.execute(text(_CHECK_TABLE_SQL), {"table": table})
    return int(result.scalar_one()) > 0


async def ensure_user_oauth_accounts(db, *, view_only: bool = False) -> bool:
    if await _table_exists(db, "user_oauth_accounts"):
        return False
    target = await resolve_view_backed_users_table(db)
    if view_only and target is None:
        return False
    users_table = qualified_table_name(*(target or (None, "users")))
    await db.execute(text(_TABLE_DDL.format(users_table=users_table)))
    logger.info("Created user_oauth_accounts")
    return True


async def run() -> dict[str, int]:
    created: dict[str, int] = {}
    async with SessionLocal() as db:
        if await ensure_user_oauth_accounts(db):
            created["user_oauth_accounts"] = 1
            await db.commit()
    return created
