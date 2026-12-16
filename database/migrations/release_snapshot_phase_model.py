"""Create release snapshot phase model and backfill recent runs.

Backfill window (confirmed with product):
- latest 30 runs per workflow
- within the last 90 days
- global safety cap of 500 runs
"""
from __future__ import annotations

import hashlib
import logging
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, exists, select, text

from infrastructure.db.base import SessionLocal, engine
from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseSnapshotItemSource,
    ReleaseThirdPartyVersion,
)
from release_management.dependency_parser import canonical_component
from release_management.source_registry import (
    PHASE_DECLARED,
    PHASE_OBSERVED,
    SOURCE_BUILD_LOG,
    SOURCE_CONSTRAINT,
    SOURCE_DOCKERFILE,
    SOURCE_LOCKFILE,
    SOURCE_MANUAL,
    SOURCE_PYPROJECT,
    SOURCE_REQUIREMENTS,
    source_confidence,
)
from release_management.version_model import parse_version

logger = logging.getLogger("release_snapshot_phase_model_migration")
MIGRATION_VERSION = "20261216_release_snapshot_phase_model"

RUNS_PER_WORKFLOW = 30
BACKFILL_DAYS = 90
GLOBAL_RUN_LIMIT = 500
KEY_COMPONENTS = {"torch", "torch-npu", "triton", "cann", "vllm ascend", "python"}


async def _create_tables() -> None:
    async with engine.begin() as conn:
        for table in (
            ReleaseSnapshot.__table__,
            ReleaseSnapshotItem.__table__,
            ReleaseSnapshotItemSource.__table__,
        ):
            await conn.run_sync(
                lambda sync, table=table: table.create(sync, checkfirst=True)
            )


def _phase_for(source_type: str | None) -> str:
    if source_type == SOURCE_BUILD_LOG:
        return PHASE_OBSERVED
    if source_type in {
        SOURCE_REQUIREMENTS,
        SOURCE_PYPROJECT,
        SOURCE_DOCKERFILE,
        SOURCE_CONSTRAINT,
        SOURCE_LOCKFILE,
        SOURCE_MANUAL,
    }:
        return PHASE_DECLARED
    return PHASE_DECLARED


