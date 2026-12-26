"""Backend service for CI Workflow Status watch rules, YAML inputs sync, and 32KB Range log Inputs parsing."""

from __future__ import annotations

import asyncio
import fnmatch
import logging
import re
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import httpx
import yaml
from pydantic import BaseModel, Field, field_validator, model_validator

_REGEX_META_RE = re.compile(r"[\^$()\[\]{}|+\\]|\.\*|\.\+")


def _is_regex_pattern(pattern: str) -> bool:
    return bool(_REGEX_META_RE.search(pattern))


def is_workflow_file_pattern(pattern: str) -> bool:
    cleaned = (pattern or "").strip()
    if not cleaned:
        return False
    return _is_regex_pattern(cleaned) or "*" in cleaned or "?" in cleaned


def rule_matches_branch(rule_branch: str | None, actual_branch: str | None) -> bool:
    """Match a workflow run's head_branch against literal, glob (*, ?), or regex rule_branch."""
    pattern = (rule_branch or "").strip()
    if not pattern or pattern == "*":
        return True
    actual = (actual_branch or "").strip()
    if _is_regex_pattern(pattern):
        try:
            return re.search(pattern, actual, re.IGNORECASE) is not None
        except re.error:
            return False
    if "*" in pattern or "?" in pattern:
        return fnmatch.fnmatchcase(actual.lower(), pattern.lower())
    return actual.lower() == pattern.lower()
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients.github_http import GitHubAsyncClient
from infrastructure.core.github_credentials import global_github_credential
from infrastructure.persistence.models.ci_workflow_watch import (
    CIRunInputsCache,
    CIWorkflowWatchConfig,
)

logger = logging.getLogger(__name__)

RuleFieldType = Literal["workflow_branch", "event", "input", "run_name"]
RuleOperator = Literal["equals", "not_equals", "contains", "not_contains", "prefix", "regex"]
RuleLogic = Literal["AND", "OR"]

_TIMESTAMP_RE = re.compile(r"^\ufeff?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?")
_USES_BRANCH_RE = re.compile(r"Uses:\s+\S+@refs/heads/([^\s(]+)")
_INPUTS_GROUP_RE = re.compile(r"^##\[group\]\s*Inputs$", re.IGNORECASE)
_TOPLEVEL_SETUP_JOB_RE = re.compile(
    r"^(parse\b|export\b|build\b|setup\b|prepare\b|cleanup\b|notify\b|summary\b|report\b|remove node)",
    re.IGNORECASE,
)

DEFAULT_WATCH_RULES: list[dict[str, Any]] = [
    {
        "id": "rule-nightly-a2",
        "repository": "vllm-project/vllm-ascend",
        "workflowFile": "schedule_nightly_test_a2.yaml",
        "workflowBranch": "main",
        "displayName": "Nightly-A2",
        "rules": [{"field": "event", "operator": "equals", "value": "schedule"}],
        "trackFailures": True,
        "participateStats": True,
        "enabled": True,
    },
    {
        "id": "rule-nightly-a3",
        "repository": "vllm-project/vllm-ascend",
        "workflowFile": "schedule_nightly_test_a3.yaml",
        "workflowBranch": "main",
        "displayName": "Nightly-A3",
        "rules": [{"field": "event", "operator": "equals", "value": "schedule"}],
        "trackFailures": True,
        "participateStats": True,
        "enabled": True,
    },
    {
        "id": "rule-nightly-a3-560t",
        "repository": "vllm-project/vllm-ascend",
        "workflowFile": "schedule_nightly_test_a3_560t.yaml",
        "workflowBranch": "main",
        "displayName": "Nightly-A3-560T",
        "rules": [{"field": "event", "operator": "equals", "value": "schedule"}],
        "trackFailures": True,
        "participateStats": True,
        "enabled": True,
    },
    {
        "id": "rule-nightly-a5",
        "repository": "vllm-project/vllm-ascend",
        "workflowFile": "schedule_nightly_test_a5.yaml",
        "workflowBranch": "main",
        "displayName": "Nightly-A5",
        "rules": [{"field": "event", "operator": "equals", "value": "schedule"}],
        "trackFailures": True,
        "participateStats": True,
        "enabled": True,
    },
    {
        "id": "rule-nightly-310p",
        "repository": "vllm-project/vllm-ascend",
        "workflowFile": "schedule_nightly_test_310p.yaml",
        "workflowBranch": "main",
        "displayName": "Nightly-310P",
        "rules": [{"field": "event", "operator": "equals", "value": "schedule"}],
        "trackFailures": True,
        "participateStats": True,
        "enabled": True,
    },
    {
        "id": "rule-nightly-image",
        "repository": "vllm-project/vllm-ascend",
        "workflowFile": "schedule_nightly_image_build_with_base.yaml",
        "workflowBranch": "main",
        "displayName": "Nightly Image Build (with base)",
        "rules": [
            {"field": "event", "operator": "equals", "value": "workflow_dispatch"},
            {"field": "input", "inputKey": "isolated_build", "operator": "equals", "value": "false"},
        ],
        "trackFailures": False,
        "participateStats": False,
        "enabled": True,
    },
]


class WorkflowRuleItemSchema(BaseModel):
    field: RuleFieldType
    inputKey: str | None = None
    operator: RuleOperator = "equals"
    value: str = ""


class WorkflowRuleGroupSchema(BaseModel):
    id: str = "group-1"
    logic: RuleLogic = "AND"
    conditions: list[WorkflowRuleItemSchema] = Field(default_factory=list)


