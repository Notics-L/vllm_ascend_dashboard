from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from collector.executor import CollectorRunner
from services.ci_agent_config import (
    CIAgentConfigUpdateRequest,
    get_ci_auto_analysis_state,
    save_ci_agent_config,
)


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return self._rows


class _ScalarResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value


@pytest.mark.asyncio
async def test_auto_failure_analysis_queues_only_new_failures_after_watermark(monkeypatch):
    enabled_at = datetime(2026, 12, 23, 1, 0, 0)
    db = AsyncMock()
    db.execute.side_effect = [
        _Result([]),
        _Result([(101,), (102,), (103,)]),
    ]
    create_task = AsyncMock(return_value=9001)
    monkeypatch.setattr(
        "services.ci_agent_config.get_ci_auto_analysis_state",
        AsyncMock(return_value=(True, enabled_at)),
    )
    monkeypatch.setattr(
        "infrastructure.tasks.task_manager.TaskManager.create_task",
        create_task,
    )

    result = await CollectorRunner(SimpleNamespace())._enqueue_auto_failure_analysis(
        db,
        {101, 102, 103},
    )

    assert result == {"selected": 3, "queued": 3, "skipped": 0, "active": 0}
    assert create_task.await_count == 3
    assert [call.args[2]["job_id"] for call in create_task.await_args_list] == [101, 102, 103]
    assert all("force" not in call.args[2] for call in create_task.await_args_list)
    assert [call.args[2]["triggered_by"] for call in create_task.await_args_list] == ["scheduler", "scheduler", "scheduler"]
    candidate_stmt = db.execute.await_args_list[1].args[0]
    compiled = candidate_stmt.compile(compile_kwargs={"literal_binds": True})
    candidate_sql = str(compiled)
    assert "JOIN ci_results" in candidate_sql
    assert "ci_results.run_id = ci_jobs.run_id" in candidate_sql
    assert "ci_results.run_id = daily_failure_records.run_id" in candidate_sql
    assert "ci_results.workflow_name = ci_jobs.workflow_name" in candidate_sql
    assert "JOIN workflow_configs" in candidate_sql
    assert "workflow_configs.auto_failure_analysis_enabled IS true" in candidate_sql
    assert "job_failure_analysis.id IS NULL" in candidate_sql
    assert "reused" not in candidate_sql
    assert "cancelled" not in candidate_sql
    assert "coalesce(ci_jobs.completed_at, ci_jobs.started_at) >=" in candidate_sql
    assert "重跑成功" in candidate_sql


@pytest.mark.asyncio
async def test_auto_failure_analysis_skips_empty_sync(monkeypatch):
    db = AsyncMock()
    create_task = AsyncMock()
    monkeypatch.setattr(
        "infrastructure.tasks.task_manager.TaskManager.create_task",
        create_task,
    )

    result = await CollectorRunner(SimpleNamespace())._enqueue_auto_failure_analysis(
        db,
        set(),
    )

    assert result == {"selected": 0, "queued": 0, "skipped": 0, "active": 0}
    create_task.assert_not_awaited()


@pytest.mark.asyncio
async def test_auto_failure_analysis_switch_can_be_disabled(monkeypatch):
    db = AsyncMock()
    create_task = AsyncMock()
    monkeypatch.setattr(
        "infrastructure.tasks.task_manager.TaskManager.create_task",
        create_task,
    )
    monkeypatch.setattr("collector.executor.settings.CI_AUTO_FAILURE_ANALYSIS_ENABLED", False)

    result = await CollectorRunner(SimpleNamespace())._enqueue_auto_failure_analysis(
        db,
        {101},
    )

    assert result == {"selected": 0, "queued": 0, "skipped": 0, "active": 0}
    create_task.assert_not_awaited()


