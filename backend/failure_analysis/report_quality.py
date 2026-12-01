"""报告质量门禁与确定性降级。

reporting 阶段的模型输出不一定是一份完整报告：部分模型会把中间思考
（例如“现在开始撰写报告。最终结论：”）当作最终答案返回。本模块在落库前
对正文做结构化校验，并在不可用时用 evidence ledger 确定性拼装报告，
绝不把思考过程当作 completed 报告保存。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

THINKING_LEAK_MARKERS = (
    "让我来整理",
    "让我整理",
    "现在开始撰写",
    "现在撰写",
    "最终结论：",
    "最终结论:",
    "我已经有了完整",
    "让我来撰写",
    "我将开始撰写",
    "let me now",
    "i will now",
    "now i'll write",
    "now i will write",
)

REPORT_SECTION_MARKERS = (
    "观察到的失败",
    "失败事实",
    "根因",
    "主要嫌疑",
    "改进",
    "证据",
)

SUMMARY_FIELDS = (
    "problem_category",
    "root_cause_summary",
    "improvement_measures_summary",
)

PLACEHOLDER_MARKERS = (
    "解析成功但摘要缺失",
    "解析成功但措施缺失",
    "分析失败，请查看完整报告",
)

_TAIL_PUNCTUATION = ("：", ":", "，", ",", "（", "(", "、", "…", "...")

_CLAIM_REF_PATTERN = re.compile(
    r"(?:PR\s*#?\d+|#\d{2,}|[0-9a-f]{7,40}\b|[\w./-]+\.(?:py|yaml|yml|json|sh|md))",
    re.IGNORECASE,
)


class ReportQualityError(RuntimeError):
    """Raised when neither the model nor the ledger can produce a usable report."""


@dataclass
class ReportQualityResult:
    ok: bool
    severity: str  # "ok" | "degradable" | "unusable"
    issues: list[str] = field(default_factory=list)
    cleaned_report: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "severity": self.severity,
            "issues": list(self.issues),
        }


def strip_reasoning_artifacts(text: str) -> str:
    """Remove reasoning/code-execution noise that must never reach a report."""
    if not text:
        return ""
    cleaned = re.sub(r"<think\b.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"```(?:bash|sh|shell)\b.*?```", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"^\s*curl\s+-sL.*$", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"^\s*LOGS=\$.*$", "", cleaned, flags=re.MULTILINE)
    return cleaned.strip()


def _looks_like_truncated_tail(text: str) -> bool:
    lines = [line.rstrip() for line in text.splitlines() if line.strip()]
    while lines and lines[-1].strip() in ("```", "~~~"):
        lines.pop()
    if not lines:
        return True
    tail = lines[-1].strip()
    if tail.endswith(_TAIL_PUNCTUATION):
        return True
    # A short trailing fragment without terminal punctuation is usually a cut.
    return len(tail) < 12 and not tail.endswith(("。", ".", "！", "!", "？", "?", "；", ";"))


def _section_count(text: str) -> int:
    return sum(1 for marker in REPORT_SECTION_MARKERS if marker in text)


def _summary_from_text(text: str) -> dict[str, str]:
    """Best-effort JSON summary extraction, reusing the strict shape check."""
    import json

    required = set(SUMMARY_FIELDS)
    decoder = json.JSONDecoder()
    found: list[tuple[int, int]] = []
    for start, char in enumerate(text or ""):
        if char != "{":
            continue
        try:
            value, consumed = decoder.raw_decode(text[start:])
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict) and required.issubset(value):
            found.append((start, start + consumed))
    if not found:
        return {}
    start, end = found[-1]
    try:
        value = json.loads(text[start:end])
    except (json.JSONDecodeError, TypeError):
        return {}
    return {key: str(value.get(key, "") or "") for key in SUMMARY_FIELDS}


def _ledger_reference_set(ledger: dict[str, Any]) -> set[str]:
    import json

    try:
        blob = json.dumps(ledger or {}, ensure_ascii=False)
    except (TypeError, ValueError):
        blob = str(ledger or "")
    return {match.group(0).lower() for match in _CLAIM_REF_PATTERN.finditer(blob)}


def _summary_mismatches(summary: dict[str, str], ledger: dict[str, Any]) -> bool:
    """Return True when the summary cites facts absent from the ledger."""
    if not summary:
        return False
    allowed = _ledger_reference_set(ledger)
    for value in summary.values():
        for ref in _CLAIM_REF_PATTERN.findall(value or ""):
            if ref.lower() not in allowed:
                return True
    return False


def validate_report(
    report_text: str,
    ledger: dict[str, Any] | None = None,
    validation: dict[str, Any] | None = None,
) -> ReportQualityResult:
    """Classify a rendered report as ok / degradable / unusable."""
    ledger = ledger if isinstance(ledger, dict) else {}
    validation = validation if isinstance(validation, dict) else {}
    issues: list[str] = []
    cleaned = strip_reasoning_artifacts(report_text or "")

    if len(cleaned) < 80:
        return ReportQualityResult(False, "unusable", ["empty_report"], cleaned)

    lowered = cleaned.lower()
    leaked = [marker for marker in THINKING_LEAK_MARKERS if marker.lower() in lowered]
    # "最终结论：" only counts as a leak when it is the tail, not when a real
    # conclusion follows it.
    tail_is_leak = False
    for marker in ("最终结论：", "最终结论:"):
        index = cleaned.rfind(marker)
        if index != -1 and len(cleaned) - (index + len(marker)) < 30:
            tail_is_leak = True
    if leaked and (tail_is_leak or len(cleaned) < 600 or any(
        marker not in ("最终结论：", "最终结论:") for marker in leaked
    )):
        issues.append("thinking_leak")

    truncated = _looks_like_truncated_tail(cleaned)
    if truncated:
        issues.append("truncated_tail")

    if _section_count(cleaned) < 2:
        issues.append("missing_sections")

    summary = _summary_from_text(cleaned)
    if not summary:
        issues.append("missing_summary_json")
    else:
        if any(
            not value.strip() or any(p in value for p in PLACEHOLDER_MARKERS)
            for value in summary.values()
        ):
            issues.append("placeholder_summary")
        if _summary_mismatches(summary, ledger):
            issues.append("summary_ledger_mismatch")

    if not issues:
        return ReportQualityResult(True, "ok", [], cleaned)

    hard = {"empty_report", "thinking_leak", "truncated_tail", "missing_summary_json"}
    if issues and all(issue not in hard for issue in issues):
        return ReportQualityResult(True, "degradable", issues, cleaned)
    # Missing sections alone can still be salvaged into a deterministic report.
    if issues == ["missing_sections"]:
        return ReportQualityResult(True, "degradable", issues, cleaned)
    return ReportQualityResult(False, "unusable", issues, cleaned)


def _text(value: Any, limit: int = 800) -> str:
    if isinstance(value, str):
        return value.strip()[:limit]
    if isinstance(value, list):
        return "；".join(_text(item, limit) for item in value if item)[:limit]
    if isinstance(value, dict):
        return _text(
            value.get("message") or value.get("claim") or value.get("summary") or "",
            limit,
        )
    return str(value or "").strip()[:limit]


def _bullets(items: list[str], empty: str) -> str:
    clean = [item for item in items if item]
    if not clean:
        return f"- {empty}"
    return "\n".join(f"- {item}" for item in clean)


def _verdict_wording(validation: dict[str, Any]) -> tuple[str, str]:
    verdict = str(validation.get("verdict", "insufficient")).lower()
    if verdict == "pass":
        return "确认根因", "以下结论由日志、代码调用链与回归边界证据离线确认。"
    if verdict in {"likely", "probable"}:
        return "主要嫌疑（离线取证充分，待运行复现）", (
            "以下结论基于失败日志、历史成功边界与代码调用链的离线取证；"
            "由于无法重跑 runner，仍标注为待运行复现。"
        )
    return "候选（验证未通过，证据不足）", (
        "以下内容只能作为候选假设，不能作为确定性归因；需要补充证据后重新分析。"
    )


def build_deterministic_report(
    ledger: dict[str, Any] | None,
    validation: dict[str, Any] | None = None,
    issues: list[str] | None = None,
) -> str:
    """Assemble a report strictly from ledger facts, without new reasoning."""
    ledger = ledger if isinstance(ledger, dict) else {}
    validation = validation if isinstance(validation, dict) else {}
    wording, caveat = _verdict_wording(validation)

    facts = [_text(item) for item in (ledger.get("failure_facts") or []) if item]
    boundary = ledger.get("regression_boundary") or {}
    hypotheses = [item for item in (ledger.get("hypotheses") or []) if isinstance(item, dict)]
    confirmed = [h for h in hypotheses if str(h.get("status")).lower() == "confirmed"]
    candidates = [h for h in hypotheses if h not in confirmed]
    rejected = [h for h in hypotheses if str(h.get("status")).lower() == "rejected"]

    def describe(hypothesis: dict[str, Any]) -> str:
        claim = _text(hypothesis.get("claim"), 500)
        evidence = _text(hypothesis.get("supporting_evidence"), 800)
        path = _text(hypothesis.get("runtime_path_evidence"), 600)
        parts = [claim]
        if evidence:
            parts.append(f"支持证据：{evidence}")
        if path:
            parts.append(f"运行路径：{path}")
        return " ".join(part for part in parts if part)

    gaps: list[str] = []
    for hypothesis in hypotheses:
        gaps.extend(_text(item, 400) for item in (hypothesis.get("evidence_gaps") or []))
    actions: list[str] = []
    for hypothesis in hypotheses:
        actions.extend(_text(item, 400) for item in (hypothesis.get("verification_actions") or []))
    if isinstance(validation.get("auditor"), dict):
        actions.extend(
            _text(item, 400)
            for item in (validation["auditor"].get("required_changes") or [])
        )

    boundary_lines = []
    for label, key in (
        ("bad run_id", "bad_run_id"),
        ("bad sha", "bad_sha"),
        ("last-good run_id", "last_good_run_id"),
        ("last-good sha", "last_good_sha"),
    ):
        if boundary.get(key):
            boundary_lines.append(f"{label}: {boundary[key]}")

    quality_note = ""
    if issues:
        quality_note = (
            "\n\n> 说明：本报告由证据账本自动降级生成（质量校验问题："
            + "、".join(issues)
            + "），未使用模型自由撰写内容。\n"
        )

    sections = [
        "# CI 失败分析报告",
        "",
        f"## 结论\n\n**{wording}**\n\n{caveat}",
        "## 观察到的失败\n\n" + _bullets(facts, "本次分析未记录到可审计的失败事实。"),
    ]
    if boundary_lines:
        sections.append("## 回归边界\n\n" + _bullets(boundary_lines, ""))
    if confirmed:
        sections.append(
            "## 已确认根因\n\n" + _bullets([describe(h) for h in confirmed], "无")
        )
    if candidates:
        sections.append(
            "## 候选假设\n\n" + _bullets([describe(h) for h in candidates], "无")
        )
    if rejected:
        sections.append(
            "## 已排除假设\n\n"
            + _bullets([_text(h.get("claim"), 400) for h in rejected], "无")
        )
    sections.append("## 证据缺口\n\n" + _bullets(gaps, "未记录明确证据缺口。"))
    sections.append("## 后续验证\n\n" + _bullets(actions, "建议补充失败日志与关联变更证据后重新分析。"))
    return "\n\n".join(sections) + quality_note


def summary_from_ledger(
    ledger: dict[str, Any] | None,
    validation: dict[str, Any] | None = None,
) -> dict[str, str]:
    """Build the three canonical summary fields from ledger facts only."""
    ledger = ledger if isinstance(ledger, dict) else {}
    validation = validation if isinstance(validation, dict) else {}
    wording, _ = _verdict_wording(validation)
    hypotheses = [item for item in (ledger.get("hypotheses") or []) if isinstance(item, dict)]
    primary = next(
        (h for h in hypotheses if str(h.get("status")).lower() == "confirmed"),
        hypotheses[0] if hypotheses else {},
    )
    root = _text(primary.get("claim"), 400) or "未获得足够证据确认根因，请查看完整调查报告"
    gaps = [
        _text(item, 300)
        for h in hypotheses
        for item in (h.get("evidence_gaps") or [])
    ]
    improvements = [
        _text(item, 300)
        for h in hypotheses
        for item in (h.get("verification_actions") or [])
    ]
    category = "其他"
    for candidate in ("基础设施", "测试用例", "开发代码"):
        if candidate in root:
            category = candidate
            break
    return {
        "problem_category": category,
        "root_cause_summary": f"{wording}：{root}",
        "improvement_measures_summary": (
            "；".join(improvements[:3]) or "补充失败日志、运行环境和关联变更证据后重新分析"
        ) + (f"（证据缺口：{'；'.join(gaps[:2])}）" if gaps else ""),
    }
