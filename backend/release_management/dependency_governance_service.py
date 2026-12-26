"""依赖治理视图：版本矩阵、声明基线、升级建议与例外清单。"""
from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from html import escape
from io import BytesIO
from pathlib import Path
from typing import Any

from packaging.version import InvalidVersion, Version
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleasePreflightResult,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseSnapshotItemSource,
    ReleaseThirdPartyBaseline,
    ReleaseThirdPartyDependency,
    ReleaseWorkflow,
)
from release_management.baseline_approval_store import list_approval_requests
from release_management.baseline_history_store import list_baseline_history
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
    preflight_stmt = select(ReleasePreflightResult).where(
        ReleasePreflightResult.workflow_id == workflow_id
    )
    if branch:
        preflight_stmt = preflight_stmt.where(
            ReleasePreflightResult.branch == branch
        )
    latest_preflight = (await db.execute(
        preflight_stmt.order_by(ReleasePreflightResult.created_at.desc()).limit(1)
    )).scalar_one_or_none()
    report_findings = (
        (latest_preflight.report or {}).get("findings") or []
        if latest_preflight else []
    )
    compact_findings: list[dict[str, Any]] = []
    findings_by_component: dict[str, list[dict[str, Any]]] = {}
    python_version_findings: list[dict[str, Any]] = []
    for finding in report_findings:
        if not isinstance(finding, dict):
            continue
        compact = {
            "rule_name": finding.get("rule_name"),
            "severity": finding.get("severity"),
            "status": finding.get("status"),
            "message": finding.get("message"),
            "left_component": finding.get("left_component"),
            "right_component": finding.get("right_component"),
            "confidence": finding.get("confidence"),
            "evidence": finding.get("evidence"),
        }
        compact_findings.append(compact)
        if compact["rule_name"] == "python-version-mismatch":
            python_version_findings.append(compact)
        for component in (
            finding.get("left_component"),
            finding.get("right_component"),
        ):
            if component:
                findings_by_component.setdefault(
                    str(component).lower(), []
                ).append(compact)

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
            "related_findings": (
                python_version_findings
                if name.lower() == "python"
                else findings_by_component.get(name.lower(), [])
            ),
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
                "related_findings": findings_by_component.get(name.lower(), []),
            })

    exemptions = await list_exemptions(db, include_expired=True)
    baseline_history = await list_baseline_history(db, limit=50)
    pending_approvals = await list_approval_requests(
        db, status="pending", limit=50
    )
    return {
        "workflow_id": workflow_id,
        "branch": branch,
        "days": days,
        "matrix": matrix,
        "upgrade_candidates": upgrade_candidates,
        "exemptions": exemptions,
        "baseline_history": baseline_history,
        "pending_baseline_approvals": pending_approvals,
        "latest_preflight": (
            {
                "id": latest_preflight.id,
                "status": latest_preflight.status,
                "commit_sha": latest_preflight.commit_sha,
                "created_at": latest_preflight.created_at.isoformat()
                if latest_preflight.created_at else None,
                "findings_count": len(compact_findings),
            }
            if latest_preflight else None
        ),
        "python_version_findings": python_version_findings,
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


async def backfill_python_constraints(
    db: AsyncSession,
    *,
    workflow_id: int | None = None,
    days: int = 90,
    limit: int = 100,
) -> dict[str, Any]:
    """为历史声明快照补充 pyproject/build.sh Python 约束并重算预检。"""
    from infrastructure.clients.github_client import GitHubClient
    from infrastructure.core.github_credentials import global_github_configured
    from release_management.collector import select_dependency_files
    from release_management.dependency_parser import (
        extract_python_version_constraints,
    )
    from release_management.preflight_service import PreflightService

    if not global_github_configured():
        return {
            "candidates": 0,
            "updated": 0,
            "recomputed": 0,
            "skipped": 0,
            "failed": 0,
            "error": "未配置 GitHub 凭证",
        }
    since = datetime.now(UTC) - timedelta(days=max(1, days))
    stmt = select(ReleaseSnapshot).where(
        ReleaseSnapshot.phase == "declared",
        ReleaseSnapshot.generated_at >= since,
    )
    if workflow_id is not None:
        stmt = stmt.where(ReleaseSnapshot.workflow_id == workflow_id)
    snapshots = list((await db.execute(
        stmt.order_by(ReleaseSnapshot.generated_at.desc()).limit(limit)
    )).scalars().all())
    clients: dict[tuple[str, str], GitHubClient] = {}
    updated_snapshots: list[ReleaseSnapshot] = []
    skipped = 0
    failed = 0
    try:
        for snapshot in snapshots:
            env = snapshot.env_context if isinstance(snapshot.env_context, dict) else {}
            if env.get("python_constraints"):
                skipped += 1
                continue
            workflow = await db.get(ReleaseWorkflow, snapshot.workflow_id)
            if not workflow or not workflow.repo_owner or not workflow.repo_name:
                skipped += 1
                continue
            key = (workflow.repo_owner, workflow.repo_name)
            client = clients.get(key)
            if client is None:
                client = GitHubClient(owner=key[0], repo=key[1])
                clients[key] = client
            try:
                paths = await client.list_repository_tree(snapshot.commit_sha)
                target_paths = [
                    path for path in paths
                    if select_dependency_files([path])
                ]
                files: dict[str, str] = {}
                for path in target_paths[:10]:
                    files[path] = await client.get_repository_file_content(
                        path, snapshot.commit_sha
                    )
                constraints = extract_python_version_constraints(files)
            except Exception:  # noqa: BLE001
                failed += 1
                continue
            if not constraints:
                skipped += 1
                continue
            new_env = dict(env)
            new_env["python_constraints"] = constraints
            snapshot.env_context = new_env
            snapshot.updated_at = datetime.now(UTC)
            updated_snapshots.append(snapshot)
        await db.commit()
    finally:
        for client in clients.values():
            await client.close()

    recomputed = 0
    for snapshot in updated_snapshots:
        try:
            result = await PreflightService(db).preflight_by_commit(
                workflow_id=snapshot.workflow_id,
                commit_sha=snapshot.commit_sha,
                created_by="backfill:python-constraints",
            )
            if result:
                recomputed += 1
        except Exception:  # noqa: BLE001
            failed += 1
    return {
        "candidates": len(snapshots),
        "updated": len(updated_snapshots),
        "recomputed": recomputed,
        "skipped": skipped,
        "failed": failed,
        "error": None,
    }


def _governance_export_tables(
    data: dict[str, Any],
) -> dict[str, list[list[Any]]]:
    matrix_rows: list[list[Any]] = [
        ["组件", "状态", "解析版本", "声明约束", "基线最低", "基线最高", "允许版本", "关联 finding", "说明"],
    ]
    for row in data.get("matrix", []):
        matrix_rows.append([
            row.get("component_name"),
            row.get("status"),
            "; ".join(row.get("resolved_versions") or []),
            " | ".join(
                f"{item.get('version_constraint') or item.get('public_version') or item.get('raw_version') or ''} "
                f"({','.join(item.get('source_files') or [])})"
                for item in (row.get("declared_constraints") or [])
            ),
            row.get("min_version") or "",
            row.get("max_version") or "",
            "; ".join(row.get("approved_versions") or []),
            " | ".join(
                f"{item.get('rule_name') or ''}: {item.get('message') or ''}"
                for item in (row.get("related_findings") or [])
            ),
            "；".join(row.get("reasons") or []) or row.get("notes") or "",
        ])
    upgrade_rows: list[list[Any]] = [
        ["组件", "当前版本", "基线最低", "基线最高", "允许版本", "原因", "建议", "关联 finding"],
    ]
    for row in data.get("upgrade_candidates", []):
        upgrade_rows.append([
            row.get("component_name"),
            "; ".join(row.get("current_versions") or []),
            row.get("min_version") or "",
            row.get("max_version") or "",
            "; ".join(row.get("approved_versions") or []),
            row.get("reason") or "",
            row.get("suggested_action") or "",
            " | ".join(
                f"{item.get('rule_name') or ''}: {item.get('message') or ''}"
                for item in (row.get("related_findings") or [])
            ),
        ])
    python_rows: list[list[Any]] = [["规则", "级别", "消息"]]
    for row in data.get("python_version_findings", []):
        python_rows.append([
            row.get("rule_name"), row.get("severity"), row.get("message"),
        ])
    history_rows: list[list[Any]] = [["时间", "组件", "操作人", "变更字段", "变更后"]]
    for row in data.get("baseline_history", []):
        after = row.get("after") or {}
        history_rows.append([
            row.get("changed_at"),
            row.get("component_name"),
            row.get("changed_by"),
            ", ".join(row.get("changed_fields") or []),
            f"版本:{';'.join(after.get('approved_versions') or [])} "
            f"范围:{after.get('min_version') or '—'}~{after.get('max_version') or '—'} "
            f"启用:{'是' if after.get('is_active') else '否'}",
        ])
    exemption_rows: list[list[Any]] = [["状态", "范围", "作用域值", "规则", "原因", "审批人", "到期"]]
    for row in data.get("exemptions", []):
        exemption_rows.append([
            "生效中" if row.get("active") else "已过期",
            row.get("scope_type"),
            row.get("scope_value"),
            row.get("rule") or "整条",
            row.get("reason"),
            row.get("approved_by"),
            row.get("expires_at"),
        ])
    summary_rows = [
        ["项目", "值"],
        ["工作流", data.get("workflow_id")],
        ["分支", data.get("branch") or "全部"],
        ["组件矩阵数", len(data.get("matrix", []))],
        ["升级候选数", len(data.get("upgrade_candidates", []))],
        ["生效豁免数", sum(1 for item in data.get("exemptions", []) if item.get("active"))],
        ["最近预检状态", (data.get("latest_preflight") or {}).get("status") or "—"],
    ]
    return {
        "摘要": summary_rows,
        "版本矩阵": matrix_rows,
        "升级候选": upgrade_rows,
        "Python校验": python_rows,
        "基线变更记录": history_rows,
        "门禁例外": exemption_rows,
    }


def build_governance_excel(data: dict[str, Any]) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill

    workbook = Workbook()
    workbook.remove(workbook.active)
    header_fill = PatternFill("solid", fgColor="0B2A4A")
    header_font = Font(color="FFFFFF", bold=True)
    for sheet_name, rows in _governance_export_tables(data).items():
        sheet = workbook.create_sheet(sheet_name)
        for row in rows:
            sheet.append(row)
        if rows:
            for cell in sheet[1]:
                cell.fill = header_fill
                cell.font = header_font
            for column in sheet.columns:
                width = min(
                    max(len(str(cell.value or "")) for cell in column) + 2, 60
                )
                sheet.column_dimensions[column[0].column_letter].width = width
    buffer = BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def build_governance_pdf(data: dict[str, Any]) -> bytes:
    from weasyprint import HTML

    tables = _governance_export_tables(data)
    parts = [
        "<html><head><meta charset='utf-8'/><style>"
        "body{font-family:'Microsoft YaHei',sans-serif;font-size:11px;color:#1f2937;}"
        "h1{font-size:20px;color:#0B2A4A;}h2{font-size:14px;color:#0B2A4A;margin-top:18px;}"
        "table{border-collapse:collapse;width:100%;margin-top:6px;}"
        "th{background:#0B2A4A;color:#fff;padding:5px;text-align:left;}"
        "td{border:1px solid #dce4ee;padding:4px;vertical-align:top;}"
        "</style></head><body>",
        f"<h1>组件依赖治理报告</h1><p>分支：{escape(str(data.get('branch') or '全部'))} · 近 {data.get('days', 90)} 天</p>",
    ]
    for name, rows in tables.items():
        parts.append(f"<h2>{escape(name)}</h2><table>")
        if rows:
            parts.append("<thead><tr>" + "".join(f"<th>{escape(str(cell))}</th>" for cell in rows[0]) + "</tr></thead>")
            parts.append("<tbody>")
            for row in rows[1:]:
                parts.append("<tr>" + "".join(f"<td>{escape(str(cell or ''))}</td>" for cell in row) + "</tr>")
            parts.append("</tbody>")
        parts.append("</table>")
    parts.append("</body></html>")
    return HTML(string="".join(parts)).write_pdf()


async def archive_dependency_governance_report(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str | None = None,
    days: int = 30,
    format: str = "xlsx",
    generated_by: str | None = None,
    notify: bool = True,
) -> dict[str, Any]:
    from infrastructure.core.config import settings

    data = await get_dependency_governance(
        db, workflow_id=workflow_id, branch=branch, days=days
    )
    content = (
        build_governance_pdf(data)
        if format == "pdf"
        else build_governance_excel(data)
    )
    raw_dir = getattr(settings, "RELEASE_GOVERNANCE_REPORT_DIR", "reports/governance")
    target_dir = Path(raw_dir)
    if not target_dir.is_absolute():
        target_dir = Path.cwd() / target_dir
    target_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(UTC).strftime("%Y%m%d%H%M%S")
    filename = (
        f"dependency_governance_wf{workflow_id}_"
        f"{branch or 'all'}_{timestamp}.{format}"
    )
    target = target_dir / filename
    target.write_bytes(content)
    result: dict[str, Any] = {
        "path": str(target),
        "filename": filename,
        "size_bytes": len(content),
        "format": format,
        "workflow_id": workflow_id,
        "branch": branch,
    }
    if notify and getattr(settings, "RELEASE_GOVERNANCE_REPORT_NOTIFY_ENABLED", True):
        try:
            from release_management.release_notification_service import publish_event

            today = datetime.now(UTC).strftime("%Y%m%d")
            await publish_event(
                db,
                event_type="release_governance_report",
                severity="info",
                title=f"依赖治理报告已生成：工作流 {workflow_id}",
                summary=(
                    f"分支 {branch or '全部'} 近 {days} 天治理报告已归档：{target}"
                ),
                payload={
                    **result,
                    "generated_by": generated_by or "scheduler",
                },
                dedupe_key=(
                    f"governance-report:{workflow_id}:{branch or 'all'}:"
                    f"{today}:{format}"
                ),
                deliver=True,
            )
        except Exception:  # noqa: BLE001
            pass
    return result


def cleanup_governance_reports(
    *,
    retention_days: int = 30,
    max_files: int = 100,
) -> dict[str, Any]:
    """清理治理报告归档目录，按保留天数和最大文件数删除旧文件。"""
    import time

    from infrastructure.core.config import settings

    raw_dir = getattr(settings, "RELEASE_GOVERNANCE_REPORT_DIR", "reports/governance")
    target_dir = Path(raw_dir)
    if not target_dir.is_absolute():
        target_dir = Path.cwd() / target_dir
    if not target_dir.exists():
        return {
            "directory": str(target_dir),
            "deleted": 0,
            "kept": 0,
        }
    candidates: list[Path] = []
    for pattern in ("dependency_governance_*.xlsx", "dependency_governance_*.pdf"):
        candidates.extend(target_dir.glob(pattern))
    candidates.sort(key=lambda path: path.stat().st_mtime, reverse=True)
    cutoff = time.time() - max(1, retention_days) * 86400
    keep_limit = max(1, max_files)
    deleted = 0
    kept = 0
    for index, path in enumerate(candidates):
        try:
            expired = path.stat().st_mtime < cutoff
            if expired or index >= keep_limit:
                path.unlink()
                deleted += 1
            else:
                kept += 1
        except OSError:
            continue
    return {
        "directory": str(target_dir),
        "deleted": deleted,
        "kept": kept,
    }
