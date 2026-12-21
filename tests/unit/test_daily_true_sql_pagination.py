"""Regression tests for true SQL pagination on Daily Pipeline cases, runs, and recipients."""

from __future__ import annotations

from datetime import datetime, timedelta

import pytest
import pytest_asyncio
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from tests.mysql_test_db import create_test_engine, reset_tables

from api.v1.daily_pipeline import (
    list_cases_paginated,
    list_collection_runs_paginated,
    list_notification_recipients_paginated,
)
from daily_pipeline.cases import DailyCaseService
from daily_pipeline.collection import DailyCollectionService
from daily_pipeline.notification_recipients import DailyNotificationRecipientService
from infrastructure.persistence.daily_pipeline_cases import DailyCaseRepository
from infrastructure.persistence.daily_pipeline_collection import DailyCollectionRepository
from infrastructure.persistence.daily_pipeline_notifications import (
    DailyNotificationRecipientRepository,
)
from infrastructure.persistence.models import (
    DailyPipelineCollectionNode,
    DailyPipelineCollectionRun,
    DailyPipelineConfig,
    DailyPipelineFailure,
    DailyPipelineNotificationRecipient,
    DailyPipelineTestCase,
    DailyPipelineTriggerHistory,
)
from infrastructure.persistence.models.daily_pipeline_case_recommendation import (
    DailyCaseRecommendationBatch,
    DailyScheduledDispatch,
)


@pytest_asyncio.fixture
async def daily_mysql_session():
    engine = create_test_engine()
    tables = [
        DailyPipelineConfig.__table__,
        DailyPipelineTestCase.__table__,
        DailyCaseRecommendationBatch.__table__,
        DailyScheduledDispatch.__table__,
        DailyPipelineTriggerHistory.__table__,
        DailyPipelineCollectionRun.__table__,
        DailyPipelineCollectionNode.__table__,
        DailyPipelineFailure.__table__,
        DailyPipelineNotificationRecipient.__table__,
    ]
    await reset_tables(engine, tables)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    try:
        async with factory() as session:
            yield session
    finally:
        await engine.dispose()


def _capture_sql(session: AsyncSession) -> tuple[list[str], object]:
    statements: list[str] = []

    def _on_before_execute(conn, cursor, statement, parameters, context, executemany):
        del conn, cursor, parameters, context, executemany
        statements.append(statement)

    event.listen(session.bind.sync_engine, "before_cursor_execute", _on_before_execute)
    return statements, _on_before_execute


@pytest.mark.asyncio
async def test_daily_cases_true_sql_pagination(daily_mysql_session: AsyncSession) -> None:
    daily_mysql_session.add(
        DailyPipelineConfig(config_key="repository", config_value="vllm-project/vllm-ascend")
    )
    daily_mysql_session.add_all(
        [
            DailyPipelineTestCase(
                name="DeepSeek_R1_Case",
                hardware="a3",
                source_branch="main",
                test_type="single_node",
                tags=["核心", "vllm"],
                enabled=True,
                auto_disabled=False,
                is_daily=True,
            ),
            DailyPipelineTestCase(
                name="Qwen3_32B_Case",
                hardware="a2",
                source_branch="main",
                test_type="multi_node",
                tags=["vllm_extra"],
                enabled=True,
                auto_disabled=True,
                is_daily=True,
            ),
            DailyPipelineTestCase(
                name="MiniMax_M3_Case",
                hardware="a3-560t",
                source_branch="main",
                test_type="accuracy",
                tags=["精度", "核心"],
                enabled=False,
                auto_disabled=False,
                is_daily=True,
            ),
            DailyPipelineTestCase(
                name="Nightly_Only_Case",
                hardware="a5",
                source_branch="main",
                test_type="multi_card",
                tags=["nightly"],
                enabled=True,
                auto_disabled=False,
                is_daily=False,
            ),
        ]
    )
    run = DailyPipelineCollectionRun(
        run_id=9001,
        repository="vllm-project/vllm-ascend",
        workflow="schedule_daily_test.yaml",
        result="failure",
    )
    daily_mysql_session.add(run)
    await daily_mysql_session.flush()
    node = DailyPipelineCollectionNode(
        run_id=9001,
        node_type="test_job",
        source_id=101,
        name="DeepSeek_R1_Case",
        result="failure",
        case_type="Daily",
        hardware="A3",
    )
    daily_mysql_session.add(node)
    await daily_mysql_session.flush()
    failure = DailyPipelineFailure(
        node_id=node.id,
        processing_status="running",
        discovered_at=datetime(2026, 12, 20, 10, 0, 0),
    )
    daily_mysql_session.add(failure)
    await daily_mysql_session.commit()

    service = DailyCaseService(DailyCaseRepository(daily_mysql_session))
    statements, listener = _capture_sql(daily_mysql_session)
    try:
        page1 = await list_cases_paginated(
            user=None, service=service, is_daily=True, page=1, page_size=2
        )
    finally:
        event.remove(daily_mysql_session.bind.sync_engine, "before_cursor_execute", listener)

    assert page1["total"] == 3
    assert [item["name"] for item in page1["items"]] == ["DeepSeek_R1_Case", "MiniMax_M3_Case"]
    assert page1["items"][0]["processingFailureId"] == str(failure.id)
    assert page1["items"][1]["processingFailureId"] is None
    assert page1["filterOptions"] == {
        "hardware": ["A2", "A3", "A3-560T"],
        "testType": ["单节点", "多节点", "精度"],
        "tags": ["vllm", "vllm_extra", "核心", "精度"],
        "status": ["启用", "禁用"],
    }
    assert any("LIMIT" in sql.upper() for sql in statements)

    tag_filtered = await list_cases_paginated(
        user=None, service=service, is_daily=True, tags=["vllm"], page=1, page_size=10
    )
    assert tag_filtered["total"] == 1
    assert [item["name"] for item in tag_filtered["items"]] == ["DeepSeek_R1_Case"]

    name_filtered = await list_cases_paginated(
        user=None,
        service=service,
        is_daily=True,
        name="qwen3_32b",
        status=["禁用"],
        hardware=["A2"],
        test_type=["多节点"],
        page=1,
        page_size=10,
    )
    assert name_filtered["total"] == 1
    assert name_filtered["items"][0]["name"] == "Qwen3_32B_Case"
    assert name_filtered["items"][0]["status"] == "禁用"


