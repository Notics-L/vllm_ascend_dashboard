"""Static cluster inventory and Karmada runner routing aggregation.

The inventory is a versioned JSON snapshot next to this module.  It is the
authoritative source for physical hardware (model, nodes, cards) and the
repository -> runner label -> target cluster mapping.  Live utilization stays in
the existing Kubernetes-backed resource dashboard; this module only answers
"what hardware exists and where can a repository run".
"""

from __future__ import annotations

import json
import logging
from functools import lru_cache
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

_INVENTORY_PATH = Path(__file__).resolve().parent / "cluster_inventory.json"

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
