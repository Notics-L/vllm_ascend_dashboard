"""门禁执行：预检 -> 决策 -> 持久化 -> GitHub 回写（P1-A）。"""
from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseWorkflow
from release_management.gate_service import decide_gate
from release_management.gate_store import GateStore
from release_management.preflight_service import PreflightService

if TYPE_CHECKING:
    from infrastructure.clients.github_api import GitHubAPIService

logger = logging.getLogger("release_gate")

COMMENT_MARKER = "<!-- compat-gate -->"

CONCLUSION_MAP = {
    "pass": "success",
    "warn": "neutral",
    "block": "failure",
    "skipped": "neutral",
    "error": "neutral",
}


def build_summary(decision: dict[str, Any], preflight: dict[str, Any]) -> str:
    lines = [
        f"预检结论：{preflight.get('status')}（block={preflight.get('block_count', 0)}, "
        f"warn={preflight.get('warn_count', 0)}, info={preflight.get('info_count', 0)}）",
        f"门禁模式：{decision.get('mode')}，决策：{decision.get('decision')}",
        f"原因：{decision.get('reason') or '—'}",
    ]
    blocked = decision.get("blocked_findings") or []
    if blocked:
        lines.append("")
        lines.append("阻断项：")
        for item in blocked:
            lines.append(
                f"- {item.get('rule_name') or item.get('rule_id')} "
                f"(置信度 {item.get('confidence')})"
            )
    downgraded = decision.get("downgraded_findings") or []
    if downgraded:
        lines.append("")
        lines.append("降级项：")
        for item in downgraded:
            lines.append(f"- {item.get('rule_name') or item.get('rule_id')}：{item.get('reason')}")
    return "\n".join(lines)


def build_comment(decision: dict[str, Any], preflight: dict[str, Any]) -> str:
    body = build_summary(decision, preflight)
    return f"{COMMENT_MARKER}\n### 配套门禁：{decision.get('decision')}\n\n{body}"


async def _resolve_labels(
    pr_number: int | None,
    labels: list[str] | None,
    github: GitHubAPIService | None,
) -> list[str]:
    if labels is not None:
        return labels
    if pr_number is None or github is None:
        return []
    pr = await github.get_pr(pr_number)
    if not pr:
        return []
    return [str(item.get("name")) for item in (pr.get("labels") or []) if item.get("name")]


async def _workflow_repo(
    db: AsyncSession,
    workflow_id: int | None,
) -> tuple[str | None, str | None]:
    if workflow_id is None:
        return None, None
    workflow = await db.get(ReleaseWorkflow, workflow_id)
    if not workflow:
        return None, None
    return workflow.repo_owner, workflow.repo_name


async def evaluate_gate(
    db: AsyncSession,
    preflight_id: int,
    *,
    labels: list[str] | None = None,
    github: GitHubAPIService | None = None,
) -> dict[str, Any] | None:
    preflight = await PreflightService(db).get_preflight(preflight_id)
    if not preflight:
        return None
    owner, repo = await _workflow_repo(db, preflight.get("workflow_id"))
    store = GateStore(db)
    config = await store.resolve_config(
        preflight["workflow_id"], preflight.get("branch"), owner, repo
    )
    resolved_labels = await _resolve_labels(preflight.get("pr_number"), labels, github)
    decision = decide_gate(preflight, config, resolved_labels)
    return {
        "preflight": preflight,
        "config": config,
        "labels": resolved_labels,
        "decision": decision,
    }


async def apply_gate(
    db: AsyncSession,
    preflight_id: int,
    *,
    writeback: bool = True,
    labels: list[str] | None = None,
    user: str | None = None,
    github: GitHubAPIService | None = None,
) -> dict[str, Any] | None:
    evaluated = await evaluate_gate(db, preflight_id, labels=labels, github=github)
    if not evaluated:
        return None
    preflight = evaluated["preflight"]
    config = evaluated["config"]
    decision = evaluated["decision"]

    store = GateStore(db)
    record = await store.save_decision(
        preflight=preflight,
        decision=decision,
        details={
            "config": config,
            "labels": evaluated["labels"],
            "blocked_findings": decision.get("blocked_findings"),
            "downgraded_findings": decision.get("downgraded_findings"),
            "created_by": user,
        },
    )

    if not writeback or decision["decision"] == "skipped":
        return record

    if github is None:
        from infrastructure.clients.github_api import GitHubAPIService

        github = GitHubAPIService()
    client = github
    check_run_id: int | None = None
    comment_id: int | None = None
    error: str | None = None
    conclusion = CONCLUSION_MAP.get(decision["decision"], "neutral")
    try:
        check = await client.create_check_run(
            preflight["commit_sha"],
            conclusion,
            f"配套预检：{decision['decision']}",
            build_summary(decision, preflight),
        )
        if check:
            check_run_id = check.get("id")
        else:
            error = "check_run_failed"
    except Exception as exc:  # pragma: no cover - defensive
        error = f"check_run_error:{type(exc).__name__}"

    if preflight.get("pr_number"):
        try:
            comment = await client.upsert_pr_comment(
                int(preflight["pr_number"]), build_comment(decision, preflight), COMMENT_MARKER
            )
            if comment:
                comment_id = comment.get("id")
            elif not error:
                error = "pr_comment_failed"
        except Exception as exc:  # pragma: no cover - defensive
            if not error:
                error = f"pr_comment_error:{type(exc).__name__}"

    if check_run_id is not None or comment_id is not None or error:
        updated = await store.update_writeback(
            record["id"],
            check_run_id=check_run_id,
            comment_id=comment_id,
            writeback_error=error,
        )
        if updated:
            return updated
    return record
