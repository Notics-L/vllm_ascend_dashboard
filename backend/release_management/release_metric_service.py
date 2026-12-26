"""三方件体积 / 下载量采集与健康指标异常检测。"""
from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta, timezone
from statistics import median
from typing import Any

import httpx
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseAttributionFinding,
    ReleaseBuildRun,
    ReleasePackageDownloadHistory,
    ReleasePreflightResult,
    ReleaseThirdPartyDependency,
    ReleaseThirdPartyVersion,
)
from release_management.analyzer import normalized_run_durations

logger = logging.getLogger(__name__)

PYPI_JSON = "https://pypi.org/pypi"
PYPISTATS_RECENT = "https://pypistats.org/api/packages/{name}/recent"
PYPISTATS_OVERALL = "https://pypistats.org/api/packages/{name}/overall"
_TIMEOUT = httpx.Timeout(20.0, connect=8.0)

BASELINE_WINDOW = 20
BASELINE_MIN_SAMPLES = 5
IMAGE_RATIO = 0.2
DURATION_RATIO = 0.5
DEPENDENCY_RATIO = 0.3
_LOCAL_TZ = timezone(timedelta(hours=8))

METRIC_LABELS = {
    "image_size": "镜像体积",
    "duration": "构建时长",
    "dependency_size": "依赖总体积",
}


def _metric_config() -> dict[str, float | int]:
    from infrastructure.core.config import settings

    return {
        "window": max(1, int(getattr(
            settings, "RELEASE_METRIC_BASELINE_WINDOW", BASELINE_WINDOW
        ))),
        "min_samples": max(2, int(getattr(
            settings, "RELEASE_METRIC_BASELINE_MIN_SAMPLES", BASELINE_MIN_SAMPLES
        ))),
        "image_ratio": max(0.0, float(getattr(
            settings, "RELEASE_METRIC_IMAGE_RATIO", IMAGE_RATIO
        ))),
        "duration_ratio": max(0.0, float(getattr(
            settings, "RELEASE_METRIC_DURATION_RATIO", DURATION_RATIO
        ))),
        "dependency_ratio": max(0.0, float(getattr(
            settings, "RELEASE_METRIC_DEPENDENCY_RATIO", DEPENDENCY_RATIO
        ))),
    }


