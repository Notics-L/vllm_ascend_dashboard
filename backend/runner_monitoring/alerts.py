"""Live runner anomaly detection used by the runner monitoring alerts view."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import UTC, datetime
from typing import Any

_QUEUE_BACKLOG_THRESHOLD = 5
_MAX_NAMES = 5


def _alert(
    rule: str,
    severity: str,
    title: str,
    detail: str,
    *,
    repository: str | None = None,
    cluster_name: str | None = None,
    pool: str | None = None,
    count: int = 0,
    action_url: str | None = None,
) -> dict[str, Any]:
    return {
        "id": f"{rule}:{repository or cluster_name or pool or 'global'}",
        "rule": rule,
        "severity": severity,
        "title": title,
        "detail": detail,
        "repository": repository,
        "cluster_name": cluster_name,
        "pool": pool,
        "count": count,
        "action_url": action_url,
    }


def evaluate_alerts(
    instances: list[dict[str, Any]],
    errors: list[dict[str, str]],
    queued_jobs: list[dict[str, Any]],
) -> dict[str, Any]:
    """Evaluate live runner and queue facts into a flat alert list."""

    alerts: list[dict[str, Any]] = []

    for error in errors:
        alerts.append(
            _alert(
                "collect_failed",
                "warning",
                f"集群 {error.get('cluster_name')} 采集失败",
                error.get("error") or "未知错误",
                cluster_name=error.get("cluster_name"),
            )
        )

    offline_by_cluster: dict[str, list[str]] = defaultdict(list)
    for instance in instances:
        if instance.get("status") == "offline":
            offline_by_cluster[instance["cluster_name"]].append(instance["runner_name"])
    for cluster_name, names in offline_by_cluster.items():
        alerts.append(
            _alert(
                "runner_offline",
                "critical",
                f"{cluster_name} 有 {len(names)} 个 Runner 离线",
                "、".join(names[:_MAX_NAMES]) + (" 等" if len(names) > _MAX_NAMES else ""),
                cluster_name=cluster_name,
                count=len(names),
                action_url="/runners?tab=instances&status=offline",
            )
        )

    repository_state: dict[str, Counter[str]] = defaultdict(Counter)
    for instance in instances:
        repository = str((instance.get("current_job") or {}).get("repository") or "")
        if repository:
            repository_state[repository][instance.get("status") or "unknown"] += 1

    queued_by_repository: Counter[str] = Counter()
    queued_by_pool: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for job in queued_jobs:
        repository = str(job.get("repository") or "")
        if not repository:
            continue
        queued_by_repository[repository] += 1
        pool = str(job.get("pool") or "未标注资源池")
        queued_by_pool[pool].append(job)

    for repository, count in queued_by_repository.items():
        state = repository_state.get(repository, Counter())
        total = sum(state.values())
        idle = state.get("idle", 0)
        if total and idle == 0 and count > 0:
            alerts.append(
                _alert(
                    "no_idle_runner",
                    "critical",
                    f"{repository} 无空闲 Runner",
                    f"当前排队 {count} 个 Job，实时 Runner {total} 个，其中空闲 0 个",
                    repository=repository,
                    count=count,
                    action_url=f"/runners?tab=instances&repository={repository}",
                )
            )
        elif count >= _QUEUE_BACKLOG_THRESHOLD:
            alerts.append(
                _alert(
                    "queue_backlog",
                    "warning",
                    f"{repository} 队列积压",
                    f"当前排队 {count} 个 Job，空闲 Runner {idle} 个",
                    repository=repository,
                    count=count,
                    action_url="/runners?tab=jobs",
                )
            )

    now = datetime.now(UTC)
    for pool, jobs in queued_by_pool.items():
        if len(jobs) < _QUEUE_BACKLOG_THRESHOLD:
            continue
        oldest = min(
            (job.get("queued_at") for job in jobs if job.get("queued_at")),
            default=None,
        )
        oldest_text = ""
        if oldest:
            try:
                queued_at = datetime.fromisoformat(str(oldest).replace("Z", "+00:00"))
                if queued_at.tzinfo is None:
                    queued_at = queued_at.replace(tzinfo=UTC)
                oldest_text = f"，最长等待 {int((now - queued_at).total_seconds() // 60)} 分钟"
            except ValueError:
                pass
        alerts.append(
            _alert(
                "pool_queue_backlog",
                "warning",
                f"资源池 {pool} 队列积压",
                f"排队 {len(jobs)} 个 Job{oldest_text}",
                pool=pool,
                count=len(jobs),
                action_url="/runners?tab=jobs",
            )
        )

    severity_order = {"critical": 0, "warning": 1, "info": 2}
    alerts.sort(key=lambda item: (severity_order.get(item["severity"], 9), item["rule"]))
    return {
        "generated_at": now.isoformat(),
        "totals": {
            "total": len(alerts),
            "critical": sum(1 for item in alerts if item["severity"] == "critical"),
            "warning": sum(1 for item in alerts if item["severity"] == "warning"),
        },
        "alerts": alerts,
    }
