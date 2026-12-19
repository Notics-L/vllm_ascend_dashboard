"""配套关系规则的解析、匹配与冲突检测。

本模块只包含纯函数，便于单元测试和 P0-3 预检复用，不直接访问数据库。
"""
from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

from packaging.specifiers import InvalidSpecifier, SpecifierSet

from release_management.dependency_parser import canonical_component
from release_management.version_model import normalize_public_version

RELATIONS = ("requires", "conflicts", "tested_with", "resolves_to")
SEVERITIES = ("block", "warn", "info")
STATUSES = ("draft", "active", "deprecated")
SOURCES = (
    "manual",
    "upstream_matrix",
    "package_metadata",
    "ci_known_good",
    "failure_mining",
    "rule_mining",
)
VERSION_ENV_KEYS = ("python", "cann")
LIST_ENV_KEYS = ("arch", "os", "device", "build_variant")


def parse_constraint(text: str | None) -> dict[str, Any]:
    """解析 PEP440 约束，空值表示不限版本。"""
    raw = (text or "").strip()
    if not raw:
        return {"ok": True, "normalized": None, "error": None}
    try:
        spec = SpecifierSet(raw)
    except InvalidSpecifier as exc:
        return {"ok": False, "normalized": raw, "error": str(exc)}
    return {"ok": True, "normalized": str(spec) or None, "error": None}


def version_satisfies(version: str | None, constraint: str | None) -> bool:
    """判断 public version 是否满足约束；无约束视为满足。"""
    parsed = parse_constraint(constraint)
    if not parsed["ok"]:
        return False
    if not parsed["normalized"]:
        return True
    if not version:
        return False
    public = normalize_public_version(version)
    if not public:
        return False
    try:
        return SpecifierSet(parsed["normalized"]).contains(public, prereleases=True)
    except InvalidSpecifier:
        return False


def _match_scalar(expected: Any, actual: Any, key: str) -> str:
    if actual is None or actual == "":
        return "unknown"
    if isinstance(expected, (list, tuple, set)):
        values = [str(item) for item in expected]
        actual_text = str(actual).strip().lower()
        if key in VERSION_ENV_KEYS:
            parsed = parse_constraint(",".join(values))
            if not parsed["ok"] or not parsed["normalized"]:
                return "unknown"
            return (
                "matched"
                if SpecifierSet(parsed["normalized"]).contains(
                    normalize_public_version(str(actual)), prereleases=True
                )
                else "not_matched"
            )
        return (
            "matched"
            if actual_text in {value.lower() for value in values}
            else "not_matched"
        )

    if key in VERSION_ENV_KEYS:
        parsed = parse_constraint(str(expected))
        if not parsed["ok"]:
            return "unknown"
        if not parsed["normalized"]:
            return "matched"
        return (
            "matched"
            if SpecifierSet(parsed["normalized"]).contains(
                normalize_public_version(str(actual)), prereleases=True
            )
            else "not_matched"
        )

    return (
        "matched"
        if str(expected).strip().lower() == str(actual).strip().lower()
        else "not_matched"
    )


def match_environment(
    env_constraints: dict[str, Any] | None,
    actual_env: dict[str, Any] | None,
) -> dict[str, Any]:
    """返回 matched / not_matched / unknown 及逐维说明。"""
    constraints = env_constraints or {}
    actual = actual_env or {}
    if not constraints:
        return {"status": "matched", "details": {}}

    details: dict[str, str] = {}
    has_unknown = False
    for key, expected in constraints.items():
        result = _match_scalar(expected, actual.get(key), key)
        details[key] = result
        if result == "not_matched":
            return {"status": "not_matched", "details": details}
        if result == "unknown":
            has_unknown = True

    return {
        "status": "unknown" if has_unknown else "matched",
        "details": details,
    }


def _normalize_env(env: dict[str, Any] | None) -> dict[str, Any]:
    if not env:
        return {}
    normalized: dict[str, Any] = {}
    for key, value in env.items():
        if value is None or value == "":
            continue
        if key in VERSION_ENV_KEYS:
            parsed = parse_constraint(str(value))
            normalized[key] = parsed["normalized"] or str(value)
        elif isinstance(value, (list, tuple, set)):
            normalized[key] = sorted({str(item).strip() for item in value if str(item).strip()})
        else:
            normalized[key] = str(value).strip()
    return normalized


def _parse_datetime(value: Any) -> datetime | None | bool:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return False


