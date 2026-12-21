"""Contract tests for the upstream cluster inventory transformation."""

from __future__ import annotations

from resource_dashboard.cluster_inventory import (
    build_inventory_matrix,
    transform_upstream,
)
from resource_dashboard.cluster_inventory_live import attach_live_metrics


def test_transform_upstream_builds_clusters_matrix_and_routes() -> None:
    payload = {
        "generated_at": "2026-12-17 11:19 CST",
        "inventory_updated_at": "2026-12-16",
        "inventory": {
            "generated_at": "2026-12-16",
            "clusters": {"c1": {"910B1": {"machines": 2, "cards": 16}}},
        },
        "overview": {
            "cluster_regions": {"c1": "华北三"},
            "rows": [{"chips": ["910B1"], "clusters": {"c1": {"machines": 2, "cards": 16, "active": True}}}],
        },
        "repos": {
            "org/repo": {
                "pools": [
                    {
                        "tag": "a2b1",
                        "chips": ["910B1"],
                        "labels": ["linux-aarch64-a2b1-fed-1", "linux-aarch64-a2b1-fed-2"],
                        "targets": [{"cluster": "c1", "machines": 2, "cards": 16}],
                    }
                ]
            }
        },
    }

    data = transform_upstream(payload)

    assert data["physical_inventory_at"] == "2026-12-16"
    assert len(data["clusters"]) == 1
    model = data["clusters"][0]["models"][0]
    assert (model["nodes"], model["cards"], model["chip_variant"]) == (2, 16, "a2b1")
    assert model["karmada_member"] is True
    assert data["repositories"][0]["runner_count"] == 2
    matrix = build_inventory_matrix(data["clusters"])
    assert matrix["totals"]["total_nodes"] == 2
    assert matrix["totals"]["total_cards"] == 16


def test_attach_live_metrics_matches_alias_and_matrix_row() -> None:
    inventory = {
        "clusters": [
            {"cluster_name": "cn12-001", "alias": "ascend-cn12-001-cluster", "models": []},
        ],
        "matrix": {"rows": [{"cluster_name": "cn12-001", "cells": {}}]},
    }
    metrics = [
        {
            "cluster_id": 7,
            "cluster_name": "ascend-cn12-001-cluster",
            "npu_total": 160,
            "npu_used": 40,
            "npu_available": 120,
            "utilization": 25.0,
            "executing_pods_count": 3,
            "collected_at": "2026-12-21T00:00:00",
        }
    ]

    attach_live_metrics(inventory, metrics)

    assert inventory["clusters"][0]["live"]["npu_available"] == 120
    assert inventory["clusters"][0]["live"]["matched_by"] == "alias"
    assert inventory["matrix"]["rows"][0]["live"]["cluster_id"] == 7
