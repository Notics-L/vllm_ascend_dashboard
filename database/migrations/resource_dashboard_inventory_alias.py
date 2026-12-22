"""Allow a resource pool to declare the physical inventory clusters it owns."""
from __future__ import annotations

from sqlalchemy import text

from database.migrations.view_backed_user_permissions import qualified_table_name
from infrastructure.db.base import SessionLocal

MIGRATION_VERSION = "20261222_01_resource_dashboard_inventory_alias"
_TABLE_NAME = "kubernetes_cluster_configs"
_COLUMN_NAME = "inventory_cluster_names"


async def _ensure_column(db) -> None:
    table_type = (
        await db.execute(
            text(
                "SELECT TABLE_TYPE FROM information_schema.tables "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table_name LIMIT 1"
            ),
            {"table_name": _TABLE_NAME},
        )
    ).scalar_one_or_none()
    if table_type is None:
        return

    if table_type == "VIEW":
        targets = (
            await db.execute(
                text(
                    "SELECT u.TABLE_SCHEMA, u.TABLE_NAME FROM information_schema.VIEW_TABLE_USAGE u "
                    "JOIN information_schema.tables t ON t.TABLE_SCHEMA = u.TABLE_SCHEMA "
                    "AND t.TABLE_NAME = u.TABLE_NAME AND t.TABLE_TYPE = 'BASE TABLE' "
                    "WHERE u.VIEW_SCHEMA = DATABASE() AND u.VIEW_NAME = :table_name"
                ),
                {"table_name": _TABLE_NAME},
            )
        ).all()
        if len(targets) != 1:
            raise RuntimeError(
                f"Cannot resolve {_TABLE_NAME} view to one physical base table"
            )
        target_schema, target_table = targets[0]
        base_exists = (
            await db.execute(
                text(
                    "SELECT 1 FROM information_schema.columns "
                    "WHERE table_schema = :schema AND table_name = :table "
                    "AND column_name = :col LIMIT 1"
                ),
                {"schema": target_schema, "table": target_table, "col": _COLUMN_NAME},
            )
        ).scalar_one_or_none()
        qualified = qualified_table_name(target_schema, target_table)
        if base_exists is None:
            await db.execute(
                text(f"ALTER TABLE {qualified} ADD COLUMN `{_COLUMN_NAME}` VARCHAR(500) NULL")
            )
        view_exists = (
            await db.execute(
                text(
                    "SELECT 1 FROM information_schema.columns "
                    "WHERE table_schema = DATABASE() AND table_name = :table_name "
                    "AND column_name = :col LIMIT 1"
                ),
                {"table_name": _TABLE_NAME, "col": _COLUMN_NAME},
            )
        ).scalar_one_or_none()
        if view_exists is None:
            await db.execute(
                text(
                    f"CREATE OR REPLACE VIEW `{_TABLE_NAME}` AS SELECT * FROM {qualified}"
                )
            )
        return

    exists = (
        await db.execute(
            text(
                "SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = DATABASE() AND table_name = :table_name "
                "AND column_name = :col LIMIT 1"
            ),
            {"table_name": _TABLE_NAME, "col": _COLUMN_NAME},
        )
    ).scalar_one_or_none()
    if exists is None:
        await db.execute(
            text(f"ALTER TABLE `{_TABLE_NAME}` ADD COLUMN `{_COLUMN_NAME}` VARCHAR(500) NULL")
        )


async def run() -> str:
    async with SessionLocal() as db:
        await _ensure_column(db)
        await db.execute(
            text(
                "INSERT INTO migration_history (version) VALUES (:version) "
                "ON DUPLICATE KEY UPDATE version = VALUES(version)"
            ),
            {"version": MIGRATION_VERSION},
        )
        await db.commit()
    return MIGRATION_VERSION
