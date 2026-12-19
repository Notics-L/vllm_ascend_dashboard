"""历史快照规则挖掘（P2-A）。"""
from __future__ import annotations

import hashlib
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseRuleCandidate,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
)
from release_management.compat_rule_store import CompatRuleStore

MAX_CANDIDATES = 200


def candidate_hash(
    left: str,
    right: str,
    relation: str,
    right_constraint: str | None,
) -> str:
    payload = f"{left}|{right}|{relation}|{right_constraint or ''}"
    return hashlib.md5(payload.encode("utf-8")).hexdigest()


def _version(value: Any) -> str:
    return str(value or "").strip()


def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def _consistency(map_by_left: dict[str, Counter]) -> float:
    if not map_by_left:
        return 0.0
    ratios: list[float] = []
    for counts in map_by_left.values():
        total = sum(counts.values())
        if total:
            ratios.append(max(counts.values()) / total)
    if not ratios:
        return 0.0
    return sum(ratios) / len(ratios)


def mine_candidates(
    rows: list[dict[str, Any]],
    min_support: int = 5,
    max_candidates: int = MAX_CANDIDATES,
) -> list[dict[str, Any]]:
    """从快照行挖掘候选规则（纯函数）。

    rows: [{commit_sha, generated_at, components: {name: public_version}}]
    """
    if not rows:
        return []

    left_count: Counter[str] = Counter()
    pair_support: Counter[tuple[str, str]] = Counter()
    forward_map: dict[tuple[str, str], dict[str, Counter[str]]] = defaultdict(
        lambda: defaultdict(Counter)
    )
    right_versions: dict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    sample_commits: dict[tuple[str, str], list[str]] = defaultdict(list)

    for row in rows:
        components = {
            name: _version(version)
            for name, version in (row.get("components") or {}).items()
            if name
        }
        for name in components:
            left_count[name] += 1
        commit = row.get("commit_sha") or ""
        names = sorted(components)
        for index, left in enumerate(names):
            for right in names[index + 1:]:
                pair = (left, right)
                pair_support[pair] += 1
                forward_map[pair][components[left]][components[right]] += 1
                right_versions[pair][components[right]] += 1
                if commit and len(sample_commits[pair]) < 5:
                    sample_commits[pair].append(commit)

    candidates: list[dict[str, Any]] = []
    for (a, b), support in pair_support.items():
        if support < min_support:
            continue
        coverage_a = support / left_count[a] if left_count[a] else 0.0
        coverage_b = support / left_count[b] if left_count[b] else 0.0
        if coverage_a >= 0.95:
            left, right = a, b
            relation = "requires"
            coverage = coverage_a
        elif coverage_b >= 0.95:
            left, right = b, a
            relation = "requires"
            coverage = coverage_b
        else:
            left, right = a, b
            relation = "tested_with"
            coverage = coverage_a

        if relation == "requires":
            if (left, right) in forward_map:
                mapping = forward_map[(left, right)]
            else:
                mapping = defaultdict(Counter)
                for right_version, left_counts in forward_map[(right, left)].items():
                    for left_version, count in left_counts.items():
                        mapping[left_version][right_version] += count
            versions_right = Counter()
            for counts in mapping.values():
                versions_right.update(counts)
        else:
            mapping = forward_map[(a, b)]
            versions_right = right_versions[(a, b)]

        consistency = _consistency(mapping)
        dominant = versions_right.most_common(1)[0] if versions_right else ("", 0)
        dominant_ratio = dominant[1] / support if support else 0.0
        if len(versions_right) <= 1 or consistency >= 0.8:
            right_constraint = f"=={dominant[0]}" if dominant[0] else None
        else:
            right_constraint = None

        confidence = _clamp(
            (0.5 + 0.45 * consistency) * min(1.0, support / 20)
        )
        digest = candidate_hash(left, right, relation, right_constraint)
        candidates.append({
            "rule_name": f"mine-{left}-{right}-{relation}-{digest[:8]}",
            "candidate_hash": digest,
            "left_component": left,
            "right_component": right,
            "relation": relation,
            "left_constraint": None,
            "right_constraint": right_constraint,
            "env_constraints": None,
            "severity": "warn",
            "confidence": round(confidence, 3),
            "support": support,
            "left_count": left_count[left],
            "consistency": round(consistency, 3),
            "evidence": {
                "sample_commits": sample_commits[(a, b)],
                "right_coverage": round(coverage, 3),
                "dominant_ratio": round(dominant_ratio, 3),
                "version_map": {
                    left_version: dict(counts)
                    for left_version, counts in list(mapping.items())[:10]
                },
            },
        })

    candidates.sort(key=lambda item: (item["confidence"], item["support"]), reverse=True)
    return candidates[:max_candidates]


