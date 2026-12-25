"""Tests for health trend aggregation series."""
from datetime import UTC, datetime
from types import SimpleNamespace

from release_management.release_metric_service import (
    build_attribution_trend,
    build_component_change_top,
    build_preflight_risk_series,
    build_status_series,
)
from release_management.analyzer import normalized_run_durations


class TestBuildStatusSeries:
    def test_groups_by_day_and_outcome(self):
        runs = [
            SimpleNamespace(
                id=1,
                created_at_remote=datetime(2026, 12, 24, 8, tzinfo=UTC),
                github_run_id=1,
                status="success",
            ),
            SimpleNamespace(
                id=2,
                created_at_remote=datetime(2026, 12, 24, 9, tzinfo=UTC),
                github_run_id=2,
                status="failure",
            ),
            SimpleNamespace(
                id=3,
                created_at_remote=datetime(2026, 12, 25, 8, tzinfo=UTC),
                github_run_id=3,
                status="in_progress",
            ),
        ]
        series = build_status_series(runs)
        assert series == [
            {"date": "12-24", "success": 1, "failure": 1, "other": 0, "total": 2, "run_ids": [1, 2]},
            {"date": "12-25", "success": 0, "failure": 0, "other": 1, "total": 1, "run_ids": [3]},
        ]


class TestPreflightRiskSeries:
    def test_aggregates_findings_by_day(self):
        preflights = [
            SimpleNamespace(
                created_at=datetime(2026, 12, 24, 8, tzinfo=UTC),
                status="warn",
                block_count=0,
                warn_count=2,
                info_count=1,
            ),
            SimpleNamespace(
                created_at=datetime(2026, 12, 24, 10, tzinfo=UTC),
                status="block",
                block_count=1,
                warn_count=0,
                info_count=0,
            ),
        ]
        series = build_preflight_risk_series(preflights)
        assert series == [{
            "date": "12-24",
            "preflights": 2,
            "pass": 0,
            "warn": 1,
            "block": 1,
            "block_findings": 1,
            "warn_findings": 2,
            "info_findings": 1,
        }]


class TestNormalizedRunDurations:
    def test_recomputes_from_timestamps(self):
        run = SimpleNamespace(
            created_at_remote=datetime(2026, 12, 24, 17, 6, 45, tzinfo=UTC),
            started_at_remote=datetime(2026, 12, 24, 19, 6, 45, tzinfo=UTC),
            completed_at_remote=datetime(2026, 12, 24, 19, 15, 12, tzinfo=UTC),
            wait_duration=0,
            exec_duration=0,
            wall_duration=14 * 3600 + 20 * 60,
        )
        wait, exec_duration, wall = normalized_run_durations(run)
        assert wait == 7200
        assert exec_duration == 507
        assert wall == wait + exec_duration

    def test_fallback_wall_matches_wait_plus_exec(self):
        run = SimpleNamespace(
            wait_duration=7200,
            exec_duration=507,
            wall_duration=51600,
        )
        wait, exec_duration, wall = normalized_run_durations(run)
        assert (wait, exec_duration, wall) == (7200, 507, 7707)


class TestAttributionTrend:
    def test_groups_verdicts_by_day(self):
        rows = [
            SimpleNamespace(
                generated_at=datetime(2026, 12, 24, 8, tzinfo=UTC),
                created_at=None,
                verdict="likely",
            ),
            SimpleNamespace(
                generated_at=datetime(2026, 12, 24, 9, tzinfo=UTC),
                created_at=None,
                verdict="confirmed",
            ),
        ]
        assert build_attribution_trend(rows) == [{
            "date": "12-24",
            "confirmed": 1,
            "likely": 1,
            "candidate": 0,
            "insufficient": 0,
            "other": 0,
            "total": 2,
        }]


class TestComponentChangeTop:
    def test_counts_consecutive_version_changes(self):
        rows = [
            (1, "numpy", "1.26.4"),
            (2, "numpy", "1.26.4"),
            (3, "numpy", "2.3.5"),
            (1, "torch", "2.1.0"),
            (2, "torch", "2.1.0"),
        ]
        result = build_component_change_top(rows, [1, 2, 3])
        assert result[0] == {
            "component": "numpy",
            "changes": 1,
            "distinct_versions": 2,
            "latest_version": "2.3.5",
        }