class WorkflowTrackingRuleSchema(BaseModel):
    """Independent failure-tracking rule attached to a WorkflowWatchRule."""

    id: str = "track-1"
    logic: RuleLogic = "AND"
    conditions: list[WorkflowRuleItemSchema] = Field(default_factory=list)
    branchName: str | None = Field(default=None, max_length=100)


class WorkflowWatchRuleSchema(BaseModel):
    id: str
    repository: str = "vllm-project/vllm-ascend"
    workflowFile: str
    workflowBranch: str = "main"
    displayName: str | None = None
    groupLogic: RuleLogic = "OR"
    ruleGroups: list[WorkflowRuleGroupSchema] = Field(default_factory=list)
    rules: list[WorkflowRuleItemSchema] = Field(default_factory=list)
    branchAlias: str | None = Field(default=None, max_length=100)
    trackFailures: bool = True
    participateStats: bool | None = None
    trackingRules: list[WorkflowTrackingRuleSchema] = Field(default_factory=list)
    participateAggregation: bool = False
    enabled: bool = True

    @model_validator(mode="after")
    def normalize_participate_stats(self) -> WorkflowWatchRuleSchema:
        """Enforce `participateStats` as a sub-switch under `trackFailures`.

        - When `trackFailures` is False, `participateStats` is always False.
        - When `trackFailures` is True and `participateStats` was omitted (legacy rules),
          default to True to preserve existing statistics behavior.
        """
        if not self.trackFailures:
            self.participateStats = False
        elif self.participateStats is None:
            self.participateStats = True
        else:
            self.participateStats = bool(self.participateStats)
        return self

    @field_validator("workflowFile")
    @classmethod
    def validate_workflow_file_pattern(cls, v: str) -> str:
        cleaned = (v or "").strip()
        if cleaned and _is_regex_pattern(cleaned):
            try:
                re.compile(cleaned)
            except re.error as exc:
                raise ValueError(f"Workflow 文件正则表达式无效: {exc}") from exc
        return cleaned

    @field_validator("workflowBranch")
    @classmethod
    def validate_workflow_branch_pattern(cls, v: str) -> str:
        cleaned = (v or "").strip()
        if cleaned and _is_regex_pattern(cleaned):
            try:
                re.compile(cleaned)
            except re.error as exc:
                raise ValueError(f"Workflow 分支正则表达式无效: {exc}") from exc
        return cleaned


def effective_rule_groups(rule: WorkflowWatchRuleSchema) -> list[WorkflowRuleGroupSchema]:
    """Return non-empty rule groups, auto-upgrading legacy flat `rules` to one AND group."""
    groups = [g for g in rule.ruleGroups if g.conditions]
    if groups:
        return groups
    if rule.rules:
        return [WorkflowRuleGroupSchema(id="group-1", logic="AND", conditions=rule.rules)]
    return []


_BRANCH_INPUT_VAR_RE = re.compile(r"\{\s*inputs?\.([A-Za-z0-9_.\-]+)\s*\}", re.IGNORECASE)


def branch_template_needs_inputs(template: str | None) -> bool:
    """Return True if a branch rename template references `{input.<key>}` variables."""
    return bool(template and _BRANCH_INPUT_VAR_RE.search(template))


def rules_need_inputs(rules: list[WorkflowWatchRuleSchema]) -> bool:
    """Return True if any enabled rule references an `input` condition or `{input.<key>}` branch rename."""
    for rule in rules:
        if not rule.enabled:
            continue
        if branch_template_needs_inputs(rule.branchAlias):
            return True
        for group in effective_rule_groups(rule):
            if any(item.field == "input" for item in group.conditions):
                return True
        for tr in rule.trackingRules:
            if branch_template_needs_inputs(tr.branchName):
                return True
            if any(item.field == "input" for item in tr.conditions):
                return True
    return False


def watch_config_has_custom_tracking_branches(config: WorkflowWatchConfigSchema) -> bool:
    """Return True if any enabled rule defines a custom branch rename alias."""
    for rule in config.rules:
        if not rule.enabled:
            continue
        if (rule.branchAlias or "").strip():
            return True
        for tr in rule.trackingRules:
            if (tr.branchName or "").strip():
                return True
    return False


# TEMPORARY HARDCODED CONVERSION RULE (remove once upstream nightly test
# workflows stop converting `releases/<ver>` -> `releases-<ver>` via `tr '/' '-'`):
# `schedule_nightly_test_*.yaml` rewrites `inputs.vllm_ascend_branch` from
# `releases/v0.34.0` to `releases-v0.34.0` before passing it into reusable test
# jobs, whereas `schedule_nightly_image_build_with_base.yaml` keeps `releases/v0.34.0`.
# Restoring `releases-<ver>` -> `releases/<ver>` (standalone or prefixed, e.g.
# `presmoke-releases-v0.34.0` -> `presmoke-releases/v0.34.0`) keeps branch cards,
# workflow lists, and failure tracking unified.
_HARDCODED_HYPHEN_RELEASE_BRANCH_RE = re.compile(
    r"(^|[-_/])releases-(v\d+(?:\.\d+)+(?:[-._A-Za-z0-9]*)?)$",
    re.IGNORECASE,
)


def normalize_hyphen_release_branch(raw: str | None) -> str | None:
    """Hardcoded conversion: normalize `releases-<ver>` hyphen back to `releases/<ver>`."""
    cleaned = (raw or "").strip()
    if not cleaned:
        return None
    return _HARDCODED_HYPHEN_RELEASE_BRANCH_RE.sub(r"\1releases/\2", cleaned)


