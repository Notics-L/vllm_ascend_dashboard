"""Regression tests for true database-side pagination across all CI endpoints."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime, timedelta

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from tests.mysql_test_db import create_test_engine, reset_tables

from api.v1.ci import list_daily_failures_paginated, list_workflow_status_runs
from failure_analysis.failure_analysis import FailureAnalysisService
from infrastructure.persistence.models import (
    CIJob,
    CIResult,
    DailyFailureRecord,
    JobFailureAnalysis,
    ModelFoMapping,
    NightlyTestCase,
)
from infrastructure.persistence.models.ci_workflow_watch import (
    CIRunInputsCache,
    CIWorkflowWatchConfig,
)
from services.ci_nightly_config import get_nightly_config_cases


@pytest_asyncio.fixture
async def ci_mysql_session():
    engine = create_test_engine()
    tables = [
        CIWorkflowWatchConfig.__table__,
        CIRunInputsCache.__table__,
        CIResult.__table__,
        CIJob.__table__,
        NightlyTestCase.__table__,
        ModelFoMapping.__table__,
        DailyFailureRecord.__table__,
        JobFailureAnalysis.__table__,
    ]
    await reset_tables(engine, tables)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    try:
        async with factory() as session:
            yield session
    finally:
        from infrastructure.clients import github_cache

        github_cache._cache_instances.clear()
        if hasattr(github_cache, "_github_cache"):
            github_cache._github_cache = None
        await engine.dispose()


@pytest.mark.asyncio
async def test_workflow_status_true_pagination_unfiltered_and_filtered(
    ci_mysql_session: AsyncSession,
) -> None:
    base = datetime(2026, 12, 20, 10, 0, 0)
    ci_mysql_session.add(
        CIWorkflowWatchConfig(
            id=1,
            default_repository="vllm-project/vllm-ascend",
            filter_enabled=False,
            rules_json=[],
        )
    )
    for idx in range(5):
        ci_mysql_session.add(
            CIResult(
                workflow_name="Nightly-A3" if idx % 2 == 0 else "PR Check",
                run_id=1000 + idx,
                run_number=idx + 1,
                status="completed",
                conclusion="success" if idx % 2 == 0 else "failure",
                event="schedule" if idx % 2 == 0 else "pull_request",
                branch="main",
                started_at=base + timedelta(minutes=idx),
                data=(
                    ""
                    if idx == 4
                    else json.dumps(
                        {
                            "name": "Nightly-A3" if idx % 2 == 0 else "PR Check (PR) #12",
                            "path": ".github/workflows/nightly.yaml",
                            "head_branch": "main",
                            "event": "schedule" if idx % 2 == 0 else "pull_request",
                        }
                    )
                ),
            )
        )
    await ci_mysql_session.commit()

    page1 = await list_workflow_status_runs(
        db=ci_mysql_session,
        _=None,
        page=1,
        page_size=2,
    )
    assert page1.total == 5
    assert len(page1.items) == 2
    assert [i.run_id for i in page1.items] == [1004, 1003]
    assert page1.stats.success == 3
    assert page1.stats.failure == 2

    filtered = await list_workflow_status_runs(
        db=ci_mysql_session,
        _=None,
        categories="PR",
        page=1,
        page_size=1,
    )
    assert filtered.total == 2
    assert len(filtered.items) == 1
    assert filtered.items[0].run_id == 1003
    assert filtered.stats.failure == 2


@pytest.mark.asyncio
async def test_nightly_config_cases_true_sql_pagination(ci_mysql_session: AsyncSession) -> None:
    ci_mysql_session.add(
        CIWorkflowWatchConfig(
            id=1,
            default_repository="vllm-project/vllm-ascend",
            nightly_sync_branch_patterns="^main$",
            filter_enabled=False,
            rules_json=[],
        )
    )
    ci_mysql_session.add(ModelFoMapping(model_key="deepseek-r1", model_fo="alice"))
    ci_mysql_session.add_all(
        [
            NightlyTestCase(
                source_branch="main",
                hardware="A3",
                section="single_node",
                node_size=1,
                job_name="DeepSeek-R1",
                test_model="DeepSeek-R1.yaml",
                model_fo="",
            ),
            NightlyTestCase(
                source_branch="main",
                hardware="A3",
                section="double_node",
                node_size=2,
                job_name="Qwen3-32B",
                test_model="Qwen3-32B.yaml",
                model_fo="bob",
            ),
            NightlyTestCase(
                source_branch="main",
                hardware="A2",
                section="single_node",
                node_size=1,
                job_name="MiniMax-M3",
                test_model="MiniMax.yaml",
                model_fo="carol",
            ),
        ]
    )
    await ci_mysql_session.commit()

    page1 = await get_nightly_config_cases(ci_mysql_session, branch="main", page=1, page_size=2)
    assert page1["total"] == 3
    assert len(page1["items"]) == 2
    assert set(page1["coverage_options"]) == {"A2单机", "A3单机", "A3双机"}

    by_cov = await get_nightly_config_cases(
        ci_mysql_session, branch="main", coverage="A3双机", page=1, page_size=10
    )
    assert by_cov["total"] == 1
    assert by_cov["items"][0]["name"] == "Qwen3-32B"

    by_fo_kw = await get_nightly_config_cases(
        ci_mysql_session, branch="main", keyword="alice", page=1, page_size=10
    )
    assert by_fo_kw["total"] == 1
    assert by_fo_kw["items"][0]["name"] == "DeepSeek-R1"
    assert by_fo_kw["items"][0]["model_fo"] == "alice"


@pytest.mark.asyncio
async def test_daily_failures_true_sql_pagination_and_filters(
    ci_mysql_session: AsyncSession,
) -> None:
    now = datetime(2026, 12, 20, 8, 0, 0)
    ci_mysql_session.add(ModelFoMapping(model_key="case-alpha", model_fo="fo_alice"))
    ci_mysql_session.add_all(
        [
            DailyFailureRecord(
                report_date=date(2026, 12, 20),
                source_branch="main",
                workflow_name="Nightly-A3",
                job_name="single-node (main, case-alpha)",
                display_name="case-alpha",
                run_id=5001,
                job_id=6001,
                hardware="A3",
                deployment_type="single-node",
                is_ci_issue=False,
                problem_category="代码问题,环境问题",
                owner="owner1",
                started_at=now,
                completed_at=now,
            ),
            DailyFailureRecord(
                report_date=date(2026, 12, 19),
                source_branch="main",
                workflow_name="Nightly-A2",
                job_name="multi-node (main, case-beta, 2)",
                display_name="case-beta",
                run_id=5002,
                job_id=6002,
                hardware="A2",
                deployment_type="multi-node-2",
                is_ci_issue=True,
                problem_category=None,
                owner="owner2",
                started_at=now - timedelta(days=1),
                completed_at=now - timedelta(days=1),
            ),
        ]
    )
    await ci_mysql_session.commit()

    page1 = await list_daily_failures_paginated(
        db=ci_mysql_session,
        start_date=None,
        end_date=None,
        branches=None,
        keyword=None,
        run_id=None,
        hardwares=None,
        model_fos=None,
        owners=None,
        is_ci_issue=None,
        problem_categories=None,
        page=1,
        page_size=1,
    )
    assert page1.total == 2
    assert len(page1.items) == 1
    assert page1.items[0].run_id == 5001
    assert page1.items[0].model_fo == "fo_alice"
    assert set(page1.filter_options.hardwares) == {"A3单机", "A22机"}

    by_cat = await list_daily_failures_paginated(
        db=ci_mysql_session,
        start_date=None,
        end_date=None,
        branches=None,
        keyword=None,
        run_id=None,
        hardwares=None,
        model_fos=["fo_alice"],
        owners=None,
        is_ci_issue="no",
        problem_categories=["环境问题"],
        page=1,
        page_size=10,
    )
    assert by_cat.total == 1
    assert by_cat.items[0].run_id == 5001

    by_unset = await list_daily_failures_paginated(
        db=ci_mysql_session,
        start_date=None,
        end_date=None,
        branches=None,
        keyword=None,
        run_id=None,
        hardwares=None,
        model_fos=None,
        owners=None,
        is_ci_issue="yes",
        problem_categories=["__unset__"],
        page=1,
        page_size=10,
    )
    assert by_unset.total == 1
    assert by_unset.items[0].run_id == 5002

    # Release branches must NOT be hidden when tracked into daily_failure_records,
    # and persisted source_branch ('releases/v0.34.0') takes precedence over sanitized job_name.
    ci_mysql_session.add(
        DailyFailureRecord(
            report_date=date(2026, 12, 22),
            source_branch="releases/v0.34.0",
            workflow_name="Nightly-A3-560T",
            job_name="single-node (releases-v0.34.0, qwen_3_6_27b_w8a8_A3) / qwen_3_6_27b_w8a8_A3",
            display_name="qwen_3_6_27b_w8a8_A3",
            run_id=5003,
            job_id=6003,
            hardware="A3",
            deployment_type="single-node",
            started_at=now,
            completed_at=now,
        )
    )
    await ci_mysql_session.commit()

    by_rel = await list_daily_failures_paginated(
        db=ci_mysql_session,
        start_date=None,
        end_date=None,
        branches=["releases/v0.34.0"],
        keyword=None,
        run_id=None,
        hardwares=None,
        model_fos=None,
        owners=None,
        is_ci_issue=None,
        problem_categories=None,
        page=1,
        page_size=10,
    )
    assert by_rel.total == 1
    assert by_rel.items[0].run_id == 5003
    assert by_rel.items[0].source_branch == "releases/v0.34.0"
    assert "releases/v0.34.0" in by_rel.filter_options.branches


@pytest.mark.asyncio
async def test_failure_analysis_list_true_sql_pagination(ci_mysql_session: AsyncSession) -> None:
    now = datetime.now(UTC).replace(tzinfo=None)
    for idx in range(4):
        ci_mysql_session.add(
            JobFailureAnalysis(
                job_id=9000 + idx,
                run_id=8000 + idx,
                workflow_name="Nightly-A3",
                job_name=f"case-{idx}",
                failure_date=now - timedelta(minutes=idx),
                analysis_status="completed",
                problem_category="代码问题",
            )
        )
    await ci_mysql_session.commit()

    service = FailureAnalysisService()
    res = await service.list_analyses(
        filters={"days_back": 7, "page": 2, "page_size": 2},
        db=ci_mysql_session,
    )
    assert res["total"] == 4
    assert len(res["items"]) == 2
    assert [item.job_id for item in res["items"]] == [9002, 9003]
