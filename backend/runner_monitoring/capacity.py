"""Capacity recommendations derived from inventory and live runner state."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import UTC, datetime
from typing import Any


def _item(
    repository: str,
    configured: int,
    state: Counter[str],
    queued: int,
) -> dict[str, Any]:
    total = sum(state.values())
    idle = state.get("idle", 0)
    busy = state.get("busy", 0)
    offline = state.get("offline", 0)
    unknown = state.get("unknown", 0)
    utilization = round(busy / total * 100, 1) if total else 0.0

    if configured and total == 0:
        severity, recommendation = "critical", "资源池无实时 Runner，请检查采集或扩容"
    elif queued > 0 and idle == 0:
        severity, recommendation = "critical", f"排队 {queued} 个 Job 且无空闲 Runner，建议扩容"
    elif total and utilization >= 85:
        severity, recommendation = "warning", "忙碌率超过 85%，建议评估扩容"
    elif configured and total < configured * 0.5:
        severity, recommendation = "warning", "实时 Runner 明显低于配置数量，请检查缩容或离线"
    elif total and utilization < 30 and idle >= busy:
        severity, recommendation = "info", "利用率偏低，可考虑缩容或复用"
    else:
        severity, recommendation = "ok", "运行正常"

    return {
        "repository": repository,
        "configured_runners": configured,
        "live_total": total,
        "idle": idle,
        "busy": busy,
        "offline": offline,
        "unknown": unknown,
        "queued_jobs": queued,
        "utilization": utilization,
        "severity": severity,
        "recommendation": recommendation,
    }


def evaluate_capacity(
    instances: list[dict[str, Any]],
    queued_jobs: list[dict[str, Any]],
    configured_by_repository: dict[str, int],
) -> dict[str, Any]:
    states: dict[str, Counter[str]] = defaultdict(Counter)
    for instance in instances:
        repository = str((instance.get("current_job") or {}).get("repository") or "")
        if not repository:
            continue
        states[repository][instance.get("status") or "unknown"] += 1
    queued = Counter(
        str(job.get("repository") or "")
        for job in queued_jobs
        if str(job.get("repository") or "")
    )

    repositories = sorted(set(states) | set(queued) | set(configured_by_repository))
    items = [
        _item(repository, int(configured_by_repository.get(repository, 0)), states.get(repository, Counter()), queued.get(repository, 0))
        for repository in repositories
    ]
    order = {"critical": 0, "warning": 1, "info": 2, "ok": 3}
    items.sort(key=lambda item: (order.get(item["severity"], 9), -item["queued_jobs"], -item["live_total"]))
    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "totals": {
            "total": len(items),
            "critical": sum(1 for item in items if item["severity"] == "critical"),
            "warning": sum(1 for item in items if item["severity"] == "warning"),
            "info": sum(1 for item in items if item["severity"] == "info"),
            "ok": sum(1 for item in items if item["severity"] == "ok"),
        },
        "items": items,
    }
