"""Unit tests for failure analysis quality gate, errors and retry policy."""
from __future__ import annotations

import random

from failure_analysis.failure_errors import (
    FailureCategory,
    classify_failure,
    from_stored,
)
from failure_analysis.report_quality import (
    build_deterministic_report,
    summary_from_ledger,
    validate_report,
)
from failure_analysis.retry_policy import decide_retry, normalize_policy

FIGURE2_THINKING = """
我已经有了完整、确凿的证据链。让我来整理最终报告。
证据确认：
失败的作业使用了 presmoke 变体镜像，导致 NumPy C-API 不匹配。
这是一个基础设施回归问题，我将把它归类为“基础设施”。
现在开始撰写报告。 最终结论：
"""

LEDGER = {
    "failure_facts": ["Run Pytest (YAML-driven) 以 exit code 1 失败"],
    "regression_boundary": {"bad_sha": "7dea14f9", "last_good_sha": "abcdef12"},
    "hypotheses": [
        {
            "id": "h1",
            "claim": "镜像依赖 ABI 不兼容导致测试收集失败",
            "status": "candidate",
            "supporting_evidence": ["ml_dtypes._ml_dtypes_ext 加载失败"],
            "runtime_path_evidence": ["conftest 导入阶段报 SystemError"],
            "evidence_gaps": ["缺少同配置复测"],
            "verification_actions": ["在相同镜像下复跑测试"],
        }
    ],
}


def test_thinking_tail_is_rejected():
    result = validate_report(FIGURE2_THINKING, LEDGER, {"verdict": "insufficient"})
    assert result.ok is False
    assert result.severity == "unusable"
    assert "thinking_leak" in result.issues
    assert "truncated_tail" in result.issues


def test_complete_structured_report_passes():
    report = (
        "## 观察到的失败\nRun Pytest 失败。\n\n"
        "## 主要嫌疑（离线取证充分，待运行复现）\n镜像依赖不兼容。\n\n"
        "## 改进建议\n复跑确认。\n\n"
        '```json\n{"problem_category": "基础设施", "root_cause_summary": "候选：镜像依赖", '
        '"improvement_measures_summary": "复跑确认"}\n```\n'
    )
    result = validate_report(report, LEDGER, {"verdict": "likely"})
    assert result.ok is True
    assert result.severity == "ok"


def test_deterministic_report_only_uses_ledger_and_has_summary():
    report = build_deterministic_report(LEDGER, {"verdict": "likely"}, ["thinking_leak"])
    assert "观察到的失败" in report
    assert "候选假设" in report
    summary = summary_from_ledger(LEDGER, {"verdict": "likely"})
    assert set(summary) == {
        "problem_category",
        "root_cause_summary",
        "improvement_measures_summary",
    }
    assert "主要嫌疑" in summary["root_cause_summary"]


def test_classify_errors():
    assert classify_failure(TimeoutError("timed out"), "reporting").category is FailureCategory.TIMEOUT
    assert classify_failure("Connection reset by peer", "investigation").category is FailureCategory.NETWORK
    assert classify_failure("Invalid model name", "reporting").category is FailureCategory.CONFIG_ERROR
    evidence = classify_failure(
        RuntimeError("Investigation produced an incomplete evidence ledger: missing_failure_facts"),
        "investigation_failed",
    )
    assert evidence.category is FailureCategory.EVIDENCE_INSUFFICIENT
    assert evidence.recoverable is False


def test_from_stored_roundtrip():
    failure = from_stored("timeout", "reporting", "超时", "details")
    assert failure.category is FailureCategory.TIMEOUT
    assert failure.recoverable is True


def test_retry_policy_backoff_and_limits():
    policy = normalize_policy({"max_attempts": 3, "base_seconds": 60, "factor": 3, "jitter_ratio": 0})
    first = decide_retry(FailureCategory.TIMEOUT, 1, policy, rng=random.Random(0))
    assert first.should_retry is True
    assert first.retry_after_seconds == 60

    exhausted = decide_retry(FailureCategory.TIMEOUT, 2, policy)
    assert exhausted.should_retry is False
    assert "最大重试次数" in exhausted.reason

    non_recoverable = decide_retry(FailureCategory.CONFIG_ERROR, 1, policy)
    assert non_recoverable.should_retry is False
