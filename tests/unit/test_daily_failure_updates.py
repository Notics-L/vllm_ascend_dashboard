from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException, Request
from fastapi.routing import APIRoute

from api.v1.ci import batch_update_failure_status, router, update_failure_status
from contracts.schemas import DailyFailureBatchUpdateRequest, DailyFailureUpdateRequest


def _request(*, assign: bool = False, update_all: bool = False) -> Request:
    request = Request({"type": "http"})
    grants = {"ci.failure.read", "ci.failure.update", "ci.failure.batch_update"}
    if assign:
        grants.add("ci.failure.assign")
    if update_all:
        grants.add("ci.failure.update_all")
    request.state.grants = frozenset(grants)
    return request


def _record(record_id: int, owner: str | None):
    return SimpleNamespace(
        id=record_id,
        job_id=record_id + 1000,
        run_id=record_id + 2000,
        workflow_name="Nightly-A3",
        job_name=f"job-{record_id}",
        conclusion="failure",
        started_at=None,
        completed_at=None,
        duration_seconds=None,
        hardware="A3",
        owner=owner,
        display_name=None,
        test_model=None,
        model_fo=None,
        deployment_type=None,
        processing_time=None,
        closure_time=None,
        processing_status="未处理",
        problem_category=None,
        related_pr=None,
        notes=None,
        updated_by=None,
        status_updated_at=None,
        github_job_url=None,
    )


@pytest.mark.parametrize(
    "path",
    ["/daily-failures/batch-status", "/daily-failures/batch-analyze"],
)
def test_batch_ids_are_declared_as_query_parameters(path: str):
    route = next(route for route in router.routes if isinstance(route, APIRoute) and route.path == path)

    query_names = {parameter.name for parameter in route.dependant.query_params}
    body_names = {parameter.name for parameter in route.dependant.body_params}
    assert "ids" in query_names
    assert "ids" not in body_names