def resolve_tracking_branch_name(
    branch_name_template: str | None,
    head_branch: str | None,
    inputs: dict[str, str] | None = None,
) -> str | None:
    """Expand an optional branch rename template supporting `{branch}` and `{input.<key>}`."""
    raw = (branch_name_template or "").strip()
    if not raw:
        return None
    if _BRANCH_INPUT_VAR_RE.search(raw):
        if inputs is None:
            return None
        missing_var = False

        def _replace_input(match: re.Match[str]) -> str:
            nonlocal missing_var
            key = match.group(1)
            val = normalize_hyphen_release_branch(str(inputs.get(key, ""))) or ""
            if not val:
                missing_var = True
                return ""
            return val

        raw = _BRANCH_INPUT_VAR_RE.sub(_replace_input, raw)
        if missing_var:
            return None
    if "{branch}" in raw:
        branch_val = normalize_hyphen_release_branch(head_branch) or "main"
        raw = raw.replace("{branch}", branch_val)
    cleaned = normalize_hyphen_release_branch(raw)
    return cleaned[:100] if cleaned else None


class WorkflowWatchConfigSchema(BaseModel):
    defaultRepository: str | None = Field(default=None, max_length=255)
    syncIntervalMinutes: int = Field(default=0, ge=0, le=1440)
    nightlySyncIntervalMinutes: int = Field(default=0, ge=0, le=1440)
    nightlySyncBranchPatterns: str | None = Field(default=None, max_length=500)
    syncDaysBack: int = Field(default=0, ge=0, le=90)
    syncSinceAt: datetime | None = None
    retentionDays: int = Field(default=1, ge=1, le=3650)
    failureTrackingRetentionDays: int = Field(default=1, ge=1, le=3650)
    filterEnabled: bool = False
    rules: list[WorkflowWatchRuleSchema] = Field(default_factory=list)
    updatedBy: str | None = None
    updatedAt: datetime | None = None

    @field_validator("defaultRepository")
    @classmethod
    def validate_default_repository(cls, v: str | None) -> str | None:
        cleaned = (v or "").strip()
        if not cleaned:
            return None
        if not re.match(r"^[^/\s]+/[^/\s]+$", cleaned):
            raise ValueError("代码仓格式须为 owner/repo")
        return cleaned

    @field_validator("nightlySyncBranchPatterns")
    @classmethod
    def validate_nightly_branch_regex(cls, v: str | None) -> str | None:
        cleaned = (v or "").strip()
        if not cleaned:
            return None
        for line in cleaned.splitlines():
            expr = line.strip()
            if not expr:
                continue
            try:
                re.compile(expr)
            except re.error as exc:
                raise ValueError(f"同步分支正则表达式无效: {exc}") from exc
        return cleaned


class WorkflowYamlInputSchema(BaseModel):
    name: str
    description: str = ""
    type: str = "string"
    default: str | None = None
    options: list[str] = Field(default_factory=list)


async def get_watch_config(db: AsyncSession) -> WorkflowWatchConfigSchema:
    row = await db.get(CIWorkflowWatchConfig, 1) if hasattr(db, "get") else None
    if row is None:
        return WorkflowWatchConfigSchema(
            defaultRepository=None,
            syncIntervalMinutes=0,
            nightlySyncIntervalMinutes=0,
            nightlySyncBranchPatterns=None,
            syncDaysBack=0,
            syncSinceAt=None,
            retentionDays=1,
            failureTrackingRetentionDays=1,
            filterEnabled=False,
            rules=[],
        )
    raw_rules = row.rules_json if isinstance(row.rules_json, list) else []
    parsed_rules: list[WorkflowWatchRuleSchema] = []
    for item in raw_rules:
        try:
            parsed = WorkflowWatchRuleSchema.model_validate(item)
            if not parsed.ruleGroups and parsed.rules:
                parsed.ruleGroups = [
                    WorkflowRuleGroupSchema(id="group-1", logic="AND", conditions=parsed.rules)
                ]
            parsed_rules.append(parsed)
        except Exception:  # noqa: BLE001
            continue
    return WorkflowWatchConfigSchema(
        defaultRepository=(row.default_repository or "").strip() or None,
        syncIntervalMinutes=max(0, min(1440, int(row.sync_interval_minutes))) if row.sync_interval_minutes is not None else 0,
        nightlySyncIntervalMinutes=(
            max(0, min(1440, int(row.nightly_sync_interval_minutes)))
            if row.nightly_sync_interval_minutes is not None
            else 0
        ),
        nightlySyncBranchPatterns=(row.nightly_sync_branch_patterns or "").strip() or None,
        syncDaysBack=max(0, min(90, int(row.sync_days_back))) if row.sync_days_back is not None else 0,
        syncSinceAt=row.sync_since_at,
        retentionDays=max(1, min(3650, int(row.retention_days))) if row.retention_days is not None else 1,
        failureTrackingRetentionDays=(
            max(1, min(3650, int(row.failure_tracking_retention_days)))
            if row.failure_tracking_retention_days is not None
            else 1
        ),
        filterEnabled=bool(row.filter_enabled),
        rules=parsed_rules,
        updatedBy=row.updated_by,
        updatedAt=row.updated_at,
    )


def _clean_rule_items(items: list[WorkflowRuleItemSchema]) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for item in items:
        val = item.value.strip()
        key = (item.inputKey or "").strip() if item.field == "input" else None
        if not val:
            continue
        if item.field == "input" and not key:
            continue
        cleaned.append({
            "field": item.field,
            "inputKey": key,
            "operator": item.operator,
            "value": val,
        })
    return cleaned


