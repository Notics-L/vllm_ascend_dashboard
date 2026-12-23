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