@pytest.mark.asyncio
async def test_auto_failure_analysis_skips_jobs_with_active_tasks(monkeypatch):
    db = AsyncMock()
    db.execute.side_effect = [_Result([("101",), ("102",)]), _Result([])]
    create_task = AsyncMock()
    monkeypatch.setattr(
        "services.ci_agent_config.get_ci_auto_analysis_state",
        AsyncMock(return_value=(True, datetime(2026, 12, 23, 1, 0, 0))),
    )
    monkeypatch.setattr(
        "infrastructure.tasks.task_manager.TaskManager.create_task",
        create_task,
    )

    result = await CollectorRunner(SimpleNamespace())._enqueue_auto_failure_analysis(db, {103})

    assert result == {"selected": 0, "queued": 0, "skipped": 0, "active": 2}
    create_task.assert_not_awaited()


@pytest.mark.asyncio
async def test_scheduler_analysis_rechecks_persisted_workflow_and_watermark_before_execution(monkeypatch):
    enabled_at = datetime(2026, 12, 23, 1, 0, 0)
    db = SimpleNamespace(scalar=AsyncMock(return_value=None))

    class SessionContext:
        async def __aenter__(self):
            return db

        async def __aexit__(self, *_args):
            return None

    monkeypatch.setattr("collector.executor.SessionLocal", SessionContext)
    monkeypatch.setattr(
        "services.ci_agent_config.get_ci_auto_analysis_state",
        AsyncMock(return_value=(True, enabled_at)),
    )
    analyze = AsyncMock()
    monkeypatch.setattr(
        "failure_analysis.failure_analysis.FailureAnalysisService.analyze_failed_job",
        analyze,
    )
    runner = CollectorRunner(SimpleNamespace())
    ctx = SimpleNamespace()

    await runner._run_failure_analysis(ctx, {"job_id": 123, "triggered_by": "scheduler"})
    analyze.assert_not_awaited()
    probe_sql = str(db.scalar.await_args.args[0].compile(compile_kwargs={"literal_binds": True}))
    assert "coalesce(ci_jobs.completed_at, ci_jobs.started_at) >=" in probe_sql
    assert "cancelled" not in probe_sql
    assert "重跑成功" in probe_sql

    # Eligible workflow is found, then no failed analysis row needs a retry.
    db.scalar.side_effect = [123, None]
    await runner._run_failure_analysis(ctx, {"job_id": 123, "triggered_by": "scheduler"})
    analyze.assert_awaited_once()

    analyze.reset_mock()
    db.scalar.reset_mock()
    # Manual runs skip the workflow/watermark probe and only load the
    # persisted analysis row after analysis completes.
    db.scalar.side_effect = [None]
    await runner._run_failure_analysis(ctx, {"job_id": 456, "triggered_by": "manual"})
    analyze.assert_awaited_once()
    db.scalar.assert_awaited_once()


@pytest.mark.asyncio
async def test_ci_agent_config_stamps_preserves_and_clears_automatic_watermark(monkeypatch):
    row = SimpleNamespace(
        config_value={
            "provider": "ci-model",
            "api": "openai-completions",
            "baseURL": "https://llm.example.com/v1",
            "model": "MiniMax-M4",
            "maxTokens": 16384,
            "automatic": False,
            "key": "enc-key",
        },
        updated_at=datetime(2026, 12, 22, 12, 0, 0),
    )
    db = SimpleNamespace(
        execute=AsyncMock(side_effect=lambda _stmt: _ScalarResult(row)),
        add=lambda _obj: None,
        commit=AsyncMock(),
    )

    # Turning automatic False -> True stamps automaticEnabledAt
    res_on = await save_ci_agent_config(
        db,
        CIAgentConfigUpdateRequest(
            baseURL="https://llm.example.com/v1",
            model="MiniMax-M4",
            automatic=True,
        ),
    )
    assert res_on.automatic is True
    assert res_on.automaticEnabledAt is not None
    first_watermark = res_on.automaticEnabledAt

    # Updating unrelated settings while automatic stays True preserves the watermark
    res_keep = await save_ci_agent_config(
        db,
        CIAgentConfigUpdateRequest(
            baseURL="https://llm.example.com/v1",
            model="MiniMax-M4",
            maxTokens=32768,
            automatic=True,
        ),
    )
    assert res_keep.automaticEnabledAt == first_watermark

    ready, enabled_at = await get_ci_auto_analysis_state(db)
    assert ready is True
    assert enabled_at is not None

    # Turning automatic True -> False clears automaticEnabledAt
    res_off = await save_ci_agent_config(
        db,
        CIAgentConfigUpdateRequest(
            baseURL="https://llm.example.com/v1",
            model="MiniMax-M4",
            automatic=False,
        ),
    )
    assert res_off.automatic is False
    assert res_off.automaticEnabledAt is None
    ready_off, enabled_off = await get_ci_auto_analysis_state(db)
    assert (ready_off, enabled_off) == (False, None)

    # Legacy enabled row without automaticEnabledAt falls back to row.updated_at
    row.config_value["automatic"] = True
    row.config_value.pop("automaticEnabledAt", None)
    ready_legacy, enabled_legacy = await get_ci_auto_analysis_state(db)
    assert ready_legacy is True
    assert enabled_legacy == datetime(2026, 12, 22, 12, 0, 0)