@pytest.mark.asyncio
@pytest.mark.parametrize("owner", ["bob", None])
async def test_update_all_allows_single_edit_without_reassignment_until_revoked(owner):
    record = _record(1, owner)
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: record)
    user = SimpleNamespace(username="alice", role="user")
    request = _request(update_all=True)

    for new_owner in ("alice", None):
        with pytest.raises(HTTPException) as denied:
            await update_failure_status(
                record.id, DailyFailureUpdateRequest(owner=new_owner, notes="blocked"), request, user, db,
            )
        assert denied.value.status_code == 403
        assert record.owner == owner and record.notes is None
        db.commit.assert_not_awaited()

    response = await update_failure_status(
        record.id, DailyFailureUpdateRequest(processing_status="处理中", notes="investigating"), request, user, db,
    )
    assert response.owner == owner
    assert response.processing_status == "处理中" and response.notes == "investigating"
    assert response.updated_by == "alice" and response.status_updated_at is not None

    with pytest.raises(HTTPException) as denied:
        await update_failure_status(record.id, DailyFailureUpdateRequest(notes="blocked"), _request(), user, db)
    assert denied.value.status_code == 403
    assert record.notes == "investigating"
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_owner_can_still_edit_without_update_all():
    record = _record(1, "alice")
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: record)
    user = SimpleNamespace(username="alice", role="user")

    await update_failure_status(record.id, DailyFailureUpdateRequest(notes="changed"), _request(), user, db)
    assert record.notes == "changed"
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("update_all", [False, True])
async def test_delegation_does_not_allow_transfer_or_partial_update(update_all):
    records = [_record(1, "alice"), _record(2, "bob")]
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(
        scalars=lambda: SimpleNamespace(all=lambda: records),
        scalar_one_or_none=lambda: records[0],
    )
    user = SimpleNamespace(username="alice", role="user")
    with pytest.raises(HTTPException) as denied:
        await batch_update_failure_status(
            ids=[1, 2], update=DailyFailureBatchUpdateRequest(notes="changed"), current_user=user, db=db,
            request=_request(update_all=update_all),
        )
    assert denied.value.status_code == 403
    assert all(record.notes is None for record in records)
    with pytest.raises(HTTPException) as denied:
        await update_failure_status(
            record_id=1, update=DailyFailureUpdateRequest(owner=None), current_user=user, db=db,
            request=_request(update_all=update_all),
        )
    assert denied.value.status_code == 403
    assert records[0].owner == "alice"
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [False, True])
async def test_admin_without_assignment_can_update_notes_but_not_change_owner(batch):
    record = _record(1, "alice")
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(
        scalars=lambda: SimpleNamespace(all=lambda: [record]),
        scalar_one_or_none=lambda: record,
    )
    user = SimpleNamespace(username="admin", role="admin")

    async def update(**fields):
        if batch:
            return await batch_update_failure_status(
                ids=[1], update=DailyFailureBatchUpdateRequest(**fields), current_user=user, db=db,
                request=_request(),
            )
        return await update_failure_status(
            record_id=1, update=DailyFailureUpdateRequest(**fields), current_user=user, db=db,
            request=_request(),
        )

    for owner in ("bob", None):
        with pytest.raises(HTTPException) as denied:
            await update(owner=owner, notes="must not persist")
        assert denied.value.status_code == 403
        assert record.owner == "alice" and record.notes is None
        db.commit.assert_not_awaited()

    await update(notes="changed")
    assert record.notes == "changed" and record.owner == "alice"
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_single_update_persists_normalized_owner():
    record = _record(1, None)
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: record)

    response = await update_failure_status(
        record_id=record.id,
        update=DailyFailureUpdateRequest(processing_status="处理中", owner="  alice  "),
        request=_request(assign=True),
        current_user=SimpleNamespace(username="admin", role="admin"),
        db=db,
    )

    assert record.owner == "alice"
    assert response.owner == "alice"
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_batch_update_persists_owner_for_every_selected_record():
    records = [_record(1, None), _record(2, "old-owner")]
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(
        scalars=lambda: SimpleNamespace(all=lambda: records),
    )

    response = await batch_update_failure_status(
        ids=[record.id for record in records],
        update=DailyFailureBatchUpdateRequest(owner="  bob  "),
        request=_request(assign=True),
        current_user=SimpleNamespace(username="admin", role="admin"),
        db=db,
    )

    assert [record.owner for record in records] == ["bob", "bob"]
    assert response["count"] == 2
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_batch_update_can_explicitly_clear_owner():
    record = _record(1, "alice")
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(
        scalars=lambda: SimpleNamespace(all=lambda: [record]),
    )

    await batch_update_failure_status(
        ids=[record.id],
        update=DailyFailureBatchUpdateRequest(owner=None),
        request=_request(assign=True),
        current_user=SimpleNamespace(username="admin", role="admin"),
        db=db,
    )

    assert record.owner is None


@pytest.mark.asyncio
async def test_resolve_run_created_at_prefers_immutable_github_created_at_over_rerun_started_at():
    from datetime import datetime

    from api.v1.ci import _resolve_run_created_at_map, _serialize_daily_failure_job

    rerun_rec = _record(1, None)
    rerun_rec.run_id = 50892209650
    fallback_rec = _record(2, None)
    fallback_rec.run_id = 50892209651

    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(
        all=lambda: [
            (
                50892209650,
                '{"created_at": "2026-12-21T20:30:08Z", "run_started_at": "2026-12-22T06:34:50Z", "run_attempt": 4}',
                datetime(2026, 12, 22, 6, 34, 50),
            ),
            (
                50892209651,
                "{}",
                datetime(2026, 12, 22, 1, 15, 0),
            ),
        ]
    )

    created_map = await _resolve_run_created_at_map(db, [rerun_rec, fallback_rec])  # type: ignore[arg-type]
    assert created_map[50892209650] == datetime(2026, 12, 21, 20, 30, 8)
    assert created_map[50892209651] == datetime(2026, 12, 22, 1, 15, 0)

    serialized = _serialize_daily_failure_job(rerun_rec, {}, {}, created_map)  # type: ignore[arg-type]
    assert serialized.run_created_at == datetime(2026, 12, 21, 20, 30, 8)


