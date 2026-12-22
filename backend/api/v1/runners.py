"""Read-only runner monitoring API."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Query
from sqlalchemy import select

from api.deps import CurrentAdminUser, CurrentUser, DbSession
from contracts.schemas import (
    RunnerAlertResponse,
    RunnerCapacityResponse,
    RunnerDataQualityResponse,
    RunnerInstanceListResponse,
    RunnerJob,
    RunnerOverviewResponse,
    RunnerPoolListResponse,
    RunnerSnapshotResponse,
    RunnerTrendResponse,
)
from infrastructure.persistence.models import CIJob, CINpuJobFact, KubernetesClusterConfig
from runner_monitoring.alerts import evaluate_alerts
from runner_monitoring.capacity import evaluate_capacity
from runner_monitoring.diagnostics import collect_crd_samples
from runner_monitoring.quality import evaluate_data_quality
from runner_monitoring.service import RunnerMonitoringService
from runner_monitoring.snapshots import capture_snapshot, query_trend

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


@router.get("/alerts", response_model=RunnerAlertResponse)
async def list_runner_alerts(db: DbSession, current_user: CurrentUser):
    """Evaluate live runner and queue facts into actionable anomalies."""

    stmt = select(KubernetesClusterConfig).where(KubernetesClusterConfig.enabled.is_(True))
    stmt = stmt.order_by(
        KubernetesClusterConfig.display_order.asc(),
        KubernetesClusterConfig.name.asc(),
    )
    clusters = list((await db.execute(stmt)).scalars().all())
    live = await RunnerMonitoringService().list_instances(clusters)
    queued_rows = (
        await db.execute(
            select(CINpuJobFact)
            .where(CINpuJobFact.status == "queued")
            .order_by(CINpuJobFact.queued_at.is_(None), CINpuJobFact.queued_at.asc())
            .limit(500)
        )
    ).scalars().all()
    queued_jobs = [
        {"repository": row.repository, "pool": row.pool, "queued_at": _iso(row.queued_at)}
        for row in queued_rows
    ]
    return evaluate_alerts(live["instances"], live["errors"], queued_jobs)


@router.get("/pools", response_model=RunnerPoolListResponse)
async def list_runner_pools(
    db: DbSession,
    current_user: CurrentUser,
):
    """Merge repository route inventory with live runner counts."""

    stmt = select(KubernetesClusterConfig).where(KubernetesClusterConfig.enabled.is_(True))
    stmt = stmt.order_by(
        KubernetesClusterConfig.display_order.asc(),
        KubernetesClusterConfig.name.asc(),
    )
    clusters = list((await db.execute(stmt)).scalars().all())
    return await RunnerMonitoringService().repository_pools(clusters)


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


@router.get("/jobs", response_model=list[RunnerJob])
async def list_runner_job_feed(
    db: DbSession,
    current_user: CurrentUser,
    status: str = Query("queued", description="queued / in_progress / all"),
    repository: str | None = Query(None),
    pool: str | None = Query(None),
    limit: int = Query(50, ge=1, le=200),
):
    """Queued or running CI jobs from the normalized NPU job facts."""

    stmt = select(CINpuJobFact)
    if status and status != "all":
        stmt = stmt.where(CINpuJobFact.status == status)
    if repository:
        stmt = stmt.where(CINpuJobFact.repository.ilike(f"%{repository}%"))
    if pool:
        stmt = stmt.where(CINpuJobFact.pool.ilike(f"%{pool}%"))
    if status == "queued":
        stmt = stmt.order_by(CINpuJobFact.queued_at.is_(None), CINpuJobFact.queued_at.asc())
    else:
        stmt = stmt.order_by(CINpuJobFact.started_at.desc(), CINpuJobFact.queued_at.desc())
    facts = list((await db.execute(stmt.limit(limit))).scalars().all())

    now = datetime.now(UTC)
    result: list[RunnerJob] = []
    for fact in facts:
        waiting_seconds = None
        if fact.queued_at:
            end = fact.started_at or now
            if end.tzinfo is None:
                end = end.replace(tzinfo=UTC)
            queued_at = fact.queued_at if fact.queued_at.tzinfo else fact.queued_at.replace(tzinfo=UTC)
            waiting_seconds = max(int((end - queued_at).total_seconds()), 0)
        labels = fact.runner_labels if isinstance(fact.runner_labels, list) else []
        result.append(
            RunnerJob(
                job_id=int(fact.job_id),
                run_id=int(fact.run_id) if fact.run_id else None,
                repository=fact.repository,
                pool=fact.pool,
                workflow_name=fact.workflow_name,
                job_name=fact.job_name,
                status=fact.status,
                conclusion=fact.conclusion,
                runner_labels=[str(label) for label in labels],
                hardware=fact.accelerator_model,
                queued_at=_iso(fact.queued_at),
                waiting_seconds=waiting_seconds,
                started_at=_iso(fact.started_at),
                completed_at=_iso(fact.completed_at),
                job_url=fact.job_url,
                detail_url=f"/ci/jobs/{fact.job_id}",
            )
        )
    return result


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
        .order_by(CIJob.started_at.desc())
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


@router.post("/snapshots", response_model=RunnerSnapshotResponse)
async def capture_runner_snapshot(db: DbSession, current_user: CurrentAdminUser):
    """Capture one runner health aggregate snapshot."""

    return await capture_snapshot(db)


@router.get("/trend", response_model=RunnerTrendResponse)
async def get_runner_trend(
    db: DbSession,
    current_user: CurrentUser,
    hours: int = Query(24, ge=1, le=24 * 30),
    repository: str | None = Query(None),
):
    """Return aggregated runner health trend points."""

    return await query_trend(db, hours=hours, repository=repository)


@router.get("/capacity", response_model=RunnerCapacityResponse)
async def get_runner_capacity(db: DbSession, current_user: CurrentUser):
    """Recommend capacity actions per repository from inventory and live state."""

    stmt = select(KubernetesClusterConfig).where(KubernetesClusterConfig.enabled.is_(True))
    stmt = stmt.order_by(
        KubernetesClusterConfig.display_order.asc(),
        KubernetesClusterConfig.name.asc(),
    )
    clusters = list((await db.execute(stmt)).scalars().all())
    live = await RunnerMonitoringService().list_instances(clusters)

    queued_rows = (
        await db.execute(
            select(CINpuJobFact)
            .where(CINpuJobFact.status == "queued")
            .limit(1000)
        )
    ).scalars().all()
    queued_jobs = [{"repository": row.repository} for row in queued_rows]

    from resource_dashboard.cluster_inventory import load_inventory

    configured: dict[str, int] = {}
    for route in load_inventory().get("repositories") or []:
        repository = str(route.get("repository") or "")
        if repository:
            configured[repository] = configured.get(repository, 0) + int(route.get("runner_count") or 0)
    return evaluate_capacity(live["instances"], queued_jobs, configured)


@router.get("/diagnostics/crd-sample")
async def get_runner_crd_sample(db: DbSession, current_user: CurrentAdminUser):
    """Return sanitized ARC CRD samples for field calibration."""

    stmt = select(KubernetesClusterConfig).where(KubernetesClusterConfig.enabled.is_(True))
    stmt = stmt.order_by(
        KubernetesClusterConfig.display_order.asc(),
        KubernetesClusterConfig.name.asc(),
    )
    clusters = list((await db.execute(stmt)).scalars().all())
    return await collect_crd_samples(clusters)


@router.get("/data-quality", response_model=RunnerDataQualityResponse)
async def get_runner_data_quality(db: DbSession, current_user: CurrentUser):
    """Expose collection coverage and field completeness for runner data."""

    stmt = select(KubernetesClusterConfig).where(KubernetesClusterConfig.enabled.is_(True))
    stmt = stmt.order_by(
        KubernetesClusterConfig.display_order.asc(),
        KubernetesClusterConfig.name.asc(),
    )
    clusters = list((await db.execute(stmt)).scalars().all())
    live = await RunnerMonitoringService().list_instances(clusters)
    return evaluate_data_quality(live["instances"], live["errors"], len(clusters))
