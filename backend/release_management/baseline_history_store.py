"""组件基线变更历史：保存于运行时配置，无需改表。"""
from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ProjectDashboardConfig

logger = logging.getLogger(__name__)

CONFIG_KEY = "release_baseline_change_history"
MAX_ITEMS = 200


def _load_items(row: ProjectDashboardConfig | None) -> list[dict[str, Any]]:
    if row is None or not isinstance(row.config_value, list):
        return []
    return [item for item in row.config_value if isinstance(item, dict)]


async def record_baseline_change(
    db: AsyncSession,
    *,
    component_name: str,
    before: dict[str, Any] | None,
    after: dict[str, Any],
    changed_by: str | None = None,
) -> dict[str, Any]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    items = _load_items(row)
    changed_fields: list[str] = []
    for field in (
        "component_category",
        "approved_versions",
        "min_version",
        "max_version",
        "notes",
        "is_active",
    ):
        if before is None or before.get(field) != after.get(field):
            changed_fields.append(field)
    item = {
        "id": uuid.uuid4().hex,
        "component_name": component_name,
        "changed_by": changed_by or "system",
        "changed_at": datetime.now(UTC).isoformat(),
        "changed_fields": changed_fields,
        "before": before,
        "after": {
            key: after.get(key)
            for key in (
                "component_category",
                "approved_versions",
                "min_version",
                "max_version",
                "notes",
                "is_active",
            )
        },
    }
    items.insert(0, item)
    items = items[:MAX_ITEMS]
    if row is None:
        db.add(ProjectDashboardConfig(
            config_key=CONFIG_KEY,
            config_value=items,
            description="发布件组件基线变更历史",
        ))
    else:
        row.config_value = items
    await db.commit()
    try:
        from infrastructure.core.config import settings

        if getattr(settings, "RELEASE_BASELINE_CHANGE_NOTIFY_ENABLED", True):
            from release_management.release_notification_service import (
                publish_event,
            )

            fields = ", ".join(changed_fields) or "无字段变化"
            await publish_event(
                db,
                event_type="release_baseline_change",
                severity="info",
                title=f"组件基线变更：{component_name}",
                summary=(
                    f"{changed_by or 'system'} 调整了 {component_name} 基线，"
                    f"变更字段：{fields}"
                ),
                payload=item,
                dedupe_key=f"baseline-change:{item['id']}",
                deliver=True,
            )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Publish baseline change notification failed: %s", exc)
    return item


async def list_baseline_history(
    db: AsyncSession,
    *,
    component_name: str | None = None,
    limit: int = 50,
) -> list[dict[str, Any]]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    items = _load_items(row)
    if component_name:
        items = [
            item for item in items
            if item.get("component_name") == component_name
        ]
    return items[:limit]
