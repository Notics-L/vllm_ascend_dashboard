"""The homepage must keep missing results distinct from failed and successful runs."""
from datetime import datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from api.v1.ci import get_workflows_latest_results
from api.v1.models import get_models_latest_results
from infrastructure.persistence.models import CIResult, ModelConfig, ModelReport, WorkflowConfig


@pytest.fixture
def overview_db():
    engine = create_engine("sqlite:///:memory:")
    try:
        with engine.begin() as conn:
            for model in (CIResult, WorkflowConfig, ModelConfig, ModelReport):
                model.__table__.create(conn)
        with Session(engine) as db:
            yield db
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_latest_run_includes_active_and_empty_workflows_in_config_order(overview_db):
    now = datetime(2026, 12, 20, 4)
    overview_db.add_all([
        WorkflowConfig(workflow_name="A", workflow_file="a.yml", hardware="A2", display_order=2),
        WorkflowConfig(workflow_name="B", workflow_file="b.yml", hardware="A3", display_order=1),
        WorkflowConfig(workflow_name="C", workflow_file="c.yml", hardware="A5", enabled=False),
        CIResult(workflow_name="A", run_id=1, status="completed", conclusion="success",
                 started_at=now - timedelta(hours=1), completed_at=now),
        CIResult(workflow_name="A", run_id=2, status="completed", conclusion="failure", started_at=now),
        CIResult(workflow_name="A", run_id=3, status="in_progress", started_at=now),
        CIResult(workflow_name="C", run_id=4, status="completed", conclusion="failure", started_at=now),
    ])
    db = AsyncMock()
    db.execute = AsyncMock(side_effect=overview_db.execute)
    rows = await get_workflows_latest_results(db, None)
    db.execute.assert_awaited_once()
    assert [item.workflow_name for item in rows] == ["B", "A"]
    assert rows[0].latest_run is None
    assert rows[1].latest_run.run_id == 3
    assert rows[1].latest_run.status == "in_progress"
    assert rows[1].latest_run.conclusion is None
    assert await get_workflows_latest_results(db, None, hardware="A2") == rows[1:]
    assert await get_workflows_latest_results(db, None, workflow_name="C") == []


@pytest.mark.asyncio
async def test_model_results_preserve_zero_legacy_metrics_and_missing_reports(overview_db):
    now = datetime(2026, 12, 20, 4)
    overview_db.add_all([
        ModelConfig(id=1, model_name="A"),
        ModelConfig(id=2, model_name="B"),
        ModelConfig(id=3, model_name="C"),
        ModelReport(id=1, model_config_id=1, report_json={}, pass_fail="fail", created_at=now),
        ModelReport(id=2, model_config_id=1, report_json={}, pass_fail="pass", created_at=now,
                    metrics_json='{"accuracy": 0, "avg_throughput": "42", "ttft": "NaN"}'),
        ModelReport(id=3, model_config_id=2, pass_fail="fail", created_at=now,
                    report_json={"metrics": {
                        "performance.ttft": 0, "avg_accuracy": 0.95, "accuracy_test.accuracy": 0.9,
                        "short.throughput": 50, "long.throughput": 25,
                    }}),
    ])
    db = AsyncMock()
    db.execute = AsyncMock(side_effect=overview_db.execute)
    first, second, third = await get_models_latest_results(db, None)
    db.execute.assert_awaited_once()
    assert (first.report_id, first.status, first.accuracy, first.throughput) == (2, "success", 0, 42)
    assert first.first_token_latency is None
    assert (second.status, second.accuracy, second.first_token_latency) == ("failure", 0.95, 0)
    assert second.throughput is None
    assert third.report_id is None and third.status is None
