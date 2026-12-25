"""Unit tests for regex & glob matching on workflowFile and workflowBranch rules."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from api.v1.ci import (
    DailyFailureDeleteRequest,
    _resolve_daily_failure_branch,
    delete_daily_failure_records,
)
from collector.ci import CICollector
from collector.nightly_data import NightlyDataCollector
from infrastructure.persistence.models import DailyFailureRecord
from reporting.ci_daily_report_builder import CIDailyReportBuilder
from services.ci_run_sync import (
    _resolve_track_failures_for_run,
    _resolve_tracking_for_run,
    _source_branch_for_job,
    match_watch_rules_for_run,
    refresh_single_run_from_github,
    rule_could_match_without_inputs,
)
from services.ci_workflow_watch import (
    WorkflowRuleGroupSchema,
    WorkflowRuleItemSchema,
    WorkflowTrackingRuleSchema,
    WorkflowWatchConfigSchema,
    WorkflowWatchRuleSchema,
    _match_value,
    evaluate_watch_rules,
    is_workflow_file_pattern,
    parse_inputs_from_log_prefix,
    pick_sample_job_id,
    resolve_tracking_for_matched_rules,
    rule_matches_branch,
    rule_matches_workflow,
    rules_need_inputs,
)


def test_rule_matches_branch_literal_glob_and_regex() -> None:
    # Wildcard / empty
    assert rule_matches_branch("*", "main")
    assert rule_matches_branch("*", "releases/v0.35.0rc")
    assert rule_matches_branch("", "anything")

    # Literal exact match (case-insensitive, no substring match)
    assert rule_matches_branch("main", "main")
    assert rule_matches_branch("main", "MAIN")
    assert not rule_matches_branch("main", "main-dev")
    assert rule_matches_branch("releases/v0.30.0", "releases/v0.30.0")
    assert not rule_matches_branch("releases/v0.30.0", "releases/v0a30a0")

    # Glob wildcards
    assert rule_matches_branch("releases/*", "releases/v0.30.0")
    assert rule_matches_branch("releases/v0.3*", "releases/v0.35.0rc")
    assert not rule_matches_branch("releases/v0.3*", "releases/v0.29.0rc")

    # Regex patterns
    assert rule_matches_branch(r"^(main|releases/v0\.3.*)$", "main")
    assert rule_matches_branch(r"^(main|releases/v0\.3.*)$", "releases/v0.30.0")
    assert rule_matches_branch(r"^(main|releases/v0\.3.*)$", "releases/v0.35.0rc")
    assert not rule_matches_branch(r"^(main|releases/v0\.3.*)$", "releases/v0.29.0rc")
    assert not rule_matches_branch(r"^(main|releases/v0\.3.*)$", "feature/test")


def test_rule_matches_workflow_literal_glob_and_regex() -> None:
    literal_rule = WorkflowWatchRuleSchema(
        id="r1",
        workflowFile="schedule_nightly_test_a2.yaml",
        workflowBranch="main",
    )
    assert not is_workflow_file_pattern(literal_rule.workflowFile)
    assert rule_matches_workflow(
        literal_rule,
        workflow_name="Nightly-A2",
        display_name="Nightly-A2",
        workflow_path=".github/workflows/schedule_nightly_test_a2.yaml",
    )
    assert not rule_matches_workflow(
        literal_rule,
        workflow_name="Nightly-A3",
        display_name="Nightly-A3",
        workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
    )

    glob_rule = WorkflowWatchRuleSchema(
        id="r2",
        workflowFile="schedule_nightly_test_*.yaml",
        workflowBranch="*",
    )
    assert is_workflow_file_pattern(glob_rule.workflowFile)
    assert rule_matches_workflow(
        glob_rule,
        workflow_name="Nightly-A3-560T",
        display_name="Nightly-A3-560T",
        workflow_path=".github/workflows/schedule_nightly_test_a3_560t.yaml",
    )

    regex_rule = WorkflowWatchRuleSchema(
        id="r3",
        workflowFile=r"^schedule_nightly_test_(a2|a3)\.ya?ml$",
        workflowBranch=r"^(main|releases/v0\.3.*)$",
        ruleGroups=[
            WorkflowRuleGroupSchema(
                id="g1",
                logic="AND",
                conditions=[WorkflowRuleItemSchema(field="event", operator="equals", value="schedule")],
            )
        ],
    )
    assert is_workflow_file_pattern(regex_rule.workflowFile)
    assert rule_matches_workflow(
        regex_rule,
        workflow_name="Nightly-A2",
        display_name="Nightly-A2",
        workflow_path=".github/workflows/schedule_nightly_test_a2.yaml",
    )
    assert rule_matches_workflow(
        regex_rule,
        workflow_name="Nightly-A3",
        display_name="Nightly-A3",
        workflow_path=".github/workflows/schedule_nightly_test_a3.yml",
    )
    assert not rule_matches_workflow(
        regex_rule,
        workflow_name="Nightly-A5",
        display_name="Nightly-A5",
        workflow_path=".github/workflows/schedule_nightly_test_a5.yaml",
    )

    cfg = WorkflowWatchConfigSchema(filterEnabled=True, rules=[regex_rule])
    assert evaluate_watch_rules(
        cfg,
        workflow_name="Nightly-A3",
        display_name="Nightly-A3",
        workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
        head_branch="releases/v0.35.0rc",
        event="schedule",
        inputs={},
    )
    assert not evaluate_watch_rules(
        cfg,
        workflow_name="Nightly-A3",
        display_name="Nightly-A3",
        workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
        head_branch="releases/v0.29.0rc",
        event="schedule",
        inputs={},
    )
    assert rule_could_match_without_inputs(
        regex_rule,
        workflow_name="Nightly-A2",
        display_name="Nightly-A2",
        workflow_path=".github/workflows/schedule_nightly_test_a2.yaml",
        head_branch="releases/v0.30.0",
        event="schedule",
    )
    matched = match_watch_rules_for_run(
        cfg,
        workflow_name="Nightly-A2",
        display_name="Nightly-A2",
        workflow_path=".github/workflows/schedule_nightly_test_a2.yaml",
        head_branch="releases/v0.30.0",
        event="schedule",
        inputs={},
    )
    assert len(matched) == 1 and matched[0].id == "r3"


def test_invalid_regex_rejected_by_schema() -> None:
    with pytest.raises(ValidationError):
        WorkflowWatchRuleSchema(id="bad1", workflowFile="[unclosed", workflowBranch="main")
    with pytest.raises(ValidationError):
        WorkflowWatchRuleSchema(id="bad2", workflowFile="a.yaml", workflowBranch="^(main")


@pytest.mark.asyncio
async def test_collector_expands_regex_workflow_file_via_github_list(monkeypatch) -> None:
    regex_rule = WorkflowWatchRuleSchema(
        id="r-regex",
        workflowFile=r"^schedule_nightly_test_(a2|a3)\.yaml$",
        workflowBranch=r"^(main|releases/v0\.3.*)$",
        enabled=True,
    )
    watch_cfg = WorkflowWatchConfigSchema(
        defaultRepository="vllm-project/vllm-ascend",
        filterEnabled=True,
        rules=[regex_rule],
    )
    monkeypatch.setattr("collector.ci.get_watch_config", AsyncMock(return_value=watch_cfg))

    github = SimpleNamespace(
        list_workflows=AsyncMock(
            return_value={
                "workflows": [
                    {"name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"},
                    {"name": "Nightly-A3", "path": ".github/workflows/schedule_nightly_test_a3.yaml"},
                    {"name": "Nightly-A5", "path": ".github/workflows/schedule_nightly_test_a5.yaml"},
                ]
            }
        )
    )
    db = SimpleNamespace(
        execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [])))
    )
    collector = CICollector(github, db)  # type: ignore[arg-type]
    collected: list[str] = []

    async def _fake_single(workflow_file, **kwargs):
        del kwargs
        collected.append(workflow_file)
        return 0

    collector._collect_single_workflow = AsyncMock(side_effect=_fake_single)  # type: ignore[method-assign]
    await collector.collect_workflow_runs(workflow_files=None, days_back=1)

    github.list_workflows.assert_awaited_once()
    assert collected == ["schedule_nightly_test_a2.yaml", "schedule_nightly_test_a3.yaml"]


def _build_dual_a2_watch_config() -> WorkflowWatchConfigSchema:
    return WorkflowWatchConfigSchema(
        defaultRepository="vllm-project/vllm-ascend",
        filterEnabled=True,
        rules=[
            WorkflowWatchRuleSchema(
                id="r-a2-collect",
                displayName="a2",
                workflowFile="schedule_nightly_test_a2.yaml",
                workflowBranch=r"^(main|releases/v0\.3.*)$",
                ruleGroups=[
                    WorkflowRuleGroupSchema(
                        id="g1",
                        logic="AND",
                        conditions=[WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch")],
                    )
                ],
                trackFailures=False,
                enabled=True,
            ),
            WorkflowWatchRuleSchema(
                id="r-a2-track",
                displayName="a2跟踪",
                workflowFile="schedule_nightly_test_a2.yaml",
                workflowBranch=r"^(main|releases/v0\.3.*)$",
                ruleGroups=[
                    WorkflowRuleGroupSchema(
                        id="g1",
                        logic="AND",
                        conditions=[
                            WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                            WorkflowRuleItemSchema(
                                field="input",
                                inputKey="request_id",
                                operator="regex",
                                value=r"^$|^presmoke$",
                            ),
                        ],
                    )
                ],
                trackFailures=True,
                enabled=True,
            ),
        ],
    )


def test_dual_rule_collect_all_track_specific_input_in_run_sync() -> None:
    cfg = _build_dual_a2_watch_config()
    run = SimpleNamespace(
        run_id=1001,
        workflow_name="Nightly-A2",
        branch="main",
        event="workflow_dispatch",
        data='{"name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}',
    )
    assert _resolve_track_failures_for_run(cfg, run, inputs={"request_id": ""}) is True  # type: ignore[arg-type]
    assert _resolve_track_failures_for_run(cfg, run, inputs={"request_id": "presmoke"}) is True  # type: ignore[arg-type]
    assert _resolve_track_failures_for_run(cfg, run, inputs={"request_id": "manual-debug"}) is False  # type: ignore[arg-type]

    wrong_branch_run = SimpleNamespace(
        run_id=1002,
        workflow_name="Nightly-A2",
        branch="feature/dev",
        event="workflow_dispatch",
        data='{"name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}',
    )
    assert _resolve_track_failures_for_run(cfg, wrong_branch_run, inputs={"request_id": "presmoke"}) is False  # type: ignore[arg-type]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("request_id", "expected_track"),
    [("manual-debug", False), ("presmoke", True), ("", True)],
)
async def test_refresh_single_run_resolves_inputs_before_track_failures(
    monkeypatch,
    request_id: str,
    expected_track: bool,
) -> None:
    cfg = _build_dual_a2_watch_config()
    monkeypatch.setattr("services.ci_run_sync.get_watch_config", AsyncMock(return_value=cfg))

    call_order: list[str] = []
    captured_track: list[bool] = []

    run = SimpleNamespace(
        run_id=2001,
        workflow_name="Nightly-A2",
        branch="main",
        event="workflow_dispatch",
        status="completed",
        conclusion="failure",
        data='{"name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}',
    )
    db = SimpleNamespace(
        execute=AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: run)),
        commit=AsyncMock(),
    )
    github_client = SimpleNamespace(
        get_workflow_run=AsyncMock(
            return_value={
                "id": 2001,
                "name": "Nightly-A2",
                "path": ".github/workflows/schedule_nightly_test_a2.yaml",
                "head_branch": "main",
                "event": "workflow_dispatch",
                "status": "completed",
                "conclusion": "failure",
            }
        ),
        get_job_list=AsyncMock(
            return_value=[
                {"id": 9001, "status": "completed", "conclusion": "skipped"},
                {"id": 9002, "status": "completed", "conclusion": "failure"},
            ]
        ),
    )

    async def _fake_load_inputs(_db, _repo, run_meta, **_kwargs):
        call_order.append("load_inputs")
        assert run_meta[2001]["sample_job_id"] == 9002
        return {2001: SimpleNamespace(inputs_json={"request_id": request_id})}

    async def _fake_upsert(
        _db,
        run_obj,
        _live_run,
        _live_jobs,
        *,
        repository,
        track_failures,
        track_branch=None,
        renamed_branch=None,
    ):
        del repository, track_branch, renamed_branch
        call_order.append("upsert")
        captured_track.append(track_failures)
        return run_obj, [], {"inserted": 0, "updated": 0, "deleted": 0}

    monkeypatch.setattr("services.ci_run_sync.load_or_fetch_run_inputs", _fake_load_inputs)
    monkeypatch.setattr("services.ci_run_sync.upsert_run_and_jobs_from_github", _fake_upsert)

    await refresh_single_run_from_github(
        db,  # type: ignore[arg-type]
        2001,
        github_client=github_client,  # type: ignore[arg-type]
        fetch_inputs=False,
    )
    assert call_order == ["load_inputs", "upsert"]
    assert captured_track == [expected_track]


@pytest.mark.asyncio
async def test_daily_report_resolve_tracked_run_ids_respects_cached_inputs(monkeypatch) -> None:
    cfg = _build_dual_a2_watch_config()
    monkeypatch.setattr("services.ci_workflow_watch.get_watch_config", AsyncMock(return_value=cfg))
    monkeypatch.setattr(
        "services.ci_run_sync.load_or_fetch_run_inputs",
        AsyncMock(
            return_value={
                101: SimpleNamespace(inputs_json={"request_id": ""}, workflow_path=None, head_branch=None, event=None),
                102: SimpleNamespace(
                    inputs_json={"request_id": "presmoke"},
                    workflow_path=None,
                    head_branch=None,
                    event=None,
                ),
                103: SimpleNamespace(
                    inputs_json={"request_id": "manual-debug"},
                    workflow_path=None,
                    head_branch=None,
                    event=None,
                ),
            }
        ),
    )

    runs = [
        SimpleNamespace(
            run_id=rid,
            workflow_name="Nightly-A2",
            branch="main",
            event="workflow_dispatch",
            data='{"name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}',
        )
        for rid in (101, 102, 103)
    ]
    builder = CIDailyReportBuilder(SimpleNamespace())  # type: ignore[arg-type]
    tracked = await builder._resolve_tracked_run_ids(runs)  # type: ignore[arg-type]
    assert tracked == {101, 102}


@pytest.mark.asyncio
async def test_nightly_data_collector_enforces_watch_rules_and_track_failures(monkeypatch) -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    report_date = now.astimezone(timezone(timedelta(hours=8))).date().isoformat()

    cfg = _build_dual_a2_watch_config()
    cfg.rules.append(
        WorkflowWatchRuleSchema(
            id="r-a3-collect-only",
            displayName="a3-collect-only",
            workflowFile="schedule_nightly_test_a3.yaml",
            workflowBranch="main",
            ruleGroups=[
                WorkflowRuleGroupSchema(
                    id="g1",
                    logic="AND",
                    conditions=[WorkflowRuleItemSchema(field="event", operator="equals", value="schedule")],
                )
            ],
            trackFailures=False,
            enabled=True,
        )
    )
    monkeypatch.setattr("collector.nightly_data.get_watch_config", AsyncMock(return_value=cfg))
    monkeypatch.setattr(
        "services.ci_run_sync.load_or_fetch_run_inputs",
        AsyncMock(
            return_value={
                501: SimpleNamespace(inputs_json={"request_id": "presmoke"}, workflow_path=None, head_branch=None, event=None),
                502: SimpleNamespace(inputs_json={"request_id": "manual-debug"}, workflow_path=None, head_branch=None, event=None),
                503: SimpleNamespace(inputs_json={"request_id": "presmoke"}, workflow_path=None, head_branch=None, event=None),
                504: SimpleNamespace(inputs_json={"request_id": "presmoke"}, workflow_path=None, head_branch=None, event=None),
                505: SimpleNamespace(inputs_json={}, workflow_path=None, head_branch=None, event=None),
            }
        ),
    )

    def _make_job(job_id: int, run_id: int, wf_name: str, hw: str, branch: str):
        return SimpleNamespace(
            job_id=job_id,
            run_id=run_id,
            workflow_name=wf_name,
            job_name=f"single-node ({branch}, MiniMax-M3-{hw}.yaml) / MiniMax-M3-{hw}",
            conclusion="failure",
            started_at=now,
            completed_at=now,
            duration_seconds=60,
            hardware=hw,
            data={"run_attempt": 1, "head_branch": branch},
        )

    jobs = [
        _make_job(1, 501, "Nightly-A2", "A2", "main"),          # matches a2跟踪 (trackFailures=True) -> KEEP
        _make_job(2, 502, "Nightly-A2", "A2", "main"),          # matches only a2 (trackFailures=False) -> SKIP
        _make_job(3, 503, "Nightly-A2", "A2", "feature/dev"),   # wrong branch -> SKIP
        _make_job(4, 504, "Nightly-A2", "A2", "main"),          # wrong event (schedule) -> SKIP
        _make_job(5, 505, "Nightly-A3", "A3", "main"),          # matches a3-collect-only (trackFailures=False) -> SKIP
    ]
    workflow_rows = [
        (501, "Nightly-A2", now, now, "main", {"run_attempt": 1, "name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}, "workflow_dispatch"),
        (502, "Nightly-A2", now, now, "main", {"run_attempt": 1, "name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}, "workflow_dispatch"),
        (503, "Nightly-A2", now, now, "feature/dev", {"run_attempt": 1, "name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}, "workflow_dispatch"),
        (504, "Nightly-A2", now, now, "main", {"run_attempt": 1, "name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}, "schedule"),
        (505, "Nightly-A3", now, now, "main", {"run_attempt": 1, "name": "Nightly-A3", "path": ".github/workflows/schedule_nightly_test_a3.yaml"}, "schedule"),
    ]
    snapshots = [
        SimpleNamespace(
            report_date=report_date,
            source_branch="main",
            hardware="A2",
            section="single_node",
            workflow_name="Nightly-A2",
            job_name="MiniMax-M3-A2",
            test_model="MiniMax-M3-A2.yaml",
            display_name="MiniMax-M3-A2",
            model_fo="MiniMax-M3",
            owner=None,
            deployment_type="single-node",
        ),
        SimpleNamespace(
            report_date=report_date,
            source_branch="main",
            hardware="A3",
            section="single_node",
            workflow_name="Nightly-A3",
            job_name="MiniMax-M3-A3",
            test_model="MiniMax-M3-A3.yaml",
            display_name="MiniMax-M3-A3",
            model_fo="MiniMax-M3",
            owner=None,
            deployment_type="single-node",
        ),
    ]

    class _FakeResult:
        def __init__(self, rows):
            self._rows = rows

        def scalars(self):
            return SimpleNamespace(all=lambda: self._rows)

        def all(self):
            return self._rows

    class _FakeDB:
        def __init__(self, results):
            self._results = list(results)
            self.added = []
            self.commits = 0

        async def execute(self, _stmt):
            return _FakeResult(self._results.pop(0))

        def add(self, obj):
            self.added.append(obj)

        async def commit(self):
            self.commits += 1

    db = _FakeDB([jobs, workflow_rows, snapshots, [], []])
    collector = NightlyDataCollector(db)  # type: ignore[arg-type]
    count = await collector.populate_daily_failure_records()

    assert count == 1
    assert len(db.added) == 1
    assert isinstance(db.added[0], DailyFailureRecord)
    assert db.added[0].run_id == 501
    assert db.added[0].job_id == 1
    assert collector.last_materialized_job_ids == {1}


@pytest.mark.asyncio
async def test_all_rules_disabled_tracks_nothing(monkeypatch) -> None:
    cfg = _build_dual_a2_watch_config()
    for rule in cfg.rules:
        rule.enabled = False
    monkeypatch.setattr("services.ci_workflow_watch.get_watch_config", AsyncMock(return_value=cfg))

    run = SimpleNamespace(
        run_id=601,
        workflow_name="Nightly-A2",
        branch="main",
        event="workflow_dispatch",
        data='{"name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}',
    )
    assert _resolve_track_failures_for_run(cfg, run, inputs={"request_id": "presmoke"}) is False  # type: ignore[arg-type]

    builder = CIDailyReportBuilder(SimpleNamespace())  # type: ignore[arg-type]
    assert await builder._resolve_tracked_run_ids([run]) == set()  # type: ignore[arg-type]


def test_pick_sample_job_id_prefers_completed_non_skipped() -> None:
    assert (
        pick_sample_job_id(
            [
                {"id": 1, "status": "completed", "conclusion": "skipped"},
                {"id": 2, "status": "queued", "conclusion": None},
                {"id": 3, "status": "in_progress", "conclusion": None},
                {"id": 4, "status": "completed", "conclusion": "failure"},
            ]
        )
        == 4
    )
    assert (
        pick_sample_job_id(
            [
                {"id": 1, "status": "completed", "conclusion": "skipped"},
                {"id": 2, "status": "queued", "conclusion": None},
                {"id": 3, "status": "in_progress", "conclusion": None},
            ]
        )
        == 3
    )
    assert pick_sample_job_id([{"id": 7, "status": "queued", "conclusion": None}]) == 7
    assert pick_sample_job_id([]) is None


def test_pick_sample_job_id_prefers_reusable_workflow_job_over_setup_jobs() -> None:
    assert (
        pick_sample_job_id(
            [
                {"id": 10, "name": "Parse trigger and determine test scope", "status": "completed", "conclusion": "success"},
                {"id": 11, "name": "Build nightly-a5 image", "status": "completed", "conclusion": "skipped"},
                {"id": 12, "name": "Export global env vars as job outputs", "status": "completed", "conclusion": "success"},
                {"id": 13, "name": "multi-node (main, Qwen3.6.yaml) / Qwen3.6.yaml", "status": "completed", "conclusion": "failure"},
            ]
        )
        == 13
    )


def test_parse_inputs_from_log_prefix_handles_space_after_group_and_bom() -> None:
    log_text = (
        "\ufeff2026-12-22T00:56:15.9943609Z Current runner version: '2.339.0'\n"
        "2026-12-22T00:56:22.1383244Z Uses: vllm-project/vllm-ascend/.github/workflows/_e2e.yaml@refs/heads/releases/v0.34.0\n"
        "2026-12-22T00:56:22.1388763Z ##[group] Inputs\n"
        "2026-12-22T00:56:22.1389130Z   vllm_ascend_branch: main\n"
        "2026-12-22T00:56:22.1393296Z   request_id: 27439\n"
        "2026-12-22T00:56:22.1394000Z   download_path: \n"
        "2026-12-22T00:56:22.1395000Z ##[endgroup]\n"
    )
    inputs, uses_branch = parse_inputs_from_log_prefix(log_text)
    assert uses_branch == "releases/v0.34.0"
    assert inputs["vllm_ascend_branch"] == "main"
    assert inputs["request_id"] == "27439"
    assert inputs["download_path"] == ""


def test_unknown_inputs_never_falsely_match_empty_input_rule() -> None:
    cfg = WorkflowWatchConfigSchema(
        defaultRepository="vllm-project/vllm-ascend",
        filterEnabled=True,
        rules=[
            WorkflowWatchRuleSchema(
                id="r-empty-req",
                workflowFile="schedule_nightly_test_*.yaml",
                workflowBranch="main",
                ruleGroups=[
                    WorkflowRuleGroupSchema(
                        id="g1",
                        logic="AND",
                        conditions=[
                            WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                            WorkflowRuleItemSchema(
                                field="input", inputKey="request_id", operator="equals", value="''"
                            ),
                        ],
                    )
                ],
                enabled=True,
            )
        ],
    )
    # Unknown inputs (None — e.g. in_progress run before reusable job logs exist) must NOT match
    assert (
        match_watch_rules_for_run(
            cfg,
            workflow_name="Nightly-A3",
            display_name="Nightly-A3 (scheduled)",
            workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
            head_branch="main",
            event="workflow_dispatch",
            inputs=None,
        )
        == []
    )
    # Known empty request_id MUST match
    assert (
        len(
            match_watch_rules_for_run(
                cfg,
                workflow_name="Nightly-A3",
                display_name="Nightly-A3 (scheduled)",
                workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
                head_branch="main",
                event="workflow_dispatch",
                inputs={"request_id": "", "test_cases": "all"},
            )
        )
        == 1
    )
    # Known non-empty request_id MUST NOT match
    assert (
        match_watch_rules_for_run(
            cfg,
            workflow_name="Nightly-A3",
            display_name="Nightly-A3 (scheduled)",
            workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
            head_branch="main",
            event="workflow_dispatch",
            inputs={"request_id": "27439", "test_cases": "Qwen"},
        )
        == []
    )


def test_match_value_treats_quoted_empty_literals_as_empty_string() -> None:
    assert _match_value("", "equals", "''") is True
    assert _match_value("", "equals", '""') is True
    assert _match_value("presmoke", "equals", "''") is False
    assert _match_value("", "not_equals", "''") is False
    assert _match_value("", "not_equals", '""') is False
    assert _match_value("ascend", "not_equals", "''") is True
    assert _match_value("ascend", "not_equals", '""') is True


def test_daily_failure_branch_resolution_prefers_real_branch_over_sanitized_job_name() -> None:
    job = SimpleNamespace(
        job_name="single-node (releases-v0.34.0, qwen_3_6_27b_w8a8_A3) / qwen_3_6_27b_w8a8_A3",
    )
    assert _source_branch_for_job(job, "releases/v0.34.0") == "releases/v0.34.0"  # type: ignore[arg-type]
    assert _source_branch_for_job(job, "releases-v0.34.0") == "releases/v0.34.0"  # type: ignore[arg-type]
    assert _source_branch_for_job(job, "") == "main"  # type: ignore[arg-type]

    rec = SimpleNamespace(
        source_branch="releases/v0.34.0",
        job_name="single-node (releases-v0.34.0, qwen_3_6_27b_w8a8_A3) / qwen_3_6_27b_w8a8_A3",
    )
    assert _resolve_daily_failure_branch(rec) == "releases/v0.34.0"  # type: ignore[arg-type]
    rec_legacy = SimpleNamespace(source_branch="releases-v0.35.0rc", job_name=job.job_name)
    assert _resolve_daily_failure_branch(rec_legacy) == "releases/v0.35.0rc"  # type: ignore[arg-type]
    rec_empty = SimpleNamespace(source_branch="", job_name=job.job_name)
    assert _resolve_daily_failure_branch(rec_empty) is None  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_delete_daily_failure_records_executes_db_delete() -> None:
    executed: list[object] = []

    class _FakeDB:
        def __init__(self) -> None:
            self.committed = False

        async def execute(self, stmt):
            executed.append(stmt)
            return SimpleNamespace(rowcount=2)

        async def commit(self) -> None:
            self.committed = True

    db = _FakeDB()
    res = await delete_daily_failure_records(
        DailyFailureDeleteRequest(ids=[4230, 4235, 4235]),
        db=db,  # type: ignore[arg-type]
        _=None,
    )
    assert res == {"deleted": 2, "message": "已删除 2 条记录"}
    assert db.committed is True
    assert len(executed) == 1


def test_independent_tracking_rules_and_custom_branch_names() -> None:
    rule = WorkflowWatchRuleSchema(
        id="r-unified",
        displayName="Nightly",
        workflowFile="schedule_nightly_test_*.yaml",
        workflowBranch=r"^(main|releases/v0\.3.*)$",
        ruleGroups=[
            WorkflowRuleGroupSchema(
                id="g1",
                logic="AND",
                conditions=[WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch")],
            )
        ],
        trackFailures=True,
        trackingRules=[
            WorkflowTrackingRuleSchema(
                id="t1",
                logic="AND",
                conditions=[
                    WorkflowRuleItemSchema(field="input", inputKey="request_id", operator="equals", value="presmoke"),
                ],
                branchName="presmoke",
            ),
            WorkflowTrackingRuleSchema(
                id="t2",
                logic="AND",
                conditions=[
                    WorkflowRuleItemSchema(field="input", inputKey="request_id", operator="equals", value="rc-check"),
                ],
                branchName="{branch}-rc",
            ),
            WorkflowTrackingRuleSchema(
                id="t3",
                logic="AND",
                conditions=[
                    WorkflowRuleItemSchema(field="input", inputKey="request_id", operator="regex", value=r"^$"),
                ],
                branchName=None,
            ),
        ],
        enabled=True,
    )
    # Collection rule has no input conditions, but trackingRules does -> must still fetch inputs
    assert rules_need_inputs([rule]) is True

    cfg = WorkflowWatchConfigSchema(filterEnabled=True, rules=[rule])
    run_main = SimpleNamespace(
        run_id=3001,
        workflow_name="Nightly-A2",
        branch="main",
        event="workflow_dispatch",
        data='{"name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}',
    )
    run_rel = SimpleNamespace(
        run_id=3002,
        workflow_name="Nightly-A3",
        branch="releases/v0.35.0rc",
        event="workflow_dispatch",
        data='{"name": "Nightly-A3", "path": ".github/workflows/schedule_nightly_test_a3.yaml"}',
    )

    assert _resolve_tracking_for_run(cfg, run_main, inputs={"request_id": "presmoke"}) == (True, "presmoke")  # type: ignore[arg-type]
    assert _resolve_tracking_for_run(cfg, run_rel, inputs={"request_id": "rc-check"}) == (True, "releases/v0.35.0rc-rc")  # type: ignore[arg-type]
    assert _resolve_tracking_for_run(cfg, run_main, inputs={"request_id": ""}) == (True, None)  # type: ignore[arg-type]
    # Branch rename rules never drop unmatched runs from failure tracking; unmatched keeps default branch (None).
    assert _resolve_tracking_for_run(cfg, run_main, inputs={"request_id": "ad-hoc"}) == (True, None)  # type: ignore[arg-type]

    # Image build reusable jobs starting with `Build ... / ...` still emit `##[group] Inputs`
    # and must be preferred over top-level `setup-matrix`.
    assert (
        pick_sample_job_id(
            [
                {"id": 501, "name": "setup-matrix", "status": "completed", "conclusion": "success"},
                {
                    "id": 502,
                    "name": "Build nightly-a5 (openeuler) / Build base image (a5-openeuler) / build (arm64)",
                    "status": "completed",
                    "conclusion": "success",
                },
            ]
        )
        == 502
    )

    # Empty branchName entries are ignored, while matching non-empty rename rule still wins.
    rule_with_fallback = rule.model_copy(
        update={
            "trackingRules": [
                WorkflowTrackingRuleSchema(id="fallback", logic="AND", conditions=[], branchName=None),
                WorkflowTrackingRuleSchema(
                    id="custom",
                    logic="AND",
                    conditions=[
                        WorkflowRuleItemSchema(field="input", inputKey="request_id", operator="equals", value="presmoke"),
                    ],
                    branchName="presmoke",
                ),
            ]
        }
    )
    assert resolve_tracking_for_matched_rules(
        [rule_with_fallback],
        head_branch="main",
        event="workflow_dispatch",
        inputs={"request_id": "presmoke"},
    ) == (True, "presmoke")
    assert resolve_tracking_for_matched_rules(
        [rule_with_fallback],
        head_branch="main",
        event="workflow_dispatch",
        inputs={"request_id": "anything-else"},
    ) == (True, None)


@pytest.mark.asyncio
async def test_nightly_data_collector_writes_custom_tracking_branch_with_real_snapshot(monkeypatch) -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    report_date = now.astimezone(timezone(timedelta(hours=8))).date().isoformat()

    cfg = WorkflowWatchConfigSchema(
        defaultRepository="vllm-project/vllm-ascend",
        filterEnabled=True,
        rules=[
            WorkflowWatchRuleSchema(
                id="r-single",
                displayName="Nightly",
                workflowFile="schedule_nightly_test_*.yaml",
                workflowBranch=r"^(main|releases/v0\.3.*)$",
                ruleGroups=[
                    WorkflowRuleGroupSchema(
                        id="g1",
                        logic="AND",
                        conditions=[WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch")],
                    )
                ],
                trackFailures=True,
                trackingRules=[
                    WorkflowTrackingRuleSchema(
                        id="t-presmoke",
                        logic="AND",
                        conditions=[
                            WorkflowRuleItemSchema(field="input", inputKey="request_id", operator="equals", value="presmoke"),
                        ],
                        branchName="presmoke",
                    ),
                    WorkflowTrackingRuleSchema(
                        id="t-default",
                        logic="AND",
                        conditions=[
                            WorkflowRuleItemSchema(field="input", inputKey="request_id", operator="regex", value=r"^$"),
                        ],
                        branchName=None,
                    ),
                ],
                enabled=True,
            )
        ],
    )
    monkeypatch.setattr("collector.nightly_data.get_watch_config", AsyncMock(return_value=cfg))
    monkeypatch.setattr(
        "services.ci_run_sync.load_or_fetch_run_inputs",
        AsyncMock(
            return_value={
                701: SimpleNamespace(inputs_json={"request_id": "presmoke"}, workflow_path=None, head_branch=None, event=None),
                702: SimpleNamespace(inputs_json={"request_id": ""}, workflow_path=None, head_branch=None, event=None),
                703: SimpleNamespace(inputs_json={"request_id": "other"}, workflow_path=None, head_branch=None, event=None),
            }
        ),
    )

    jobs = [
        SimpleNamespace(
            job_id=71,
            run_id=701,
            workflow_name="Nightly-A2",
            job_name="single-node (main, MiniMax-M3-A2.yaml) / MiniMax-M3-A2",
            conclusion="failure",
            started_at=now,
            completed_at=now,
            duration_seconds=60,
            hardware="A2",
            data={"run_attempt": 1, "head_branch": "main"},
        ),
        SimpleNamespace(
            job_id=72,
            run_id=702,
            workflow_name="Nightly-A2",
            job_name="single-node (main, MiniMax-M3-A2.yaml) / MiniMax-M3-A2",
            conclusion="failure",
            started_at=now,
            completed_at=now,
            duration_seconds=60,
            hardware="A2",
            data={"run_attempt": 1, "head_branch": "main"},
        ),
        SimpleNamespace(
            job_id=73,
            run_id=703,
            workflow_name="Nightly-A2",
            job_name="single-node (main, Qwen3-32B-A2.yaml) / Qwen3-32B-A2",
            conclusion="failure",
            started_at=now,
            completed_at=now,
            duration_seconds=60,
            hardware="A2",
            data={"run_attempt": 1, "head_branch": "main"},
        ),
    ]
    workflow_rows = [
        (701, "Nightly-A2", now, now, "main", {"run_attempt": 1, "name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}, "workflow_dispatch"),
        (702, "Nightly-A2", now, now, "main", {"run_attempt": 1, "name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}, "workflow_dispatch"),
        (703, "Nightly-A2", now, now, "main", {"run_attempt": 1, "name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}, "workflow_dispatch"),
    ]
    snapshots = [
        SimpleNamespace(
            report_date=report_date,
            source_branch="main",
            hardware="A2",
            section="single_node",
            workflow_name="Nightly-A2",
            job_name="MiniMax-M3-A2",
            test_model="MiniMax-M3-A2.yaml",
            display_name="MiniMax-M3-A2",
            model_fo="FO-Alice",
            pl="PL-Bob",
            owner=None,
            deployment_type="single-node",
        ),
        SimpleNamespace(
            report_date=report_date,
            source_branch="main",
            hardware="A2",
            section="single_node",
            workflow_name="Nightly-A2",
            job_name="Qwen3-32B-A2",
            test_model="Qwen3-32B-A2.yaml",
            display_name="Qwen3-32B-A2",
            model_fo="FO-Carol",
            pl="PL-Dave",
            owner=None,
            deployment_type="single-node",
        ),
    ]

    class _FakeResult:
        def __init__(self, rows):
            self._rows = rows

        def scalars(self):
            return SimpleNamespace(all=lambda: self._rows)

        def all(self):
            return self._rows

    class _FakeDB:
        def __init__(self, results):
            self._results = list(results)
            self.added = []
            self.commits = 0

        async def execute(self, _stmt):
            return _FakeResult(self._results.pop(0))

        def add(self, obj):
            self.added.append(obj)

        async def commit(self):
            self.commits += 1

    db = _FakeDB([jobs, workflow_rows, snapshots, [], []])
    collector = NightlyDataCollector(db)  # type: ignore[arg-type]
    count = await collector.populate_daily_failure_records()

    # All 3 runs matched the rule with trackFailures=True; run 701 gets renamed branch,
    # while runs 702 & 703 stay tracked on default branch `main`.
    assert count == 3
    by_run = {rec.run_id: rec for rec in db.added}
    assert set(by_run.keys()) == {701, 702, 703}
    # Custom branch name written, while snapshot FO/PL still matched from real branch `main`
    assert by_run[701].source_branch == "presmoke"
    assert by_run[701].model_fo == "FO-Alice"
    assert by_run[701].owner_group_pl == "PL-Bob"
    # Default branch preserved for unmatched rename rules
    assert by_run[702].source_branch == "main"
    assert by_run[702].model_fo == "FO-Alice"
    assert by_run[703].source_branch == "main"


def test_rule_level_branch_alias_reuses_matched_rule_and_input_variables() -> None:
    from services.ci_run_sync import extract_renamed_branch, stamp_renamed_branch

    alias_only_rule = WorkflowWatchRuleSchema(
        id="r-input-var",
        displayName="Input Branch",
        workflowFile="schedule_nightly_test_*.yaml",
        workflowBranch="main",
        ruleGroups=[
            WorkflowRuleGroupSchema(
                id="g1",
                logic="AND",
                conditions=[
                    WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                ],
            )
        ],
        branchAlias="{input.vllm_ascend_branch}-{input.request_id}",
        trackFailures=True,
        participateAggregation=True,
        enabled=True,
    )
    # Even when ruleGroups has no `input` condition, `{input.xxx}` in branchAlias triggers collection-side input fetch
    assert rules_need_inputs([alias_only_rule]) is True

    cfg = WorkflowWatchConfigSchema(
        defaultRepository="vllm-project/vllm-ascend",
        filterEnabled=True,
        rules=[
            WorkflowWatchRuleSchema(
                id="r-presmoke",
                displayName="Presmoke",
                workflowFile="schedule_nightly_test_*.yaml",
                workflowBranch=r"^(main|releases/v0\.3.*)$",
                ruleGroups=[
                    WorkflowRuleGroupSchema(
                        id="g1",
                        logic="AND",
                        conditions=[
                            WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                            WorkflowRuleItemSchema(
                                field="input",
                                inputKey="request_id",
                                operator="equals",
                                value="presmoke",
                            ),
                        ],
                    )
                ],
                branchAlias="{branch}-{input.request_id}",
                trackFailures=True,
                participateAggregation=True,
                enabled=True,
            ),
            WorkflowWatchRuleSchema(
                id="r-default",
                displayName="Nightly Default",
                workflowFile="schedule_nightly_test_*.yaml",
                workflowBranch=r"^(main|releases/v0\.3.*)$",
                ruleGroups=[
                    WorkflowRuleGroupSchema(
                        id="g1",
                        logic="AND",
                        conditions=[
                            WorkflowRuleItemSchema(field="event", operator="equals", value="workflow_dispatch"),
                            WorkflowRuleItemSchema(
                                field="input",
                                inputKey="request_id",
                                operator="equals",
                                value="''",
                            ),
                        ],
                    )
                ],
                branchAlias=None,
                trackFailures=True,
                participateAggregation=True,
                enabled=True,
            ),
        ],
    )
    run_main = SimpleNamespace(
        run_id=4001,
        workflow_name="Nightly-A2",
        branch="main",
        event="workflow_dispatch",
        data='{"name": "Nightly-A2", "path": ".github/workflows/schedule_nightly_test_a2.yaml"}',
    )
    run_rel = SimpleNamespace(
        run_id=4002,
        workflow_name="Nightly-A3",
        branch="releases/v0.35.0rc",
        event="workflow_dispatch",
        data='{"name": "Nightly-A3", "path": ".github/workflows/schedule_nightly_test_a3.yaml"}',
    )
    assert _resolve_tracking_for_run(cfg, run_main, inputs={"request_id": "presmoke"}) == (
        True,
        "main-presmoke",
    )  # type: ignore[arg-type]
    assert _resolve_tracking_for_run(cfg, run_rel, inputs={"request_id": "presmoke"}) == (
        True,
        "releases/v0.35.0rc-presmoke",
    )  # type: ignore[arg-type]
    assert _resolve_tracking_for_run(cfg, run_main, inputs={"request_id": ""}) == (
        True,
        None,
    )  # type: ignore[arg-type]
    assert _resolve_tracking_for_run(cfg, run_main, inputs={"request_id": "ad-hoc"}) == (
        False,
        None,
    )  # type: ignore[arg-type]

    # Missing or empty referenced input variable cleanly falls back to default branch (None)
    cfg_input_only = WorkflowWatchConfigSchema(filterEnabled=True, rules=[alias_only_rule])
    assert _resolve_tracking_for_run(
        cfg_input_only,
        run_main,
        inputs={"vllm_ascend_branch": "releases/v0.35.0rc", "request_id": "smoke"},
    ) == (True, "releases/v0.35.0rc-smoke")  # type: ignore[arg-type]
    assert _resolve_tracking_for_run(
        cfg_input_only,
        run_main,
        inputs={"vllm_ascend_branch": "releases/v0.35.0rc", "request_id": ""},
    ) == (True, None)  # type: ignore[arg-type]
    assert _resolve_tracking_for_run(cfg_input_only, run_main, inputs=None) == (
        True,
        None,
    )  # type: ignore[arg-type]

    # Both `{input.xxx}` and `{inputs.xxx}` are accepted
    plural_rule = alias_only_rule.model_copy(update={"branchAlias": "presmoke-{inputs.vllm_ascend_branch}"})
    assert rules_need_inputs([plural_rule]) is True
    cfg_plural = WorkflowWatchConfigSchema(filterEnabled=True, rules=[plural_rule])
    assert _resolve_tracking_for_run(
        cfg_plural,
        run_main,
        inputs={"vllm_ascend_branch": "releases/v0.35.0rc"},
    ) == (True, "presmoke-releases/v0.35.0rc")  # type: ignore[arg-type]

    # Collection-side dashboard_evidence stamp / extract round-trip
    stamped = stamp_renamed_branch({"name": "Nightly-A2"}, "releases/v0.35.0rc-smoke")
    assert extract_renamed_branch(stamped) == "releases/v0.35.0rc-smoke"
    cleared = stamp_renamed_branch(stamped, None)
    assert extract_renamed_branch(cleared) is None


@pytest.mark.asyncio
async def test_collector_skips_unchanged_completed_failure_runs_and_reruns_when_updated() -> None:
    import json

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from infrastructure.persistence.models import (
        CIJob,
        CIResult,
        DailyFailureRecord,
        NightlyTestCase,
        WorkflowConfig,
    )
    from infrastructure.persistence.models.ci_workflow_watch import (
        CIRunInputsCache,
        CIWorkflowWatchConfig,
    )
    from infrastructure.tasks.sync_progress import SyncProgress

    class _SyncToAsyncDB:
        def __init__(self, session):
            self._s = session

        async def execute(self, stmt, *args, **kwargs):
            return self._s.execute(stmt, *args, **kwargs)

        async def get(self, entity, ident):
            return self._s.get(entity, ident)

        def add(self, obj):
            self._s.add(obj)

        async def flush(self):
            self._s.flush()

        async def commit(self):
            self._s.commit()

        async def close(self):
            self._s.close()

    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        CIWorkflowWatchConfig.__table__.create(conn, checkfirst=True)
        CIRunInputsCache.__table__.create(conn, checkfirst=True)
        WorkflowConfig.__table__.create(conn, checkfirst=True)
        CIResult.__table__.create(conn, checkfirst=True)
        CIJob.__table__.create(conn, checkfirst=True)
        DailyFailureRecord.__table__.create(conn, checkfirst=True)
        NightlyTestCase.__table__.create(conn, checkfirst=True)
    db = _SyncToAsyncDB(sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)())
    try:
        now_aware = datetime.now(UTC).replace(microsecond=0)
        now_dt = now_aware.replace(tzinfo=None)
        now_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        later_iso = (now_dt + timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")

        # Pre-seed two completed failure runs with existing jobs
        for rid in (9001, 9002):
            db.add(
                CIResult(
                    workflow_name="Nightly-A2",
                    run_id=rid,
                    run_number=rid,
                    status="completed",
                    conclusion="failure",
                    event="workflow_dispatch",
                    branch="main",
                    started_at=now_dt,
                    completed_at=now_dt,
                    data=json.dumps({"run_attempt": 1, "name": "Nightly-A2"}),
                )
            )
            db.add(
                CIJob(
                    job_id=rid * 10,
                    run_id=rid,
                    workflow_name="Nightly-A2",
                    job_name="single-node (main, Qwen.yaml) / Qwen",
                    status="completed",
                    conclusion="failure",
                    data=json.dumps({"run_attempt": 1}),
                )
            )
        await db.commit()

        # Run 9001 is unchanged; Run 9002 was rerun (run_attempt=2, updated_at moved forward)
        github = SimpleNamespace(
            owner="vllm-project",
            repo="vllm-ascend",
            get_workflow_runs=AsyncMock(
                return_value=[
                    {
                        "id": 9001,
                        "name": "Nightly-A2",
                        "path": ".github/workflows/schedule_nightly_test_a2.yaml",
                        "head_branch": "main",
                        "event": "workflow_dispatch",
                        "status": "completed",
                        "conclusion": "failure",
                        "run_attempt": 1,
                        "created_at": now_iso,
                        "updated_at": now_iso,
                    },
                    {
                        "id": 9002,
                        "name": "Nightly-A2",
                        "path": ".github/workflows/schedule_nightly_test_a2.yaml",
                        "head_branch": "main",
                        "event": "workflow_dispatch",
                        "status": "completed",
                        "conclusion": "failure",
                        "run_attempt": 2,
                        "created_at": now_iso,
                        "updated_at": later_iso,
                    },
                ]
            ),
            get_job_list=AsyncMock(return_value=[]),
            get_job_logs=AsyncMock(side_effect=AssertionError("full job logs must not be fetched during sync")),
        )
        watch_cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-a2",
                    workflowFile="schedule_nightly_test_a2.yaml",
                    workflowBranch="main",
                    enabled=True,
                )
            ],
        )
        collector = CICollector(github, db)  # type: ignore[arg-type]
        collector._collect_jobs = AsyncMock(return_value=0)  # type: ignore[method-assign]
        await collector._collect_single_workflow(
            "schedule_nightly_test_a2.yaml",
            since=now_aware - timedelta(days=1),
            max_runs=50,
            force_full_refresh=False,
            progress=SyncProgress(),
            watch_config=watch_cfg,
            preferred_display_name="Nightly-A2",
        )
        # Only 9002 (changed rerun) fetched jobs; 9001 (unchanged completed failure) was skipped
        assert [call.args[0] for call in github.get_job_list.await_args_list] == [9002]
        assert github.get_job_logs.await_count == 0
    finally:
        await db.close()
        engine.dispose()


def test_run_name_rule_matches_without_inputs_and_supports_glob_and_regex() -> None:
    from services.ci_run_sync import (
        match_watch_rules_for_run,
        rule_could_match_without_inputs,
    )
    from services.ci_workflow_watch import evaluate_watch_rules, rules_need_inputs

    glob_rule = WorkflowWatchRuleSchema(
        id="r-scheduled-glob",
        workflowFile="schedule_nightly_test_*.yaml",
        workflowBranch=r"^(main|releases/v0\.3.*)$",
        ruleGroups=[
            WorkflowRuleGroupSchema(
                id="g1",
                logic="AND",
                conditions=[
                    WorkflowRuleItemSchema(
                        field="run_name",
                        operator="equals",
                        value="Nightly-*(scheduled)",
                    ),
                ],
            )
        ],
        participateAggregation=True,
        trackFailures=True,
        enabled=True,
    )
    regex_rule = WorkflowWatchRuleSchema(
        id="r-scheduled-regex",
        workflowFile="schedule_nightly_test_*.yaml",
        workflowBranch="main",
        ruleGroups=[
            WorkflowRuleGroupSchema(
                id="g1",
                logic="AND",
                conditions=[
                    WorkflowRuleItemSchema(
                        field="run_name",
                        operator="regex",
                        value=r"^Nightly-[A-Za-z0-9-]+\s+\(scheduled\)$",
                    ),
                    WorkflowRuleItemSchema(
                        field="run_name",
                        operator="not_contains",
                        value="(PR)",
                    ),
                ],
            )
        ],
        participateAggregation=True,
        trackFailures=True,
        enabled=True,
    )

    # Matching by run_name must NOT require downloading GitHub job logs for inputs
    assert rules_need_inputs([glob_rule, regex_rule]) is False

    # Queued scheduled run with inputs=None matches immediately
    assert rule_could_match_without_inputs(
        glob_rule,
        workflow_name="Nightly-A3",
        display_name="Nightly-A3 (scheduled)",
        workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
        head_branch="releases/v0.34.0",
        event="workflow_dispatch",
    ) is True
    assert rule_could_match_without_inputs(
        glob_rule,
        workflow_name="Nightly-A3",
        display_name="Nightly-A3 (PR) 27642",
        workflow_path=".github/workflows/schedule_nightly_test_a3.yaml",
        head_branch="releases/v0.34.0",
        event="workflow_dispatch",
    ) is False

    cfg = WorkflowWatchConfigSchema(
        defaultRepository="vllm-project/vllm-ascend",
        filterEnabled=True,
        rules=[glob_rule, regex_rule],
    )
    matched_sched = match_watch_rules_for_run(
        cfg,
        workflow_name="Nightly-A3-560T",
        display_name="Nightly-A3-560T (scheduled)",
        workflow_path=".github/workflows/schedule_nightly_test_a3_560t.yaml",
        head_branch="main",
        event="workflow_dispatch",
        inputs=None,
    )
    assert [r.id for r in matched_sched] == ["r-scheduled-glob", "r-scheduled-regex"]

    matched_pr = match_watch_rules_for_run(
        cfg,
        workflow_name="Nightly-A3-560T",
        display_name="Nightly-A3-560T (PR) 27439",
        workflow_path=".github/workflows/schedule_nightly_test_a3_560t.yaml",
        head_branch="main",
        event="workflow_dispatch",
        inputs=None,
    )
    assert matched_pr == []

    assert evaluate_watch_rules(
        cfg,
        workflow_name="Nightly-A5",
        display_name="Nightly-A5 (scheduled)",
        workflow_path=".github/workflows/schedule_nightly_test_a5.yaml",
        head_branch="releases/v0.34.0",
        event="workflow_dispatch",
        inputs=None,
    ) is True
    assert evaluate_watch_rules(
        cfg,
        workflow_name="Nightly-A5",
        display_name="Nightly-A5 (Daily)",
        workflow_path=".github/workflows/schedule_nightly_test_a5.yaml",
        head_branch="releases/v0.34.0",
        event="workflow_dispatch",
        inputs=None,
    ) is False