@pytest.mark.asyncio
async def test_auto_failure_analysis_watermark_catchup_queues_missing_failures_and_excludes_prior_tasks(
    monkeypatch,
):
    enabled_at = datetime(2026, 12, 23, 2, 6, 29)
    db = AsyncMock()
    db.execute.side_effect = [
        _Result([("201", "running"), ("202", "dead"), ("203", "completed")]),
        _Result([(204,), (205,)]),
    ]
    create_task = AsyncMock(return_value=9002)
    monkeypatch.setattr(
        "services.ci_agent_config.get_ci_auto_analysis_state",
        AsyncMock(return_value=(True, enabled_at)),
    )
    monkeypatch.setattr(
        "infrastructure.tasks.task_manager.TaskManager.create_task",
        create_task,
    )

    result = await CollectorRunner(SimpleNamespace())._enqueue_auto_failure_analysis(
        db,
        set(),
        include_pending_since_watermark=True,
    )

    assert result == {"selected": 2, "queued": 2, "skipped": 0, "active": 1}
    assert [call.args[2]["job_id"] for call in create_task.await_args_list] == [204, 205]

    tasks_query_sql = str(db.execute.await_args_list[0].args[0])
    assert "created_at >= :enabled_at" in tasks_query_sql

    candidate_stmt = db.execute.await_args_list[1].args[0]
    candidate_sql = str(candidate_stmt.compile(compile_kwargs={"literal_binds": True}))
    assert "coalesce(ci_jobs.completed_at, ci_jobs.started_at) >=" in candidate_sql
    assert "daily_failure_records.job_id NOT IN" in candidate_sql
    for excluded_id in ("201", "202", "203"):
        assert excluded_id in candidate_sql


