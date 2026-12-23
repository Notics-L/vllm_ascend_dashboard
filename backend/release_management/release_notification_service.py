"""发布件事件投递到通知中心（结构化事件，渠道由通知中心策略决定）。"""
from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import NotificationEvent

logger = logging.getLogger(__name__)

SOURCE = "release_management"


def event_severity(
    preflight_status: str | None,
    gate_decision: str | None,
) -> str | None:
    """映射为通知严重级；无需通知时返回 None。"""
    decision = str(gate_decision or "").lower()
    if decision == "block":
        return "critical"
    if decision == "warn":
        return "warning"
    if str(preflight_status or "").lower() in ("warn", "block"):
        return "warning"
    return None


def attribution_severity(verdict: str | None) -> str | None:
    """溯源结论严重级：已确认 critical、很可能 warning，其余不通知。"""
    value = str(verdict or "").lower()
    if value == "confirmed":
        return "critical"
    if value == "likely":
        return "warning"
    return None


async def publish_event(
    db: AsyncSession,
    *,
    event_type: str,
    severity: str,
    title: str,
    summary: str | None,
    payload: dict[str, Any],
    dedupe_key: str,
) -> dict[str, Any]:
    """按 dedupe_key 幂等写入通知事件，供通知中心展示/后续投递。"""
    key = dedupe_key[:255]
    existing = (await db.execute(
        select(NotificationEvent).where(NotificationEvent.dedupe_key == key)
    )).scalar_one_or_none()
    if existing is not None:
        return {"id": existing.id, "created": False}

    event = NotificationEvent(
        source=SOURCE,
        event_type=event_type,
        severity=severity,
        title=title[:500],
        summary=summary,
        payload=payload,
        dedupe_key=key,
        status="pending",
    )
    db.add(event)
    await db.commit()
    await db.refresh(event)
    return {"id": event.id, "created": True}