async def save_watch_config(
    db: AsyncSession,
    payload: WorkflowWatchConfigSchema,
    updated_by: str | None = None,
) -> WorkflowWatchConfigSchema:
    default_repo = (payload.defaultRepository or "").strip() or None
    normalized_rules: list[dict[str, Any]] = []
    for rule in payload.rules:
        cleaned_groups: list[dict[str, Any]] = []
        if rule.ruleGroups:
            for idx, group in enumerate(rule.ruleGroups):
                cleaned_conds = _clean_rule_items(group.conditions)
                if not cleaned_conds:
                    continue
                cleaned_groups.append({
                    "id": group.id.strip() or f"group-{idx + 1}",
                    "logic": "OR" if group.logic == "OR" else "AND",
                    "conditions": cleaned_conds,
                })
        elif rule.rules:
            cleaned_legacy = _clean_rule_items(rule.rules)
            if cleaned_legacy:
                cleaned_groups.append({
                    "id": "group-1",
                    "logic": "AND",
                    "conditions": cleaned_legacy,
                })

        cleaned_tracking_rules: list[dict[str, Any]] = []
        for idx, tr in enumerate(rule.trackingRules or []):
            cleaned_conds = _clean_rule_items(tr.conditions)
            cleaned_branch = (tr.branchName or "").strip()[:100] or None
            cleaned_tracking_rules.append({
                "id": (tr.id or "").strip() or f"track-{idx + 1}",
                "logic": "OR" if tr.logic == "OR" else "AND",
                "conditions": cleaned_conds,
                "branchName": cleaned_branch,
            })

        flattened_rules = [cond for g in cleaned_groups for cond in g["conditions"]]
        cleaned_branch_alias = (rule.branchAlias or "").strip()[:100] or None
        normalized_rules.append({
            "id": rule.id.strip() or f"rule-{len(normalized_rules) + 1}",
            "repository": (rule.repository or "").strip() or (default_repo or ""),
            "workflowFile": rule.workflowFile.strip(),
            "workflowBranch": (rule.workflowBranch or "").strip() or "main",
            "displayName": (rule.displayName or "").strip() or None,
            "groupLogic": "AND" if rule.groupLogic == "AND" else "OR",
            "ruleGroups": cleaned_groups,
            "rules": flattened_rules,
            "branchAlias": cleaned_branch_alias,
            "trackFailures": bool(rule.trackFailures),
            "participateStats": bool(rule.trackFailures and rule.participateStats),
            "trackingRules": cleaned_tracking_rules,
            "participateAggregation": bool(rule.participateAggregation),
            "enabled": bool(rule.enabled),
        })

    row = await db.get(CIWorkflowWatchConfig, 1)
    now = datetime.now(UTC).replace(tzinfo=None)
    sync_interval = max(0, min(1440, int(payload.syncIntervalMinutes or 0)))
    nightly_sync_interval = max(0, min(1440, int(payload.nightlySyncIntervalMinutes or 0)))
    nightly_branch_patterns = (payload.nightlySyncBranchPatterns or "").strip() or None
    sync_days_back = max(0, min(90, int(payload.syncDaysBack or 0)))
    retention_days = max(1, min(3650, int(payload.retentionDays or 1)))
    failure_retention_days = max(1, min(3650, int(payload.failureTrackingRetentionDays or 1)))
    if row is None:
        sync_since_at = now if sync_days_back == 0 else None
        row = CIWorkflowWatchConfig(
            id=1,
            default_repository=default_repo,
            sync_interval_minutes=sync_interval,
            nightly_sync_interval_minutes=nightly_sync_interval,
            nightly_sync_branch_patterns=nightly_branch_patterns,
            sync_days_back=sync_days_back,
            sync_since_at=sync_since_at,
            retention_days=retention_days,
            failure_tracking_retention_days=failure_retention_days,
            filter_enabled=bool(payload.filterEnabled),
            rules_json=normalized_rules,
            updated_by=updated_by,
            updated_at=now,
        )
        db.add(row)
    else:
        prev_days_back = row.sync_days_back
        if sync_days_back == 0:
            if prev_days_back != 0 or row.sync_since_at is None:
                row.sync_since_at = now
        else:
            row.sync_since_at = None
        row.default_repository = default_repo
        row.sync_interval_minutes = sync_interval
        row.nightly_sync_interval_minutes = nightly_sync_interval
        row.nightly_sync_branch_patterns = nightly_branch_patterns
        row.sync_days_back = sync_days_back
        row.retention_days = retention_days
        row.failure_tracking_retention_days = failure_retention_days
        row.filter_enabled = bool(payload.filterEnabled)
        row.rules_json = normalized_rules
        row.updated_by = updated_by
        row.updated_at = now
    await db.commit()
    try:
        from apscheduler.triggers.interval import IntervalTrigger

        from scheduler.service import scheduler_service

        if sync_interval > 0 and scheduler_service.scheduler.running and scheduler_service.scheduler.get_job("ci_data_sync"):
            scheduler_service.scheduler.reschedule_job(
                "ci_data_sync",
                trigger=IntervalTrigger(minutes=sync_interval),
            )
        if nightly_sync_interval > 0 and scheduler_service.scheduler.running and scheduler_service.scheduler.get_job("nightly_data_sync"):
            scheduler_service.scheduler.reschedule_job(
                "nightly_data_sync",
                trigger=IntervalTrigger(minutes=nightly_sync_interval),
            )
            logger.info("Rescheduled ci_data_sync interval to %s minutes", sync_interval)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Skipped live reschedule of ci_data_sync: %s", exc)
    return await get_watch_config(db)


