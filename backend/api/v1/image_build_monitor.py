"""镜像构建监控 API。"""
from __future__ import annotations

from datetime import date
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select

from api.deps import CurrentAdminUser, CurrentUser, DbSession
from iam.guard import allows, require
from image_build_monitor.analysis_service import (
    ImageBuildRunAnalysisService,
    recover_stale_image_build_analyses,
)
from image_build_monitor.service import (
    TARGET_KIND_BUILD,
    TARGET_KIND_SMOKE,
    ImageBuildMonitorService,
    _infer_image_target,
    _infer_target_kind,
)
from infrastructure.clients.github_client import GitHubClient
from infrastructure.core.config import settings
from infrastructure.core.github_credentials import global_github_configured
from infrastructure.persistence.models import ImageBuildMonitorTarget, ReleaseWorkflow

router = APIRouter()


class TargetPayload(BaseModel):
    release_workflow_id: int
    enabled: bool = True
    target_kind: str = TARGET_KIND_BUILD
    parent_target_id: int | None = None
    image_target: str | None = None
    required_for_archive: bool = True
    schedule_cron: str | None = None
    timezone: str = "Asia/Shanghai"
    grace_minutes: int = Field(default=30, ge=0, le=1440)
    lookback_days: int = Field(default=2, ge=1, le=30)
    notify_emails: list[str] = Field(default_factory=list)
    notify_on_failure: bool = True
    notify_on_missing: bool = True
    notify_on_stuck: bool = True
    notify_window_enabled: bool = True
    notify_window_start: str = "20:00"
    notify_window_end: str = "08:00"
    stuck_threshold_minutes: int = Field(default=180, ge=5, le=2880)
    cooldown_minutes: int = Field(default=60, ge=5, le=10080)
    auto_retry_enabled: bool = False
    auto_retry_max_attempts: int = Field(default=2, ge=0, le=5)
    auto_retry_delay_minutes: int = Field(default=5, ge=0, le=1440)


class TestEmailPayload(BaseModel):
    recipients: list[str] = Field(min_length=1)
    target_id: int | None = None


def _normalize_hhmm(value: str | None, default: str) -> str:
    """校验并标准化 HH:MM，非法输入回退到默认值。"""
    raw = (value or "").strip()
    try:
        hour, minute = raw.split(":", 1)
        h, m = int(hour), int(minute)
        if 0 <= h <= 23 and 0 <= m <= 59:
            return f"{h:02d}:{m:02d}"
    except (ValueError, TypeError):
        pass
    return default


def _include_internal_registry(request: Request) -> bool:
    return allows(
        getattr(request.state, "grants", ()),
        "image.monitor.registry.internal",
    )


def _apply_payload(target: ImageBuildMonitorTarget, payload: TargetPayload) -> None:
    target.enabled = payload.enabled
    target.target_kind = (
        payload.target_kind
        if payload.target_kind in (TARGET_KIND_BUILD, TARGET_KIND_SMOKE)
        else TARGET_KIND_BUILD
    )
    target.parent_target_id = (
        payload.parent_target_id
        if target.target_kind == TARGET_KIND_SMOKE
        else None
    )
    target.image_target = (
        (payload.image_target or "").strip().lower() or None
        if target.target_kind == TARGET_KIND_SMOKE
        else None
    )
    target.required_for_archive = payload.required_for_archive
    target.schedule_cron = (payload.schedule_cron or "").strip() or None
    target.timezone = payload.timezone or "Asia/Shanghai"
    target.grace_minutes = payload.grace_minutes
    target.lookback_days = payload.lookback_days
    target.notify_emails = [e.strip() for e in payload.notify_emails if e.strip()]
    target.notify_on_failure = payload.notify_on_failure
    target.notify_on_missing = payload.notify_on_missing
    target.notify_on_stuck = payload.notify_on_stuck
    target.notify_window_enabled = payload.notify_window_enabled
    target.notify_window_start = _normalize_hhmm(payload.notify_window_start, "20:00")
    target.notify_window_end = _normalize_hhmm(payload.notify_window_end, "08:00")
    target.stuck_threshold_minutes = payload.stuck_threshold_minutes
    target.cooldown_minutes = payload.cooldown_minutes
    target.auto_retry_enabled = payload.auto_retry_enabled
    target.auto_retry_max_attempts = payload.auto_retry_max_attempts
    target.auto_retry_delay_minutes = payload.auto_retry_delay_minutes


