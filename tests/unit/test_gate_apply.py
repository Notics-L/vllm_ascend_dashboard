"""P1-A 门禁执行与路由测试。"""
from release_management.gate_apply import (
    COMMENT_MARKER,
    CONCLUSION_MAP,
    build_comment,
    build_summary,
)


def _preflight() -> dict:
    return {
        "id": 1,
        "workflow_id": 10,
        "commit_sha": "abc123",
        "status": "block",
        "block_count": 1,
        "warn_count": 0,
        "info_count": 0,
    }


def _decision() -> dict:
    return {
        "decision": "block",
        "mode": "block",
        "reason": "torch 与 triton 不配套",
        "blocked_findings": [
            {"rule_id": 2, "rule_name": "seed-torch-triton", "confidence": 0.9}
        ],
        "downgraded_findings": [],
    }


def test_conclusion_map():
    assert CONCLUSION_MAP["pass"] == "success"
    assert CONCLUSION_MAP["warn"] == "neutral"
    assert CONCLUSION_MAP["block"] == "failure"


def test_build_summary_contains_reason_and_blocked():
    summary = build_summary(_decision(), _preflight())
    assert "torch 与 triton 不配套" in summary
    assert "seed-torch-triton" in summary
    assert "block=1" in summary


def test_build_summary_lists_downgraded():
    decision = _decision()
    decision["decision"] = "warn"
    decision["downgraded_findings"] = [
        {"rule_id": 3, "rule_name": "rule-3", "reason": "环境未明确命中"}
    ]
    summary = build_summary(decision, _preflight())
    assert "降级项" in summary
    assert "环境未明确命中" in summary


def test_build_comment_has_marker():
    body = build_comment(_decision(), _preflight())
    assert body.startswith(COMMENT_MARKER)
    assert "配套门禁：block" in body



