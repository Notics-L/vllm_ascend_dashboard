"""Static cluster inventory and Karmada runner routing aggregation.

The inventory is a versioned JSON snapshot next to this module.  It is the
authoritative source for physical hardware (model, nodes, cards) and the
repository -> runner label -> target cluster mapping.  Live utilization stays in
the existing Kubernetes-backed resource dashboard; this module only answers
"what hardware exists and where can a repository run".

A refresh helper can pull the upstream ``cluster-resources.json`` snapshot and
rewrite the local file, preserving curated metadata (region alias, model name and
architecture) that the upstream snapshot does not carry.
"""

from __future__ import annotations

import json
import logging
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

_INVENTORY_PATH = Path(__file__).resolve().parent / "cluster_inventory.json"
DEFAULT_UPSTREAM_INVENTORY_URL = (
    "https://raw.githubusercontent.com/ascend-gha-runners/docs/main/docs/assets/cluster-resources.json"
)

_CHIP_COLUMNS: tuple[dict[str, str], ...] = (
    {"key": "a2b1", "family": "A2", "label": "910B1"},
    {"key": "a2b2", "family": "A2", "label": "910B2"},
    {"key": "a2b3", "family": "A2", "label": "910B3"},
    {"key": "a2b4", "family": "A2", "label": "910B4 / B4-1"},
    {"key": "a3", "family": "A3", "label": "Ascend 910C"},
    {"key": "a5-950pr", "family": "A5", "label": "950PR"},
    {"key": "a5-950dt", "family": "A5", "label": "950DT"},
    {"key": "310p3", "family": "310P", "label": "310P3"},
)

# Upstream inventory keys are the scheduler resource names, not market models.
_CHIP_META: dict[str, dict[str, str]] = {
    "910B1": {"family": "A2", "variant": "a2b1", "model": "Ascend 910B1"},
    "910B2": {"family": "A2", "variant": "a2b2", "model": "Ascend 910B2"},
    "910B3": {"family": "A2", "variant": "a2b3", "model": "Ascend 910B3"},
    "910B4": {"family": "A2", "variant": "a2b4", "model": "Ascend 910B4"},
    "910B4-1": {"family": "A2", "variant": "a2b4", "model": "Ascend 910B4-1"},
    "Ascend910": {"family": "A3", "variant": "a3", "model": "Atlas 800 A3 (910C)"},
    "Ascend950PR": {"family": "A5", "variant": "a5-950pr", "model": "Ascend 950PR"},
    "Ascend950DT": {"family": "A5", "variant": "a5-950dt", "model": "Ascend 950DT"},
    "310P3": {"family": "310P", "variant": "310p3", "model": "Ascend 310P3"},
}


