"""P1 三方件依赖树服务：构建、持久化、查询。"""
from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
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
