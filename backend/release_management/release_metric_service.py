"""三方件体积 / 下载量采集与健康指标异常检测。"""
from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from statistics import median
from typing import Any

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseThirdPartyDependency,
)

logger = logging.getLogger(__name__)

PYPI_JSON = "https://pypi.org/pypi"
PYPISTATS_RECENT = "https://pypistats.org/api/packages/{name}/recent"
_TIMEOUT = httpx.Timeout(20.0, connect=8.0)


def _max_size(files: list[dict[str, Any]] | None) -> int | None:
    sizes = [
        f.get("size")
        for f in (files or [])
        if isinstance(f.get("size"), int) and f.get("size") > 0
    ]
    return max(sizes) if sizes else None


async def _fetch_metrics(
    client: httpx.AsyncClient, name: str, version: str | None
) -> tuple[int | None, int | None]:
    size_bytes: int | None = None
    downloads: int | None = None

    try:
        if version:
            resp = await client.get(f"{PYPI_JSON}/{name}/{version}/json")
            if resp.status_code == 200:
                data = resp.json()
                size_bytes = _max_size(
                    data.get("urls")
                    or (data.get("releases") or {}).get(version)
                )
        if size_bytes is None:
            resp = await client.get(f"{PYPI_JSON}/{name}/json")
            if resp.status_code == 200:
                data = resp.json()
                ver = (data.get("info") or {}).get("version")
                size_bytes = _max_size(
                    (data.get("releases") or {}).get(ver)
                    if ver else None
                )
    except Exception as exc:  # noqa: BLE001
        logger.debug("PyPI metrics failed for %s: %s", name, exc)

    try:
        resp = await client.get(PYPISTATS_RECENT.format(name=name))
        if resp.status_code == 200:
            data = (resp.json() or {}).get("data") or {}
            downloads = data.get("last_month")
    except Exception as exc:  # noqa: BLE001
        logger.debug("pypistats failed for %s: %s", name, exc)

    return size_bytes, downloads


async def enrich_run_metrics(
    db: AsyncSession, run_id: int, *, concurrency: int = 6
) -> dict[str, int]:
    """为某次执行的依赖树补全体积与下载量（幂等，可重复调用）。"""
    rows = (await db.execute(
        select(ReleaseThirdPartyDependency).where(
            ReleaseThirdPartyDependency.run_id == run_id
        )
    )).scalars().all()
    if not rows:
        return {"updated": 0, "total": 0}

    keys: dict[tuple[str, str], list[ReleaseThirdPartyDependency]] = {}
    for row in rows:
        keys.setdefault((row.name, row.version or ""), []).append(row)

    sem = asyncio.Semaphore(concurrency)
    results: dict[tuple[str, str], tuple[int | None, int | None]] = {}
    async with httpx.AsyncClient(
        timeout=_TIMEOUT,
        follow_redirects=True,
        headers={"User-Agent": "vllm-ascend-dashboard/metrics"},
    ) as client:
        async def worker(key: tuple[str, str]) -> None:
            async with sem:
                results[key] = await _fetch_metrics(client, key[0], key[1] or None)

        await asyncio.gather(*(worker(k) for k in keys))

    now = datetime.now(UTC)
    updated = 0
    for key, group in keys.items():
        size_bytes, downloads = results.get(key, (None, None))
        for row in group:
            if size_bytes is not None:
                row.size_bytes = size_bytes
            if downloads is not None:
                row.download_count = downloads
                row.download_count_at = now
            updated += 1
    await db.commit()
    return {"updated": updated, "total": len(rows)}


def _anomaly_flags(values: list[float | None], ratio: float) -> tuple[list[bool], float | None]:
    present = sorted(v for v in values if v is not None)
    if len(present) < 5:
        return [False] * len(values), None
    base = median(present)
    threshold = base * (1 + ratio)
    return [
        v is not None and v > threshold and base > 0
        for v in values
    ], base


async def metrics_trend(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str | None = None,
    days: int = 30,
) -> dict[str, Any]:
    """返回镜像体积 / 构建时长 / 依赖体积趋势及异常点。"""
    since = datetime.now(UTC) - timedelta(days=days)
    stmt = (
        select(ReleaseBuildRun)
        .where(
            ReleaseBuildRun.workflow_id == workflow_id,
            ReleaseBuildRun.created_at_remote >= since,
        )
        .order_by(ReleaseBuildRun.created_at_remote.asc())
    )
    if branch:
        stmt = stmt.where(ReleaseBuildRun.branch == branch)
    runs = (await db.execute(stmt)).scalars().all()
    run_ids = [r.id for r in runs]

    dep_totals: dict[int, int] = {}
    if run_ids:
        rows = (await db.execute(
            select(
                ReleaseThirdPartyDependency.run_id,
                func.sum(ReleaseThirdPartyDependency.size_bytes),
            )
            .where(
                ReleaseThirdPartyDependency.run_id.in_(run_ids),
                ReleaseThirdPartyDependency.size_bytes.is_not(None),
            )
            .group_by(ReleaseThirdPartyDependency.run_id)
        )).all()
        dep_totals = {row[0]: int(row[1]) for row in rows if row[1]}

    def _label(run: ReleaseBuildRun) -> str:
        return run.created_at_remote.strftime("%m-%d %H:%M") if run.created_at_remote else f"#{run.github_run_id}"

    duration_values = [
        (r.wall_duration or r.exec_duration) for r in runs
    ]
    image_values = [r.image_size_bytes for r in runs]
    dep_values = [dep_totals.get(r.id) for r in runs]

    duration_flags, duration_base = _anomaly_flags(duration_values, 1.5)
    image_flags, image_base = _anomaly_flags(image_values, 0.2)
    dep_flags, dep_base = _anomaly_flags(dep_values, 0.3)

    anomalies: list[dict[str, Any]] = []

    def series(values, flags, base, unit) -> list[dict[str, Any]]:
        out = []
        for run, value, flag in zip(runs, values, flags, strict=False):
            out.append({
                "date": _label(run),
                "run_id": run.id,
                "github_run_id": run.github_run_id,
                "value": value,
                "anomaly": flag,
            })
            if flag:
                anomalies.append({
                    "run_id": run.id,
                    "github_run_id": run.github_run_id,
                    "date": _label(run),
                    "metric": unit,
                    "actual": value,
                    "baseline": base,
                })
        return out

    return {
        "workflow_id": workflow_id,
        "branch": branch,
        "days": days,
        "image_size": series(image_values, image_flags, image_base, "image_size"),
        "duration": series(duration_values, duration_flags, duration_base, "duration"),
        "dependency_size": series(dep_values, dep_flags, dep_base, "dependency_size"),
        "anomalies": anomalies,
    }
