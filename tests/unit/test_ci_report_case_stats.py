"""Regression test: CI comprehensive report must not leak Test Board test_runs."""

from __future__ import annotations

from types import SimpleNamespace

from reporting.ci_daily_report_builder import CIDailyReportBuilder


def test_ci_daily_report_case_stats_does_not_fallback_to_test_board_runs() -> None:
    builder = CIDailyReportBuilder(db=None)  # type: ignore[arg-type]
    fake_test_board_runs = [
        SimpleNamespace(result="passed"),
        SimpleNamespace(result="passed"),
        SimpleNamespace(result="failed"),
    ]
    stats = builder._compute_case_stats(
        runs=[],
        jobs=[],
        case_runs=fake_test_board_runs,  # type: ignore[arg-type]
        tracked_run_ids=set(),
    )
    assert stats == {
        "total": 0,
        "executed": 0,
        "passed": 0,
        "failed": 0,
        "skipped": 0,
        "running": 0,
        "tracked_runs": 0,
        "pass_rate": 0.0,
    }
