"""发布件门禁豁免：存于运行时配置，支持到期与范围匹配，无需改表。"""
from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ProjectDashboardConfig

CONFIG_KEY = "release_exemptions"
SCOPE_TYPES = {"global", "workflow", "commit", "pr"}
DEFAULT_DAYS = 7


def _parse_time(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def is_active(exemption: dict[str, Any], now: datetime | None = None) -> bool:
    moment = now or datetime.now(UTC)
    expires_at = _parse_time(exemption.get("expires_at"))
    if expires_at is not None and expires_at < moment:
        return False
    return True


def covers_findings(
    exemption: dict[str, Any],
    blocked_findings: list[dict[str, Any]],
) -> bool:
    """判断豁免是否覆盖全部阻断项；rule 为空表示整条豁免。"""
    rule = str(exemption.get("rule") or "")
    if not rule or not blocked_findings:
        return True
    for finding in blocked_findings:
        candidates = {
            str(finding.get("rule_name") or ""),
            str(finding.get("rule_id") or ""),
            str(finding.get("left_component") or ""),
        }
        if rule not in candidates:
            return False
    return True


def match_exemption(
    exemption: dict[str, Any],
    *,
    workflow_id: int | None,
    commit_sha: str | None,
    pr_number: int | None,
) -> bool:
    scope_type = str(exemption.get("scope_type") or "global")
    scope_value = str(exemption.get("scope_value") or "")
    if scope_type == "global":
        return True
    if scope_type == "workflow":
        return workflow_id is not None and str(workflow_id) == scope_value
    if scope_type == "commit":
        return bool(commit_sha) and str(commit_sha) == scope_value
    if scope_type == "pr":
        return pr_number is not None and str(pr_number) == scope_value
    return False


async def _load_items(db: AsyncSession) -> tuple[ProjectDashboardConfig | None, list[dict[str, Any]]]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    items = row.config_value if row and isinstance(row.config_value, list) else []
    return row, list(items)


async def _save_items(db: AsyncSession, row: ProjectDashboardConfig | None, items: list[dict[str, Any]]) -> None:
    if row is None:
        db.add(ProjectDashboardConfig(
            config_key=CONFIG_KEY,
            config_value=items,
            description="发布件门禁豁免记录",
        ))
    else:
        row.config_value = items
    await db.commit()


async def list_exemptions(db: AsyncSession, include_expired: bool = True) -> list[dict[str, Any]]:
    _, items = await _load_items(db)
    now = datetime.now(UTC)
    result = []
    for item in items:
        active = is_active(item, now)
        if active or include_expired:
            result.append({**item, "active": active})
    return result


async def create_exemption(
    db: AsyncSession,
    *,
    scope_type: str,
    scope_value: str,
    reason: str,
    approved_by: str,
    rule: str = "",
    days: int = DEFAULT_DAYS,
) -> dict[str, Any]:
    if scope_type not in SCOPE_TYPES:
        raise ValueError(f"unsupported scope_type: {scope_type}")
    if scope_type != "global" and not scope_value:
        raise ValueError("scope_value is required")
    window = max(1, int(days or DEFAULT_DAYS))
    now = datetime.now(UTC)
    item = {
        "id": uuid.uuid4().hex,
        "scope_type": scope_type,
        "scope_value": scope_value if scope_type != "global" else "",
        "reason": reason,
        "approved_by": approved_by,
        "rule": rule,
        "created_at": now.isoformat(),
        "expires_at": (now + timedelta(days=window)).isoformat(),
    }
    row, items = await _load_items(db)
    items.append(item)
    await _save_items(db, row, items)
    return {**item, "active": True}


async def revoke_exemption(db: AsyncSession, exemption_id: str) -> bool:
    row, items = await _load_items(db)
    remaining = [item for item in items if str(item.get("id")) != exemption_id]
    if len(remaining) == len(items):
        return False
    await _save_items(db, row, remaining)
    return True


async def active_exemptions(
    db: AsyncSession,
    *,
    workflow_id: int | None,
    commit_sha: str | None,
    pr_number: int | None,
) -> list[dict[str, Any]]:
    now = datetime.now(UTC)
    _, items = await _load_items(db)
    return [
        item
        for item in items
        if is_active(item, now)
        and match_exemption(
            item,
            workflow_id=workflow_id,
            commit_sha=commit_sha,
            pr_number=pr_number,
        )
    ]
