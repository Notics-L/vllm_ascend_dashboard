"""配套预检服务（P0-3 step C）。"""
from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseCompatFinding,
    ReleaseCompatRule,
    ReleaseDependencyEdge,
    ReleaseDependencyFallback,
    ReleasePreflightResult,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseThirdPartyBaseline,
    ReleaseWorkflow,
)
from release_management.compat_engine import (
    aggregate_findings,
    detect_stage_conflicts,
    evaluate_snapshot,
    summarize,
)
from release_management.dependency_audit import (
    audit_baseline_versions,
    audit_dependency_constraints,
    build_declared_roots,
)
from release_management.dependency_resolver import (
    flatten_tree,
    resolve_dependency_tree,
)
from release_management.preflight_store import replace_findings, save_preflight_result
from release_management.release_metric_service import build_metric_findings
from release_management.release_upstream_matrix import (
    evaluate_matrix,
)
from release_management.release_upstream_matrix import (
    load_entries as load_matrix_entries,
)
from release_management.repo_scope import filter_rules_by_scope

logger = logging.getLogger(__name__)


class PreflightService:
    def __init__(self, db: AsyncSession):
        self.db = db

    @staticmethod
    def to_dict(row: ReleasePreflightResult, include_report: bool = True) -> dict[str, Any]:
        payload = {
            "id": row.id,
            "workflow_id": row.workflow_id,
            "run_id": row.run_id,
            "commit_sha": row.commit_sha,
            "branch": row.branch,
            "pr_number": row.pr_number,
            "status": row.status,
            "block_count": row.block_count,
            "warn_count": row.warn_count,
            "info_count": row.info_count,
            "pass_count": row.pass_count,
            "phase_summary": row.phase_summary or {},
            "env_context": row.env_context or {},
            "created_by": row.created_by,
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }
        if include_report:
            report = row.report or {}
            payload["findings"] = report.get("findings", [])
            payload["phase_results"] = report.get("phase_results", [])
        return payload

    async def _active_rules(
        self,
        repo_owner: str | None = None,
        repo_name: str | None = None,
    ) -> list[ReleaseCompatRule]:
        rules = list((await self.db.execute(
            select(ReleaseCompatRule).where(ReleaseCompatRule.status == "active")
        )).scalars().all())
        return filter_rules_by_scope(rules, repo_owner, repo_name)

    async def _workflow_repo(
        self,
        workflow_id: int,
    ) -> tuple[str | None, str | None]:
        workflow = await self.db.get(ReleaseWorkflow, workflow_id)
        if not workflow:
            return None, None
        return workflow.repo_owner, workflow.repo_name

    async def _snapshots(
        self, workflow_id: int, commit_sha: str
    ) -> list[ReleaseSnapshot]:
        return list((await self.db.execute(
            select(ReleaseSnapshot)
            .where(
                ReleaseSnapshot.workflow_id == workflow_id,
                ReleaseSnapshot.commit_sha == commit_sha,
            )
            .order_by(ReleaseSnapshot.phase)
        )).scalars().all())

    async def _items(self, snapshot_id: int) -> list[ReleaseSnapshotItem]:
        return list((await self.db.execute(
            select(ReleaseSnapshotItem).where(
                ReleaseSnapshotItem.snapshot_id == snapshot_id
            )
        )).scalars().all())

    async def _fallback_dependency_findings(
        self,
        declared_items: list[ReleaseSnapshotItem],
        declared_snapshot: ReleaseSnapshot,
    ) -> list[dict[str, Any]]:
        """无 lockfile 时用 PyPI metadata 推断依赖边，结论一律降级为 info。"""
        roots = build_declared_roots(declared_items)
        if not roots:
            return []
        snapshot_hash = declared_snapshot.snapshot_hash or ""
        cache = (await self.db.execute(
            select(ReleaseDependencyFallback).where(
                ReleaseDependencyFallback.snapshot_id == declared_snapshot.id
            )
        )).scalars().first()
        cache_valid = bool(
            cache
            and snapshot_hash
            and cache.snapshot_hash == snapshot_hash
            and cache.resolved_versions
        )
        if cache_valid:
            resolved_items = list(cache.resolved_versions or [])
            edges = list(cache.edges or [])
        else:
            try:
                tree = await resolve_dependency_tree(
                    roots, max_depth=2, max_nodes=80
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("Fallback dependency resolution failed: %s", exc)
                return []

            nodes = flatten_tree(tree)
            resolved_items = []
            edges = []
            seen_edges: set[tuple[str, str, str]] = set()
            for node in nodes:
                if node.status != "resolved":
                    continue
                resolved_items.append({
                    "component_name": node.name,
                    "public_version": node.version,
                })
                if not node.parent_name:
                    continue
                key = (node.parent_name, node.name, node.constraint)
                if key in seen_edges:
                    continue
                seen_edges.add(key)
                edges.append({
                    "parent_name": node.parent_name,
                    "child_name": node.name,
                    "child_specifier": node.constraint,
                    "source_type": "pypi-metadata",
                    "source_file": "PyPI metadata",
                    "confidence": 0.6,
                })
            if not resolved_items:
                return []
            if cache is not None:
                cache.snapshot_hash = snapshot_hash
                cache.resolved_versions = resolved_items
                cache.edges = edges
                cache.updated_at = datetime.now(UTC)
            else:
                self.db.add(ReleaseDependencyFallback(
                    snapshot_id=declared_snapshot.id,
                    snapshot_hash=snapshot_hash,
                    resolved_versions=resolved_items,
                    edges=edges,
                ))
            await self.db.flush()

        findings = audit_dependency_constraints(
            declared_items=declared_items,
            resolved_items=resolved_items,
            edges=edges,
        )
        for finding in findings:
            finding["severity"] = "info"
            finding["confidence"] = min(
                float(finding.get("confidence") or 0.6), 0.6
            )
            finding["message"] = (
                f"无 lockfile，基于 PyPI metadata 推断：{finding.get('message')}"
            )
            finding["evidence"] = {
                **(finding.get("evidence") or {}),
                "fallback": True,
            }
        return findings

    async def _run(
        self,
        *,
        workflow_id: int,
        commit_sha: str,
        run_id: int | None,
        branch: str | None,
        pr_number: int | None,
        env_override: dict[str, Any] | None,
        created_by: str | None,
    ) -> dict[str, Any] | None:
        snapshots = await self._snapshots(workflow_id, commit_sha)
        if not snapshots:
            return None
        items_by_phase: dict[str, list[ReleaseSnapshotItem]] = {}
        python_constraints: list[dict[str, Any]] = []
        for snapshot in snapshots:
            items_by_phase[snapshot.phase] = await self._items(snapshot.id)
            env_context = snapshot.env_context or {}
            if isinstance(env_context, dict):
                python_constraints.extend(
                    env_context.get("python_constraints") or []
                )
        stage_findings = detect_stage_conflicts(items_by_phase)

        resolved_snapshot_ids = [
            snapshot.id for snapshot in snapshots if snapshot.phase == "resolved"
        ]
        edges: list[ReleaseDependencyEdge] = []
        if resolved_snapshot_ids:
            edges = list((await self.db.execute(
                select(ReleaseDependencyEdge).where(
                    ReleaseDependencyEdge.snapshot_id.in_(resolved_snapshot_ids)
                )
            )).scalars().all())
        dependency_findings = audit_dependency_constraints(
            declared_items=items_by_phase.get("declared", []),
            resolved_items=items_by_phase.get("resolved", []),
            edges=edges,
            python_constraints=python_constraints,
        )
        declared_items = items_by_phase.get("declared", [])
        declared_snapshot = next(
            (snapshot for snapshot in snapshots if snapshot.phase == "declared"),
            None,
        )
        if not edges and declared_items and declared_snapshot is not None:
            fallback_findings = await self._fallback_dependency_findings(
                declared_items, declared_snapshot
            )
            seen_keys = {
                (
                    finding.get("left_component"),
                    finding.get("right_component"),
                    (finding.get("evidence") or {}).get("kind"),
                )
                for finding in dependency_findings
            }
            dependency_findings.extend(
                finding for finding in fallback_findings
                if (
                    finding.get("left_component"),
                    finding.get("right_component"),
                    (finding.get("evidence") or {}).get("kind"),
                ) not in seen_keys
            )
        run = await self.db.get(ReleaseBuildRun, run_id) if run_id else None
        metric_findings = await build_metric_findings(self.db, run)

        versions: dict[str, str] = {}
        for phase in ("resolved", "declared", "observed"):
            for item in items_by_phase.get(phase, []):
                version = item.public_version or item.raw_version
                if item.component_name and version:
                    versions.setdefault(item.component_name, version)
        matrix_findings = evaluate_matrix(
            await load_matrix_entries(self.db), versions
        )
        baseline_rows = list((await self.db.execute(
            select(ReleaseThirdPartyBaseline).where(
                ReleaseThirdPartyBaseline.is_active.is_(True)
            )
        )).scalars().all())
        baseline_findings = audit_baseline_versions(baseline_rows, versions)
        repo_owner, repo_name = await self._workflow_repo(workflow_id)
        rules = await self._active_rules(repo_owner, repo_name)

        all_findings: list[dict[str, Any]] = []
        phase_results: list[dict[str, Any]] = []
        phase_summary: dict[str, Any] = {}
        merged_env: dict[str, Any] = {}

        for snapshot in snapshots:
            items = items_by_phase.get(snapshot.phase, [])
            result = evaluate_snapshot(snapshot, items, rules, env_override)
            extra_findings: list[dict[str, Any]] = []
            if snapshot.phase == "declared":
                extra_findings.extend(stage_findings)
                extra_findings.extend(matrix_findings)
                if "resolved" not in items_by_phase:
                    extra_findings.extend(dependency_findings)
                    extra_findings.extend(baseline_findings)
            if snapshot.phase == "resolved":
                extra_findings.extend(dependency_findings)
                extra_findings.extend(baseline_findings)
            metric_phase = (
                "observed" if "observed" in items_by_phase
                else "resolved" if "resolved" in items_by_phase
                else "declared"
            )
            if snapshot.phase == metric_phase and metric_findings:
                extra_findings.extend(metric_findings)
            if extra_findings:
                result["findings"] = [
                    *result["findings"],
                    *[
                        {
                            **finding,
                            "phase": snapshot.phase,
                            "snapshot_id": snapshot.id,
                        }
                        for finding in extra_findings
                    ],
                ]
                result["summary"] = summarize(result["findings"])
            await replace_findings(self.db, snapshot.id, result["findings"])
            phase_summary[result["phase"]] = result["summary"]
            phase_results.append({
                "phase": result["phase"],
                "snapshot_id": result["snapshot_id"],
                "summary": result["summary"],
                "env_context": result["env_context"],
            })
            if result["env_context"]:
                merged_env = result["env_context"]
            all_findings.extend(result["findings"])

        findings = aggregate_findings(all_findings)
        summary = summarize(findings)
        env_context = dict(merged_env)
        env_context.update(env_override or {})
        report = {
            "findings": findings,
            "phase_results": phase_results,
            "summary": summary,
        }
        row = await save_preflight_result(
            self.db,
            workflow_id=workflow_id,
            run_id=run_id,
            commit_sha=commit_sha,
            branch=branch,
            pr_number=pr_number,
            summary=summary,
            phase_summary=phase_summary,
            env_context=env_context,
            report=report,
            created_by=created_by,
        )
        await self.db.commit()
        await self.db.refresh(row)
        return self.to_dict(row)

    async def preflight_by_run(
        self,
        run_id: int,
        env_override: dict[str, Any] | None = None,
        created_by: str | None = None,
    ) -> dict[str, Any] | None:
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run or not run.commit_sha:
            return None
        return await self._run(
            workflow_id=run.workflow_id,
            commit_sha=run.commit_sha,
            run_id=run.id,
            branch=run.branch,
            pr_number=None,
            env_override=env_override,
            created_by=created_by,
        )

    async def preflight_by_commit(
        self,
        workflow_id: int,
        commit_sha: str,
        env_override: dict[str, Any] | None = None,
        pr_number: int | None = None,
        created_by: str | None = None,
    ) -> dict[str, Any] | None:
        run = (await self.db.execute(
            select(ReleaseBuildRun)
            .where(
                ReleaseBuildRun.workflow_id == workflow_id,
                ReleaseBuildRun.commit_sha == commit_sha,
            )
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(1)
        )).scalars().first()
        return await self._run(
            workflow_id=workflow_id,
            commit_sha=commit_sha,
            run_id=run.id if run else None,
            branch=run.branch if run else None,
            pr_number=pr_number,
            env_override=env_override,
            created_by=created_by,
        )

    async def get_preflight(self, preflight_id: int) -> dict[str, Any] | None:
        row = await self.db.get(ReleasePreflightResult, preflight_id)
        return self.to_dict(row) if row else None

    async def list_preflights(
        self,
        *,
        commit_sha: str | None = None,
        run_id: int | None = None,
        workflow_id: int | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        stmt = select(ReleasePreflightResult)
        if commit_sha:
            stmt = stmt.where(ReleasePreflightResult.commit_sha == commit_sha)
        if run_id is not None:
            stmt = stmt.where(ReleasePreflightResult.run_id == run_id)
        if workflow_id is not None:
            stmt = stmt.where(ReleasePreflightResult.workflow_id == workflow_id)
        rows = (await self.db.execute(
            stmt.order_by(ReleasePreflightResult.created_at.desc()).limit(min(limit, 100))
        )).scalars().all()
        return [self.to_dict(row, include_report=False) for row in rows]

    async def _findings_payload(
        self,
        findings: list[ReleaseCompatFinding],
        phase_by_snapshot: dict[int, str],
    ) -> list[dict[str, Any]]:
        rule_ids = {f.rule_id for f in findings if f.rule_id}
        rule_names: dict[int, str] = {}
        if rule_ids:
            rules = (await self.db.execute(
                select(ReleaseCompatRule).where(ReleaseCompatRule.id.in_(rule_ids))
            )).scalars().all()
            rule_names = {rule.id: rule.rule_name for rule in rules}
        return [
            {
                "id": finding.id,
                "snapshot_id": finding.snapshot_id,
                "phase": phase_by_snapshot.get(finding.snapshot_id),
                "rule_id": finding.rule_id,
                "rule_name": rule_names.get(finding.rule_id),
                "left_component": finding.left_component,
                "right_component": finding.right_component,
                "status": finding.status,
                "severity": finding.severity,
                "confidence": float(finding.confidence) if finding.confidence is not None else None,
                "message": finding.message,
                "evidence": finding.evidence or {},
                "created_at": finding.created_at.isoformat() if finding.created_at else None,
            }
            for finding in findings
        ]

    async def get_run_findings(self, run_id: int) -> list[dict[str, Any]]:
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run or not run.commit_sha:
            return []
        snapshots = await self._snapshots(run.workflow_id, run.commit_sha)
        if not snapshots:
            return []
        snapshot_ids = [snapshot.id for snapshot in snapshots]
        phase_by_snapshot = {snapshot.id: snapshot.phase for snapshot in snapshots}
        findings = list((await self.db.execute(
            select(ReleaseCompatFinding).where(
                ReleaseCompatFinding.snapshot_id.in_(snapshot_ids)
            )
        )).scalars().all())
        return await self._findings_payload(findings, phase_by_snapshot)

    async def get_snapshot_findings(self, snapshot_id: int) -> list[dict[str, Any]]:
        snapshot = await self.db.get(ReleaseSnapshot, snapshot_id)
        if not snapshot:
            return []
        findings = list((await self.db.execute(
            select(ReleaseCompatFinding).where(
                ReleaseCompatFinding.snapshot_id == snapshot_id
            )
        )).scalars().all())
        return await self._findings_payload(
            findings, {snapshot_id: snapshot.phase}
        )
