"""失败分析分级重试策略：次数上限、指数退避与抖动。"""

from __future__ import annotations

import random
from dataclasses import dataclass

from failure_analysis.failure_errors import RECOVERABLE_CATEGORIES, FailureCategory

DEFAULT_RETRY_POLICY: dict = {
    "enabled": True,
    "max_attempts": 3,
    "base_seconds": 60,
    "factor": 3,
    "max_seconds": 1800,
    "jitter_ratio": 0.2,
    "per_category_max": {
        "timeout": 2,
        "network": 4,
        "rate_limit": 4,
        "report_parse_failed": 2,
        "tool_error": 3,
    },
}


@dataclass
class RetryDecision:
    should_retry: bool
    next_attempt: int
    retry_after_seconds: int | None
    reason: str


def _as_int(value, default: int, minimum: int = 0) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(minimum, parsed)


def normalize_policy(raw: dict | None) -> dict:
    """Merge user/project config over defaults, coercing numeric fields."""
    policy = {
        **DEFAULT_RETRY_POLICY,
        "per_category_max": dict(DEFAULT_RETRY_POLICY["per_category_max"]),
    }
    if isinstance(raw, dict):
        for key in ("enabled",):
            if key in raw:
                policy[key] = bool(raw[key])
        for key in ("max_attempts", "base_seconds", "factor", "max_seconds"):
            if key in raw:
                policy[key] = _as_int(raw[key], policy[key], 1)
        try:
            policy["jitter_ratio"] = min(1.0, max(0.0, float(raw.get("jitter_ratio", policy["jitter_ratio"]))))
        except (TypeError, ValueError):
            pass
        per_category = raw.get("per_category_max")
        if isinstance(per_category, dict):
            policy["per_category_max"].update(
                {str(k): _as_int(v, 1, 1) for k, v in per_category.items()}
            )
    return policy


def category_limit(policy: dict, category: FailureCategory | str) -> int:
    value = category.value if isinstance(category, FailureCategory) else str(category)
    per_category = policy.get("per_category_max") or {}
    return _as_int(per_category.get(value), _as_int(policy.get("max_attempts"), 3, 1), 1)


def decide_retry(
    category: FailureCategory | str,
    attempt: int,
    policy: dict | None = None,
    *,
    rng: random.Random | None = None,
) -> RetryDecision:
    """Decide whether to retry after ``attempt`` failed attempts (1-based)."""
    policy = normalize_policy(policy)
    attempt = max(1, _as_int(attempt, 1, 1))
    cat = category if isinstance(category, FailureCategory) else FailureCategory(str(category))
    if not policy.get("enabled", True):
        return RetryDecision(False, attempt, None, "自动重试已关闭")
    if cat not in RECOVERABLE_CATEGORIES:
        return RetryDecision(False, attempt, None, f"{cat.value} 属于不可恢复错误")
    limit = category_limit(policy, cat)
    if attempt >= limit:
        return RetryDecision(False, attempt, None, f"已达到最大重试次数 {limit}")

    base = _as_int(policy.get("base_seconds"), 60, 1)
    factor = _as_int(policy.get("factor"), 3, 1)
    max_seconds = _as_int(policy.get("max_seconds"), 1800, 1)
    jitter_ratio = float(policy.get("jitter_ratio", 0.2) or 0)
    raw_delay = min(max_seconds, base * (factor ** (attempt - 1)))
    if jitter_ratio > 0:
        generator = rng or random
        raw_delay *= 1 + generator.uniform(-jitter_ratio, jitter_ratio)
    delay = max(1, int(round(min(max_seconds, raw_delay))))
    return RetryDecision(
        True,
        attempt + 1,
        delay,
        f"第 {attempt} 次失败，{delay}s 后进行第 {attempt + 1} 次尝试",
    )


def next_retry_at(now, decision: RetryDecision):
    """Return a datetime for the queue row, or None when not retrying."""
    if not decision.should_retry or decision.retry_after_seconds is None:
        return None
    from datetime import timedelta

    return now + timedelta(seconds=decision.retry_after_seconds)


async def load_policy_from_db(db, config_key: str = "failure_analysis_agent_config") -> dict:
    """Load retry overrides from a project dashboard config row."""
    try:
        from sqlalchemy import select

        from infrastructure.persistence.models import ProjectDashboardConfig

        row = (
            await db.execute(
                select(ProjectDashboardConfig).where(
                    ProjectDashboardConfig.config_key == config_key
                )
            )
        ).scalar_one_or_none()
        if row and isinstance(row.config_value, dict):
            configured = row.config_value.get("retry")
            if isinstance(configured, dict):
                return normalize_policy(configured)
            flat = {
                key: row.config_value[key]
                for key in (
                    "enabled",
                    "max_attempts",
                    "base_seconds",
                    "factor",
                    "max_seconds",
                    "jitter_ratio",
                    "per_category_max",
                )
                if key in row.config_value
            }
            if flat:
                return normalize_policy(flat)
    except Exception:  # noqa: BLE001 - fall back rather than block retries
        pass
    return normalize_policy(None)
