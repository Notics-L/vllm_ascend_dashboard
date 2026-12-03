"""上游用例全景：把某个版本 tag 下的全部 ``test_*.py`` 聚合成可展示的结构。

数据源是 Git Trees API 返回的 blob 列表（含文件大小），不读文件内容，所以
一次 GitHub 调用就能覆盖全量用例；只呈现该版本的静态结构（目录分布、体积），
不放「本周已执行」这类每天变化的数据。
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any

# payload 结构版本：升级字段时递增，服务端会据此重算一次（不依赖用户操作）
LANDSCAPE_SCHEMA = 3

# 目录中文名只用于展示；未收录的目录直接显示目录名
AREA_LABELS: dict[str, str] = {
    "v1": "V1 架构",
    "models": "模型",
    "kernels": "算子/Kernel",
    "entrypoints": "入口/API",
    "model_executor": "模型执行",
    "distributed": "分布式",
    "compile": "编译",
    "tool_parsers": "工具解析",
    "parser": "解析器",
    "lora": "LoRA",
    "quantization": "量化",
    "renderers": "渲染",
    "reasoning": "推理",
    "benchmarks": "基准测试",
    "multimodal": "多模态",
    "transformers_utils": "Transformers 适配",
    "plugins_tests": "插件",
    "utils_": "工具库",
    "basic_correctness": "基础正确性",
    "evals": "评测",
    "jit_monitor": "JIT 监控",
    "platforms": "平台适配",
    "standalone_tests": "独立用例",
    "tests": "根目录",
}

ROOT_AREA = "tests（根目录）"

# 需要进一步拆到「二级子目录」的重点目录
DETAILED_AREAS: tuple[str, ...] = ("v1", "models")

# 直接放在重点目录下的用例（没有子目录）
DETAIL_ROOT_LABEL = "（直接放在目录下）"


def is_upstream_case(path: str) -> bool:
    """口径与「总用例数」完全一致：tests/**/test_*.py。"""
    if not path.startswith("tests/") or not path.endswith(".py"):
        return False
    return path.rsplit("/", 1)[-1].startswith("test_")


def _area_of(path: str) -> str:
    parts = path.split("/")
    # tests/v1/test_a.py -> v1；tests/test_a.py -> 根目录
    return parts[1] if len(parts) >= 3 else ROOT_AREA


def _size_of(entry: Mapping[str, Any]) -> int:
    try:
        return int(entry.get("size") or 0)
    except (TypeError, ValueError):
        return 0


def _sub_area_of(path: str, area: str) -> str:
    """重点目录下的二级子目录；直接放在目录下的用例归到一个占位名。"""
    rest = path[len(f"tests/{area}/") :]
    return rest.split("/", 1)[0] if "/" in rest else DETAIL_ROOT_LABEL


def _build_sub_areas(files: Mapping[str, int]) -> dict[str, list[dict[str, Any]]]:
    """把 v1 / models 这类大目录拆到二级子目录，回答"这些用例到底是什么组成"。"""
    result: dict[str, list[dict[str, Any]]] = {}
    for area in DETAILED_AREAS:
        prefix = f"tests/{area}/"
        buckets: dict[str, dict[str, Any]] = {}
        for path, size in files.items():
            if not path.startswith(prefix):
                continue
            name = _sub_area_of(path, area)
            bucket = buckets.setdefault(name, {"name": name, "files": 0, "bytes": 0})
            bucket["files"] += 1
            bucket["bytes"] += size
        rows = []
        for row in sorted(buckets.values(), key=lambda item: (-item["files"], item["name"])):
            row["avg_bytes"] = round(row["bytes"] / row["files"]) if row["files"] else 0
            rows.append(row)
        if rows:
            result[area] = rows
    return result


def build_landscape(
    entries: Iterable[Mapping[str, Any]],
    *,
    version: str | None,
    commit_sha: str | None,
    source_repo: str,
    generated_at: datetime | None = None,
    tree_sha: str | None = None,
    truncated: bool = False,
) -> dict[str, Any]:
    """把文件树聚合成页面需要的结构。

    ``entries`` 是 Git Trees API 的 ``tree`` 数组，只用到 ``path`` / ``type`` / ``size``。
    结果只描述这个版本自身的静态结构（目录分布、体积），不掺入「本周执行」
    这类每天都会变的数据——那些数字已经由首页和本周 CI 板块负责。
    """
    files: dict[str, int] = {}
    for entry in entries:
        if entry.get("type") != "blob":
            continue
        path = str(entry.get("path") or "")
        if not is_upstream_case(path):
            continue
        files[path] = _size_of(entry)

    areas: dict[str, dict[str, Any]] = {}
    for path, size in files.items():
        area = _area_of(path)
        bucket = areas.setdefault(
            area,
            {
                "area": area,
                "label": AREA_LABELS.get(area, area),
                "files": 0,
                "bytes": 0,
            },
        )
        bucket["files"] += 1
        bucket["bytes"] += size

    total_bytes = sum(files.values())
    area_rows = []
    for row in sorted(areas.values(), key=lambda item: (-item["files"], item["area"])):
        row["avg_bytes"] = round(row["bytes"] / row["files"]) if row["files"] else 0
        area_rows.append(row)

    generated = generated_at or datetime.now().astimezone()

    return {
        "schema": LANDSCAPE_SCHEMA,
        "version": version,
        "commit_sha": commit_sha,
        "tree_sha": tree_sha,
        "source_repo": source_repo,
        "generated_at": generated.isoformat(),
        "truncated": truncated,
        "totals": {
            "files": len(files),
            "bytes": total_bytes,
            "avg_bytes": round(total_bytes / len(files)) if files else 0,
            "areas": len(areas),
        },
        "areas": area_rows,
        "sub_areas": _build_sub_areas(files),
        # 全量用例路径清单：供「特性覆盖视察」在本地挑选候选，不下发到前端
        "paths": sorted(files),
    }
