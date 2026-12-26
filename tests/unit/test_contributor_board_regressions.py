"""Regression tests for contributor board time-window, scoring and sync fixes."""
from __future__ import annotations

import asyncio
from datetime import UTC, date, datetime
from types import SimpleNamespace

from collector.contributor_sync import ContributorSyncCollector, _ensure_utc
from contributor_board.policy_engine import PolicyAction, evaluate_policy
from contributor_board.scoring_engine import (
    calculate_review_score,
    calculate_role_score,
    get_default_weights,
    infer_role,
)
from contributor_board.service import ContributorBoardService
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


def test_profiles_from_multiple_repositories_are_merged_by_login(monkeypatch):
    class _Scalars:
        def first(self):
            return None

        def all(self):
            return []

    class _Result:
        def scalars(self):
            return _Scalars()

    class _FakeDB:
        async def execute(self, *args, **kwargs):
            return _Result()

    monkeypatch.setattr(
        ContributorBoardService,
        "_load_weights_setting",
        lambda self, row: get_default_weights(),
    )

    def _row(repo: str, commits: int, additions: int, active_date: str):
        return SimpleNamespace(
            login="alice",
            repo_name=repo,
            contributor_id=7,
            commit_count=commits,
            code_files=2,
            doc_files=1,
            code_additions=additions,
            code_deletions=10,
            pr_merged=1,
            pr_open=1,
            pr_closed=0,
            review_count=2,
            approval_count=1,
            active_days_90=1,
            active_dates_90=[active_date],
            span_days=5,
            first_seen=date(2026, 11, 1),
            last_seen=date(2026, 12, 1),
        )

    bot_row = _row("org/repo-a", 99, 999, "2026-12-01")
    bot_row.login = "dependabot[bot]"
    rows = [
        _row("org/repo-a", 3, 100, "2026-12-01"),
        _row("org/repo-b", 4, 50, "2026-12-02"),
        bot_row,
    ]
    merged = asyncio.run(ContributorBoardService()._aggregate_profiles(_FakeDB(), rows))  # type: ignore[arg-type]
    assert len(merged) == 1
    person = merged[0]
    assert person.commit_count == 7
    assert person.code_additions == 150
    assert person.pr_merged == 2
    assert person.pr_open == 2
    assert person.review_count == 4
    assert person.active_days_90 == 2
    assert person.total_score > 0


def test_multi_sort_applies_all_rules_in_order():
    rows = [
        SimpleNamespace(review_count=5, pr_merged=1),
        SimpleNamespace(review_count=5, pr_merged=3),
        SimpleNamespace(review_count=9, pr_merged=0),
    ]
    ContributorBoardService()._sort_rows(
        rows,
        [
            {"field": "review_count", "order": "desc"},
            {"field": "merged_count", "order": "asc"},
        ],
    )
    assert [row.review_count for row in rows] == [9, 5, 5]
    assert [row.pr_merged for row in rows] == [0, 1, 3]


def test_naive_since_is_normalized_before_comparison_with_github_timestamps():
    naive = datetime(2026, 12, 10, 0, 0)
    aware = _ensure_utc(naive)
    github_time = datetime(2026, 12, 11, 8, 30, tzinfo=UTC)
    assert aware is not None
    assert aware.tzinfo is not None
    assert aware < github_time
