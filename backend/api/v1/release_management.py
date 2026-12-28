"""
发布件管理 API 路由
"""
import json
import logging
from datetime import UTC, date, datetime, time, timedelta
from io import BytesIO
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Body,
    Depends,
    File,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from sqlalchemy import func, select
from starlette.responses import StreamingResponse

from api.deps import CurrentUser, DbSession
from infrastructure.clients.github_api import GitHubAPIService
from infrastructure.clients.github_client import GitHubClient
from infrastructure.core.config import settings
from infrastructure.core.github_credentials import global_github_configured
from infrastructure.persistence.models import (
    LLMProviderConfig,
    ReleaseAIEvaluation,
    ReleaseAnalysisTask,
    ReleaseBuildRun,
    ReleaseSyncSchedule,
    ReleaseWorkflow,
)
from release_management.ai_evaluator import TrustworthinessEvaluator
from release_management.attribution_service import AttributionService
from release_management.collector import ReleaseWorkflowCollector
from release_management.compat_rule_import import build_template_xlsx
from release_management.compat_rule_store import CompatRuleStore
from release_management.dependency_tree_service import DependencyTreeService
from release_management.gate_apply import apply_gate, evaluate_gate
from release_management.gate_service import VALID_MODES
from release_management.gate_store import GateStore
from release_management.llm_analysis_service import (
    LLMAnalysisService,
    LLMOutputError,
    LLMUnavailable,
)
from release_management.preflight_metrics_service import PreflightMetricsService
from release_management.preflight_service import PreflightService
from release_management.release_config_store import get_runtime_config, save_runtime_config
from release_management.release_exemption_store import (
    create_exemption,
    list_exemptions,
    revoke_exemption,
)
from release_management.release_upstream_matrix import (
    load_entries as load_matrix_entries,
)
from release_management.release_upstream_matrix import (
    save_entries as save_matrix_entries,
)
from release_management.release_upstream_matrix import (
    sync_from_repository,
)
from release_management.report_generator import ReportGenerator
from release_management.rule_mining_service import RuleMiningService
from release_management.runtime_signal_service import RuntimeSignalService
from release_management.service import ReleaseManagementService
from release_management.third_party_service import ThirdPartyService
from release_management.webhook_service import handle_webhook, verify_signature

logger = logging.getLogger(__name__)

router = APIRouter()


# ==================== Dependency Factories ====================

async def get_github_client() -> GitHubClient:
    if not global_github_configured():
        raise HTTPException(400, "GitHub Token 未配置")
    return GitHubClient(
        owner=settings.GITHUB_OWNER or "vllm-project",
        repo=settings.GITHUB_REPO or "vllm-ascend",
    )


async def get_release_service(
    db: DbSession,
    github_client: Annotated[GitHubClient, Depends(get_github_client)],
) -> ReleaseManagementService:
    return ReleaseManagementService(db, github_client)


async def get_third_party_service(
    db: DbSession,
) -> ThirdPartyService:
    return ThirdPartyService(db)


async def get_evaluator(
    db: DbSession,
) -> TrustworthinessEvaluator:
    return TrustworthinessEvaluator(db)


async def get_report_generator() -> ReportGenerator:
    return ReportGenerator()


def _make_github() -> GitHubClient:
    if not global_github_configured():
        raise HTTPException(400, "GitHub Token 未配置")
    return GitHubClient(
        owner=settings.GITHUB_OWNER or "vllm-project",
        repo=settings.GITHUB_REPO or "vllm-ascend",
    )


# ==================== Config Check ====================

@router.get("/release-management/config-check")
async def check_config(db: DbSession):
    result = {
        "github_configured": global_github_configured(),
        "github_owner": settings.GITHUB_OWNER or "vllm-project",
        "github_repo": settings.GITHUB_REPO or "vllm-ascend",
        "llm_configured": False,
        "llm_providers": [],
    }

    try:
        stmt = select(LLMProviderConfig).where(LLMProviderConfig.enabled)
        result_query = await db.execute(stmt)
        providers = result_query.scalars().all()
        result["llm_providers"] = [
            {
                "id": p.id,
                "provider": p.provider,
                "display_name": p.display_name,
                "is_active": p.is_active,
                "default_model": p.default_model,
            }
            for p in providers
        ]
        result["llm_configured"] = any(p.is_active for p in providers)
    except Exception as e:
        logger.warning(f"Failed to check LLM config: {e}")

    return result


# ==================== Workflow Management ====================

@router.get("/release-management/workflows")
async def list_workflows(
    db: DbSession,
    enabled_only: bool = Query(True),
):
    svc = ReleaseManagementService(db, _make_github())
    return await svc.list_workflows(enabled_only=enabled_only)


@router.post("/release-management/workflows/discover")
async def discover_workflows(
    db: DbSession,
    current_user: CurrentUser,
    owner: str = Query(default="vllm-project"),
    repo: str = Query(default="vllm-ascend"),
):
    if not global_github_configured():
        raise HTTPException(400, "GitHub Token 未配置")
    svc = ReleaseManagementService(db, GitHubClient(
        owner=owner,
        repo=repo,
    ))
    return await svc.discover_and_register(owner, repo)


@router.put("/release-management/workflows/{workflow_id}/toggle")
async def toggle_workflow(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int,
    enabled: bool = Query(True),
):
    svc = ReleaseManagementService(db, _make_github())
    return await svc.toggle_workflow(workflow_id, enabled)


# ==================== Sync ====================

def _task_to_dict(task: ReleaseAnalysisTask, workflow_name: str | None = None) -> dict[str, Any]:
    duration = 0.0
    if task.started_at and task.completed_at:
        try:
            s = task.started_at.replace(tzinfo=None) if task.started_at.tzinfo is None else task.started_at
            e = task.completed_at.replace(tzinfo=None) if task.completed_at.tzinfo is None else task.completed_at
            if s.tzinfo != e.tzinfo:
                s = s.replace(tzinfo=None)
                e = e.replace(tzinfo=None)
            duration = (e - s).total_seconds()
        except Exception:
            duration = task.duration_seconds or 0.0
    return {
        "id": task.id,
        "workflow_id": task.workflow_id,
        "workflow_name": workflow_name or "",
        "task_type": task.task_type,
        "trigger_source": task.trigger_source or "manual",
        "status": task.status,
        "progress": task.progress or 0,
        "progress_message": task.progress_message,
        "total_items": task.total_items,
        "processed_items": task.processed_items,
        "collected_items": task.collected_items or 0,
        "days_back": task.days_back,
        "max_runs": task.max_runs,
        "duration_seconds": round(duration, 1),
        "error_message": task.error_message,
        "errors_json": task.errors_json,
        "started_at": task.started_at.isoformat() if task.started_at else None,
        "completed_at": task.completed_at.isoformat() if task.completed_at else None,
        "created_at": task.created_at.isoformat() if task.created_at else None,
    }


async def _run_sync_task(task_id: int, workflow_id: int, days_back: int, max_runs: int, sync_mode: str = "incremental", since_date: str | None = None, until_date: str | None = None):
    """后台执行同步任务 — 支持全量/增量/范围三种模式"""
    from infrastructure.db.base import SessionLocal as AsyncSessionLocal
    async with AsyncSessionLocal() as db:
        try:
            task = await db.get(ReleaseAnalysisTask, task_id)
            if not task:
                return

            # 检查是否已被取消
            if task.status == "cancelled":
                logger.info(f"Sync task {task_id} was cancelled before execution")
                return

            # 标记为 running
            task.status = "running"
            task.progress_message = f"初始化同步任务 (模式: {sync_mode})..."
            await db.commit()

            wf = await db.get(ReleaseWorkflow, workflow_id)
            if not wf:
                task.status = "failed"
                task.error_message = "Workflow not found"
                task.progress_message = "同步失败: Workflow 不存在"
                task.completed_at = datetime.now(UTC)
                await db.commit()
                return

            github = GitHubClient(
                owner=wf.repo_owner,
                repo=wf.repo_name,
            )
            collector = ReleaseWorkflowCollector(db, github)
            collected = await collector.sync_workflow_runs(
                wf, api_task_id=task_id, days_back=days_back, max_runs=max_runs,
                sync_mode=sync_mode, since_date=since_date, until_date=until_date
            )

            # 检查是否在执行过程中被取消
            task = await db.get(ReleaseAnalysisTask, task_id)
            if task and task.status == "cancelled":
                logger.info(f"Sync task {task_id} was cancelled during execution")
                return

            # 更新 API 任务为完成状态
            if task and task.status != "cancelled":
                task.collected_items = collected or 0
                task.total_items = max_runs
                task.processed_items = max_runs
                task.status = "completed"
                task.progress = 100
                task.progress_message = f"同步完成，采集 {collected or 0} 条新记录"
                task.completed_at = datetime.now(UTC)
                await db.commit()
        except Exception as e:
            # collector 中已处理失败标记，这里做兜底
            try:
                task = await db.get(ReleaseAnalysisTask, task_id)
                if task and task.status not in ("failed", "cancelled"):
                    task.status = "failed"
                    task.error_message = str(e)
                    task.progress_message = f"同步失败: {str(e)[:200]}"
                    task.completed_at = datetime.now(UTC)
                    await db.commit()
            except Exception:
                pass
            logger.error(f"Background sync task {task_id} failed: {e}")