@pytest.mark.asyncio
async def test_single_update_persists_tracking_fields_and_syncs_fixed_pr_with_related_pr():
    record = _record(1, "alice")
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: record)
    user = SimpleNamespace(username="alice", role="user")

    full_pr_url = "https://github.com/vllm-project/vllm-ascend/pull/29100"
    response = await update_failure_status(
        record_id=record.id,
        update=DailyFailureUpdateRequest(
            problem_description="  A2 精度校验超时  ",
            dts_ticket="  DTS202612290001  ",
            introduced_pr="  #29067  ",
            fixed_pr=full_pr_url,
            problem_category="代码问题，环境问题",
        ),
        request=_request(),
        current_user=user,
        db=db,
    )

    assert record.problem_description == "A2 精度校验超时"
    assert record.dts_ticket == "DTS202612290001"
    assert record.introduced_pr == "#29067"
    assert record.fixed_pr == full_pr_url
    assert record.related_pr == "29100"
    assert record.problem_category == "代码问题,环境问题"
    assert response.problem_description == "A2 精度校验超时"
    assert response.dts_ticket == "DTS202612290001"
    assert response.introduced_pr == "#29067"
    assert response.fixed_pr == full_pr_url
    assert response.related_pr == "29100"
    assert response.problem_category == "代码问题,环境问题"


@pytest.mark.asyncio
async def test_clearing_fixed_pr_also_clears_legacy_related_pr():
    record = _record(1, "alice")
    record.related_pr = "1234"
    record.fixed_pr = None
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: record)
    user = SimpleNamespace(username="alice", role="user")

    response = await update_failure_status(
        record_id=record.id,
        update=DailyFailureUpdateRequest(fixed_pr=None),
        request=_request(),
        current_user=user,
        db=db,
    )

    assert record.fixed_pr is None
    assert record.related_pr is None
    assert response.fixed_pr is None
    assert response.related_pr is None


@pytest.mark.asyncio
async def test_batch_update_persists_and_clears_tracking_fields_and_problem_category():
    records = [_record(1, "alice"), _record(2, "alice")]
    records[0].problem_category = "环境问题"
    records[0].dts_ticket = "DTS-OLD"
    records[0].related_pr = "999"
    db = AsyncMock()
    db.execute.return_value = SimpleNamespace(
        scalars=lambda: SimpleNamespace(all=lambda: records),
    )
    user = SimpleNamespace(username="admin", role="admin")

    await batch_update_failure_status(
        ids=[1, 2],
        update=DailyFailureBatchUpdateRequest(
            problem_description="批量问题描述",
            dts_ticket="DTS202612290002",
            introduced_pr="29067",
            fixed_pr="29101",
            problem_category="代码问题,版本配套问题",
        ),
        request=_request(),
        current_user=user,
        db=db,
    )
    for rec in records:
        assert rec.problem_description == "批量问题描述"
        assert rec.dts_ticket == "DTS202612290002"
        assert rec.introduced_pr == "29067"
        assert rec.fixed_pr == "29101"
        assert rec.related_pr == "29101"
        assert rec.problem_category == "代码问题,版本配套问题"

    await batch_update_failure_status(
        ids=[1, 2],
        update=DailyFailureBatchUpdateRequest(
            problem_description=None,
            dts_ticket="",
            introduced_pr=None,
            fixed_pr=None,
            problem_category=None,
        ),
        request=_request(),
        current_user=user,
        db=db,
    )
    for rec in records:
        assert rec.problem_description is None
        assert rec.dts_ticket is None
        assert rec.introduced_pr is None
        assert rec.fixed_pr is None
        assert rec.related_pr is None
        assert rec.problem_category is None


