"""依赖治理视图：版本矩阵、声明基线、升级建议与例外清单。"""
from __future__ import annotations

import re
from typing import Any

from packaging.version import InvalidVersion, Version
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseSnapshotItemSource,
    ReleaseThirdPartyBaseline,
    ReleaseThirdPartyDependency,
)
from release_management.release_exemption_store import list_exemptions


def _split_versions(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [part for part in re.split(r"[,;，；\s]+", raw.strip()) if part]


def _version_compare(left: str, right: str) -> int | None:
    try:
        lv = Version(left)
        rv = Version(right)
    except InvalidVersion:
        return None
    if lv < rv:
        return -1
    if lv > rv:
        return 1
    return 0


def version_allowed(
    version: str,
    *,
    approved_versions: list[str],
    min_version: str | None,
    max_version: str | None,
) -> tuple[bool, str | None]:
    if not approved_versions and not min_version and not max_version:
        return True, None
    if approved_versions and version in approved_versions:
        return True, None
    if min_version and (cmp := _version_compare(version, min_version)) is not None and cmp < 0:
        return False, f"低于基线最低版本 {min_version}"
    if max_version and (cmp := _version_compare(version, max_version)) is not None and cmp > 0:
        return False, f"高于基线最高版本 {max_version}"
    if approved_versions:
        return False, "当前版本不在 approved_versions 列表内"
    return True, None


async def _latest_snapshot_items(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str | None,
    phase: str,
) -> tuple[ReleaseSnapshot | None, list[ReleaseSnapshotItem], dict[int, list[str]]]:
    stmt = select(ReleaseSnapshot).where(
        ReleaseSnapshot.workflow_id == workflow_id,
        ReleaseSnapshot.phase == phase,
    )
    if branch:
        stmt = stmt.where(ReleaseSnapshot.branch == branch)
    snapshot = (await db.execute(
        stmt.order_by(ReleaseSnapshot.generated_at.desc()).limit(1)
    )).scalar_one_or_none()
    if snapshot is None:
        return None, [], {}
    items = list((await db.execute(
        select(ReleaseSnapshotItem).where(
            ReleaseSnapshotItem.snapshot_id == snapshot.id
        )
    )).scalars().all())
    source_map: dict[int, list[str]] = {}
    if items:
        sources = (await db.execute(
            select(ReleaseSnapshotItemSource).where(
                ReleaseSnapshotItemSource.item_id.in_([item.id for item in items])
            )
        )).scalars().all()
        for source in sources:
            if source.source_file:
                source_map.setdefault(source.item_id, [])
                if source.source_file not in source_map[source.item_id]:
                    source_map[source.item_id].append(source.source_file)
    return snapshot, items, source_map


async def get_dependency_governance(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str | None = None,
    days: int = 90,
) -> dict[str, Any]:
    baselines = list((await db.execute(
        select(ReleaseThirdPartyBaseline).order_by(
            ReleaseThirdPartyBaseline.component_name.asc()
        )
    )).scalars().all())
    baseline_map = {item.component_name: item for item in baselines}

    declared_snapshot, declared_items, declared_sources = await _latest_snapshot_items(
        db, workflow_id=workflow_id, branch=branch, phase="declared"
    )
    resolved_snapshot, resolved_items, _ = await _latest_snapshot_items(
        db, workflow_id=workflow_id, branch=branch, phase="resolved"
    )

    resolved_by: dict[str, set[str]] = {}
    for item in resolved_items:
        version = item.public_version or item.raw_version
        if item.component_name and version:
            resolved_by.setdefault(item.component_name, set()).add(str(version))
    if not resolved_by:
        run_stmt = select(ReleaseBuildRun).where(
            ReleaseBuildRun.workflow_id == workflow_id
        )
        if branch:
            run_stmt = run_stmt.where(ReleaseBuildRun.branch == branch)
        run = (await db.execute(
            run_stmt.order_by(ReleaseBuildRun.created_at_remote.desc()).limit(1)
        )).scalar_one_or_none()
        if run is not None:
            rows = (await db.execute(
                select(
                    ReleaseThirdPartyDependency.name,
                    ReleaseThirdPartyDependency.version,
                ).where(
                    ReleaseThirdPartyDependency.run_id == run.id,
                    ReleaseThirdPartyDependency.version.is_not(None),
                )
            )).all()
            for name, version in rows:
                if name and version:
                    resolved_by.setdefault(str(name), set()).add(str(version))

    declared_by: dict[str, list[dict[str, Any]]] = {}
    for item in declared_items:
        if not item.component_name:
            continue
        declared_by.setdefault(item.component_name, []).append({
            "version_constraint": item.version_constraint or "",
            "raw_version": item.raw_version,
            "public_version": item.public_version,
            "is_pinned": bool(item.is_pinned),
            "source_files": declared_sources.get(item.id, []),
        })

    names = sorted(set(baseline_map) | set(declared_by) | set(resolved_by))
    matrix: list[dict[str, Any]] = []
    upgrade_candidates: list[dict[str, Any]] = []
    for name in names:
        baseline = baseline_map.get(name)
        declared = declared_by.get(name, [])
        resolved_versions = sorted(resolved_by.get(name, set()))
        approved = _split_versions(baseline.approved_versions if baseline else None)
        min_version = baseline.min_version if baseline else None
        max_version = baseline.max_version if baseline else None
        status = "未建基线"
        reasons: list[str] = []
        if baseline is not None:
            if not baseline.is_active:
                status = "基线停用"
            elif resolved_versions:
                outside = []
                for version in resolved_versions:
                    allowed, reason = version_allowed(
                        version,
                        approved_versions=approved,
                        min_version=min_version,
                        max_version=max_version,
                    )
                    if not allowed and reason:
                        outside.append(f"{version}：{reason}")
                if outside:
                    status = "超出基线"
                    reasons = outside
                else:
                    status = "符合基线"
            elif declared:
                status = "声明待解析"
            else:
                status = "基线无当前版本"
        row = {
            "component_name": name,
            "component_category": baseline.component_category if baseline else None,
            "approved_versions": approved,
            "min_version": min_version,
            "max_version": max_version,
            "baseline_active": bool(baseline.is_active) if baseline else None,
            "notes": baseline.notes if baseline else None,
            "declared_constraints": declared,
            "resolved_versions": resolved_versions,
            "status": status,
            "reasons": reasons,
        }
        matrix.append(row)
        if status == "超出基线":
            suggested = min_version or (approved[-1] if approved else None)
            upgrade_candidates.append({
                "component_name": name,
                "current_versions": resolved_versions,
                "min_version": min_version,
                "max_version": max_version,
                "approved_versions": approved,
                "reason": "；".join(reasons),
                "suggested_action": (
                    f"评估升级至 {suggested}" if suggested
                    else "更新组件基线或调整当前版本"
                ),
            })

    exemptions = await list_exemptions(db, include_expired=True)
    return {
        "workflow_id": workflow_id,
        "branch": branch,
        "days": days,
        "matrix": matrix,
        "upgrade_candidates": upgrade_candidates,
        "exemptions": exemptions,
        "latest_declared": (
            {
                "commit_sha": declared_snapshot.commit_sha,
                "generated_at": declared_snapshot.generated_at.isoformat()
                if declared_snapshot.generated_at else None,
            }
            if declared_snapshot else None
        ),
        "latest_resolved": (
            {
                "commit_sha": resolved_snapshot.commit_sha,
                "generated_at": resolved_snapshot.generated_at.isoformat()
                if resolved_snapshot.generated_at else None,
            }
            if resolved_snapshot else None
        ),
    }