@router.post("/release-management/sync")
async def trigger_sync(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    days_back: int = Query(30, ge=1, le=365),
    max_runs: int = Query(100, ge=1, le=500),
    sync_mode: str = Query("incremental"),
    since_date: str | None = Query(None),
    until_date: str | None = Query(None),
):
    """触发异步同步任务 - 支持 全量/增量/范围 三种模式"""
    import asyncio
    if not global_github_configured():
        raise HTTPException(400, "GitHub Token 未配置")

    # 检查是否有 running/pending 任务
    active_stmt = (
        select(ReleaseAnalysisTask)
        .where(
            ReleaseAnalysisTask.workflow_id == workflow_id,
            ReleaseAnalysisTask.status.in_(["running", "pending"]),
        )
        .limit(1)
    )
    active_result = await db.execute(active_stmt)
    if active_result.scalar_one_or_none():
        raise HTTPException(409, "该工作流已有同步任务正在执行中，请稍后再试")

    task = ReleaseAnalysisTask(
        workflow_id=workflow_id,
        task_type="sync_runs",
        trigger_source="manual",
        status="pending",
        progress=0,
        progress_message="等待执行...",
        total_items=max_runs,
        days_back=days_back,
        max_runs=max_runs,
        started_at=datetime.now(UTC),
    )
    db.add(task)
    await db.commit()
    await db.refresh(task)

    asyncio.create_task(_run_sync_task(task.id, workflow_id, days_back, max_runs, sync_mode, since_date, until_date))

    return {
        "task_id": task.id,
        "status": task.status,
        "message": "同步任务已创建，后台执行中...",
    }


@router.post("/release-management/sync/retry/{task_id}")
async def retry_sync(
    db: DbSession,
    current_user: CurrentUser,
    task_id: int,
):
    """根据历史记录重试同步"""
    import asyncio
    if not global_github_configured():
        raise HTTPException(400, "GitHub Token 未配置")

    old_task = await db.get(ReleaseAnalysisTask, task_id)
    if not old_task:
        raise HTTPException(404, f"同步任务 {task_id} 不存在")

    days_back = old_task.days_back or 30
    max_runs = old_task.max_runs or 100
    workflow_id = old_task.workflow_id

    # 检查是否有 running/pending 任务
    active_stmt = (
        select(ReleaseAnalysisTask)
        .where(
            ReleaseAnalysisTask.workflow_id == workflow_id,
            ReleaseAnalysisTask.status.in_(["running", "pending"]),
        )
        .limit(1)
    )
    active_result = await db.execute(active_stmt)
    if active_result.scalar_one_or_none():
        raise HTTPException(409, "该工作流已有同步任务正在执行中，请稍后再试")

    task = ReleaseAnalysisTask(
        workflow_id=workflow_id,
        task_type="sync_runs",
        trigger_source="retry",
        status="pending",
        progress=0,
        progress_message="等待执行（重试）...",
        total_items=max_runs,
        days_back=days_back,
        max_runs=max_runs,
        started_at=datetime.now(UTC),
    )
    db.add(task)
    await db.commit()
    await db.refresh(task)

    asyncio.create_task(_run_sync_task(task.id, workflow_id, days_back, max_runs))

    return {
        "task_id": task.id,
        "status": task.status,
        "message": "重试任务已创建",
    }


@router.post("/release-management/sync/cancel/{task_id}")
async def cancel_sync_task(
    db: DbSession,
    current_user: CurrentUser,
    task_id: int,
):
    """取消/终止正在执行的同步任务"""
    task = await db.get(ReleaseAnalysisTask, task_id)
    if not task:
        raise HTTPException(404, f"同步任务 {task_id} 不存在")
    if task.status not in ("running", "pending"):
        raise HTTPException(400, f"任务状态为 {task.status}，无法取消")
    task.status = "cancelled"
    task.progress_message = "已手动终止"
    task.completed_at = datetime.now(UTC)
    await db.commit()
    wf = await db.get(ReleaseWorkflow, task.workflow_id)
    return _task_to_dict(task, wf.workflow_name if wf else None)


@router.get("/release-management/sync/task-by-id/{task_id}")
async def get_sync_task(
    db: DbSession,
    current_user: CurrentUser,
    task_id: int,
):
    """获取单个同步任务状态"""
    task = await db.get(ReleaseAnalysisTask, task_id)
    if not task:
        raise HTTPException(404, f"同步任务 {task_id} 不存在")
    wf = await db.get(ReleaseWorkflow, task.workflow_id)
    return _task_to_dict(task, wf.workflow_name if wf else None)


@router.get("/release-management/sync/archive/{task_id}")
async def archive_sync_task(
    db: DbSession,
    current_user: CurrentUser,
    task_id: int,
):
    """归档：将同步采集的记录回填到构建分析中（返回 overview + runs 供前端展示）"""
    task = await db.get(ReleaseAnalysisTask, task_id)
    if not task or task.status != "completed":
        raise HTTPException(400, "只有已完成的同步任务可以查看")

    wf = await db.get(ReleaseWorkflow, task.workflow_id)
    if not wf:
        raise HTTPException(404, "Workflow 不存在")

    svc = ReleaseManagementService(db, _make_github())
    overview = await svc.get_overview(workflow_ids=[task.workflow_id], days_back=task.days_back or 30)
    runs_data = await svc.get_runs(workflow_ids=[task.workflow_id], page=1, page_size=200)

    total_runs = runs_data.get("total", 0)
    if total_runs == 0:
        raise HTTPException(400, "该工作流暂无构建数据，请先执行一次同步采集")

    return {
        "task_id": task.id,
        "workflow_id": task.workflow_id,
        "workflow_name": wf.workflow_name,
        "overview": overview,
        "runs": runs_data.get("runs", []),
        "total_runs": runs_data.get("total", 0),
    }


@router.get("/release-management/sync/excel/{task_id}")
async def export_sync_excel(
    db: DbSession,
    current_user: CurrentUser,
    task_id: int,
):
    """导出同步任务的采集记录为 Excel"""
    from io import BytesIO

    task = await db.get(ReleaseAnalysisTask, task_id)
    if not task:
        raise HTTPException(404, f"同步任务 {task_id} 不存在")
    if task.status == "pending":
        raise HTTPException(400, "任务还在等待中，无法导出")

    wf = await db.get(ReleaseWorkflow, task.workflow_id)
    wf_name = wf.workflow_name if wf else f"workflow_{task.workflow_id}"

    svc = ReleaseManagementService(db, _make_github())
    overview = await svc.get_overview(workflow_ids=[task.workflow_id], days_back=task.days_back or 30)

    runs_data = await svc.get_runs(workflow_ids=[task.workflow_id], page=1, page_size=500)
    runs = runs_data.get("runs", [])

    groups_stmt = (
        select(ReleaseBuildRun)
        .where(ReleaseBuildRun.workflow_id == task.workflow_id)
        .order_by(ReleaseBuildRun.created_at_remote.desc())
        .limit(100)
    )
    run_records = (await db.execute(groups_stmt)).scalars().all()

    from release_management.analyzer import ReleaseAnalyzer

    analyzer = ReleaseAnalyzer(db)
    all_groups = []
    for run_rec in run_records:
        detail = await analyzer.get_run_detail(run_rec.id)
        if detail:
            all_groups.extend(detail.get("groups", []))

    rg = ReportGenerator()
    excel_bytes = await rg.generate_excel(
        workflow_name=wf_name,
        stats=overview.get("stats", {}),
        runs=runs,
        groups=all_groups,
        evaluation=overview.get("evaluation"),
    )

    return StreamingResponse(
        BytesIO(excel_bytes),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=release_sync_{task_id}_{datetime.now(UTC).strftime('%Y%m%d%H%M%S')}.xlsx"},
    )


