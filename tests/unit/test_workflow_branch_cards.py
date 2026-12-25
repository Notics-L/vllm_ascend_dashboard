"""Unit tests for Workflow Status branch-aggregation cards and participateAggregation rule toggle."""

from __future__ import annotations

import json
from datetime import datetime
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from api.v1.ci import list_workflow_status_branch_cards
from infrastructure.persistence.models import CIJob, CIResult
from infrastructure.persistence.models.ci_workflow_watch import (
    CIRunInputsCache,
    CIWorkflowWatchConfig,
)
from services.ci_workflow_watch import (
    WorkflowRuleGroupSchema,
    WorkflowRuleItemSchema,
    WorkflowTrackingRuleSchema,
    WorkflowWatchConfigSchema,
    WorkflowWatchRuleSchema,
    get_watch_config,
    save_watch_config,
)


class _AsyncSessionAdapter:
    """Thin async wrapper over an in-memory sync SQLAlchemy Session for unit tests."""

    def __init__(self, session: Session):
        self._session = session

    async def execute(self, stmt, *args, **kwargs):
        return self._session.execute(stmt, *args, **kwargs)

    async def get(self, entity, ident):
        return self._session.get(entity, ident)

    def add(self, obj) -> None:
        self._session.add(obj)

    async def flush(self) -> None:
        self._session.flush()

    async def commit(self) -> None:
        self._session.commit()

    async def refresh(self, obj) -> None:
        self._session.refresh(obj)

    async def delete(self, obj) -> None:
        self._session.delete(obj)

    async def close(self) -> None:
        self._session.close()


def _create_sqlite_session():
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        CIWorkflowWatchConfig.__table__.create(conn, checkfirst=True)
        CIRunInputsCache.__table__.create(conn, checkfirst=True)
        CIResult.__table__.create(conn, checkfirst=True)
        CIJob.__table__.create(conn, checkfirst=True)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    return engine, _AsyncSessionAdapter(factory())


