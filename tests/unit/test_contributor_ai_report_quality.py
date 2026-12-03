"""Unit tests for contributor AI report quality gate and retry helpers."""
from __future__ import annotations

from contributor_board.ai_report_quality import (
    build_fallback_report,
    repair_prompt,
    validate_contributor_report,
)

CONTEXT = {
    "summary": {"total_contributors": 20, "quadrant_distribution": {
        "INCENTIVE": 4, "ENCOURAGE": 8, "IMPROVE": 5, "REPLACE": 3,
    }},
    "top_contributors": [
        {"login": "alice", "score": 90, "quadrant": "INCENTIVE", "pr_merged": 5, "commit_count": 10},
    ],
    "contributor_changes": {"new_contributors": 3, "left_contributors": 1},
}
SNAPSHOT = [{"snapshot_date": "2026-12-01", "contributor_count": 20,
             "quadrant_distribution": {"INCENTIVE": 4, "ENCOURAGE": 8, "IMPROVE": 5, "REPLACE": 3}}]


def _valid_report() -> dict:
    content = "本期团队整体保持稳定，各象限人数分布合理，需要持续关注改进区人员。"
    return {
        "executive_summary": "团队整体稳定，改进区需要关注。",
        "report_content": "### 团队健康度\n" + content,
        "team_health": {"metrics": {}, "content": content},
        "core_contributors": {"metrics": {}, "content": content},
        "new_contributors": {"metrics": {}, "content": content},
        "improvement_areas": {"metrics": {}, "content": content},
        "recommendations": ["持续关注改进区人员"],
    }


def test_valid_report_passes():
    result = validate_contributor_report(_valid_report(), "正常 JSON 报告内容。")
    assert result.ok is True
    assert result.severity == "ok"


def test_thinking_and_truncated_report_rejected():
    raw = "我已经有了完整数据，现在开始撰写报告。最终结论："
    result = validate_contributor_report({}, raw)
    assert result.ok is False
    assert "thinking_leak" in result.issues
    assert "truncated_tail" in result.issues


def test_missing_dimensions_marks_unusable():
    report = _valid_report()
    report["team_health"] = {"metrics": {}, "content": ""}
    result = validate_contributor_report(report, "完整 JSON 但缺少维度。")
    assert result.ok is False
    assert any(issue.startswith("missing_dimensions") for issue in result.issues)


def test_fallback_uses_metrics_only():
    report = build_fallback_report(CONTEXT, SNAPSHOT, ["missing_dimensions"])
    assert report["quality_status"] == "degraded"
    assert "20" in report["executive_summary"]
    assert report["team_health"]["metrics"]["quadrant_distribution"]["REPLACE"] == 3
    assert report["top_contributors"][0]["login"] == "alice"
    assert report["report_source"] == "deterministic"


def test_repair_prompt_mentions_issues():
    prompt = repair_prompt("原始问题", ["missing_recommendations"])
    assert "missing_recommendations" in prompt
