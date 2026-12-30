"""Unit tests for multi-branch filtering in CI comprehensive report & workflow status."""

from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from api.v1.ci import list_workflow_status_runs
from infrastructure.persistence.models import (
    CIAnalysisEvaluation,
    CIResult,
    DailyFailureRecord,
)
from reporting.ci_daily_report_builder import (
    CIDailyReportBuilder,
    ReportRequest,
    is_report_all_green,
    parse_branch_filters,
)


class _AsyncSessionAdapter:
    """Thin async wrapper over an in-memory sync SQLAlchemy Session."""

    def __init__(self, session: Session):
        self._session = session

    async def execute(self, stmt, *args, **kwargs):
        return self._session.execute(stmt, *args, **kwargs)

    def add_all(self, objs) -> None:
        self._session.add_all(objs)

    async def commit(self) -> None:
        self._session.commit()


def test_parse_branch_filters_handles_single_multi_dedup_and_all() -> None:
    assert parse_branch_filters(None) == ()
    assert parse_branch_filters("") == ()
    assert parse_branch_filters("all") == ()
    assert parse_branch_filters("main, all") == ()
    assert parse_branch_filters(" main ") == ("main",)
    assert parse_branch_filters("main, releases/v0.34.0, MAIN, , releases/v0.35.0") == (
        "main",
        "releases/v0.34.0",
        "releases/v0.35.0",
    )


def test_is_report_all_green_requires_passes_and_zero_workflow_or_case_failures() -> None:
    # Regression: 16 runs (6 passed, 10 failed) with 0 tracked failure records must NOT be all_green
    assert not is_report_all_green(
        failures_data=[],
        summary={"passed_runs": 6, "failed_runs": 10},
        case_stats={"passed": 0, "failed": 0},
    )
    # Empty window with zero passes is not all_green
    assert not is_report_all_green(
        failures_data=[],
        summary={"passed_runs": 0, "failed_runs": 0},
        case_stats={"passed": 0, "failed": 0},
    )
    # Case failure blocks all_green even when failures_data is empty
    assert not is_report_all_green(
        failures_data=[],
        summary={"passed_runs": 3, "failed_runs": 0},
        case_stats={"passed": 10, "failed": 1},
    )
    # Tracked failure entry blocks all_green
    assert not is_report_all_green(
        failures_data=[{"job_id": 1}],
        summary={"passed_runs": 3, "failed_runs": 0},
        case_stats={"passed": 10, "failed": 0},
    )
    # Truly green: passes > 0 and zero failures
    assert is_report_all_green(
        failures_data=[],
        summary={"passed_runs": 5, "failed_runs": 0},
        case_stats={"passed": 12, "failed": 0},
    )


@pytest.mark.asyncio
async def test_comprehensive_report_queries_support_multiple_branches() -> None:
    engine = create_engine("sqlite:///:memory:")
    for table in (
        CIResult.__table__,
        DailyFailureRecord.__table__,
        CIAnalysisEvaluation.__table__,
    ):
        table.create(engine)

    session_factory = sessionmaker(bind=engine)
    sync_session = session_factory()
    db = _AsyncSessionAdapter(sync_session)

    try:
        t0 = datetime(2026, 12, 29, 8, 0, 0)
        db.add_all(
            [
                CIResult(
                    run_id=101,
                    workflow_name="Nightly-A3",
                    status="completed",
                    conclusion="success",
                    branch="main",
                    started_at=t0,
                    created_at=t0,
                ),
                CIResult(
                    run_id=102,
                    workflow_name="Nightly-A3",
                    status="completed",
                    conclusion="failure",
                    branch="releases/v0.34.0",
                    started_at=t0,
                    created_at=t0,
                ),
                CIResult(
                    run_id=103,
                    workflow_name="Nightly-A3",
                    status="completed",
                    conclusion="success",
                    branch="dev",
                    started_at=t0,
                    created_at=t0,
                ),
                DailyFailureRecord(
                    job_id=201,
                    run_id=101,
                    workflow_name="Nightly-A3",
                    job_name="job-main",
                    report_date=t0.date(),
                    source_branch="main",
                    started_at=t0,
                    completed_at=t0,
                ),
                DailyFailureRecord(
                    job_id=202,
                    run_id=102,
                    workflow_name="Nightly-A3",
                    job_name="job-rel",
                    report_date=t0.date(),
                    source_branch="releases/v0.34.0",
                    started_at=t0,
                    completed_at=t0,
                ),
                DailyFailureRecord(
                    job_id=203,
                    run_id=103,
                    workflow_name="Nightly-A3",
                    job_name="job-dev",
                    report_date=t0.date(),
                    source_branch="dev",
                    started_at=t0,
                    completed_at=t0,
                ),
                CIAnalysisEvaluation(
                    run_id=101,
                    job_id=201,
                    workflow_name="Nightly-A3",
                    job_name="job-main",
                    case_name="case-main",
                    branch="main",
                    failure_date=t0,
                ),
                CIAnalysisEvaluation(
                    run_id=102,
                    job_id=202,
                    workflow_name="Nightly-A3",
                    job_name="job-rel",
                    case_name="case-rel",
                    branch="releases/v0.34.0",
                    failure_date=t0,
                ),
                CIAnalysisEvaluation(
                    run_id=103,
                    job_id=203,
                    workflow_name="Nightly-A3",
                    job_name="job-dev",
                    case_name="case-dev",
                    branch="dev",
                    failure_date=t0,
                ),
            ]
        )
        await db.commit()

        builder = CIDailyReportBuilder(db)  # type: ignore[arg-type]
        req = ReportRequest(
            start_utc=datetime(2026, 12, 29, 0, 0, 0),
            end_utc=datetime(2026, 12, 30, 0, 0, 0),
            branch="main,releases/v0.34.0",
            all_time=False,
        )
        empty_watch = SimpleNamespace(filterEnabled=False, rules=[], defaultRepository="")
        with patch(
            "services.ci_workflow_watch.get_watch_config",
            new=AsyncMock(return_value=empty_watch),
        ):
            runs = await builder._query_runs(req)
        assert sorted(r.run_id for r in runs) == [101, 102]

        records = await builder._query_failure_records(req)
        assert sorted(r.job_id for r in records) == [201, 202]

        eval_summary = await builder._query_evaluation_summary(req)
        assert eval_summary["total_records"] == 2

        options = await builder._query_filter_options()
        assert options["branches"] == ["main", "dev", "releases/v0.34.0"]

        # Verify /workflow-status also accepts comma-separated multiple branches
        with patch(
            "api.v1.ci.get_watch_config",
            new=AsyncMock(return_value=empty_watch),
        ):
            wf_page = await list_workflow_status_runs(
                db=db,  # type: ignore[arg-type]
                _=SimpleNamespace(username="admin"),
                branch="main,releases/v0.34.0",
                include_cases=False,
                page=1,
                page_size=20,
            )
        assert sorted(item.run_id for item in wf_page.items) == [101, 102]
        assert wf_page.total == 2

        all_rows = (await db.execute(select(CIResult))).scalars().all()
        assert len(all_rows) == 3
    finally:
        sync_session.close()
        engine.dispose()