async def fetch_workflow_yaml_inputs(
    db: AsyncSession,
    repository: str,
    workflow_file: str,
    branch: str = "main",
) -> tuple[str | None, list[WorkflowYamlInputSchema]]:
    """Fetch .github/workflows/<file> at <branch> and parse on.workflow_dispatch/workflow_call inputs."""
    _ = db
    repo = repository.strip()
    wf_file = workflow_file.strip().lstrip("/")
    if not wf_file.startswith(".github/workflows/"):
        path = f".github/workflows/{wf_file}"
    else:
        path = wf_file
    ref = branch.strip() or "main"

    cred = global_github_credential(prefer_environment=True)
    headers = {
        "Accept": "application/vnd.github.raw",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    endpoint = f"/repos/{repo}/contents/{path}"
    raw_yaml = ""
    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            async with GitHubAsyncClient(
                audit_source="ci_workflow_watch",
                credential=cred,
                timeout=20.0,
            ) as client:
                resp = await client.get(endpoint, params={"ref": ref}, headers=headers)
                if resp.status_code == 401 and cred:
                    # Fallback to unauthenticated request for public repositories
                    async with GitHubAsyncClient(
                        audit_source="ci_workflow_watch",
                        credential=global_github_credential(candidate=""),
                        timeout=20.0,
                    ) as anon_client:
                        resp = await anon_client.get(endpoint, params={"ref": ref}, headers=headers)
                resp.raise_for_status()
                raw_yaml = resp.text
                last_exc = None
                break
        except httpx.HTTPStatusError:
            raise
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            if attempt < 2:
                await asyncio.sleep(0.5 * (attempt + 1))
    if last_exc is not None:
        raise RuntimeError(f"{type(last_exc).__name__}: {last_exc}") from last_exc

    parsed = yaml.safe_load(raw_yaml) or {}
    if not isinstance(parsed, dict):
        return None, []

    workflow_name = parsed.get("name") if isinstance(parsed.get("name"), str) else None
    # PyYAML parses unquoted `on:` as boolean True
    on_block = parsed.get("on") if "on" in parsed else parsed.get(True)
    raw_inputs: dict[str, Any] = {}
    if isinstance(on_block, dict):
        for trigger_key in ("workflow_dispatch", "workflow_call"):
            trigger_val = on_block.get(trigger_key)
            if isinstance(trigger_val, dict) and isinstance(trigger_val.get("inputs"), dict):
                for k, v in trigger_val["inputs"].items():
                    raw_inputs.setdefault(str(k), v)

    results: list[WorkflowYamlInputSchema] = []
    for name, spec in raw_inputs.items():
        if not isinstance(spec, dict):
            results.append(WorkflowYamlInputSchema(name=name))
            continue
        default_val = spec.get("default")
        options_raw = spec.get("options")
        options = [str(opt) for opt in options_raw] if isinstance(options_raw, list) else []
        results.append(
            WorkflowYamlInputSchema(
                name=name,
                description=str(spec.get("description") or ""),
                type=str(spec.get("type") or "string"),
                default=None if default_val is None else str(default_val),
                options=options,
            )
        )
    return workflow_name, results


def parse_inputs_from_log_prefix(log_text: str) -> tuple[dict[str, str], str | None]:
    """Parse `##[group]Inputs ... ##[endgroup]` and optional `Uses: ...@refs/heads/<branch>`."""
    inputs: dict[str, str] = {}
    uses_branch: str | None = None
    in_inputs = False
    for raw_line in log_text.splitlines():
        line = _TIMESTAMP_RE.sub("", raw_line).rstrip("\r\n")
        stripped = line.strip()
        if uses_branch is None:
            m = _USES_BRANCH_RE.search(stripped)
            if m:
                uses_branch = m.group(1)
        if _INPUTS_GROUP_RE.match(stripped):
            in_inputs = True
            continue
        if in_inputs:
            if stripped.startswith("##[endgroup]") or stripped.startswith("##[group]"):
                in_inputs = False
                continue
            if ":" in line:
                key, _, val = line.partition(":")
                key_clean = key.strip()
                if key_clean and not key_clean.startswith("#"):
                    inputs[key_clean] = val.strip()
    return inputs, uses_branch


async def _fetch_single_job_inputs(
    client: GitHubAsyncClient,
    repository: str,
    job_id: int,
) -> tuple[dict[str, str], str | None, bool]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    endpoint = f"/repos/{repository}/actions/jobs/{job_id}/logs"
    resp = await client.get(endpoint, headers=headers, follow_redirects=False)
    if resp.status_code == 401 and client._credential:
        async with GitHubAsyncClient(
            audit_source="ci_workflow_watch",
            credential=global_github_credential(candidate=""),
            timeout=15.0,
        ) as anon_client:
            resp = await anon_client.get(endpoint, headers=headers, follow_redirects=False)
    if resp.status_code not in (301, 302, 303, 307, 308):
        if resp.status_code == 200:
            inputs, uses_branch = parse_inputs_from_log_prefix(resp.text[:32768])
            return inputs, uses_branch, True
        return {}, None, False
    location = resp.headers.get("location")
    if not location:
        return {}, None, False
    r2 = await client.get(location, headers={"Range": "bytes=0-32767"})
    if r2.status_code not in (200, 206):
        return {}, None, False
    inputs, uses_branch = parse_inputs_from_log_prefix(r2.text)
    return inputs, uses_branch, True


def _is_reusable_workflow_job_name(name: str) -> bool:
    """Reusable workflow jobs are formatted by GitHub as `<caller> / <callee>` and emit `##[group] Inputs`."""
    cleaned = (name or "").strip()
    if not cleaned:
        return False
    if " / " in cleaned:
        return True
    if _TOPLEVEL_SETUP_JOB_RE.match(cleaned):
        return False
    return "(" in cleaned


def pick_sample_job_id(jobs: list[Any] | None) -> int | None:
    """Pick the best job ID for fetching 32KB log prefix (`##[group] Inputs`).

    Prefers a completed non-skipped reusable workflow job (which emits
    `##[group] Inputs` in GitHub Actions logs) over top-level setup/parse jobs,
    then falls back to any completed non-skipped job, then in-progress, then first ID.
    """
    if not jobs:
        return None
    completed_other_id: int | None = None
    in_progress_reusable_id: int | None = None
    in_progress_other_id: int | None = None
    fallback_id: int | None = None
    for job in jobs:
        if isinstance(job, dict):
            raw_id = job.get("id") or job.get("job_id")
            status = str(job.get("status") or "").lower()
            conclusion = str(job.get("conclusion") or "").lower()
            job_name = str(job.get("name") or job.get("job_name") or "")
        else:
            raw_id = getattr(job, "job_id", None) or getattr(job, "id", None)
            status = str(getattr(job, "status", None) or "").lower()
            conclusion = str(getattr(job, "conclusion", None) or "").lower()
            job_name = str(getattr(job, "job_name", None) or getattr(job, "name", None) or "")
        if raw_id is None:
            continue
        try:
            job_id = int(raw_id)
        except (TypeError, ValueError):
            continue
        if fallback_id is None:
            fallback_id = job_id
        is_reusable = _is_reusable_workflow_job_name(job_name)
        if status == "completed" and conclusion != "skipped":
            if is_reusable:
                return job_id
            if completed_other_id is None:
                completed_other_id = job_id
        elif status == "in_progress":
            if is_reusable and in_progress_reusable_id is None:
                in_progress_reusable_id = job_id
            elif in_progress_other_id is None:
                in_progress_other_id = job_id
    if completed_other_id is not None:
        return completed_other_id
    if in_progress_reusable_id is not None:
        return in_progress_reusable_id
    if in_progress_other_id is not None:
        return in_progress_other_id
    return fallback_id


async def load_or_fetch_run_inputs(
    db: AsyncSession,
    repository: str,
    run_meta: dict[int, dict[str, Any]],
    *,
    fetch_missing: bool = False,
    max_fetch: int = 15,
) -> dict[int, CIRunInputsCache]:
    """Load cached run inputs from DB, optionally fetching missing ones via 32KB HTTP Range."""
    run_ids = list(run_meta.keys())
    if not run_ids:
        return {}

    rows = (
        await db.execute(select(CIRunInputsCache).where(CIRunInputsCache.run_id.in_(run_ids)))
    ).scalars().all()
    cache_map: dict[int, CIRunInputsCache] = {row.run_id: row for row in rows}

    if not fetch_missing:
        return cache_map

    missing_ids = [
        rid for rid in run_ids
        if rid not in cache_map and run_meta[rid].get("sample_job_id")
    ][:max_fetch]
    if not missing_ids:
        return cache_map

    cred = global_github_credential(prefer_environment=True)
    sem = asyncio.Semaphore(5)

    async def _worker(rid: int) -> tuple[int, dict[str, str], str | None, bool]:
        meta = run_meta[rid]
        job_id = int(meta["sample_job_id"])
        async with sem:
            try:
                inputs, uses_branch, ok = await _fetch_single_job_inputs(client, repository, job_id)
                return rid, inputs, uses_branch, ok
            except Exception as exc:  # noqa: BLE001
                logger.debug("Failed to fetch 32KB inputs for run=%s job=%s: %s", rid, job_id, exc)
                return rid, {}, None, False

    async with GitHubAsyncClient(
        audit_source="ci_workflow_watch",
        credential=cred,
        timeout=15.0,
    ) as client:
        fetched = await asyncio.gather(*(_worker(rid) for rid in missing_ids))

    now = datetime.now(UTC).replace(tzinfo=None)
    changed = False
    for rid, inputs, uses_branch, ok in fetched:
        if not ok:
            continue
        meta = run_meta[rid]
        run_status = str(meta.get("run_status") or "").lower()
        if not inputs and run_status and run_status != "completed":
            # Do not permanently cache empty inputs while the run is still in progress
            # (reusable workflow jobs carrying `##[group] Inputs` may not have completed yet).
            continue
        entry = CIRunInputsCache(
            run_id=rid,
            repository=repository,
            workflow_path=meta.get("workflow_path"),
            head_branch=meta.get("head_branch") or uses_branch,
            event=meta.get("event"),
            inputs_json=inputs,
            fetched_at=now,
        )
        db.add(entry)
        cache_map[rid] = entry
        changed = True
    if changed:
        try:
            await db.commit()
        except Exception as exc:  # noqa: BLE001
            await db.rollback()
            logger.warning("Failed to persist ci_run_inputs_cache: %s", exc)
    return cache_map


def _match_value(actual: str, operator: RuleOperator, expected: str) -> bool:
    actual_norm = actual.strip()
    expected_norm = expected.strip()
    if operator != "regex" and expected_norm in ("''", '""'):
        expected_norm = ""
    a_low = actual_norm.lower()
    e_low = expected_norm.lower()
    if operator == "equals":
        if "*" in e_low or "?" in e_low:
            return fnmatch.fnmatchcase(a_low, e_low)
        return a_low == e_low
    if operator == "not_equals":
        if "*" in e_low or "?" in e_low:
            return not fnmatch.fnmatchcase(a_low, e_low)
        return a_low != e_low
    if operator == "contains":
        return e_low in a_low
    if operator == "not_contains":
        return e_low not in a_low
    if operator == "prefix":
        return a_low.startswith(e_low)
    if operator == "regex":
        try:
            return re.search(expected_norm, actual_norm, re.IGNORECASE) is not None
        except re.error:
            return False
    return False


def rule_matches_workflow(
    rule: WorkflowWatchRuleSchema,
    *,
    workflow_name: str,
    display_name: str,
    workflow_path: str | None,
) -> bool:
    wf_raw = rule.workflowFile.strip()
    if not wf_raw:
        return False
    path_raw = (workflow_path or "").strip()
    basename = path_raw.rsplit("/", 1)[-1] if path_raw else ""
    wf_raw_name = workflow_name.strip()
    disp_raw_name = display_name.strip()

    if _is_regex_pattern(wf_raw):
        try:
            compiled = re.compile(wf_raw, re.IGNORECASE)
        except re.error:
            return False
        return any(
            compiled.search(candidate) is not None
            for candidate in (basename, path_raw, wf_raw_name, disp_raw_name)
            if candidate
        )

    if "*" in wf_raw or "?" in wf_raw:
        pat_low = wf_raw.lower()
        return any(
            fnmatch.fnmatchcase(candidate.lower(), pat_low)
            for candidate in (basename, path_raw, wf_raw_name, disp_raw_name)
            if candidate
        )

    wf_file = wf_raw.lower()
    wf_stem = re.sub(r"\.ya?ml$", "", wf_file)
    path_low = path_raw.lower()
    wf_low = wf_raw_name.lower()
    disp_low = disp_raw_name.lower()

    if path_low and (path_low == wf_file or path_low.endswith(f"/{wf_file}")):
        return True
    if rule.displayName:
        dn_low = rule.displayName.strip().lower()
        if dn_low == wf_low or dn_low == disp_low:
            return True
    if wf_file in (wf_low, disp_low):
        return True
    if wf_stem and (wf_stem == wf_low or wf_stem == disp_low):
        return True
    return False


def _eval_rule_item(
    item: WorkflowRuleItemSchema,
    *,
    head_branch: str | None,
    event: str | None,
    inputs_map: dict[str, str] | None,
    run_name: str | None = None,
) -> bool:
    if item.field == "workflow_branch":
        actual = head_branch or ""
    elif item.field == "event":
        actual = event or ""
    elif item.field == "run_name":
        actual = run_name or ""
    elif item.field == "input":
        if inputs_map is None:
            return False
        key = (item.inputKey or "").strip()
        actual = str(inputs_map.get(key, ""))
    else:
        actual = ""
    return _match_value(actual, item.operator, item.value)


def _eval_rule_group(
    group: WorkflowRuleGroupSchema,
    *,
    head_branch: str | None,
    event: str | None,
    inputs_map: dict[str, str] | None,
    run_name: str | None = None,
) -> bool:
    if not group.conditions:
        return True
    if group.logic == "OR":
        return any(
            _eval_rule_item(
                item,
                head_branch=head_branch,
                event=event,
                inputs_map=inputs_map,
                run_name=run_name,
            )
            for item in group.conditions
        )
    return all(
        _eval_rule_item(
            item,
            head_branch=head_branch,
            event=event,
            inputs_map=inputs_map,
            run_name=run_name,
        )
        for item in group.conditions
    )


def _eval_tracking_rule(
    tracking_rule: WorkflowTrackingRuleSchema,
    *,
    head_branch: str | None,
    event: str | None,
    inputs_map: dict[str, str] | None,
    run_name: str | None = None,
) -> bool:
    if not tracking_rule.conditions:
        return True
    if tracking_rule.logic == "OR":
        return any(
            _eval_rule_item(
                item,
                head_branch=head_branch,
                event=event,
                inputs_map=inputs_map,
                run_name=run_name,
            )
            for item in tracking_rule.conditions
        )
    return all(
        _eval_rule_item(
            item,
            head_branch=head_branch,
            event=event,
            inputs_map=inputs_map,
            run_name=run_name,
        )
        for item in tracking_rule.conditions
    )


def resolve_branch_alias_for_matched_rules(
    matched_rules: list[WorkflowWatchRuleSchema],
    *,
    head_branch: str | None,
    event: str | None,
    inputs: dict[str, str] | None,
    run_name: str | None = None,
) -> str | None:
    """Resolve optional branch rename alias across matched watch rules.

    Prefers the direct rule-level ``branchAlias`` (reusing the rule's own
    matching conditions), and falls back to legacy ``trackingRules`` entries
    for backward compatibility. Unmatched/empty aliases return ``None`` so the
    run keeps its default GitHub branch.
    """
    inputs_map = inputs
    for rule in matched_rules:
        if (rule.branchAlias or "").strip():
            resolved = resolve_tracking_branch_name(
                rule.branchAlias,
                head_branch,
                inputs=inputs_map,
            )
            if resolved:
                return resolved
        for tr in rule.trackingRules:
            if not (tr.branchName or "").strip():
                continue
            if not _eval_tracking_rule(
                tr,
                head_branch=head_branch,
                event=event,
                inputs_map=inputs_map,
                run_name=run_name,
            ):
                continue
            resolved = resolve_tracking_branch_name(
                tr.branchName,
                head_branch,
                inputs=inputs_map,
            )
            if resolved:
                return resolved
    return None


def resolve_tracking_for_matched_rules(
    matched_rules: list[WorkflowWatchRuleSchema],
    *,
    head_branch: str | None,
    event: str | None,
    inputs: dict[str, str] | None,
    run_name: str | None = None,
) -> tuple[bool, str | None]:
    """Evaluate failure-tracking switch & branch-rename alias across matched watch rules.

    Returns ``(is_tracked, renamed_branch_or_none)``:
    - ``is_tracked`` is True whenever at least one matched rule has ``trackFailures=True``.
    - ``renamed_branch_or_none`` uses ``branchAlias`` (or legacy ``trackingRules``) from
      matched tracked rules first, then any other matched rule; ``None`` keeps default branch.
    """
    tracked_rules = [rule for rule in matched_rules if rule.trackFailures]
    if not tracked_rules:
        return False, None
    chosen_branch = resolve_branch_alias_for_matched_rules(
        tracked_rules,
        head_branch=head_branch,
        event=event,
        inputs=inputs,
        run_name=run_name,
    )
    if not chosen_branch:
        chosen_branch = resolve_branch_alias_for_matched_rules(
            matched_rules,
            head_branch=head_branch,
            event=event,
            inputs=inputs,
            run_name=run_name,
        )
    return True, chosen_branch


def resolve_stats_for_matched_rules(
    matched_rules: list[WorkflowWatchRuleSchema],
    *,
    head_branch: str | None,
    event: str | None,
    inputs: dict[str, str] | None,
    run_name: str | None = None,
) -> tuple[bool, str | None]:
    """Evaluate whether matched watch rules participate in CI comprehensive statistics.

    Returns ``(participates_in_stats, renamed_branch_or_none)``:
    - Only rules with ``trackFailures=True`` participate in the statistics decision;
      untracked rules (``trackFailures=False``) never enable or veto statistics.
    - When a run matches multiple tracked rules (for example a broad scheduled rule
      with ``participateStats=True`` and a narrower presmoke rule with
      ``participateStats=False``), any explicit opt-out (``participateStats=False``)
      takes precedence so excluded runs do not leak into comprehensive statistics.
    """
    tracked_rules = [rule for rule in matched_rules if rule.trackFailures]
    if not tracked_rules:
        return False, None
    if any(not bool(rule.participateStats) for rule in tracked_rules):
        return False, None
    chosen_branch = resolve_branch_alias_for_matched_rules(
        tracked_rules,
        head_branch=head_branch,
        event=event,
        inputs=inputs,
        run_name=run_name,
    )
    if not chosen_branch:
        chosen_branch = resolve_branch_alias_for_matched_rules(
            matched_rules,
            head_branch=head_branch,
            event=event,
            inputs=inputs,
            run_name=run_name,
        )
    return True, chosen_branch


def evaluate_watch_rules(
    config: WorkflowWatchConfigSchema,
    *,
    workflow_name: str,
    display_name: str,
    workflow_path: str | None,
    head_branch: str | None,
    event: str | None,
    inputs: dict[str, str] | None,
) -> bool:
    active_rules = [rule for rule in config.rules if rule.enabled]
    if not config.filterEnabled or not active_rules:
        return True

    inputs_map = inputs
    for rule in active_rules:
        if not rule_matches_workflow(
            rule,
            workflow_name=workflow_name,
            display_name=display_name,
            workflow_path=workflow_path,
        ):
            continue

        # Workflow branch constraint (supports exact, glob *, and regex)
        if not rule_matches_branch(rule.workflowBranch, head_branch):
            continue

        # Evaluate configured rule groups with AND / OR combinators
        groups = effective_rule_groups(rule)
        if not groups:
            return True

        group_results = [
            _eval_rule_group(
                group,
                head_branch=head_branch,
                event=event,
                inputs_map=inputs_map,
                run_name=display_name,
            )
            for group in groups
        ]
        matched = all(group_results) if rule.groupLogic == "AND" else any(group_results)
        if matched:
            return True

    return False


async def cleanup_expired_ci_workflow_data(db: AsyncSession) -> dict[str, int]:
    """Delete collected CI workflow runs/jobs/inputs cache and failure tracking records older than configured retention."""
    from infrastructure.persistence.models import CIJob, CIResult, DailyFailureRecord

    cfg = await get_watch_config(db)
    retention_days = max(7, min(3650, int(cfg.retentionDays or 90)))
    failure_retention_days = max(7, min(3650, int(cfg.failureTrackingRetentionDays or 180)))
    now_utc = datetime.now(UTC).replace(tzinfo=None)
    cutoff = now_utc - timedelta(days=retention_days)
    failure_cutoff_date = (now_utc - timedelta(days=failure_retention_days)).date()

    belonging_time = func.coalesce(CIResult.started_at, CIResult.created_at)
    expired_run_ids = list(
        (await db.execute(select(CIResult.run_id).where(belonging_time < cutoff))).scalars().all()
    )
    deleted_jobs = 0
    deleted_runs = 0
    if expired_run_ids:
        jr = await db.execute(delete(CIJob).where(CIJob.run_id.in_(expired_run_ids)))
        rr = await db.execute(delete(CIResult).where(CIResult.run_id.in_(expired_run_ids)))
        deleted_jobs = jr.rowcount or 0
        deleted_runs = rr.rowcount or 0
    ir = await db.execute(delete(CIRunInputsCache).where(CIRunInputsCache.fetched_at < cutoff))
    fr = await db.execute(
        delete(DailyFailureRecord).where(DailyFailureRecord.report_date < failure_cutoff_date)
    )
    deleted_inputs = ir.rowcount or 0
    deleted_failures = fr.rowcount or 0
    await db.commit()
    return {
        "retention_days": retention_days,
        "failure_tracking_retention_days": failure_retention_days,
        "runs": deleted_runs,
        "jobs": deleted_jobs,
        "inputs_cache": deleted_inputs,
        "failure_records": deleted_failures,
    }
