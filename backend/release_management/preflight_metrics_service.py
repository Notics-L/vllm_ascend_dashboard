"""预检准确率指标：预测结论与实际构建结果对比。"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseBuildRun, ReleasePreflightResult

FAILED_STATUSES = {"failure", "timed_out", "startup_failure"}


def compute_preflight_metrics(pairs: list[tuple[str, str]]) -> dict[str, Any]:
    """由 (预检状态, 实际构建状态) 计算混淆矩阵与准确率指标。"""
    tp = fp = fn = tn = 0
    for preflight_status, run_status in pairs:
        predicted_fail = str(preflight_status or "").lower() == "block"
        actual_fail = str(run_status or "").lower() in FAILED_STATUSES
        if predicted_fail and actual_fail:
            tp += 1
        elif predicted_fail and not actual_fail:
            fp += 1
        elif not predicted_fail and actual_fail:
            fn += 1
        else:
            tn += 1

    evaluated = len(pairs)
    return {
        "evaluated": evaluated,
        "true_positive": tp,
        "false_positive": fp,
        "false_negative": fn,
        "true_negative": tn,
        "precision": tp / (tp + fp) if (tp + fp) else None,
        "recall": tp / (tp + fn) if (tp + fn) else None,
        "accuracy": (tp + tn) / evaluated if evaluated else None,
    }


class PreflightMetricsService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def metrics(self, workflow_id: int, days: int = 30) -> dict[str, Any]:
        since = datetime.now(UTC) - timedelta(days=days)
        preflights = list((await self.db.execute(
            select(ReleasePreflightResult)
            .where(
                ReleasePreflightResult.workflow_id == workflow_id,
                ReleasePreflightResult.created_at >= since,
            )
            .order_by(ReleasePreflightResult.created_at.desc())
            .limit(500)
        )).scalars().all())

        commits = {item.commit_sha for item in preflights if item.commit_sha}
        status_by_commit: dict[str, str] = {}
        if commits:
            runs = (await self.db.execute(
                select(ReleaseBuildRun.commit_sha, ReleaseBuildRun.status)
                .where(
                    ReleaseBuildRun.workflow_id == workflow_id,
                    ReleaseBuildRun.commit_sha.in_(commits),
                )
                .order_by(ReleaseBuildRun.created_at_remote.desc())
            )).all()
            for commit_sha, status in runs:
                if commit_sha:
                    status_by_commit.setdefault(commit_sha, status)

        pairs = [
            (item.status, status_by_commit[item.commit_sha])
            for item in preflights
            if item.commit_sha and item.commit_sha in status_by_commit
        ]
        result = compute_preflight_metrics(pairs)
        result.update({
            "workflow_id": workflow_id,
            "window_days": days,
            "total_preflights": len(preflights),
            "matched_runs": len(pairs),
        })

        daily_pairs: dict[str, list[tuple[str, str]]] = {}
        for item in preflights:
            if not item.commit_sha or item.commit_sha not in status_by_commit:
                continue
            day = (
                item.created_at.date().isoformat()
                if item.created_at
                else "unknown"
            )
            daily_pairs.setdefault(day, []).append(
                (item.status, status_by_commit[item.commit_sha])
            )
        result["daily"] = [
            {"date": day, **compute_preflight_metrics(daily_pairs[day])}
            for day in sorted(daily_pairs)
        ]
        return result
