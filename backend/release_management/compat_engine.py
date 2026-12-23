"""配套规则求值引擎（P0-3）。

纯函数实现：组件索引、环境推导、单规则求值与汇总。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from release_management.compat_rule_service import (
    match_environment,
    version_satisfies,
)
from release_management.version_model import normalize_version

CORE_NPU_COMPONENTS = {"torch-npu", "cann", "vllm ascend"}
LOW_CONFIDENCE = 0.6


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def build_component_index(items: list[Any]) -> dict[str, dict[str, Any]]:
    """组件 -> 版本/变体索引。"""
    index: dict[str, dict[str, Any]] = {}
    for item in items:
        name = str(_get(item, "component_name") or _get(item, "component") or "").strip()
        if not name:
            continue
        public_version = str(
            _get(item, "public_version")
            or _get(item, "component_version")
            or _get(item, "version")
            or ""
        ).strip()
        if not public_version:
            continue
        entry = index.setdefault(name, {
            "versions": [],
            "variants": [],
            "raw_versions": [],
        })
        if public_version not in entry["versions"]:
            entry["versions"].append(public_version)
        variant = str(_get(item, "variant") or "unknown")
        if variant not in entry["variants"]:
            entry["variants"].append(variant)
        raw_version = str(_get(item, "raw_version") or public_version)
        if raw_version not in entry["raw_versions"]:
            entry["raw_versions"].append(raw_version)
    return index


def infer_env_context(
    items: list[Any],
    explicit: dict[str, Any] | None = None,
    snapshot_env: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """按显式 > 快照 > 推导合并环境上下文。"""
    env: dict[str, Any] = {
        key: value for key, value in (snapshot_env or {}).items() if value not in (None, "")
    }
    for key, value in (explicit or {}).items():
        if value not in (None, ""):
            env[key] = value

    index = build_component_index(items)
    variants: set[str] = set()
    for entry in index.values():
        for variant in entry["variants"]:
            if variant and variant != "unknown":
                variants.add(variant)
    if "build_variant" not in env:
        if "npu" in variants:
            env["build_variant"] = "npu"
        elif "cpu" in variants:
            env["build_variant"] = "cpu"
        elif "cuda" in variants:
            env["build_variant"] = "cuda"
        elif "rocm" in variants:
            env["build_variant"] = "rocm"

    if "device" not in env:
        if "npu" in variants or any(name.lower() in CORE_NPU_COMPONENTS for name in index):
            env["device"] = "npu"
        elif "cuda" in variants:
            env["device"] = "gpu"

    if "cann" not in env and "CANN" in index:
        env["cann"] = index["CANN"]["versions"][0]
    if "python" not in env and "Python" in index:
        env["python"] = index["Python"]["versions"][0]

    return env


def _effective_severity(rule: Any) -> str:
    severity = str(_get(rule, "severity") or "warn")
    confidence = _get(rule, "confidence")
    try:
        confidence_value = float(confidence) if confidence is not None else 1.0
    except (TypeError, ValueError):
        confidence_value = 1.0
    if confidence_value < LOW_CONFIDENCE:
        return "info"

    effective_to = _get(rule, "effective_to")
    if effective_to:
        try:
            expires_at = (
                effective_to if isinstance(effective_to, datetime)
                else datetime.fromisoformat(str(effective_to).replace("Z", "+00:00"))
            )
            now = datetime.now(UTC)
            if expires_at.tzinfo is None:
                expires_at = expires_at.replace(tzinfo=UTC)
            if expires_at < now:
                return "info"
        except (TypeError, ValueError):
            pass
    return severity


def _finding(
    rule: Any,
    status: str,
    severity: str,
    message: str,
    evidence: dict[str, Any],
) -> dict[str, Any]:
    confidence = _get(rule, "confidence")
    try:
        confidence_value = float(confidence) if confidence is not None else None
    except (TypeError, ValueError):
        confidence_value = None
    return {
        "rule_id": _get(rule, "id"),
        "rule_name": _get(rule, "rule_name"),
        "left_component": _get(rule, "left_component"),
        "right_component": _get(rule, "right_component"),
        "status": status,
        "severity": severity,
        "confidence": confidence_value,
        "message": message,
        "evidence": evidence,
    }


def evaluate_rule(
    rule: Any,
    index: dict[str, dict[str, Any]],
    env: dict[str, Any],
) -> dict[str, Any] | None:
    """求值单条规则；不适用时返回 None。"""
    left_component = str(_get(rule, "left_component") or "")
    right_component = str(_get(rule, "right_component") or "")
    relation = str(_get(rule, "relation") or "")
    left_entry = index.get(left_component)
    if not left_entry:
        return None

    left_constraint = _get(rule, "left_constraint")
    applicable_left = [
        version for version in left_entry["versions"]
        if version_satisfies(version, left_constraint)
    ]
    if not applicable_left:
        return None

    env_match = match_environment(_get(rule, "env_constraints") or {}, env)
    if env_match["status"] == "not_matched":
        return None
    if env_match["status"] == "unknown":
        return _finding(
            rule,
            "unknown",
            "info",
            "环境信息不足，无法判定该配套规则",
            {
                "left_versions": applicable_left,
                "right_versions": (index.get(right_component) or {}).get("versions", []),
                "env": env,
                "env_match": env_match,
            },
        )

    severity = _effective_severity(rule)
    right_constraint = _get(rule, "right_constraint")
    right_entry = index.get(right_component)
    right_versions = right_entry["versions"] if right_entry else []
    matching_right = [
        version for version in right_versions
        if version_satisfies(version, right_constraint)
    ]
    evidence = {
        "left_versions": applicable_left,
        "right_versions": right_versions,
        "left_constraint": left_constraint,
        "right_constraint": right_constraint,
        "env": env,
        "env_match": env_match,
        "relation": relation,
        "variants": {
            left_component: left_entry["variants"],
            right_component: (right_entry or {}).get("variants", []),
        },
    }

    if relation == "requires":
        if not right_entry:
            return _finding(
                rule, "violation", severity,
                f"缺少配套组件 {right_component}", evidence,
            )
        if matching_right:
            return _finding(rule, "pass", severity, "配套要求满足", evidence)
        return _finding(
            rule, "violation", severity,
            f"{right_component} 版本不满足 {right_constraint or '任意版本'}",
            evidence,
        )

    if relation == "conflicts":
        if matching_right:
            return _finding(
                rule, "violation", severity,
                f"{right_component} 命中冲突版本 {matching_right}",
                evidence,
            )
        return _finding(rule, "pass", severity, "未命中冲突版本", evidence)

    if relation == "tested_with":
        if not right_entry:
            return _finding(
                rule, "warning", severity,
                f"缺少已验证组合中的 {right_component}",
                evidence,
            )
        if matching_right:
            return _finding(rule, "pass", severity, "已验证组合匹配", evidence)
        return _finding(
            rule, "warning", severity,
            f"{right_component} 未命中已验证版本 {right_constraint or '任意版本'}",
            evidence,
        )

    return None


SEVERITY_RANK = {"info": 1, "warn": 2, "block": 3}
STATUS_RANK = {"pass": 0, "unknown": 1, "warning": 2, "violation": 3}


def aggregate_findings(findings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """同一规则在多阶段命中时，保留最高严重级别与状态。"""
    aggregated: dict[tuple[Any, Any, Any], dict[str, Any]] = {}
    for finding in findings:
        key = (
            finding.get("rule_id"),
            finding.get("left_component"),
            finding.get("right_component"),
        )
        current = aggregated.get(key)
        if current is None:
            aggregated[key] = dict(finding, phases=[finding.get("phase")])
            continue
        phases = current.get("phases") or []
        phase = finding.get("phase")
        if phase and phase not in phases:
            phases.append(phase)
        current["phases"] = phases
        current_rank = (
            SEVERITY_RANK.get(current.get("severity"), 0),
            STATUS_RANK.get(current.get("status"), 0),
        )
        new_rank = (
            SEVERITY_RANK.get(finding.get("severity"), 0),
            STATUS_RANK.get(finding.get("status"), 0),
        )
        if new_rank > current_rank:
            aggregated[key] = dict(finding, phases=phases)
    return list(aggregated.values())


def summarize(findings: list[dict[str, Any]]) -> dict[str, Any]:
    """汇总 findings，生成 pass/warn/block 结论。"""
    block_count = sum(
        1 for finding in findings
        if finding["status"] == "violation" and finding["severity"] == "block"
    )
    warn_count = sum(
        1 for finding in findings
        if finding["status"] in {"violation", "warning"} and finding["severity"] == "warn"
    )
    info_count = sum(
        1 for finding in findings
        if finding["status"] in {"warning", "unknown"} and finding["severity"] == "info"
    )
    pass_count = sum(1 for finding in findings if finding["status"] == "pass")
    status = "block" if block_count else "warn" if warn_count else "pass"
    return {
        "status": status,
        "block_count": block_count,
        "warn_count": warn_count,
        "info_count": info_count,
        "pass_count": pass_count,
        "total": len(findings),
    }


def evaluate_snapshot(
    snapshot: Any,
    items: list[Any],
    rules: list[Any],
    env_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """对单个阶段快照求值。"""
    phase = str(_get(snapshot, "phase") or "")
    snapshot_id = _get(snapshot, "id")
    env = infer_env_context(items, env_override, _get(snapshot, "env_context"))
    index = build_component_index(items)
    findings: list[dict[str, Any]] = []
    for rule in rules:
        finding = evaluate_rule(rule, index, env)
        if finding is None:
            continue
        finding["phase"] = phase
        finding["snapshot_id"] = snapshot_id
        findings.append(finding)
    return {
        "snapshot_id": snapshot_id,
        "phase": phase,
        "env_context": env,
        "findings": findings,
        "summary": summarize(findings),
    }


def detect_stage_conflicts(
    items_by_phase: dict[str, list[Any]],
) -> list[dict[str, Any]]:
    """检测声明态（精确 pin）与解析态锁定版本不一致，产出 finding。

    仅比较精确声明（is_pinned），避免 ``>=2.0`` 之类的范围约束误报。
    """
    declared_items = items_by_phase.get("declared") or []
    resolved_items = items_by_phase.get("resolved") or []
    if not declared_items or not resolved_items:
        return []

    resolved: dict[str, str] = {}
    for item in resolved_items:
        name = _get(item, "component_name")
        version = _get(item, "public_version") or _get(item, "raw_version")
        if name and version:
            resolved.setdefault(str(name), str(version))

    findings: list[dict[str, Any]] = []
    for item in declared_items:
        if not _get(item, "is_pinned"):
            continue
        name = _get(item, "component_name")
        if not name or name not in resolved:
            continue
        declared_version = _get(item, "public_version") or _get(item, "raw_version")
        if not declared_version:
            continue
        resolved_version = resolved[name]
        if normalize_version(str(declared_version)) == normalize_version(resolved_version):
            continue
        findings.append({
            "rule_id": None,
            "rule_name": "stage-consistency",
            "left_component": name,
            "right_component": None,
            "status": "warning",
            "severity": "warn",
            "confidence": 0.95,
            "message": (
                f"{name} 声明版本 {declared_version} 与锁定版本 {resolved_version} 不一致"
            ),
            "evidence": {
                "kind": "stage_conflict",
                "declared_version": str(declared_version),
                "resolved_version": resolved_version,
            },
        })
    return findings
