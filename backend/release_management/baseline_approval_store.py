"""基线变更审批：待审批变更存于运行时配置，不新增数据库表。"""
from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ProjectDashboardConfig

logger = logging.getLogger(__name__)
CONFIG_KEY = "release_baseline_approval_requests"
MAX_ITEMS = 200


def _load_items(row: ProjectDashboardConfig | None) -> list[dict[str, Any]]:
    if row is None or not isinstance(row.config_value, list):
        return []
    return [item for item in row.config_value if isinstance(item, dict)]


def _pending_payload(row: ProjectDashboardConfig | None) -> list[dict[str, Any]]:
    return _load_items(row)


async def list_approval_requests(
    db: AsyncSession,
    *,
    status: str | None = None,
    limit: int = 50,
) -> list[dict[str, Any]]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    items = _pending_payload(row)
    if status:
        items = [item for item in items if item.get("status") == status]
    return items[:limit]


async def _save_requests(
    db: AsyncSession,
    row: ProjectDashboardConfig | None,
    items: list[dict[str, Any]],
) -> None:
    items = items[:MAX_ITEMS]
    if row is None:
        db.add(ProjectDashboardConfig(
            config_key=CONFIG_KEY,
            config_value=items,
            description="发布件基线变更审批请求",
        ))
    else:
        row.config_value = items
    await db.commit()


async def create_approval_request(
    db: AsyncSession,
    *,
    data: dict[str, Any],
    requested_by: str | None = None,
) -> dict[str, Any]:
    component_name = str(data.get("component_name") or "").strip()
    if not component_name:
        raise ValueError("组件名称不能为空")
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    items = _pending_payload(row)
    request = {
        "id": uuid.uuid4().hex,
        "component_name": component_name,
        "payload": {
            "component_name": component_name,
            "component_category": data.get("component_category") or None,
            "approved_versions": data.get("approved_versions") or [],
            "min_version": data.get("min_version") or None,
            "max_version": data.get("max_version") or None,
            "notes": data.get("notes") or None,
            "is_active": data.get("is_active", True),
            "workflow_id": data.get("workflow_id"),
        },
        "requested_by": requested_by or "system",
        "requested_at": datetime.now(UTC).isoformat(),
        "status": "pending",
        "reviewed_by": None,
        "reviewed_at": None,
        "review_note": None,
    }
    items.insert(0, request)
    await _save_requests(db, row, items)
    try:
        from release_management.baseline_subscription_store import (
            list_subscriptions,
            match_subscriptions,
        )
        from release_management.release_notification_service import publish_event

        notify_emails: list[str] = []
        if await list_subscriptions(db):
            matched = await match_subscriptions(
                db,
                component_name=component_name,
                workflow_id=request["payload"].get("workflow_id"),
            )
            for subscription in matched:
                for email in subscription.get("emails") or []:
                    if email and email not in notify_emails:
                        notify_emails.append(email)
        payload = dict(request)
        if notify_emails:
            payload["notify_emails"] = notify_emails
        await publish_event(
            db,
            event_type="release_baseline_approval_pending",
            severity="warning",
            title=f"待审批基线变更：{component_name}",
            summary=(
                f"{requested_by or 'system'} 提交了 {component_name} 基线变更，"
                f"请管理员审批"
            ),
            payload=payload,
            dedupe_key=f"baseline-approval-pending:{request['id']}",
            deliver=True,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Publish baseline approval pending notification failed: %s", exc)
    return request


async def _find_request(
    db: AsyncSession, request_id: str
) -> tuple[ProjectDashboardConfig | None, list[dict[str, Any]], dict[str, Any] | None]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    items = _pending_payload(row)
    for item in items:
        if str(item.get("id")) == request_id:
            return row, items, item
    return row, items, None


async def approve_approval_request(
    db: AsyncSession,
    *,
    request_id: str,
    reviewed_by: str | None = None,
    review_note: str | None = None,
) -> dict[str, Any]:
    row, items, request = await _find_request(db, request_id)
    if not request:
        raise ValueError("审批请求不存在")
    if request.get("status") != "pending":
        raise ValueError("审批请求已处理")
    from release_management.third_party_service import ThirdPartyService

    payload = dict(request.get("payload") or {})
    reviewed_at = datetime.now(UTC).isoformat()
    approval_context = {
        "request_id": request.get("id"),
        "requested_by": request.get("requested_by"),
        "requested_at": request.get("requested_at"),
        "reviewed_by": reviewed_by or "system",
        "reviewed_at": reviewed_at,
        "review_note": review_note,
        "decision": "approved",
    }
    result = await ThirdPartyService(db).create_or_update_baseline(
        payload,
        changed_by=reviewed_by or "system",
        approval=approval_context,
    )
    request["status"] = "approved"
    request["reviewed_by"] = reviewed_by or "system"
    request["reviewed_at"] = reviewed_at
    request["review_note"] = review_note
    await _save_requests(db, row, items)
    await _publish_decided(
        db,
        request=request,
        decision="approved",
        reviewed_by=reviewed_by,
        review_note=review_note,
    )
    return {"request": request, "baseline": result}


async def reject_approval_request(
    db: AsyncSession,
    *,
    request_id: str,
    reviewed_by: str | None = None,
    review_note: str | None = None,
) -> dict[str, Any]:
    row, items, request = await _find_request(db, request_id)
    if not request:
        raise ValueError("审批请求不存在")
    if request.get("status") != "pending":
        raise ValueError("审批请求已处理")
    request["status"] = "rejected"
    request["reviewed_by"] = reviewed_by or "system"
    request["reviewed_at"] = datetime.now(UTC).isoformat()
    request["review_note"] = review_note
    await _save_requests(db, row, items)
    await _publish_decided(
        db,
        request=request,
        decision="rejected",
        reviewed_by=reviewed_by,
        review_note=review_note,
    )
    return {"request": request}


async def _publish_decided(
    db: AsyncSession,
    *,
    request: dict[str, Any],
    decision: str,
    reviewed_by: str | None,
    review_note: str | None,
) -> None:
    try:
        from infrastructure.persistence.models import User
        from release_management.release_notification_service import publish_event

        requested_by = request.get("requested_by")
        user = (await db.execute(
            select(User).where(User.username == requested_by)
        )).scalar_one_or_none()
        payload = dict(request)
        if user and user.email:
            payload["notify_emails"] = [user.email]
        decision_label = "已通过" if decision == "approved" else "已驳回"
        await publish_event(
            db,
            event_type="release_baseline_approval_decided",
            severity="info",
            title=f"基线变更{decision_label}：{request.get('component_name')}",
            summary=(
                f"{reviewed_by or 'system'} {decision_label}了 "
                f"{request.get('component_name')} 的基线变更"
                + (f"：{review_note}" if review_note else "")
            ),
            payload=payload,
            dedupe_key=f"baseline-approval-decided:{request.get('id')}",
            deliver=True,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Publish baseline approval decided notification failed: %s", exc)
