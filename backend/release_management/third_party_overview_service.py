"""三方件模块治理总览：汇总分支、预检、依赖治理、健康趋势与 AI 评估状态。"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseAIEvaluation,
    ReleaseBuildRun,
    ReleasePreflightResult,
    ReleaseSnapshot,
    ReleaseThirdPartyBaseline,
    ReleaseWorkflow,
)
from release_management.analyzer import normalized_run_durations
from release_management.dependency_governance_service import (
    get_dependency_governance,
)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


async def get_third_party_module_overview(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str | None = None,
    days: int = 30,
) -> dict[str, Any]:
    workflow = await db.get(ReleaseWorkflow, workflow_id)
    since = datetime.now(UTC) - timedelta(days=max(1, days))

    run_stmt = select(ReleaseBuildRun).where(
        ReleaseBuildRun.workflow_id == workflow_id,
        ReleaseBuildRun.created_at_remote >= since,
    )
    if branch:
        run_stmt = run_stmt.where(ReleaseBuildRun.branch == branch)
    runs = list((await db.execute(
        run_stmt.order_by(ReleaseBuildRun.created_at_remote.desc()).limit(500)
    )).scalars().all())
    total_runs = len(runs)
    success_runs = sum(1 for run in runs if str(run.status or "").lower() == "success")
    failure_runs = sum(
        1 for run in runs
        if str(run.status or "").lower() in {"failure", "timed_out", "startup_failure"}
    )
    durations = [
        normalized_run_durations(run)[2]
        for run in runs
        if normalized_run_durations(run)[2] > 0
    ]
    latest_run = runs[0] if runs else None
    latest_duration = (
        normalized_run_durations(latest_run)[2] if latest_run else None
    )
    duration_inconsistent = sum(
        1 for run in runs
        if float(run.wall_duration or 0) > 0
        and abs(
            float(run.wall_duration or 0)
            - (
                float(run.wait_duration or 0)
                + float(run.exec_duration or 0)
            )
        ) > 2
    )

    preflight_stmt = select(ReleasePreflightResult).where(
        ReleasePreflightResult.workflow_id == workflow_id,
        ReleasePreflightResult.created_at >= since,
    )
    if branch:
        preflight_stmt = preflight_stmt.where(
            ReleasePreflightResult.branch == branch
        )
    preflights = list((await db.execute(preflight_stmt)).scalars().all())
    preflight_counts = {"pass": 0, "warn": 0, "block": 0}
    for row in preflights:
        status = str(row.status or "").lower()
        if status in preflight_counts:
            preflight_counts[status] += 1

    governance = await get_dependency_governance(
        db, workflow_id=workflow_id, branch=branch, days=days
    )
    matrix = governance.get("matrix") or []
    matrix_status: dict[str, int] = {}
    for row in matrix:
        status = str(row.get("status") or "未知")
        matrix_status[status] = matrix_status.get(status, 0) + 1
    exemptions = governance.get("exemptions") or []
    pending_approvals = governance.get("pending_baseline_approvals") or []

    baseline_total = (await db.execute(
        select(func.count(ReleaseThirdPartyBaseline.id))
    )).scalar_one()
    baseline_active = (await db.execute(
        select(func.count(ReleaseThirdPartyBaseline.id)).where(
            ReleaseThirdPartyBaseline.is_active.is_(True)
        )
    )).scalar_one()

    ai_eval = (await db.execute(
        select(ReleaseAIEvaluation)
        .where(ReleaseAIEvaluation.workflow_id == workflow_id)
        .order_by(ReleaseAIEvaluation.generated_at.desc())
        .limit(1)
    )).scalar_one_or_none()

    snapshot_stmt = select(ReleaseSnapshot).where(
        ReleaseSnapshot.workflow_id == workflow_id
    )
    if branch:
        snapshot_stmt = snapshot_stmt.where(ReleaseSnapshot.branch == branch)
    latest_snapshot = (await db.execute(
        snapshot_stmt.order_by(ReleaseSnapshot.generated_at.desc()).limit(1)
    )).scalar_one_or_none()

    return {
        "workflow_id": workflow_id,
        "workflow_name": workflow.workflow_name if workflow else f"工作流 #{workflow_id}",
        "branch": branch,
        "days": days,
        "generated_at": datetime.now(UTC).isoformat(),
        "health": {
            "total_runs": total_runs,
            "success_runs": success_runs,
            "failure_runs": failure_runs,
            "success_rate": (
                round(success_runs / total_runs, 4) if total_runs else None
            ),
            "avg_duration_seconds": (
                round(sum(durations) / len(durations), 1) if durations else None
            ),
            "latest_image_size": latest_run.image_size_bytes if latest_run else None,
            "latest_duration_seconds": latest_duration,
            "duration_inconsistent_runs": duration_inconsistent,
            "preflights": len(preflights),
            "preflight_pass": preflight_counts["pass"],
            "preflight_warn": preflight_counts["warn"],
            "preflight_block": preflight_counts["block"],
        },
        "latest_run": (
            {
                "id": latest_run.id,
                "github_run_id": latest_run.github_run_id,
                "status": latest_run.status,
                "branch": latest_run.branch,
                "commit_sha": latest_run.commit_sha,
                "created_at": _iso(latest_run.created_at_remote),
                "image_size_bytes": latest_run.image_size_bytes,
            }
            if latest_run else None
        ),
        "latest_preflight": governance.get("latest_preflight"),
        "latest_snapshot": (
            {
                "commit_sha": latest_snapshot.commit_sha,
                "phase": latest_snapshot.phase,
                "generated_at": _iso(latest_snapshot.generated_at),
            }
            if latest_snapshot else None
        ),
        "dependency": {
            "matrix_total": len(matrix),
            "matrix_status": matrix_status,
            "out_of_baseline": matrix_status.get("超出基线", 0),
            "upgrade_candidates": len(governance.get("upgrade_candidates") or []),
            "pending_approvals": len(pending_approvals),
            "baseline_total": baseline_total,
            "baseline_active": baseline_active,
            "exemption_total": len(exemptions),
            "exemption_active": sum(1 for item in exemptions if item.get("active")),
        },
        "ai_evaluation": (
            {
                "id": ai_eval.id,
                "trust_score": ai_eval.trust_score,
                "trust_level": ai_eval.trust_level,
                "production_ready": ai_eval.production_ready,
                "run_count": ai_eval.run_count,
                "llm_model": ai_eval.llm_model,
                "generated_by": ai_eval.generated_by,
                "generated_at": _iso(ai_eval.generated_at),
                "period_start": str(ai_eval.period_start) if ai_eval.period_start else None,
                "period_end": str(ai_eval.period_end) if ai_eval.period_end else None,
            }
            if ai_eval else None
        ),
    }
