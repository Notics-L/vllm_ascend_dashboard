from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

DEFAULT_RESOURCE_DASHBOARD_NAMESPACE = "vllm-project"


def normalize_namespaces_value(value: str | None) -> str:
    namespaces = []
    seen = set()
    for item in (value or "").split(","):
        namespace = item.strip()
        if namespace and namespace not in seen:
            namespaces.append(namespace)
            seen.add(namespace)
    return ",".join(namespaces) if namespaces else DEFAULT_RESOURCE_DASHBOARD_NAMESPACE


class KubernetesClusterBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    description: str | None = Field(None, max_length=500)
    context: str | None = Field(None, max_length=200)
    default_label_selector: str | None = Field(None, max_length=500)
    inventory_cluster_names: str | None = Field(None, max_length=500, description="逗号分隔的台账集群名或别名")
    namespaces: str = Field("vllm-project", min_length=1, max_length=500, description="逗号分隔的命名空间列表")
    npu_resource_name: str = Field("huawei.com/Ascend910", min_length=1, max_length=200)
    enabled: bool = True
    display_order: int = 0

    @field_validator("default_label_selector", "inventory_cluster_names", "context")
    @classmethod
    def normalize_empty_string(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

    @field_validator("namespaces", mode="before")
    @classmethod
    def normalize_namespaces(cls, value: str) -> str:
        return normalize_namespaces_value(value)


class KubernetesClusterCreate(KubernetesClusterBase):
    kubeconfig: str = Field(..., min_length=1)


class KubernetesClusterUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=100)
    description: str | None = Field(None, max_length=500)
    kubeconfig: str | None = None
    context: str | None = Field(None, max_length=200)
    default_label_selector: str | None = Field(None, max_length=500)
    inventory_cluster_names: str | None = Field(None, max_length=500)
    namespaces: str | None = Field(None, min_length=1, max_length=500)
    npu_resource_name: str | None = Field(None, min_length=1, max_length=200)
    enabled: bool | None = None
    display_order: int | None = None

    @field_validator("kubeconfig", "default_label_selector", "inventory_cluster_names", "context")
    @classmethod
    def normalize_empty_string(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

    @field_validator("namespaces", mode="before")
    @classmethod
    def normalize_namespaces(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_namespaces_value(value)


class KubernetesClusterResponse(KubernetesClusterBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kubeconfig_configured: bool = True
    created_by: int | None = None
    created_at: datetime
    updated_at: datetime


class KubernetesClusterTestResponse(BaseModel):
    success: bool
    message: str
    node_count: int = 0
    pod_count: int = 0


class ResourceQuantity(BaseModel):
    cpu_cores: float = 0
    memory_bytes: float = 0
    npu: float = 0


class ResourceNodeInfo(BaseModel):
    node_name: str
    total: ResourceQuantity
    used: ResourceQuantity
    available: ResourceQuantity
    running_instances: int = 0
    executing_pods_count: int = 0


class ResourcePodInfo(BaseModel):
    cluster_id: int
    cluster_name: str
    namespace: str
    name: str
    phase: str | None = None
    # The scheduler's latest PodScheduled condition is retained in resource
    # snapshots so a long Pending wait can be explained after collection.
    scheduling_reason: str | None = None
    scheduling_message: str | None = None
    node_selector: dict[str, str] = Field(default_factory=dict)
    node_name: str | None = None
    labels: dict[str, str] = Field(default_factory=dict)
    created_at: datetime | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    # Timestamp of the latest resource collection that observed this Pod.
    # It lets the timeline distinguish a currently Pending Pod from an older
    # Pending observation after the Pod has disappeared from Kubernetes.
    last_observed_at: datetime | None = None
    duration_seconds: int | None = None
    repository: str | None = None
    repository_url: str | None = None
    workflow_path: str | None = None
    workflow_url: str | None = None
    pr_number: int | None = None
    pr_url: str | None = None
    job_workflow_ref: str | None = None
    workflow_run_id: int | None = None
    run_url: str | None = None
    requests: ResourceQuantity
    containers: list[str] = Field(default_factory=list)


class ClusterResourceSummary(BaseModel):
    cluster_id: int
    cluster_name: str
    total: ResourceQuantity
    used: ResourceQuantity
    available: ResourceQuantity
    running_instances: int = 0
    executing_pods_count: int = 0
    pending_pods_count: int = 0
    pending_npu: float = 0
    executed_pods_count: int = 0
    node_resources: list[ResourceNodeInfo] = Field(default_factory=list)
    executing_pods: list[ResourcePodInfo] = Field(default_factory=list)
    scope: dict[str, Any]
    error: str | None = None


class ResourceDashboardResponse(BaseModel):
    overall: ClusterResourceSummary
    clusters: list[ClusterResourceSummary]
    executing_pods: list[ResourcePodInfo]
    executed_pods: list[ResourcePodInfo]


class ResourcePodTimelineResponse(BaseModel):
    """Pod lifecycles observed in a bounded resource-metrics window."""

    generated_at: datetime
    window_start: datetime
    pods: list[ResourcePodInfo] = Field(default_factory=list)


class PodSchedulingDiagnosticsResponse(BaseModel):
    """Read-only live scheduling view; kubeconfig and tokens never leave the server."""

    cluster_id: int
    cluster_name: str
    namespace: str
    name: str
    phase: str | None = None
    node_name: str | None = None
    scheduler_name: str | None = None
    priority_class_name: str | None = None
    resource_requests: ResourceQuantity
    node_selector: dict[str, str] = Field(default_factory=dict)
    required_node_affinity: dict[str, Any] | None = None
    tolerations: list[dict[str, Any]] = Field(default_factory=list)
    pod_scheduled_condition: dict[str, Any] | None = None


class ClusterInventoryModel(BaseModel):
    """One hardware model entry of a physical cluster."""

    model: str
    architecture: str
    chip_family: str
    chip_variant: str
    nodes: int = 0
    cards_per_node: int = 0
    cards: int = 0
    karmada_member: bool = False


class ClusterInventoryLive(BaseModel):
    """Latest persisted NPU snapshot matched to an inventory cluster."""

    cluster_id: int
    cluster_name: str
    npu_total: float = 0
    npu_used: float = 0
    npu_available: float = 0
    utilization: float = 0
    executing_pods_count: int = 0
    collected_at: str | None = None
    matched_by: str = "name"


class ClusterInventoryCluster(BaseModel):
    cluster_name: str
    region: str | None = None
    alias: str | None = None
    models: list[ClusterInventoryModel] = Field(default_factory=list)
    live: ClusterInventoryLive | None = None


class ClusterInventoryStats(BaseModel):
    clusters: int = 0
    nodes: int = 0
    cards: int = 0
    models: int = 0
    projects: int = 0
    runners: int = 0


class ClusterInventoryMatrixColumn(BaseModel):
    key: str
    family: str
    label: str


class ClusterInventoryMatrixCell(BaseModel):
    nodes: int = 0
    cards: int = 0
    karmada_member: bool = False


class ClusterInventoryMatrixRow(BaseModel):
    cluster_name: str
    region: str | None = None
    alias: str | None = None
    cells: dict[str, ClusterInventoryMatrixCell] = Field(default_factory=dict)
    total_nodes: int = 0
    total_cards: int = 0
    live: ClusterInventoryLive | None = None


class ClusterInventoryMatrixTotals(BaseModel):
    cells: dict[str, ClusterInventoryMatrixCell] = Field(default_factory=dict)
    total_nodes: int = 0
    total_cards: int = 0


class ClusterInventoryMatrix(BaseModel):
    columns: list[ClusterInventoryMatrixColumn] = Field(default_factory=list)
    rows: list[ClusterInventoryMatrixRow] = Field(default_factory=list)
    totals: ClusterInventoryMatrixTotals


class ClusterInventoryResponse(BaseModel):
    generated_at: str | None = None
    physical_inventory_at: str | None = None
    stats: ClusterInventoryStats
    clusters: list[ClusterInventoryCluster] = Field(default_factory=list)
    matrix: ClusterInventoryMatrix
    repositories: list[str] = Field(default_factory=list)


class ClusterInventoryRouteAvailable(BaseModel):
    cluster_name: str
    nodes: int = 0
    cards: int = 0


class ClusterInventoryRoute(BaseModel):
    repository: str
    label: str
    scale_set_name: str | None = None
    target_clusters: list[str] = Field(default_factory=list)
    chip_types: list[str] = Field(default_factory=list)
    runner_count: int = 0
    available_clusters: list[ClusterInventoryRouteAvailable] = Field(default_factory=list)
    available_nodes: int = 0
    available_cards: int = 0


class ClusterInventoryRouteResponse(BaseModel):
    repository: str | None = None
    total: int = 0
    routes: list[ClusterInventoryRoute] = Field(default_factory=list)