@pytest.mark.asyncio
async def test_participate_aggregation_round_trip_and_default() -> None:
    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-agg-on",
                    workflowFile="schedule_nightly_test_a3.yaml",
                    workflowBranch="main",
                    displayName="Nightly-A3",
                    participateAggregation=True,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-agg-default",
                    workflowFile="schedule_nightly_test_a5.yaml",
                    workflowBranch="main",
                    displayName="Nightly-A5",
                    enabled=True,
                ),
            ],
        )
        saved = await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]
        assert [r.participateAggregation for r in saved.rules] == [True, False]

        reloaded = await get_watch_config(db)  # type: ignore[arg-type]
        assert [r.participateAggregation for r in reloaded.rules] == [True, False]
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_branch_cards_returns_empty_when_no_rule_participates() -> None:
    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-off",
                    workflowFile="schedule_nightly_test_a3.yaml",
                    workflowBranch="main",
                    participateAggregation=False,
                    enabled=True,
                )
            ],
        )
        await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]

        resp = await list_workflow_status_branch_cards(
            db=db,  # type: ignore[arg-type]
            _=SimpleNamespace(username="tester"),  # type: ignore[arg-type]
        )
        assert resp.aggregation_rule_count == 0
        assert resp.cards == []
        assert resp.total_branches == 0
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_branch_cards_groups_scheduled_runs_with_custom_tracking_branch_and_history() -> None:
    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-a2",
                    workflowFile="schedule_nightly_test_a2.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="Nightly-A2",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g1",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(
                                    field="event", operator="equals", value="workflow_dispatch"
                                )
                            ],
                        )
                    ],
                    trackFailures=True,
                    trackingRules=[
                        WorkflowTrackingRuleSchema(
                            id="tr-presmoke",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(
                                    field="input",
                                    inputKey="request_id",
                                    operator="equals",
                                    value="presmoke",
                                )
                            ],
                            branchName="{branch}-presmoke",
                        ),
                        WorkflowTrackingRuleSchema(
                            id="tr-default",
                            logic="AND",
                            conditions=[],
                            branchName=None,
                        ),
                    ],
                    participateAggregation=True,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-a3",
                    workflowFile="schedule_nightly_test_a3.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="Nightly-A3",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g1",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(
                                    field="event", operator="equals", value="schedule"
                                )
                            ],
                        )
                    ],
                    trackFailures=True,
                    participateAggregation=True,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-a5-disabled-agg",
                    workflowFile="schedule_nightly_test_a5.yaml",
                    workflowBranch="main",
                    displayName="Nightly-A5",
                    participateAggregation=False,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-image-included",
                    workflowFile="image_build.yaml",
                    workflowBranch="main",
                    displayName="Image Build",
                    participateAggregation=True,
                    enabled=True,
                ),
            ],
        )
        await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]

        def _add_run(
            run_id: int,
            wf_name: str,
            display_name: str,
            wf_path: str,
            branch: str,
            event: str,
            status: str,
            conclusion: str | None,
            started_at: datetime,
            inputs_json: dict[str, str] | None = None,
        ) -> None:
            db.add(
                CIResult(
                    workflow_name=wf_name,
                    run_id=run_id,
                    run_number=run_id,
                    status=status,
                    conclusion=conclusion,
                    event=event,
                    branch=branch,
                    started_at=started_at,
                    created_at=started_at,
                    data=json.dumps(
                        {
                            "name": display_name,
                            "path": wf_path,
                            "head_branch": branch,
                            "event": event,
                            "run_attempt": 1,
                            "created_at": started_at.isoformat() + "Z",
                        }
                    ),
                )
            )
            if inputs_json is not None:
                db.add(
                    CIRunInputsCache(
                        run_id=run_id,
                        repository="vllm-project/vllm-ascend",
                        workflow_path=wf_path,
                        head_branch=branch,
                        event=event,
                        inputs_json=inputs_json,
                    )
                )

        # 1) main Nightly-A2: 2 runs (older failure, newer success)
        _add_run(
            1001,
            "Nightly-A2",
            "Nightly-A2 (manual)",
            ".github/workflows/schedule_nightly_test_a2.yaml",
            "main",
            "workflow_dispatch",
            "completed",
            "failure",
            datetime(2026, 12, 21, 16, 0, 0),
            inputs_json={"request_id": ""},
        )
        _add_run(
            1002,
            "Nightly-A2",
            "Nightly-A2 (manual)",
            ".github/workflows/schedule_nightly_test_a2.yaml",
            "main",
            "workflow_dispatch",
            "completed",
            "success",
            datetime(2026, 12, 22, 1, 0, 0),
            inputs_json={"request_id": ""},
        )
        # 2) main-presmoke Nightly-A2 via custom tracking branch alias
        _add_run(
            1003,
            "Nightly-A2",
            "Nightly-A2 (manual)",
            ".github/workflows/schedule_nightly_test_a2.yaml",
            "main",
            "workflow_dispatch",
            "completed",
            "success",
            datetime(2026, 12, 22, 2, 0, 0),
            inputs_json={"request_id": "presmoke"},
        )
        # 3) main Nightly-A3 (failure with 1 pass + 1 fail jobs)
        _add_run(
            1004,
            "Nightly-A3",
            "Nightly-A3 (scheduled)",
            ".github/workflows/schedule_nightly_test_a3.yaml",
            "main",
            "schedule",
            "completed",
            "failure",
            datetime(2026, 12, 22, 0, 30, 0),
            inputs_json={},
        )
        db.add(
            CIJob(
                job_id=9001,
                run_id=1004,
                workflow_name="Nightly-A3",
                job_name="single-node (main, Qwen.yaml) / Qwen",
                status="completed",
                conclusion="success",
                data=json.dumps({"run_attempt": 1}),
            )
        )
        db.add(
            CIJob(
                job_id=9002,
                run_id=1004,
                workflow_name="Nightly-A3",
                job_name="single-node (main, DeepSeek.yaml) / DeepSeek",
                status="completed",
                conclusion="failure",
                data=json.dumps({"run_attempt": 1}),
            )
        )
        # 4) releases/v0.35.0rc and releases/v0.34.0
        _add_run(
            1005,
            "Nightly-A3",
            "Nightly-A3 (scheduled)",
            ".github/workflows/schedule_nightly_test_a3.yaml",
            "releases/v0.35.0rc",
            "schedule",
            "completed",
            "success",
            datetime(2026, 12, 22, 0, 10, 0),
            inputs_json={},
        )
        _add_run(
            1006,
            "Nightly-A3",
            "Nightly-A3 (scheduled)",
            ".github/workflows/schedule_nightly_test_a3.yaml",
            "releases/v0.34.0",
            "schedule",
            "completed",
            "success",
            datetime(2026, 12, 22, 0, 5, 0),
            inputs_json={},
        )
        # 5) Excluded: Nightly-A5 (participateAggregation=False);
        #    Included: Image Build (non-scheduled category, but participateAggregation=True)
        _add_run(
            1007,
            "Nightly-A5",
            "Nightly-A5 (scheduled)",
            ".github/workflows/schedule_nightly_test_a5.yaml",
            "main",
            "schedule",
            "completed",
            "success",
            datetime(2026, 12, 22, 0, 15, 0),
            inputs_json={},
        )
        _add_run(
            1008,
            "Image Build",
            "Image Build (with base)",
            ".github/workflows/image_build.yaml",
            "main",
            "workflow_dispatch",
            "completed",
            "success",
            datetime(2026, 12, 22, 0, 20, 0),
            inputs_json={},
        )
        await db.commit()

        resp = await list_workflow_status_branch_cards(
            db=db,  # type: ignore[arg-type]
            _=SimpleNamespace(username="tester"),  # type: ignore[arg-type]
            max_runs_per_workflow=20,
        )

        assert resp.aggregation_rule_count == 3
        assert [c.branch for c in resp.cards] == [
            "main",
            "main-presmoke",
            "releases/v0.35.0rc",
            "releases/v0.34.0",
        ]
        assert resp.total_branches == 4
        assert resp.total_workflows == 6
        assert resp.total_runs == 7

        main_card = resp.cards[0]
        assert main_card.is_custom_branch is False
        assert main_card.total_workflows == 3
        assert main_card.success_workflows == 2
        assert main_card.failure_workflows == 1
        assert [w.workflow_name for w in main_card.workflows] == [
            "Image Build",
            "Nightly-A2",
            "Nightly-A3",
        ]

        a2 = main_card.workflows[1]
        assert a2.latest_run.run_id == 1002
        assert [r.run_id for r in a2.runs] == [1002, 1001]
        assert a2.total_runs == 2
        assert a2.success_runs == 1
        assert a2.failure_runs == 1

        a3 = main_card.workflows[2]
        assert a3.latest_run.run_id == 1004
        assert a3.latest_run.cases is not None
        assert a3.latest_run.cases.total == 2
        assert a3.latest_run.cases.success == 1
        assert a3.latest_run.cases.failure == 1

        presmoke_card = resp.cards[1]
        assert presmoke_card.is_custom_branch is True
        assert presmoke_card.total_workflows == 1
        assert presmoke_card.workflows[0].latest_run.run_id == 1003
        assert presmoke_card.workflows[0].latest_run.branch == "main-presmoke"
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_branch_cards_rename_works_independent_of_track_failures() -> None:
    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-agg-presmoke",
                    workflowFile="schedule_nightly_test_a2.yaml",
                    workflowBranch="main",
                    displayName="Nightly-A2 Presmoke",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g1",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(
                                    field="input",
                                    inputKey="request_id",
                                    operator="equals",
                                    value="presmoke",
                                )
                            ],
                        )
                    ],
                    branchAlias="presmoke-{branch}",
                    trackFailures=False,
                    participateAggregation=True,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-agg-default",
                    workflowFile="schedule_nightly_test_a2.yaml",
                    workflowBranch="main",
                    displayName="Nightly-A2",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g1",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(
                                    field="input",
                                    inputKey="request_id",
                                    operator="equals",
                                    value="''",
                                )
                            ],
                        )
                    ],
                    branchAlias=None,
                    trackFailures=False,
                    participateAggregation=True,
                    enabled=True,
                ),
            ],
        )
        saved = await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]
        assert [r.branchAlias for r in saved.rules] == ["presmoke-{branch}", None]
        reloaded = await get_watch_config(db)  # type: ignore[arg-type]
        assert [r.branchAlias for r in reloaded.rules] == ["presmoke-{branch}", None]

        for rid, req_id, ts in (
            (2001, "presmoke", datetime(2026, 12, 22, 2, 0, 0)),
            (2002, "", datetime(2026, 12, 22, 1, 0, 0)),
        ):
            db.add(
                CIResult(
                    workflow_name="Nightly-A2",
                    run_id=rid,
                    run_number=rid,
                    status="completed",
                    conclusion="success",
                    event="workflow_dispatch",
                    branch="main",
                    started_at=ts,
                    created_at=ts,
                    data=json.dumps(
                        {
                            "name": "Nightly-A2",
                            "path": ".github/workflows/schedule_nightly_test_a2.yaml",
                            "head_branch": "main",
                            "event": "workflow_dispatch",
                            "run_attempt": 1,
                        }
                    ),
                )
            )
            db.add(
                CIRunInputsCache(
                    run_id=rid,
                    repository="vllm-project/vllm-ascend",
                    workflow_path=".github/workflows/schedule_nightly_test_a2.yaml",
                    head_branch="main",
                    event="workflow_dispatch",
                    inputs_json={"request_id": req_id},
                )
            )
        await db.commit()

        resp = await list_workflow_status_branch_cards(
            db=db,  # type: ignore[arg-type]
            _=SimpleNamespace(username="tester"),  # type: ignore[arg-type]
            max_runs_per_workflow=20,
        )
        assert [c.branch for c in resp.cards] == ["main", "presmoke-main"]
        assert resp.cards[0].is_custom_branch is False
        assert resp.cards[1].is_custom_branch is True
        assert resp.cards[1].workflows[0].latest_run.run_id == 2001
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_trigger_workflow_status_sync_enqueues_and_dedupes(monkeypatch) -> None:
    from fastapi import HTTPException
    from sqlalchemy import text

    from api.v1.ci import trigger_workflow_status_sync
    from infrastructure.tasks.task_manager import TaskManager

    engine, db = _create_sqlite_session()
    try:
        with engine.begin() as conn:
            conn.execute(
                text(
                    "CREATE TABLE collection_tasks ("
                    "id INTEGER PRIMARY KEY AUTOINCREMENT, "
                    "task_type VARCHAR(64), "
                    "status VARCHAR(32))"
                )
            )
            conn.execute(
                text("INSERT INTO collection_tasks (id, task_type, status) VALUES (88, 'ci_sync', 'running')")
            )

        # 1) Missing repo / rules -> 400
        with pytest.raises(HTTPException) as exc_info:
            await trigger_workflow_status_sync(
                db=db,  # type: ignore[arg-type]
                _=SimpleNamespace(username="tester"),  # type: ignore[arg-type]
            )
        assert exc_info.value.status_code == 400

        # 2) Save valid config and trigger sync -> newly enqueued
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r1",
                    workflowFile="schedule_nightly_test_a2.yaml",
                    workflowBranch="main",
                    enabled=True,
                )
            ],
        )
        await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]

        captured: list[dict] = []

        async def _fake_create_task(_db, task_type, params, dedupe_key, **kwargs):
            captured.append({"task_type": task_type, "params": params, "dedupe_key": dedupe_key, **kwargs})
            return 99

        monkeypatch.setattr(TaskManager, "create_task", staticmethod(_fake_create_task))
        res1 = await trigger_workflow_status_sync(
            db=db,  # type: ignore[arg-type]
            _=SimpleNamespace(username="tester"),  # type: ignore[arg-type]
        )
        assert res1["success"] is True
        assert res1["already_running"] is False
        assert res1["task_id"] == 99
        assert captured[0]["task_type"] == "ci_sync"
        assert captured[0]["dedupe_key"] == "ci_sync:active"
        assert captured[0]["params"]["use_db_sync_window"] is True

        # 3) Already running -> returns active task_id
        async def _fake_create_task_dup(*_args, **_kwargs):
            return None

        monkeypatch.setattr(TaskManager, "create_task", staticmethod(_fake_create_task_dup))
        res2 = await trigger_workflow_status_sync(
            db=db,  # type: ignore[arg-type]
            _=SimpleNamespace(username="tester"),  # type: ignore[arg-type]
        )
        assert res2["success"] is True
        assert res2["already_running"] is True
        assert res2["task_id"] == 88
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_workflow_branch_archive_crud_and_permissions() -> None:
    from fastapi import HTTPException

    from api.v1.ci import (
        create_workflow_branch_archive,
        delete_workflow_branch_archive,
        list_workflow_branch_archives,
    )
    from contracts.schemas import (
        WorkflowBranchArchiveCreateRequest,
        WorkflowBranchArchiveItem,
        WorkflowCaseStats,
    )
    from infrastructure.persistence.models.ci_workflow_watch import CIBranchCardArchive

    engine, db = _create_sqlite_session()
    try:
        with engine.begin() as conn:
            CIBranchCardArchive.__table__.create(conn, checkfirst=True)

        alice = SimpleNamespace(username="alice", role="user")
        bob = SimpleNamespace(username="bob", role="user")
        admin = SimpleNamespace(username="admin", role="admin")

        created = await create_workflow_branch_archive(
            payload=WorkflowBranchArchiveCreateRequest(
                branch="main",
                is_custom_branch=False,
                title="main 日检归档",
                note="剔除了 cancelled 的 A3 后归档",
                items=[
                    WorkflowBranchArchiveItem(
                        workflow_key="Nightly-310P",
                        workflow_name="Nightly-310P",
                        display_name="Nightly-310P",
                        run_id=50892200304,
                        status="completed",
                        conclusion="success",
                        cases=WorkflowCaseStats(total=6, success=6, failure=0, in_progress=0, skipped=0),
                    ),
                    WorkflowBranchArchiveItem(
                        workflow_key="Nightly-A5",
                        workflow_name="Nightly-A5",
                        display_name="Nightly-A5",
                        run_id=50892209650,
                        status="completed",
                        conclusion="failure",
                        cases=WorkflowCaseStats(total=20, success=15, failure=4, in_progress=0, skipped=1),
                        is_replaced=True,
                    ),
                ],
            ),
            db=db,  # type: ignore[arg-type]
            current_user=alice,  # type: ignore[arg-type]
        )
        assert created.id > 0
        assert created.branch == "main"
        assert created.total_workflows == 2
        assert created.success_workflows == 1
        assert created.failure_workflows == 1
        assert created.archived_by == "alice"
        assert len(created.items) == 2
        assert created.items[1].is_replaced is True

        # List with branch & keyword filter
        listed = await list_workflow_branch_archives(
            db=db,  # type: ignore[arg-type]
            _=bob,  # type: ignore[arg-type]
            branch="main",
            keyword="50892209650",
            page=1,
            page_size=20,
        )
        assert listed.total == 1
        assert listed.branches == ["main"]
        assert listed.items[0].id == created.id

        # Non-owner non-admin cannot delete
        with pytest.raises(HTTPException) as exc_info:
            await delete_workflow_branch_archive(
                archive_id=created.id,
                db=db,  # type: ignore[arg-type]
                current_user=bob,  # type: ignore[arg-type]
            )
        assert exc_info.value.status_code == 403

        # Admin can delete
        deleted = await delete_workflow_branch_archive(
            archive_id=created.id,
            db=db,  # type: ignore[arg-type]
            current_user=admin,  # type: ignore[arg-type]
        )
        assert deleted["deleted"] is True

        after = await list_workflow_branch_archives(
            db=db,  # type: ignore[arg-type]
            _=admin,  # type: ignore[arg-type]
            page=1,
            page_size=20,
        )
        assert after.total == 0
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_workflow_branch_archive_syncs_live_run_completion_and_persists_snapshot() -> None:
    from sqlalchemy import delete

    from api.v1.ci import (
        create_workflow_branch_archive,
        list_workflow_branch_archives,
    )
    from contracts.schemas import (
        WorkflowBranchArchiveCreateRequest,
        WorkflowBranchArchiveItem,
        WorkflowCaseStats,
    )
    from infrastructure.persistence.models.ci_workflow_watch import CIBranchCardArchive

    engine, db = _create_sqlite_session()
    try:
        with engine.begin() as conn:
            CIBranchCardArchive.__table__.create(conn, checkfirst=True)

        now = datetime(2026, 12, 22, 8, 0, 0)
        # Run 90101 is still in_progress when archived; Run 90102 was already succeeded
        # Run 90103 was archived from an old snapshot that no longer exists in ci_results
        run_live = CIResult(
            run_id=90101,
            workflow_name="Nightly-A3",
            branch="releases/v0.34.0",
            event="workflow_dispatch",
            status="in_progress",
            conclusion=None,
            started_at=now,
            data=json.dumps({"name": "Nightly-A3 (scheduled)", "run_attempt": 1}),
        )
        job_live_1 = CIJob(
            job_id=901011,
            run_id=90101,
            workflow_name="Nightly-A3",
            job_name="single-node (releases-v0.34.0, ModelA.yaml) / ModelA",
            status="completed",
            conclusion="success",
            data=json.dumps({"run_attempt": 1}),
        )
        job_live_2 = CIJob(
            job_id=901012,
            run_id=90101,
            workflow_name="Nightly-A3",
            job_name="single-node (releases-v0.34.0, ModelB.yaml) / ModelB",
            status="in_progress",
            conclusion=None,
            data=json.dumps({"run_attempt": 1}),
        )
        db.add(run_live)
        db.add(job_live_1)
        db.add(job_live_2)
        await db.commit()

        alice = SimpleNamespace(username="alice", role="user")
        created = await create_workflow_branch_archive(
            payload=WorkflowBranchArchiveCreateRequest(
                branch="releases/v0.34.0",
                is_custom_branch=False,
                title="v0.34.0 发版验证",
                items=[
                    WorkflowBranchArchiveItem(
                        workflow_key="Nightly-A3",
                        workflow_name="Nightly-A3",
                        display_name="Nightly-A3",
                        run_id=90101,
                        status="in_progress",
                        conclusion=None,
                        cases=WorkflowCaseStats(total=2, success=1, failure=0, in_progress=1, skipped=0),
                    ),
                    WorkflowBranchArchiveItem(
                        workflow_key="Nightly-310P",
                        workflow_name="Nightly-310P",
                        display_name="Nightly-310P",
                        run_id=90103,
                        status="completed",
                        conclusion="success",
                        cases=WorkflowCaseStats(total=6, success=6, failure=0, in_progress=0, skipped=0),
                        is_replaced=True,
                    ),
                ],
            ),
            db=db,  # type: ignore[arg-type]
            current_user=alice,  # type: ignore[arg-type]
        )
        assert created.success_workflows == 1
        assert created.running_workflows == 1
        assert created.failure_workflows == 0

        # Later, Run 90101 finishes (attempt 2 rerun succeeds!)
        run_live.status = "completed"
        run_live.conclusion = "success"
        run_live.data = json.dumps({"name": "Nightly-A3 (scheduled)", "run_attempt": 2})
        db.add(
            CIJob(
                job_id=901013,
                run_id=90101,
                workflow_name="Nightly-A3",
                job_name="single-node (releases-v0.34.0, ModelA.yaml) / ModelA",
                status="completed",
                conclusion="success",
                data=json.dumps({"run_attempt": 2}),
            )
        )
        db.add(
            CIJob(
                job_id=901014,
                run_id=90101,
                workflow_name="Nightly-A3",
                job_name="single-node (releases-v0.34.0, ModelB.yaml) / ModelB",
                status="completed",
                conclusion="success",
                data=json.dumps({"run_attempt": 2}),
            )
        )
        await db.commit()

        # Listing archives automatically hydrates latest status/cases and persists refreshed snapshot
        listed = await list_workflow_branch_archives(
            db=db,  # type: ignore[arg-type]
            _=alice,  # type: ignore[arg-type]
            branch="releases/v0.34.0",
            page=1,
            page_size=20,
        )
        assert listed.total == 1
        arch = listed.items[0]
        assert arch.success_workflows == 2
        assert arch.running_workflows == 0
        assert arch.failure_workflows == 0
        assert arch.items[0].run_id == 90101
        assert arch.items[0].status == "completed"
        assert arch.items[0].conclusion == "success"
        assert arch.items[0].cases is not None
        assert (arch.items[0].cases.total, arch.items[0].cases.success, arch.items[0].cases.in_progress) == (2, 2, 0)
        # Missing run 90103 keeps its snapshot intact (including is_replaced=True)
        assert arch.items[1].run_id == 90103
        assert arch.items[1].conclusion == "success"
        assert arch.items[1].is_replaced is True

        # Even if CIResult/CIJob are purged later by retention cleanup, persisted terminal snapshot remains!
        await db.execute(delete(CIJob).where(CIJob.run_id == 90101))
        await db.execute(delete(CIResult).where(CIResult.run_id == 90101))
        await db.commit()

        listed_after_purge = await list_workflow_branch_archives(
            db=db,  # type: ignore[arg-type]
            _=alice,  # type: ignore[arg-type]
            branch="releases/v0.34.0",
            page=1,
            page_size=20,
        )
        arch_after = listed_after_purge.items[0]
        assert arch_after.success_workflows == 2
        assert arch_after.running_workflows == 0
        assert arch_after.items[0].status == "completed"
        assert arch_after.items[0].conclusion == "success"
        assert arch_after.items[0].cases is not None
        assert arch_after.items[0].cases.success == 2
    finally:
        await db.close()
        engine.dispose()


