"""Unit tests for CI comprehensive report query optimizations and equivalence."""

from __future__ import annotations

import json
import sys
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session, sessionmaker

from infrastructure.persistence.models import (
    CIAnalysisEvaluation,
    CIJob,
    CIResult,
    CIWorkflowWatchConfig,
    DailyFailureRecord,
    JobFailureAnalysis,
    JobOwner,
    ModelFoMapping,
    ModelFoMaster,
    NightlyTestCase,
)
from infrastructure.persistence.models import (
    TestCase as BoardTestCase,
)
from infrastructure.persistence.models import (
    TestRun as BoardTestRun,
)
from reporting.ci_daily_report_builder import (
    SHANGHAI_TZ,
    CIDailyReportBuilder,
    ReportRequest,
    _parse_attempt_scalar,
    _to_utc,
)


class _AsyncSessionAdapter:
    """Thin async wrapper over an in-memory sync SQLAlchemy Session."""

    def __init__(self, session: Session):
        self._session = session

    async def execute(self, stmt, *args, **kwargs):
        return self._session.execute(stmt, *args, **kwargs)

    def add(self, obj) -> None:
        self._session.add(obj)

    async def flush(self) -> None:
        self._session.flush()

    async def commit(self) -> None:
        self._session.commit()

    async def close(self) -> None:
        self._session.close()


def _create_sqlite_env():
    engine = create_engine("sqlite:///:memory:")
    tables = [
        CIResult.__table__,
        CIJob.__table__,
        DailyFailureRecord.__table__,
        JobFailureAnalysis.__table__,
        BoardTestCase.__table__,
        BoardTestRun.__table__,
        JobOwner.__table__,
        ModelFoMapping.__table__,
        ModelFoMaster.__table__,
        NightlyTestCase.__table__,
        CIAnalysisEvaluation.__table__,
        CIWorkflowWatchConfig.__table__,
    ]
    with engine.begin() as conn:
        for tbl in tables:
            tbl.create(conn, checkfirst=True)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    return engine, _AsyncSessionAdapter(factory())


def test_parse_attempt_scalar_handles_json_variants() -> None:
    assert _parse_attempt_scalar(None) is None
    assert _parse_attempt_scalar(2) == 2
    assert _parse_attempt_scalar("2") == 2
    assert _parse_attempt_scalar('"3"') == 3
    assert _parse_attempt_scalar("null") is None
    assert _parse_attempt_scalar("  ") is None
    assert _parse_attempt_scalar(True) is None
    assert _parse_attempt_scalar("bad") is None


