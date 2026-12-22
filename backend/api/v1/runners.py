"""Read-only runner monitoring API."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Query
from sqlalchemy import select

from api.deps import CurrentUser, DbSession
from contracts.schemas import RunnerInstanceListResponse, RunnerJob, RunnerOverviewResponse
from infrastructure.persistence.models import CIJob, KubernetesClusterConfig
from runner_monitoring.service import RunnerMonitoringService

router = APIRouter()


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.isoformat()


@router.get("/overview", response_model=RunnerOverviewResponse)
async def get_runner_overview(
    db: DbSession,
    current_user: CurrentUser,
):
    """Aggregate live runner health by cluster and resource pool."""

    stmt = select(KubernetesClusterConfig).where(KubernetesClusterConfig.enabled.is_(True))
    stmt = stmt.order_by(
        KubernetesClusterConfig.display_order.asc(),
        KubernetesClusterConfig.name.asc(),
    )
    clusters = list((await db.execute(stmt)).scalars().all())
    return await RunnerMonitoringService().overview(clusters)


@router.get("/instances", response_model=RunnerInstanceListResponse)
async def list_runner_instances(
    db: DbSession,
    current_user: CurrentUser,
    status: str | None = Query(None, description="idle / busy / offline / unknown"),
    cluster: str | None = Query(None),
    repository: str | None = Query(None),
    label: str | None = Query(None),
):
    """Collect live ephemeral runner instances from enabled clusters."""

    stmt = select(KubernetesClusterConfig).where(KubernetesClusterConfig.enabled.is_(True))
    stmt = stmt.order_by(
        KubernetesClusterConfig.display_order.asc(),
        KubernetesClusterConfig.name.asc(),
    )
    clusters = list((await db.execute(stmt)).scalars().all())
    service = RunnerMonitoringService()
    return await service.list_instances(
        clusters,
        status=status,
        cluster_name=cluster,
        repository=repository,
        label=label,
    )


@router.get("/instances/{runner_name}/jobs", response_model=list[RunnerJob])
async def list_runner_jobs(
    db: DbSession,
    current_user: CurrentUser,
    runner_name: str,
    limit: int = Query(20, ge=1, le=100),
):
    """Recent CI jobs observed on a runner name, newest first."""

    stmt = (
        select(CIJob)
        .where(CIJob.runner_name == runner_name)
        .order_by(CIJob.started_at.desc().nullslast())
        .limit(limit)
    )
    jobs = list((await db.execute(stmt)).scalars().all())
    return [
        RunnerJob(
            job_id=int(job.job_id),
            run_id=int(job.run_id) if job.run_id else None,
            workflow_name=job.workflow_name,
            job_name=job.job_name,
            status=job.status,
            conclusion=job.conclusion,
            runner_name=job.runner_name,
            hardware=job.hardware,
            started_at=_iso(job.started_at),
            completed_at=_iso(job.completed_at),
            duration_seconds=job.duration_seconds,
            job_url=job.logs_url,
            detail_url=f"/ci/jobs/{job.job_id}",
        )
        for job in jobs
    ]
