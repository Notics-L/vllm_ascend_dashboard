"""The CI evaluation and daily report must not promote leads into confirmed PRs."""

from __future__ import annotations

from unittest.mock import AsyncMock, Mock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import CIAnalysisEvaluation, JobFailureAnalysis
from reporting.ci_daily_report_builder import CIDailyReportBuilder
from services import ci_agent_evaluation as evaluations

PR = "https://github.com/vllm-project/vllm-ascend/pull/123"
OTHER = "https://github.com/vllm-project/vllm/pull/456"


def _evaluation(verdict: str | None, url: str | None) -> CIAnalysisEvaluation:
    return CIAnalysisEvaluation(
        has_classification=True, has_localization=True, problem_category="代码问题",
        classification="bingo", localization="bingo", pr_verdict=verdict,
        culprit_pr_url=url, candidate_prs=[{"url": PR, "confidence": "high"}],
    )


def _analysis(verdict: str | None, url: str | None) -> JobFailureAnalysis:
    return JobFailureAnalysis(
        analysis_status="completed", problem_category="代码问题",
        evidence_ledger={
            "classification": {"pr_verdict": verdict, "culprit_pr_url": url},
            "localization": {"candidate_prs": [{"url": OTHER, "title": "Unrelated lead"}]},
        },
    )


@pytest.mark.parametrize(("verdict", "url"), [
    (None, PR),
    ("suspected", PR),
    ("inconclusive", PR),
    ("not_applicable", PR),
    ("confirmed", None),
    ("confirmed", PR.replace("github.com", "github.com.example.org")),
    ("confirmed", PR.replace("https:", "http:")),
    ("confirmed", PR.replace("vllm-ascend", "..")),
    ("confirmed", PR.replace("123", "0")),
    ("confirmed", PR + "/files"),
    ("confirmed", PR + "?query=foo"),
])
def test_code_issues_require_a_confirmed_explicit_github_link(
    verdict: str | None, url: str | None,
) -> None:
    row = _evaluation(verdict, url)
    assert evaluations.evaluate_ci_analysis_outcome(row) == ("unlocated", "代码问题未定位到具体 PR")
    analysis = _analysis(verdict, url)
    report = CIDailyReportBuilder(AsyncMock(spec=AsyncSession))
    for item in (evaluations._extract_analysis_snapshot(analysis), report._failure_item(analysis=analysis)):
        assert item["pr_verdict"] != "confirmed"
        assert item["culprit_pr_url"] is None
        assert [(pr["url"], pr["confidence"]) for pr in item["candidate_prs"]] == [(OTHER, "")]


def test_code_issue_scoring_keeps_manual_reviews_and_non_code_behavior() -> None:
    confirmed = _evaluation("confirmed", PR)
    confirmed.candidate_prs = []
    assert evaluations.evaluate_ci_analysis_outcome(confirmed) == ("accurate", None)
    confirmed.localization = None
    assert evaluations.evaluate_ci_analysis_outcome(confirmed) == ("pending", None)
    confirmed.localization = "garbage"
    other = _evaluation("not_applicable", None)
    other.problem_category = "环境问题"
    other.localization = None
    secondary = _evaluation("suspected", PR)
    secondary.problem_category = "环境问题"
    secondary.secondary_categories = ["code"]
    summary = evaluations.summarize_ci_evaluations([confirmed, other, secondary])
    assert summary["accurate"] == summary["inaccurate"] == summary["unlocated"] == 1
    assert summary["accuracy_rate"] == 33.3


@pytest.mark.asyncio
async def test_historical_evaluation_read_does_not_rewrite_or_confirm_a_lead() -> None:
    legacy = _evaluation("suspected", PR)
    categories, count, rows = Mock(), Mock(), Mock()
    categories.scalar_one_or_none.return_value = None  # Use the default category names.
    count.scalar_one.return_value = 1
    rows.scalars.return_value.all.return_value = [legacy]
    db = AsyncMock(spec=AsyncSession)
    db.execute.side_effect = [categories, count, rows]
    response = await evaluations.list_ci_evaluations(db)
    assert response["total"] == 1
    item = response["items"][0]
    assert item["outcome"] == "unlocated"
    assert item["culprit_pr_url"] is None
    assert item["candidate_prs"] == legacy.candidate_prs
    assert legacy.culprit_pr_url == PR


def test_daily_summary_attributes_each_failure_only_to_its_own_confirmed_pr() -> None:
    report = CIDailyReportBuilder(AsyncMock(spec=AsyncSession))
    first = report._failure_item(analysis=_analysis("confirmed", PR + "/"), case_name="first")
    assert first["culprit_pr_url"] == PR
    assert [pr["url"] for pr in first["candidate_prs"]] == [OTHER]
    confirmed = {"url": PR, "title": "Regression"}
    second = dict(first, case_name="second", candidate_prs=[{"url": OTHER}, confirmed, confirmed])
    legacy = dict(first, case_name="legacy", pr_verdict=None, candidate_prs=[{"url": PR, "confidence": "high"}])
    suspected = dict(legacy, pr_verdict="suspected")
    broken = dict(legacy, pr_verdict="confirmed", culprit_pr_url=PR + "/files")
    summary = report._build_summary([], [first, second, legacy, suspected, broken], report._case_stats([]))
    assert summary["top_culprit_prs"] == [{
        "url": PR, "pr_number": 123, "title": "Regression", "confidence": "", "confirmed": True,
        "count": 2, "cases": ["first", "second"],
    }]
