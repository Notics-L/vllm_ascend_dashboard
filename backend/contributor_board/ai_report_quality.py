"""贡献者 AI 综合分析报告的质量门禁与确定性降级。

与 CI 失败分析共享同一套思路：模型输出必须通过完整性校验；不通过时
先修复重试，仍不可用时仅用已有统计数据确定性生成报告，禁止把思考过程
或半截内容写入报告表。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

DIMENSIONS = ("team_health", "core_contributors", "new_contributors", "improvement_areas")
THINKING_MARKERS = (
    "让我来整理",
    "现在开始撰写",
    "现在开始生成",
    "我已经有了",
    "最终结论：",
    "let me now",
    "i will now",
)
PLACEHOLDERS = (
    "解析成功但",
    "此处省略",
    "待补充",
    "TODO",
)


class ContributorReportQualityError(RuntimeError):
    """Raised when no usable report can be produced."""


@dataclass
class ContributorReportQualityResult:
    ok: bool
    severity: str  # ok | degraded | unusable
    issues: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {"ok": self.ok, "severity": self.severity, "issues": list(self.issues)}


def _has_thinking_leak(raw: str) -> bool:
    lower = (raw or "").lower()
    for marker in THINKING_MARKERS:
        idx = lower.rfind(marker.lower())
        if idx != -1 and len(lower) - (idx + len(marker)) < 40:
            return True
        if marker.lower() in lower and len(lower) < 800:
            return True
    return False


def _truncated(raw: str) -> bool:
    text = (raw or "").strip()
    if not text:
        return True
    if text.endswith(("：", ":", "，", ",", "（", "(", "…", "...")):
        return True
    lines = [line for line in text.splitlines() if line.strip()]
    while lines and lines[-1].strip() in ("```", "~~~"):
        lines.pop()
    if not lines:
        return True
    tail = lines[-1].strip()
    return len(tail) < 12 and not tail.endswith(("。", ".", "!", "！", "?", "？", "}", "]"))


def _dimension_content(report: dict[str, Any], dim: str) -> str:
    value = report.get(dim)
    if isinstance(value, dict):
        return str(value.get("content") or "").strip()
    if isinstance(value, str):
        return value.strip()
    return ""


def validate_contributor_report(
    report: dict[str, Any],
    raw_text: str,
) -> ContributorReportQualityResult:
    issues: list[str] = []
    if _has_thinking_leak(raw_text):
        issues.append("thinking_leak")
    if _truncated(raw_text):
        issues.append("truncated_tail")
    if not str(report.get("executive_summary") or "").strip():
        issues.append("missing_executive_summary")
    if not str(report.get("report_content") or "").strip():
        issues.append("missing_report_content")

    empty_dims = [dim for dim in DIMENSIONS if len(_dimension_content(report, dim)) < 20]
    if empty_dims:
        issues.append("missing_dimensions:" + ",".join(empty_dims))
    recs = report.get("recommendations")
    if not isinstance(recs, list) or not recs:
        issues.append("missing_recommendations")
    if any(p in jsonish(report) for p in PLACEHOLDERS):
        issues.append("placeholder_content")

    if not issues:
        return ContributorReportQualityResult(True, "ok", [])
    hard = {
        "thinking_leak",
        "truncated_tail",
        "missing_report_content",
        "missing_dimensions:" + ",".join(DIMENSIONS),
    }
    if any(issue in hard for issue in issues) or any(
        issue.startswith("missing_dimensions:") for issue in issues
    ):
        return ContributorReportQualityResult(False, "unusable", issues)
    return ContributorReportQualityResult(True, "degraded", issues)


def jsonish(value: Any) -> str:
    try:
        import json

        return json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return str(value)


def _quadrant_distribution(context: dict[str, Any], snapshot_data: list[dict[str, Any]]) -> dict[str, int]:
    dist = (snapshot_data[0].get("quadrant_distribution") if snapshot_data else None) or {}
    if not dist:
        dist = (context.get("summary", {}) or {}).get("quadrant_distribution") or {}
    return {key: int(dist.get(key, 0) or 0) for key in ("INCENTIVE", "ENCOURAGE", "IMPROVE", "REPLACE")}


def build_fallback_report(
    context: dict[str, Any],
    snapshot_data: list[dict[str, Any]],
    issues: list[str] | None = None,
) -> dict[str, Any]:
    """Build a report strictly from aggregated metrics, without new reasoning."""
    summary = context.get("summary", {}) or {}
    total = int(summary.get("total_contributors", 0) or 0)
    dist = _quadrant_distribution(context, snapshot_data)
    top = context.get("top_contributors", []) or []
    changes = context.get("contributor_changes", {}) or {}
    new_count = int(changes.get("new_contributors", 0) or 0)
    left_count = int(changes.get("left_contributors", 0) or 0)
    improve = dist.get("IMPROVE", 0)
    replace = dist.get("REPLACE", 0)

    def dim(content: str, metrics: dict[str, Any]) -> dict[str, Any]:
        return {"metrics": metrics, "content": content}

    team_content = (
        f"本期共 {total} 名贡献者。四象限分布为：激励区 {dist['INCENTIVE']} 人、"
        f"鼓励区 {dist['ENCOURAGE']} 人、改进区 {improve} 人、置换区 {replace} 人。"
        "报告由统计快照自动生成，未经过模型自由撰写，请结合原始数据核实。"
    )
    core_content = (
        f"本期排行榜共记录 {len(top)} 名头部贡献者。"
        "由于模型输出未通过质量校验，本段仅转录榜单规模，不对个人表现做推断。"
    )
    new_content = (
        f"本期新增贡献者 {new_count} 人，离开 {left_count} 人。"
        "人员流动的归因需结合更长周期数据进一步确认。"
    )
    improvement_content = (
        f"改进区 {improve} 人、置换区 {replace} 人需要持续关注。"
        "建议结合后续周期数据制定具体改进措施。"
    )
    recommendations = [
        "核对本期统计口径与数据完整性后重新生成 AI 报告",
        "对改进区与置换区人员安排一对一沟通并跟踪后续周期表现",
    ]
    top_items = [
        {
            "login": item.get("login"),
            "score": item.get("score", 0),
            "quadrant": item.get("quadrant"),
            "pr_merged": item.get("pr_merged"),
            "commit_count": item.get("commit_count"),
            "evaluation": "数据自动转录，未做模型评价",
        }
        for item in top[:10]
    ]
    report_md = "\n".join([
        "### 团队健康度",
        team_content,
        "",
        "### 核心贡献者稳定性",
        core_content,
        "",
        "### 新增贡献者融入",
        new_content,
        "",
        "### 改进区与置换区",
        improvement_content,
        "",
        "### 决策建议",
        *[f"- {item}" for item in recommendations],
    ])
    note = "（降级报告）" if issues else ""
    return {
        "executive_summary": (
            f"{note}本期 {total} 名贡献者，改进区 {improve} 人、置换区 {replace} 人。"
        )[:200],
        "report_content": report_md,
        "team_health": dim(team_content, {"total_contributors": total, "quadrant_distribution": dist}),
        "core_contributors": dim(core_content, {"top10_count": len(top_items)}),
        "new_contributors": dim(
            new_content,
            {"new_contributors_count": new_count, "left_contributors_count": left_count},
        ),
        "improvement_areas": dim(
            improvement_content,
            {"improve_count": improve, "replace_count": replace},
        ),
        "top_contributors": top_items,
        "quadrant_analysis": {"summary": team_content, "quadrants": dist, "total": total},
        "recommendations": recommendations,
        "risk_level": "high" if replace > 0 else "medium",
        "confidence_overall": 0.4,
        "quality_status": "degraded",
        "quality_issues": list(issues or []),
        "report_source": "deterministic",
    }


def repair_prompt(original_prompt: str, issues: list[str]) -> str:
    return (
        original_prompt
        + "\n\n上一次输出未通过质量校验，问题："
        + "、".join(issues)
        + "。请重新一次性输出完整 JSON 报告，补齐所有维度与建议，"
        "禁止输出思考过程、计划或半截内容。"
    )


def clean_raw_text(raw: str) -> str:
    """Remove obvious reasoning markers before validation/storage."""
    cleaned = re.sub(r"<think\b.*?</think>", "", raw or "", flags=re.DOTALL | re.IGNORECASE)
    return cleaned.strip()
