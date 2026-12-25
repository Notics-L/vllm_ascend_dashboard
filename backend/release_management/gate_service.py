"""配套门禁决策纯函数（P1-A）。"""
from __future__ import annotations

from typing import Any

DEFAULT_CONFIG: dict[str, Any] = {
    "mode": "warn",
    "min_confidence": 0.85,
    "exempt_labels": ["compat-exempt"],
    "branch_pattern": "",
    "block_finding_types": [],
}

VALID_MODES = {"off", "warn", "block"}


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def normalize_mode(mode: Any, default: str = "warn") -> str:
    value = str(mode or "").strip().lower()
    return value if value in VALID_MODES else default


def _normalize_confidence(value: Any, default: float = 0.85) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def match_branch(pattern: str | None, branch: str | None) -> bool:
    """空/None 视为匹配所有分支；支持前缀 * 与结尾 * 通配。"""
    pattern = (pattern or "").strip()
    if not pattern:
        return True
    branch = branch or ""
    if pattern == "*":
        return True
    if pattern.endswith("*"):
        return branch.startswith(pattern[:-1])
    if pattern.startswith("*"):
        return branch.endswith(pattern[1:])
    return branch == pattern


def _config_repo_rank(config: Any, owner: str | None, repo: str | None) -> int:
    from release_management.repo_scope import RULE_SCOPE_GLOBAL, rule_scope_rank

    cfg_owner = _get(config, "repo_owner")
    cfg_repo = _get(config, "repo_name")
    if not cfg_owner and not cfg_repo:
        return RULE_SCOPE_GLOBAL
    return rule_scope_rank(config, owner, repo)


def resolve_config(
    configs: list[Any],
    workflow_id: int | None,
    branch: str | None,
    repo_owner: str | None = None,
    repo_name: str | None = None,
) -> dict[str, Any]:
    """按 仓库 > 工作流 > 分支具体度 > 全局 > 内置默认 解析配置。"""
    candidates: list[Any] = []
    for config in configs:
        cfg_workflow = _get(config, "workflow_id")
        if cfg_workflow is not None and cfg_workflow != workflow_id:
            continue
        if not match_branch(_get(config, "branch_pattern"), branch):
            continue
        if _config_repo_rank(config, repo_owner, repo_name) == 0:
            continue
        candidates.append(config)

    def priority(config: Any) -> tuple[int, int, int]:
        cfg_workflow = _get(config, "workflow_id")
        pattern = (_get(config, "branch_pattern") or "").strip()
        repo_rank = _config_repo_rank(config, repo_owner, repo_name)
        workflow_rank = 1 if cfg_workflow is not None else 0
        branch_rank = 2 if pattern and pattern != "*" else (1 if pattern else 0)
        return (repo_rank, workflow_rank, branch_rank)

    if not candidates:
        return dict(DEFAULT_CONFIG)

    chosen = max(candidates, key=priority)
    return {
        "mode": normalize_mode(_get(chosen, "mode")),
        "min_confidence": _normalize_confidence(_get(chosen, "min_confidence")),
        "exempt_labels": list(_get(chosen, "exempt_labels") or DEFAULT_CONFIG["exempt_labels"]),
        "branch_pattern": _get(chosen, "branch_pattern") or "",
        "block_finding_types": [
            str(item) for item in (_get(chosen, "block_finding_types") or [])
        ],
        "config_id": _get(chosen, "id"),
    }


def _env_matched(finding: dict[str, Any]) -> bool:
    evidence = finding.get("evidence") or {}
    env_match = evidence.get("env_match")
    if isinstance(env_match, dict):
        return str(env_match.get("status") or "") == "matched"
    return bool(env_match)


def _has_conflict(finding: dict[str, Any]) -> bool:
    evidence = finding.get("evidence") or {}
    return bool(evidence.get("rule_conflict"))


def is_blockable(
    finding: dict[str, Any],
    min_confidence: float,
    *,
    allow_warning_types: set[str] | None = None,
) -> bool:
    rule_name = str(finding.get("rule_name") or "")
    extra_allowed = bool(allow_warning_types and rule_name in allow_warning_types)
    status = str(finding.get("status") or "")
    if status != "violation" and not (extra_allowed and status == "warning"):
        return False
    severity = str(finding.get("severity") or "")
    if severity != "block" and not (extra_allowed and severity in {"warn", "block"}):
        return False
    confidence = finding.get("confidence")
    if confidence is None:
        return False
    try:
        if float(confidence) < min_confidence:
            return False
    except (TypeError, ValueError):
        return False
    if _has_conflict(finding):
        return False
    if extra_allowed:
        return True
    return _env_matched(finding)


