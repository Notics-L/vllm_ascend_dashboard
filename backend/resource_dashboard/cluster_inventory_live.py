"""Attach the latest persisted NPU snapshot to the static inventory ledger."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)


def _normalize(value: str | None) -> str:
    return (value or "").strip().lower()


def _candidate_tokens(cluster: dict[str, Any]) -> list[tuple[str, str]]:
    tokens = [(str(cluster.get("cluster_name") or ""), "name")]
    alias = str(cluster.get("alias") or "")
    tokens.extend((part, "alias") for part in alias.split(",") if part.strip())
    return [(token, source) for token, source in ((_normalize(item), source) for item, source in tokens) if token]


def _match_live(cluster: dict[str, Any], metrics: list[dict[str, Any]]) -> dict[str, Any] | None:
    tokens = _candidate_tokens(cluster)
    for item in metrics:
        name = _normalize(item.get("cluster_name"))
        for token, source in tokens:
            if name and name == token:
                return {**item, "matched_by": source}
    for item in metrics:
        name = _normalize(item.get("cluster_name"))
        if len(name) < 4:
            continue
        for token, _source in tokens:
            if len(token) >= 4 and (token in name or name in token):
                return {**item, "matched_by": "alias"}
    return None


async def load_latest_cluster_metrics(db: AsyncSession) -> list[dict[str, Any]]:
    """Return the newest ResourceNpuMetrics row for every cluster."""

    from sqlalchemy import and_, func, select

    from infrastructure.persistence.models import ResourceNpuMetrics

    latest = (
        select(
            ResourceNpuMetrics.cluster_id.label("cluster_id"),
            func.max(ResourceNpuMetrics.collected_at).label("collected_at"),
        )
        .group_by(ResourceNpuMetrics.cluster_id)
        .subquery()
    )
    stmt = select(ResourceNpuMetrics).join(
        latest,
        and_(
            ResourceNpuMetrics.cluster_id == latest.c.cluster_id,
            ResourceNpuMetrics.collected_at == latest.c.collected_at,
        ),
    )
    rows = (await db.execute(stmt)).scalars().all()
    result: list[dict[str, Any]] = []
    for row in rows:
        total = float(row.npu_total or 0)
        used = float(row.npu_used or 0)
        available = float(row.npu_available if row.npu_available is not None else total - used)
        utilization = float(row.npu_utilization or 0)
        if not utilization and total:
            utilization = used / total * 100
        result.append(
            {
                "cluster_id": int(row.cluster_id),
                "cluster_name": row.cluster_name,
                "npu_total": total,
                "npu_used": used,
                "npu_available": available,
                "utilization": round(utilization, 1),
                "executing_pods_count": int(row.executing_pods_count or 0),
                "collected_at": row.collected_at.isoformat() if row.collected_at else None,
            }
        )
    return result


def attach_live_metrics(inventory: dict[str, Any], metrics: list[dict[str, Any]]) -> dict[str, Any]:
    """Mutate the inventory response in place, adding a ``live`` block per cluster."""

    by_cluster: dict[str, dict[str, Any]] = {}
    for cluster in inventory.get("clusters") or []:
        live = _match_live(cluster, metrics)
        cluster["live"] = live
        if live:
            by_cluster[str(cluster.get("cluster_name"))] = live
    for row in (inventory.get("matrix") or {}).get("rows") or []:
        row["live"] = by_cluster.get(str(row.get("cluster_name")))
    return inventory
