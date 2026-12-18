"""预检 findings 与结果持久化（P0-3 step B）。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseCompatFinding,
    ReleasePreflightResult,
)


async def replace_findings(
    db: AsyncSession,
    snapshot_id: int,
    findings: list[dict[str, Any]],
) -> int:
    """替换某个快照的 findings；pass 结果不落库。"""
    await db.execute(
        delete(ReleaseCompatFinding).where(
            ReleaseCompatFinding.snapshot_id == snapshot_id
        )
    )
    persisted = 0
    for finding in findings:
        if finding.get("status") == "pass":
            continue
        db.add(ReleaseCompatFinding(
            snapshot_id=snapshot_id,
            rule_id=finding.get("rule_id"),
            left_component=finding.get("left_component"),
            right_component=finding.get("right_component"),
            status=finding.get("status") or "unknown",
            severity=finding.get("severity") or "info",
            confidence=finding.get("confidence"),
            message=finding.get("message"),
            evidence=finding.get("evidence") or {},
        ))
        persisted += 1
    await db.flush()
    return persisted


async def save_preflight_result(
    db: AsyncSession,
    *,
    workflow_id: int,
    run_id: int | None,
    commit_sha: str,
    branch: str | None,
    pr_number: int | None,
    summary: dict[str, Any],
    phase_summary: dict[str, Any],
    env_context: dict[str, Any],
    report: dict[str, Any],
    created_by: str | None = None,
) -> ReleasePreflightResult:
    result = ReleasePreflightResult(
        workflow_id=workflow_id,
        run_id=run_id,
        commit_sha=commit_sha,
        branch=branch,
        pr_number=pr_number,
        status=summary.get("status") or "pass",
        block_count=int(summary.get("block_count") or 0),
        warn_count=int(summary.get("warn_count") or 0),
        info_count=int(summary.get("info_count") or 0),
        pass_count=int(summary.get("pass_count") or 0),
        phase_summary=phase_summary,
        env_context=env_context,
        report=report,
        created_by=created_by,
    )
    db.add(result)
    await db.flush()
    return result
