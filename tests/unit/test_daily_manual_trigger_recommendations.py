from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from api.v1 import daily_pipeline as api_module
from daily_pipeline import dispatch
from infrastructure.clients.daily_pipeline_config import DAILY_WORKFLOW
from infrastructure.core.github_credentials import GitHubCredential
from infrastructure.persistence import daily_pipeline_case_recommendation as persistence
from infrastructure.persistence.models import (
    DailyCaseRecommendationBatch,
    DailyPipelineTriggerHistory,
    DailyScheduledDispatch,
)


def _case_row(
    name: str,
    *,
    hardware: str = "a3",
    is_daily: bool = False,
    enabled: bool = True,
    is_agent_recommended: bool = False,
    source_branch: str = "main",
):
    return SimpleNamespace(
        name=name,
        hardware=hardware,
        test_type="single_node",
        tags=["nightly"],
        enabled=enabled,
        auto_disabled=False,
        manual_enabled_at=None,
        source_branch=source_branch,
        is_daily=is_daily,
        is_agent_recommended=is_agent_recommended,
        success_count=0,
        failure_count=0,
    )


def _setup_manual_dispatch(monkeypatch, *, batch, active_dispatch=None, live_recommended=None, run_id=9876):
    added = []
    db = SimpleNamespace(
        add=MagicMock(side_effect=added.append),
        execute=AsyncMock(),
        commit=AsyncMock(),
        rollback=AsyncMock(),
        get=AsyncMock(return_value=batch),
        info={},
    )
    history = SimpleNamespace(id=55, triggered_at=datetime(2026, 12, 29, 9, 0, 0))
    save_history = AsyncMock(return_value=history)
    save_collection = AsyncMock()
    register_collection = AsyncMock()
    initialize = AsyncMock()
    dispatched_inputs = {}

    async def fake_dispatch(_repo, _branch, _cred, inputs):
        dispatched_inputs.update(inputs)
        if isinstance(run_id, Exception):
            raise run_id
        return run_id

    all_rows = [
        _case_row("fixed_case", is_daily=True),
        _case_row("rec_case", is_daily=False, is_agent_recommended=True),
        _case_row("removed_rec", is_daily=False, is_agent_recommended=False),
    ]
    repo = SimpleNamespace(
        visible_recommendation=AsyncMock(return_value=(True, active_dispatch, batch)),
        recommended_cases=AsyncMock(
            return_value=[{"name": "rec_case", "hardware": "A3"}] if live_recommended is None else live_recommended
        ),
        list_cases=AsyncMock(
            side_effect=lambda *, is_daily=None: [r for r in all_rows if r.is_daily == is_daily]
            if is_daily is not None
            else all_rows
        ),
        selection_limits=AsyncMock(return_value={}),
        lock_recommendation_state=AsyncMock(),
        clear_recommendations=AsyncMock(),
    )
    settings = {"repository": "example/project", "source_branch": "main", "github_token": "test-token"}
    monkeypatch.setattr(dispatch, "read_settings", AsyncMock(return_value=settings))
    monkeypatch.setattr(dispatch, "daily_github_credential", lambda _: GitHubCredential("daily", "test-token"))
    monkeypatch.setattr(dispatch, "DailyCaseRepository", Mock(return_value=repo))
    monkeypatch.setattr(dispatch, "active_daily_failure_times", AsyncMock(return_value={}))
    monkeypatch.setattr(dispatch, "daily_dispatch_inputs", lambda _s, _b, cases: cases)
    monkeypatch.setattr(dispatch, "dispatch_daily_workflow", AsyncMock(side_effect=fake_dispatch))
    monkeypatch.setattr(dispatch, "DailyTriggerHistoryRepository", Mock(return_value=SimpleNamespace(
        add_history=save_history,
    )))
    monkeypatch.setattr(dispatch, "DailyCollectionRepository", Mock(return_value=SimpleNamespace(
        ensure_root=save_collection,
    )))
    monkeypatch.setattr(dispatch, "start_collection", register_collection)
    monkeypatch.setattr(dispatch, "begin_recommendation_round", initialize)
    monkeypatch.setattr(dispatch, "history_detail", Mock(return_value={"id": "55", "result": "触发成功"}))
    return SimpleNamespace(
        db=db,
        added=added,
        repo=repo,
        save_history=save_history,
        dispatched_inputs=dispatched_inputs,
        initialize=initialize,
    )


