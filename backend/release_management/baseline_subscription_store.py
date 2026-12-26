"""基线变更通知订阅：按组件或工作流筛选订阅人。"""
from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ProjectDashboardConfig

logger = logging.getLogger(__name__)
CONFIG_KEY = "release_baseline_notify_subscriptions"
MAX_ITEMS = 200


def _load_items(row: ProjectDashboardConfig | None) -> list[dict[str, Any]]:
    if row is None or not isinstance(row.config_value, list):
        return []
    return [item for item in row.config_value if isinstance(item, dict)]


def _normalize_emails(raw: Any) -> list[str]:
    if isinstance(raw, list):
        values = raw
    else:
        values = str(raw or "").replace(";", ",").split(",")
    return [str(item).strip() for item in values if str(item).strip()]


async def list_subscriptions(db: AsyncSession) -> list[dict[str, Any]]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    return _load_items(row)


async def create_subscription(
    db: AsyncSession,
    *,
    component_name: str | None,
    workflow_id: int | None,
    emails: Any,
    created_by: str | None = None,
) -> dict[str, Any]:
    normalized_emails = _normalize_emails(emails)
    if not normalized_emails:
        raise ValueError("至少需要一个通知邮箱")
    component = (component_name or "").strip() or None
    if not component and workflow_id is None:
        raise ValueError("至少需要指定组件或工作流")
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    items = _load_items(row)
    item = {
        "id": uuid.uuid4().hex,
        "component_name": component,
        "workflow_id": int(workflow_id) if workflow_id is not None else None,
        "emails": normalized_emails,
        "created_by": created_by or "system",
        "created_at": datetime.now(UTC).isoformat(),
    }
    items.insert(0, item)
    items = items[:MAX_ITEMS]
    if row is None:
        db.add(ProjectDashboardConfig(
            config_key=CONFIG_KEY,
            config_value=items,
            description="发布件基线变更通知订阅",
        ))
    else:
        row.config_value = items
    await db.commit()
    return item


async def delete_subscription(db: AsyncSession, subscription_id: str) -> bool:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    items = _load_items(row)
    remaining = [
        item for item in items if str(item.get("id")) != subscription_id
    ]
    if len(remaining) == len(items):
        return False
    row.config_value = remaining
    await db.commit()
    return True


def subscription_matches(
    subscription: dict[str, Any],
    *,
    component_name: str,
    workflow_id: int | None,
) -> bool:
    sub_component = str(subscription.get("component_name") or "").strip()
    if sub_component and sub_component != component_name:
        return False
    sub_workflow = subscription.get("workflow_id")
    if sub_workflow is not None:
        if workflow_id is None or str(sub_workflow) != str(workflow_id):
            return False
    return True


async def match_subscriptions(
    db: AsyncSession,
    *,
    component_name: str,
    workflow_id: int | None,
) -> list[dict[str, Any]]:
    return [
        item for item in await list_subscriptions(db)
        if subscription_matches(
            item,
            component_name=component_name,
            workflow_id=workflow_id,
        )
    ]
