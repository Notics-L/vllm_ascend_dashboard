"""P1 依赖树解析：基于 PyPI metadata 递归解析真实传递依赖。

- 精确/范围版本均可解析：优先使用 PyPI /pypi/{name}/json 的 releases 选择满足约束的最高版本
- 磁盘缓存（默认 24h），网络失败时回退到过期缓存，实现弱网/离线可用
- 按深度与节点数限制，避免指数膨胀
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
from packaging.requirements import InvalidRequirement, Requirement
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion, Version

logger = logging.getLogger(__name__)

PYPI_BASE = "https://pypi.org/pypi"
CACHE_TTL_SECONDS = 24 * 3600
DEFAULT_TIMEOUT = 20.0

# 展示名 -> PyPI 包名；None 表示不是 PyPI 包，跳过
DISPLAY_NAME_ALIASES: dict[str, str | None] = {
    "vLLM": "vllm",
    "vLLM Ascend": "vllm-ascend",
    "FrameworkPTAdapter": None,
    "CANN": None,
    "Base Image": None,
    "生态仓": "flash-linear-attention-npu",
    "flash_attn_npu": "flash-attn-npu",
    "memfabric_hybrid": "memfabric-hybrid",
    "memcache": "memcache-hybrid",
    "Mooncake": "mooncake",
    "AISBench": "aisbench",
}


def to_pypi_name(display_name: str) -> str | None:
    if display_name in DISPLAY_NAME_ALIASES:
        return DISPLAY_NAME_ALIASES[display_name]
    if not display_name or display_name.startswith(("镜像", "Base ")):
        return None
    return display_name


@dataclass
class ResolvedPackage:
    name: str
    version: str
    requires_dist: list[str] = field(default_factory=list)
    requires_python: str | None = None
    summary: str | None = None
    size_bytes: int | None = None


def _max_file_size(files: list[dict[str, Any]] | None) -> int | None:
    sizes = [
        f.get("size")
        for f in (files or [])
        if isinstance(f.get("size"), int) and f.get("size") > 0
    ]
    return max(sizes) if sizes else None


class PypiMetadataResolver:
    def __init__(self, cache_dir: str | Path | None = None):
        self.cache_dir = Path(cache_dir or Path(tempfile.gettempdir()) / "vllm_dashboard_pypi_cache")
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._memory: dict[str, dict[str, Any]] = {}
        self._client: httpx.AsyncClient | None = None
        self._lock = asyncio.Lock()

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(DEFAULT_TIMEOUT, connect=10.0),
                headers={"User-Agent": "vllm-ascend-dashboard/dependency-tree"},
                follow_redirects=True,
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def _cache_path(self, url: str) -> Path:
        key = hashlib.sha1(url.encode("utf-8")).hexdigest()
        return self.cache_dir / f"{key}.json"

    def _read_cache(self, url: str, allow_stale: bool) -> dict[str, Any] | None:
        if url in self._memory:
            cached = self._memory[url]
            if allow_stale or time.time() - cached["_ts"] < CACHE_TTL_SECONDS:
                return cached.get("data")
            return None
        path = self._cache_path(url)
        if not path.exists():
            return None
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not allow_stale and time.time() - payload.get("_ts", 0) >= CACHE_TTL_SECONDS:
            return None
        data = payload.get("data")
        if data is not None:
            self._memory[url] = payload
        return data

    def _write_cache(self, url: str, data: dict[str, Any]) -> None:
        payload = {"_ts": time.time(), "data": data}
        self._memory[url] = payload
        try:
            self._cache_path(url).write_text(
                json.dumps(payload, ensure_ascii=False), encoding="utf-8"
            )
        except OSError as exc:
            logger.debug("Failed to write pypi cache: %s", exc)

    async def _fetch_json(self, url: str) -> dict[str, Any] | None:
        cached = self._read_cache(url, allow_stale=False)
        if cached is not None:
            return cached
        try:
            client = await self._get_client()
            response = await client.get(url)
            if response.status_code == 404:
                return None
            response.raise_for_status()
            data = response.json()
            self._write_cache(url, data)
            return data
        except Exception as exc:  # noqa: BLE001 - 网络失败回退缓存
            logger.warning("PyPI request failed for %s: %s", url, exc)
            return self._read_cache(url, allow_stale=True)

    @staticmethod
    def _select_version(releases: dict[str, Any], spec: SpecifierSet) -> str | None:
        versions: list[Version] = []
        for raw in releases:
            try:
                versions.append(Version(raw))
            except InvalidVersion:
                continue
        versions.sort(reverse=True)
        for version in versions:
            if not version.is_prerelease and version in spec:
                return str(version)
        for version in versions:
            if version in spec:
                return str(version)
        return None

    def _parse_spec(self, spec: str | None) -> tuple[SpecifierSet, str | None]:
        """返回 (SpecifierSet, 精确版本或 None)。"""
        if not spec or spec == "unpinned":
            return SpecifierSet(), None
        try:
            spec_set = SpecifierSet(spec)
        except InvalidSpecifier:
            return SpecifierSet(), None
        exact = None
        for item in spec_set:
            if item.operator in ("==", "==="):
                exact = item.version
                break
        return spec_set, exact

    async def resolve(self, name: str, spec: str | None) -> ResolvedPackage | None:
        spec_set, exact = self._parse_spec(spec)
        if exact:
            data = await self._fetch_json(f"{PYPI_BASE}/{name}/{exact}/json")
            if data:
                info = data.get("info") or {}
                return ResolvedPackage(
                    name=info.get("name") or name,
                    version=info.get("version") or exact,
                    requires_dist=info.get("requires_dist") or [],
                    requires_python=info.get("requires_python"),
                    summary=info.get("summary"),
                    size_bytes=_max_file_size(
                        data.get("urls") or (data.get("releases") or {}).get(exact)
                    ),
                )

        latest = await self._fetch_json(f"{PYPI_BASE}/{name}/json")
        if not latest:
            return None
        info = latest.get("info") or {}
        candidate = self._select_version(latest.get("releases") or {}, spec_set)
        if not candidate:
            return None
        if candidate == info.get("version"):
            return ResolvedPackage(
                name=info.get("name") or name,
                version=candidate,
                requires_dist=info.get("requires_dist") or [],
                requires_python=info.get("requires_python"),
                summary=info.get("summary"),
                size_bytes=_max_file_size(
                    (latest.get("releases") or {}).get(candidate)
                ),
            )
        version_data = await self._fetch_json(f"{PYPI_BASE}/{name}/{candidate}/json")
        if not version_data:
            return None
        vinfo = version_data.get("info") or {}
        return ResolvedPackage(
            name=vinfo.get("name") or name,
            version=vinfo.get("version") or candidate,
            requires_dist=vinfo.get("requires_dist") or [],
            requires_python=vinfo.get("requires_python"),
            summary=vinfo.get("summary"),
            size_bytes=_max_file_size(
                version_data.get("urls")
                or (version_data.get("releases") or {}).get(candidate)
            ),
        )


def _dependency_specs(package: ResolvedPackage, extras: set[str]) -> list[tuple[str, str]]:
    """解析 requires_dist，返回 (包名, 约束) 列表。"""
    result: list[tuple[str, str]] = []
    for raw in package.requires_dist:
        try:
            req = Requirement(raw)
        except InvalidRequirement:
            continue
        if req.marker is not None:
            env = {"extra": ""}
            try:
                if not req.marker.evaluate(env):
                    # 尝试按已选 extras 逐一匹配
                    matched = False
                    for extra in extras:
                        if req.marker.evaluate({"extra": extra}):
                            matched = True
                            break
                    if not matched:
                        continue
            except Exception:  # noqa: BLE001
                pass
        if req.url:
            continue
        result.append((req.name, str(req.specifier)))
    return result


@dataclass
class TreeNode:
    name: str
    version: str
    constraint: str
    parent_name: str | None
    parent_path: str | None
    path: str
    depth: int
    is_root: bool
    status: str = "resolved"
    extras: list[str] = field(default_factory=list)
    requires_python: str | None = None
    summary: str | None = None
    size_bytes: int | None = None
    download_count: int | None = None
    download_count_at: Any = None
    children: list[TreeNode] = field(default_factory=list)


async def resolve_dependency_tree(
    roots: list[dict[str, Any]],
    *,
    max_depth: int = 3,
    max_nodes: int = 250,
    resolver: PypiMetadataResolver | None = None,
) -> list[TreeNode]:
    """BFS 递归解析依赖树。

    roots: [{"name": 展示名/包名, "version": 版本或约束, "constraint": 约束}]
    """
    owned = resolver is None
    resolver = resolver or PypiMetadataResolver()
    try:
        queue: list[tuple[dict[str, Any], str | None, int, str | None]] = []
        for root in roots:
            queue.append((root, None, 0, None))

        nodes: list[TreeNode] = []
        expanded: set[tuple[str, str]] = set()
        total = 0

        while queue and total < max_nodes:
            item, parent_path, depth, parent_name = queue.pop(0)
            display = item["name"]
            pypi_name = to_pypi_name(display)
            if not pypi_name:
                continue
            spec = item.get("constraint") or item.get("version") or ""
            if spec == "unpinned":
                spec = ""
            try:
                resolved = await resolver.resolve(pypi_name, spec)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Resolve failed for %s: %s", pypi_name, exc)
                resolved = None

            if resolved is None:
                if depth == 0:
                    node = TreeNode(
                        name=display,
                        version=item.get("version") or "",
                        constraint=spec,
                        parent_name=parent_name,
                        parent_path=parent_path,
                        path=display,
                        depth=depth,
                        is_root=True,
                        status="unresolved",
                    )
                    nodes.append(node)
                    total += 1
                continue

            path = f"{parent_path}>{resolved.name}" if parent_path else resolved.name
            extras = set(item.get("extras") or [])
            node = TreeNode(
                name=resolved.name,
                version=resolved.version,
                constraint=spec,
                parent_name=parent_name,
                parent_path=parent_path,
                path=path,
                depth=depth,
                is_root=depth == 0,
                status="resolved",
                extras=sorted(extras),
                requires_python=resolved.requires_python,
                summary=resolved.summary,
                size_bytes=resolved.size_bytes,
            )
            nodes.append(node)
            total += 1

            key = (resolved.name, resolved.version)
            if depth >= max_depth or key in expanded:
                continue
            expanded.add(key)

            for dep_name, dep_spec in _dependency_specs(resolved, extras):
                if total + len(queue) >= max_nodes:
                    break
                queue.append((
                    {"name": dep_name, "version": dep_spec, "constraint": dep_spec},
                    path,
                    depth + 1,
                    resolved.name,
                ))

        _attach_children(nodes)
        return [n for n in nodes if n.is_root]
    finally:
        if owned:
            await resolver.close()


def _attach_children(nodes: list[TreeNode]) -> None:
    by_path = {node.path: node for node in nodes}
    for node in nodes:
        if node.parent_path and node.parent_path in by_path:
            by_path[node.parent_path].children.append(node)


def flatten_tree(roots: list[TreeNode]) -> list[TreeNode]:
    flat: list[TreeNode] = []

    def walk(nodes: list[TreeNode]) -> None:
        for node in nodes:
            flat.append(node)
            walk(node.children)

    walk(roots)
    return flat
