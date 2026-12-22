"""Allow a resource pool to declare the physical inventory clusters it owns."""
from __future__ import annotations

from infrastructure.db.base import SessionLocal
from sqlalchemy import text

MIGRATION_VERSION = "20261222_01_resource_dashboard_inventory_alias"


async def run() -> str:
    async with SessionLocal() as db:
        exists = await db.execute(
            text(
                "SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = DATABASE() AND table_name = 'kubernetes_cluster_configs' "
                "AND column_name = 'inventory_cluster_names' LIMIT 1"
            )
        )
        if exists.scalar_one_or_none() is None:
            await db.execute(
                text(
                    "ALTER TABLE kubernetes_cluster_configs "
                    "ADD COLUMN inventory_cluster_names VARCHAR(500) NULL"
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
