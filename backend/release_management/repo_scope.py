"""配套规则/门禁的仓库作用域解析（P2-C）。"""
from __future__ import annotations

from typing import Any

RULE_SCOPE_GLOBAL = 1
RULE_SCOPE_ORG = 2
RULE_SCOPE_REPO = 3


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _clean(value: Any) -> str | None:
    text = str(value or "").strip()
    return text or None


def rule_scope_rank(
    rule: Any,
    owner: str | None,
    repo: str | None,
) -> int:
    """0=不适用；1=全局；2=组织；3=仓库。"""
    rule_owner = _clean(_get(rule, "repo_owner"))
    rule_repo = _clean(_get(rule, "repo_name"))
    owner = _clean(owner)
    repo = _clean(repo)

    if rule_owner is None and rule_repo is None:
        return RULE_SCOPE_GLOBAL
    if rule_owner is not None and rule_repo is None:
        return RULE_SCOPE_ORG if owner and rule_owner == owner else 0
    if rule_owner is not None and rule_repo is not None:
        if owner and repo and rule_owner == owner and rule_repo == repo:
            return RULE_SCOPE_REPO
        return 0
    return 0


def rule_identity(rule: Any) -> tuple[str, str, str, str, str]:
    return (
        str(_get(rule, "left_component") or ""),
        str(_get(rule, "right_component") or ""),
        str(_get(rule, "relation") or ""),
        str(_get(rule, "left_constraint") or ""),
        str(_get(rule, "right_constraint") or ""),
    )


def filter_rules_by_scope(
    rules: list[Any],
    owner: str | None,
    repo: str | None,
) -> list[Any]:
    """过滤不适用规则，并按身份保留最高作用域的一条。"""
    best: dict[tuple[str, str, str, str, str], tuple[int, Any]] = {}
    for rule in rules:
        rank = rule_scope_rank(rule, owner, repo)
        if rank == 0:
            continue
        key = rule_identity(rule)
        current = best.get(key)
        if current is None or rank > current[0]:
            best[key] = (rank, rule)
    return [rule for _, rule in best.values()]


def repo_scope_rank(
    config: Any,
    owner: str | None,
    repo: str | None,
) -> int:
    """门禁配置的仓库匹配等级：0 不匹配；1 全局；2 组织；3 仓库。"""
    return rule_scope_rank(config, owner, repo)
