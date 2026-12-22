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


def _resource_pool_family(name: str | None) -> str | None:
    """Map a logical cluster name such as ``A3`` / ``A3-560T`` to a chip family."""

    text = _normalize(name).replace(" ", "")
    if "310P" in text.upper():
        return "310P"
    if "950PR" in text.upper():
        return "950PR"
    if "950DT" in text.upper():
        return "950DT"
    upper = text.upper()
    if "A3" in upper or "910C" in upper:
        return "A3-560T" if "560" in upper else "A3"
    if "A5" in upper or "950" in upper:
        return "A5"
    if "A2" in upper or "910B" in upper:
        return "A2"
    return None


def _cluster_family(cluster: dict[str, Any]) -> str | None:
    models = cluster.get("models") or []
    families = {str(model.get("chip_family") or "") for model in models if model.get("chip_family")}
    if len(families) != 1:
        return None
    family = families.pop()
    if family == "A3" and any("560T" in str(model.get("model") or "") for model in models):
        return "A3-560T"
    return family


def _metric_keys(item: dict[str, Any]) -> list[tuple[str, str]]:
    keys = [(_normalize(item.get("cluster_name")), "name")]
    explicit = str(item.get("inventory_cluster_names") or "")
    keys.extend((_normalize(part), "explicit") for part in explicit.split(",") if part.strip())
    return [(key, source) for key, source in keys if key]


def _match_live(cluster: dict[str, Any], metrics: list[dict[str, Any]]) -> dict[str, Any] | None:
    tokens = _candidate_tokens(cluster)
    for item in metrics:
        for key, source in _metric_keys(item):
            for token, token_source in tokens:
                if key == token:
                    matched_by = "explicit" if source == "explicit" else token_source
                    return {**item, "matched_by": matched_by}
    for item in metrics:
        for key, _source in _metric_keys(item):
            if len(key) < 4:
                continue
            for token, _token_source in tokens:
                if len(token) >= 4 and (token in key or key in token):
                    return {**item, "matched_by": "alias"}
    # Production clusters are logical pools (A2 / A3 / A3-560T / A5 / 310P).
    # Fall back to the chip family when no explicit alias mapping exists.
    family = _cluster_family(cluster)
    if family:
        for item in metrics:
            if _resource_pool_family(item.get("cluster_name")) == family:
                return {**item, "matched_by": "family"}
    return None


async def load_latest_cluster_metrics(db: AsyncSession) -> list[dict[str, Any]]:
    """Return the newest ResourceNpuMetrics row for every cluster."""

    from sqlalchemy import and_, func, select

    from infrastructure.persistence.models import KubernetesClusterConfig, ResourceNpuMetrics

    latest = (
        select(
            ResourceNpuMetrics.cluster_id.label("cluster_id"),
            func.max(ResourceNpuMetrics.collected_at).label("collected_at"),
        )
        .group_by(ResourceNpuMetrics.cluster_id)
        .subquery()
    )
    stmt = (
        select(ResourceNpuMetrics, KubernetesClusterConfig.inventory_cluster_names)
        .join(
            latest,
            and_(
                ResourceNpuMetrics.cluster_id == latest.c.cluster_id,
                ResourceNpuMetrics.collected_at == latest.c.collected_at,
            ),
        )
        .outerjoin(
            KubernetesClusterConfig,
            KubernetesClusterConfig.id == ResourceNpuMetrics.cluster_id,
        )
    )
    rows = (await db.execute(stmt)).all()
    result: list[dict[str, Any]] = []
    for row, inventory_cluster_names in rows:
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
                "inventory_cluster_names": inventory_cluster_names,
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
