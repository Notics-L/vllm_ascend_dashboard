"""P1 三方件依赖树服务：构建、持久化、查询。"""
from __future__ import annotations

import logging
from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta
from typing import Any

from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion, Version
from sqlalchemy import delete, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseDependencyEdge,
    ReleaseDependencyFallback,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseThirdPartyDependency,
    ReleaseThirdPartyVersion,
)
from release_management.dependency_audit import normalize_package_name
from release_management.dependency_resolver import (
    PypiMetadataResolver,
    TreeNode,
    flatten_tree,
    resolve_dependency_tree,
    to_pypi_name,
)

logger = logging.getLogger(__name__)

_ROOT_SOURCE_TYPES = ("requirements", "pyproject", "dockerfile")
_EXCLUDED_CATEGORIES = {"core", "image"}
_BACKFILL_INCOMPLETE_STATUSES = {
    "in_progress",
    "queued",
    "waiting",
    "pending",
    "requested",
}


async def backfill_missing_dependency_trees(
    db: AsyncSession,
    *,
    days: int = 30,
    limit: int = 20,
    allow_pypi: bool = True,
) -> dict[str, int]:
    """为近期已完成但缺少依赖树的构建补做解析。"""
    since = datetime.now(UTC) - timedelta(days=days)
    existing_run_ids = select(ReleaseThirdPartyDependency.run_id)
    candidates = (await db.execute(
        select(ReleaseBuildRun)
        .where(
            ReleaseBuildRun.created_at_remote >= since,
            ReleaseBuildRun.commit_sha.is_not(None),
            ReleaseBuildRun.status.not_in(list(_BACKFILL_INCOMPLETE_STATUSES)),
            ~ReleaseBuildRun.id.in_(existing_run_ids),
        )
        .order_by(ReleaseBuildRun.created_at_remote.desc())
        .limit(limit)
    )).scalars().all()

    service = DependencyTreeService(db)
    resolved = 0
    skipped = 0
    failed = 0
    for run in candidates:
        try:
            result = await service.resolve_tree(run.id, cache_only=True)
            if result is None and allow_pypi:
                result = await service.resolve_tree(run.id)
            if result and (result.get("node_count") or 0) > 0:
                resolved += 1
            else:
                skipped += 1
        except Exception as exc:  # noqa: BLE001
            failed += 1
            logger.warning(
                "Backfill dependency tree failed for run %s: %s", run.id, exc
            )
    return {
        "candidates": len(candidates),
        "resolved": resolved,
        "skipped": skipped,
        "failed": failed,
    }


