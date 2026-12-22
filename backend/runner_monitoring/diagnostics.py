"""Read-only ARC CRD diagnostics with secret-safe sanitization."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from infrastructure.clients.kubernetes_client import (
    KubernetesClientFactory,
    list_all_autoscaling_runner_sets,
    list_all_ephemeral_runners,
)
from infrastructure.persistence.models import KubernetesClusterConfig

_SENSITIVE_MARKERS = ("token", "secret", "password", "private", "credential", "key")
_DROP_KEYS = {"managedFields", "uid", "resourceVersion", "selfLink", "generation"}


def _sanitize(value: Any, key: str = "") -> Any:
    if any(marker in key.lower() for marker in _SENSITIVE_MARKERS) and not isinstance(value, (dict, list)):
        return "<redacted>"
    if isinstance(value, dict):
        return {
            item_key: _sanitize(item_value, item_key)
            for item_key, item_value in value.items()
            if item_key not in _DROP_KEYS
        }
    if isinstance(value, list):
        return [_sanitize(item, key) for item in value]
    return value


def _field_names(value: dict[str, Any] | None) -> list[str]:
    return sorted((value or {}).keys())


async def collect_crd_samples(clusters: list[KubernetesClusterConfig]) -> dict[str, Any]:
    factory = KubernetesClientFactory()
    results = []
    for cluster in clusters:
        entry: dict[str, Any] = {
            "cluster_name": cluster.name,
            "ephemeral_runner_count": 0,
            "autoscaling_runner_set_count": 0,
            "ephemeral_runner_status_fields": [],
            "ephemeral_runner_spec_fields": [],
            "metadata_label_keys": [],
            "ephemeral_runner_sample": None,
            "autoscaling_runner_set_sample": None,
            "errors": [],
        }
        try:
            api_client = await factory.create_api_client(cluster)
        except Exception as exc:
            entry["errors"].append(str(exc) or type(exc).__name__)
            results.append(entry)
            continue
        try:
            try:
                runners = await list_all_ephemeral_runners(api_client)
            except Exception as exc:
                runners = []
                entry["errors"].append(f"ephemeralrunners: {exc}")
            try:
                scale_sets = await list_all_autoscaling_runner_sets(api_client)
            except Exception as exc:
                scale_sets = []
                entry["errors"].append(f"autoscalingrunnersets: {exc}")

            entry["ephemeral_runner_count"] = len(runners)
            entry["autoscaling_runner_set_count"] = len(scale_sets)
            if runners:
                sample = runners[0]
                entry["ephemeral_runner_status_fields"] = _field_names(sample.get("status"))
                entry["ephemeral_runner_spec_fields"] = _field_names(sample.get("spec"))
                entry["metadata_label_keys"] = _field_names((sample.get("metadata") or {}).get("labels"))
                entry["ephemeral_runner_sample"] = _sanitize(sample)
            if scale_sets:
                entry["autoscaling_runner_set_sample"] = _sanitize(scale_sets[0])
        finally:
            await api_client.close()
        results.append(entry)
    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "clusters": results,
    }
