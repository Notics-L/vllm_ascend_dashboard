"""组件维度的下载量与体积趋势查询。"""
from __future__ import annotations

from collections import defaultdict
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleasePackageDownloadHistory,
    ReleaseThirdPartyDependency,
)
from release_management.dependency_audit import normalize_package_name
from release_management.release_metric_service import refresh_download_history


def aggregate_download_periods(
    rows: list[tuple[Any, Any]],
    granularity: str,
) -> list[dict[str, Any]]:
    """把日级下载量聚合为月/年，并截取最近展示窗口。"""
    grouped: dict[str, int] = defaultdict(int)
    for stat_date, downloads in rows:
        period = (
            stat_date.strftime("%Y")
            if granularity == "year"
            else stat_date.strftime("%Y-%m")
        )
        grouped[period] += int(downloads or 0)
    items = [
        {"period": period, "downloads": total}
        for period, total in sorted(grouped.items())
    ]
    return items[-5:] if granularity == "year" else items[-24:]


async def get_package_trend(
    db: AsyncSession,
    *,
    component_name: str,
    granularity: str = "month",
    branch: str | None = None,
) -> dict[str, Any]:
    """返回单个组件的下载量周期趋势与体积变化。"""
    normalized = normalize_package_name(component_name)
    result: dict[str, Any] = {
        "package": normalized or component_name,
        "display_name": component_name,
        "granularity": granularity,
        "downloads": [],
        "sizes": [],
        "note": None,
    }
    if not normalized:
        result["note"] = "非 PyPI 组件，暂无下载量与体积统计"
        return result

    try:
        existing = (await db.execute(
            select(func.count())
            .select_from(ReleasePackageDownloadHistory)
            .where(ReleasePackageDownloadHistory.package_name == normalized)
        )).scalar_one()
        if not existing:
            await refresh_download_history(
                db, package_names=[normalized], limit=1
            )
    except Exception:  # noqa: BLE001 - 外网失败不阻塞趋势查询
        pass

    history_rows = (await db.execute(
        select(
            ReleasePackageDownloadHistory.stat_date,
            ReleasePackageDownloadHistory.downloads,
        )
        .where(ReleasePackageDownloadHistory.package_name == normalized)
        .order_by(ReleasePackageDownloadHistory.stat_date.asc())
    )).all()
    downloads = aggregate_download_periods(
        [(row[0], row[1]) for row in history_rows], granularity
    )

    names = {normalized, component_name}
    stmt = (
        select(
            ReleaseBuildRun.created_at_remote,
            ReleaseThirdPartyDependency.version,
            func.max(ReleaseThirdPartyDependency.size_bytes),
        )
        .join(
            ReleaseBuildRun,
            ReleaseBuildRun.id == ReleaseThirdPartyDependency.run_id,
        )
        .where(
            ReleaseThirdPartyDependency.name.in_(names),
            ReleaseThirdPartyDependency.size_bytes.is_not(None),
        )
    )
    if branch:
        stmt = stmt.where(ReleaseBuildRun.branch == branch)
    stmt = stmt.group_by(
        ReleaseBuildRun.id,
        ReleaseBuildRun.created_at_remote,
        ReleaseThirdPartyDependency.version,
    )
    size_rows = (await db.execute(
        stmt.order_by(ReleaseBuildRun.created_at_remote.desc()).limit(200)
    )).all()
    sizes: list[dict[str, Any]] = []
    for created_at, version, size in reversed(size_rows):
        if size is None:
            continue
        sizes.append({
            "date": created_at.isoformat() if created_at else "",
            "version": version,
            "size_bytes": int(size),
        })

    result["downloads"] = downloads
    result["sizes"] = sizes
    return result
