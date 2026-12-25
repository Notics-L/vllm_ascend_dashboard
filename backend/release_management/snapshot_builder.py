"""快照构建与持久化。

将多来源原始条目归一为按组件/版本/变体聚合的快照条目，计算冲突、主条目
与内容指纹，并写入 ``release_snapshot_*`` 表。
"""
from __future__ import annotations

import hashlib
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseDependencyEdge,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseSnapshotItemSource,
)
from release_management.dependency_parser import canonical_component
from release_management.source_registry import (
    PHASE_DECLARED,
    PHASE_OBSERVED,
    SOURCE_BUILD_LOG,
    source_confidence,
    source_priority,
)
from release_management.version_model import parse_version, version_key

KEY_COMPONENTS = {"torch", "torch-npu", "triton", "cann", "vllm ascend", "python"}

PHASE_DEFAULT_SOURCE = {
    PHASE_DECLARED: "requirements",
    PHASE_OBSERVED: SOURCE_BUILD_LOG,
}


@dataclass
class SnapshotGroup:
    component: str
    public_version: str
    variant: str
    raw_version: str
    local_version: str | None
    is_pinned: bool
    constraint: str | None
    category: str | None
    repository_url: str | None
    parse_ok: bool
    parse_note: str | None
    confidence: float
    device_model: str | None = None
    primary_score: tuple[int, int, tuple[int, ...]] = (0, 0, ())
    primary: bool = False
    primary_reason: str | None = None
    conflict_status: str = "ok"
    sources: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class SnapshotBuildResult:
    phase: str
    commit_sha: str
    groups: list[SnapshotGroup]
    conflicts: list[dict[str, Any]]
    completeness: float
    snapshot_hash: str
    source_coverage: dict[str, int]
    env_context: dict[str, Any] = field(default_factory=dict)


def _phase_source(phase: str) -> str:
    return PHASE_DEFAULT_SOURCE.get(phase, "unknown")


def _item_source(item: dict[str, Any], phase: str) -> dict[str, Any]:
    source_type = item.get("source_type") or _phase_source(phase)
    return {
        "source_type": source_type,
        "source_file": item.get("source_file"),
        "source_line": item.get("source") or item.get("source_line"),
        "source_ref": item.get("source_ref"),
        "line_no": item.get("line_no"),
        "confidence": item.get(
            "confidence", source_confidence(source_type, phase)
        ),
    }


