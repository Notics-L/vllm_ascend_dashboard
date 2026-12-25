"""门禁配置与决策持久化（P1-A）。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseGateConfig, ReleaseGateDecision
from release_management.gate_service import normalize_mode, resolve_config


def _config_dict(row: ReleaseGateConfig) -> dict[str, Any]:
    return {
        "id": row.id,
        "repo_owner": row.repo_owner,
        "repo_name": row.repo_name,
        "workflow_id": row.workflow_id,
        "branch_pattern": row.branch_pattern or "",
        "mode": row.mode,
        "min_confidence": float(row.min_confidence) if row.min_confidence is not None else 0.8,
        "exempt_labels": list(row.exempt_labels or []),
        "block_finding_types": list(row.block_finding_types or []),
        "notes": row.notes,
        "created_by": row.created_by,
        "updated_by": row.updated_by,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def _decision_dict(row: ReleaseGateDecision) -> dict[str, Any]:
    return {
        "id": row.id,
        "preflight_id": row.preflight_id,
        "workflow_id": row.workflow_id,
        "run_id": row.run_id,
        "commit_sha": row.commit_sha,
        "pr_number": row.pr_number,
        "mode": row.mode,
        "decision": row.decision,
        "exempted": bool(row.exempted),
        "exemption_source": row.exemption_source,
        "reason": row.reason,
        "details": row.details or {},
        "github_check_run_id": row.github_check_run_id,
        "github_comment_id": row.github_comment_id,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


class GateStore:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def list_configs(
        self,
        workflow_id: int | None = None,
        repo_owner: str | None = None,
        repo_name: str | None = None,
    ) -> list[dict[str, Any]]:
        stmt = select(ReleaseGateConfig).order_by(ReleaseGateConfig.id)
        if workflow_id is not None:
            stmt = stmt.where(
                (ReleaseGateConfig.workflow_id == workflow_id)
                | (ReleaseGateConfig.workflow_id.is_(None))
            )
        if repo_owner:
            stmt = stmt.where(
                (ReleaseGateConfig.repo_owner == repo_owner)
                | (ReleaseGateConfig.repo_owner.is_(None))
            )
        if repo_name:
            stmt = stmt.where(
                (ReleaseGateConfig.repo_name == repo_name)
                | (ReleaseGateConfig.repo_name.is_(None))
            )
        rows = (await self.db.execute(stmt)).scalars().all()
        return [_config_dict(row) for row in rows]

    async def resolve_config(
        self,
        workflow_id: int | None,
        branch: str | None,
        repo_owner: str | None = None,
        repo_name: str | None = None,
    ) -> dict[str, Any]:
        rows = (await self.db.execute(
            select(ReleaseGateConfig).where(
                (ReleaseGateConfig.workflow_id == workflow_id)
                | (ReleaseGateConfig.workflow_id.is_(None))
            )
        )).scalars().all()
        return resolve_config(
            list(rows), workflow_id, branch, repo_owner, repo_name
        )

    async def upsert_config(
        self,
        *,
        repo_owner: str | None = None,
        repo_name: str | None = None,
        workflow_id: int | None,
        branch_pattern: str,
        mode: str,
        min_confidence: float,
        exempt_labels: list[str],
        block_finding_types: list[str] | None = None,
        notes: str | None,
        user: str | None,
    ) -> dict[str, Any]:
        branch_pattern = (branch_pattern or "").strip()
        repo_owner = (repo_owner or "").strip() or None
        repo_name = (repo_name or "").strip() or None
        stmt = select(ReleaseGateConfig).where(
            ReleaseGateConfig.branch_pattern == branch_pattern
        )
        if repo_owner is None:
            stmt = stmt.where(ReleaseGateConfig.repo_owner.is_(None))
        else:
            stmt = stmt.where(ReleaseGateConfig.repo_owner == repo_owner)
        if repo_name is None:
            stmt = stmt.where(ReleaseGateConfig.repo_name.is_(None))
        else:
            stmt = stmt.where(ReleaseGateConfig.repo_name == repo_name)
        if workflow_id is None:
            stmt = stmt.where(ReleaseGateConfig.workflow_id.is_(None))
        else:
            stmt = stmt.where(ReleaseGateConfig.workflow_id == workflow_id)
        row = (await self.db.execute(stmt)).scalars().first()

        if row is None:
            row = ReleaseGateConfig(
                repo_owner=repo_owner,
                repo_name=repo_name,
                workflow_id=workflow_id,
                branch_pattern=branch_pattern,
                created_by=user,
            )
            self.db.add(row)

        row.mode = normalize_mode(mode)
        row.min_confidence = min_confidence
        row.exempt_labels = list(exempt_labels or [])
        row.block_finding_types = list(block_finding_types or [])
        row.notes = notes
        row.updated_by = user
        await self.db.commit()
        await self.db.refresh(row)
        return _config_dict(row)

    async def save_decision(
        self,
        *,
        preflight: dict[str, Any],
        decision: dict[str, Any],
        details: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        row = ReleaseGateDecision(
            preflight_id=preflight["id"],
            workflow_id=preflight["workflow_id"],
            run_id=preflight.get("run_id"),
            commit_sha=preflight["commit_sha"],
            pr_number=preflight.get("pr_number"),
            mode=decision["mode"],
            decision=decision["decision"],
            exempted=bool(decision.get("exempted")),
            exemption_source=decision.get("exemption_source"),
            reason=(decision.get("reason") or "")[:1000],
            details=details or {},
        )
        self.db.add(row)
        await self.db.commit()
        await self.db.refresh(row)
        return _decision_dict(row)

    async def update_writeback(
        self,
        decision_id: int,
        *,
        check_run_id: int | None = None,
        comment_id: int | None = None,
        writeback_error: str | None = None,
    ) -> dict[str, Any] | None:
        row = await self.db.get(ReleaseGateDecision, decision_id)
        if row is None:
            return None
        if check_run_id is not None:
            row.github_check_run_id = check_run_id
        if comment_id is not None:
            row.github_comment_id = comment_id
        if writeback_error:
            details = dict(row.details or {})
            details["writeback_error"] = writeback_error
            row.details = details
        await self.db.commit()
        await self.db.refresh(row)
        return _decision_dict(row)

    async def get_decision(self, decision_id: int) -> dict[str, Any] | None:
        row = await self.db.get(ReleaseGateDecision, decision_id)
        return _decision_dict(row) if row else None

    async def list_decisions(
        self,
        *,
        commit_sha: str | None = None,
        pr_number: int | None = None,
        run_id: int | None = None,
        workflow_id: int | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        stmt = select(ReleaseGateDecision).order_by(ReleaseGateDecision.id.desc())
        if commit_sha:
            stmt = stmt.where(ReleaseGateDecision.commit_sha == commit_sha)
        if pr_number is not None:
            stmt = stmt.where(ReleaseGateDecision.pr_number == pr_number)
        if run_id is not None:
            stmt = stmt.where(ReleaseGateDecision.run_id == run_id)
        if workflow_id is not None:
            stmt = stmt.where(ReleaseGateDecision.workflow_id == workflow_id)
        rows = (await self.db.execute(stmt.limit(max(1, min(limit, 100))))).scalars().all()
        return [_decision_dict(row) for row in rows]