def decide_gate(
    preflight: dict[str, Any],
    config: dict[str, Any],
    labels: list[str] | None = None,
) -> dict[str, Any]:
    """根据预检结果与门禁配置生成决策。异常一律 fail-open。"""
    mode = normalize_mode(config.get("mode"))
    min_confidence = _normalize_confidence(config.get("min_confidence"))
    exempt_labels = list(config.get("exempt_labels") or [])

    if mode == "off":
        return {
            "decision": "skipped",
            "mode": mode,
            "exempted": False,
            "exemption_source": None,
            "reason": "门禁已关闭",
            "blocked_findings": [],
            "downgraded_findings": [],
        }

    matched_labels = [label for label in (labels or []) if label in exempt_labels]
    if matched_labels:
        return {
            "decision": "warn",
            "mode": mode,
            "exempted": True,
            "exemption_source": f"label:{matched_labels[0]}",
            "reason": f"命中豁免标签 {matched_labels[0]}，降级为告警",
            "blocked_findings": [],
            "downgraded_findings": [],
        }

    status = str(preflight.get("status") or "warn")
    findings = list(preflight.get("findings") or [])
    block_finding_types = {
        str(item) for item in (config.get("block_finding_types") or [])
    }

    def _is_extra_blockable(finding: dict[str, Any]) -> bool:
        return (
            str(finding.get("rule_name") or "") in block_finding_types
            and str(finding.get("status") or "") in {"violation", "warning"}
            and str(finding.get("severity") or "") in {"warn", "block"}
        )

    extra_block_findings = [finding for finding in findings if _is_extra_blockable(finding)]

    if status != "block" and not extra_block_findings:
        decision = "pass" if status in {"pass", "skipped"} else "warn"
        return {
            "decision": decision,
            "mode": mode,
            "exempted": False,
            "exemption_source": None,
            "reason": f"预检结论为 {status}",
            "blocked_findings": [],
            "downgraded_findings": [],
        }

    block_findings = [
        finding for finding in findings
        if str(finding.get("severity") or "") == "block"
        or (finding in extra_block_findings)
    ]
    if not block_findings:
        return {
            "decision": "warn",
            "mode": mode,
            "exempted": False,
            "exemption_source": None,
            "reason": "预检标记为 block 但无 block 级 finding，按 fail-open 降级",
            "blocked_findings": [],
            "downgraded_findings": [],
        }

    blocked: list[dict[str, Any]] = []
    downgraded: list[dict[str, Any]] = []
    for finding in block_findings:
        env_independent = str(finding.get("rule_name") or "") in block_finding_types
        if is_blockable(
            finding,
            min_confidence,
            allow_warning_types=block_finding_types,
        ):
            blocked.append({
                "rule_id": finding.get("rule_id"),
                "rule_name": finding.get("rule_name"),
                "confidence": finding.get("confidence"),
            })
        else:
            downgraded.append({
                "rule_id": finding.get("rule_id"),
                "rule_name": finding.get("rule_name"),
                "confidence": finding.get("confidence"),
                "reason": _downgrade_reason(
                    finding,
                    min_confidence,
                    env_independent=env_independent,
                ),
            })

    if mode != "block":
        return {
            "decision": "warn",
            "mode": mode,
            "exempted": False,
            "exemption_source": None,
            "reason": f"门禁模式为 {mode}，仅告警",
            "blocked_findings": blocked,
            "downgraded_findings": downgraded,
        }

    if downgraded:
        return {
            "decision": "warn",
            "mode": mode,
            "exempted": False,
            "exemption_source": None,
            "reason": downgraded[0]["reason"],
            "blocked_findings": blocked,
            "downgraded_findings": downgraded,
        }

    first = block_findings[0]
    return {
        "decision": "block",
        "mode": mode,
        "exempted": False,
        "exemption_source": None,
        "reason": first.get("message") or "存在未满足的阻断级配套规则",
        "blocked_findings": blocked,
        "downgraded_findings": [],
    }


def _downgrade_reason(
    finding: dict[str, Any],
    min_confidence: float,
    *,
    env_independent: bool = False,
) -> str:
    if _has_conflict(finding):
        return "规则存在冲突，按 fail-open 降级为告警"
    if not env_independent and not _env_matched(finding):
        return "环境未明确命中，按 fail-open 降级为告警"
    confidence = finding.get("confidence")
    return f"规则置信度 {confidence} < {min_confidence}，降级为告警"
