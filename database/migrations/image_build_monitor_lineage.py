"""Extend monitor targets with lineage, image publications and archives."""
from __future__ import annotations

import logging

from sqlalchemy import text

from infrastructure.db.base import SessionLocal, engine
from infrastructure.persistence.models import (
    ImageBuildMonitorArchive,
    ImageBuildMonitorPublication,
)

logger = logging.getLogger("image_build_monitor_lineage_migration")
MIGRATION_VERSION = "20261228_01_image_build_monitor_lineage"


async def _column_exists(db, table: str, column: str) -> bool:
    result = await db.execute(
        text(
            """
            SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = :table
              AND COLUMN_NAME = :column
            """
        ),
        {"table": table, "column": column},
    )
    return int(result.scalar_one()) > 0


async def _index_exists(db, table: str, index_name: str) -> bool:
    result = await db.execute(
        text(
            """
            SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.STATISTICS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = :table
              AND INDEX_NAME = :index_name
            """
        ),
        {"table": table, "index_name": index_name},
    )
    return int(result.scalar_one()) > 0


async def run() -> dict[str, int]:
    created: dict[str, int] = {}
    async with SessionLocal() as db:
        if await _column_exists(db, "image_build_monitor_targets", "target_kind") is False:
            await db.execute(
                text(
                    "ALTER TABLE image_build_monitor_targets "
                    "ADD COLUMN target_kind VARCHAR(20) NOT NULL DEFAULT 'build'"
                )
            )
            created["image_build_monitor_targets.target_kind"] = 1
        if await _column_exists(db, "image_build_monitor_targets", "parent_target_id") is False:
            await db.execute(
                text(
                    "ALTER TABLE image_build_monitor_targets "
                    "ADD COLUMN parent_target_id BIGINT DEFAULT NULL"
                )
            )
            created["image_build_monitor_targets.parent_target_id"] = 1
        if await _column_exists(db, "image_build_monitor_targets", "image_target") is False:
            await db.execute(
                text(
                    "ALTER TABLE image_build_monitor_targets "
                    "ADD COLUMN image_target VARCHAR(20) DEFAULT NULL"
                )
            )
            created["image_build_monitor_targets.image_target"] = 1
        if (
            await _column_exists(db, "image_build_monitor_targets", "required_for_archive")
            is False
        ):
            await db.execute(
                text(
                    "ALTER TABLE image_build_monitor_targets "
                    "ADD COLUMN required_for_archive TINYINT(1) NOT NULL DEFAULT 1"
                )
            )
            created["image_build_monitor_targets.required_for_archive"] = 1
        for index_name, column in (
            ("ix_image_build_monitor_target_kind", "target_kind"),
            ("ix_image_build_monitor_parent", "parent_target_id"),
        ):
            if not await _index_exists(db, "image_build_monitor_targets", index_name):
                await db.execute(
                    text(
                        f"CREATE INDEX {index_name} "
                        f"ON image_build_monitor_targets ({column})"
                    )
                )
                created[f"image_build_monitor_targets.{index_name}"] = 1
        if await _column_exists(db, "release_build_runs", "display_title") is False:
            await db.execute(
                text(
                    "ALTER TABLE release_build_runs "
                    "ADD COLUMN display_title VARCHAR(500) DEFAULT NULL"
                )
            )
            created["release_build_runs.display_title"] = 1

        # Mark Nightly test workflows as smoke targets and infer their chip.
        await db.execute(
            text(
                """
                UPDATE image_build_monitor_targets AS t
                JOIN release_workflows AS w ON w.id = t.release_workflow_id
                SET t.target_kind = 'smoke',
                    t.image_target = CASE
                        WHEN w.workflow_path LIKE '%310p%' THEN '310p'
                        WHEN w.workflow_path LIKE '%560t%' THEN 'a3'
                        WHEN w.workflow_path LIKE '%a3%' THEN 'a3'
                        WHEN w.workflow_path LIKE '%a2%' THEN 'a2'
                        WHEN w.workflow_path LIKE '%a5%' THEN 'a5'
                        ELSE t.image_target
                    END
                WHERE w.workflow_path LIKE '%schedule_nightly_test_%'
                """
            )
        )
        await db.execute(
            text(
                """
                UPDATE image_build_monitor_targets AS child
                JOIN release_workflows AS cw ON cw.id = child.release_workflow_id
                JOIN image_build_monitor_targets AS parent
                    ON parent.id <> child.id AND parent.target_kind = 'build'
                JOIN release_workflows AS pw
                    ON pw.id = parent.release_workflow_id
                    AND pw.repo_owner = cw.repo_owner
                    AND pw.repo_name = cw.repo_name
                SET child.parent_target_id = parent.id
                WHERE child.target_kind = 'smoke'
                  AND child.parent_target_id IS NULL
                  AND (
                    pw.workflow_path LIKE '%schedule_nightly_image_build_with_base%'
                    OR pw.workflow_name LIKE '%Image Build%'
                  )
                """
            )
        )
        await db.commit()

    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync: ImageBuildMonitorPublication.__table__.create(sync, checkfirst=True)
        )
        await conn.run_sync(
            lambda sync: ImageBuildMonitorArchive.__table__.create(sync, checkfirst=True)
        )

    if created:
        logger.info("Image build monitor lineage migration applied: %s", created)
    return created