def _snapshot_hash(
    phase: str, commit_sha: str, groups: list[SnapshotGroup]
) -> str:
    payload = "|".join(
        [
            phase,
            commit_sha,
            *sorted(
                f"{group.component}|{group.device_model or ''}|{group.public_version}|{group.variant}"
                for group in groups
            ),
        ]
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def build_snapshot(
    phase: str,
    commit_sha: str,
    items: list[dict[str, Any]],
    env_context: dict[str, Any] | None = None,
) -> SnapshotBuildResult:
    """纯函数：构建快照结构，不触碰数据库。"""
    grouped: dict[tuple[str, str, str, str | None], SnapshotGroup] = {}
    component_versions: dict[str, set[str]] = defaultdict(set)
    component_variants: dict[str, set[str]] = defaultdict(set)

    for item in items:
        raw_version = str(item.get("version") or "").strip()
        component_raw = str(item.get("component") or "").strip()
        if not raw_version or not component_raw:
            continue
        component, category, repo_url = canonical_component(component_raw)
        ref = parse_version(
            raw_version,
            constraint=item.get("constraint"),
            is_pinned=item.get("is_pinned"),
        )
        device_model = item.get("device_model") or None
        key = (component, ref.public_version, ref.variant, device_model)
        component_versions[component].add(ref.public_version)
        component_variants[component].add(ref.variant)

        group = grouped.get(key)
        if group is None:
            group = SnapshotGroup(
                component=component,
                public_version=ref.public_version,
                variant=ref.variant,
                raw_version=raw_version,
                local_version=ref.local_version,
                is_pinned=ref.is_pinned,
                constraint=item.get("constraint"),
                category=item.get("category") or category,
                repository_url=item.get("repository_url") or repo_url or None,
                parse_ok=ref.parse_ok,
                parse_note=ref.parse_note,
                confidence=0.0,
                device_model=device_model,
            )
            grouped[key] = group
        source = _item_source(item, phase)
        group.sources.append(source)
        group.confidence = max(group.confidence, float(source["confidence"]))
        group.is_pinned = group.is_pinned or ref.is_pinned
        if not group.constraint and item.get("constraint"):
            group.constraint = item["constraint"]

    groups = sorted(
        grouped.values(),
        key=lambda g: (g.component, g.device_model or "", g.public_version, g.variant),
    )

    conflicts: list[dict[str, Any]] = []
    for component, versions in component_versions.items():
        variants = component_variants[component]
        if len(versions) > 1:
            status = "version_conflict"
        elif len(variants) > 1:
            status = "variant_conflict"
        else:
            continue
        for group in groups:
            if group.component == component:
                group.conflict_status = status
        conflicts.append({
            "component": component,
            "status": status,
            "versions": sorted(versions, key=version_key),
            "variants": sorted(variants),
        })

    # 每个组件选择一个主条目用于展示，其余保留为候选
    by_component: dict[str, list[SnapshotGroup]] = defaultdict(list)
    for group in groups:
        by_component[group.component].append(group)
    for component_groups in by_component.values():
        for group in component_groups:
            best_priority = max(
                (source_priority(s["source_type"], phase) for s in group.sources),
                default=0,
            )
            group.primary_score = (
                1 if group.is_pinned else 0,
                best_priority,
                version_key(group.public_version),
            )
        primary = max(component_groups, key=lambda g: g.primary_score)
        primary.primary = True
        primary.primary_reason = "pinned" if primary.is_pinned else "source_priority"

    covered = {g.component.lower() for g in groups if g.component.lower() in KEY_COMPONENTS}
    completeness = len(covered) / len(KEY_COMPONENTS)
    source_coverage: dict[str, int] = defaultdict(int)
    for group in groups:
        for source in group.sources:
            source_coverage[source["source_type"]] += 1

    return SnapshotBuildResult(
        phase=phase,
        commit_sha=commit_sha,
        groups=groups,
        conflicts=conflicts,
        completeness=completeness,
        snapshot_hash=_snapshot_hash(phase, commit_sha, groups),
        source_coverage=dict(source_coverage),
        env_context=env_context or {},
    )


class SnapshotBuilder:
    """负责将构建结果写入数据库，调用方负责 commit。"""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def store(
        self,
        *,
        workflow_id: int,
        run_id: int | None,
        github_run_id: int | None,
        commit_sha: str,
        branch: str | None,
        result: SnapshotBuildResult,
        edges: list[dict[str, Any]] | None = None,
    ) -> ReleaseSnapshot:
        existing = (
            await self.db.execute(
                select(ReleaseSnapshot).where(
                    ReleaseSnapshot.workflow_id == workflow_id,
                    ReleaseSnapshot.commit_sha == commit_sha,
                    ReleaseSnapshot.phase == result.phase,
                )
            )
        ).scalar_one_or_none()

        now = datetime.now(UTC)
        if existing:
            if existing.snapshot_hash != result.snapshot_hash:
                existing.revision = (existing.revision or 1) + 1
            snapshot = existing
            snapshot.run_id = run_id
            snapshot.github_run_id = github_run_id
            snapshot.branch = branch
            snapshot.snapshot_hash = result.snapshot_hash
            snapshot.completeness = result.completeness
            snapshot.source_coverage = result.source_coverage
            snapshot.env_context = result.env_context
            snapshot.generated_at = now
            snapshot.updated_at = now
            item_ids = (
                await self.db.execute(
                    select(ReleaseSnapshotItem.id).where(
                        ReleaseSnapshotItem.snapshot_id == snapshot.id
                    )
                )
            ).scalars().all()
            if item_ids:
                await self.db.execute(
                    delete(ReleaseSnapshotItemSource).where(
                        ReleaseSnapshotItemSource.item_id.in_(item_ids)
                    )
                )
                await self.db.execute(
                    delete(ReleaseSnapshotItem).where(
                        ReleaseSnapshotItem.snapshot_id == snapshot.id
                    )
                )
        else:
            snapshot = ReleaseSnapshot(
                workflow_id=workflow_id,
                run_id=run_id,
                github_run_id=github_run_id,
                commit_sha=commit_sha,
                branch=branch,
                phase=result.phase,
                revision=1,
                snapshot_hash=result.snapshot_hash,
                completeness=result.completeness,
                source_coverage=result.source_coverage,
                env_context=result.env_context,
                generated_at=now,
            )
            self.db.add(snapshot)
            await self.db.flush()

        await self.db.execute(
            delete(ReleaseDependencyEdge).where(
                ReleaseDependencyEdge.snapshot_id == snapshot.id
            )
        )

        for group in result.groups:
            item = ReleaseSnapshotItem(
                snapshot_id=snapshot.id,
                component_name=group.component,
                raw_version=group.raw_version,
                public_version=group.public_version,
                local_version=group.local_version,
                variant=group.variant,
                is_pinned=group.is_pinned,
                version_constraint=group.constraint,
                component_category=group.category,
                repository_url=group.repository_url,
                primary_item=group.primary,
                primary_reason=group.primary_reason,
                conflict_status=group.conflict_status,
                confidence=group.confidence,
                parse_ok=group.parse_ok,
                parse_note=group.parse_note,
                extra={"device_model": group.device_model} if group.device_model else {},
            )
            self.db.add(item)
            await self.db.flush()
            for source in group.sources:
                self.db.add(
                    ReleaseSnapshotItemSource(
                        item_id=item.id,
                        source_type=source["source_type"],
                        source_file=source.get("source_file"),
                        source_line=source.get("source_line"),
                        source_ref=source.get("source_ref"),
                        commit_sha=commit_sha,
                        confidence=source.get("confidence"),
                        collected_at=now,
                    )
                )
        for edge in edges or []:
            self.db.add(ReleaseDependencyEdge(
                snapshot_id=snapshot.id,
                parent_name=edge.get("parent_name") or "",
                parent_version=edge.get("parent_version"),
                child_name=edge.get("child_name") or "",
                child_specifier=edge.get("child_specifier"),
                marker=(edge.get("marker") or "")[:500] or None,
                source_type=edge.get("source_type") or "lockfile",
                source_file=edge.get("source_file"),
                confidence=float(edge.get("confidence") or 0.95),
            ))
        await self.db.flush()
        return snapshot
