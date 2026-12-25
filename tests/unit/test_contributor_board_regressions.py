"""Regression tests for contributor board time-window, scoring and sync fixes."""
from __future__ import annotations

from datetime import UTC, date, datetime
from types import SimpleNamespace

from contributor_board.scoring_engine import (
    calculate_review_score,
    calculate_role_score,
    infer_role,
)
from contributor_board.service import ContributorBoardService
from contributor_board.policy_engine import PolicyAction, evaluate_policy
from collector.contributor_sync import ContributorSyncCollector
from scheduler.service import _next_incremental_since


def test_reviewer_score_is_not_zero_when_only_reviewing():
    metrics = {
        "commit_count": 0,
        "code_files": 0,
        "doc_files": 0,
        "pr_merged": 0,
        "pr_open": 0,
        "pr_closed": 0,
        "review_count": 347,
        "approval_count": 322,
        "active_days_90": 40,
        "span_days": 300,
    }
    assert infer_role(metrics) == "reviewer"
    assert calculate_review_score(metrics) > 50
    assert calculate_role_score(metrics) > 50


def test_author_score_still_uses_author_dimensions():
    metrics = {
        "commit_count": 50,
        "code_files": 20,
        "doc_files": 5,
        "pr_merged": 10,
        "pr_open": 2,
        "pr_closed": 1,
        "review_count": 0,
        "approval_count": 0,
        "active_days_90": 30,
        "span_days": 200,
    }
    assert infer_role(metrics) == "developer"
    assert calculate_role_score(metrics) == calculate_role_score(metrics, role="developer")


def test_incremental_since_uses_until_then_synced_at_not_original_since():
    full_record = SimpleNamespace(
        since_date=date(2024, 1, 1),
        until_date=None,
        synced_at=datetime(2026, 11, 23, 7, 44, tzinfo=UTC),
    )
    assert _next_incremental_since(full_record, date(2026, 12, 25)) == date(2026, 11, 24)

    ranged_record = SimpleNamespace(
        since_date=date(2026, 12, 1),
        until_date=date(2026, 12, 10),
        synced_at=datetime(2026, 12, 16, 8, 0, tzinfo=UTC),
    )
    assert _next_incremental_since(ranged_record, date(2026, 12, 25)) == date(2026, 12, 11)

    assert _next_incremental_since(None, date(2026, 12, 25)) is None


def test_merge_active_dates_prunes_expired_and_deduplicates():
    cutoff = date(2026, 9, 26)
    existing = ["2026-09-25", "2026-10-01", "2026-10-02"]
    new_dates = {date(2026, 10, 1), date(2026, 10, 3)}
    merged = ContributorSyncCollector._merge_active_dates(existing, new_dates, cutoff)
    assert merged == ["2026-10-01", "2026-10-02", "2026-10-03"]


def test_merge_active_dates_accepts_datetime_and_string():
    cutoff = date(2026, 1, 1)
    merged = ContributorSyncCollector._merge_active_dates(
        ["bad-date", "2026-01-02"], {date(2026, 1, 2), date(2026, 1, 3)}, cutoff
    )
    assert merged == ["2026-01-02", "2026-01-03"]


def test_ranking_item_uses_real_line_counts_not_file_counts():
    profile = SimpleNamespace(
        login="alice",
        total_score=55.0,
        pr_merged=3,
        pr_open=1,
        code_files=19,
        doc_files=8,
        code_additions=1234,
        code_deletions=567,
        review_count=5,
        approval_count=2,
        commit_count=58,
        tier="INCENTIVE",
        role="developer",
    )
    item = ContributorBoardService()._to_ranking_item(profile, rank=1)
    assert item.code_additions == 1234
    assert item.code_deletions == 567


def test_observation_zone_does_not_restrict_permissions():
    result = evaluate_policy("low-contributor", "REPLACE", contribution_score=5, error_score=0)
    assert result.policies
    assert all(p.action != PolicyAction.PERMISSION_RESTRICTION for p in result.policies)