def normalize_rule_payload(data: dict[str, Any]) -> dict[str, Any]:
    """规范化规则输入并收集校验错误。"""
    errors: list[str] = []
    left_component, _, _ = canonical_component(str(data.get("left_component") or "").strip())
    right_component, _, _ = canonical_component(str(data.get("right_component") or "").strip())
    if not left_component:
        errors.append("left_component_required")
    if not right_component:
        errors.append("right_component_required")

    relation = str(data.get("relation") or "").strip()
    if relation not in RELATIONS:
        errors.append("invalid_relation")

    severity = str(data.get("severity") or "warn").strip()
    if severity not in SEVERITIES:
        errors.append("invalid_severity")
        severity = "warn"

    status = str(data.get("status") or "draft").strip()
    if status not in STATUSES:
        errors.append("invalid_status")
        status = "draft"

    source = str(data.get("source") or "manual").strip()
    if source not in SOURCES:
        errors.append("invalid_source")
        source = "manual"

    left_constraint = parse_constraint(data.get("left_constraint"))
    right_constraint = parse_constraint(data.get("right_constraint"))
    if not left_constraint["ok"]:
        errors.append("invalid_left_constraint")
    if not right_constraint["ok"]:
        errors.append("invalid_right_constraint")

    try:
        confidence = float(data.get("confidence", 1.0))
    except (TypeError, ValueError):
        confidence = 1.0
        errors.append("invalid_confidence")
    confidence = min(1.0, max(0.0, confidence))

    rule_name = str(data.get("rule_name") or "").strip()
    if not rule_name:
        rule_name = f"{left_component}-{relation}-{right_component}".replace(" ", "-")

    effective_from = _parse_datetime(data.get("effective_from"))
    effective_to = _parse_datetime(data.get("effective_to"))
    if effective_from is False:
        errors.append("invalid_effective_from")
        effective_from = None
    if effective_to is False:
        errors.append("invalid_effective_to")
        effective_to = None

    if errors and status == "active":
        errors.append("active_rule_must_be_valid")
        status = "draft"

    repo_owner = str(data.get("repo_owner") or "").strip() or None
    repo_name = str(data.get("repo_name") or "").strip() or None
    if repo_name and not repo_owner:
        errors.append("repo_name_requires_owner")

    return {
        "rule_name": rule_name,
        "repo_owner": repo_owner,
        "repo_name": repo_name,
        "left_component": left_component,
        "left_constraint": left_constraint["normalized"],
        "right_component": right_component,
        "right_constraint": right_constraint["normalized"],
        "relation": relation,
        "env_constraints": _normalize_env(data.get("env_constraints")),
        "severity": severity,
        "status": status,
        "source": source,
        "source_ref": data.get("source_ref") or None,
        "confidence": confidence,
        "effective_from": effective_from,
        "effective_to": effective_to,
        "notes": data.get("notes") or None,
        "validation_errors": errors,
    }


def _rule_dict(rule: Any) -> dict[str, Any]:
    if isinstance(rule, dict):
        return rule
    return {
        "id": getattr(rule, "id", None),
        "rule_name": getattr(rule, "rule_name", None),
        "left_component": getattr(rule, "left_component", None),
        "left_constraint": getattr(rule, "left_constraint", None),
        "right_component": getattr(rule, "right_component", None),
        "right_constraint": getattr(rule, "right_constraint", None),
        "relation": getattr(rule, "relation", None),
        "env_constraints": getattr(rule, "env_constraints", None),
    }


def _constraints_overlap(
    left: str | None,
    right: str | None,
) -> bool:
    """保守判断两个约束是否存在交集。无法确定时视为有交集。"""
    left_parsed = parse_constraint(left)
    right_parsed = parse_constraint(right)
    if not left_parsed["ok"] or not right_parsed["ok"]:
        return False
    left_text = left_parsed["normalized"]
    right_text = right_parsed["normalized"]
    if not left_text or not right_text:
        return True
    if left_text == right_text:
        return True
    if left_text.startswith("==") and right_text.startswith("=="):
        return left_text == right_text
    if left_text.startswith("=="):
        return version_satisfies(left_text[2:], right_text)
    if right_text.startswith("=="):
        return version_satisfies(right_text[2:], left_text)
    return True


def _env_overlap(left: dict[str, Any] | None, right: dict[str, Any] | None) -> bool:
    left_env = left or {}
    right_env = right or {}
    for key in set(left_env) & set(right_env):
        left_value = left_env[key]
        right_value = right_env[key]
        if key in LIST_ENV_KEYS:
            left_list = {
                str(item).lower()
                for item in (left_value if isinstance(left_value, list) else [left_value])
            }
            right_list = {
                str(item).lower()
                for item in (right_value if isinstance(right_value, list) else [right_value])
            }
            if not (left_list & right_list):
                return False
        elif key in VERSION_ENV_KEYS:
            if not _constraints_overlap(str(left_value), str(right_value)):
                return False
        elif str(left_value).lower() != str(right_value).lower():
            return False
    return True


def detect_rule_conflicts(
    new_rule: dict[str, Any],
    existing_rules: list[Any],
) -> list[dict[str, Any]]:
    """检测重复与矛盾规则。existing 可为 ORM 对象或 dict。"""
    conflicts: list[dict[str, Any]] = []
    for existing in existing_rules:
        rule = _rule_dict(existing)
        same_pair = (
            rule.get("left_component") == new_rule.get("left_component")
            and rule.get("right_component") == new_rule.get("right_component")
            and _env_overlap(rule.get("env_constraints"), new_rule.get("env_constraints"))
        )
        if not same_pair:
            continue

        if (
            rule.get("relation") == new_rule.get("relation")
            and parse_constraint(rule.get("left_constraint"))["normalized"]
            == parse_constraint(new_rule.get("left_constraint"))["normalized"]
            and parse_constraint(rule.get("right_constraint"))["normalized"]
            == parse_constraint(new_rule.get("right_constraint"))["normalized"]
        ):
            conflicts.append({
                "type": "duplicate",
                "rule_id": rule.get("id"),
                "rule_name": rule.get("rule_name"),
                "message": "两条规则的组件、约束、关系与环境完全相同",
            })
            continue

        relations = {rule.get("relation"), new_rule.get("relation")}
        if relations == {"requires", "conflicts"}:
            if _constraints_overlap(
                rule.get("right_constraint"), new_rule.get("right_constraint")
            ):
                conflicts.append({
                    "type": "contradiction",
                    "rule_id": rule.get("id"),
                    "rule_name": rule.get("rule_name"),
                    "message": "同一组件对同时存在 requires 与 conflicts 规则",
                })

    return conflicts


def dump_env(env: dict[str, Any] | None) -> str:
    return json.dumps(_normalize_env(env), ensure_ascii=False, sort_keys=True)


def is_valid_rule_name(name: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,254}", name or ""))