def _candidate_dict(row: ReleaseRuleCandidate) -> dict[str, Any]:
    return {
        "id": row.id,
        "rule_name": row.rule_name,
        "candidate_hash": row.candidate_hash,
        "left_component": row.left_component,
        "right_component": row.right_component,
        "relation": row.relation,
        "left_constraint": row.left_constraint,
        "right_constraint": row.right_constraint,
        "env_constraints": row.env_constraints,
        "severity": row.severity,
        "confidence": float(row.confidence) if row.confidence is not None else None,
        "support": row.support,
        "left_count": row.left_count,
        "consistency": float(row.consistency) if row.consistency is not None else None,
        "evidence": row.evidence or {},
        "status": row.status,
        "source": row.source,
        "accepted_rule_id": row.accepted_rule_id,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


class RuleMiningService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def _snapshot_rows(
        self,
        workflow_id: int | None,
        days: int,
    ) -> list[dict[str, Any]]:
        cutoff = datetime.now(UTC) - timedelta(days=max(1, days))
        stmt = (
            select(
                ReleaseSnapshot.id,
                ReleaseSnapshot.commit_sha,
                ReleaseSnapshot.generated_at,
                ReleaseSnapshot.phase,
                ReleaseSnapshotItem.component_name,
                ReleaseSnapshotItem.public_version,
                ReleaseSnapshotItem.raw_version,
            )
            .join(ReleaseSnapshotItem, ReleaseSnapshotItem.snapshot_id == ReleaseSnapshot.id)
            .where(
                ReleaseSnapshot.generated_at >= cutoff,
                ReleaseSnapshot.phase.in_(["declared", "observed"]),
                ReleaseSnapshotItem.primary_item.is_(True),
            )
        )
        if workflow_id is not None:
            stmt = stmt.where(ReleaseSnapshot.workflow_id == workflow_id)
        records = (await self.db.execute(stmt)).all()

        by_commit: dict[str, dict[str, Any]] = {}
        for record in records:
            key = str(record.commit_sha)
            entry = by_commit.setdefault(key, {
                "commit_sha": record.commit_sha,
                "generated_at": record.generated_at,
                "declared": {},
                "observed": {},
            })
            version = _version(record.public_version or record.raw_version)
            if version:
                entry[record.phase][record.component_name] = version
        rows: list[dict[str, Any]] = []
        for entry in by_commit.values():
            components = entry["declared"] or entry["observed"]
            if components:
                rows.append({
                    "commit_sha": entry["commit_sha"],
                    "generated_at": entry["generated_at"],
                    "components": components,
                })
        return rows

    async def mine(
        self,
        *,
        workflow_id: int | None = None,
        days: int = 90,
        min_support: int = 5,
    ) -> list[dict[str, Any]]:
        rows = await self._snapshot_rows(workflow_id, days)
        mined = mine_candidates(rows, min_support=min_support)
        existing = {
            row.candidate_hash: row
            for row in (await self.db.execute(
                select(ReleaseRuleCandidate)
            )).scalars().all()
        }
        results: list[ReleaseRuleCandidate] = []
        for item in mined:
            row = existing.get(item["candidate_hash"])
            if row is None:
                row = ReleaseRuleCandidate(
                    candidate_hash=item["candidate_hash"],
                    left_component=item["left_component"],
                    right_component=item["right_component"],
                    relation=item["relation"],
                    right_constraint=item["right_constraint"],
                )
                self.db.add(row)
            elif row.status != "pending":
                results.append(row)
                continue
            row.rule_name = item["rule_name"]
            row.left_constraint = item["left_constraint"]
            row.env_constraints = item["env_constraints"]
            row.severity = item["severity"]
            row.confidence = item["confidence"]
            row.support = item["support"]
            row.left_count = item["left_count"]
            row.consistency = item["consistency"]
            row.evidence = item["evidence"]
            results.append(row)
        await self.db.commit()
        for row in results:
            await self.db.refresh(row)
        return [_candidate_dict(row) for row in results]

    async def list_candidates(
        self,
        *,
        status: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        stmt = select(ReleaseRuleCandidate).order_by(ReleaseRuleCandidate.confidence.desc())
        if status:
            stmt = stmt.where(ReleaseRuleCandidate.status == status)
        rows = (await self.db.execute(
            stmt.limit(max(1, min(limit, 500)))
        )).scalars().all()
        return [_candidate_dict(row) for row in rows]

    async def get_candidate(self, candidate_id: int) -> ReleaseRuleCandidate | None:
        return await self.db.get(ReleaseRuleCandidate, candidate_id)

    async def accept(
        self,
        candidate_id: int,
        username: str | None = None,
    ) -> dict[str, Any]:
        row = await self.get_candidate(candidate_id)
        if row is None:
            raise ValueError("候选规则不存在")
        if row.status != "pending":
            raise ValueError(f"候选规则状态为 {row.status}，无法采纳")
        result = await CompatRuleStore(self.db).create_rule({
            "rule_name": row.rule_name,
            "left_component": row.left_component,
            "left_constraint": row.left_constraint,
            "right_component": row.right_component,
            "right_constraint": row.right_constraint,
            "relation": row.relation,
            "env_constraints": row.env_constraints,
            "severity": row.severity,
            "status": "draft",
            "source": "rule_mining",
            "source_ref": f"candidate:{row.id}",
            "confidence": float(row.confidence) if row.confidence is not None else 0.5,
            "notes": (row.evidence or {}).get("sample_commits", [])[:5] and "由历史快照挖掘生成",
        }, username)
        row.status = "accepted"
        row.accepted_rule_id = result["rule"]["id"]
        await self.db.commit()
        await self.db.refresh(row)
        return {"candidate": _candidate_dict(row), **result}

    async def reject(
        self,
        candidate_id: int,
    ) -> dict[str, Any]:
        row = await self.get_candidate(candidate_id)
        if row is None:
            raise ValueError("候选规则不存在")
        row.status = "rejected"
        await self.db.commit()
        await self.db.refresh(row)
        return _candidate_dict(row)