@pytest.mark.asyncio
async def test_query_jobs_defers_large_json_columns_and_extracts_run_attempt() -> None:
    engine, db = _create_sqlite_env()
    try:
        now_utc = datetime(2026, 12, 22, 6, 0, 0)
        db.add(
            CIJob(
                job_id=101,
                run_id=5001,
                workflow_name="Nightly-A3",
                job_name="single-node (main, ModelA.yaml) / ModelA",
                status="completed",
                conclusion="success",
                started_at=now_utc,
                completed_at=now_utc,
                data=json.dumps({"run_attempt": 2, "huge": "x" * 1024}),
                steps_data=json.dumps([{"name": "Run", "conclusion": "success"}]),
                runner_labels=json.dumps(["ascend-a3"]),
            )
        )
        db.add(
            CIJob(
                job_id=102,
                run_id=5001,
                workflow_name="Nightly-A3",
                job_name="single-node (main, ModelB.yaml) / ModelB",
                status="completed",
                conclusion="failure",
                started_at=now_utc,
                completed_at=now_utc,
                data="not-valid-json",
                steps_data=json.dumps([{"name": "Run Pytest", "conclusion": "failure"}]),
            )
        )
        db.add(
            CIJob(
                job_id=103,
                run_id=5001,
                workflow_name="Nightly-A3",
                job_name="single-node (main, ModelC.yaml) / ModelC",
                status="completed",
                conclusion="success",
                started_at=now_utc,
                completed_at=now_utc,
                data=json.dumps({"run_attempt": "3"}),
            )
        )
        await db.commit()
        db._session.expunge_all()

        builder = CIDailyReportBuilder(db)  # type: ignore[arg-type]
        attempts: dict[int, int | None] = {}
        jobs = await builder._query_jobs(
            now_utc - timedelta(hours=1),
            now_utc + timedelta(hours=1),
            [5001],
            job_attempts_out=attempts,
        )
        assert len(jobs) == 3
        assert attempts == {101: 2, 102: None, 103: 3}
        for job in jobs:
            unloaded = sa_inspect(job).unloaded
            assert "data" in unloaded
            assert "steps_data" in unloaded
            assert "runner_labels" in unloaded
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_build_report_7d_reuses_window_for_trends_and_scopes_lookups(monkeypatch) -> None:
    engine, db = _create_sqlite_env()
    try:
        now_bj = datetime.now(SHANGHAI_TZ)
        today_bj = now_bj.date()
        run_dt_utc = _to_utc(now_bj - timedelta(hours=2))
        run_bj_date = run_dt_utc.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).date()

        run = CIResult(
            workflow_name="Nightly-A3",
            run_id=9001,
            run_number=42,
            status="completed",
            conclusion="failure",
            event="schedule",
            branch="main",
            hardware="A3",
            started_at=run_dt_utc,
            completed_at=run_dt_utc + timedelta(minutes=20),
            duration_seconds=1200,
            data=json.dumps({"name": "Nightly-A3 (scheduled)", "run_attempt": 2}),
        )
        # Attempt 1 stale failed job (should NOT be counted in case_stats or trends)
        stale_job = CIJob(
            job_id=9100,
            run_id=9001,
            workflow_name="Nightly-A3",
            job_name="single-node (main, PassCase.yaml) / PassCase",
            status="completed",
            conclusion="failure",
            started_at=run_dt_utc,
            completed_at=run_dt_utc + timedelta(minutes=5),
            hardware="A3",
            data=json.dumps({"run_attempt": 1}),
            steps_data=json.dumps([{"name": "Stale Step", "conclusion": "failure"}]),
        )
        # Attempt 2 passed job (should NOT enter rerun_keys or analysis_job_ids or steps_data fetch)
        passed_job = CIJob(
            job_id=9101,
            run_id=9001,
            workflow_name="Nightly-A3",
            job_name="single-node (main, PassCase.yaml) / PassCase",
            status="completed",
            conclusion="success",
            started_at=run_dt_utc + timedelta(minutes=6),
            completed_at=run_dt_utc + timedelta(minutes=10),
            hardware="A3",
            data=json.dumps({"run_attempt": 2}),
            steps_data=json.dumps([{"name": "Run Pytest", "conclusion": "success"}]),
        )
        always_pass_job = CIJob(
            job_id=9103,
            run_id=9001,
            workflow_name="Nightly-A3",
            job_name="single-node (main, AlwaysPass.yaml) / AlwaysPass",
            status="completed",
            conclusion="success",
            started_at=run_dt_utc + timedelta(minutes=6),
            completed_at=run_dt_utc + timedelta(minutes=9),
            hardware="A3",
            data=json.dumps({"run_attempt": 2}),
            steps_data=json.dumps([{"name": "Run Pytest", "conclusion": "success"}]),
        )
        # Attempt 2 failed job (SHOULD load steps_data, analysis, and show in failures)
        failed_job = CIJob(
            job_id=9102,
            run_id=9001,
            workflow_name="Nightly-A3",
            job_name="single-node (main, FailCase.yaml) / FailCase",
            status="completed",
            conclusion="failure",
            started_at=run_dt_utc + timedelta(minutes=6),
            completed_at=run_dt_utc + timedelta(minutes=12),
            duration_seconds=360,
            hardware="A3",
            data=json.dumps({"run_attempt": 2}),
            steps_data=json.dumps([{"name": "Run Pytest (YAML)", "conclusion": "failure"}]),
        )
        rec = DailyFailureRecord(
            report_date=run_bj_date,
            source_branch="main",
            workflow_name="Nightly-A3",
            job_name=failed_job.job_name,
            run_id=9001,
            job_id=9102,
            conclusion="failure",
            started_at=failed_job.started_at,
            completed_at=failed_job.completed_at,
            duration_seconds=360,
            hardware="A3",
            display_name="FailCase",
            test_model="FailCase.yaml",
            problem_category="环境问题",
            is_ci_issue=True,
            processing_status="未处理",
        )
        analysis = JobFailureAnalysis(
            job_id=9102,
            run_id=9001,
            workflow_name="Nightly-A3",
            job_name=failed_job.job_name,
            failure_date=failed_job.started_at,
            analysis_status="completed",
            quality_status="ok",
            problem_category="环境问题",
            root_cause_summary="NPU timeout",
            agent_trace=[{"step": 1, "payload": "big" * 500}],
        )
        # Untracked Image build run + job (should NOT even be queried by _query_jobs)
        untracked_run = CIResult(
            workflow_name="Image Build",
            run_id=9099,
            run_number=99,
            status="completed",
            conclusion="success",
            event="schedule",
            branch="main",
            hardware="A3",
            started_at=run_dt_utc,
            completed_at=run_dt_utc + timedelta(minutes=10),
            duration_seconds=600,
            data=json.dumps({"name": "Image Build", "run_attempt": 1}),
        )
        untracked_job = CIJob(
            job_id=9999,
            run_id=9099,
            workflow_name="Image Build",
            job_name="build-image",
            status="completed",
            conclusion="success",
            started_at=run_dt_utc,
            completed_at=run_dt_utc + timedelta(minutes=10),
            hardware="A3",
            data=json.dumps({"run_attempt": 1}),
        )
        db.add(run)
        db.add(untracked_run)
        db.add(untracked_job)
        db.add(stale_job)
        db.add(passed_job)
        db.add(always_pass_job)
        db.add(failed_job)
        db.add(rec)
        db.add(analysis)
        await db.commit()
        db._session.expunge_all()

        builder = CIDailyReportBuilder(db)  # type: ignore[arg-type]

        captured_job_run_ids: list[list[int]] = []
        captured_rerun_keys: list[set[tuple[str, str, str]]] = []
        captured_analysis_ids: list[set[int]] = []
        captured_steps_ids: list[set[int]] = []

        orig_query_jobs = builder._query_jobs
        orig_rerun = builder._query_rerun_jobs
        orig_analyses = builder._query_analyses
        orig_steps = builder._query_job_steps_data

        async def _spy_query_jobs(start, end, run_ids, *args, **kwargs):
            captured_job_run_ids.append(list(run_ids))
            return await orig_query_jobs(start, end, run_ids, *args, **kwargs)

        async def _spy_rerun(keys, *args, **kwargs):
            captured_rerun_keys.append(set(keys))
            return await orig_rerun(keys, *args, **kwargs)

        async def _spy_analyses(ids):
            captured_analysis_ids.append(set(ids))
            return await orig_analyses(ids)

        async def _spy_steps(ids):
            captured_steps_ids.append(set(ids))
            return await orig_steps(ids)

        monkeypatch.setattr(builder, "_query_jobs", _spy_query_jobs)
        monkeypatch.setattr(builder, "_query_rerun_jobs", _spy_rerun)
        monkeypatch.setattr(builder, "_query_analyses", _spy_analyses)
        monkeypatch.setattr(builder, "_query_job_steps_data", _spy_steps)

        executed_sql: list[str] = []

        def _record_sql(_conn, _cursor, statement, _params, _ctx, _many):
            executed_sql.append(statement)

        event.listen(engine, "before_cursor_execute", _record_sql)

        start_dt = datetime.combine(today_bj - timedelta(days=6), datetime.min.time(), tzinfo=SHANGHAI_TZ)
        end_dt = datetime.combine(today_bj, datetime.max.time().replace(microsecond=0), tzinfo=SHANGHAI_TZ)
        req = ReportRequest(start_utc=_to_utc(start_dt), end_utc=_to_utc(end_dt), all_time=False)

        report = await builder.build_report(req)

        # Case stats: attempt 1 stale failure excluded -> 2 passed + 1 failed = 3 executed, 66.7%
        assert report["case_stats"]["executed"] == 3
        assert report["case_stats"]["passed"] == 2
        assert report["case_stats"]["failed"] == 1
        assert report["case_stats"]["pass_rate"] == 66.7

        # Failure detail preserves failed_step / failed_steps from targeted steps_data query
        assert len(report["failures"]) == 1
        failure = report["failures"][0]
        assert failure["job_id"] == 9102
        assert failure["failed_step"] == "Run Pytest (YAML)"
        assert failure["failed_steps"] == ["Run Pytest (YAML)"]
        assert failure["root_cause_summary"] == "NPU timeout"

        # Untracked Image run (9099) is excluded from _query_jobs while still counted in runs/trends
        assert captured_job_run_ids == [[9001]]

        # Scoped lookups never include passed jobs (9101/9103) or stale attempt-1 failure
        assert captured_rerun_keys == [{("Nightly-A3", failed_job.job_name, "main")}]
        assert 9101 not in captured_analysis_ids[0]
        assert 9103 not in captured_analysis_ids[0]
        assert 9102 in captured_analysis_ids[0]
        assert 9101 not in captured_steps_ids[0]
        assert 9103 not in captured_steps_ids[0]
        assert 9102 in captured_steps_ids[0]

        # Trends reused window data (1 full select(CIResult) query in total, not 2!)
        ci_results_full_queries = [
            sql
            for sql in executed_sql
            if "FROM ci_results" in sql and "ci_results.run_number" in sql and "JOIN" not in sql
        ]
        assert len(ci_results_full_queries) == 1

        # Trend day matching run_bj_date reflects both runs (total=2) and exact 66.7% case_pass_rate
        day_trend = next(p for p in report["trends"] if p["date"] == run_bj_date.strftime("%Y-%m-%d"))
        assert day_trend["total"] == 2
        assert day_trend["passed"] == 1
        assert day_trend["failed"] == 1
        assert day_trend["case_pass_rate"] == 66.7

        # Verify all_time also reuses window data with zero extra trend ci_results/ci_jobs queries
        executed_sql.clear()
        all_time_report = await builder.build_report(
            ReportRequest(start_utc=_to_utc(start_dt), end_utc=_to_utc(end_dt), all_time=True)
        )
        assert all_time_report["case_stats"]["pass_rate"] == 66.7
        all_time_ci_results_queries = [
            sql
            for sql in executed_sql
            if "FROM ci_results" in sql and "ci_results.run_number" in sql and "JOIN" not in sql
        ]
        assert len(all_time_ci_results_queries) == 1
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_build_report_today_window_queries_7d_trends_without_loading_job_data() -> None:
    engine, db = _create_sqlite_env()
    try:
        now_bj = datetime.now(SHANGHAI_TZ)
        today_bj = now_bj.date()
        prev_day_utc = _to_utc(now_bj - timedelta(days=3))
        prev_day_bj_str = prev_day_utc.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")

        db.add(
            CIResult(
                workflow_name="Nightly-A3",
                run_id=9501,
                run_number=1,
                status="completed",
                conclusion="success",
                event="schedule",
                branch="main",
                hardware="A3",
                started_at=prev_day_utc,
                completed_at=prev_day_utc + timedelta(minutes=10),
                data=json.dumps({"name": "Nightly-A3 (scheduled)", "run_attempt": 1}),
            )
        )
        db.add(
            CIJob(
                job_id=9601,
                run_id=9501,
                workflow_name="Nightly-A3",
                job_name="single-node (main, OldCase.yaml) / OldCase",
                status="completed",
                conclusion="success",
                started_at=prev_day_utc,
                completed_at=prev_day_utc + timedelta(minutes=5),
                hardware="A3",
                data=json.dumps({"run_attempt": 1}),
            )
        )
        await db.commit()
        db._session.expunge_all()

        builder = CIDailyReportBuilder(db)  # type: ignore[arg-type]
        start_dt = datetime.combine(today_bj, datetime.min.time(), tzinfo=SHANGHAI_TZ)
        end_dt = datetime.combine(today_bj, datetime.max.time().replace(microsecond=0), tzinfo=SHANGHAI_TZ)
        req = ReportRequest(start_utc=_to_utc(start_dt), end_utc=_to_utc(end_dt), all_time=False)

        report = await builder.build_report(req)
        assert len(report["runs"]) == 0
        assert len(report["trends"]) == 7
        prev_point = next(p for p in report["trends"] if p["date"] == prev_day_bj_str)
        assert prev_point["total"] == 1
        assert prev_point["passed"] == 1
        assert prev_point["case_pass_rate"] == 100.0
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_get_comprehensive_report_skips_chart_import_when_disabled(monkeypatch) -> None:
    from api.v1.ci import get_comprehensive_report

    monkeypatch.delitem(sys.modules, "reporting.ci_report_charts", raising=False)

    fake_report = {
        "all_green": True,
        "window": {},
        "summary": {},
        "runs": [],
        "failures": [],
        "slowest_failed_jobs": [],
        "case_stats": {},
        "trends": [],
        "filter_options": {"hardwares": [], "branches": []},
    }
    monkeypatch.setattr(
        CIDailyReportBuilder,
        "build_report",
        AsyncMock(return_value=fake_report),
    )

    resp = await get_comprehensive_report(
        db=None,  # type: ignore[arg-type]
        start="2026-12-17 00:00:00",
        end="2026-12-23 23:59:59",
        all_time=False,
        hardware=None,
        branch=None,
        collect_raw_logs=False,
        include_charts=False,
    )
    assert resp["charts"] == {}
    assert "reporting.ci_report_charts" not in sys.modules
