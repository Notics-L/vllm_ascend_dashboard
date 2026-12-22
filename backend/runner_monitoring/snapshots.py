"""Capture and query aggregated runner health snapshots."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    CINpuJobFact,
    KubernetesClusterConfig,
    RunnerHealthSnapshot,
)
from runner_monitoring.service import RunnerMonitoringService


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.isoformat()


async def capture_snapshot(db: AsyncSession) -> dict[str, Any]:
    """Collect live runner state and persist one aggregate row per repository."""

    stmt = select(KubernetesClusterConfig).where(KubernetesClusterConfig.enabled.is_(True))
    clusters = list((await db.execute(stmt)).scalars().all())
    live = await RunnerMonitoringService().list_instances(clusters)

    queued_rows = (
        await db.execute(
            select(CINpuJobFact.repository)
            .where(CINpuJobFact.status == "queued")
            .limit(1000)
        )
    ).scalars().all()
    queued_by_repository = Counter(str(repository) for repository in queued_rows if repository)

    states: dict[str, Counter[str]] = defaultdict(Counter)
    for instance in live["instances"]:
        repository = str((instance.get("current_job") or {}).get("repository") or "")
        if not repository:
            continue
        states[repository][instance.get("status") or "unknown"] += 1

    captured_at = datetime.now(UTC)
    repositories = sorted(set(states) | set(queued_by_repository))
    for repository in repositories:
        state = states.get(repository, Counter())
        total = sum(state.values())
        busy = state.get("busy", 0)
        row = RunnerHealthSnapshot(
            captured_at=captured_at,
            repository=repository,
            live_total=total,
            idle=state.get("idle", 0),
            busy=busy,
            offline=state.get("offline", 0),
            unknown=state.get("unknown", 0),
            queued_jobs=queued_by_repository.get(repository, 0),
            utilization=round(busy / total * 100, 1) if total else 0.0,
        )
        db.add(row)
    await db.commit()
    return {
        "captured_at": captured_at.isoformat(),
        "repositories": len(repositories),
        "errors": live["errors"],
    }


async def query_trend(
    db: AsyncSession,
    *,
    hours: int = 24,
    repository: str | None = None,
) -> dict[str, Any]:
    """Return per-timestamp runner trend points, aggregated across repositories."""

    since = datetime.now(UTC) - timedelta(hours=hours)
    stmt = select(RunnerHealthSnapshot).where(RunnerHealthSnapshot.captured_at >= since)
    if repository:
        stmt = stmt.where(RunnerHealthSnapshot.repository.ilike(f"%{repository}%"))
    stmt = stmt.order_by(RunnerHealthSnapshot.captured_at.asc())
    rows = list((await db.execute(stmt)).scalars().all())

    buckets: dict[str, dict[str, Any]] = {}
    for row in rows:
        captured_at = row.captured_at if row.captured_at.tzinfo else row.captured_at.replace(tzinfo=UTC)
        key = captured_at.replace(second=0, microsecond=0).isoformat()
        bucket = buckets.setdefault(
            key,
            {
                "captured_at": key,
                "live_total": 0,
                "idle": 0,
                "busy": 0,
                "offline": 0,
                "unknown": 0,
                "queued_jobs": 0,
            },
        )
        bucket["live_total"] += row.live_total
        bucket["idle"] += row.idle
        bucket["busy"] += row.busy
        bucket["offline"] += row.offline
        bucket["unknown"] += row.unknown
        bucket["queued_jobs"] += row.queued_jobs

    points = []
    for bucket in sorted(buckets.values(), key=lambda item: item["captured_at"]):
        total = bucket["live_total"]
        bucket["utilization"] = round(bucket["busy"] / total * 100, 1) if total else 0.0
        points.append(bucket)
    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "hours": hours,
        "repository": repository,
        "points": points,
    }
