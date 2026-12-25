"""P1 三方件依赖树服务：构建、持久化、查询。"""
from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseThirdPartyDependency,
    ReleaseThirdPartyVersion,
)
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

    async def resolve_tree(
        self, run_id: int, *, max_depth: int = 3, max_nodes: int = 250
    ) -> dict[str, Any]:
        roots = await self._build_roots(run_id)
        resolver = PypiMetadataResolver()
        try:
            tree = await resolve_dependency_tree(
                roots, max_depth=max_depth, max_nodes=max_nodes, resolver=resolver
            )
        finally:
            await resolver.close()

        flat = flatten_tree(tree)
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
                source_type="pypi",
                size_bytes=node.size_bytes,
                resolved_at=now,
            ))
        await self.db.commit()
        return self._to_response(run_id, tree, flat, now)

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
        return {
            "run_id": run_id,
            "resolved_at": resolved_at.isoformat() if resolved_at else None,
            "node_count": node_count,
            "max_depth": max_depth,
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
    ) -> dict[str, Any]:
        return {
            "run_id": run_id,
            "resolved_at": resolved_at.isoformat(),
            "node_count": len(flat),
            "max_depth": max((n.depth for n in flat), default=0),
            "roots": [self._node_to_dict(n) for n in tree],
            "nodes": [
                self._node_to_dict(n, include_children=False) for n in flat
            ],
        }