@pytest.mark.asyncio
async def test_daily_collection_runs_true_sql_pagination(daily_mysql_session: AsyncSession) -> None:
    base = datetime(2026, 12, 20, 1, 0, 0)
    daily_mysql_session.add_all(
        [
            DailyPipelineTriggerHistory(
                repository="vllm-project/vllm-ascend",
                source_branch="main",
                workflow="schedule_daily_test.yaml",
                run_id=2001,
                triggered_at=base,
                event="定时触发",
                result="触发成功",
                daily_cases=[],
            ),
            DailyPipelineTriggerHistory(
                repository="vllm-project/vllm-ascend",
                source_branch="main",
                workflow="schedule_daily_test.yaml",
                run_id=2003,
                triggered_at=base + timedelta(hours=2),
                event="手动触发",
                result="触发成功",
                daily_cases=[],
            ),
        ]
    )
    daily_mysql_session.add_all(
        [
            DailyPipelineCollectionRun(
                run_id=2001,
                repository="vllm-project/vllm-ascend",
                workflow="schedule_daily_test.yaml",
                result="success",
                started_at=base,
            ),
            DailyPipelineCollectionRun(
                run_id=2002,
                repository="vllm-project/vllm-ascend",
                workflow="schedule_daily_test.yaml",
                result="failure",
                started_at=base + timedelta(hours=1),
            ),
            DailyPipelineCollectionRun(
                run_id=2003,
                repository="vllm-project/vllm-ascend",
                workflow="schedule_daily_test.yaml",
                result="success",
                started_at=base + timedelta(hours=2),
            ),
            DailyPipelineCollectionRun(
                run_id=2004,
                repository="vllm-project/vllm-ascend",
                workflow="schedule_daily_test.yaml",
                result="custom_weird_state",
                started_at=base + timedelta(hours=3),
            ),
            DailyPipelineCollectionRun(
                run_id=2005,
                repository="vllm-project/vllm-ascend",
                workflow="schedule_daily_test.yaml",
                result="success",
                started_at=base + timedelta(hours=4),
                deleted_at=base + timedelta(hours=5),
            ),
        ]
    )
    await daily_mysql_session.commit()

    service = DailyCollectionService(DailyCollectionRepository(daily_mysql_session))
    statements, listener = _capture_sql(daily_mysql_session)
    try:
        page1 = await list_collection_runs_paginated(
            user=None, service=service, page=1, page_size=2
        )
    finally:
        event.remove(daily_mysql_session.bind.sync_engine, "before_cursor_execute", listener)

    assert page1["total"] == 4
    assert [item["runId"] for item in page1["items"]] == [2004, 2003]
    assert page1["items"][0]["result"] == "未获取"
    assert page1["items"][1]["triggerHistoryId"] is not None
    assert any("LIMIT" in sql.upper() for sql in statements)

    success_only = await list_collection_runs_paginated(
        user=None, service=service, results=["成功"], page=1, page_size=1
    )
    assert success_only["total"] == 2
    assert [item["runId"] for item in success_only["items"]] == [2003]

    unknown_only = await list_collection_runs_paginated(
        user=None, service=service, results=["未获取"], page=1, page_size=10
    )
    assert unknown_only["total"] == 1
    assert [item["runId"] for item in unknown_only["items"]] == [2004]


@pytest.mark.asyncio
async def test_daily_notification_recipients_true_sql_pagination(
    daily_mysql_session: AsyncSession,
) -> None:
    daily_mysql_session.add_all(
        [
            DailyPipelineNotificationRecipient(github_name="alice", name="张三", account="enc1"),
            DailyPipelineNotificationRecipient(github_name="bob", name="李四", account="enc2"),
            DailyPipelineNotificationRecipient(github_name="charlie", name="张三", account="enc3"),
        ]
    )
    await daily_mysql_session.commit()

    service = DailyNotificationRecipientService(
        DailyNotificationRecipientRepository(daily_mysql_session)
    )
    statements, listener = _capture_sql(daily_mysql_session)
    try:
        page1 = await list_notification_recipients_paginated(
            user=None, service=service, page=1, page_size=2
        )
    finally:
        event.remove(daily_mysql_session.bind.sync_engine, "before_cursor_execute", listener)

    assert page1["total"] == 3
    assert [item["githubName"] for item in page1["items"]] == ["alice", "bob"]
    assert page1["filterOptions"] == {
        "githubName": ["alice", "bob", "charlie"],
        "name": ["张三", "李四"],
    }
    assert any("LIMIT" in sql.upper() for sql in statements)

    filtered = await list_notification_recipients_paginated(
        user=None, service=service, name=["张三"], page=1, page_size=1
    )
    assert filtered["total"] == 2
    assert [item["githubName"] for item in filtered["items"]] == ["alice"]
