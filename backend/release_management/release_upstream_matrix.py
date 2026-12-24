"""上游支持矩阵（离线导入）：校验组件版本与配套依赖的匹配关系。"""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ProjectDashboardConfig
from release_management.version_model import normalize_version

CONFIG_KEY = "release_upstream_matrix"


def normalize_entries(raw: Any) -> list[dict[str, Any]]:
    """把用户导入的数据规范化为 [{component, version, requires}]。"""
    if isinstance(raw, dict):
        raw = raw.get("entries")
    if not isinstance(raw, list):
        return []

    entries: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        component = str(item.get("component") or "").strip()
        version = str(item.get("version") or "").strip()
        requires = item.get("requires") or {}
        if not component or not version or not isinstance(requires, dict):
            continue
        normalized_requires = {
            str(name).strip(): str(value).strip()
            for name, value in requires.items()
            if str(name).strip() and str(value).strip()
        }
        entries.append({
            "component": component,
            "version": version,
            "requires": normalized_requires,
        })
    return entries


def parse_matrix_content(text: str) -> list[dict[str, Any]]:
    """解析仓库中的矩阵文件（JSON：数组或 {entries: [...]}）。"""
    return normalize_entries(json.loads(text or "[]"))


def evaluate_matrix(
    entries: list[dict[str, Any]],
    versions: dict[str, str],
) -> list[dict[str, Any]]:
    """按矩阵校验实际组件版本，返回不匹配项 findings。"""
    findings: list[dict[str, Any]] = []
    for entry in entries:
        component = entry.get("component")
        version = entry.get("version")
        if not component or not version:
            continue
        actual_base = versions.get(component)
        if not actual_base:
            continue
        if normalize_version(actual_base) != normalize_version(version):
            continue
        for dependency, expected in (entry.get("requires") or {}).items():
            actual = versions.get(dependency)
            if not actual:
                continue
            if normalize_version(actual) == normalize_version(expected):
                continue
            findings.append({
                "rule_id": None,
                "rule_name": "upstream-matrix",
                "left_component": component,
                "right_component": dependency,
                "status": "warning",
                "severity": "warn",
                "confidence": 0.9,
                "message": (
                    f"{component} {version} 要求 {dependency} {expected}，"
                    f"实际 {actual}"
                ),
                "evidence": {
                    "kind": "upstream_matrix",
                    "component": component,
                    "component_version": version,
                    "dependency": dependency,
                    "expected": expected,
                    "actual": actual,
                },
            })
    return findings


async def load_entries(db: AsyncSession) -> list[dict[str, Any]]:
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    return normalize_entries(row.config_value if row else None)


async def save_entries(db: AsyncSession, raw: Any) -> list[dict[str, Any]]:
    entries = normalize_entries(raw)
    row = (await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == CONFIG_KEY
        )
    )).scalar_one_or_none()
    if row is None:
        db.add(ProjectDashboardConfig(
            config_key=CONFIG_KEY,
            config_value=entries,
            description="上游支持矩阵（离线导入）",
        ))
    else:
        row.config_value = entries
    await db.commit()
    return entries


async def sync_from_repository(
    db: AsyncSession,
    *,
    owner: str,
    repo: str,
    path: str,
    ref: str | None = None,
) -> list[dict[str, Any]]:
    """从仓库拉取矩阵 JSON 并保存；失败向上抛出由调用方处理。"""
    from infrastructure.clients.github_client import GitHubClient

    client = GitHubClient(owner=owner, repo=repo)
    try:
        content = await client.get_repository_file_content(path, ref)
    finally:
        await client.close()
    return await save_entries(db, parse_matrix_content(content))
