"""Regression tests for watch rule `participateStats` sub-switch under `trackFailures`."""

from __future__ import annotations

import json
import os
from datetime import date, datetime

os.environ.setdefault("JWT_SECRET", "test-secret-key-for-participate-stats-32chars")
os.environ.setdefault("DATABASE_URL", "mysql+aiomysql://root:test@127.0.0.1:3306/vllm_test")

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from infrastructure.persistence.models import (
    CIAnalysisEvaluation,
    CIJob,
    CIResult,
    CIRunInputsCache,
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
from reporting.ci_daily_report_builder import CIDailyReportBuilder, ReportRequest
from services.ci_run_sync import resolve_tracked_branch_map_for_watch_config
from services.ci_workflow_watch import (
    WorkflowRuleGroupSchema,
    WorkflowRuleItemSchema,
    WorkflowWatchConfigSchema,
    WorkflowWatchRuleSchema,
    get_watch_config,
    save_watch_config,
)


class _AsyncSessionAdapter:
    def __init__(self, sync_session):
        self._session = sync_session

    def add(self, obj) -> None:
        self._session.add(obj)

    async def get(self, model, ident):
        return self._session.get(model, ident)

    async def execute(self, stmt, *args, **kwargs):
        return self._session.execute(stmt, *args, **kwargs)

    async def commit(self) -> None:
        self._session.commit()

    async def rollback(self) -> None:
        self._session.rollback()

    async def refresh(self, obj) -> None:
        self._session.refresh(obj)

    async def close(self) -> None:
        self._session.close()


def _create_sqlite_session():
    engine = create_engine("sqlite:///:memory:", future=True)
    for model in (
        CIWorkflowWatchConfig,
        CIRunInputsCache,
        CIResult,
        CIJob,
        DailyFailureRecord,
        JobFailureAnalysis,
        JobOwner,
        ModelFoMapping,
        ModelFoMaster,
        NightlyTestCase,
        BoardTestCase,
        BoardTestRun,
        CIAnalysisEvaluation,
    ):
        model.__table__.create(bind=engine, checkfirst=True)
    session_factory = sessionmaker(bind=engine, future=True)
    return engine, _AsyncSessionAdapter(session_factory())


def test_participate_stats_schema_defaults_and_invariants() -> None:
    # Legacy tracked rule without participateStats defaults to True
    legacy_tracked = WorkflowWatchRuleSchema(
        id="r1",
        workflowFile="schedule_nightly_test_a2.yaml",
        trackFailures=True,
    )
    assert legacy_tracked.participateStats is True

    # Legacy untracked rule defaults to False
    legacy_untracked = WorkflowWatchRuleSchema(
        id="r2",
        workflowFile="schedule_nightly_image_build_with_base.yaml",
        trackFailures=False,
    )
    assert legacy_untracked.participateStats is False

    # Explicit tracked + non-stats is preserved
    tracked_no_stats = WorkflowWatchRuleSchema(
        id="r3",
        workflowFile="schedule_nightly_test_*.yaml",
        trackFailures=True,
        participateStats=False,
    )
    assert tracked_no_stats.trackFailures is True
    assert tracked_no_stats.participateStats is False

    # Invariant: disabling trackFailures forces participateStats=False
    inconsistent = WorkflowWatchRuleSchema(
        id="r4",
        workflowFile="schedule_nightly_test_*.yaml",
        trackFailures=False,
        participateStats=True,
    )
    assert inconsistent.participateStats is False


@pytest.mark.asyncio
async def test_participate_stats_persistence_and_comprehensive_report_filtering() -> None:
    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-official",
                    repository="vllm-project/vllm-ascend",
                    workflowFile="schedule_nightly_test_*.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="nightly_follow",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g-1",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                                WorkflowRuleItemSchema(
                                    field="run_name",
                                    operator="regex",
                                    value=r"^Nightly-.*\(scheduled\)$",
                                ),
                            ],
                        )
                    ],
                    trackFailures=True,
                    participateStats=True,
                    participateAggregation=True,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-presmoke",
                    repository="vllm-project/vllm-ascend",
                    workflowFile="schedule_nightly_test_*.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="presmoke_nightly",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g-2",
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
                    participateStats=False,
                    participateAggregation=True,
                    enabled=True,
                ),
            ],
        )
        saved = await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]
        assert [r.participateStats for r in saved.rules] == [True, False]
        reloaded = await get_watch_config(db)  # type: ignore[arg-type]
        assert [r.participateStats for r in reloaded.rules] == [True, False]

        ts_official = datetime(2026, 12, 24, 17, 10, 0)  # 2026-12-25 01:10 CST
        ts_presmoke = datetime(2026, 12, 24, 18, 10, 0)  # 2026-12-25 02:10 CST
        db.add(
            CIResult(
                workflow_name="Nightly-A2",
                run_id=7001,
                run_number=7001,
                status="completed",
                conclusion="failure",
                event="workflow_dispatch",
                branch="main",
                hardware="A2",
                started_at=ts_official,
                completed_at=ts_official,
                created_at=ts_official,
                data=json.dumps(
                    {
                        "name": "Nightly-A2 (scheduled)",
                        "path": ".github/workflows/schedule_nightly_test_a2.yaml",
                        "head_branch": "main",
                        "event": "workflow_dispatch",
                        "run_attempt": 1,
                    }
                ),
            )
        )
        db.add(
            CIResult(
                workflow_name="Nightly-A2",
                run_id=7002,
                run_number=7002,
                status="completed",
                conclusion="failure",
                event="workflow_dispatch",
                branch="main",
                hardware="A2",
                started_at=ts_presmoke,
                completed_at=ts_presmoke,
                created_at=ts_presmoke,
                data=json.dumps(
                    {
                        "name": "Nightly-A2 [presmoke]",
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
                run_id=7001,
                repository="vllm-project/vllm-ascend",
                workflow_path=".github/workflows/schedule_nightly_test_a2.yaml",
                head_branch="main",
                event="workflow_dispatch",
                inputs_json={"vllm_ascend_branch": "main", "image_repo_suffix": ""},
            )
        )
        db.add(
            CIRunInputsCache(
                run_id=7002,
                repository="vllm-project/vllm-ascend",
                workflow_path=".github/workflows/schedule_nightly_test_a2.yaml",
                head_branch="main",
                event="workflow_dispatch",
                inputs_json={"vllm_ascend_branch": "main", "image_repo_suffix": "-presmoke"},
            )
        )

        # Official run 7001: 1 pass + 1 fail
        db.add(
            CIJob(
                job_id=70011,
                run_id=7001,
                workflow_name="Nightly-A2",
                job_name="single-node (main, ModelPass.yaml) / ModelPass",
                status="completed",
                conclusion="success",
                data=json.dumps({"run_attempt": 1}),
            )
        )
        db.add(
            CIJob(
                job_id=70012,
                run_id=7001,
                workflow_name="Nightly-A2",
                job_name="single-node (main, ModelOfficialFail.yaml) / ModelOfficialFail",
                status="completed",
                conclusion="failure",
                data=json.dumps({"run_attempt": 1}),
            )
        )
        # Presmoke run 7002: 1 pass + 2 fails
        db.add(
            CIJob(
                job_id=70021,
                run_id=7002,
                workflow_name="Nightly-A2",
                job_name="single-node (main, PresmokePass.yaml) / PresmokePass",
                status="completed",
                conclusion="success",
                data=json.dumps({"run_attempt": 1}),
            )
        )
        db.add(
            CIJob(
                job_id=70022,
                run_id=7002,
                workflow_name="Nightly-A2",
                job_name="single-node (main, PresmokeFail1.yaml) / PresmokeFail1",
                status="completed",
                conclusion="failure",
                data=json.dumps({"run_attempt": 1}),
            )
        )
        db.add(
            CIJob(
                job_id=70023,
                run_id=7002,
                workflow_name="Nightly-A2",
                job_name="single-node (main, PresmokeFail2.yaml) / PresmokeFail2",
                status="completed",
                conclusion="failure",
                data=json.dumps({"run_attempt": 1}),
            )
        )

        # Both official and presmoke failures exist in DailyFailureRecord (both have trackFailures=True)
        db.add(
            DailyFailureRecord(
                report_date=date(2026, 12, 25),
                workflow_name="Nightly-A2",
                job_name="single-node (main, ModelOfficialFail.yaml) / ModelOfficialFail",
                display_name="ModelOfficialFail",
                run_id=7001,
                job_id=70012,
                source_branch="main",
                hardware="A2",
                problem_category="代码问题",
                is_ci_issue=False,
                started_at=ts_official,
                completed_at=ts_official,
            )
        )
        for jid, case_name in ((70022, "PresmokeFail1"), (70023, "PresmokeFail2")):
            db.add(
                DailyFailureRecord(
                    report_date=date(2026, 12, 25),
                    workflow_name="Nightly-A2",
                    job_name=f"single-node (main, {case_name}.yaml) / {case_name}",
                    display_name=case_name,
                    run_id=7002,
                    job_id=jid,
                    source_branch="presmoke-main",
                    hardware="A2",
                    problem_category="环境问题",
                    is_ci_issue=True,
                    started_at=ts_presmoke,
                    completed_at=ts_presmoke,
                )
            )
        await db.commit()

        # 1) Tracked map (for 每日失败追踪) includes BOTH 7001 and 7002;
        #    Stats map (for 综合报告) includes ONLY 7001.
        entries = [
            {
                "run_id": 7001,
                "workflow_name": "Nightly-A2",
                "display_name": "Nightly-A2 (scheduled)",
                "workflow_path": ".github/workflows/schedule_nightly_test_a2.yaml",
                "branch": "main",
                "event": "workflow_dispatch",
            },
            {
                "run_id": 7002,
                "workflow_name": "Nightly-A2",
                "display_name": "Nightly-A2 [presmoke]",
                "workflow_path": ".github/workflows/schedule_nightly_test_a2.yaml",
                "branch": "main",
                "event": "workflow_dispatch",
            },
        ]
        tracked_map = await resolve_tracked_branch_map_for_watch_config(
            db, reloaded, entries, stats_only=False  # type: ignore[arg-type]
        )
        stats_map = await resolve_tracked_branch_map_for_watch_config(
            db, reloaded, entries, stats_only=True  # type: ignore[arg-type]
        )
        assert set(tracked_map.keys()) == {7001, 7002}
        assert tracked_map[7002] == "presmoke-main"
        assert set(stats_map.keys()) == {7001}

        # 2) Comprehensive report over 1-day window (also exercises widened 7d trends query)
        builder = CIDailyReportBuilder(db)  # type: ignore[arg-type]
        req = ReportRequest(
            start_utc=datetime(2026, 12, 24, 16, 0, 0),
            end_utc=datetime(2026, 12, 25, 16, 0, 0),
            all_time=False,
        )
        report = await builder.build_report(req)

        # Workflow runs remain untouched (both 7001 & 7002 included)
        assert len(report["runs"]) == 2
        assert report["summary"]["total_runs"] == 2

        # Case pass-rate excludes presmoke run 7002
        assert report["case_stats"]["passed"] == 1
        assert report["case_stats"]["failed"] == 1
        assert report["case_stats"]["total"] == 2
        assert report["case_stats"]["tracked_runs"] == 1
        assert report["case_stats"]["pass_rate"] == 50.0

        # Failures & distributions exclude presmoke run 7002
        assert [f["run_id"] for f in report["failures"]] == [7001]
        assert report["summary"]["failure_by_category"] == {"代码问题": 1}
        assert report["summary"]["ci_issue_distribution"] == {"CI 问题": 0, "非 CI 问题": 1, "未标记": 0}
        assert [c["name"] for c in report["summary"]["case_ranking"]] == ["ModelOfficialFail"]

        # Trend for 2026-12-25: 2 workflow runs, but only 1 failure & 2 cases (50% pass rate)
        day_trend = next(t for t in report["trends"] if t["date"] == "2026-12-25")
        assert day_trend["total"] == 2
        assert day_trend["failure_total"] == 1
        assert day_trend["failure_ci_issue"] == 0
        assert day_trend["failure_non_ci"] == 1
        assert day_trend["category_counts"] == {"代码问题": 1}
        assert day_trend["case_pass_rate"] == 50.0

        # 3) Flipping presmoke participateStats=True immediately includes run 7002 in stats
        cfg.rules[1].participateStats = True
        await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]
        report_all = await builder.build_report(req)
        assert report_all["case_stats"]["passed"] == 2
        assert report_all["case_stats"]["failed"] == 3
        assert report_all["case_stats"]["tracked_runs"] == 2
        assert len(report_all["failures"]) == 3
        assert report_all["summary"]["failure_by_category"] == {"代码问题": 1, "环境问题": 2}
        day_trend_all = next(t for t in report_all["trends"] if t["date"] == "2026-12-25")
        assert day_trend_all["failure_total"] == 3
        assert day_trend_all["case_pass_rate"] == 40.0
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_overlapping_tracked_rule_participate_stats_false_takes_precedence() -> None:
    """A narrower tracked rule with participateStats=False must veto a broader scheduled rule."""
    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=False,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-broad-untracked",
                    repository="vllm-project/vllm-ascend",
                    workflowFile="schedule_nightly_test_*.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="Nightly-all",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g-0",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                            ],
                        )
                    ],
                    trackFailures=False,
                    participateStats=False,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-official",
                    repository="vllm-project/vllm-ascend",
                    workflowFile="schedule_nightly_test_*.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="nightly_follow",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g-1",
                            logic="AND",
                            conditions=[
                                WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                                WorkflowRuleItemSchema(
                                    field="run_name",
                                    operator="regex",
                                    value=r"^Nightly-.*\(scheduled\)$",
                                ),
                            ],
                        )
                    ],
                    trackFailures=True,
                    participateStats=True,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-presmoke",
                    repository="vllm-project/vllm-ascend",
                    workflowFile="schedule_nightly_test_*.yaml",
                    workflowBranch=r"^(main|releases/v0\.3.*)$",
                    displayName="presmoke_nightly",
                    ruleGroups=[
                        WorkflowRuleGroupSchema(
                            id="g-2",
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
                    participateStats=False,
                    enabled=True,
                ),
            ],
        )
        saved = await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]

        ts_official = datetime(2026, 12, 24, 17, 10, 0)
        ts_presmoke = datetime(2026, 12, 24, 18, 10, 0)
        # Both runs share the exact same scheduled display_name, matching production presmoke runs
        for rid, ts, suffix, branch_rec in (
            (8001, ts_official, "", "main"),
            (8002, ts_presmoke, "-presmoke", "presmoke-main"),
        ):
            db.add(
                CIResult(
                    workflow_name="Nightly-A3",
                    run_id=rid,
                    run_number=rid,
                    status="completed",
                    conclusion="failure",
                    event="workflow_dispatch",
                    branch="main",
                    hardware="A3",
                    started_at=ts,
                    completed_at=ts,
                    created_at=ts,
                    data=json.dumps(
                        {
                            "name": "Nightly-A3 (scheduled)",
                            "path": ".github/workflows/schedule_nightly_test_a3.yaml",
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
                    workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
                    head_branch="main",
                    event="workflow_dispatch",
                    inputs_json={"vllm_ascend_branch": "main", "image_repo_suffix": suffix},
                )
            )
            db.add(
                CIJob(
                    job_id=rid * 10 + 1,
                    run_id=rid,
                    workflow_name="Nightly-A3",
                    job_name=f"single-node (main, Case{rid}.yaml) / Case{rid}",
                    status="completed",
                    conclusion="failure",
                    started_at=ts,
                    completed_at=ts,
                    data=json.dumps({"run_attempt": 1}),
                )
            )
            db.add(
                DailyFailureRecord(
                    report_date=date(2026, 12, 25),
                    workflow_name="Nightly-A3",
                    job_name=f"single-node (main, Case{rid}.yaml) / Case{rid}",
                    display_name=f"Case{rid}",
                    run_id=rid,
                    job_id=rid * 10 + 1,
                    source_branch=branch_rec,
                    hardware="A3",
                    problem_category="环境问题",
                    is_ci_issue=True,
                    started_at=ts,
                    completed_at=ts,
                )
            )
        await db.commit()

        entries = [
            {
                "run_id": rid,
                "workflow_name": "Nightly-A3",
                "display_name": "Nightly-A3 (scheduled)",
                "workflow_path": ".github/workflows/schedule_nightly_test_a3.yaml",
                "branch": "main",
                "event": "workflow_dispatch",
            }
            for rid in (8001, 8002)
        ]
        tracked_map = await resolve_tracked_branch_map_for_watch_config(
            db, saved, entries, stats_only=False  # type: ignore[arg-type]
        )
        stats_map = await resolve_tracked_branch_map_for_watch_config(
            db, saved, entries, stats_only=True  # type: ignore[arg-type]
        )
        # Untracked broad rule does NOT veto 8001; tracked non-stats presmoke rule DOES veto 8002
        assert set(tracked_map.keys()) == {8001, 8002}
        assert tracked_map[8002] == "presmoke-main"
        assert set(stats_map.keys()) == {8001}

        builder = CIDailyReportBuilder(db)  # type: ignore[arg-type]
        req = ReportRequest(
            start_utc=datetime(2026, 12, 19, 16, 0, 0),
            end_utc=datetime(2026, 12, 26, 16, 0, 0),
            all_time=False,
        )
        report = await builder.build_report(req)
        assert [f["run_id"] for f in report["failures"]] == [8001]
        assert report["summary"]["total_failed"] == 1
        day_trend = next(t for t in report["trends"] if t["date"] == "2026-12-25")
        assert day_trend["failure_total"] == 1
        assert day_trend["failure_ci_issue"] == 1
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_trends_match_summary_for_ai_fallback_and_unmaterialized_jobs() -> None:
    """Trends must match summary/failures for AI is_ci_issue fallback and unmaterialized jobs."""
    engine, db = _create_sqlite_session()
    try:
        ts_day = datetime(2026, 12, 24, 18, 0, 0)  # 2026-12-25 02:00 CST
        db.add(
            CIResult(
                workflow_name="Nightly-A5",
                run_id=9101,
                run_number=9101,
                status="completed",
                conclusion="failure",
                event="schedule",
                branch="main",
                hardware="A5",
                started_at=ts_day,
                completed_at=ts_day,
                created_at=ts_day,
                data=json.dumps({"name": "Nightly-A5 (scheduled)", "run_attempt": 1}),
            )
        )
        # 1) Materialized record with NULL is_ci_issue + AI completed verdict is_ci_issue=False
        db.add(
            CIJob(
                job_id=91011,
                run_id=9101,
                workflow_name="Nightly-A5",
                job_name="single-node (main, CaseAI.yaml) / CaseAI",
                status="completed",
                conclusion="failure",
                hardware="A5",
                started_at=ts_day,
                completed_at=ts_day,
                data=json.dumps({"run_attempt": 1}),
            )
        )
        db.add(
            DailyFailureRecord(
                report_date=date(2026, 12, 25),
                workflow_name="Nightly-A5",
                job_name="single-node (main, CaseAI.yaml) / CaseAI",
                display_name="CaseAI",
                run_id=9101,
                job_id=91011,
                source_branch="main",
                hardware="A5",
                problem_category="版本配套问题",
                is_ci_issue=None,
                started_at=ts_day,
                completed_at=ts_day,
            )
        )
        db.add(
            JobFailureAnalysis(
                job_id=91011,
                run_id=9101,
                workflow_name="Nightly-A5",
                job_name="single-node (main, CaseAI.yaml) / CaseAI",
                failure_date=ts_day,
                analysis_status="completed",
                quality_status="ok",
                problem_category="版本配套问题",
                evidence_ledger={"classification": {"is_ci_issue": False}},
            )
        )
        # 2) Materialized record with NULL is_ci_issue and NO AI analysis -> 待判定 (unset)
        db.add(
            CIJob(
                job_id=91012,
                run_id=9101,
                workflow_name="Nightly-A5",
                job_name="single-node (main, CaseUnset.yaml) / CaseUnset",
                status="completed",
                conclusion="failure",
                hardware="A5",
                started_at=ts_day,
                completed_at=ts_day,
                data=json.dumps({"run_attempt": 1}),
            )
        )
        db.add(
            DailyFailureRecord(
                report_date=date(2026, 12, 25),
                workflow_name="Nightly-A5",
                job_name="single-node (main, CaseUnset.yaml) / CaseUnset",
                display_name="CaseUnset",
                run_id=9101,
                job_id=91012,
                source_branch="main",
                hardware="A5",
                problem_category=None,
                is_ci_issue=None,
                started_at=ts_day,
                completed_at=ts_day,
            )
        )
        # 3) Materialized record with explicit is_ci_issue=True
        db.add(
            CIJob(
                job_id=91013,
                run_id=9101,
                workflow_name="Nightly-A5",
                job_name="single-node (main, CaseCI.yaml) / CaseCI",
                status="completed",
                conclusion="failure",
                hardware="A5",
                started_at=ts_day,
                completed_at=ts_day,
                data=json.dumps({"run_attempt": 1}),
            )
        )
        db.add(
            DailyFailureRecord(
                report_date=date(2026, 12, 25),
                workflow_name="Nightly-A5",
                job_name="single-node (main, CaseCI.yaml) / CaseCI",
                display_name="CaseCI",
                run_id=9101,
                job_id=91013,
                source_branch="main",
                hardware="A5",
                problem_category="环境问题",
                is_ci_issue=True,
                started_at=ts_day,
                completed_at=ts_day,
            )
        )
        # 4) Unmaterialized cancelled CIJob (not in DailyFailureRecord) -> CI 问题 + workflow执行问题
        db.add(
            CIJob(
                job_id=91014,
                run_id=9101,
                workflow_name="Nightly-A5",
                job_name="single-node (main, CaseCancelled.yaml) / CaseCancelled",
                status="completed",
                conclusion="cancelled",
                hardware="A5",
                started_at=ts_day,
                completed_at=ts_day,
                data=json.dumps({"run_attempt": 1}),
            )
        )
        await db.commit()

        builder = CIDailyReportBuilder(db)  # type: ignore[arg-type]

        # A) 7-day window (reused_window=True)
        report_7d = await builder.build_report(
            ReportRequest(
                start_utc=datetime(2026, 12, 19, 16, 0, 0),
                end_utc=datetime(2026, 12, 26, 16, 0, 0),
                all_time=False,
            )
        )
        assert report_7d["summary"]["total_failed"] == 4
        assert report_7d["summary"]["ci_issue_distribution"] == {
            "CI 问题": 2,
            "非 CI 问题": 1,
            "未标记": 1,
        }
        day_7d = next(t for t in report_7d["trends"] if t["date"] == "2026-12-25")
        assert day_7d["failure_total"] == 4
        assert day_7d["failure_ci_issue"] == 2
        assert day_7d["failure_non_ci"] == 1
        assert day_7d["failure_unset"] == 1
        assert day_7d["non_ci_category_counts"] == {"版本配套问题": 1}

        # B) 1-day window on 2026-12-26 (reused_window=False -> widened 7-day trends query)
        report_1d = await builder.build_report(
            ReportRequest(
                start_utc=datetime(2026, 12, 25, 16, 0, 0),
                end_utc=datetime(2026, 12, 26, 16, 0, 0),
                all_time=False,
            )
        )
        day_1d = next(t for t in report_1d["trends"] if t["date"] == "2026-12-25")
        assert day_1d["failure_total"] == 4
        assert day_1d["failure_ci_issue"] == 2
        assert day_1d["failure_non_ci"] == 1
        assert day_1d["failure_unset"] == 1
        assert day_1d["non_ci_category_counts"] == {"版本配套问题": 1}
    finally:
        await db.close()
        engine.dispose()