@pytest.mark.asyncio
async def test_sqlite_roundtrip_persists_tracking_fields_and_keyword_search():
    from datetime import date

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from api.v1.ci import list_daily_failures_paginated
    from infrastructure.persistence.models import (
        CIResult,
        DailyFailureRecord,
        ModelFoMapping,
        NightlyTestCase,
    )

    class _AsyncSessionAdapter:
        def __init__(self, sync_session):
            self._session = sync_session

        def add(self, obj) -> None:
            self._session.add(obj)

        async def execute(self, stmt, *args, **kwargs):
            return self._session.execute(stmt, *args, **kwargs)

        async def commit(self) -> None:
            self._session.commit()

        async def refresh(self, obj) -> None:
            self._session.refresh(obj)

        async def close(self) -> None:
            self._session.close()

    engine = create_engine("sqlite:///:memory:", future=True)
    for table in (
        CIResult.__table__,
        DailyFailureRecord.__table__,
        NightlyTestCase.__table__,
        ModelFoMapping.__table__,
    ):
        table.create(engine)

    session_factory = sessionmaker(bind=engine, future=True)
    try:
        seed_sync = session_factory()
        try:
            rec = DailyFailureRecord(
                report_date=date(2026, 12, 29),
                source_branch="main",
                workflow_name="Nightly-A3",
                job_name="single-node (main, Qwen3-32B)",
                run_id=52347676567,
                job_id=161907909795,
                conclusion="failure",
                hardware="A3",
                owner="alice",
                processing_status="未处理",
            )
            seed_sync.add(rec)
            seed_sync.commit()
            seed_sync.refresh(rec)
            record_id = rec.id
        finally:
            seed_sync.close()

        write_db = _AsyncSessionAdapter(session_factory())
        try:
            updated = await update_failure_status(
                record_id=record_id,
                update=DailyFailureUpdateRequest(
                    problem_category="代码问题,版本配套问题",
                    problem_description="FlashInfer 0.1.0 路径超长导致初始化失败",
                    dts_ticket="DTS202612290088",
                    introduced_pr="29067",
                    fixed_pr="https://github.com/vllm-project/vllm-ascend/pull/29108",
                ),
                request=_request(),
                current_user=SimpleNamespace(username="alice", role="user"),
                db=write_db,  # type: ignore[arg-type]
            )
            assert updated.dts_ticket == "DTS202612290088"
            assert updated.problem_category == "代码问题,版本配套问题"
        finally:
            await write_db.close()

        read_db = _AsyncSessionAdapter(session_factory())
        try:
            page = await list_daily_failures_paginated(
                db=read_db,  # type: ignore[arg-type]
                start_date="2026-12-29",
                end_date="2026-12-29",
                branches=None,
                keyword="DTS202612290088",
                run_id=None,
                hardwares=None,
                model_fos=None,
                owners=None,
                is_ci_issue=None,
                problem_categories=["代码问题"],
                page=1,
                page_size=30,
            )
            assert page.total == 1
            item = page.items[0]
            assert item.problem_category == "代码问题,版本配套问题"
            assert item.problem_description == "FlashInfer 0.1.0 路径超长导致初始化失败"
            assert item.dts_ticket == "DTS202612290088"
            assert item.introduced_pr == "29067"
            assert item.fixed_pr == "https://github.com/vllm-project/vllm-ascend/pull/29108"
            assert item.related_pr == "29108"
        finally:
            await read_db.close()
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_problem_categories_config_crud_and_validation():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from api.v1.ci import (
        DEFAULT_DAILY_FAILURE_PROBLEM_CATEGORIES,
        get_daily_failure_problem_categories,
        update_daily_failure_problem_categories,
    )
    from contracts.schemas import (
        DailyFailureProblemCategoriesUpdateRequest,
        DailyFailureProblemCategoryItem,
    )
    from infrastructure.persistence.models import ProjectDashboardConfig

    class _AsyncSessionAdapter:
        def __init__(self, sync_session):
            self._session = sync_session

        def add(self, obj) -> None:
            self._session.add(obj)

        async def execute(self, stmt, *args, **kwargs):
            return self._session.execute(stmt, *args, **kwargs)

        async def commit(self) -> None:
            self._session.commit()

        async def refresh(self, obj) -> None:
            self._session.refresh(obj)

        async def close(self) -> None:
            self._session.close()

    engine = create_engine("sqlite:///:memory:", future=True)
    ProjectDashboardConfig.__table__.create(engine)
    session_factory = sessionmaker(bind=engine, future=True)
    actor = SimpleNamespace(username="admin", role="super_admin")

    try:
        # 1) Default seed when unconfigured
        db = _AsyncSessionAdapter(session_factory())
        try:
            initial = await get_daily_failure_problem_categories(db=db)  # type: ignore[arg-type]
            assert [i.name for i in initial.items] == [
                item["name"] for item in DEFAULT_DAILY_FAILURE_PROBLEM_CATEGORIES
            ]
            assert all(i.enabled for i in initial.items)
        finally:
            await db.close()

        # 2) Save custom + selectively enabled categories
        db = _AsyncSessionAdapter(session_factory())
        try:
            saved = await update_daily_failure_problem_categories(
                payload=DailyFailureProblemCategoriesUpdateRequest(
                    items=[
                        DailyFailureProblemCategoryItem(name="  算子问题  ", color="green", enabled=True),
                        DailyFailureProblemCategoryItem(name="CANN回退", color="volcano", enabled=True),
                        DailyFailureProblemCategoryItem(name="未能分类", color="default", enabled=False),
                    ]
                ),
                current_user=actor,  # type: ignore[arg-type]
                db=db,  # type: ignore[arg-type]
            )
            assert [(i.name, i.color, i.enabled) for i in saved.items] == [
                ("算子问题", "green", True),
                ("CANN回退", "volcano", True),
                ("未能分类", "default", False),
            ]
        finally:
            await db.close()

        # 3) Reload in a fresh session verifies DB persistence
        db = _AsyncSessionAdapter(session_factory())
        try:
            reloaded = await get_daily_failure_problem_categories(db=db)  # type: ignore[arg-type]
            assert [(i.name, i.color, i.enabled) for i in reloaded.items] == [
                ("算子问题", "green", True),
                ("CANN回退", "volcano", True),
                ("未能分类", "default", False),
            ]
        finally:
            await db.close()

        # 4) Validation rejects duplicates, separators, and reserved sentinel
        db = _AsyncSessionAdapter(session_factory())
        try:
            for bad_items in (
                [
                    DailyFailureProblemCategoryItem(name="重复", color="blue", enabled=True),
                    DailyFailureProblemCategoryItem(name=" 重复 ", color="green", enabled=False),
                ],
                [DailyFailureProblemCategoryItem(name="包含,逗号", color="blue", enabled=True)],
                [DailyFailureProblemCategoryItem(name="__unset__", color="blue", enabled=True)],
            ):
                with pytest.raises(HTTPException) as exc_info:
                    await update_daily_failure_problem_categories(
                        payload=DailyFailureProblemCategoriesUpdateRequest(items=bad_items),
                        current_user=actor,  # type: ignore[arg-type]
                        db=db,  # type: ignore[arg-type]
                    )
                assert exc_info.value.status_code == 400
        finally:
            await db.close()
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_problem_categories_rename_by_stable_id_syncs_existing_records():
    from datetime import date, datetime

    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import sessionmaker

    from api.v1.ci import (
        DAILY_FAILURE_PROBLEM_CATEGORIES_CONFIG_KEY,
        get_daily_failure_problem_categories,
        update_daily_failure_problem_categories,
    )
    from contracts.schemas import (
        DailyFailureProblemCategoriesUpdateRequest,
        DailyFailureProblemCategoryItem,
    )
    from infrastructure.persistence.models import (
        CIAnalysisEvaluation,
        DailyFailureRecord,
        JobFailureAnalysis,
        ProjectDashboardConfig,
    )
    from services.problem_categories import resolve_ai_category_label

    class _AsyncSessionAdapter:
        def __init__(self, sync_session):
            self._session = sync_session

        def add(self, obj) -> None:
            self._session.add(obj)

        def add_all(self, objs) -> None:
            self._session.add_all(objs)

        async def execute(self, stmt, *args, **kwargs):
            return self._session.execute(stmt, *args, **kwargs)

        async def commit(self) -> None:
            self._session.commit()

        async def refresh(self, obj) -> None:
            self._session.refresh(obj)

        async def close(self) -> None:
            self._session.close()

    engine = create_engine("sqlite:///:memory:", future=True)
    ProjectDashboardConfig.__table__.create(engine)
    DailyFailureRecord.__table__.create(engine)
    JobFailureAnalysis.__table__.create(engine)
    CIAnalysisEvaluation.__table__.create(engine)
    session_factory = sessionmaker(bind=engine, future=True)
    actor = SimpleNamespace(username="admin", role="super_admin")

    try:
        # Seed legacy config (without id fields) + historical records + AI analyses + evaluations
        db = _AsyncSessionAdapter(session_factory())
        try:
            db.add(
                ProjectDashboardConfig(
                    config_key=DAILY_FAILURE_PROBLEM_CATEGORIES_CONFIG_KEY,
                    config_value={
                        "items": [
                            {"name": "代码问题", "color": "blue", "enabled": True},
                            {"name": "环境问题", "color": "orange", "enabled": True},
                            {"name": "自定义旧标签", "color": "green", "enabled": True},
                        ]
                    },
                )
            )
            db.add_all(
                [
                    DailyFailureRecord(
                        job_id=1001,
                        run_id=501,
                        workflow_name="Nightly-A3",
                        job_name="case-1",
                        report_date=date(2026, 12, 30),
                        problem_category="环境问题",
                    ),
                    DailyFailureRecord(
                        job_id=1002,
                        run_id=501,
                        workflow_name="Nightly-A3",
                        job_name="case-2",
                        report_date=date(2026, 12, 30),
                        problem_category="代码问题,环境问题,自定义旧标签",
                    ),
                    DailyFailureRecord(
                        job_id=1003,
                        run_id=501,
                        workflow_name="Nightly-A3",
                        job_name="case-3",
                        report_date=date(2026, 12, 30),
                        problem_category="其他独立标签",
                    ),
                    DailyFailureRecord(
                        job_id=1004,
                        run_id=501,
                        workflow_name="Nightly-A3",
                        job_name="case-4",
                        report_date=date(2026, 12, 30),
                        problem_category="环境问题",
                        deleted_at=datetime(2026, 12, 30, 8, 0, 0),
                    ),
                    JobFailureAnalysis(
                        job_id=1001,
                        run_id=501,
                        workflow_name="Nightly-A3",
                        job_name="case-1",
                        failure_date=datetime(2026, 12, 30, 8, 0, 0),
                        problem_category="环境问题",
                        analysis_status="completed",
                        evidence_ledger={"classification": {"category": "environment", "secondary_categories": []}},
                    ),
                    CIAnalysisEvaluation(
                        job_id=1001,
                        run_id=501,
                        workflow_name="Nightly-A3",
                        job_name="case-1",
                        case_name="case-1",
                        failure_date=datetime(2026, 12, 30, 8, 0, 0),
                        problem_category="环境问题",
                        secondary_categories=["代码问题", "环境问题"],
                    ),
                ]
            )
            await db.commit()

            loaded = await get_daily_failure_problem_categories(db=db)  # type: ignore[arg-type]
            assert [i.id for i in loaded.items[:2]] == ["cat_code", "cat_environment"]
            custom_id = loaded.items[2].id
            assert custom_id and custom_id.startswith("cat_")

            # 1) Rename existing tags keeping their IDs + add one brand new tag
            updated = await update_daily_failure_problem_categories(
                payload=DailyFailureProblemCategoriesUpdateRequest(
                    items=[
                        DailyFailureProblemCategoryItem(id="cat_code", name="代码问题", color="blue", enabled=True),
                        DailyFailureProblemCategoryItem(id="cat_environment", name="算力环境问题", color="gold", enabled=True),
                        DailyFailureProblemCategoryItem(id=custom_id, name="自定义新标签", color="green", enabled=True),
                        DailyFailureProblemCategoryItem(name="全新标签", color="cyan", enabled=True),
                    ]
                ),
                current_user=actor,  # type: ignore[arg-type]
                db=db,  # type: ignore[arg-type]
            )
            # 3 daily_failure_records + 1 job_failure_analysis + 1 ci_analysis_evaluations = 5
            assert updated.renamed_records == 5
            assert updated.items[1].id == "cat_environment"
            assert updated.items[1].name == "算力环境问题"
            new_tag_id = updated.items[3].id
            assert new_tag_id and new_tag_id.startswith("cat_")

            rows = {
                r.job_id: r.problem_category
                for r in (await db.execute(select(DailyFailureRecord))).scalars().all()
            }
            assert rows[1001] == "算力环境问题"
            assert rows[1002] == "代码问题,算力环境问题,自定义新标签"
            assert rows[1003] == "其他独立标签"
            assert rows[1004] == "算力环境问题"

            analysis_row = (await db.execute(select(JobFailureAnalysis))).scalar_one()
            assert analysis_row.problem_category == "算力环境问题"

            eval_row = (await db.execute(select(CIAnalysisEvaluation))).scalar_one()
            assert eval_row.problem_category == "算力环境问题"
            assert eval_row.secondary_categories == ["代码问题", "算力环境问题"]

            # Future AI analysis code resolution picks up the live renamed label
            assert await resolve_ai_category_label(db, "environment") == "算力环境问题"  # type: ignore[arg-type]

            # 2) Swap two tag names in a single save (cat_code <-> cat_environment)
            swapped = await update_daily_failure_problem_categories(
                payload=DailyFailureProblemCategoriesUpdateRequest(
                    items=[
                        DailyFailureProblemCategoryItem(id="cat_code", name="算力环境问题", color="blue", enabled=True),
                        DailyFailureProblemCategoryItem(id="cat_environment", name="代码问题", color="gold", enabled=True),
                        DailyFailureProblemCategoryItem(id=custom_id, name="自定义新标签", color="green", enabled=True),
                        DailyFailureProblemCategoryItem(id=new_tag_id, name="全新标签V2", color="cyan", enabled=True),
                    ]
                ),
                current_user=actor,  # type: ignore[arg-type]
                db=db,  # type: ignore[arg-type]
            )
            assert swapped.renamed_records == 5
            rows_after_swap = {
                r.job_id: r.problem_category
                for r in (await db.execute(select(DailyFailureRecord))).scalars().all()
            }
            assert rows_after_swap[1001] == "代码问题"
            assert rows_after_swap[1002] == "算力环境问题,代码问题,自定义新标签"
            assert rows_after_swap[1004] == "代码问题"
            assert (await db.execute(select(JobFailureAnalysis))).scalar_one().problem_category == "代码问题"
            eval_after_swap = (await db.execute(select(CIAnalysisEvaluation))).scalar_one()
            assert eval_after_swap.problem_category == "代码问题"
            assert eval_after_swap.secondary_categories == ["算力环境问题", "代码问题"]

            # 3) Duplicate IDs rejected with HTTP 400
            with pytest.raises(HTTPException) as exc_info:
                await update_daily_failure_problem_categories(
                    payload=DailyFailureProblemCategoriesUpdateRequest(
                        items=[
                            DailyFailureProblemCategoryItem(id="cat_code", name="A", color="blue", enabled=True),
                            DailyFailureProblemCategoryItem(id="cat_code", name="B", color="orange", enabled=True),
                        ]
                    ),
                    current_user=actor,  # type: ignore[arg-type]
                    db=db,  # type: ignore[arg-type]
                )
            assert exc_info.value.status_code == 400
        finally:
            await db.close()
    finally:
        engine.dispose()