def test_hardcoded_hyphen_release_branch_normalization() -> None:
    from services.ci_run_sync import extract_renamed_branch, stamp_renamed_branch
    from services.ci_workflow_watch import (
        normalize_hyphen_release_branch,
        resolve_tracking_branch_name,
    )

    assert normalize_hyphen_release_branch("releases-v0.34.0") == "releases/v0.34.0"
    assert normalize_hyphen_release_branch("releases-v0.35.0rc") == "releases/v0.35.0rc"
    assert normalize_hyphen_release_branch("releases-v0.34.0-rc1") == "releases/v0.34.0-rc1"
    assert normalize_hyphen_release_branch("presmoke-releases-v0.34.0") == "presmoke-releases/v0.34.0"
    assert normalize_hyphen_release_branch("presmoke-releases/v0.34.0") == "presmoke-releases/v0.34.0"
    assert normalize_hyphen_release_branch("presmoke-main") == "presmoke-main"
    assert normalize_hyphen_release_branch("main") == "main"
    assert normalize_hyphen_release_branch(None) is None

    assert (
        resolve_tracking_branch_name(
            "presmoke-{inputs.vllm_ascend_branch}",
            "releases/v0.34.0",
            inputs={"vllm_ascend_branch": "releases-v0.34.0"},
        )
        == "presmoke-releases/v0.34.0"
    )
    assert (
        resolve_tracking_branch_name(
            "presmoke-{inputs.vllm_ascend_branch}",
            "main",
            inputs={"vllm_ascend_branch": "releases/v0.34.0"},
        )
        == "presmoke-releases/v0.34.0"
    )
    assert (
        resolve_tracking_branch_name(
            "{inputs.vllm_ascend_branch}-presmoke",
            "main",
            inputs={"vllm_ascend_branch": "releases-v0.35.0rc"},
        )
        == "releases/v0.35.0rc-presmoke"
    )

    # Legacy stamped renamed_branch in CIResult.data is normalized on read and write
    legacy_payload = {"dashboard_evidence": {"renamed_branch": "presmoke-releases-v0.34.0"}}
    assert extract_renamed_branch(legacy_payload) == "presmoke-releases/v0.34.0"
    stamped = stamp_renamed_branch({}, "presmoke-releases-v0.34.0")
    assert stamped["dashboard_evidence"]["renamed_branch"] == "presmoke-releases/v0.34.0"


