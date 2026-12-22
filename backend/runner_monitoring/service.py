"""Collect live ARC ephemeral runner instances from Kubernetes clusters."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import Any

from infrastructure.clients.kubernetes_client import (
    KubernetesClientFactory,
    list_all_ephemeral_runners,
    list_ephemeral_runners,
)
from infrastructure.persistence.models import KubernetesClusterConfig
from resource_dashboard.cluster_inventory import load_inventory
from resource_dashboard.service import parse_job_workflow_ref

logger = logging.getLogger(__name__)

_BUSY_STATES = {"running", "busy", "assigned", "working"}
_IDLE_STATES = {"idle", "ready", "waiting", "pending"}
_OFFLINE_STATES = {"offline", "failed", "terminated", "stopped", "succeeded"}
_POOL_LABEL_KEYS = (
    "actions.github.com/scale-set-name",
    "actions.github.com/runner-scale-set-name",
    "actions.github.com/runner-group-name",
    "runner-scale-set",
    "scale-set-name",
)


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat()
    return str(value)


def _first_int(status: dict[str, Any], keys: tuple[str, ...]) -> int | None:
    for key in keys:
        value = status.get(key)
        if value is None:
            continue
        try:
            return int(value)
        except (TypeError, ValueError):
            continue
    return None


def _runner_labels(metadata: dict[str, Any], status: dict[str, Any]) -> list[str]:
    labels = status.get("labels")
    if isinstance(labels, list):
        return [str(label) for label in labels]
    return sorted(str(key) for key in (metadata.get("labels") or {}))


def _pool_name(metadata: dict[str, Any], status: dict[str, Any]) -> str | None:
    labels = metadata.get("labels") or {}
    annotations = metadata.get("annotations") or {}
    for source in (labels, annotations):
        for key in _POOL_LABEL_KEYS:
            value = source.get(key)
            if value:
                return str(value)
    value = status.get("runnerScaleSetName") or status.get("scaleSetName")
    return str(value) if value else None


def _runner_status(status: dict[str, Any]) -> str:
    busy = status.get("busy")
    if busy is True:
        return "busy"
    state = str(status.get("state") or status.get("phase") or "").strip().lower()
    if state in _BUSY_STATES:
        return "busy"
    if state in _IDLE_STATES:
        return "idle"
    if state in _OFFLINE_STATES:
        return "offline"
    if status.get("jobWorkflowRef") or status.get("jobID"):
        return "busy"
    return "unknown"


def _runner_from_crd(cluster: KubernetesClusterConfig, runner: dict[str, Any]) -> dict[str, Any]:
    metadata = runner.get("metadata") or {}
    status = runner.get("status") or {}
    name = str(metadata.get("name") or "unknown")
    namespace = metadata.get("namespace")
    job_ref = status.get("jobWorkflowRef")
    job_info = parse_job_workflow_ref(job_ref) or {}
    job_id = _first_int(status, ("jobId", "jobID", "job_id"))
    run_id = _first_int(status, ("workflowRunId", "workflowRunID", "runID", "runId"))
    repository = status.get("jobRepositoryName") or job_info.get("repository")
    job_url = None
    if repository and job_id:
        job_url = f"https://github.com/{repository}/actions/runs/{run_id}/job/{job_id}" if run_id else None
    current_job = None
    if job_ref or job_id:
        current_job = {
            "job_id": job_id,
            "run_id": run_id,
            "repository": repository,
            "workflow_name": job_info.get("workflow_path"),
            "job_name": status.get("jobDisplayName") or status.get("jobName"),
            "job_url": job_url,
            "started_at": _iso(status.get("startedAt") or status.get("jobStartedAt")),
        }
    return {
        "runner_id": f"{cluster.name}/{namespace or '_'}/{name}",
        "runner_name": status.get("runnerName") or name,
        "pool_name": _pool_name(metadata, status),
        "cluster_name": cluster.name,
        "namespace": namespace,
        "status": _runner_status(status),
        "pod_name": status.get("podName") or name,
        "node_name": status.get("nodeName"),
        "runner_labels": _runner_labels(metadata, status),
        "current_job": current_job,
        "last_seen_at": _iso(status.get("lastTransitionTime") or status.get("lastSeenAt")),
        "created_at": _iso(metadata.get("creationTimestamp")),
    }


def _group_summaries(
    instances: list[dict[str, Any]], key: str, fallback: str = "未知"
) -> list[dict[str, Any]]:
    groups: dict[str, dict[str, Any]] = {}
    for instance in instances:
        name = instance.get(key) or fallback
        group = groups.setdefault(
            str(name),
            {"name": str(name), "total": 0, "idle": 0, "busy": 0, "offline": 0, "unknown": 0, "utilization": 0.0},
        )
        group["total"] += 1
        state = instance.get("status") or "unknown"
        if state in ("idle", "busy", "offline"):
            group[state] += 1
        else:
            group["unknown"] += 1
    for group in groups.values():
        group["utilization"] = round(group["busy"] / group["total"] * 100, 1) if group["total"] else 0.0
    return sorted(groups.values(), key=lambda item: item["total"], reverse=True)


class RunnerMonitoringService:
    def __init__(self) -> None:
        self.client_factory = KubernetesClientFactory()

    async def list_instances(
        self,
        clusters: list[KubernetesClusterConfig],
        *,
        status: str | None = None,
        cluster_name: str | None = None,
        repository: str | None = None,
        label: str | None = None,
    ) -> dict[str, Any]:
        tasks = [self._safe_cluster_instances(cluster) for cluster in clusters]
        results = await asyncio.gather(*tasks)
        instances = [instance for result in results for instance in result[0]]
        errors = [result[1] for result in results if result[1]]

        if status:
            instances = [item for item in instances if item["status"] == status]
        if cluster_name:
            needle = cluster_name.lower()
            instances = [item for item in instances if needle in item["cluster_name"].lower()]
        if repository:
            needle = repository.lower()
            instances = [
                item for item in instances
                if needle in str((item.get("current_job") or {}).get("repository") or "").lower()
            ]
        if label:
            needle = label.lower()
            instances = [
                item for item in instances
                if any(needle in value.lower() for value in item["runner_labels"])
            ]

        instances.sort(key=lambda item: (item["cluster_name"], item["runner_name"]))
        totals: dict[str, int] = {"total": len(instances)}
        for state in ("idle", "busy", "offline", "unknown"):
            totals[state] = sum(1 for item in instances if item["status"] == state)
        return {
            "generated_at": datetime.now(UTC).isoformat(),
            "instances": instances,
            "totals": totals,
            "errors": errors,
        }

    async def overview(self, clusters: list[KubernetesClusterConfig]) -> dict[str, Any]:
        """Aggregate a single live collection into overview cards and pool tables."""

        result = await self.list_instances(clusters)
        instances = result["instances"]
        return {
            "generated_at": result["generated_at"],
            "totals": result["totals"],
            "by_cluster": _group_summaries(instances, "cluster_name"),
            "by_pool": _group_summaries(instances, "pool_name", fallback="未标注资源池"),
            "top_busy_pools": sorted(
                _group_summaries(instances, "pool_name", fallback="未标注资源池"),
                key=lambda item: item["utilization"],
                reverse=True,
            )[:5],
            "errors": result["errors"],
        }

    async def repository_pools(self, clusters: list[KubernetesClusterConfig]) -> dict[str, Any]:
        """Merge the static repository routes with live runner counts."""

        inventory = load_inventory()
        pools: dict[str, dict[str, Any]] = {}
        for route in inventory.get("repositories") or []:
            repository = str(route.get("repository") or "")
            if not repository:
                continue
            pool = pools.setdefault(
                repository,
                {
                    "repository": repository,
                    "routes": 0,
                    "configured_runners": 0,
                    "target_clusters": set(),
                    "chip_types": set(),
                    "live_total": 0,
                    "idle": 0,
                    "busy": 0,
                    "offline": 0,
                    "unknown": 0,
                    "utilization": 0.0,
                },
            )
            pool["routes"] += 1
            pool["configured_runners"] += int(route.get("runner_count") or 0)
            pool["target_clusters"].update(str(item) for item in (route.get("target_clusters") or []))
            pool["chip_types"].update(str(item) for item in (route.get("chip_types") or []))

        result = await self.list_instances(clusters)
        for instance in result["instances"]:
            repository = str((instance.get("current_job") or {}).get("repository") or "")
            if not repository:
                continue
            pool = pools.setdefault(
                repository,
                {
                    "repository": repository,
                    "routes": 0,
                    "configured_runners": 0,
                    "target_clusters": set(),
                    "chip_types": set(),
                    "live_total": 0,
                    "idle": 0,
                    "busy": 0,
                    "offline": 0,
                    "unknown": 0,
                    "utilization": 0.0,
                },
            )
            pool["live_total"] += 1
            state = instance.get("status") or "unknown"
            if state in ("idle", "busy", "offline"):
                pool[state] += 1
            else:
                pool["unknown"] += 1

        rows = []
        for pool in pools.values():
            pool["target_clusters"] = sorted(pool["target_clusters"])
            pool["chip_types"] = sorted(pool["chip_types"])
            pool["utilization"] = (
                round(pool["busy"] / pool["live_total"] * 100, 1) if pool["live_total"] else 0.0
            )
            rows.append(pool)
        rows.sort(key=lambda item: (item["live_total"], item["configured_runners"]), reverse=True)
        return {
            "generated_at": result["generated_at"],
            "pools": rows,
            "errors": result["errors"],
        }

    async def _safe_cluster_instances(
        self, cluster: KubernetesClusterConfig
    ) -> tuple[list[dict[str, Any]], dict[str, str] | None]:
        try:
            items = await asyncio.wait_for(self._cluster_instances(cluster), timeout=45)
            return [_runner_from_crd(cluster, runner) for runner in items], None
        except Exception as exc:
            message = str(exc) or type(exc).__name__
            logger.warning("Failed to collect runners from %s: %s", cluster.name, message)
            return [], {"cluster_name": cluster.name, "error": message}

    async def _cluster_instances(self, cluster: KubernetesClusterConfig) -> list[dict[str, Any]]:
        api_client = await self.client_factory.create_api_client(cluster)
        try:
            try:
                return await list_all_ephemeral_runners(api_client)
            except Exception:
                namespaces = [item.strip() for item in (cluster.namespaces or "").split(",") if item.strip()]
                items: list[dict[str, Any]] = []
                seen: set[str] = set()
                for namespace in namespaces:
                    try:
                        runners = await list_ephemeral_runners(api_client, namespace)
                    except Exception:
                        continue
                    for runner in runners:
                        name = str((runner.get("metadata") or {}).get("name") or "")
                        if name and name not in seen:
                            seen.add(name)
                            items.append(runner)
                return items
        finally:
            await api_client.close()