@pytest.mark.asyncio
async def test_sync_run_failure_records_reports_new_and_rerun_failed_job_ids():
    import json

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from infrastructure.persistence.models import (
        CIJob,
        CIResult,
        DailyFailureRecord,
        JobOwner,
        ModelFoMapping,
        NightlyTestCase,
    )
    from services.ci_run_sync import sync_run_failure_records

    engine = create_engine("sqlite:///:memory:")
    for tbl in (
        CIResult.__table__,
        CIJob.__table__,
        DailyFailureRecord.__table__,
        NightlyTestCase.__table__,
        JobOwner.__table__,
        ModelFoMapping.__table__,
    ):
        tbl.create(engine)
    sync_session = sessionmaker(bind=engine)()

    class _AsyncSessionAdapter:
        def __init__(self, inner):
            self._inner = inner

        async def execute(self, stmt, params=None):
            return self._inner.execute(stmt, params or {})

        def add(self, obj):
            self._inner.add(obj)

        async def commit(self):
            self._inner.commit()

        async def close(self):
            self._inner.close()

    db = _AsyncSessionAdapter(sync_session)
    try:
        ts1 = datetime(2026, 12, 23, 18, 16, 0)
        run1 = CIResult(
            workflow_name="Nightly-A5",
            run_id=51401402293,
            run_number=200,
            status="completed",
            conclusion="failure",
            event="schedule",
            branch="main",
            hardware="A5",
            started_at=ts1,
            completed_at=ts1,
            data=json.dumps({"run_attempt": 1, "head_branch": "main"}),
        )
        failed_job = CIJob(
            run_id=51401402293,
            job_id=158822319902,
            workflow_name="Nightly-A5",
            job_name="single-node (main, qwen3.6-27B-w8a8c8-A5, linux-a5-8, qwen3.6-27B-w8a8c8-A5.yaml)",
            status="completed",
            conclusion="failure",
            started_at=ts1,
            completed_at=ts1,
            duration_seconds=300,
            hardware="A5",
            data=json.dumps({"run_attempt": 1, "head_branch": "main"}),
        )
        cancelled_job = CIJob(
            run_id=51401402293,
            job_id=158822320419,
            workflow_name="Nightly-A5",
            job_name="single-node (main, Qwen4-35B-A3B-W4A8C8-A5-PD, linux-a5-8, Qwen4-35B-A3B-W4A8C8-A5-PD.yaml)",
            status="completed",
            conclusion="cancelled",
            started_at=ts1,
            completed_at=ts1,
            duration_seconds=300,
            hardware="A5",
            data=json.dumps({"run_attempt": 1, "head_branch": "main"}),
        )

        ids1: set[int] = set()
        res1 = await sync_run_failure_records(
            db,  # type: ignore[arg-type]
            run1,
            [failed_job, cancelled_job],
            track_failures=True,
            repository="vllm-project/vllm-ascend",
            materialized_job_ids=ids1,
        )
        await db.commit()
        assert res1 == {"inserted": 2, "updated": 0, "deleted": 0}
        # Only actual failure job is reported; cancelled job is skipped.
        assert ids1 == {158822319902}

        # Repeated sync of the same attempt does not re-report unchanged job_id.
        ids2: set[int] = set()
        await sync_run_failure_records(
            db,  # type: ignore[arg-type]
            run1,
            [failed_job, cancelled_job],
            track_failures=True,
            repository="vllm-project/vllm-ascend",
            materialized_job_ids=ids2,
        )
        await db.commit()
        assert ids2 == set()

        # Attempt 2: both the previously failed job and previously cancelled job fail with new job_ids.
        ts2 = datetime(2026, 12, 24, 0, 35, 0)
        run2 = CIResult(
            workflow_name="Nightly-A5",
            run_id=51401402293,
            run_number=200,
            status="completed",
            conclusion="failure",
            event="schedule",
            branch="main",
            hardware="A5",
            started_at=ts1,
            completed_at=ts2,
            data=json.dumps({"run_attempt": 2, "head_branch": "main"}),
        )
        rerun_failed_a = CIJob(
            run_id=51401402293,
            job_id=159067488106,
            workflow_name="Nightly-A5",
            job_name=failed_job.job_name,
            status="completed",
            conclusion="failure",
            started_at=ts2,
            completed_at=ts2,
            duration_seconds=300,
            hardware="A5",
            data=json.dumps({"run_attempt": 2, "head_branch": "main"}),
        )
        rerun_failed_b = CIJob(
            run_id=51401402293,
            job_id=159067488267,
            workflow_name="Nightly-A5",
            job_name=cancelled_job.job_name,
            status="completed",
            conclusion="failure",
            started_at=ts2,
            completed_at=ts2,
            duration_seconds=300,
            hardware="A5",
            data=json.dumps({"run_attempt": 2, "head_branch": "main"}),
        )
        ids3: set[int] = set()
        await sync_run_failure_records(
            db,  # type: ignore[arg-type]
            run2,
            [failed_job, cancelled_job, rerun_failed_a, rerun_failed_b],
            track_failures=True,
            repository="vllm-project/vllm-ascend",
            materialized_job_ids=ids3,
        )
        await db.commit()
        assert ids3 == {159067488106, 159067488267}
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_auto_failure_analysis_skips_records_marked_rerun_succeeded(monkeypatch):
    from datetime import date

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from infrastructure.persistence.models import (
        CIJob,
        CIResult,
        DailyFailureRecord,
        JobFailureAnalysis,
        WorkflowConfig,
    )

    engine = create_engine("sqlite:///:memory:")
    for tbl in (
        WorkflowConfig.__table__,
        CIResult.__table__,
        CIJob.__table__,
        DailyFailureRecord.__table__,
        JobFailureAnalysis.__table__,
    ):
        tbl.create(engine)
    sync_session = sessionmaker(bind=engine)()

    class _AsyncSessionAdapter:
        def __init__(self, inner):
            self._inner = inner

        async def execute(self, stmt, params=None):
            if "collection_tasks" in str(stmt):
                return _Result([])
            return self._inner.execute(stmt, params or {})

        async def close(self):
            self._inner.close()

    db = _AsyncSessionAdapter(sync_session)
    try:
        enabled_at = datetime(2026, 12, 23, 2, 0, 0)
        ts = datetime(2026, 12, 24, 1, 0, 0)
        sync_session.add(
            WorkflowConfig(
                workflow_name="Nightly-A5",
                workflow_file="nightly_a5.yaml",
                hardware="A5",
                enabled=True,
                auto_failure_analysis_enabled=True,
            )
        )
        sync_session.add(
            CIResult(
                workflow_name="Nightly-A5",
                run_id=51401402293,
                run_number=201,
                status="completed",
                conclusion="failure",
                event="schedule",
                branch="main",
                hardware="A5",
                started_at=ts,
                completed_at=ts,
            )
        )
        cases = [
            (1001, "case-no-notes", None),
            (1002, "case-other-notes", "环境抖动已触发重跑"),
            (1003, "case-rerun-ok", "重跑成功"),
            (1004, "case-manual-plus-rerun-ok", "环境抖动已触发重跑；重跑成功"),
        ]
        for jid, name, notes in cases:
            sync_session.add(
                CIJob(
                    run_id=51401402293,
                    job_id=jid,
                    workflow_name="Nightly-A5",
                    job_name=name,
                    status="completed",
                    conclusion="failure",
                    started_at=ts,
                    completed_at=ts,
                    hardware="A5",
                )
            )
            sync_session.add(
                DailyFailureRecord(
                    report_date=date(2026, 12, 24),
                    source_branch="main",
                    workflow_name="Nightly-A5",
                    job_name=name,
                    run_id=51401402293,
                    job_id=jid,
                    conclusion="failure",
                    started_at=ts,
                    completed_at=ts,
                    hardware="A5",
                    notes=notes,
                )
            )
        sync_session.commit()

        create_task = AsyncMock(return_value=9100)
        monkeypatch.setattr(
            "services.ci_agent_config.get_ci_auto_analysis_state",
            AsyncMock(return_value=(True, enabled_at)),
        )
        monkeypatch.setattr(
            "infrastructure.tasks.task_manager.TaskManager.create_task",
            create_task,
        )

        result = await CollectorRunner(SimpleNamespace())._enqueue_auto_failure_analysis(
            db,  # type: ignore[arg-type]
            {1001, 1002, 1003, 1004},
        )
        assert result == {"selected": 2, "queued": 2, "skipped": 0, "active": 0}
        assert {call.args[2]["job_id"] for call in create_task.await_args_list} == {1001, 1002}
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_report_auto_analyze_missing_skips_rerun_succeeded_notes():
    from reporting.ci_daily_report_builder import CIDailyReportBuilder

    builder = CIDailyReportBuilder(AsyncMock())
    report = {
        "failures": [
            {"job_id": 2001, "conclusion": "failure", "notes": "重跑成功"},
            {"job_id": 2002, "conclusion": "failure", "notes": "环境抖动；重跑成功"},
        ]
    }
    res = await builder.auto_analyze_missing(report)
    assert res == {"triggered": 0, "skipped": 0, "total_failures": 2, "errors": []}
