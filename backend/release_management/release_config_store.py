"""发布件运行时配置：DB 存储，env 作为默认兜底，可在页面修改。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ProjectDashboardConfig

CONFIG_KEY = "release_management_runtime"
REPAIR_RESULT_KEY = "release_duration_repair_last"
PUBLIC_FIELDS = {"webhook_async"}


def default_runtime_config() -> dict[str, Any]:
    from infrastructure.core.config import settings

    return {"webhook_async": bool(settings.RELEASE_WEBHOOK_ASYNC)}


def merge_runtime_config(
    stored: dict[str, Any] | None,
    defaults: dict[str, Any],
) -> dict[str, Any]:
    """DB 值覆盖 env 默认值，仅暴露允许的字段。"""
    merged = dict(defaults)
    if stored:
        for key in PUBLIC_FIELDS:
            if key in stored:
                merged[key] = stored[key]
    return merged


async def get_runtime_config(db: AsyncSession) -> dict[str, Any]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    stored = dict(row.config_value) if row and row.config_value else {}
    return merge_runtime_config(stored, default_runtime_config())


async def save_runtime_config(
    db: AsyncSession, payload: dict[str, Any]
) -> dict[str, Any]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    stored = dict(row.config_value) if row and row.config_value else {}
    for key in PUBLIC_FIELDS:
        if key in payload:
            stored[key] = payload[key]

    if row is None:
        row = ProjectDashboardConfig(
            config_key=CONFIG_KEY,
            config_value=stored,
            description="发布件管理运行时配置",
        )
        db.add(row)
    else:
        row.config_value = stored
    await db.commit()
    return merge_runtime_config(stored, default_runtime_config())


async def get_last_repair_result(db: AsyncSession) -> dict[str, Any] | None:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == REPAIR_RESULT_KEY
        )
    )).scalar_one_or_none()
    if not row or not isinstance(row.config_value, dict):
        return None
    return dict(row.config_value)


async def save_last_repair_result(
    db: AsyncSession, payload: dict[str, Any]
) -> None:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == REPAIR_RESULT_KEY
        )
    )).scalar_one_or_none()
    value = dict(payload)
    if row is None:
        db.add(ProjectDashboardConfig(
            config_key=REPAIR_RESULT_KEY,
            config_value=value,
            description="发布件历史耗时最近一次修复结果",
        ))
    else:
        row.config_value = value
    await db.commit()
