"""Data quality metrics for the runner monitoring data sources."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any


def _pct(numerator: int, denominator: int) -> float:
    return round(numerator / denominator * 100, 1) if denominator else 0.0


def evaluate_data_quality(
    instances: list[dict[str, Any]],
    errors: list[dict[str, str]],
    cluster_total: int,
) -> dict[str, Any]:
    total = len(instances)
    current_jobs = [item.get("current_job") for item in instances if item.get("current_job")]
    with_job = len(current_jobs)
    linked = sum(1 for job in current_jobs if job.get("job_url"))
    with_repository = sum(1 for job in current_jobs if job.get("repository"))
    status_known = sum(1 for item in instances if item.get("status") and item["status"] != "unknown")
    pool_named = sum(1 for item in instances if item.get("pool_name"))
    node_named = sum(1 for item in instances if item.get("node_name"))
    name_present = sum(1 for item in instances if item.get("runner_name"))
    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "clusters_total": cluster_total,
        "clusters_ok": max(cluster_total - len(errors), 0),
        "clusters_failed": len(errors),
        "runners_total": total,
        "runner_name_rate": _pct(name_present, total),
        "status_known_rate": _pct(status_known, total),
        "pool_name_rate": _pct(pool_named, total),
        "node_name_rate": _pct(node_named, total),
        "current_job_rate": _pct(with_job, total),
        "job_link_rate": _pct(linked, with_job),
        "repository_match_rate": _pct(with_repository, with_job),
        "errors": errors,
    }
