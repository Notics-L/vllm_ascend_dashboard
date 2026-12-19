"""运行期配套失败信号检测与持久化（P1-B）。"""
from __future__ import annotations

import hashlib
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseCompatFinding,
    ReleasePreflightResult,
    ReleaseRuntimeSignal,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
)
from release_management.attribution_service import extract_failure_signals

_PREDICTED_SEVERITIES = {"block", "warn"}


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def line_hash(signal_type: str, matched_line: str) -> str:
    payload = f"{signal_type}\n{(matched_line or '').strip()}"
    return hashlib.md5(payload.encode("utf-8")).hexdigest()


def _match_finding(
    component: str | None,
    findings: list[Any],
) -> Any | None:
    if not component:
        return None
    matches = [
        finding for finding in findings
        if str(_get(finding, "status") or "") in {"violation", "warning"}
        and component in {
            str(_get(finding, "left_component") or ""),
            str(_get(finding, "right_component") or ""),
        }
    ]
    if not matches:
        return None
    matches.sort(
        key=lambda finding: 0 if str(_get(finding, "severity")) == "block" else 1
    )
    return matches[0]


def prepare_records(
    signals: list[dict[str, Any]],
    findings: list[Any],
    preflight_id: int | None = None,
) -> list[dict[str, Any]]:
    """把原始日志信号转换为待落库记录（纯函数）。"""
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    for signal in signals:
        component = (signal.get("components") or [None])[0]
        finding = _match_finding(component, findings)
        severity = str(_get(finding, "severity") or "")
        digest = line_hash(str(signal.get("type") or ""), str(signal.get("line") or ""))
        if digest in seen:
            continue
        seen.add(digest)
        records.append({
            "signal_type": signal.get("type"),
            "component_name": component,
            "matched_line": (signal.get("line") or "")[:500],
            "line_hash": digest,
            "predicted": severity in _PREDICTED_SEVERITIES,
            "finding_id": _get(finding, "id"),
            "preflight_id": preflight_id,
        })
    return records


def summarize(records: list[dict[str, Any]]) -> dict[str, Any]:
    by_type: dict[str, int] = {}
    by_component: dict[str, int] = {}
    predicted = 0
    for record in records:
        signal_type = str(record.get("signal_type") or "unknown")
        by_type[signal_type] = by_type.get(signal_type, 0) + 1
        component = record.get("component_name")
        if component:
            by_component[component] = by_component.get(component, 0) + 1
        if record.get("predicted"):
            predicted += 1
    return {
        "total": len(records),
        "predicted": predicted,
        "by_type": by_type,
        "by_component": by_component,
    }


def _dict(row: ReleaseRuntimeSignal) -> dict[str, Any]:
    return {
        "id": row.id,
        "run_id": row.run_id,
        "snapshot_id": row.snapshot_id,
        "preflight_id": row.preflight_id,
        "finding_id": row.finding_id,
        "signal_type": row.signal_type,
        "component_name": row.component_name,
        "matched_line": row.matched_line,
        "line_hash": row.line_hash,
        "predicted": bool(row.predicted),
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


class RuntimeSignalService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def list_by_run(self, run_id: int) -> list[dict[str, Any]]:
        rows = (await self.db.execute(
            select(ReleaseRuntimeSignal)
            .where(ReleaseRuntimeSignal.run_id == run_id)
            .order_by(ReleaseRuntimeSignal.created_at, ReleaseRuntimeSignal.id)
        )).scalars().all()
        return [_dict(row) for row in rows]

    async def summary(self, run_id: int) -> dict[str, Any]:
        return summarize(await self.list_by_run(run_id))

    async def detect(
        self,
        run_id: int,
        log_texts: list[str],
    ) -> list[dict[str, Any]]:
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run or not run.commit_sha:
            return []
        text = "\n".join(item for item in log_texts if item)
        if not text:
            return []

        snapshots = (await self.db.execute(
            select(ReleaseSnapshot).where(
                ReleaseSnapshot.workflow_id == run.workflow_id,
                ReleaseSnapshot.commit_sha == run.commit_sha,
            )
        )).scalars().all()
        if not snapshots:
            return []
        snapshot = next(
            (item for item in snapshots if item.phase == "declared"),
            next((item for item in snapshots if item.phase == "observed"), snapshots[0]),
        )
        snapshot_ids = [item.id for item in snapshots]
        components = list((await self.db.execute(
            select(ReleaseSnapshotItem.component_name).where(
                ReleaseSnapshotItem.snapshot_id.in_(snapshot_ids)
            )
        )).scalars().all())
        findings = list((await self.db.execute(
            select(ReleaseCompatFinding).where(
                ReleaseCompatFinding.snapshot_id.in_(snapshot_ids)
            )
        )).scalars().all())
        preflight = (await self.db.execute(
            select(ReleasePreflightResult)
            .where(ReleasePreflightResult.run_id == run_id)
            .order_by(ReleasePreflightResult.id.desc())
            .limit(1)
        )).scalars().first()

        signals = extract_failure_signals(text, components)
        records = prepare_records(signals, findings, preflight.id if preflight else None)

        existing = {
            row.line_hash: row
            for row in (await self.db.execute(
                select(ReleaseRuntimeSignal).where(ReleaseRuntimeSignal.run_id == run_id)
            )).scalars().all()
        }
        for record in records:
            row = existing.get(record["line_hash"])
            if row is None:
                row = ReleaseRuntimeSignal(run_id=run_id, line_hash=record["line_hash"])
                self.db.add(row)
            row.snapshot_id = snapshot.id
            row.preflight_id = record.get("preflight_id")
            row.finding_id = record.get("finding_id")
            row.signal_type = record["signal_type"]
            row.component_name = record.get("component_name")
            row.matched_line = record.get("matched_line")
            row.predicted = bool(record.get("predicted"))
        await self.db.commit()
        return await self.list_by_run(run_id)