async def _validate_lineage_payload(
    db: DbSession,
    payload: TargetPayload,
    *,
    target_id: int | None = None,
) -> None:
    if payload.target_kind not in (TARGET_KIND_BUILD, TARGET_KIND_SMOKE):
        raise HTTPException(status_code=400, detail="监控类型仅支持 build 或 smoke")
    if payload.target_kind == TARGET_KIND_BUILD:
        return
    parent_id = payload.parent_target_id
    if not parent_id:
        raise HTTPException(status_code=400, detail="冒烟监控必须选择所属镜像构建目标")
    if target_id is not None and parent_id == target_id:
        raise HTTPException(status_code=400, detail="不能将目标自身设为上级")
    parent = await db.get(ImageBuildMonitorTarget, parent_id)
    if not parent:
        raise HTTPException(status_code=404, detail="所属镜像构建监控目标不存在")
    parent_wf = await db.get(ReleaseWorkflow, parent.release_workflow_id)
    if _infer_target_kind(parent, parent_wf) != TARGET_KIND_BUILD:
        raise HTTPException(status_code=400, detail="上级目标必须是镜像构建监控")
    if target_id is not None:
        children = (
            await db.execute(
                select(ImageBuildMonitorTarget.id).where(
                    ImageBuildMonitorTarget.parent_target_id == target_id
                )
            )
        ).scalars().all()
        if children:
            raise HTTPException(status_code=400, detail="该目标下仍有冒烟子目标，不能改为冒烟类型")


@router.get("/overview")
async def get_overview(
    db: DbSession,
    _: CurrentUser,
    days_back: int = Query(default=7, ge=1, le=90),
) -> dict[str, Any]:
    return await ImageBuildMonitorService(db).get_overview(days_back)


@router.get("/github-status")
async def get_github_status(_: CurrentUser) -> dict[str, Any]:
    if not global_github_configured():
        return {"ok": False, "mode": "none", "message": "未配置 GITHUB_TOKEN"}
    client = GitHubClient(
        owner=settings.GITHUB_OWNER,
        repo=settings.GITHUB_REPO,
    )
    try:
        data = await client._request("GET", "/rate_limit")
        core = (data.get("resources") or {}).get("core") or {}
        return {
            "ok": True,
            "mode": "authenticated" if client.authenticated else "anonymous",
            "remaining": core.get("remaining"),
            "message": "GitHub 可正常访问",
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": False,
            "mode": "token_invalid" if client.authenticated else "anonymous",
            "message": str(exc),
        }
    finally:
        await client.close()


@router.get("/targets")
async def list_targets(db: DbSession, _: CurrentUser) -> dict[str, Any]:
    return {"items": await ImageBuildMonitorService(db).list_targets()}


@router.get("/candidates")
async def list_candidates(db: DbSession, _: CurrentUser) -> dict[str, Any]:
    return {"items": await ImageBuildMonitorService(db).list_candidates()}


@router.post("/targets")
async def create_target(
    payload: TargetPayload,
    db: DbSession,
    _: CurrentAdminUser,
) -> dict[str, Any]:
    wf = await db.get(ReleaseWorkflow, payload.release_workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail="Release workflow 不存在")
    await _validate_lineage_payload(db, payload)
    if payload.target_kind == TARGET_KIND_SMOKE and not (
        (payload.image_target or "").strip() or _infer_image_target(wf)
    ):
        raise HTTPException(status_code=400, detail="请填写对应的镜像芯片类型")
    existing = (
        await db.execute(
            select(ImageBuildMonitorTarget).where(
                ImageBuildMonitorTarget.release_workflow_id == payload.release_workflow_id
            )
        )
    ).scalar_one_or_none()
    target = existing or ImageBuildMonitorTarget(
        release_workflow_id=payload.release_workflow_id
    )
    if payload.target_kind == TARGET_KIND_SMOKE and not (payload.image_target or "").strip():
        payload.image_target = _infer_image_target(wf)
    _apply_payload(target, payload)
    if not existing:
        db.add(target)
    await db.commit()
    await db.refresh(target)
    return {"success": True, "id": target.id}


