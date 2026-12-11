"""Actions 函数 GitHub API 禁用策略的数据库存储与校验。"""

from __future__ import annotations

from datetime import UTC, datetime
from fnmatch import fnmatchcase

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ProjectDashboardConfig

GITHUB_POLICY_CONFIG_KEY = "workflow_actions_github_policy"
ALLOWED_GITHUB_METHODS = ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE")
DEFAULT_BLOCKED_METHODS = ("DELETE",)
MAX_BLOCKED_PATHS = 100
MAX_PATH_PATTERN_LENGTH = 200


def normalize_policy(
    blocked_methods: list[str] | tuple[str, ...],
    blocked_paths: list[str] | tuple[str, ...],
) -> tuple[list[str], list[str]]:
    methods: list[str] = []
    for raw in blocked_methods:
        method = str(raw).strip().upper()
        if not method:
            continue
        if method not in ALLOWED_GITHUB_METHODS:
            raise ValueError(f"不支持的 HTTP 方法：{raw}")
        if method not in methods:
            methods.append(method)

    paths: list[str] = []
    for raw in blocked_paths:
        pattern = str(raw).strip()
        if not pattern:
            continue
        if len(pattern) > MAX_PATH_PATTERN_LENGTH:
            raise ValueError(f"禁用路径规则不能超过 {MAX_PATH_PATTERN_LENGTH} 个字符")
        if not pattern.startswith("/"):
            raise ValueError(f"禁用路径规则必须以 / 开头：{pattern}")
        if any(ch.isspace() or ord(ch) < 32 for ch in pattern) or ".." in pattern.split("/"):
            raise ValueError(f"禁用路径规则包含非法字符：{pattern}")
        if pattern not in paths:
            paths.append(pattern)
    if len(paths) > MAX_BLOCKED_PATHS:
        raise ValueError(f"禁用路径规则最多配置 {MAX_BLOCKED_PATHS} 条")
    return methods, paths


async def _get_row(db: AsyncSession) -> ProjectDashboardConfig | None:
    result = await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == GITHUB_POLICY_CONFIG_KEY
        )
    )
    return result.scalar_one_or_none()


async def get_github_policy(db: AsyncSession) -> dict:
    row = await _get_row(db)
    config = dict(row.config_value) if row and isinstance(row.config_value, dict) else {}
    raw_methods = config.get("blocked_methods")
    raw_paths = config.get("blocked_paths")
    if isinstance(raw_methods, list):
        methods = [m for m in (str(x).strip().upper() for x in raw_methods) if m in ALLOWED_GITHUB_METHODS]
    else:
        methods = list(DEFAULT_BLOCKED_METHODS)
    if isinstance(raw_paths, list):
        paths = [p for p in (str(x).strip() for x in raw_paths) if p.startswith("/")]
    else:
        paths = []
    return {
        "blocked_methods": methods,
        "blocked_paths": paths,
        "updated_at": config.get("updated_at"),
        "updated_by": config.get("updated_by"),
    }


async def save_github_policy(
    db: AsyncSession,
    blocked_methods: list[str],
    blocked_paths: list[str],
    username: str,
) -> dict:
    methods, paths = normalize_policy(blocked_methods, blocked_paths)
    now = datetime.now(UTC).isoformat()
    config = {
        "blocked_methods": methods,
        "blocked_paths": paths,
        "updated_at": now,
        "updated_by": username,
    }
    row = await _get_row(db)
    if row is None:
        db.add(
            ProjectDashboardConfig(
                config_key=GITHUB_POLICY_CONFIG_KEY,
                config_value=config,
                description="Actions 函数 GitHub API 禁用策略",
            )
        )
    else:
        row.config_value = config  # type: ignore[assignment]
    await db.commit()
    return config


def check_github_request_allowed(method: str, path: str, policy: dict) -> None:
    if method not in ALLOWED_GITHUB_METHODS:
        raise ValueError(f"不支持的 HTTP 方法：{method}")
    blocked_methods = policy.get("blocked_methods") or []
    if method in blocked_methods:
        raise ValueError(f"Actions 函数禁止执行 {method} 请求（可在管理后台 Actions 权限页配置）")
    for pattern in policy.get("blocked_paths") or []:
        if fnmatchcase(path, pattern):
            raise ValueError(f"Actions 函数禁止访问该 GitHub 接口：{path}")