@pytest.mark.asyncio
async def test_branch_cards_merge_presmoke_image_build_and_nightly_release_runs() -> None:
    """Presmoke image build (releases/v0.34.0) and nightly tests (releases-v0.34.0) share one card."""
    from api.v1.ci import list_workflow_status_branch_cards
    from services.ci_workflow_watch import save_watch_config

    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-presmoke-nightly",
                    repository="vllm-project/vllm-ascend",
                    workflowFile="schedule_nightly_test_*.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="presmoke_nightly",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g-nightly",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                                WorkflowRuleItemSchema(
                                    field="input",
                                    inputKey="image_repo_suffix",
                                    operator="equals",
                                    value="-presmoke",
                                ),
                            ],
                        )
                    ],
                    branchAlias="presmoke-{inputs.vllm_ascend_branch}",
                    trackFailures=True,
                    participateAggregation=True,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-presmoke-image",
                    repository="vllm-project/vllm-ascend",
                    workflowFile="schedule_nightly_image_build_with_base.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="nightly_image_build_presmoke",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g-image",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                                WorkflowRuleItemSchema(
                                    field="input",
                                    inputKey="isolated_build",
                                    operator="equals",
                                    value="true",
                                ),
                            ],
                        )
                    ],
                    branchAlias="presmoke-{inputs.vllm_ascend_branch}",
                    trackFailures=False,
                    participateAggregation=True,
                    enabled=True,
                ),
            ],
        )
        await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]

        ts1 = datetime(2026, 12, 24, 17, 6, 45)
        ts2 = datetime(2026, 12, 24, 23, 56, 37)
        db.add(
            CIResult(
                workflow_name="nightly_image_build",
                run_id=51631072726,
                run_number=51631072726,
                status="completed",
                conclusion="failure",
                event="workflow_dispatch",
                branch="main",
                started_at=ts1,
                created_at=ts1,
                data=json.dumps(
                    {
                        "name": "Nightly Image Build (with base)",
                        "path": ".github/workflows/schedule_nightly_image_build_with_base.yaml",
                        "head_branch": "main",
                        "event": "workflow_dispatch",
                        "run_attempt": 1,
                    }
                ),
            )
        )
        db.add(
            CIRunInputsCache(
                run_id=51631072726,
                repository="vllm-project/vllm-ascend",
                workflow_path=".github/workflows/schedule_nightly_image_build_with_base.yaml",
                head_branch="main",
                event="workflow_dispatch",
                inputs_json={"isolated_build": "true", "vllm_ascend_branch": "releases/v0.34.0"},
            )
        )
        db.add(
            CIResult(
                workflow_name="Nightly-A2",
                run_id=51689979085,
                run_number=51689979085,
                status="completed",
                conclusion="success",
                event="workflow_dispatch",
                branch="releases/v0.34.0",
                started_at=ts2,
                created_at=ts2,
                data=json.dumps(
                    {
                        "name": "Nightly-A2 (scheduled)",
                        "path": ".github/workflows/schedule_nightly_test_a2.yaml",
                        "head_branch": "releases/v0.34.0",
                        "event": "workflow_dispatch",
                        "run_attempt": 1,
                    }
                ),
            )
        )
        db.add(
            CIRunInputsCache(
                run_id=51689979085,
                repository="vllm-project/vllm-ascend",
                workflow_path=".github/workflows/schedule_nightly_test_a2.yaml",
                head_branch="releases/v0.34.0",
                event="workflow_dispatch",
                inputs_json={"image_repo_suffix": "-presmoke", "vllm_ascend_branch": "releases-v0.34.0"},
            )
        )
        await db.commit()

        resp = await list_workflow_status_branch_cards(
            db=db,  # type: ignore[arg-type]
            _=SimpleNamespace(username="tester"),  # type: ignore[arg-type]
            max_runs_per_workflow=20,
        )
        assert [c.branch for c in resp.cards] == ["presmoke-releases/v0.34.0"]
        card = resp.cards[0]
        assert card.total_workflows == 2
        assert {w.workflow_name for w in card.workflows} == {"Nightly-A2", "nightly_image_build"}
    finally:
        await db.close()
        engine.dispose()