@lru_cache(maxsize=1)
def load_inventory() -> dict[str, Any]:
    """Load and validate the inventory snapshot once per process."""

    try:
        raw = json.loads(_INVENTORY_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        logger.warning("cluster inventory file is missing: %s", _INVENTORY_PATH)
        return {"generated_at": None, "physical_inventory_at": None, "clusters": [], "repositories": []}
    except json.JSONDecodeError:
        logger.exception("cluster inventory file is not valid JSON: %s", _INVENTORY_PATH)
        return {"generated_at": None, "physical_inventory_at": None, "clusters": [], "repositories": []}

    clusters = raw.get("clusters") or []
    repositories = raw.get("repositories") or []
    return {
        "generated_at": raw.get("generated_at"),
        "physical_inventory_at": raw.get("physical_inventory_at"),
        "clusters": clusters,
        "repositories": repositories,
    }


def _inventory_clusters() -> list[dict[str, Any]]:
    return list(load_inventory().get("clusters") or [])


def _inventory_routes() -> list[dict[str, Any]]:
    return list(load_inventory().get("repositories") or [])


def _build_stats(clusters: list[dict[str, Any]], routes: list[dict[str, Any]]) -> dict[str, int]:
    models = {
        model.get("model")
        for cluster in clusters
        for model in (cluster.get("models") or [])
        if model.get("model")
    }
    projects = {route.get("repository") for route in routes if route.get("repository")}
    return {
        "clusters": len(clusters),
        "nodes": sum(int(model.get("nodes") or 0) for cluster in clusters for model in (cluster.get("models") or [])),
        "cards": sum(int(model.get("cards") or 0) for cluster in clusters for model in (cluster.get("models") or [])),
        "models": len(models),
        "projects": len(projects),
        "runners": sum(int(route.get("runner_count") or 0) for route in routes),
    }


def build_inventory_matrix(clusters: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate the cluster x chip matrix from per-cluster model entries."""

    rows: list[dict[str, Any]] = []
    total_cells: dict[str, dict[str, Any]] = {
        column["key"]: {"nodes": 0, "cards": 0, "karmada_member": False}
        for column in _CHIP_COLUMNS
    }

    for cluster in clusters:
        cells: dict[str, dict[str, Any]] = {}
        for model in cluster.get("models") or []:
            key = model.get("chip_variant")
            if key not in total_cells:
                continue
            cell = cells.setdefault(key, {"nodes": 0, "cards": 0, "karmada_member": False})
            cell["nodes"] += int(model.get("nodes") or 0)
            cell["cards"] += int(model.get("cards") or 0)
            cell["karmada_member"] = cell["karmada_member"] or bool(model.get("karmada_member"))
            total = total_cells[key]
            total["nodes"] += int(model.get("nodes") or 0)
            total["cards"] += int(model.get("cards") or 0)
            total["karmada_member"] = total["karmada_member"] or bool(model.get("karmada_member"))

        rows.append(
            {
                "cluster_name": cluster.get("cluster_name"),
                "region": cluster.get("region"),
                "alias": cluster.get("alias"),
                "cells": cells,
                "total_nodes": sum(cell["nodes"] for cell in cells.values()),
                "total_cards": sum(cell["cards"] for cell in cells.values()),
            }
        )

    return {
        "columns": [dict(column) for column in _CHIP_COLUMNS],
        "rows": rows,
        "totals": {
            "cells": total_cells,
            "total_nodes": sum(cell["nodes"] for cell in total_cells.values()),
            "total_cards": sum(cell["cards"] for cell in total_cells.values()),
        },
    }


def build_inventory() -> dict[str, Any]:
    inventory = load_inventory()
    clusters = _inventory_clusters()
    routes = _inventory_routes()
    repositories = sorted({route.get("repository") for route in routes if route.get("repository")})
    return {
        "generated_at": inventory.get("generated_at"),
        "physical_inventory_at": inventory.get("physical_inventory_at"),
        "stats": _build_stats(clusters, routes),
        "clusters": clusters,
        "matrix": build_inventory_matrix(clusters),
        "repositories": repositories,
    }


def _chip_variants(chip_types: list[str] | None) -> set[str]:
    variants: set[str] = set()
    for chip in chip_types or []:
        text = str(chip).upper()
        if "310P" in text:
            variants.add("310p3")
        if "950PR" in text:
            variants.add("a5-950pr")
        if "950DT" in text:
            variants.add("a5-950dt")
        for marker, variant in (
            ("910B1", "a2b1"),
            ("910B2", "a2b2"),
            ("910B3", "a2b3"),
            ("910B4", "a2b4"),
            ("910C", "a3"),
            ("800I", "a3"),
            ("800T", "a3"),
        ):
            if marker in text:
                variants.add(variant)
    return variants


def _available_for_route(route: dict[str, Any], clusters: list[dict[str, Any]]) -> dict[str, Any]:
    targets = set(route.get("target_clusters") or [])
    variants = _chip_variants(route.get("chip_types"))
    available_clusters = []
    total_nodes = 0
    total_cards = 0
    for cluster in clusters:
        if cluster.get("cluster_name") not in targets:
            continue
        nodes = 0
        cards = 0
        for model in cluster.get("models") or []:
            if model.get("chip_variant") in variants:
                nodes += int(model.get("nodes") or 0)
                cards += int(model.get("cards") or 0)
        if nodes or cards:
            available_clusters.append(
                {"cluster_name": cluster.get("cluster_name"), "nodes": nodes, "cards": cards}
            )
            total_nodes += nodes
            total_cards += cards
    return {
        **route,
        "available_clusters": available_clusters,
        "available_nodes": total_nodes,
        "available_cards": total_cards,
    }


def query_routes(repository: str | None = None) -> dict[str, Any]:
    clusters = _inventory_clusters()
    needle = (repository or "").strip().lower()
    matched = [
        _available_for_route(route, clusters)
        for route in _inventory_routes()
        if not needle or needle in str(route.get("repository") or "").lower()
    ]
    return {"repository": repository, "total": len(matched), "routes": matched}


def _existing_metadata() -> tuple[dict[tuple[str, str], dict[str, Any]], dict[str, dict[str, Any]]]:
    """Index curated model/alias metadata so refresh does not lose it."""

    model_meta: dict[tuple[str, str], dict[str, Any]] = {}
    cluster_meta: dict[str, dict[str, Any]] = {}
    for cluster in _inventory_clusters():
        name = str(cluster.get("cluster_name") or "")
        cluster_meta[name] = cluster
        for model in cluster.get("models") or []:
            model_meta[(name, str(model.get("chip_variant") or ""))] = model
    return model_meta, cluster_meta


def _shortest_label(pool: dict[str, Any]) -> str:
    labels = [str(item) for item in (pool.get("aliases") or pool.get("labels") or []) if item]
    if not labels:
        return str(pool.get("tag") or "unknown")
    return min(labels, key=len)


def transform_upstream(payload: dict[str, Any]) -> dict[str, Any]:
    """Convert the upstream ``cluster-resources.json`` into our flat inventory."""

    inventory = payload.get("inventory") or {}
    upstream_clusters: dict[str, dict[str, Any]] = inventory.get("clusters") or {}
    overview = payload.get("overview") or {}
    regions: dict[str, str] = overview.get("cluster_regions") or {}
    model_meta, cluster_meta = _existing_metadata()

    active: set[tuple[str, str]] = set()
    for row in overview.get("rows") or []:
        row_chips = [str(chip) for chip in (row.get("chips") or [])]
        for cluster_name, cell in (row.get("clusters") or {}).items():
            if cell.get("active"):
                active.update((str(cluster_name), chip) for chip in row_chips)

    clusters: list[dict[str, Any]] = []
    for cluster_name, chips in upstream_clusters.items():
        previous_cluster = cluster_meta.get(cluster_name, {})
        models = []
        for chip_name, counts in (chips or {}).items():
            meta = _CHIP_META.get(chip_name)
            if not meta:
                logger.warning("unknown chip %s in cluster %s; skip", chip_name, cluster_name)
                continue
            previous_model = model_meta.get((cluster_name, meta["variant"]), {})
            machines = max(int(counts.get("machines") or 1), 1)
            models.append(
                {
                    "model": previous_model.get("model") or meta["model"],
                    "architecture": previous_model.get("architecture") or "arm64",
                    "chip_family": meta["family"],
                    "chip_variant": meta["variant"],
                    "nodes": int(counts.get("machines") or 0),
                    "cards_per_node": int(counts.get("cards") or 0) // machines,
                    "cards": int(counts.get("cards") or 0),
                    "karmada_member": (cluster_name, chip_name) in active,
                }
            )
        clusters.append(
            {
                "cluster_name": cluster_name,
                "region": regions.get(cluster_name) or previous_cluster.get("region") or "未知地域",
                "alias": previous_cluster.get("alias"),
                "models": models,
            }
        )

    routes: list[dict[str, Any]] = []
    for repository, info in (payload.get("repos") or {}).items():
        for pool in (info or {}).get("pools") or []:
            labels = pool.get("labels") or []
            routes.append(
                {
                    "repository": repository,
                    "label": _shortest_label(pool),
                    "scale_set_name": None,
                    "target_clusters": [str(target.get("cluster")) for target in (pool.get("targets") or [])],
                    "chip_types": [str(chip) for chip in (pool.get("chips") or [])],
                    "runner_count": max(len(labels), 1),
                }
            )

    return {
        "generated_at": payload.get("generated_at"),
        "physical_inventory_at": payload.get("inventory_updated_at") or inventory.get("generated_at"),
        "clusters": clusters,
        "repositories": routes,
    }


def _write_inventory(data: dict[str, Any]) -> None:
    temporary = _INVENTORY_PATH.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, _INVENTORY_PATH)


async def fetch_upstream_inventory(url: str | None = None) -> dict[str, Any]:
    import httpx

    source = url or os.environ.get("CLUSTER_INVENTORY_SOURCE_URL") or DEFAULT_UPSTREAM_INVENTORY_URL
    async with httpx.AsyncClient(timeout=30, follow_redirects=True) as client:
        response = await client.get(source)
        response.raise_for_status()
        return response.json()


async def refresh_inventory(url: str | None = None) -> dict[str, Any]:
    """Fetch the upstream snapshot, rewrite the local file and refresh the cache."""

    payload = await fetch_upstream_inventory(url)
    data = transform_upstream(payload)
    _write_inventory(data)
    load_inventory.cache_clear()
    result = build_inventory()
    logger.info(
        "cluster inventory refreshed: %s clusters, %s cards, %s routes",
        result["stats"]["clusters"], result["stats"]["cards"], len(data["repositories"]),
    )
    return result
