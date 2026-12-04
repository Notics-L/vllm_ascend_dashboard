"""上游全量用例全景的聚合口径测试。"""
from __future__ import annotations

from datetime import UTC, datetime

import httpx
import pytest

from upstream_test.collector import UpstreamTestCollector
from upstream_test.landscape import LANDSCAPE_SCHEMA, build_landscape, is_upstream_case

TREE = [
    {"type": "blob", "path": "tests/v1/test_a.py", "size": 1024},
    {"type": "blob", "path": "tests/v1/test_b.py", "size": 3000},
    {"type": "blob", "path": "tests/v1/utils.py", "size": 100},
    {"type": "tree", "path": "tests/v1/sub", "size": None},
    {"type": "blob", "path": "tests/models/test_c.py", "size": 20_000},
    {"type": "blob", "path": "tests/test_root.py", "size": 60_000},
    {"type": "blob", "path": "vllm/test_x.py", "size": 999},
]

def _build(**overrides):
    params = {
        "version": "v0.34.0",
        "commit_sha": "commit-34",
        "tree_sha": "tree-1",
        "source_repo": "vllm-project/vllm",
        "generated_at": datetime(2026, 11, 30, 12, 0, tzinfo=UTC),
    }
    params.update(overrides)
    return build_landscape(TREE, **params)


def test_is_upstream_case_matches_the_total_count_rule() -> None:
    assert is_upstream_case("tests/v1/test_a.py")
    assert is_upstream_case("tests/test_root.py")
    assert not is_upstream_case("tests/v1/utils.py")
    assert not is_upstream_case("tests/v1/test_a.pyi")
    assert not is_upstream_case("vllm/test_a.py")
    assert not is_upstream_case("tests/v1/test_a.pyc")


def test_landscape_counts_only_test_files_and_groups_by_area() -> None:
    result = _build()

    # utils.py / 目录 / vllm 下的文件都不算用例
    assert result["totals"]["files"] == 4
    assert result["totals"]["bytes"] == 1024 + 3000 + 20_000 + 60_000
    assert result["totals"]["areas"] == 3

    areas = {row["area"]: row for row in result["areas"]}
    # 按用例数倒序：v1(2) 在最前
    assert result["areas"][0]["area"] == "v1"
    assert areas["v1"]["files"] == 2
    assert areas["v1"]["avg_bytes"] == (1024 + 3000) // 2
    assert areas["v1"]["label"] == "V1 架构"
    # 直接放在 tests/ 下的用例归到根目录
    assert areas["tests（根目录）"]["files"] == 1
    # 全景不掺动态覆盖数据，也不再输出体积分布/最大文件
    assert "weekly_covered" not in areas["v1"]
    assert "coverage" not in result
    assert "size_buckets" not in result
    assert "largest_files" not in result


def test_landscape_breaks_down_detailed_areas() -> None:
    """v1 / models 要能进一步拆到二级子目录。"""
    tree = [
        {"type": "blob", "path": "tests/v1/kv_connector/test_a.py", "size": 100},
        {"type": "blob", "path": "tests/v1/kv_connector/unit/test_b.py", "size": 300},
        {"type": "blob", "path": "tests/v1/attention/test_c.py", "size": 200},
        {"type": "blob", "path": "tests/v1/test_root.py", "size": 50},
        {"type": "blob", "path": "tests/models/multimodal/test_d.py", "size": 400},
        {"type": "blob", "path": "tests/models/language/test_e.py", "size": 500},
        {"type": "blob", "path": "tests/models/test_root.py", "size": 60},
        {"type": "blob", "path": "tests/kernels/test_f.py", "size": 70},
    ]
    result = build_landscape(
        tree,
        version="v0.34.0",
        commit_sha="commit-34",
        source_repo="vllm-project/vllm",
        generated_at=datetime(2026, 11, 30, tzinfo=UTC),
    )

    v1 = {row["name"]: row for row in result["sub_areas"]["v1"]}
    assert v1["kv_connector"]["files"] == 2
    assert v1["kv_connector"]["bytes"] == 400
    assert v1["kv_connector"]["avg_bytes"] == 200
    assert v1["attention"]["files"] == 1
    # 直接放在 tests/v1/ 下的用例单独归为一组
    assert v1["（直接放在目录下）"]["files"] == 1
    # 按用例数倒序
    assert result["sub_areas"]["v1"][0]["name"] == "kv_connector"

    models = {row["name"]: row for row in result["sub_areas"]["models"]}
    assert models["multimodal"]["files"] == 1
    assert models["language"]["files"] == 1
    assert models["（直接放在目录下）"]["files"] == 1
    # 没有拆解的目录不会出现在 sub_areas 里
    assert "kernels" not in result["sub_areas"]
    assert result["schema"] == LANDSCAPE_SCHEMA


def test_landscape_handles_empty_tree() -> None:
    result = build_landscape(
        [],
        version="v0.34.0",
        commit_sha="commit-34",
        source_repo="vllm-project/vllm",
        generated_at=datetime(2026, 11, 30, tzinfo=UTC),
    )

    assert result["totals"] == {"files": 0, "bytes": 0, "avg_bytes": 0, "areas": 0}
    assert result["areas"] == []
    assert result["sub_areas"] == {}


def test_landscape_keeps_meta_and_truncated_flag() -> None:
    result = _build(truncated=True)

    assert result["version"] == "v0.34.0"
    assert result["commit_sha"] == "commit-34"
    assert result["tree_sha"] == "tree-1"
    assert result["source_repo"] == "vllm-project/vllm"
    assert result["truncated"] is True


@pytest.mark.asyncio
async def test_fetch_test_tree_reads_the_pinned_commit(github_audit_records) -> None:
    def respond(request):
        assert request.url.path.endswith("/git/trees/commit-34")
        assert request.url.params.get("recursive") == "1"
        return httpx.Response(200, json={"sha": "tree-1", "tree": TREE, "truncated": False})

    payload = await UpstreamTestCollector(
        transport=httpx.MockTransport(respond)
    ).fetch_test_tree(commit_sha="commit-34")

    assert payload["sha"] == "tree-1"
    assert payload["tree"] == TREE
