"""Migration: create user_avatars table for custom and cached GitHub user avatars."""
from __future__ import annotations

import logging

from sqlalchemy import text

from database.migrations.view_backed_user_permissions import (
    qualified_table_name,
    resolve_view_backed_users_table,
)
from infrastructure.db.base import SessionLocal

logger = logging.getLogger("user_avatars_migration")
MIGRATION_VERSION = "20261229_03_user_avatars"

_CHECK_TABLE_SQL = """
    SELECT COUNT(*)
    FROM INFORMATION_SCHEMA.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = :table
"""

_TABLE_DDL = """
    CREATE TABLE IF NOT EXISTS user_avatars (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        custom_content_type VARCHAR(64) DEFAULT NULL,
        custom_size_bytes INT DEFAULT NULL,
        custom_image_data MEDIUMBLOB DEFAULT NULL,
        custom_updated_at TIMESTAMP NULL DEFAULT NULL,
        github_content_type VARCHAR(64) DEFAULT NULL,
        github_size_bytes INT DEFAULT NULL,
        github_image_data MEDIUMBLOB DEFAULT NULL,
        github_updated_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_user_avatars_user_id (user_id),
        KEY ix_user_avatars_user_id (user_id),
        CONSTRAINT fk_user_avatars_user FOREIGN KEY (user_id)
            REFERENCES {users_table}(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户头像存储表（自定义头像与 GitHub 头像缓存）'
"""


async def _table_exists(db, table: str) -> bool:
    result = await db.execute(text(_CHECK_TABLE_SQL), {"table": table})
    return int(result.scalar_one()) > 0


async def ensure_user_avatars(db, *, view_only: bool = False) -> bool:
    if await _table_exists(db, "user_avatars"):
        return False
    target = await resolve_view_backed_users_table(db)
    if view_only and target is None:
        return False
    users_table = qualified_table_name(*(target or (None, "users")))
    await db.execute(text(_TABLE_DDL.format(users_table=users_table)))
    logger.info("Created user_avatars")
    return True


async def run() -> dict[str, int]:
    created: dict[str, int] = {}
    async with SessionLocal() as db:
        if await ensure_user_avatars(db):
            created["user_avatars"] = 1
            await db.commit()
    return created
