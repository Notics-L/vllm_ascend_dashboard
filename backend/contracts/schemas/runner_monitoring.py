"""Read-only runner monitoring schemas."""

from __future__ import annotations

from pydantic import BaseModel, Field


class RunnerCurrentJob(BaseModel):
    job_id: int | None = None
    run_id: int | None = None
    repository: str | None = None
    workflow_name: str | None = None
    job_name: str | None = None
    job_url: str | None = None
    started_at: str | None = None


class RunnerInstance(BaseModel):
    runner_id: str
    runner_name: str
    pool_name: str | None = None
    cluster_name: str
    namespace: str | None = None
    status: str = "unknown"
    pod_name: str | None = None
    node_name: str | None = None
    runner_labels: list[str] = Field(default_factory=list)
    current_job: RunnerCurrentJob | None = None
    last_seen_at: str | None = None
    created_at: str | None = None


class RunnerInstanceListResponse(BaseModel):
    generated_at: str
    instances: list[RunnerInstance] = Field(default_factory=list)
    totals: dict[str, int] = Field(default_factory=dict)
    errors: list[dict[str, str]] = Field(default_factory=list)


class RunnerJob(BaseModel):
    job_id: int
    run_id: int | None = None
    repository: str | None = None
    pool: str | None = None
    workflow_name: str | None = None
    job_name: str | None = None
    status: str | None = None
    conclusion: str | None = None
    runner_name: str | None = None
    runner_labels: list[str] = Field(default_factory=list)
    hardware: str | None = None
    queued_at: str | None = None
    waiting_seconds: int | None = None
    started_at: str | None = None
    completed_at: str | None = None
    duration_seconds: int | None = None
    job_url: str | None = None
    detail_url: str | None = None


class RunnerGroupSummary(BaseModel):
    name: str
    total: int = 0
    idle: int = 0
    busy: int = 0
    offline: int = 0
    unknown: int = 0
    utilization: float = 0


class RunnerOverviewResponse(BaseModel):
    generated_at: str
    totals: dict[str, int] = Field(default_factory=dict)
    by_cluster: list[RunnerGroupSummary] = Field(default_factory=list)
    by_pool: list[RunnerGroupSummary] = Field(default_factory=list)
    top_busy_pools: list[RunnerGroupSummary] = Field(default_factory=list)
    errors: list[dict[str, str]] = Field(default_factory=list)


class RunnerRepositoryPool(BaseModel):
    repository: str
    routes: int = 0
    configured_runners: int = 0
    target_clusters: list[str] = Field(default_factory=list)
    chip_types: list[str] = Field(default_factory=list)
    live_total: int = 0
    idle: int = 0
    busy: int = 0
    offline: int = 0
    unknown: int = 0
    utilization: float = 0


class RunnerPoolListResponse(BaseModel):
    generated_at: str
    pools: list[RunnerRepositoryPool] = Field(default_factory=list)
    errors: list[dict[str, str]] = Field(default_factory=list)


class RunnerAlert(BaseModel):
    id: str
    rule: str
    severity: str
    title: str
    detail: str
    repository: str | None = None
    cluster_name: str | None = None
    pool: str | None = None
    count: int = 0
    action_url: str | None = None


class RunnerAlertResponse(BaseModel):
    generated_at: str
    totals: dict[str, int] = Field(default_factory=dict)
    alerts: list[RunnerAlert] = Field(default_factory=list)


class RunnerTrendPoint(BaseModel):
    captured_at: str
    live_total: int = 0
    idle: int = 0
    busy: int = 0
    offline: int = 0
    unknown: int = 0
    queued_jobs: int = 0
    utilization: float = 0


class RunnerTrendResponse(BaseModel):
    generated_at: str
    hours: int = 24
    repository: str | None = None
    points: list[RunnerTrendPoint] = Field(default_factory=list)


class RunnerSnapshotResponse(BaseModel):
    captured_at: str
    repositories: int = 0
    errors: list[dict[str, str]] = Field(default_factory=list)


class RunnerCapacityItem(BaseModel):
    repository: str
    configured_runners: int = 0
    live_total: int = 0
    idle: int = 0
    busy: int = 0
    offline: int = 0
    unknown: int = 0
    queued_jobs: int = 0
    utilization: float = 0
    severity: str = "ok"
    recommendation: str = ""


class RunnerCapacityResponse(BaseModel):
    generated_at: str
    totals: dict[str, int] = Field(default_factory=dict)
    items: list[RunnerCapacityItem] = Field(default_factory=list)


class RunnerDataQualityResponse(BaseModel):
    generated_at: str
    clusters_total: int = 0
    clusters_ok: int = 0
    clusters_failed: int = 0
    runners_total: int = 0
    runner_name_rate: float = 0
    status_known_rate: float = 0
    pool_name_rate: float = 0
    node_name_rate: float = 0
    current_job_rate: float = 0
    job_link_rate: float = 0
    repository_match_rate: float = 0
    errors: list[dict[str, str]] = Field(default_factory=list)
