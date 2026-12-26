"""发布件事件投递到通知中心（结构化事件，渠道由通知中心策略决定）。"""
from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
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
    merge_window_minutes: int = 0,
    deliver: bool = False,
) -> dict[str, Any]:
    """按 dedupe_key 幂等写入通知事件，供通知中心展示/后续投递。

    merge_window_minutes > 0 时，同来源/类型的时间窗内事件合并计数，抑制风暴。
    """
    key = dedupe_key[:255]
    existing = (await db.execute(
        select(NotificationEvent).where(NotificationEvent.dedupe_key == key)
    )).scalar_one_or_none()
    if existing is not None:
        return {"id": existing.id, "created": False}

    if merge_window_minutes > 0:
        since = datetime.now(UTC) - timedelta(minutes=merge_window_minutes)
        recent = (await db.execute(
            select(NotificationEvent)
            .where(
                NotificationEvent.source == SOURCE,
                NotificationEvent.event_type == event_type,
                NotificationEvent.created_at >= since,
            )
            .order_by(NotificationEvent.created_at.desc())
            .limit(1)
        )).scalar_one_or_none()
        if recent is not None:
            merged = dict(recent.payload or {})
            merged["occurrences"] = int(merged.get("occurrences") or 1) + 1
            merged["latest_payload"] = payload
            recent.payload = merged
            recent.summary = summary or recent.summary
            recent.title = title[:500]
            await db.commit()
            return {"id": recent.id, "created": False, "merged": True}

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
    result: dict[str, Any] = {"id": event.id, "created": True}
    if deliver:
        result["delivery"] = await _deliver_event(db, event)
    return result


async def _deliver_event(
    db: AsyncSession, event: NotificationEvent
) -> dict[str, Any]:
    """按配置实际投递渠道；未启用或无可达渠道时仅保留事件。"""
    from infrastructure.core.config import settings

    if not settings.RELEASE_NOTIFY_ENABLED:
        return {"dispatched": False, "reason": "disabled"}

    payload = event.payload if isinstance(event.payload, dict) else {}
    payload_recipients = [
        str(item).strip()
        for item in (payload.get("notify_emails") or [])
        if str(item).strip()
    ]
    if payload_recipients:
        recipients = payload_recipients
    else:
        configured = [
            item.strip()
            for item in (settings.RELEASE_NOTIFY_EMAILS or "").split(",")
            if item.strip()
        ]
        recipients = list(configured)
        if not recipients:
            from infrastructure.persistence.models import NotificationContact

            recipients = list((await db.execute(
                select(NotificationContact.email).where(
                    NotificationContact.enabled.is_(True),
                    NotificationContact.email.is_not(None),
                )
            )).scalars().all())
    recipients = [email for email in recipients if email]
    if not recipients:
        return {"dispatched": False, "reason": "no_recipients"}

    from notifications.service import NotificationDispatcher

    dispatcher = NotificationDispatcher(db)
    channels = await dispatcher.resolve_channels(event.severity)
    body = f"<p>{event.summary or ''}</p>"
    detail_url = (event.payload or {}).get("details_url")
    if detail_url:
        body += f'<p><a href="{detail_url}">查看详情</a></p>'
    try:
        result = await dispatcher.dispatch(
            email_subject=event.title,
            email_html=body,
            email_recipients=recipients,
            channels=channels,
            source=SOURCE,
            event_type=event.event_type,
            severity=event.severity,
            title=event.title,
            summary=event.summary,
            payload=event.payload or {},
            dedupe_key=event.dedupe_key,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Release notification dispatch failed: %s", exc)
        return {"dispatched": False, "reason": str(exc)}
    return {"dispatched": True, "result": result}