def _snapshot_hash(phase: str, commit_sha: str, keys: list[tuple[str, str, str]]) -> str:
    payload = "|".join(
        [phase, commit_sha, *sorted(f"{name}|{version}|{variant}" for name, version, variant in keys)]
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


async def _select_runs() -> list[dict[str, Any]]:
    cutoff = datetime.now(UTC) - timedelta(days=BACKFILL_DAYS)
    async with SessionLocal() as db:
        stmt = (
            select(
                ReleaseBuildRun.id,
                ReleaseBuildRun.workflow_id,
                ReleaseBuildRun.github_run_id,
                ReleaseBuildRun.commit_sha,
                ReleaseBuildRun.branch,
                ReleaseBuildRun.created_at_remote,
            )
            .where(
                ReleaseBuildRun.created_at_remote >= cutoff,
                ReleaseBuildRun.commit_sha.is_not(None),
                exists().where(ReleaseThirdPartyVersion.run_id == ReleaseBuildRun.id),
            )
            .order_by(
                ReleaseBuildRun.workflow_id,
                ReleaseBuildRun.created_at_remote.desc(),
            )
        )
        rows = (await db.execute(stmt)).all()
    candidates = [dict(row._mapping) for row in rows]
    per_workflow: dict[int, int] = defaultdict(int)
    selected: list[dict[str, Any]] = []
    for run in candidates:
        workflow_id = run["workflow_id"]
        if per_workflow[workflow_id] >= RUNS_PER_WORKFLOW:
            continue
        per_workflow[workflow_id] += 1
        selected.append(run)
        if len(selected) >= GLOBAL_RUN_LIMIT:
            break
    return selected


async def _already_applied() -> bool:
    try:
        async with SessionLocal() as db:
            row = (await db.execute(
                text(
                    "SELECT 1 FROM migration_history WHERE version = :version LIMIT 1"
                ),
                {"version": MIGRATION_VERSION},
            )).first()
            return row is not None
    except Exception:
        return False


async def _backfill() -> dict[str, int]:
    counts = {"runs": 0, "snapshots": 0, "items": 0, "sources": 0}
    runs = await _select_runs()
    if not runs:
        return counts

    seen_snapshots: set[tuple[int, str, str]] = set()
    async with SessionLocal() as db:
        for run in runs:
            versions = (
                await db.execute(
                    select(ReleaseThirdPartyVersion).where(
                        ReleaseThirdPartyVersion.run_id == run["id"]
                    )
                )
            ).scalars().all()
            if not versions:
                continue

            grouped: dict[str, dict[tuple[str, str, str], list[ReleaseThirdPartyVersion]]] = defaultdict(
                lambda: defaultdict(list)
            )
            for version in versions:
                phase = _phase_for(version.source_type)
                ref = parse_version(version.component_version)
                component, _, _ = canonical_component(version.component_name)
                key = (component, ref.public_version, ref.variant)
                grouped[phase][key].append(version)

            for phase, entries in grouped.items():
                snapshot_key = (run["workflow_id"], run["commit_sha"], phase)
                if snapshot_key in seen_snapshots:
                    continue
                seen_snapshots.add(snapshot_key)

                component_versions: dict[str, set[str]] = defaultdict(set)
                component_variants: dict[str, set[str]] = defaultdict(set)
                for name, public_version, variant in entries:
                    component_versions[name].add(public_version)
                    component_variants[name].add(variant)

                keys = list(entries.keys())
                snapshot_hash = _snapshot_hash(phase, run["commit_sha"], keys)
                key_components = {
                    name.lower() for name, _, _ in keys if name.lower() in KEY_COMPONENTS
                }
                completeness = len(key_components) / len(KEY_COMPONENTS)

                existing = (
                    await db.execute(
                        select(ReleaseSnapshot).where(
                            ReleaseSnapshot.workflow_id == run["workflow_id"],
                            ReleaseSnapshot.commit_sha == run["commit_sha"],
                            ReleaseSnapshot.phase == phase,
                        )
                    )
                ).scalar_one_or_none()

                now = datetime.now(UTC)
                if existing:
                    if existing.snapshot_hash != snapshot_hash:
                        existing.revision = (existing.revision or 1) + 1
                    existing.run_id = run["id"]
                    existing.github_run_id = run["github_run_id"]
                    existing.branch = run["branch"]
                    existing.snapshot_hash = snapshot_hash
                    existing.completeness = completeness
                    existing.generated_at = now
                    existing.updated_at = now
                    snapshot = existing
                    item_ids = (
                        await db.execute(
                            select(ReleaseSnapshotItem.id).where(
                                ReleaseSnapshotItem.snapshot_id == snapshot.id
                            )
                        )
                    ).scalars().all()
                    if item_ids:
                        await db.execute(
                            delete(ReleaseSnapshotItemSource).where(
                                ReleaseSnapshotItemSource.item_id.in_(item_ids)
                            )
                        )
                        await db.execute(
                            delete(ReleaseSnapshotItem).where(
                                ReleaseSnapshotItem.snapshot_id == snapshot.id
                            )
                        )
                else:
                    snapshot = ReleaseSnapshot(
                        workflow_id=run["workflow_id"],
                        run_id=run["id"],
                        github_run_id=run["github_run_id"],
                        commit_sha=run["commit_sha"],
                        branch=run["branch"],
                        phase=phase,
                        revision=1,
                        snapshot_hash=snapshot_hash,
                        completeness=completeness,
                        source_coverage={},
                        env_context={},
                        generated_at=now,
                    )
                    db.add(snapshot)
                    await db.flush()
                    counts["snapshots"] += 1

                for (component, public_version, variant), rows in entries.items():
                    conflict = "ok"
                    if len(component_versions[component]) > 1:
                        conflict = "version_conflict"
                    elif len(component_variants[component]) > 1:
                        conflict = "variant_conflict"

                    primary = next((row for row in rows if row.version_constraint), rows[0])
                    ref = parse_version(primary.component_version)
                    item = ReleaseSnapshotItem(
                        snapshot_id=snapshot.id,
                        component_name=component,
                        raw_version=primary.component_version,
                        public_version=public_version,
                        local_version=ref.local_version,
                        variant=variant,
                        is_pinned=ref.is_pinned,
                        version_constraint=primary.version_constraint,
                        component_category=primary.component_category,
                        repository_url=primary.repository_url,
                        primary_item=True,
                        primary_reason="backfill",
                        conflict_status=conflict,
                        confidence=max(
                            source_confidence(row.source_type or "", phase)
                            for row in rows
                        ),
                        parse_ok=ref.parse_ok,
                        parse_note=ref.parse_note,
                        extra={},
                    )
                    db.add(item)
                    await db.flush()
                    counts["items"] += 1

                    for row in rows:
                        db.add(
                            ReleaseSnapshotItemSource(
                                item_id=item.id,
                                source_type=row.source_type or "unknown",
                                source_file=row.source_file,
                                source_line=row.source_line,
                                commit_sha=run["commit_sha"],
                                confidence=source_confidence(row.source_type or "", phase),
                                collected_at=row.detected_at or now,
                            )
                        )
                        counts["sources"] += 1

                # Flush sources before the next run: a retry/duplicate commit can
                # replace the same snapshot row and delete its items, so pending
                # child rows must be persisted first.
                await db.flush()
                counts["runs"] += 1

        await db.commit()
    return counts


async def run() -> dict[str, int]:
    await _create_tables()
    if await _already_applied():
        logger.info("Release snapshot phase model migration already applied; skipping backfill")
        return {"skipped": 1}
    counts = await _backfill()
    async with SessionLocal() as db:
        try:
            await db.execute(
                text(
                    "INSERT INTO migration_history (version) VALUES (:version) "
                    "ON DUPLICATE KEY UPDATE version = VALUES(version)"
                ),
                {"version": MIGRATION_VERSION},
            )
            await db.commit()
        except Exception as exc:
            logger.error("Failed to record migration version: %s", exc)
    logger.info("Release snapshot phase model migration: %s", counts)
    return counts


if __name__ == "__main__":
    import asyncio

    asyncio.run(run())