def _value(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _norm_name(raw: Any) -> str:
    if not raw:
        return ""
    return normalize_package_name(str(raw)) or str(raw).strip().lower()


def _version_satisfies(version: str, specifier: str | None) -> bool:
    if not specifier:
        return True
    try:
        return Version(str(version)) in SpecifierSet(str(specifier))
    except (InvalidSpecifier, InvalidVersion):
        return False


def _version_rank(version: str) -> Version:
    try:
        return Version(str(version))
    except InvalidVersion:
        return Version("0")


def build_tree_from_lock(
    items: list[Any],
    edges: list[Any],
    declared_items: list[Any],
    *,
    max_depth: int = 3,
    max_nodes: int = 250,
) -> list[TreeNode]:
    """用 lockfile 解析版本与依赖边构建依赖树（纯函数，不访问网络）。"""
    packages: dict[str, dict[str, dict[str, str]]] = defaultdict(dict)
    for item in items:
        name = _norm_name(_value(item, "component_name") or _value(item, "component"))
        version = str(
            _value(item, "public_version") or _value(item, "raw_version") or ""
        )
        if not name or not version:
            continue
        packages[name][version] = {"name": name, "version": version}
    if not packages:
        return []

    declared_constraints: dict[str, str] = {}
    for item in declared_items:
        name = _norm_name(_value(item, "component_name") or _value(item, "component"))
        if not name or name in declared_constraints:
            continue
        spec = str(_value(item, "version_constraint") or "").strip()
        if not spec and _value(item, "is_pinned"):
            version = _value(item, "public_version") or _value(item, "raw_version")
            if version:
                spec = f"=={version}"
        if spec:
            declared_constraints[name] = spec

    edges_by_parent: dict[str, list[dict[str, Any]]] = defaultdict(list)
    incoming: set[str] = set()
    seen_edges: set[tuple[str, str | None, str, str | None]] = set()
    for edge in edges:
        parent = _norm_name(_value(edge, "parent_name"))
        child = _norm_name(_value(edge, "child_name"))
        if not parent or not child:
            continue
        spec = str(_value(edge, "child_specifier") or "").strip() or None
        parent_version = str(_value(edge, "parent_version") or "") or None
        key = (parent, parent_version, child, spec)
        if key in seen_edges:
            continue
        seen_edges.add(key)
        edges_by_parent[parent].append({
            "child": child,
            "specifier": spec,
            "parent_version": parent_version,
        })
        incoming.add(child)

    roots = sorted(set(packages) - incoming)
    if not roots:
        roots = sorted(packages)

    def sorted_packages(name: str) -> list[dict[str, str]]:
        return sorted(
            packages.get(name, {}).values(),
            key=lambda pkg: _version_rank(pkg["version"]),
            reverse=True,
        )

    used_paths: set[str] = set()

    def unique_path(parent_path: str | None, name: str, version: str, with_version: bool) -> str:
        token = f"{name}@{version}" if with_version else name
        base = f"{parent_path}>{token}" if parent_path else token
        if base not in used_paths:
            used_paths.add(base)
            return base
        index = 2
        while f"{base}#{index}" in used_paths:
            index += 1
        path = f"{base}#{index}"
        used_paths.add(path)
        return path

    root_nodes: list[TreeNode] = []
    all_nodes: list[TreeNode] = []
    expanded: set[tuple[str, str]] = set()
    queue: deque[tuple[TreeNode, str, str]] = deque()

    for root in roots:
        candidates = sorted_packages(root)
        for pkg in candidates:
            if len(all_nodes) >= max_nodes:
                break
            path = unique_path(None, root, pkg["version"], len(candidates) > 1)
            node = TreeNode(
                name=root,
                version=pkg["version"],
                constraint=declared_constraints.get(root, ""),
                parent_name=None,
                parent_path=None,
                path=path,
                depth=0,
                is_root=True,
                status="resolved",
            )
            root_nodes.append(node)
            all_nodes.append(node)
            queue.append((node, root, pkg["version"]))

    while queue and len(all_nodes) < max_nodes:
        parent_node, parent_name, parent_version = queue.popleft()
        if parent_node.depth >= max_depth:
            continue
        expand_key = (parent_name, parent_version)
        if expand_key in expanded:
            continue
        expanded.add(expand_key)

        for edge in edges_by_parent.get(parent_name, []):
            if (
                edge["parent_version"]
                and parent_version
                and edge["parent_version"] != parent_version
            ):
                continue
            if len(all_nodes) >= max_nodes:
                break
            child_name = edge["child"]
            specifier = edge["specifier"]
            candidates = sorted_packages(child_name)
            chosen = None
            if candidates:
                matching = [
                    pkg for pkg in candidates
                    if _version_satisfies(pkg["version"], specifier)
                ]
                chosen = (matching or candidates)[0]
            if chosen is None:
                path = unique_path(parent_node.path, child_name, "", False)
                node = TreeNode(
                    name=child_name,
                    version="",
                    constraint=specifier or "",
                    parent_name=parent_name,
                    parent_path=parent_node.path,
                    path=path,
                    depth=parent_node.depth + 1,
                    is_root=False,
                    status="unresolved",
                )
                parent_node.children.append(node)
                all_nodes.append(node)
                continue
            path = unique_path(parent_node.path, child_name, chosen["version"], False)
            node = TreeNode(
                name=child_name,
                version=chosen["version"],
                constraint=specifier or "",
                parent_name=parent_name,
                parent_path=parent_node.path,
                path=path,
                depth=parent_node.depth + 1,
                is_root=False,
                status="resolved",
            )
            parent_node.children.append(node)
            all_nodes.append(node)
            queue.append((node, child_name, chosen["version"]))

    return root_nodes


class DependencyTreeService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def _build_roots(self, run_id: int) -> list[dict[str, Any]]:
        rows = (await self.db.execute(
            select(ReleaseThirdPartyVersion).where(
                ReleaseThirdPartyVersion.run_id == run_id
            )
        )).scalars().all()

        roots: dict[str, dict[str, Any]] = {}
        for row in rows:
            source_types = (row.source_type or "").split(",")
            if not any(s.strip() in _ROOT_SOURCE_TYPES for s in source_types):
                continue
            if (row.component_category or "") in _EXCLUDED_CATEGORIES:
                continue
            if to_pypi_name(row.component_name) is None:
                continue
            if row.component_name in roots:
                continue
            constraint = (row.version_constraint or "").strip()
            version = (row.component_version or "").strip()
            if not constraint:
                constraint = f"=={version}" if version[:1].isdigit() else version
            if not constraint:
                continue
            roots[row.component_name] = {
                "name": row.component_name,
                "version": version,
                "constraint": constraint,
            }
        return list(roots.values())

    async def _resolve_lock_tree(
        self,
        run_id: int,
        *,
        max_depth: int,
        max_nodes: int,
    ) -> list[TreeNode] | None:
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run or not run.commit_sha:
            return None
        snapshot = (await self.db.execute(
            select(ReleaseSnapshot)
            .where(
                ReleaseSnapshot.workflow_id == run.workflow_id,
                ReleaseSnapshot.commit_sha == run.commit_sha,
                ReleaseSnapshot.phase == "resolved",
            )
            .order_by(ReleaseSnapshot.updated_at.desc())
            .limit(1)
        )).scalars().first()
        if snapshot is None:
            return None
        items = list((await self.db.execute(
            select(ReleaseSnapshotItem).where(
                ReleaseSnapshotItem.snapshot_id == snapshot.id
            )
        )).scalars().all())
        if not items:
            return None
        edges = list((await self.db.execute(
            select(ReleaseDependencyEdge).where(
                ReleaseDependencyEdge.snapshot_id == snapshot.id
            )
        )).scalars().all())
        declared_snapshot = (await self.db.execute(
            select(ReleaseSnapshot)
            .where(
                ReleaseSnapshot.workflow_id == run.workflow_id,
                ReleaseSnapshot.commit_sha == run.commit_sha,
                ReleaseSnapshot.phase == "declared",
            )
            .order_by(ReleaseSnapshot.updated_at.desc())
            .limit(1)
        )).scalars().first()
        declared_items: list[ReleaseSnapshotItem] = []
        if declared_snapshot is not None:
            declared_items = list((await self.db.execute(
                select(ReleaseSnapshotItem).where(
                    ReleaseSnapshotItem.snapshot_id == declared_snapshot.id
                )
            )).scalars().all())
        return build_tree_from_lock(
            items,
            edges,
            declared_items,
            max_depth=max_depth,
            max_nodes=max_nodes,
        )

    async def _resolve_fallback_tree(
        self,
        run_id: int,
        *,
        max_depth: int,
        max_nodes: int,
    ) -> list[TreeNode] | None:
        """用预检阶段持久化的 PyPI 回退依赖图构建依赖树。"""
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run or not run.commit_sha:
            return None
        declared_snapshot = (await self.db.execute(
            select(ReleaseSnapshot)
            .where(
                ReleaseSnapshot.workflow_id == run.workflow_id,
                ReleaseSnapshot.commit_sha == run.commit_sha,
                ReleaseSnapshot.phase == "declared",
            )
            .order_by(ReleaseSnapshot.updated_at.desc())
            .limit(1)
        )).scalars().first()
        if declared_snapshot is None:
            return None
        fallback = (await self.db.execute(
            select(ReleaseDependencyFallback).where(
                ReleaseDependencyFallback.snapshot_id == declared_snapshot.id
            )
        )).scalars().first()
        if fallback is None or not fallback.resolved_versions:
            return None
        declared_items = list((await self.db.execute(
            select(ReleaseSnapshotItem).where(
                ReleaseSnapshotItem.snapshot_id == declared_snapshot.id
            )
        )).scalars().all())
        return build_tree_from_lock(
            list(fallback.resolved_versions or []),
            list(fallback.edges or []),
            declared_items,
            max_depth=max_depth,
            max_nodes=max_nodes,
        )

    async def resolve_tree(
        self,
        run_id: int,
        *,
        max_depth: int = 3,
        max_nodes: int = 250,
        lock_only: bool = False,
        cache_only: bool = False,
    ) -> dict[str, Any] | None:
        existing_rows = list((await self.db.execute(
            select(ReleaseThirdPartyDependency).where(
                ReleaseThirdPartyDependency.run_id == run_id
            )
        )).scalars().all())
        existing_map = {
            (_norm_name(row.name), row.version or ""): row
            for row in existing_rows
        }

        tree = await self._resolve_lock_tree(
            run_id, max_depth=max_depth, max_nodes=max_nodes
        )
        source = "lockfile"
        if tree is None:
            tree = await self._resolve_fallback_tree(
                run_id, max_depth=max_depth, max_nodes=max_nodes
            )
            if tree is not None:
                source = "pypi"
        if tree is None:
            if lock_only or cache_only:
                return None
            roots = await self._build_roots(run_id)
            resolver = PypiMetadataResolver()
            try:
                tree = await resolve_dependency_tree(
                    roots, max_depth=max_depth, max_nodes=max_nodes, resolver=resolver
                )
            finally:
                await resolver.close()
            source = "pypi"

        flat = flatten_tree(tree)
        for node in flat:
            old = existing_map.get((_norm_name(node.name), node.version or ""))
            if old is None:
                continue
            if node.size_bytes is None:
                node.size_bytes = old.size_bytes
            if node.download_count is None:
                node.download_count = old.download_count
            if node.download_count_at is None:
                node.download_count_at = old.download_count_at
            if not node.summary:
                node.summary = old.summary
            if not node.requires_python:
                node.requires_python = old.requires_python

        await self.db.execute(
            delete(ReleaseThirdPartyDependency).where(
                ReleaseThirdPartyDependency.run_id == run_id
            )
        )
        now = datetime.now(UTC)
        for node in flat:
            self.db.add(ReleaseThirdPartyDependency(
                run_id=run_id,
                name=node.name[:255],
                version=(node.version or "")[:100],
                version_constraint=(node.constraint or "")[:255] or None,
                parent_name=(node.parent_name or "")[:255] or None,
                parent_path=(node.parent_path or "")[:700] or None,
                path=node.path[:700],
                depth=node.depth,
                is_root=node.is_root,
                status=node.status,
                extras=",".join(node.extras)[:255] or None,
                requires_python=(node.requires_python or "")[:100] or None,
                summary=node.summary,
                source_type=source,
                size_bytes=node.size_bytes,
                download_count=node.download_count,
                download_count_at=node.download_count_at,
                resolved_at=now,
            ))
        await self.db.commit()
        return self._to_response(run_id, tree, flat, now, source)

    async def get_tree(self, run_id: int) -> dict[str, Any] | None:
        rows = (await self.db.execute(
            select(ReleaseThirdPartyDependency)
            .where(ReleaseThirdPartyDependency.run_id == run_id)
            .order_by(ReleaseThirdPartyDependency.depth, ReleaseThirdPartyDependency.id)
        )).scalars().all()
        if not rows:
            return None

        nodes = [self._row_to_node(row) for row in rows]
        by_path = {node["path"]: node for node in nodes}
        for node in nodes:
            parent = by_path.get(node["parent_path"]) if node["parent_path"] else None
            if parent is not None:
                parent["children"].append(node)
        roots = [n for n in nodes if n["is_root"]]
        resolved_at = max(
            (row.resolved_at for row in rows if row.resolved_at), default=None
        )
        node_count = len(nodes)
        max_depth = max((row.depth or 0 for row in rows), default=0)
        source = "lockfile" if any(row.source_type == "lockfile" for row in rows) else "pypi"
        return {
            "run_id": run_id,
            "resolved_at": resolved_at.isoformat() if resolved_at else None,
            "node_count": node_count,
            "max_depth": max_depth,
            "source": source,
            "roots": roots,
            "nodes": nodes,
        }

    async def get_tree_diff(
        self, run_id: int, *, resolve_previous: bool = False
    ) -> dict[str, Any] | None:
        current = await self.get_tree(run_id)
        if not current:
            return None

        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run:
            return None


        prev_conditions = [
            ReleaseBuildRun.workflow_id == run.workflow_id,
            ReleaseBuildRun.id != run_id,
            ReleaseBuildRun.status == "success",
            exists().where(ReleaseThirdPartyVersion.run_id == ReleaseBuildRun.id),
        ]
        if run.branch:
            prev_conditions.append(ReleaseBuildRun.branch == run.branch)
        prev_run = (await self.db.execute(
            select(ReleaseBuildRun)
            .where(*prev_conditions)
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(1)
        )).scalars().first()

        previous = None
        if prev_run is not None:
            previous = await self.get_tree(prev_run.id)
            if previous is None and resolve_previous:
                try:
                    await self.resolve_tree(prev_run.id)
                    previous = await self.get_tree(prev_run.id)
                except Exception as exc:  # noqa: BLE001
                    logger.warning(
                        "Failed to resolve previous tree %s: %s", prev_run.id, exc
                    )

        prev_nodes = {n["path"]: n for n in (previous or {}).get("nodes", [])}
        cur_nodes = {n["path"]: n for n in current.get("nodes", [])}

        diffs: list[dict[str, Any]] = []
        for path in sorted(set(prev_nodes) | set(cur_nodes)):
            prev_node = prev_nodes.get(path)
            cur_node = cur_nodes.get(path)
            prev_version = prev_node.get("version") if prev_node else None
            cur_version = cur_node.get("version") if cur_node else None
            if prev_node is None:
                change_type = "added"
            elif cur_node is None:
                change_type = "removed"
            elif (prev_version or "") != (cur_version or ""):
                change_type = "changed"
            else:
                change_type = "unchanged"
            ref = cur_node or prev_node or {}
            diffs.append({
                "path": path,
                "name": ref.get("name"),
                "depth": ref.get("depth", 0),
                "parent_path": ref.get("parent_path"),
                "previous_version": prev_version,
                "current_version": cur_version,
                "previous_constraint": prev_node.get("version_constraint") if prev_node else None,
                "current_constraint": cur_node.get("version_constraint") if cur_node else None,
                "change_type": change_type,
            })

        changed = [d for d in diffs if d["change_type"] != "unchanged"]
        return {
            "current_run": {
                "run_id": current["run_id"],
                "resolved_at": current.get("resolved_at"),
                "node_count": current.get("node_count"),
            },
            "previous_run": {
                "run_id": prev_run.id,
                "github_run_id": prev_run.github_run_id,
                "branch": prev_run.branch,
                "commit_sha": (prev_run.commit_sha or "")[:8],
                "resolved_at": (previous or {}).get("resolved_at"),
                "node_count": (previous or {}).get("node_count"),
                "available": previous is not None,
            } if prev_run else None,
            "diffs": diffs,
            "changed_count": len(changed),
            "unchanged_count": len(diffs) - len(changed),
            "added_count": sum(1 for d in diffs if d["change_type"] == "added"),
            "removed_count": sum(1 for d in diffs if d["change_type"] == "removed"),
            "changed_versions_count": sum(
                1 for d in diffs if d["change_type"] == "changed"
            ),
            "has_previous": previous is not None,
        }

    @staticmethod
    def _row_to_node(row: ReleaseThirdPartyDependency) -> dict[str, Any]:
        return {
            "id": row.id,
            "name": row.name,
            "version": row.version,
            "version_constraint": row.version_constraint,
            "parent_name": row.parent_name,
            "parent_path": row.parent_path,
            "path": row.path,
            "depth": row.depth,
            "is_root": bool(row.is_root),
            "status": row.status,
            "extras": [e for e in (row.extras or "").split(",") if e],
            "requires_python": row.requires_python,
            "summary": row.summary,
            "size_bytes": row.size_bytes,
            "download_count": row.download_count,
            "download_count_at": (
                row.download_count_at.isoformat() if row.download_count_at else None
            ),
            "children": [],
        }

    @staticmethod
    def _node_to_dict(node: TreeNode, include_children: bool = True) -> dict[str, Any]:
        return {
            "name": node.name,
            "version": node.version,
            "version_constraint": node.constraint,
            "parent_name": node.parent_name,
            "parent_path": node.parent_path,
            "path": node.path,
            "depth": node.depth,
            "is_root": node.is_root,
            "status": node.status,
            "extras": node.extras,
            "requires_python": node.requires_python,
            "summary": node.summary,
            "size_bytes": node.size_bytes,
            "download_count": None,
            "download_count_at": None,
            "children": (
                [DependencyTreeService._node_to_dict(c) for c in node.children]
                if include_children else []
            ),
        }

    def _to_response(
        self,
        run_id: int,
        tree: list[TreeNode],
        flat: list[TreeNode],
        resolved_at: datetime,
        source: str = "pypi",
    ) -> dict[str, Any]:
        return {
            "run_id": run_id,
            "resolved_at": resolved_at.isoformat(),
            "node_count": len(flat),
            "max_depth": max((n.depth for n in flat), default=0),
            "source": source,
            "roots": [self._node_to_dict(n) for n in tree],
            "nodes": [
                self._node_to_dict(n, include_children=False) for n in flat
            ],
        }