@router.put("/targets/{target_id}")
async def update_target(
    target_id: int,
    payload: TargetPayload,
    db: DbSession,
    _: CurrentAdminUser,
) -> dict[str, Any]:
    target = await db.get(ImageBuildMonitorTarget, target_id)
    if not target:
        raise HTTPException(status_code=404, detail="监控目标不存在")
    await _validate_lineage_payload(db, payload, target_id=target_id)
    if target.release_workflow_id != payload.release_workflow_id:
        exists = (
            await db.execute(
                select(ImageBuildMonitorTarget).where(
                    ImageBuildMonitorTarget.release_workflow_id == payload.release_workflow_id,
                    ImageBuildMonitorTarget.id != target_id,
                )
            )
        ).scalar_one_or_none()
        if exists:
            raise HTTPException(status_code=400, detail="该 workflow 已被其他监控目标使用")
        if not await db.get(ReleaseWorkflow, payload.release_workflow_id):
            raise HTTPException(status_code=404, detail="Release workflow 不存在")
        target.release_workflow_id = payload.release_workflow_id
    wf = await db.get(ReleaseWorkflow, payload.release_workflow_id)
    if payload.target_kind == TARGET_KIND_SMOKE and not (
        (payload.image_target or "").strip() or _infer_image_target(wf)
    ):
        raise HTTPException(status_code=400, detail="请填写对应的镜像芯片类型")
    if payload.target_kind == TARGET_KIND_SMOKE and not (payload.image_target or "").strip():
        payload.image_target = _infer_image_target(wf)
    _apply_payload(target, payload)
    await db.commit()
    return {"success": True}


@router.delete("/targets/{target_id}")
async def delete_target(
    target_id: int,
    db: DbSession,
    _: CurrentAdminUser,
) -> dict[str, Any]:
    target = await db.get(ImageBuildMonitorTarget, target_id)
    if not target:
        raise HTTPException(status_code=404, detail="监控目标不存在")
    children = (
        await db.execute(
            select(ImageBuildMonitorTarget).where(
                ImageBuildMonitorTarget.parent_target_id == target_id
            )
        )
    ).scalars().all()
    for child in children:
        child.parent_target_id = None
    await db.delete(target)
    await db.commit()
    return {"success": True}


@router.get("/targets/{target_id}/runs")
async def get_target_runs(
    target_id: int,
    db: DbSession,
    _: CurrentUser,
    branch: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> dict[str, Any]:
    return await ImageBuildMonitorService(db).list_target_runs(
        target_id, branch=branch, page=page, page_size=page_size
    )


@router.get("/targets/{target_id}/runs/{github_run_id}/attempts")
async def get_run_attempts(
    target_id: int,
    github_run_id: int,
    db: DbSession,
    _: CurrentUser,
) -> dict[str, Any]:
    result = await ImageBuildMonitorService(db).list_run_attempts(
        target_id, github_run_id
    )
    if result is None:
        raise HTTPException(status_code=404, detail="监控目标不存在")
    return result


@router.get("/targets/{target_id}/runs/{github_run_id}/publication")
async def get_run_publication(
    target_id: int,
    github_run_id: int,
    db: DbSession,
    _: CurrentUser,
    request: Request,
    force: bool = Query(default=False),
) -> dict[str, Any]:
    if force:
        require(request, "image.monitor.refresh")
    try:
        publication = await ImageBuildMonitorService(db).get_run_publication(
            target_id,
            github_run_id,
            can_refresh=allows(request.state.grants, "image.monitor.refresh"),
            force=force,
            include_internal=_include_internal_registry(request),
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"publication": publication}


@router.get("/lineage")
async def get_lineage(
    db: DbSession,
    _: CurrentUser,
    request: Request,
    days_back: int = Query(default=14, ge=1, le=90),
) -> dict[str, Any]:
    return await ImageBuildMonitorService(db).get_lineage(
        days_back,
        include_internal=_include_internal_registry(request),
    )


@router.get("/history")
async def get_history(
    db: DbSession,
    _: CurrentUser,
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=500),
    days_back: int = Query(default=365, ge=1, le=3650),
    archive_date: date | None = Query(default=None, description="按构建日期筛选"),
    branch: str | None = Query(default=None, description="按分支筛选"),
    search: str | None = Query(default=None, description="按工作流、分支、提交或标题搜索"),
) -> dict[str, Any]:
    return await ImageBuildMonitorService(db).get_history(
        page=page,
        page_size=page_size,
        days_back=days_back,
        include_internal=_include_internal_registry(request),
        archive_date=archive_date,
        branch=branch,
        search=search,
    )


