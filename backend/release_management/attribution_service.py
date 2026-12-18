"""失败溯源纯函数（P1-C 步骤 B）。"""
from __future__ import annotations

import re
from typing import Any

SIGNAL_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("no_matching_distribution", re.compile(r"no matching distribution", re.IGNORECASE)),
    ("version_not_found", re.compile(r"could not find a version", re.IGNORECASE)),
    ("undefined_symbol", re.compile(r"undefined symbol", re.IGNORECASE)),
    ("abi_incompatible", re.compile(r"\babi\b[^\n]{0,40}incompat", re.IGNORECASE)),
    ("version_conflict", re.compile(r"version conflict|incompatible version", re.IGNORECASE)),
    ("incompatible", re.compile(r"\bincompatible\b", re.IGNORECASE)),
]

VERDICT_THRESHOLDS = (
    (0.80, "confirmed"),
    (0.60, "likely"),
    (0.35, "candidate"),
)


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def extract_failure_signals(
    log_text: str | None,
    component_names: list[str] | None = None,
) -> list[dict[str, Any]]:
    """从日志中提取配套失败特征，并标注出现的组件。"""
    if not log_text:
        return []
    components = [name for name in (component_names or []) if name]
    signals: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for line in log_text.splitlines():
        for signal_type, pattern in SIGNAL_PATTERNS:
            if not pattern.search(line):
                continue
            found = [name for name in components if name.lower() in line.lower()]
            key = (signal_type, line.strip()[:200])
            if key in seen:
                continue
            seen.add(key)
            signals.append({
                "type": signal_type,
                "line": line.strip()[:500],
                "components": found,
            })
    return signals


def _normalize_files(files: Any) -> set[str]:
    if not files:
        return set()
    return {str(name).strip() for name in files if str(name).strip()}


def rank_candidate_commits(
    commits: list[dict[str, Any]] | None,
    component_files: list[str] | None,
    changed_files: list[str] | None,
) -> list[dict[str, Any]]:
    """按与组件来源文件的重叠度排序候选提交；无文件信息时保留原顺序。"""
    commits = list(commits or [])
    if not commits:
        return []
    component_set = _normalize_files(component_files)
    changed_set = _normalize_files(changed_files)
    if component_set and changed_set and not (component_set & changed_set):
        return []

    has_file_info = any(_get(commit, "files") for commit in commits)
    if not has_file_info:
        return commits

    scored: list[tuple[int, int, dict[str, Any]]] = []
    for index, commit in enumerate(commits):
        files = _normalize_files(_get(commit, "files"))
        overlap = len(files & component_set)
        scored.append((overlap, -index, commit))
    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    result = [commit for overlap, _, commit in scored if overlap > 0]
    return result or commits


def _finding_hit(finding: dict[str, Any] | None) -> bool:
    if not finding:
        return False
    status = str(_get(finding, "status") or "")
    severity = str(_get(finding, "severity") or "")
    return status in {"violation", "warning"} and severity in {"block", "warn"}


def _log_hit(signals: list[dict[str, Any]] | None) -> bool:
    return bool(signals)


def _map_verdict(confidence: float) -> str:
    for threshold, verdict in VERDICT_THRESHOLDS:
        if confidence >= threshold:
            return verdict
    return "insufficient"


def score_verdict(
    *,
    finding: dict[str, Any] | None = None,
    log_signals: list[dict[str, Any]] | None = None,
    component_in_changed: bool = False,
    changed_known: bool = False,
    last_success_had_combo: bool | None = None,
    pr_found: bool = False,
    env_known: bool = True,
) -> dict[str, Any]:
    """按证据打分并映射 verdict。"""
    score = 0.0
    evidence: list[str] = []
    counter: list[str] = []

    finding_hit = _finding_hit(finding)
    if finding_hit:
        score += 0.40
        evidence.append("preflight_finding")
    log_hit = _log_hit(log_signals)
    if log_hit:
        score += 0.25
        evidence.append("log_signal")
    if component_in_changed:
        score += 0.20
        evidence.append("component_in_changed_files")
    elif changed_known:
        score -= 0.15
        counter.append("component_not_in_changed_files")
    if last_success_had_combo is False:
        score += 0.10
        evidence.append("combo_absent_in_last_success")
    elif last_success_had_combo is True:
        score -= 0.15
        counter.append("combo_present_in_last_success")
    if pr_found:
        score += 0.05
        evidence.append("pr_located")
    if not env_known:
        score -= 0.15
        counter.append("environment_unknown")

    confidence = max(0.0, min(1.0, round(score, 3)))
    strong = finding_hit or log_hit
    verdict = _map_verdict(confidence)

    if verdict == "confirmed" and not strong:
        verdict = "candidate"
        counter.append("confirmed_requires_strong_signal")

    if verdict == "confirmed" and counter:
        verdict = "likely"
        counter.append("confirmed_downgraded_by_counter_evidence")

    if verdict == "insufficient":
        reason = "证据不足：未命中预检或日志特征，或缺少变更信息"
    else:
        reason = "；".join(evidence) or "存在弱关联证据"
        if counter:
            reason += f"；反证：{'、'.join(counter)}"

    return {
        "verdict": verdict,
        "confidence": confidence,
        "strong": strong,
        "evidence": evidence,
        "counter_evidence": counter,
        "reason": reason[:1000],
        "score": confidence,
    }