@pytest.mark.asyncio
async def test_manual_trigger_consumes_recommended_cases_when_enabled(monkeypatch):
    batch = SimpleNamespace(
        id=42,
        repository="example/project",
        branch="main",
        status="completed",
        candidates=[
            {"caseId": "a3:rec_case", "prNumbers": [101, 101], "reason": "touched a3 path"},
            {"caseId": "a3:removed_rec", "prNumbers": [102], "reason": "removed by admin"},
        ],
    )
    ctx = _setup_manual_dispatch(monkeypatch, batch=batch)

    await dispatch.trigger_daily_pipeline(
        ctx.db,
        event="手动触发",
        include_in_recommendation=False,
        consume_recommended_cases=True,
    )

    assert ctx.dispatched_inputs["a3"] == ["fixed_case", "rec_case"]
    snapshots = ctx.save_history.await_args.kwargs["daily_cases"]
    by_id = {item["id"]: item for item in snapshots}
    assert set(by_id) == {"a3:fixed_case", "a3:rec_case"}
    assert "selectionSource" not in by_id["a3:fixed_case"]
    assert by_id["a3:rec_case"]["selectionSource"] == "agent"
    assert by_id["a3:rec_case"]["recommendedPrNumbers"] == [101]
    assert by_id["a3:rec_case"]["recommendationReason"] == "touched a3 path"

    logs = ctx.save_history.await_args.kwargs["logs"]
    assert any("手动消费推荐批次 42，推荐用例 1 条" in entry["message"] for entry in logs)

    ctx.repo.lock_recommendation_state.assert_awaited_once()
    ctx.repo.clear_recommendations.assert_awaited_once_with("main")
    assert len(ctx.added) == 1
    consumed_record = ctx.added[0]
    assert isinstance(consumed_record, DailyScheduledDispatch)
    assert consumed_record.status == "completed"
    assert consumed_record.batch_id == 42
    assert consumed_record.history_id == 55
    assert consumed_record.cron == ""
    assert not (consumed_record.scheduled_at.second == 0 and consumed_record.scheduled_at.microsecond == 0)
    ctx.initialize.assert_not_awaited()


@pytest.mark.asyncio
async def test_manual_trigger_skips_recommended_cases_when_consume_disabled(monkeypatch):
    batch = SimpleNamespace(
        id=42,
        repository="example/project",
        branch="main",
        status="completed",
        candidates=[{"caseId": "a3:rec_case", "prNumbers": [101], "reason": "touched a3 path"}],
    )
    ctx = _setup_manual_dispatch(monkeypatch, batch=batch)

    await dispatch.trigger_daily_pipeline(
        ctx.db,
        event="手动触发",
        include_in_recommendation=False,
        consume_recommended_cases=False,
    )

    assert ctx.dispatched_inputs["a3"] == ["fixed_case"]
    ctx.repo.visible_recommendation.assert_not_awaited()
    ctx.repo.clear_recommendations.assert_not_awaited()
    assert ctx.added == []


@pytest.mark.asyncio
async def test_manual_trigger_does_not_consume_when_dispatch_fails(monkeypatch):
    batch = SimpleNamespace(
        id=42,
        repository="example/project",
        branch="main",
        status="completed",
        candidates=[{"caseId": "a3:rec_case", "prNumbers": [101], "reason": "touched a3 path"}],
    )
    ctx = _setup_manual_dispatch(monkeypatch, batch=batch, run_id=ValueError("GitHub unavailable"))

    await dispatch.trigger_daily_pipeline(
        ctx.db,
        event="手动触发",
        include_in_recommendation=False,
        consume_recommended_cases=True,
    )

    assert ctx.save_history.await_args.kwargs["result"] == "触发失败"
    ctx.repo.clear_recommendations.assert_not_awaited()
    assert ctx.added == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("active_dispatch", "status", "expected_msg"),
    [
        (SimpleNamespace(id=9), "completed", "已锁定本轮推荐批次"),
        (None, "queued", "正在分析中"),
        (None, "running", "正在分析中"),
    ],
)
async def test_manual_trigger_rejects_consume_when_locked_or_analyzing(
    monkeypatch, active_dispatch, status, expected_msg,
):
    batch = SimpleNamespace(id=42, repository="example/project", branch="main", status=status, candidates=None)
    ctx = _setup_manual_dispatch(monkeypatch, batch=batch, active_dispatch=active_dispatch)

    with pytest.raises(ValueError, match=expected_msg):
        await dispatch.trigger_daily_pipeline(
            ctx.db,
            event="手动触发",
            include_in_recommendation=True,
            consume_recommended_cases=True,
        )