@router.get("/archives")
async def list_archives(
    db: DbSession,
    _: CurrentUser,
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> dict[str, Any]:
    return await ImageBuildMonitorService(db).list_archives(
        page=page,
        page_size=page_size,
        include_internal=_include_internal_registry(request),
    )


@router.get("/targets/{target_id}/runs/{github_run_id}/attempts/{run_attempt}/analysis")
async def get_run_analysis(
    target_id: int,
    github_run_id: int,
    run_attempt: int,
    db: DbSession,
    _: CurrentUser,
) -> dict[str, Any]:
    try:
        await recover_stale_image_build_analyses(db)
        analysis = await ImageBuildRunAnalysisService(db).get_analysis(
            target_id, github_run_id, run_attempt
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"analysis": analysis}


@router.post("/targets/{target_id}/runs/{github_run_id}/attempts/{run_attempt}/analysis")
async def start_run_analysis(
    target_id: int,
    github_run_id: int,
    run_attempt: int,
    db: DbSession,
    user: CurrentUser,
    force: bool = Query(default=False),
) -> dict[str, Any]:
    try:
        analysis = await ImageBuildRunAnalysisService(db).start_analysis(
            target_id,
            github_run_id,
            run_attempt,
            user=user.username,
            force=force,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"analysis": analysis}


@router.post("/targets/{target_id}/refresh")
async def refresh_target(
    target_id: int,
    db: DbSession,
    _: CurrentAdminUser,
    branch: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> dict[str, Any]:
    service = ImageBuildMonitorService(db)
    result = await service.refresh_target_runs(target_id)
    if result is None:
        raise HTTPException(status_code=404, detail="监控目标不存在")
    return {
        "synced_runs": result,
        **await service.list_target_runs(
            target_id, branch=branch, page=page, page_size=page_size
        ),
    }


@router.get("/alerts")
async def list_alerts(
    db: DbSession,
    _: CurrentUser,
    status: str | None = Query(default=None),
    alert_type: str | None = Query(default=None),
    release_workflow_id: int | None = Query(default=None),
    start_time: str | None = Query(default=None),
    end_time: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> dict[str, Any]:
    return await ImageBuildMonitorService(db).list_alerts(
        status=status,
        alert_type=alert_type,
        release_workflow_id=release_workflow_id,
        start_time=start_time,
        end_time=end_time,
        page=page,
        page_size=page_size,
    )


@router.get("/alerts/{alert_id}/detail")
async def get_alert_detail(
    alert_id: int,
    db: DbSession,
    _: CurrentUser,
) -> dict[str, Any]:
    detail = await ImageBuildMonitorService(db).get_alert_detail(alert_id)
    if not detail:
        raise HTTPException(status_code=404, detail="告警不存在")
    return detail


@router.post("/alerts/{alert_id}/ack")
async def ack_alert(alert_id: int, db: DbSession, user: CurrentAdminUser) -> dict[str, Any]:
    result = await ImageBuildMonitorService(db).ack_alert(alert_id, user.username)
    if not result:
        raise HTTPException(status_code=404, detail="告警不存在")
    return result


@router.post("/alerts/{alert_id}/resolve")
async def resolve_alert(alert_id: int, db: DbSession, user: CurrentAdminUser) -> dict[str, Any]:
    result = await ImageBuildMonitorService(db).resolve_alert(alert_id, user.username)
    if not result:
        raise HTTPException(status_code=404, detail="告警不存在")
    return result


@router.post("/alerts/{alert_id}/renotify")
async def renotify_alert(alert_id: int, db: DbSession, _: CurrentAdminUser) -> dict[str, Any]:
    result = await ImageBuildMonitorService(db).renotify_alert(alert_id)
    if not result:
        raise HTTPException(status_code=404, detail="告警不存在")
    return result


@router.post("/check")
async def run_check(db: DbSession, _: CurrentAdminUser) -> dict[str, Any]:
    return await ImageBuildMonitorService(db).evaluate_all(sync_remote=True)


@router.post("/test-email")
async def send_test_email(
    payload: TestEmailPayload,
    db: DbSession,
    _: CurrentAdminUser,
) -> dict[str, Any]:
    recipients = [e.strip() for e in payload.recipients if e.strip()]
    if not recipients:
        raise HTTPException(status_code=400, detail="请至少填写一个收件邮箱")
    return await ImageBuildMonitorService(db).send_test_email(recipients, payload.target_id)


class PreviewEmailPayload(BaseModel):
    target_id: int | None = None


@router.post("/test-email/preview")
async def preview_test_email(
    payload: PreviewEmailPayload,
    db: DbSession,
    _: CurrentAdminUser,
) -> dict[str, Any]:
    return await ImageBuildMonitorService(db).preview_test_email(payload.target_id)
