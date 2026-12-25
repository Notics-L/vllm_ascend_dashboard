"""失败溯源结论持久化（P1-C）。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseAttributionFinding


def _dict(row: ReleaseAttributionFinding) -> dict[str, Any]:
    return {
        "id": row.id,
        "run_id": row.run_id,
        "snapshot_id": row.snapshot_id,
        "rule_id": row.rule_id,
        "component_name": row.component_name,
        "verdict": row.verdict,
        "confidence": float(row.confidence) if row.confidence is not None else None,
        "candidate_commits": row.candidate_commits or [],
        "candidate_prs": row.candidate_prs or [],
        "authors": row.authors or [],
        "reviewers": row.reviewers or [],
        "evidence": row.evidence or {},
        "counter_evidence": row.counter_evidence or [],
        "verdict_reason": row.verdict_reason,
        "generated_at": row.generated_at.isoformat() if row.generated_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


async def replace_for_run(
    db: AsyncSession,
    run_id: int,
    findings: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """替换某个 run 的溯源结论，保证重算幂等。"""
    await db.execute(
        delete(ReleaseAttributionFinding).where(ReleaseAttributionFinding.run_id == run_id)
    )
    rows: list[ReleaseAttributionFinding] = []
    for item in findings:
        row = ReleaseAttributionFinding(
            run_id=run_id,
            snapshot_id=item.get("snapshot_id"),
            rule_id=item.get("rule_id"),
            component_name=item.get("component_name"),
            verdict=item.get("verdict") or "insufficient",
            confidence=item.get("confidence"),
            candidate_commits=item.get("candidate_commits") or [],
            candidate_prs=item.get("candidate_prs") or [],
            authors=item.get("authors") or [],
            reviewers=item.get("reviewers") or [],
            evidence=item.get("evidence") or {},
            counter_evidence=item.get("counter_evidence") or [],
            verdict_reason=item.get("verdict_reason"),
        )
        db.add(row)
        rows.append(row)
    await db.commit()
    for row in rows:
        await db.refresh(row)
    return sorted(
        (_dict(row) for row in rows),
        key=lambda item: (
            item["confidence"] is None,
            -(item["confidence"] if item["confidence"] is not None else 0.0),
            item["id"],
        ),
    )


async def list_by_run(db: AsyncSession, run_id: int) -> list[dict[str, Any]]:
    rows = (await db.execute(
        select(ReleaseAttributionFinding)
        .where(ReleaseAttributionFinding.run_id == run_id)
        .order_by(ReleaseAttributionFinding.confidence.desc(), ReleaseAttributionFinding.id)
    )).scalars().all()
    return [_dict(row) for row in rows]


async def get_attribution(db: AsyncSession, attribution_id: int) -> dict[str, Any] | None:
    row = await db.get(ReleaseAttributionFinding, attribution_id)
    return _dict(row) if row else None