@pytest.mark.asyncio
async def test_window_start_for_preserves_unconsumed_batch_and_advances_after_manual_consume():
    engine = create_engine("sqlite://")
    DailyPipelineTriggerHistory.__table__.create(engine)
    DailyCaseRecommendationBatch.__table__.create(engine)
    DailyScheduledDispatch.__table__.create(engine)
    t0 = datetime(2026, 12, 28, 4, 0, 0)
    t1 = datetime(2026, 12, 29, 4, 0, 0)
    t2 = datetime(2026, 12, 29, 5, 0, 0)
    t3 = datetime(2026, 12, 29, 6, 0, 0)

    with Session(engine) as session:
        async def scalar(stmt):
            return session.scalar(stmt)

        db = SimpleNamespace(scalar=scalar)
        h1 = DailyPipelineTriggerHistory(
            id=1,
            triggered_at=t0,
            event="手动触发",
            result="触发成功",
            repository="example/project",
            source_branch="main",
            workflow=DAILY_WORKFLOW,
            daily_cases=[],
            run_id=100,
            logs=[],
        )
        session.add(h1)
        session.commit()
        assert await persistence.window_start_for(db, "example/project", "main", t1) == t0

        batch = DailyCaseRecommendationBatch(
            id=10,
            repository="example/project",
            branch="main",
            catalog_path="nightly",
            source_sha="a" * 40,
            window_start=t0,
            scanned_at=t1,
            checked_at=t1,
            pulls=[{"number": 1, "sha": "a" * 40}],
            requested_manually=True,
            status="completed",
            candidates=[{"caseId": "a3:rec_case", "prNumbers": [1], "reason": "r"}],
        )
        session.add(batch)
        # Non-consuming manual trigger adds history without dispatch consumption.
        h2 = DailyPipelineTriggerHistory(
            id=2,
            triggered_at=t2,
            event="手动触发",
            result="触发成功",
            repository="example/project",
            source_branch="main",
            workflow=DAILY_WORKFLOW,
            daily_cases=[],
            run_id=101,
            logs=[],
        )
        session.add(h2)
        session.commit()
        assert await persistence.window_start_for(db, "example/project", "main", t2) == t0

        # Consuming manual trigger records a completed dispatch pointing to the batch.
        h3 = DailyPipelineTriggerHistory(
            id=3,
            triggered_at=t3,
            event="手动触发",
            result="触发成功",
            repository="example/project",
            source_branch="main",
            workflow=DAILY_WORKFLOW,
            daily_cases=[],
            run_id=102,
            logs=[],
        )
        session.add(h3)
        session.flush()
        session.add(DailyScheduledDispatch(
            id=20,
            repository="example/project",
            branch="main",
            cron="",
            scheduled_at=t3.replace(microsecond=1),
            claimed_at=t3.replace(microsecond=1),
            status="completed",
            batch_id=batch.id,
            history_id=h3.id,
        ))
        session.commit()
        assert await persistence.window_start_for(db, "example/project", "main", t3) == t1
        assert len(session.scalars(select(DailyScheduledDispatch)).all()) == 1


@pytest.mark.asyncio
async def test_manual_trigger_endpoint_passes_consume_recommended_cases(monkeypatch):
    captured = {}

    async def fake_trigger(db, **kwargs):
        captured.update(kwargs)
        return {"id": "1", "result": "触发成功"}

    monkeypatch.setattr(api_module, "trigger_daily_pipeline", fake_trigger)
    body = api_module.ManualTriggerInput(includeInRecommendation=False, consumeRecommendedCases=True)
    result = await api_module.manual_trigger(user=SimpleNamespace(id=1), db=SimpleNamespace(), body=body)
    assert result["result"] == "触发成功"
    assert captured == {"include_in_recommendation": False, "consume_recommended_cases": True}