def _local_dt(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value
    return aware.astimezone(_LOCAL_TZ)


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


def robust_baseline(
    values: list[float | None],
    ratio: float,
    *,
    min_samples: int = BASELINE_MIN_SAMPLES,
) -> dict[str, float] | None:
    """计算中位数与 MAD 基线；样本不足返回 None。"""
    present = [float(value) for value in values if value is not None]
    if len(present) < min_samples:
        return None
    base = median(present)
    mad = median([abs(value - base) for value in present])
    return {
        "median": base,
        "mad": mad,
        "threshold": base * (1 + ratio),
        "samples": len(present),
    }


def _trailing_flags(
    runs: list[ReleaseBuildRun],
    values: list[float | None],
    ratio: float,
    *,
    window: int = BASELINE_WINDOW,
    min_samples: int = BASELINE_MIN_SAMPLES,
) -> list[dict[str, Any]]:
    """按时间顺序对每个点用此前若干成功构建计算滚动基线。"""
    history: list[float] = []
    points: list[dict[str, Any]] = []
    for run, value in zip(runs, values, strict=False):
        baseline = robust_baseline(
            history[-window:], ratio, min_samples=min_samples
        )
        anomaly = bool(
            baseline
            and str(run.status or "").lower() == "success"
            and value is not None
            and baseline["median"] > 0
            and value > baseline["threshold"]
        )
        points.append({
            "value": value,
            "anomaly": anomaly,
            "baseline": baseline,
        })
        if str(run.status or "").lower() == "success" and value is not None:
            history.append(float(value))
    return points


async def _dependency_totals(
    db: AsyncSession, run_ids: list[int]
) -> dict[int, int]:
    """按 (包名, 版本) 去重后的依赖体积合计，避免按 path 重复计数。"""
    if not run_ids:
        return {}
    rows = (await db.execute(
        select(
            ReleaseThirdPartyDependency.run_id,
            ReleaseThirdPartyDependency.name,
            ReleaseThirdPartyDependency.version,
            func.max(ReleaseThirdPartyDependency.size_bytes),
        )
        .where(
            ReleaseThirdPartyDependency.run_id.in_(run_ids),
            ReleaseThirdPartyDependency.size_bytes.is_not(None),
        )
        .group_by(
            ReleaseThirdPartyDependency.run_id,
            ReleaseThirdPartyDependency.name,
            ReleaseThirdPartyDependency.version,
        )
    )).all()
    totals: dict[int, int] = defaultdict(int)
    for run_id, _name, _version, size in rows:
        if size:
            totals[run_id] += int(size)
    return dict(totals)


def build_anomaly_index(
    runs: list[ReleaseBuildRun],
    dep_totals: dict[int, int],
    *,
    ratios: dict[str, float] | None = None,
    window: int = BASELINE_WINDOW,
    min_samples: int = BASELINE_MIN_SAMPLES,
) -> dict[int, list[str]]:
    """返回 run_id -> 异常指标列表，用于版本时间轴等只读展示。"""
    ratios = ratios or {}
    image_ratio = float(ratios.get("image_size", IMAGE_RATIO))
    duration_ratio = float(ratios.get("duration", DURATION_RATIO))
    dependency_ratio = float(ratios.get("dependency_size", DEPENDENCY_RATIO))
    metric_values = {
        "image_size": (
            [r.image_size_bytes for r in runs],
            image_ratio,
        ),
        "duration": (
            [
                normalized_run_durations(r)[2] or None
                for r in runs
            ],
            duration_ratio,
        ),
        "dependency_size": (
            [dep_totals.get(r.id) for r in runs],
            dependency_ratio,
        ),
    }
    result: dict[int, list[str]] = {}
    for metric, (values, ratio) in metric_values.items():
        points = _trailing_flags(
            runs, values, ratio, window=window, min_samples=min_samples
        )
        for run, point in zip(runs, points, strict=False):
            if point["anomaly"]:
                result.setdefault(run.id, []).append(metric)
    return result


async def metric_anomaly_map(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str | None = None,
    limit: int = 200,
) -> dict[int, list[str]]:
    """按工作流分支取最近成功构建，计算每个 run 的异常指标。"""
    stmt = select(ReleaseBuildRun).where(
        ReleaseBuildRun.workflow_id == workflow_id,
        ReleaseBuildRun.status == "success",
    )
    if branch:
        stmt = stmt.where(ReleaseBuildRun.branch == branch)
    runs = list((await db.execute(
        stmt.order_by(ReleaseBuildRun.created_at_remote.desc()).limit(limit)
    )).scalars().all())
    if not runs:
        return {}
    runs.reverse()
    dep_totals = await _dependency_totals(db, [r.id for r in runs])
    cfg = _metric_config()
    return build_anomaly_index(
        runs,
        dep_totals,
        ratios={
            "image_size": cfg["image_ratio"],
            "duration": cfg["duration_ratio"],
            "dependency_size": cfg["dependency_ratio"],
        },
        window=int(cfg["window"]),
        min_samples=int(cfg["min_samples"]),
    )


def select_stale_package_names(
    rows: list[tuple[str, Any]],
    cutoff: datetime,
    limit: int = 200,
) -> list[str]:
    """从 (包名, 最近刷新时间) 中选出需要刷新的包，从未刷新的优先。"""
    stale: list[tuple[bool, datetime, str]] = []
    for name, last in rows:
        if not name:
            continue
        if last is not None and getattr(last, "tzinfo", None) is None:
            last = last.replace(tzinfo=UTC)
        if last is None:
            stale.append((False, cutoff, name))
        elif last < cutoff:
            stale.append((True, last, name))
    stale.sort(key=lambda item: (item[0], item[1], item[2]))
    return [name for _, _, name in stale[:limit]]


async def _fetch_download_count(
    client: httpx.AsyncClient, name: str
) -> int | None:
    try:
        resp = await client.get(PYPISTATS_RECENT.format(name=name))
        if resp.status_code == 200:
            data = (resp.json() or {}).get("data") or {}
            value = data.get("last_month")
            return int(value) if value is not None else None
    except Exception as exc:  # noqa: BLE001
        logger.debug("pypistats refresh failed for %s: %s", name, exc)
    return None


async def refresh_download_counts(
    db: AsyncSession,
    *,
    stale_days: int = 7,
    limit: int = 200,
    concurrency: int = 4,
) -> dict[str, int]:
    """定时刷新包级下载量，写入所有引用该包名的依赖行。"""
    cutoff = datetime.now(UTC) - timedelta(days=stale_days)
    rows = (await db.execute(
        select(
            ReleaseThirdPartyDependency.name,
            func.max(ReleaseThirdPartyDependency.download_count_at),
        ).group_by(ReleaseThirdPartyDependency.name)
    )).all()
    names = select_stale_package_names(
        [(row[0], row[1]) for row in rows], cutoff, limit
    )
    if not names:
        return {"packages": 0, "updated_rows": 0, "failed": 0}

    sem = asyncio.Semaphore(concurrency)
    results: dict[str, int | None] = {}
    async with httpx.AsyncClient(
        timeout=_TIMEOUT,
        follow_redirects=True,
        headers={"User-Agent": "vllm-ascend-dashboard/metrics"},
    ) as client:
        async def worker(name: str) -> None:
            async with sem:
                results[name] = await _fetch_download_count(client, name)

        await asyncio.gather(*(worker(name) for name in names))

    now = datetime.now(UTC)
    updated_rows = 0
    for name, count in results.items():
        if count is None:
            continue
        result = await db.execute(
            update(ReleaseThirdPartyDependency)
            .where(ReleaseThirdPartyDependency.name == name)
            .values(download_count=count, download_count_at=now)
        )
        if result.rowcount and result.rowcount > 0:
            updated_rows += result.rowcount
    await db.commit()
    return {
        "packages": len(names),
        "updated_rows": updated_rows,
        "failed": sum(1 for count in results.values() if count is None),
    }


def select_size_targets(
    rows: list[tuple[str, str | None, int | None]],
    limit: int = 200,
) -> list[tuple[str, str | None]]:
    """按最近 run 优先选出仍缺体积数据的 (包名, 版本)。"""
    ordered = sorted(rows, key=lambda row: row[2] or 0, reverse=True)
    return [(name, version) for name, version, _ in ordered if name][:limit]


async def _fetch_package_size(
    client: httpx.AsyncClient, name: str, version: str | None
) -> int | None:
    try:
        if version:
            resp = await client.get(f"{PYPI_JSON}/{name}/{version}/json")
            if resp.status_code == 200:
                data = resp.json()
                size = _max_size(
                    data.get("urls")
                    or (data.get("releases") or {}).get(version)
                )
                if size is not None:
                    return size
        resp = await client.get(f"{PYPI_JSON}/{name}/json")
        if resp.status_code == 200:
            data = resp.json()
            latest = (data.get("info") or {}).get("version")
            return _max_size(
                (data.get("releases") or {}).get(latest) if latest else None
            )
    except Exception as exc:  # noqa: BLE001
        logger.debug("PyPI size refresh failed for %s %s: %s", name, version, exc)
    return None


async def refresh_dependency_sizes(
    db: AsyncSession,
    *,
    limit: int = 200,
    concurrency: int = 4,
) -> dict[str, int]:
    """为依赖树中缺失体积的包补全 PyPI release 大小。"""
    rows = (await db.execute(
        select(
            ReleaseThirdPartyDependency.name,
            ReleaseThirdPartyDependency.version,
            func.max(ReleaseThirdPartyDependency.run_id),
        )
        .where(ReleaseThirdPartyDependency.size_bytes.is_(None))
        .group_by(
            ReleaseThirdPartyDependency.name,
            ReleaseThirdPartyDependency.version,
        )
    )).all()
    targets = select_size_targets(
        [(row[0], row[1], row[2]) for row in rows], limit
    )
    if not targets:
        return {"packages": 0, "updated_rows": 0, "failed": 0}

    sem = asyncio.Semaphore(concurrency)
    results: dict[tuple[str, str | None], int | None] = {}
    async with httpx.AsyncClient(
        timeout=_TIMEOUT,
        follow_redirects=True,
        headers={"User-Agent": "vllm-ascend-dashboard/metrics"},
    ) as client:
        async def worker(name: str, version: str | None) -> None:
            async with sem:
                results[(name, version)] = await _fetch_package_size(
                    client, name, version
                )

        await asyncio.gather(*(worker(name, version) for name, version in targets))

    updated_rows = 0
    for (name, version), size in results.items():
        if size is None:
            continue
        result = await db.execute(
            update(ReleaseThirdPartyDependency)
            .where(
                ReleaseThirdPartyDependency.name == name,
                ReleaseThirdPartyDependency.version == version,
            )
            .values(size_bytes=size)
        )
        if result.rowcount and result.rowcount > 0:
            updated_rows += result.rowcount
    await db.commit()
    return {
        "packages": len(targets),
        "updated_rows": updated_rows,
        "failed": sum(1 for size in results.values() if size is None),
    }


async def _fetch_download_history(
    client: httpx.AsyncClient, name: str
) -> list[tuple[date, int]] | None:
    try:
        resp = await client.get(PYPISTATS_OVERALL.format(name=name))
        if resp.status_code != 200:
            return None
        data = (resp.json() or {}).get("data") or []
        rows = [
            row for row in data
            if isinstance(row, dict)
            and row.get("date") is not None
            and row.get("downloads") is not None
        ]
        if not rows:
            return []
        without_mirrors = [
            row for row in rows if row.get("category") == "without_mirrors"
        ]
        chosen = without_mirrors or rows
        parsed: list[tuple[date, int]] = []
        for row in chosen:
            try:
                stat_date = date.fromisoformat(str(row["date"])[:10])
                downloads = int(row["downloads"])
            except (TypeError, ValueError):
                continue
            parsed.append((stat_date, downloads))
        parsed.sort(key=lambda item: item[0])
        return parsed
    except Exception as exc:  # noqa: BLE001
        logger.debug("pypistats history failed for %s: %s", name, exc)
        return None


async def refresh_download_history(
    db: AsyncSession,
    package_names: list[str] | None = None,
    *,
    limit: int = 200,
    max_days: int = 400,
    concurrency: int = 4,
) -> dict[str, int]:
    """拉取 pypistats 日级下载量并写入历史表，供月度/年度趋势使用。"""
    if package_names is None:
        rows = (await db.execute(
            select(
                ReleaseThirdPartyDependency.name,
                func.max(ReleaseThirdPartyDependency.run_id),
            )
            .group_by(ReleaseThirdPartyDependency.name)
            .order_by(func.max(ReleaseThirdPartyDependency.run_id).desc())
            .limit(limit)
        )).all()
        names = [row[0] for row in rows if row[0]]
    else:
        names = [str(name) for name in package_names if name][:limit]
    if not names:
        return {"packages": 0, "rows": 0, "failed": 0}

    sem = asyncio.Semaphore(concurrency)
    results: dict[str, list[tuple[date, int]] | None] = {}
    async with httpx.AsyncClient(
        timeout=_TIMEOUT,
        follow_redirects=True,
        headers={"User-Agent": "vllm-ascend-dashboard/metrics"},
    ) as client:
        async def worker(name: str) -> None:
            async with sem:
                results[name] = await _fetch_download_history(client, name)

        await asyncio.gather(*(worker(name) for name in names))

    cutoff = date.today() - timedelta(days=max_days)
    now = datetime.now(UTC)
    history_rows = (await db.execute(
        select(ReleasePackageDownloadHistory).where(
            ReleasePackageDownloadHistory.package_name.in_(list(results.keys()))
        )
    )).scalars().all()
    existing = {
        (row.package_name, row.stat_date): row
        for row in history_rows
    }
    total_rows = 0
    success = 0
    failed = 0
    for name, series in results.items():
        if series is None:
            failed += 1
            continue
        kept = [(stat_date, downloads) for stat_date, downloads in series if stat_date >= cutoff]
        for stat_date, downloads in kept:
            row = existing.get((name, stat_date))
            if row is None:
                db.add(ReleasePackageDownloadHistory(
                    package_name=name,
                    stat_date=stat_date,
                    downloads=downloads,
                    collected_at=now,
                ))
            else:
                row.downloads = downloads
                row.collected_at = now
        total_rows += len(kept)
        success += 1
    await db.commit()
    return {"packages": success, "rows": total_rows, "failed": failed}


def _metric_finding(
    metric: str,
    *,
    run_id: int,
    actual: float,
    baseline: dict[str, float],
    ratio: float,
) -> dict[str, Any]:
    label = METRIC_LABELS.get(metric, metric)
    return {
        "rule_id": None,
        "rule_name": "metric-anomaly",
        "left_component": label,
        "right_component": None,
        "status": "warning",
        "severity": "warn",
        "confidence": 0.75,
        "message": (
            f"{label}异常：本次 {actual:.0f}，基线中位数 {baseline['median']:.0f}，"
            f"阈值 {baseline['threshold']:.0f}（样本 {int(baseline['samples'])}）"
        ),
        "evidence": {
            "kind": "metric_anomaly",
            "metric": metric,
            "run_id": run_id,
            "actual": actual,
            "baseline": baseline["median"],
            "mad": baseline["mad"],
            "threshold": baseline["threshold"],
            "samples": baseline["samples"],
            "ratio": ratio,
        },
    }


async def build_metric_findings(
    db: AsyncSession, run: ReleaseBuildRun | None
) -> list[dict[str, Any]]:
    """为单次成功构建生成体积 / 时长异常 finding，基线取同分支最近 20 次成功构建。"""
    if run is None or str(run.status or "").lower() != "success":
        return []
    cfg = _metric_config()

    stmt = select(ReleaseBuildRun).where(
        ReleaseBuildRun.workflow_id == run.workflow_id,
        ReleaseBuildRun.id != run.id,
        ReleaseBuildRun.status == "success",
    )
    if run.created_at_remote is not None:
        stmt = stmt.where(
            ReleaseBuildRun.created_at_remote < run.created_at_remote
        )
    else:
        stmt = stmt.where(ReleaseBuildRun.id < run.id)
    if run.branch:
        stmt = stmt.where(ReleaseBuildRun.branch == run.branch)
    prior_runs = (await db.execute(
        stmt.order_by(ReleaseBuildRun.created_at_remote.desc())
        .limit(int(cfg["window"]))
    )).scalars().all()

    findings: list[dict[str, Any]] = []
    if run.image_size_bytes:
        baseline = robust_baseline(
            [r.image_size_bytes for r in prior_runs],
            float(cfg["image_ratio"]),
            min_samples=int(cfg["min_samples"]),
        )
        if baseline and run.image_size_bytes > baseline["threshold"]:
            findings.append(_metric_finding(
                "image_size",
                run_id=run.id,
                actual=float(run.image_size_bytes),
                baseline=baseline,
                ratio=float(cfg["image_ratio"]),
            ))

    duration = normalized_run_durations(run)[2]
    if duration > 0:
        baseline = robust_baseline(
            [
                normalized_run_durations(r)[2]
                for r in prior_runs
                if normalized_run_durations(r)[2]
            ],
            float(cfg["duration_ratio"]),
            min_samples=int(cfg["min_samples"]),
        )
        if baseline and duration > baseline["threshold"]:
            findings.append(_metric_finding(
                "duration",
                run_id=run.id,
                actual=duration,
                baseline=baseline,
                ratio=float(cfg["duration_ratio"]),
            ))

    prior_ids = [r.id for r in prior_runs]
    totals = await _dependency_totals(db, prior_ids)
    current_total = (await _dependency_totals(db, [run.id])).get(run.id)
    if current_total:
        baseline = robust_baseline(
            [totals.get(r.id) for r in prior_runs],
            float(cfg["dependency_ratio"]),
            min_samples=int(cfg["min_samples"]),
        )
        if baseline and current_total > baseline["threshold"]:
            findings.append(_metric_finding(
                "dependency_size",
                run_id=run.id,
                actual=float(current_total),
                baseline=baseline,
                ratio=float(cfg["dependency_ratio"]),
            ))
    return findings


def build_status_series(runs: list[ReleaseBuildRun]) -> list[dict[str, Any]]:
    """按日期聚合成败/失败/其他构建数量。"""
    buckets: dict[str, dict[str, Any]] = {}
    for run in runs:
        created = _local_dt(run.created_at_remote)
        label = created.strftime("%m-%d") if created else f"#{run.github_run_id}"
        bucket = buckets.setdefault(label, {
            "date": label,
            "success": 0,
            "failure": 0,
            "other": 0,
            "total": 0,
            "run_ids": [],
        })
        status = str(run.status or "").lower()
        if status == "success":
            bucket["success"] += 1
        elif status in {"failure", "timed_out", "startup_failure"}:
            bucket["failure"] += 1
        else:
            bucket["other"] += 1
        bucket["total"] += 1
        bucket["run_ids"].append(run.id)
    return list(buckets.values())


def build_preflight_risk_series(
    preflights: list[ReleasePreflightResult],
) -> list[dict[str, Any]]:
    """按日期聚合预检次数与 finding 风险数量。"""
    buckets: dict[str, dict[str, Any]] = {}
    for row in preflights:
        created = _local_dt(row.created_at)
        label = created.strftime("%m-%d") if created else "unknown"
        bucket = buckets.setdefault(label, {
            "date": label,
            "preflights": 0,
            "pass": 0,
            "warn": 0,
            "block": 0,
            "block_findings": 0,
            "warn_findings": 0,
            "info_findings": 0,
        })
        status = str(row.status or "")
        if status in {"pass", "warn", "block"}:
            bucket[status] += 1
        bucket["preflights"] += 1
        bucket["block_findings"] += int(row.block_count or 0)
        bucket["warn_findings"] += int(row.warn_count or 0)
        bucket["info_findings"] += int(row.info_count or 0)
    return list(buckets.values())


def build_attribution_trend(
    rows: list[ReleaseAttributionFinding],
) -> list[dict[str, Any]]:
    """按日期聚合失败归因 verdict 数量。"""
    buckets: dict[str, dict[str, Any]] = {}
    for row in rows:
        created = _local_dt(row.generated_at or row.created_at)
        label = created.strftime("%m-%d") if created else "unknown"
        bucket = buckets.setdefault(label, {
            "date": label,
            "confirmed": 0,
            "likely": 0,
            "candidate": 0,
            "insufficient": 0,
            "other": 0,
            "total": 0,
            "sample_run_id": None,
            "_best_confidence": -1.0,
        })
        verdict = str(row.verdict or "unknown")
        if verdict in {"confirmed", "likely", "candidate", "insufficient"}:
            bucket[verdict] += 1
        else:
            bucket["other"] += 1
        bucket["total"] += 1
        confidence = float(getattr(row, "confidence", 0) or 0)
        if confidence > bucket["_best_confidence"]:
            bucket["_best_confidence"] = confidence
            bucket["sample_run_id"] = getattr(row, "run_id", None)
    for bucket in buckets.values():
        bucket.pop("_best_confidence", None)
    return list(buckets.values())


def build_event_breakdown(runs: list[ReleaseBuildRun]) -> list[dict[str, Any]]:
    """按触发事件聚合构建数量、成功率、平均耗时与镜像体积。"""
    buckets: dict[str, dict[str, Any]] = {}
    for run in runs:
        event = str(run.event or "unknown")
        entry = buckets.setdefault(event, {
            "event": event,
            "total": 0,
            "success": 0,
            "failure": 0,
            "durations": [],
            "images": [],
        })
        entry["total"] += 1
        status = str(run.status or "").lower()
        if status == "success":
            entry["success"] += 1
        elif status in {"failure", "timed_out", "startup_failure"}:
            entry["failure"] += 1
        duration = normalized_run_durations(run)[2]
        if duration > 0:
            entry["durations"].append(duration)
        if getattr(run, "image_size_bytes", None):
            entry["images"].append(float(run.image_size_bytes))
    result = []
    for entry in sorted(buckets.values(), key=lambda item: (-item["total"], item["event"])):
        durations = entry.pop("durations")
        images = entry.pop("images")
        entry["success_rate"] = (
            round(entry["success"] / entry["total"], 4) if entry["total"] else None
        )
        entry["avg_duration_seconds"] = (
            round(sum(durations) / len(durations), 1) if durations else None
        )
        entry["avg_image_size"] = (
            round(sum(images) / len(images), 1) if images else None
        )
        result.append(entry)
    return result


def build_component_size_change_top(
    dependency_rows: list[tuple[int, str | None, str | None, int | None]],
    ordered_run_ids: list[int],
    limit: int = 10,
) -> list[dict[str, Any]]:
    """统计组件依赖体积在连续构建中发生明显变化次数。"""
    by_run: dict[int, dict[str, tuple[str | None, int]]] = {}
    for run_id, name, version, size in dependency_rows:
        if not name or size is None:
            continue
        existing = by_run.setdefault(run_id, {}).get(name)
        if existing is None or size > existing[1]:
            by_run[run_id][name] = (version, int(size))
    state: dict[str, dict[str, Any]] = {}
    for run_id in ordered_run_ids:
        current = by_run.get(run_id)
        if not current:
            continue
        for name, (version, size) in current.items():
            entry = state.setdefault(name, {
                "component": name,
                "changes": 0,
                "latest_size_bytes": None,
                "latest_version": None,
                "_prev": None,
            })
            if entry["_prev"] is not None and entry["_prev"] > 0:
                ratio = abs(size - entry["_prev"]) / entry["_prev"]
                if ratio > 0.05:
                    entry["changes"] += 1
            entry["_prev"] = size
            entry["latest_size_bytes"] = size
            entry["latest_version"] = version
    result = []
    for entry in state.values():
        entry.pop("_prev", None)
        result.append(entry)
    result.sort(
        key=lambda item: (
            -item["changes"],
            -(item["latest_size_bytes"] or 0),
            item["component"],
        )
    )
    return result[:limit]


def build_component_change_top(
    version_rows: list[tuple[int, str | None, str | None]],
    ordered_run_ids: list[int],
    limit: int = 10,
) -> list[dict[str, Any]]:
    """统计每个组件在连续构建中出现版本变化的次数。"""
    by_run: dict[int, dict[str, set[str]]] = {}
    for run_id, component, version in version_rows:
        if not component:
            continue
        by_run.setdefault(run_id, {}).setdefault(component, set()).add(version or "")
    state: dict[str, dict[str, Any]] = {}
    for run_id in ordered_run_ids:
        current = by_run.get(run_id)
        if not current:
            continue
        for component, versions in current.items():
            entry = state.setdefault(component, {
                "component": component,
                "changes": 0,
                "distinct_versions": set(),
                "latest_version": "",
                "_prev": None,
            })
            if entry["_prev"] is not None and entry["_prev"] != versions:
                entry["changes"] += 1
            entry["_prev"] = set(versions)
            entry["distinct_versions"].update(versions)
            if versions:
                entry["latest_version"] = sorted(versions)[-1]
    result = [
        {
            "component": entry["component"],
            "changes": entry["changes"],
            "distinct_versions": len(entry["distinct_versions"]),
            "latest_version": entry["latest_version"],
        }
        for entry in state.values()
    ]
    result.sort(
        key=lambda item: (
            -item["changes"],
            -item["distinct_versions"],
            item["component"],
        )
    )
    return result[:limit]


async def metrics_trend(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str | None = None,
    days: int = 30,
    run_status: str | None = None,
    event: str | None = None,
    offset_days: int = 0,
) -> dict[str, Any]:
    """返回镜像体积 / 构建时长 / 依赖体积趋势及异常点。"""
    until = datetime.now(UTC) - timedelta(days=max(0, offset_days))
    since = until - timedelta(days=days)
    cfg = _metric_config()
    stmt = (
        select(ReleaseBuildRun)
        .where(
            ReleaseBuildRun.workflow_id == workflow_id,
            ReleaseBuildRun.created_at_remote >= since,
            ReleaseBuildRun.created_at_remote <= until,
        )
        .order_by(ReleaseBuildRun.created_at_remote.asc())
    )
    if branch:
        stmt = stmt.where(ReleaseBuildRun.branch == branch)
    if run_status:
        stmt = stmt.where(ReleaseBuildRun.status == run_status)
    if event:
        stmt = stmt.where(ReleaseBuildRun.event == event)
    runs = (await db.execute(stmt)).scalars().all()
    event_runs = runs
    if event:
        event_stmt = select(ReleaseBuildRun).where(
            ReleaseBuildRun.workflow_id == workflow_id,
            ReleaseBuildRun.created_at_remote >= since,
            ReleaseBuildRun.created_at_remote <= until,
        )
        if branch:
            event_stmt = event_stmt.where(ReleaseBuildRun.branch == branch)
        if run_status:
            event_stmt = event_stmt.where(ReleaseBuildRun.status == run_status)
        event_runs = (await db.execute(event_stmt)).scalars().all()
    preflight_stmt = (
        select(ReleasePreflightResult)
        .where(
            ReleasePreflightResult.workflow_id == workflow_id,
            ReleasePreflightResult.created_at >= since,
            ReleasePreflightResult.created_at <= until,
        )
        .order_by(ReleasePreflightResult.created_at.asc())
    )
    if branch:
        preflight_stmt = preflight_stmt.where(
            ReleasePreflightResult.branch == branch
        )
    preflights = (await db.execute(preflight_stmt)).scalars().all()
    preflight_status_by_commit: dict[str, str] = {}
    for row in preflights:
        if row.commit_sha:
            preflight_status_by_commit[row.commit_sha] = str(row.status or "")
    risk_rules: dict[str, dict[str, Any]] = {}
    risk_components: dict[str, dict[str, Any]] = {}
    risk_rule_daily: dict[str, dict[str, dict[str, int]]] = {}
    risk_component_daily: dict[str, dict[str, dict[str, int]]] = {}
    for row in preflights[-300:]:
        report = row.report or {}
        local_created = _local_dt(row.created_at)
        day_label = local_created.strftime("%m-%d") if local_created else "unknown"
        for finding in report.get("findings") or []:
            if not isinstance(finding, dict):
                continue
            severity = str(finding.get("severity") or "")
            if severity not in {"block", "warn"} or finding.get("status") == "pass":
                continue
            rule_name = str(
                finding.get("rule_name")
                or (
                    f"规则#{finding.get('rule_id')}"
                    if finding.get("rule_id") else "未知规则"
                )
            )
            component = str(
                finding.get("left_component")
                or finding.get("right_component")
                or "未知组件"
            )
            for store, name in (
                (risk_rules, rule_name),
                (risk_components, component),
            ):
                entry = store.setdefault(name, {
                    "name": name, "block": 0, "warn": 0, "total": 0,
                })
                entry[severity] += 1
                entry["total"] += 1
                daily_store = (
                    risk_rule_daily if store is risk_rules else risk_component_daily
                )
                day_entry = daily_store.setdefault(name, {}).setdefault(
                    day_label, {"block": 0, "warn": 0}
                )
                day_entry[severity] += 1
    risk_top_rules = sorted(
        risk_rules.values(), key=lambda item: (-item["total"], item["name"])
    )[:10]
    risk_top_components = sorted(
        risk_components.values(), key=lambda item: (-item["total"], item["name"])
    )[:10]

    def _dimension_series(
        daily: dict[str, dict[str, dict[str, int]]],
        top_items: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        result = []
        for item in top_items:
            points = daily.get(item["name"], {})
            result.append({
                "name": item["name"],
                "points": [
                    {
                        "date": day,
                        "block": counts["block"],
                        "warn": counts["warn"],
                    }
                    for day, counts in sorted(points.items())
                ],
            })
        return result

    risk_trend_rules = _dimension_series(risk_rule_daily, risk_top_rules)
    risk_trend_components = _dimension_series(
        risk_component_daily, risk_top_components
    )
    run_ids = [r.id for r in runs]
    attribution_rows = []
    if run_ids:
        attribution_rows = list((await db.execute(
            select(ReleaseAttributionFinding).where(
                ReleaseAttributionFinding.run_id.in_(run_ids)
            )
        )).scalars().all())
    verdict_counts: dict[str, int] = defaultdict(int)
    attribution_components: dict[str, dict[str, Any]] = {}
    verdict_sample: dict[str, tuple[float, int]] = {}
    for row in attribution_rows:
        verdict = str(row.verdict or "unknown")
        verdict_counts[verdict] += 1
        component = str(row.component_name or "unknown")
        confidence = float(row.confidence or 0)
        current = verdict_sample.get(verdict)
        if current is None or confidence > current[0]:
            verdict_sample[verdict] = (confidence, int(row.run_id or 0))
        entry = attribution_components.setdefault(component, {
            "component": component,
            "count": 0,
            "max_confidence": 0.0,
            "sample_run_id": int(row.run_id or 0),
        })
        entry["count"] += 1
        if confidence > entry["max_confidence"]:
            entry["max_confidence"] = confidence
            entry["sample_run_id"] = int(row.run_id or 0)
    attribution_summary = {
        "total": len(attribution_rows),
        "by_verdict": [
            {
                "verdict": verdict,
                "count": count,
                "sample_run_id": verdict_sample.get(verdict, (0, 0))[1],
            }
            for verdict, count in sorted(
                verdict_counts.items(), key=lambda item: (-item[1], item[0])
            )
        ],
        "top_components": sorted(
            attribution_components.values(),
            key=lambda item: (-item["count"], -item["max_confidence"], item["component"]),
        )[:10],
    }
    attribution_trend = build_attribution_trend(attribution_rows)
    component_change_top: list[dict[str, Any]] = []
    component_size_change_top: list[dict[str, Any]] = []
    if run_ids:
        version_rows = (await db.execute(
            select(
                ReleaseThirdPartyVersion.run_id,
                ReleaseThirdPartyVersion.component_name,
                ReleaseThirdPartyVersion.component_version,
            ).where(ReleaseThirdPartyVersion.run_id.in_(run_ids))
        )).all()
        component_change_top = build_component_change_top(
            [(row[0], row[1], row[2]) for row in version_rows],
            run_ids,
        )
        dep_size_rows = (await db.execute(
            select(
                ReleaseThirdPartyDependency.run_id,
                ReleaseThirdPartyDependency.name,
                ReleaseThirdPartyDependency.version,
                ReleaseThirdPartyDependency.size_bytes,
            ).where(
                ReleaseThirdPartyDependency.run_id.in_(run_ids),
                ReleaseThirdPartyDependency.size_bytes.is_not(None),
            )
        )).all()
        component_size_change_top = build_component_size_change_top(
            [(row[0], row[1], row[2], row[3]) for row in dep_size_rows],
            run_ids,
        )
    dep_totals = await _dependency_totals(db, run_ids)
    combined_risk_runs: list[dict[str, Any]] = []
    if run_ids:
        anomaly_index = build_anomaly_index(
            runs,
            dep_totals,
            ratios={
                "image_size": float(cfg["image_ratio"]),
                "duration": float(cfg["duration_ratio"]),
                "dependency_size": float(cfg["dependency_ratio"]),
            },
            window=int(cfg["window"]),
            min_samples=int(cfg["min_samples"]),
        )
        for run in reversed(runs):
            metrics = anomaly_index.get(run.id)
            if not metrics:
                continue
            if preflight_status_by_commit.get(run.commit_sha or "") != "block":
                continue
            local = _local_dt(run.created_at_remote)
            combined_risk_runs.append({
                "run_id": run.id,
                "github_run_id": run.github_run_id,
                "date": local.strftime("%m-%d %H:%M") if local else f"#{run.github_run_id}",
                "anomaly_metrics": metrics,
                "preflight_status": "block",
            })
    top_dependencies: list[dict[str, Any]] = []
    top_downloads: list[dict[str, Any]] = []
    latest_run = None
    if run_ids:
        dep_run_ids = set((await db.execute(
            select(ReleaseThirdPartyDependency.run_id)
            .where(ReleaseThirdPartyDependency.run_id.in_(run_ids))
            .distinct()
        )).scalars().all())
        latest_run = next(
            (run for run in reversed(runs) if run.id in dep_run_ids), None
        )
    if latest_run is not None:
        rows = (await db.execute(
            select(
                ReleaseThirdPartyDependency.name,
                ReleaseThirdPartyDependency.version,
                func.max(ReleaseThirdPartyDependency.size_bytes).label("size_bytes"),
            )
            .where(
                ReleaseThirdPartyDependency.run_id == latest_run.id,
                ReleaseThirdPartyDependency.size_bytes.is_not(None),
            )
            .group_by(
                ReleaseThirdPartyDependency.name,
                ReleaseThirdPartyDependency.version,
            )
            .order_by(func.max(ReleaseThirdPartyDependency.size_bytes).desc())
            .limit(10)
        )).all()
        top_dependencies = [
            {
                "name": row[0],
                "version": row[1],
                "size_bytes": int(row[2]) if row[2] else None,
            }
            for row in rows
        ]
        download_rows = (await db.execute(
            select(
                ReleaseThirdPartyDependency.name,
                ReleaseThirdPartyDependency.version,
                func.max(ReleaseThirdPartyDependency.download_count).label("download_count"),
            )
            .where(
                ReleaseThirdPartyDependency.run_id == latest_run.id,
                ReleaseThirdPartyDependency.download_count.is_not(None),
            )
            .group_by(
                ReleaseThirdPartyDependency.name,
                ReleaseThirdPartyDependency.version,
            )
            .order_by(func.max(ReleaseThirdPartyDependency.download_count).desc())
            .limit(10)
        )).all()
        top_downloads = [
            {
                "name": row[0],
                "version": row[1],
                "download_count": int(row[2]) if row[2] else None,
            }
            for row in download_rows
        ]

    def _label(run: ReleaseBuildRun) -> str:
        local = _local_dt(run.created_at_remote)
        return local.strftime("%m-%d %H:%M") if local else f"#{run.github_run_id}"

    duration_values = [
        normalized_run_durations(r)[2] or None for r in runs
    ]
    image_values = [r.image_size_bytes for r in runs]
    dep_values = [dep_totals.get(r.id) for r in runs]

    anomalies: list[dict[str, Any]] = []

    def series(values, ratio, metric) -> list[dict[str, Any]]:
        points = _trailing_flags(
            runs,
            values,
            ratio,
            window=int(cfg["window"]),
            min_samples=int(cfg["min_samples"]),
        )
        out = []
        for run, value, point in zip(runs, values, points, strict=False):
            base = point["baseline"]
            out.append({
                "date": _label(run),
                "run_id": run.id,
                "github_run_id": run.github_run_id,
                "value": value,
                "anomaly": point["anomaly"],
                "baseline": base["median"] if base else None,
                "threshold": base["threshold"] if base else None,
            })
            if point["anomaly"] and base:
                anomalies.append({
                    "run_id": run.id,
                    "github_run_id": run.github_run_id,
                    "date": _label(run),
                    "metric": metric,
                    "actual": value,
                    "baseline": base["median"],
                    "mad": base["mad"],
                    "threshold": base["threshold"],
                    "samples": base["samples"],
                })
        return out

    duration_series = series(
        duration_values, float(cfg["duration_ratio"]), "duration"
    )
    for point, run in zip(duration_series, runs, strict=False):
        wait, exec_duration, _ = normalized_run_durations(run)
        point["wait"] = wait or None
        point["exec"] = exec_duration or None

    success_runs = sum(
        1 for run in runs if str(run.status or "").lower() == "success"
    )
    failure_runs = sum(
        1 for run in runs
        if str(run.status or "").lower()
        in {"failure", "timed_out", "startup_failure"}
    )
    successful_durations = [
        normalized_run_durations(run)[2]
        for run in runs
        if str(run.status or "").lower() == "success"
        and normalized_run_durations(run)[2]
    ]
    latest_image = next(
        (run.image_size_bytes for run in reversed(runs) if run.image_size_bytes),
        None,
    )
    latest_duration = next(
        (
            normalized_run_durations(run)[2]
            for run in reversed(runs)
            if normalized_run_durations(run)[2]
        ),
        None,
    )
    latest_preflight_status = next(
        (str(row.status) for row in reversed(preflights) if row.status),
        None,
    )
    summary = {
        "total_runs": len(runs),
        "success_runs": success_runs,
        "failure_runs": failure_runs,
        "success_rate": (
            round(success_runs / len(runs), 4) if runs else None
        ),
        "avg_duration_seconds": (
            round(sum(successful_durations) / len(successful_durations), 1)
            if successful_durations else None
        ),
        "latest_image_size": latest_image,
        "latest_duration_seconds": latest_duration,
        "preflights": len(preflights),
        "preflight_block": sum(int(row.block_count or 0) for row in preflights),
        "preflight_warn": sum(int(row.warn_count or 0) for row in preflights),
        "latest_preflight_status": latest_preflight_status,
        "duration_inconsistent_runs": sum(
            1 for run in runs
            if float(run.wall_duration or 0) > 0
            and abs(
                float(run.wall_duration or 0)
                - (
                    float(run.wait_duration or 0)
                    + float(run.exec_duration or 0)
                )
            ) > 2
        ),
    }
    try:
        from release_management.release_config_store import get_last_repair_result

        summary["last_duration_repair"] = await get_last_repair_result(db)
    except Exception:  # noqa: BLE001
        summary["last_duration_repair"] = None

    return {
        "workflow_id": workflow_id,
        "branch": branch,
        "days": days,
        "image_size": series(
            image_values, float(cfg["image_ratio"]), "image_size"
        ),
        "duration": duration_series,
        "dependency_size": series(
            dep_values, float(cfg["dependency_ratio"]), "dependency_size"
        ),
        "top_dependencies": top_dependencies,
        "top_downloads": top_downloads,
        "build_status": build_status_series(runs),
        "preflight_trend": build_preflight_risk_series(preflights),
        "summary": summary,
        "risk_top_rules": risk_top_rules,
        "risk_top_components": risk_top_components,
        "risk_trend_rules": risk_trend_rules,
        "risk_trend_components": risk_trend_components,
        "attribution_summary": attribution_summary,
        "attribution_trend": attribution_trend,
        "component_change_top": component_change_top,
        "component_size_change_top": component_size_change_top,
        "event_breakdown": build_event_breakdown(event_runs),
        "combined_risk_runs": combined_risk_runs,
        "anomalies": anomalies,
    }