@router.post("/release-management/sync/pdf/{task_id}")
async def export_sync_pdf(
    db: DbSession,
    current_user: CurrentUser,
    task_id: int,
):
    """导出同步任务的采集记录为 PDF"""
    from io import BytesIO

    task = await db.get(ReleaseAnalysisTask, task_id)
    if not task:
        raise HTTPException(404, f"同步任务 {task_id} 不存在")
    if task.status == "pending":
        raise HTTPException(400, "任务还在等待中，无法导出")

    wf_name, overview, runs, all_groups = await _load_export_data(db, [task.workflow_id])

    rg = ReportGenerator()
    pdf_bytes, filename = await rg.generate_pdf(**_build_report_kwargs(wf_name, overview, runs, all_groups))

    return StreamingResponse(
        BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@router.get("/release-management/sync/tasks")
async def get_sync_tasks(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(None),
    status: str = Query(None),
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    """获取同步任务列表"""
    from sqlalchemy import func as sa_func

    query = select(ReleaseAnalysisTask)
    count_query = select(sa_func.count())

    if workflow_id:
        query = query.where(ReleaseAnalysisTask.workflow_id == workflow_id)
        count_query = count_query.where(ReleaseAnalysisTask.workflow_id == workflow_id)
    if status:
        query = query.where(ReleaseAnalysisTask.status == status)
        count_query = count_query.where(ReleaseAnalysisTask.status == status)

    total_result = await db.execute(count_query.select_from(ReleaseAnalysisTask))
    total = total_result.scalar() or 0

    query = query.order_by(ReleaseAnalysisTask.created_at.desc()).limit(limit).offset(offset)
    result = await db.execute(query)
    tasks = result.scalars().all()

    wf_ids = list({t.workflow_id for t in tasks})
    wf_map = {}
    if wf_ids:
        wf_result = await db.execute(select(ReleaseWorkflow).where(ReleaseWorkflow.id.in_(wf_ids)))
        wf_map = {w.id: w.workflow_name for w in wf_result.scalars().all()}

    task_list = [_task_to_dict(t, wf_map.get(t.workflow_id)) for t in tasks]

    return {"tasks": task_list, "total": total}


@router.get("/release-management/sync/summary")
async def get_sync_summary(
    db: DbSession,
    current_user: CurrentUser,
):
    """获取同步统计摘要"""
    from sqlalchemy import func as sa_func

    total = (await db.execute(select(sa_func.count()).select_from(ReleaseAnalysisTask))).scalar() or 0
    completed = (await db.execute(select(sa_func.count()).select_from(ReleaseAnalysisTask).where(ReleaseAnalysisTask.status == "completed"))).scalar() or 0
    failed = (await db.execute(select(sa_func.count()).select_from(ReleaseAnalysisTask).where(ReleaseAnalysisTask.status == "failed"))).scalar() or 0
    running_stmt = select(sa_func.count()).where(ReleaseAnalysisTask.status.in_(["running", "pending"]))
    running = (await db.execute(running_stmt)).scalar() or 0

    last_task_result = await db.execute(
        select(ReleaseAnalysisTask).order_by(ReleaseAnalysisTask.created_at.desc()).limit(1)
    )
    last_task = last_task_result.scalar_one_or_none()

    total_collected_result = await db.execute(
        select(sa_func.coalesce(sa_func.sum(ReleaseAnalysisTask.collected_items), 0)).select_from(ReleaseAnalysisTask)
    )
    total_collected = total_collected_result.scalar() or 0

    return {
        "total_syncs": total,
        "completed_count": completed,
        "failed_count": failed,
        "running_count": running,
        "total_collected": total_collected,
        "last_sync_at": last_task.created_at.isoformat() if last_task else None,
        "last_sync_status": last_task.status if last_task else None,
    }


# ==================== Sync Schedule ====================

@router.get("/release-management/sync/schedules")
async def list_sync_schedules(db: DbSession, current_user: CurrentUser):
    """Get all sync schedules with workflow names"""
    result = await db.execute(select(ReleaseSyncSchedule))
    schedules = result.scalars().all()

    wf_map = {}
    if schedules:
        wf_result = await db.execute(
            select(ReleaseWorkflow).where(ReleaseWorkflow.id.in_([s.workflow_id for s in schedules]))
        )
        wf_map = {w.id: w.workflow_name for w in wf_result.scalars().all()}

    return [{
        "id": s.id,
        "workflow_id": s.workflow_id,
        "workflow_name": wf_map.get(s.workflow_id, ''),
        "sync_mode": s.sync_mode,
        "recent_days": s.recent_days,
        "cron_expression": s.cron_expression,
        "is_active": s.is_active,
        "last_triggered_at": s.last_triggered_at.isoformat() if s.last_triggered_at else None,
        "created_at": s.created_at.isoformat() if s.created_at else None,
        "updated_at": s.updated_at.isoformat() if s.updated_at else None,
    } for s in schedules]


@router.post("/release-management/sync/schedules")
async def create_update_schedule(db: DbSession, current_user: CurrentUser, body: dict = Body(...)):
    """Create or update a schedule for a workflow"""
    wf_id = body.get("workflow_id")
    if not wf_id:
        raise HTTPException(status_code=400, detail="workflow_id is required")

    existing = (
        await db.execute(
            select(ReleaseSyncSchedule).where(ReleaseSyncSchedule.workflow_id == wf_id)
        )
    ).scalar_one_or_none()

    if existing:
        existing.sync_mode = body.get("sync_mode", existing.sync_mode)
        existing.recent_days = body.get("recent_days", existing.recent_days)
        existing.cron_expression = body.get("cron_expression", existing.cron_expression)
        existing.is_active = body.get("is_active", existing.is_active)
    else:
        existing = ReleaseSyncSchedule(
            workflow_id=wf_id,
            sync_mode=body.get("sync_mode", "incremental"),
            recent_days=body.get("recent_days", 30),
            cron_expression=body.get("cron_expression", "0 2 * * *"),
            is_active=body.get("is_active", False),
        )
        db.add(existing)

    await db.commit()
    await db.refresh(existing)
    return {"id": existing.id, "workflow_id": existing.workflow_id, "message": "ok"}


@router.delete("/release-management/sync/schedules/{schedule_id}")
async def delete_schedule(db: DbSession, current_user: CurrentUser, schedule_id: int):
    """Delete a schedule"""
    schedule = (
        await db.execute(
            select(ReleaseSyncSchedule).where(ReleaseSyncSchedule.id == schedule_id)
        )
    ).scalar_one_or_none()
    if not schedule:
        raise HTTPException(status_code=404, detail="Schedule not found")
    await db.delete(schedule)
    await db.commit()
    return {"message": "deleted"}


# ==================== Overview & Runs ====================

@router.get("/release-management/overview")
async def get_overview(
    db: DbSession,
    current_user: CurrentUser,
    workflow_ids: str = Query(None, description="逗号分隔的 workflow ID 列表"),
    days_back: int = Query(30, ge=1, le=365),
):
    ids = [int(x.strip()) for x in workflow_ids.split(",") if x.strip()] if workflow_ids else None
    svc = ReleaseManagementService(db, _make_github())
    return await svc.get_overview(workflow_ids=ids, days_back=days_back)


@router.get("/release-management/runs")
async def get_runs(
    db: DbSession,
    current_user: CurrentUser,
    workflow_ids: str = Query(None),
    status: str = Query(None),
    branch: str = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
):
    ids = [int(x.strip()) for x in workflow_ids.split(",") if x.strip()] if workflow_ids else None
    svc = ReleaseManagementService(db, _make_github())
    return await svc.get_runs(
        workflow_ids=ids, status=status, branch=branch,
        page=page, page_size=page_size,
    )


@router.get("/release-management/runs/{run_id}")
async def get_run_detail(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    from release_management.analyzer import ReleaseAnalyzer
    analyzer = ReleaseAnalyzer(db)
    return await analyzer.get_run_detail(run_id)


@router.get("/release-management/comparison")
async def get_comparison(
    db: DbSession,
    current_user: CurrentUser,
    workflow_ids: str = Query(..., description="逗号分隔的 workflow ID 列表，至少 2 个"),
    days_back: int = Query(30, ge=1, le=365),
):
    """多工作流对比分析"""
    ids = [int(x.strip()) for x in workflow_ids.split(",") if x.strip()]
    if len(ids) < 2:
        raise HTTPException(400, "至少需要 2 个工作流进行对比")

    from release_management.analyzer import ReleaseAnalyzer

    analyzer = ReleaseAnalyzer(db)
    wf_map = {}
    wf_result = await db.execute(select(ReleaseWorkflow).where(ReleaseWorkflow.id.in_(ids)))
    wf_map = {w.id: w.workflow_name for w in wf_result.scalars().all()}

    comparisons = []
    for wf_id in ids:
        overview = await analyzer.get_overview([wf_id], days_back=days_back)
        comparisons.append({
            "workflow_id": wf_id,
            "workflow_name": wf_map.get(wf_id, f"#{wf_id}"),
            "stats": overview["stats"],
        })

    return {"comparisons": comparisons, "days_back": days_back}


# ==================== Trends ====================

@router.get("/release-management/trends/duration")
async def get_duration_trend(
    db: DbSession,
    current_user: CurrentUser,
    workflow_ids: str = Query(None),
    days_back: int = Query(30, ge=1, le=365),
    aggregate: str = Query("day", pattern="^(day|week)$"),
):
    from datetime import timedelta

    stmt = (
        select(ReleaseBuildRun)
        .where(ReleaseBuildRun.created_at_remote >= datetime.now(UTC) - timedelta(days=days_back))
        .order_by(ReleaseBuildRun.created_at_remote)
    )
    if workflow_ids:
        ids = [int(x.strip()) for x in workflow_ids.split(",") if x.strip()]
        stmt = stmt.where(ReleaseBuildRun.workflow_id.in_(ids))

    result = await db.execute(stmt)
    runs = result.scalars().all()

    if aggregate == "day":
        def key_func(r):
            return r.created_at_remote.strftime("%Y-%m-%d") if r.created_at_remote else ""
    else:
        def key_func(r):
            return r.created_at_remote.strftime("%Y-W%V") if r.created_at_remote else ""

    grouped: dict[str, list[float]] = {}
    status_map: dict[str, list[str]] = {}
    for r in runs:
        k = key_func(r)
        if k not in grouped:
            grouped[k] = []
            status_map[k] = []
        if r.exec_duration > 0:
            grouped[k].append(r.exec_duration)
        status_map[k].append(r.status)

    trend = []
    for k in sorted(grouped.keys()):
        durs = grouped[k]
        statuses = status_map[k]
        success_ct = sum(1 for s in statuses if s == "success")
        trend.append({
            "period": k,
            "count": len(durs),
            "success_count": success_ct,
            "success_rate": round(success_ct / max(len(statuses), 1) * 100, 1),
            "avg_duration": round(sum(durs) / len(durs), 2) if durs else 0,
            "min_duration": round(min(durs), 2) if durs else 0,
            "max_duration": round(max(durs), 2) if durs else 0,
        })

    return trend


@router.get("/release-management/trends/phases")
@router.get("/release-management/trends/steps")
@router.get("/release-management/trends/architecture")
async def get_trend_placeholder(
    current_user: CurrentUser,
):
    return {"message": "接口已注册，数据从 /release-management/overview 中获取"}


# ==================== Third Party ====================

@router.get("/release-management/third-party")
async def get_third_party_overview(
    db: DbSession,
    current_user: CurrentUser,
    workflow_ids: str = Query(None),
    run_id: int | None = Query(None),
):
    tp = ThirdPartyService(db)
    ids = [int(x.strip()) for x in workflow_ids.split(",") if x.strip()] if workflow_ids else None
    return await tp.get_components_overview(ids, run_id=run_id)


@router.get("/release-management/third-party/components")
async def get_components_list(
    db: DbSession,
    current_user: CurrentUser,
):
    from sqlalchemy import distinct
    result = await db.execute(select(distinct(ReleaseBuildRun.branch)))
    return sorted([r[0] for r in result.all() if r[0]])


@router.get("/release-management/third-party/version-history")
async def get_version_history(
    db: DbSession,
    current_user: CurrentUser,
    component_name: str = Query(...),
    limit: int = Query(50, ge=1, le=200),
    branch: str | None = Query(None),
    workflow_id: int | None = Query(None),
):
    tp = ThirdPartyService(db)
    return await tp.get_version_history(
        component_name, limit=limit, branch=branch, workflow_id=workflow_id
    )


@router.get("/release-management/third-party/baselines")
async def list_baselines(
    db: DbSession,
    current_user: CurrentUser,
):
    tp = ThirdPartyService(db)
    return await tp.list_baselines()


@router.get("/release-management/third-party/dependency-governance")
async def get_third_party_dependency_governance(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    branch: str | None = Query(None),
    days: int = Query(90, ge=1, le=365),
):
    from release_management.dependency_governance_service import (
        get_dependency_governance,
    )

    return await get_dependency_governance(
        db, workflow_id=workflow_id, branch=branch, days=days
    )


@router.get("/release-management/third-party/module-overview")
async def get_third_party_module_overview_endpoint(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    branch: str | None = Query(None),
    days: int = Query(30, ge=1, le=180),
):
    from release_management.third_party_overview_service import (
        get_third_party_module_overview,
    )

    return await get_third_party_module_overview(
        db, workflow_id=workflow_id, branch=branch, days=days
    )


@router.post("/release-management/third-party/backfill-python-constraints")
async def backfill_third_party_python_constraints(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int | None = Query(None),
    days: int = Query(90, ge=1, le=365),
    limit: int = Query(100, ge=1, le=1000),
):
    from release_management.dependency_governance_service import (
        backfill_python_constraints,
    )

    return await backfill_python_constraints(
        db, workflow_id=workflow_id, days=days, limit=limit
    )


@router.get("/release-management/third-party/dependency-governance/export")
async def export_third_party_dependency_governance(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    branch: str | None = Query(None),
    days: int = Query(90, ge=1, le=365),
    format: str = Query("xlsx", pattern="^(xlsx|pdf)$"),
):
    from release_management.dependency_governance_service import (
        build_governance_excel,
        build_governance_pdf,
        get_dependency_governance,
    )

    data = await get_dependency_governance(
        db, workflow_id=workflow_id, branch=branch, days=days
    )
    filename = f"dependency_governance_{datetime.now(UTC).strftime('%Y%m%d%H%M%S')}"
    if format == "pdf":
        try:
            content = build_governance_pdf(data)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(503, f"生成 PDF 失败：{exc}") from exc
        return Response(
            content=content,
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{filename}.pdf"'},
        )
    content = build_governance_excel(data)
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}.xlsx"'},
    )


@router.post("/release-management/third-party/baseline-history/{history_id}/rollback")
async def rollback_third_party_baseline_history(
    db: DbSession,
    current_user: CurrentUser,
    history_id: str,
):
    from release_management.baseline_history_store import (
        rollback_baseline_history,
    )

    try:
        return await rollback_baseline_history(
            db,
            history_id=history_id,
            changed_by=getattr(current_user, "username", None),
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/release-management/third-party/baseline-approvals")
async def list_third_party_baseline_approvals(
    db: DbSession,
    current_user: CurrentUser,
    status: str | None = Query(None),
):
    from release_management.baseline_approval_store import (
        list_approval_requests,
    )

    return await list_approval_requests(db, status=status)


@router.post("/release-management/third-party/baseline-approvals")
async def create_third_party_baseline_approval(
    db: DbSession,
    current_user: CurrentUser,
    data: dict = Body(...),
):
    from release_management.baseline_approval_store import (
        create_approval_request,
    )

    try:
        return await create_approval_request(
            db,
            data=data,
            requested_by=getattr(current_user, "username", None),
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/release-management/third-party/baseline-approvals/{request_id}/approve")
async def approve_third_party_baseline_approval(
    db: DbSession,
    current_user: CurrentUser,
    request_id: str,
    data: dict = Body(default_factory=dict),
):
    from release_management.baseline_approval_store import (
        approve_approval_request,
    )

    if current_user.role not in ("admin", "super_admin"):
        raise HTTPException(403, "仅管理员可审批基线变更")
    try:
        return await approve_approval_request(
            db,
            request_id=request_id,
            reviewed_by=getattr(current_user, "username", None),
            review_note=(data or {}).get("review_note"),
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/release-management/third-party/baseline-approvals/{request_id}/reject")
async def reject_third_party_baseline_approval(
    db: DbSession,
    current_user: CurrentUser,
    request_id: str,
    data: dict = Body(default_factory=dict),
):
    from release_management.baseline_approval_store import (
        reject_approval_request,
    )

    if current_user.role not in ("admin", "super_admin"):
        raise HTTPException(403, "仅管理员可审批基线变更")
    try:
        return await reject_approval_request(
            db,
            request_id=request_id,
            reviewed_by=getattr(current_user, "username", None),
            review_note=(data or {}).get("review_note"),
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/release-management/third-party/baseline-subscriptions")
async def list_third_party_baseline_subscriptions(
    db: DbSession,
    current_user: CurrentUser,
):
    from release_management.baseline_subscription_store import (
        list_subscriptions,
    )

    return await list_subscriptions(db)


@router.post("/release-management/third-party/baseline-subscriptions")
async def create_third_party_baseline_subscription(
    db: DbSession,
    current_user: CurrentUser,
    data: dict = Body(...),
):
    from release_management.baseline_subscription_store import (
        create_subscription,
    )

    try:
        return await create_subscription(
            db,
            component_name=data.get("component_name"),
            workflow_id=data.get("workflow_id"),
            emails=data.get("emails"),
            created_by=getattr(current_user, "username", None),
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.delete("/release-management/third-party/baseline-subscriptions/{subscription_id}")
async def delete_third_party_baseline_subscription(
    db: DbSession,
    current_user: CurrentUser,
    subscription_id: str,
):
    from release_management.baseline_subscription_store import (
        delete_subscription,
    )

    deleted = await delete_subscription(db, subscription_id)
    if not deleted:
        raise HTTPException(404, "订阅不存在")
    return {"deleted": True}


@router.post("/release-management/third-party/dependency-governance/archive")
async def archive_third_party_dependency_governance(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    branch: str | None = Query(None),
    days: int = Query(30, ge=1, le=365),
    format: str = Query("xlsx", pattern="^(xlsx|pdf)$"),
):
    from release_management.dependency_governance_service import (
        archive_dependency_governance_report,
    )

    try:
        return await archive_dependency_governance_report(
            db,
            workflow_id=workflow_id,
            branch=branch,
            days=days,
            format=format,
            generated_by=getattr(current_user, "username", None),
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(503, f"归档治理报告失败：{exc}") from exc


@router.post("/release-management/third-party/dependency-governance/cleanup")
async def cleanup_third_party_dependency_governance_reports(
    db: DbSession,
    current_user: CurrentUser,
    retention_days: int = Query(30, ge=1, le=3650),
    max_files: int = Query(100, ge=1, le=10000),
):
    from release_management.dependency_governance_service import (
        cleanup_governance_reports,
    )

    return cleanup_governance_reports(
        retention_days=retention_days,
        max_files=max_files,
    )


@router.get("/release-management/third-party/baselines/auto")
async def list_auto_baselines(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(..., description="发布件工作流 ID"),
):
    """列出由最近绿色构建自动推导的软基线候选。"""
    return await ThirdPartyService(db).list_auto_baselines(workflow_id)


@router.post("/release-management/third-party/baselines")
async def create_or_update_baseline(
    db: DbSession,
    current_user: CurrentUser,
    data: dict,
):
    tp = ThirdPartyService(db)
    return await tp.create_or_update_baseline(
        data, changed_by=getattr(current_user, "username", None)
    )


@router.get("/release-management/third-party/baselines/export")
async def export_baselines(
    db: DbSession,
    current_user: CurrentUser,
    template: bool = Query(False),
):
    """导出基线数据，或下载空白导入模板"""
    data = await ThirdPartyService(db).export_baselines(template=template)
    filename = (
        "third_party_baseline_template.xlsx"
        if template
        else f"third_party_baselines_{datetime.now(UTC).strftime('%Y%m%d%H%M%S')}.xlsx"
    )
    return StreamingResponse(
        BytesIO(data),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@router.post("/release-management/third-party/baselines/import/preview")
async def preview_baseline_import(
    db: DbSession,
    current_user: CurrentUser,
    file: UploadFile = File(...),
):
    """解析上传的 xlsx/csv，返回预览与冲突信息（不落库）"""
    content = await file.read()
    if not content:
        raise HTTPException(400, "上传文件为空")
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(400, "文件过大，最大支持 10MB")
    try:
        return await ThirdPartyService(db).preview_baseline_import(
            content, file.filename or ""
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    except Exception as exc:  # noqa: BLE001
        logger.error(f"Baseline import preview failed: {exc}")
        raise HTTPException(400, f"文件解析失败: {exc}")


@router.post("/release-management/third-party/baselines/import/commit")
async def commit_baseline_import(
    db: DbSession,
    current_user: CurrentUser,
    payload: dict[str, Any] = Body(...),
):
    """按预览/编辑结果导入基线，支持 skip/update/merge 策略"""
    rows = payload.get("rows") or []
    if not rows:
        raise HTTPException(400, "没有可导入的数据")
    default_action = str(payload.get("default_action") or "merge")
    try:
        return await ThirdPartyService(db).commit_baseline_import(rows, default_action)
    except Exception as exc:  # noqa: BLE001
        logger.error(f"Baseline import commit failed: {exc}")
        raise HTTPException(500, f"基线导入失败: {exc}")


@router.delete("/release-management/third-party/baselines/{baseline_id}")
async def delete_baseline(
    db: DbSession,
    current_user: CurrentUser,
    baseline_id: int,
):
    tp = ThirdPartyService(db)
    return await tp.delete_baseline(baseline_id)


@router.get("/release-management/third-party/compliance")
async def get_compliance(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int = Query(...),
):
    tp = ThirdPartyService(db)
    return await tp.get_compliance_check(run_id)


@router.get("/release-management/third-party/runs")
async def list_third_party_runs(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(None),
    limit: int = Query(50, ge=1, le=200),
    branch: str = Query(None),
):
    """列出已同步三方件数据的构建执行"""
    tp = ThirdPartyService(db)
    return await tp.list_runs_with_third_party(workflow_id, limit, branch)


@router.get("/release-management/third-party/branches")
async def list_third_party_branches(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
):
    """列出工作流对应的分支（GitHub 优先，降级为已同步执行的分支）"""
    from release_management.branch_preflight_service import list_workflow_branches

    return await list_workflow_branches(db, workflow_id)


@router.post("/release-management/third-party/branch-preflight")
async def run_third_party_branch_preflight(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    branch: str = Query(...),
    refresh: bool = Query(False),
):
    """对「工作流 + 分支」最新提交执行提前预检（不依赖已完成的执行）"""
    from release_management.branch_preflight_service import branch_preflight

    return await branch_preflight(
        db,
        workflow_id=workflow_id,
        branch=branch,
        refresh=refresh,
        created_by=f"branch-preflight:{branch}",
    )


@router.get("/release-management/third-party/branch-overview")
async def get_third_party_branch_overview(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    branch: str = Query(...),
):
    """返回分支当前健康概览（最近观测执行、head 预检结论），不触发采集。"""
    from release_management.branch_preflight_service import branch_overview

    return await branch_overview(db, workflow_id=workflow_id, branch=branch)


@router.post("/release-management/third-party/branch-pr-scan")
async def scan_third_party_branch_prs(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    branch: str = Query(...),
    include_merged: bool = Query(False),
    merged_days: int = Query(1, ge=1, le=7),
    notify: bool = Query(False),
    create_check: bool = Query(False),
):
    """筛查以当前分支为 base 的待合入与近期已合入 PR 的预检风险。"""
    from release_management.branch_preflight_service import scan_branch_prs

    return await scan_branch_prs(
        db,
        workflow_id=workflow_id,
        branch=branch,
        include_merged=include_merged,
        merged_days=merged_days,
        notify=notify,
        create_check=create_check,
        created_by=f"branch-pr-scan:{current_user.username}",
    )


@router.post("/release-management/third-party/dependency-tree/{run_id}/enrich-metrics")
async def enrich_third_party_dependency_metrics(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    """补全依赖树节点的体积与下载量（PyPI / pypistats）。"""
    from release_management.release_metric_service import enrich_run_metrics

    return await enrich_run_metrics(db, run_id)


@router.get("/release-management/third-party/metrics-trend")
async def get_third_party_metrics_trend(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    branch: str = Query(None),
    days: int = Query(30, ge=1, le=180),
    status: str | None = Query(None),
    event: str | None = Query(None),
    offset_days: int = Query(0, ge=0, le=365),
):
    """镜像体积 / 构建时长 / 依赖体积趋势与异常点。"""
    from release_management.release_metric_service import metrics_trend

    return await metrics_trend(
        db,
        workflow_id=workflow_id,
        branch=branch,
        days=days,
        run_status=status,
        event=event,
        offset_days=offset_days,
    )


@router.get("/release-management/third-party/package-trend")
async def get_third_party_package_trend(
    db: DbSession,
    current_user: CurrentUser,
    component_name: str = Query(...),
    granularity: str = Query("month", pattern="^(month|year)$"),
    branch: str | None = Query(None),
):
    """返回单个组件的月度/年度下载量趋势与体积变化。"""
    from release_management.package_trend_service import get_package_trend

    return await get_package_trend(
        db,
        component_name=component_name,
        granularity=granularity,
        branch=branch,
    )


@router.get("/release-management/third-party/run-snapshot/{run_id}")
async def get_third_party_run_snapshot(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    """获取单次执行的三方件版本快照"""
    tp = ThirdPartyService(db)
    snapshot = await tp.get_run_snapshot(run_id)
    if not snapshot:
        raise HTTPException(404, f"构建记录 {run_id} 不存在或无三方件数据")
    return snapshot


@router.get("/release-management/third-party/snapshots/by-commit/{commit_sha}")
async def list_third_party_snapshots_by_commit(
    db: DbSession,
    current_user: CurrentUser,
    commit_sha: str,
    workflow_id: int | None = Query(None),
):
    """按 commit 查询各阶段快照摘要（为后续预检预留）"""
    tp = ThirdPartyService(db)
    return await tp.list_snapshots_by_commit(commit_sha, workflow_id)


@router.get("/release-management/third-party/snapshots/{run_id}")
async def get_third_party_phased_snapshot(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    """获取三阶段聚合快照（与 run-snapshot 同结构，显式标注数据来源）"""
    tp = ThirdPartyService(db)
    snapshot = await tp.get_run_snapshot(run_id)
    if not snapshot:
        raise HTTPException(404, f"构建记录 {run_id} 不存在或无三方件数据")
    return snapshot


@router.get("/release-management/third-party/snapshots/{run_id}/{phase}")
async def get_third_party_snapshot_phase(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
    phase: str,
):
    """获取指定阶段的完整快照条目与来源"""
    tp = ThirdPartyService(db)
    snapshot = await tp.get_snapshot_by_phase(run_id, phase)
    if not snapshot:
        raise HTTPException(404, f"构建记录 {run_id} 的 {phase} 阶段快照不存在")
    return snapshot


@router.get("/release-management/third-party/run-diff/{run_id}")
async def get_third_party_run_diff(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    """对比当前执行与上一次执行的三方件版本差异"""
    tp = ThirdPartyService(db)
    diff = await tp.get_run_diff(run_id)
    if not diff:
        raise HTTPException(404, f"构建记录 {run_id} 不存在或无三方件数据")
    return diff


@router.post("/release-management/third-party/redetect/{run_id}")
async def redetect_third_party(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    """重新拉取指定构建的 Job 日志并补采三方件版本"""
    run = await db.get(ReleaseBuildRun, run_id)
    if not run:
        raise HTTPException(404, f"构建记录 {run_id} 不存在")
    workflow = await db.get(ReleaseWorkflow, run.workflow_id)
    if not workflow:
        raise HTTPException(404, f"工作流 {run.workflow_id} 不存在")

    github = GitHubClient(owner=workflow.repo_owner, repo=workflow.repo_name)
    try:
        jobs = await github.get_job_list(run.github_run_id)
        collector = ReleaseWorkflowCollector(db, github)
        detected = await collector._detect_third_party(run.id, jobs)
        preflight = None
        try:
            preflight = await collector._auto_preflight_if_ready(run.id, force=True)
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"Auto preflight after redetect failed for run {run_id}: {exc}")
    except Exception as e:
        logger.error(f"Failed to redetect third-party for run {run_id}: {e}")
        raise HTTPException(500, f"补采失败: {e}")

    return {
        "run_id": run_id,
        "detected": detected,
        "preflight_status": (preflight or {}).get("status") if preflight else None,
    }


@router.get("/release-management/third-party/dependency-tree/{run_id}")
async def get_dependency_tree(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    """获取已解析的三方件依赖树"""
    service = DependencyTreeService(db)
    tree = await service.get_tree(run_id)
    if not tree:
        raise HTTPException(404, f"构建记录 {run_id} 尚未解析依赖树")
    return tree


@router.post("/release-management/third-party/dependency-tree/{run_id}/resolve")
async def resolve_dependency_tree(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
    max_depth: int = Query(3, ge=1, le=6),
    max_nodes: int = Query(250, ge=10, le=1000),
):
    """解析并持久化三方件依赖树：优先 lockfile 快照，缺失时回退 PyPI metadata"""
    run = await db.get(ReleaseBuildRun, run_id)
    if not run:
        raise HTTPException(404, f"构建记录 {run_id} 不存在")
    service = DependencyTreeService(db)
    try:
        return await service.resolve_tree(
            run_id, max_depth=max_depth, max_nodes=max_nodes
        )
    except Exception as e:
        logger.error(f"Failed to resolve dependency tree for run {run_id}: {e}")
        raise HTTPException(500, f"依赖树解析失败: {e}")


@router.get("/release-management/third-party/dependency-tree/{run_id}/diff")
async def get_dependency_tree_diff(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
    resolve_previous: bool = Query(False),
):
    """对比当前与上一次执行的依赖树（节点级：新增/移除/版本变化）"""
    service = DependencyTreeService(db)
    diff = await service.get_tree_diff(run_id, resolve_previous=resolve_previous)
    if diff is None:
        raise HTTPException(404, f"构建记录 {run_id} 尚未解析依赖树")
    return diff


# ==================== AI Evaluation ====================

@router.post("/release-management/evaluate")
async def trigger_evaluation(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(...),
    evaluation_type: str = Query("trustworthiness", pattern="^(trustworthiness|production_ready|trend|release_readiness)$"),
    period_start: str = Query(None),
    period_end: str = Query(None),
    model_name: str = Query(None),
):
    evaluator = TrustworthinessEvaluator(db)
    try:
        task_id, evaluation, task = await evaluator.evaluate(
            workflow_id=workflow_id,
            evaluation_type=evaluation_type,
            period_start=period_start,
            period_end=period_end,
            model_name=model_name,
            generated_by=current_user.username,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        "task_id": task_id,
        "evaluation_id": evaluation.id,
        "trust_score": evaluation.trust_score,
        "trust_level": evaluation.trust_level,
        "production_ready": evaluation.production_ready,
    }


@router.get("/release-management/evaluations")
async def list_evaluations(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(None),
    evaluation_type: str | None = Query(None),
    start_date: str | None = Query(None),
    end_date: str | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
):
    conditions = []
    if workflow_id:
        conditions.append(ReleaseAIEvaluation.workflow_id == workflow_id)
    if evaluation_type:
        conditions.append(ReleaseAIEvaluation.evaluation_type == evaluation_type)
    if start_date:
        try:
            start_day = date.fromisoformat(start_date)
            conditions.append(ReleaseAIEvaluation.generated_at >= datetime.combine(start_day, time.min))
        except ValueError:
            pass
    if end_date:
        try:
            end_day = date.fromisoformat(end_date)
            conditions.append(
                ReleaseAIEvaluation.generated_at < datetime.combine(end_day + timedelta(days=1), time.min)
            )
        except ValueError:
            pass

    count_stmt = select(func.count(ReleaseAIEvaluation.id))
    if conditions:
        count_stmt = count_stmt.where(*conditions)
    total = (await db.execute(count_stmt)).scalar_one()

    stmt = select(ReleaseAIEvaluation)
    if conditions:
        stmt = stmt.where(*conditions)
    stmt = stmt.order_by(ReleaseAIEvaluation.generated_at.desc()).offset(
        (page - 1) * page_size
    ).limit(page_size)

    result = await db.execute(stmt)
    items = result.scalars().all()

    return {
        "evaluations": [
            {
                "id": e.id,
                "workflow_id": e.workflow_id,
                "evaluation_type": e.evaluation_type,
                "period_start": str(e.period_start) if e.period_start else None,
                "period_end": str(e.period_end) if e.period_end else None,
                "run_count": e.run_count,
                "trust_score": e.trust_score,
                "trust_level": e.trust_level,
                "production_ready": e.production_ready,
                "llm_model": e.llm_model,
                "generated_by": e.generated_by,
                "generated_at": e.generated_at.isoformat() if e.generated_at else None,
            }
            for e in items
        ],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.get("/release-management/evaluations/latest")
async def get_latest_evaluation(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(None),
):
    stmt = select(ReleaseAIEvaluation).order_by(ReleaseAIEvaluation.generated_at.desc()).limit(1)
    if workflow_id:
        stmt = stmt.where(ReleaseAIEvaluation.workflow_id == workflow_id)
    result = await db.execute(stmt)
    e = result.scalar_one_or_none()
    if not e:
        return None
    return await _build_evaluation_detail(e)


@router.get("/release-management/evaluations/{evaluation_id}")
async def get_evaluation_detail(
    db: DbSession,
    current_user: CurrentUser,
    evaluation_id: int,
):
    e = await db.get(ReleaseAIEvaluation, evaluation_id)
    if not e:
        raise HTTPException(404, "评估报告不存在")
    return await _build_evaluation_detail(e)


async def _build_evaluation_detail(e) -> dict:
    import json
    return {
        "id": e.id,
        "workflow_id": e.workflow_id,
        "evaluation_type": e.evaluation_type,
        "period_start": str(e.period_start) if e.period_start else None,
        "period_end": str(e.period_end) if e.period_end else None,
        "run_count": e.run_count,
        "trust_score": e.trust_score,
        "trust_level": e.trust_level,
        "production_ready": e.production_ready,
        "llm_model": e.llm_model,
        "executive_summary": e.executive_summary,
        "findings": json.loads(e.findings) if e.findings else [],
        "recommendations": json.loads(e.recommendations) if e.recommendations else [],
        "risk_factors": json.loads(e.risk_factors) if e.risk_factors else [],
        "data_quality_issues": json.loads(e.data_quality_issues) if e.data_quality_issues else [],
        "report_content": e.report_content,
        "generated_by": e.generated_by,
        "generated_at": e.generated_at.isoformat() if e.generated_at else None,
    }


# ==================== Export ====================


async def _load_export_data(
    db: DbSession, workflow_ids: list[int], limit: int = 100
) -> tuple[str, dict, list[dict], list[dict]]:
    """Load shared data for PDF/Excel export: (workflow_name, overview, runs, groups)"""
    from release_management.analyzer import ReleaseAnalyzer

    svc = ReleaseManagementService(db, _make_github())
    overview = await svc.get_overview(workflow_ids=workflow_ids, days_back=30)

    runs_data = await svc.get_runs(workflow_ids=workflow_ids, page=1, page_size=500)
    runs = runs_data.get("runs", [])

    wf_result = await db.execute(
        select(ReleaseWorkflow.workflow_name)
        .where(ReleaseWorkflow.id.in_(workflow_ids))
        .limit(1)
    )
    wf_name = wf_result.scalar_one_or_none() or "构建分析"

    run_records = (await db.execute(
        select(ReleaseBuildRun)
        .where(ReleaseBuildRun.workflow_id.in_(workflow_ids))
        .order_by(ReleaseBuildRun.created_at_remote.desc())
        .limit(limit)
    )).scalars().all()

    analyzer = ReleaseAnalyzer(db)
    all_groups = []
    for rec in run_records:
        detail = await analyzer.get_run_detail(rec.id)
        if detail:
            all_groups.extend(detail.get("groups", []))

    return wf_name, overview, runs, all_groups


def _build_report_kwargs(
    workflow_name: str, overview: dict, runs: list[dict], groups: list[dict]
) -> dict:
    """Build keyword dict for generate_pdf / generate_excel calls."""
    return {
        "workflow_name": workflow_name,
        "stats": overview.get("stats", {}),
        "runs": runs,
        "groups": groups,
        "failed_runs": [r for r in runs if r.get("status") == "failure"],
        "evaluation": overview.get("evaluation"),
        "timeline": overview.get("timeline", []),
        "phase_data": overview.get("phase_data", []),
        "target_data": overview.get("target_data", []),
        "arch_data": overview.get("arch_data", []),
        "step_data": overview.get("step_data", []),
        "run_breakdown": overview.get("run_breakdown", []),
    }


@router.post("/release-management/export/excel")
async def export_excel(
    db: DbSession,
    current_user: CurrentUser,
    workflow_ids: str = Query(None),
    days_back: int = Query(30, ge=1, le=365),
):
    from io import BytesIO

    ids = [int(x.strip()) for x in workflow_ids.split(",") if x.strip()] if workflow_ids else None
    ids = ids or [r[0] for r in (await db.execute(
        select(ReleaseWorkflow.id).where(ReleaseWorkflow.enabled)
    )).all()]

    wf_name, overview, runs, all_groups = await _load_export_data(db, ids)

    rg = ReportGenerator()
    excel_bytes = await rg.generate_excel(**_build_report_kwargs(wf_name, overview, runs, all_groups))

    return StreamingResponse(
        BytesIO(excel_bytes),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=release_build_analysis_{datetime.now(UTC).strftime('%Y%m%d%H%M%S')}.xlsx"},
    )


@router.post("/release-management/export/pdf")
async def export_pdf(
    db: DbSession,
    current_user: CurrentUser,
    days_back: int = Query(30, ge=1, le=365),
    workflow_ids: str | None = Query(None),
):
    """导出 PDF 分析报告"""
    from io import BytesIO

    ids = [int(x.strip()) for x in workflow_ids.split(",") if x.strip()] if workflow_ids else None
    ids = ids or [r[0] for r in (await db.execute(
        select(ReleaseWorkflow.id).where(ReleaseWorkflow.enabled)
    )).all()]

    wf_name, overview, runs, all_groups = await _load_export_data(db, ids)

    rg = ReportGenerator()
    pdf_bytes, filename = await rg.generate_pdf(**_build_report_kwargs(wf_name, overview, runs, all_groups))

    return StreamingResponse(
        BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )

# ==================== 配套关系规则库 ====================

@router.get("/release-management/compat/rules/summary")
async def get_compat_rule_summary(
    db: DbSession,
    current_user: CurrentUser,
):
    """规则数量按状态/来源/严重级别统计"""
    return await CompatRuleStore(db).summary()


@router.get("/release-management/compat/rules")
async def list_compat_rules(
    db: DbSession,
    current_user: CurrentUser,
    status: str | None = Query(None),
    relation: str | None = Query(None),
    source: str | None = Query(None),
    severity: str | None = Query(None),
    component: str | None = Query(None),
    keyword: str | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
):
    """规则列表，支持筛选与分页"""
    return await CompatRuleStore(db).list_rules(
        status=status,
        relation=relation,
        source=source,
        severity=severity,
        component=component,
        keyword=keyword,
        page=page,
        page_size=page_size,
    )


@router.post("/release-management/compat/rules")
async def create_compat_rule(
    db: DbSession,
    current_user: CurrentUser,
    data: dict[str, Any] = Body(...),
):
    """新增规则，默认 draft；重复或非法规则返回 400"""
    try:
        return await CompatRuleStore(db).create_rule(data, current_user.username)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.get("/release-management/compat/rules/template")
async def download_compat_rule_template(
    db: DbSession,
    current_user: CurrentUser,
):
    """下载规则导入 Excel 模板"""
    data = build_template_xlsx()
    return StreamingResponse(
        BytesIO(data),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": "attachment; filename=release_compat_rules_template.xlsx"
        },
    )


@router.post("/release-management/compat/rules/import/preview")
async def preview_compat_rule_import(
    db: DbSession,
    current_user: CurrentUser,
    file: UploadFile = File(...),
):
    """上传 CSV/XLSX 并生成预览，不落库"""
    content = await file.read()
    if not content:
        raise HTTPException(400, "上传文件为空")
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(400, "文件过大，最大支持 10MB")
    try:
        return await CompatRuleStore(db).preview_import(content, file.filename or "")
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.post("/release-management/compat/rules/import/commit")
async def commit_compat_rule_import(
    db: DbSession,
    current_user: CurrentUser,
    payload: dict[str, Any] = Body(...),
):
    """按预览结果导入规则，支持 skip/update/merge"""
    rows = payload.get("rows") or []
    if not rows:
        raise HTTPException(400, "没有可导入的数据")
    default_action = str(payload.get("default_action") or "merge")
    return await CompatRuleStore(db).commit_import(
        rows,
        default_action=default_action,
        username=current_user.username,
    )


@router.post("/release-management/compat/rules/mine")
async def mine_compat_rules(
    db: DbSession,
    current_user: CurrentUser,
    body: dict = Body(default_factory=dict),
):
    workflow_id = body.get("workflow_id")
    if workflow_id is not None:
        try:
            workflow_id = int(workflow_id)
        except (TypeError, ValueError):
            raise HTTPException(400, "workflow_id 必须是整数")
    try:
        days = int(body.get("days", 90))
        min_support = int(body.get("min_support", 5))
    except (TypeError, ValueError):
        raise HTTPException(400, "days 和 min_support 必须是整数")
    if days < 1 or min_support < 1:
        raise HTTPException(400, "days 和 min_support 必须大于 0")
    return await RuleMiningService(db).mine(
        workflow_id=workflow_id,
        days=days,
        min_support=min_support,
    )


@router.get("/release-management/compat/rules/candidates")
async def list_rule_candidates(
    db: DbSession,
    current_user: CurrentUser,
    status: str | None = Query(None),
    limit: int = Query(100, ge=1, le=500),
):
    return await RuleMiningService(db).list_candidates(status=status, limit=limit)


@router.post("/release-management/compat/rules/candidates/{candidate_id}/accept")
async def accept_rule_candidate(
    db: DbSession,
    current_user: CurrentUser,
    candidate_id: int,
):
    try:
        return await RuleMiningService(db).accept(candidate_id, current_user.username)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.post("/release-management/compat/rules/candidates/{candidate_id}/reject")
async def reject_rule_candidate(
    db: DbSession,
    current_user: CurrentUser,
    candidate_id: int,
):
    try:
        return await RuleMiningService(db).reject(candidate_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.get("/release-management/compat/rules/{rule_id}")
async def get_compat_rule(
    db: DbSession,
    current_user: CurrentUser,
    rule_id: int,
):
    rule = await CompatRuleStore(db).get_rule(rule_id)
    if not rule:
        raise HTTPException(404, f"规则 {rule_id} 不存在")
    return CompatRuleStore.to_dict(rule)


@router.put("/release-management/compat/rules/{rule_id}")
async def update_compat_rule(
    db: DbSession,
    current_user: CurrentUser,
    rule_id: int,
    data: dict[str, Any] = Body(...),
):
    try:
        result = await CompatRuleStore(db).update_rule(rule_id, data, current_user.username)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    if not result:
        raise HTTPException(404, f"规则 {rule_id} 不存在")
    return result


@router.post("/release-management/repair-durations")
async def repair_release_run_durations(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int | None = Query(None),
    days: int = Query(90, ge=1, le=365),
    limit: int = Query(200, ge=1, le=1000),
    only_inconsistent: bool = Query(False),
):
    """按 GitHub 的 completed_at 修正历史构建耗时。"""
    from release_management.collector import repair_run_durations

    return await repair_run_durations(
        db,
        workflow_id=workflow_id,
        days=days,
        limit=limit,
        only_inconsistent=only_inconsistent,
    )


@router.delete("/release-management/compat/rules/{rule_id}")
async def deprecate_compat_rule(
    db: DbSession,
    current_user: CurrentUser,
    rule_id: int,
):
    """停用规则（软删除为 deprecated）"""
    result = await CompatRuleStore(db).set_status(rule_id, "deprecated", current_user.username)
    if not result:
        raise HTTPException(404, f"规则 {rule_id} 不存在")
    return result


@router.post("/release-management/compat/rules/{rule_id}/activate")
async def activate_compat_rule(
    db: DbSession,
    current_user: CurrentUser,
    rule_id: int,
):
    try:
        result = await CompatRuleStore(db).set_status(rule_id, "active", current_user.username)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    if not result:
        raise HTTPException(404, f"规则 {rule_id} 不存在")
    return result


@router.post("/release-management/compat/rules/{rule_id}/deprecate")
async def set_compat_rule_deprecated(
    db: DbSession,
    current_user: CurrentUser,
    rule_id: int,
):
    result = await CompatRuleStore(db).set_status(rule_id, "deprecated", current_user.username)
    if not result:
        raise HTTPException(404, f"规则 {rule_id} 不存在")
    return result

# ==================== 配套预检 ====================

@router.post("/release-management/preflight")
async def run_preflight(
    db: DbSession,
    current_user: CurrentUser,
    data: dict[str, Any] = Body(...),
):
    """按 run 或 workflow+commit 触发预检"""
    service = PreflightService(db)
    env_context = data.get("env_context") or None
    run_id = data.get("run_id")
    if run_id is not None:
        result = await service.preflight_by_run(
            int(run_id), env_override=env_context, created_by=current_user.username
        )
    else:
        workflow_id = data.get("workflow_id")
        commit_sha = data.get("commit_sha")
        if workflow_id is None or not commit_sha:
            raise HTTPException(400, "需要 run_id 或 workflow_id + commit_sha")
        result = await service.preflight_by_commit(
            int(workflow_id),
            str(commit_sha),
            env_override=env_context,
            pr_number=data.get("pr_number"),
            created_by=current_user.username,
        )
    if not result:
        raise HTTPException(404, "未找到可用于预检的快照")
    return result


@router.get("/release-management/preflight")
async def list_preflight_results(
    db: DbSession,
    current_user: CurrentUser,
    commit_sha: str | None = Query(None),
    run_id: int | None = Query(None),
    workflow_id: int | None = Query(None),
    limit: int = Query(20, ge=1, le=100),
):
    return await PreflightService(db).list_preflights(
        commit_sha=commit_sha,
        run_id=run_id,
        workflow_id=workflow_id,
        limit=limit,
    )


@router.get("/release-management/preflight/{preflight_id}")
async def get_preflight_result(
    db: DbSession,
    current_user: CurrentUser,
    preflight_id: int,
):
    result = await PreflightService(db).get_preflight(preflight_id)
    if not result:
        raise HTTPException(404, f"预检结果 {preflight_id} 不存在")
    return result


@router.get("/release-management/runs/{run_id}/compat-findings")
async def get_run_compat_findings(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    return await PreflightService(db).get_run_findings(run_id)


@router.get("/release-management/snapshots/{snapshot_id}/compat-findings")
async def get_snapshot_compat_findings(
    db: DbSession,
    current_user: CurrentUser,
    snapshot_id: int,
):
    return await PreflightService(db).get_snapshot_findings(snapshot_id)


@router.get("/release-management/gate/config")
async def list_gate_configs(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int | None = Query(None),
    repo_owner: str | None = Query(None),
    repo_name: str | None = Query(None),
):
    return await GateStore(db).list_configs(workflow_id, repo_owner, repo_name)


@router.put("/release-management/gate/config")
async def upsert_gate_config(
    db: DbSession,
    current_user: CurrentUser,
    body: dict = Body(...),
):
    mode = str(body.get("mode") or "warn").strip().lower()
    if mode not in VALID_MODES:
        raise HTTPException(400, f"mode 必须是 {sorted(VALID_MODES)} 之一")
    try:
        min_confidence = float(body.get("min_confidence", 0.8))
    except (TypeError, ValueError):
        raise HTTPException(400, "min_confidence 必须是数字")
    if not 0 <= min_confidence <= 1:
        raise HTTPException(400, "min_confidence 必须在 0~1 之间")
    exempt_labels = body.get("exempt_labels") or []
    if not isinstance(exempt_labels, list):
        raise HTTPException(400, "exempt_labels 必须是字符串数组")
    block_finding_types = body.get("block_finding_types") or []
    if not isinstance(block_finding_types, list):
        raise HTTPException(400, "block_finding_types 必须是字符串数组")
    workflow_id = body.get("workflow_id")
    if workflow_id is not None:
        try:
            workflow_id = int(workflow_id)
        except (TypeError, ValueError):
            raise HTTPException(400, "workflow_id 必须是整数")
    repo_owner = str(body.get("repo_owner") or "").strip() or None
    repo_name = str(body.get("repo_name") or "").strip() or None
    if repo_name and not repo_owner:
        raise HTTPException(400, "repo_name 需要同时提供 repo_owner")
    return await GateStore(db).upsert_config(
        repo_owner=repo_owner,
        repo_name=repo_name,
        workflow_id=workflow_id,
        branch_pattern=str(body.get("branch_pattern") or ""),
        mode=mode,
        min_confidence=min_confidence,
        exempt_labels=[str(item) for item in exempt_labels],
        block_finding_types=[str(item) for item in block_finding_types],
        notes=body.get("notes"),
        user=current_user.username,
    )


@router.post("/release-management/gate/evaluate")
async def evaluate_gate_decision(
    db: DbSession,
    current_user: CurrentUser,
    body: dict = Body(...),
):
    preflight_id = body.get("preflight_id")
    if preflight_id is None:
        raise HTTPException(400, "缺少 preflight_id")
    labels = body.get("labels")
    if labels is not None and not isinstance(labels, list):
        raise HTTPException(400, "labels 必须是字符串数组")
    result = await evaluate_gate(
        db,
        int(preflight_id),
        labels=[str(item) for item in labels] if labels is not None else None,
        github=GitHubAPIService(),
    )
    if not result:
        raise HTTPException(404, f"预检结果 {preflight_id} 不存在")
    return result


@router.post("/release-management/gate/apply")
async def apply_gate_decision(
    db: DbSession,
    current_user: CurrentUser,
    body: dict = Body(...),
):
    preflight_id = body.get("preflight_id")
    if preflight_id is None:
        raise HTTPException(400, "缺少 preflight_id")
    labels = body.get("labels")
    if labels is not None and not isinstance(labels, list):
        raise HTTPException(400, "labels 必须是字符串数组")
    result = await apply_gate(
        db,
        int(preflight_id),
        writeback=bool(body.get("writeback", True)),
        labels=[str(item) for item in labels] if labels is not None else None,
        user=current_user.username,
        github=GitHubAPIService(),
    )
    if not result:
        raise HTTPException(404, f"预检结果 {preflight_id} 不存在")
    return result


@router.get("/release-management/gate/decisions")
async def list_gate_decisions(
    db: DbSession,
    current_user: CurrentUser,
    commit_sha: str | None = Query(None),
    pr_number: int | None = Query(None),
    run_id: int | None = Query(None),
    workflow_id: int | None = Query(None),
    limit: int = Query(20, ge=1, le=100),
):
    return await GateStore(db).list_decisions(
        commit_sha=commit_sha,
        pr_number=pr_number,
        run_id=run_id,
        workflow_id=workflow_id,
        limit=limit,
    )


@router.get("/release-management/runs/{run_id}/attribution")
async def get_run_attribution(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    return await AttributionService(db).get_by_run(run_id)


@router.post("/release-management/runs/{run_id}/attribution/recompute")
async def recompute_run_attribution(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
    body: dict = Body(default_factory=dict),
):
    result = await AttributionService(db).recompute(
        run_id,
        include_github=bool(body.get("include_github", True)),
        log_text=body.get("log_text"),
    )
    if result is None:
        raise HTTPException(404, f"构建执行 {run_id} 不存在")
    return result


@router.get("/release-management/attribution/{attribution_id}")
async def get_attribution_detail(
    db: DbSession,
    current_user: CurrentUser,
    attribution_id: int,
):
    result = await AttributionService(db).get(attribution_id)
    if not result:
        raise HTTPException(404, f"溯源结果 {attribution_id} 不存在")
    return result


@router.post("/release-management/attribution/{attribution_id}/explain")
async def explain_attribution(
    db: DbSession,
    current_user: CurrentUser,
    attribution_id: int,
    body: dict = Body(default_factory=dict),
):
    try:
        result = await LLMAnalysisService(db).analyze(
            attribution_id,
            user=current_user.username,
            model=body.get("model"),
        )
    except LLMUnavailable as exc:
        raise HTTPException(400, str(exc))
    except LLMOutputError as exc:
        raise HTTPException(502, str(exc))
    if not result:
        raise HTTPException(404, f"溯源结果 {attribution_id} 不存在")
    return result


@router.get("/release-management/attribution/{attribution_id}/explain")
async def get_attribution_explanation(
    db: DbSession,
    current_user: CurrentUser,
    attribution_id: int,
):
    result = await LLMAnalysisService(db).get_latest(attribution_id)
    if not result:
        raise HTTPException(404, "暂无 LLM 分析结果")
    return result


@router.get("/release-management/runs/{run_id}/runtime-signals")
async def get_runtime_signals(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
):
    return await RuntimeSignalService(db).list_by_run(run_id)


@router.post("/release-management/runs/{run_id}/runtime-signals/recompute")
async def recompute_runtime_signals(
    db: DbSession,
    current_user: CurrentUser,
    run_id: int,
    body: dict = Body(default_factory=dict),
):
    log_text = body.get("log_text")
    log_texts = body.get("log_texts")
    if log_texts is not None and not isinstance(log_texts, list):
        raise HTTPException(400, "log_texts 必须是字符串数组")
    texts = [str(item) for item in log_texts] if log_texts else []
    if log_text:
        texts.append(str(log_text))
    if not texts:
        raise HTTPException(400, "请提供 log_text 或 log_texts")
    return await RuntimeSignalService(db).detect(run_id, texts)


@router.get("/release-management/third-party/preflight-metrics")
async def get_preflight_metrics(
    db: DbSession,
    current_user: CurrentUser,
    workflow_id: int = Query(..., description="发布件工作流 ID"),
    days: int = Query(30, ge=1, le=365, description="统计窗口天数"),
):
    """预检准确率：预测 block 与实际构建失败的对比。"""
    return await PreflightMetricsService(db).metrics(workflow_id, days)


@router.get("/release-management/runtime-config")
async def get_release_runtime_config(db: DbSession, current_user: CurrentUser):
    """发布件运行时配置（页面可改，DB 优先于 env）。"""
    return await get_runtime_config(db)


@router.put("/release-management/runtime-config")
async def update_release_runtime_config(
    db: DbSession,
    current_user: CurrentUser,
    body: dict = Body(default_factory=dict),
):
    return await save_runtime_config(db, body)


@router.get("/release-management/exemptions")
async def get_release_exemptions(db: DbSession, current_user: CurrentUser):
    """列出发布件门禁豁免（含已过期项，active 字段标识是否生效）。"""
    return await list_exemptions(db)


@router.post("/release-management/exemptions")
async def create_release_exemption(
    db: DbSession,
    current_user: CurrentUser,
    body: dict = Body(default_factory=dict),
):
    approved_by = (
        getattr(current_user, "username", None)
        or getattr(current_user, "email", None)
        or "unknown"
    )
    try:
        return await create_exemption(
            db,
            scope_type=str(body.get("scope_type") or "global"),
            scope_value=str(body.get("scope_value") or ""),
            reason=str(body.get("reason") or ""),
            approved_by=str(approved_by),
            rule=str(body.get("rule") or ""),
            days=int(body.get("days") or 7),
        )
    except (TypeError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc


@router.delete("/release-management/exemptions/{exemption_id}")
async def delete_release_exemption(
    db: DbSession,
    current_user: CurrentUser,
    exemption_id: str,
):
    if not await revoke_exemption(db, exemption_id):
        raise HTTPException(404, "豁免不存在")
    return {"revoked": True}


@router.get("/release-management/upstream-matrix")
async def get_upstream_matrix(db: DbSession, current_user: CurrentUser):
    """获取离线导入的上游支持矩阵。"""
    return {"entries": await load_matrix_entries(db)}


@router.put("/release-management/upstream-matrix")
async def update_upstream_matrix(
    db: DbSession,
    current_user: CurrentUser,
    body: dict = Body(default_factory=dict),
):
    raw = body.get("entries") if isinstance(body, dict) else body
    return {"entries": await save_matrix_entries(db, raw)}


@router.post("/release-management/upstream-matrix/sync")
async def sync_upstream_matrix(
    db: DbSession,
    current_user: CurrentUser,
    body: dict = Body(default_factory=dict),
):
    """从仓库文件同步上游矩阵（JSON 数组或 {entries}）。"""
    try:
        entries = await sync_from_repository(
            db,
            owner=str(body.get("owner") or settings.GITHUB_OWNER),
            repo=str(body.get("repo") or settings.GITHUB_REPO),
            path=str(body.get("path") or ".github/compat-matrix.json"),
            ref=body.get("ref") or None,
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(502, f"同步上游矩阵失败: {exc}") from exc
    return {"entries": entries}


@router.post("/release-management/webhooks/github")
async def github_webhook(db: DbSession, request: Request):
    """GitHub Webhook：PR/push 触发 commit 预检。

    需配置 GITHUB_WEBHOOK_SECRET（fail-closed）；GitHub 侧需设置
    Content-Type: application/json 与相同的 secret，事件选择
    Pull requests 与 Pushes。
    """
    if not settings.GITHUB_WEBHOOK_SECRET:
        raise HTTPException(503, "未配置 GITHUB_WEBHOOK_SECRET，已拒绝 webhook 请求")
    body = await request.body()
    signature = request.headers.get("x-hub-signature-256")
    if not verify_signature(settings.GITHUB_WEBHOOK_SECRET, body, signature):
        raise HTTPException(401, "Webhook 签名校验失败")
    try:
        payload = json.loads(body or b"{}")
    except json.JSONDecodeError as exc:
        raise HTTPException(400, "Webhook 载荷不是合法 JSON") from exc
    event = request.headers.get("x-github-event")
    runtime = await get_runtime_config(db)
    return await handle_webhook(
        db, event, payload, background=bool(runtime.get("webhook_async"))
    )
