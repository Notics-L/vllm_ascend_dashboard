"""Unit tests for regex & glob matching on workflowFile and workflowBranch rules."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from collector.ci import CICollector
from services.ci_run_sync import match_watch_rules_for_run, rule_could_match_without_inputs
from services.ci_workflow_watch import (
    WorkflowRuleGroupSchema,
    WorkflowRuleItemSchema,
    WorkflowWatchConfigSchema,
    WorkflowWatchRuleSchema,
    evaluate_watch_rules,
    is_workflow_file_pattern,
    rule_matches_branch,
    rule_matches_workflow,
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
