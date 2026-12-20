from datetime import UTC, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from fastapi import Path as ApiPath
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from api.deps import CurrentAdminUser, CurrentUser, DbSession
from api.v1.daily_analysis import router as analysis_router
from daily_pipeline.case_recommendation.service import (
    RecommendationConflict,
    recommendation_preview,
    scan_recommendations,
)
from daily_pipeline.case_rerun import rerun_daily_case
from daily_pipeline.cases import CaseRecommendationSchedule, CatalogSourceError, DailyCaseService
from daily_pipeline.collection import DailyCollectionService
from daily_pipeline.collection_source import CollectionSourceError
from daily_pipeline.dispatch import trigger_daily_pipeline
from daily_pipeline.history import DailyTriggerHistoryService
from daily_pipeline.notification_config import (
    failure_notification_config,
    notification_config,
    save_failure_notification_config,
    save_notification_config,
)
from daily_pipeline.notification_consumption import DailyNotificationConsumptionService
from daily_pipeline.notification_recipients import DailyNotificationRecipientService
from daily_pipeline.overview import daily_overview
from daily_pipeline.processing_rollback import rollback_processing_node, rollback_version_stage
from daily_pipeline.shared_processing import share_processing_flow, unshare_processing_flow
from daily_pipeline.source_recommendation import SourceRecommendation, get_source_recommendation
from daily_pipeline.tracking import DailyTrackingService, ManualInputError
from daily_pipeline.trigger_config import (
    DEFAULT_TIMEZONE,
    TRIGGER_TASK,
    check_trigger_connection,
    preview_schedule,
    save_trigger_config,
    trigger_config,
)
from daily_pipeline.version_resolution import submit_version_action
from daily_pipeline.workflow_config import WorkflowSyncBusy, sync_daily_workflow
from daily_pipeline.workflow_rerun import rerun_failed_workflow
from infrastructure.clients.daily_pipeline_scheduler import SchedulerUpdateError
from infrastructure.core.github_audit import (
    GITHUB_AUDIT_UNAVAILABLE_MESSAGE,
    GitHubAuditUnavailable,
)
from infrastructure.persistence.daily_pipeline_cases import DailyCaseRepository
from infrastructure.persistence.daily_pipeline_collection import DailyCollectionRepository
from infrastructure.persistence.daily_pipeline_history import DailyTriggerHistoryRepository
from infrastructure.persistence.daily_pipeline_notifications import (
    DailyNotificationOutboxRepository,
    DailyNotificationRecipientRepository,
)
from infrastructure.persistence.daily_pipeline_schedules import read_schedule
from tooling.parsers.workflow_dispatch import WorkflowInputValue

router = APIRouter(prefix="/daily-pipeline", tags=["Daily 流水线"])
router.include_router(analysis_router)

_SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")


def _parse_daily_filter_timestamp(value: str | None) -> float | None:
    text = (value or "").strip()
    if not text:
        return None
    normalized = text.replace("Z", "+00:00") if text.endswith("Z") else text
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
            try:
                dt = datetime.strptime(text, fmt)
                break
            except ValueError:
                continue
        else:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_SHANGHAI_TZ)
    return dt.astimezone(UTC).timestamp()


def _failed_case_display_name(row: dict) -> str:
    name = str(row.get("name") or "")
    hardware = str(row.get("hardware") or "")
    vllm_version = row.get("vllmVersion")
    if hardware.upper() == "CPU" and vllm_version:
        return f"{name} ({vllm_version})"
    return name


def _failed_case_issue_value(row: dict) -> str:
    issue = row.get("issue")
    if not isinstance(issue, dict) or issue.get("number") is None:
        return "—"
    state_label = "open" if issue.get("state") == "open" else "close"
    return f"#{issue['number']}-{state_label}"


def _failed_case_processing_result(row: dict) -> str:
    progress = row.get("processingProgress")
    if progress == "已结束":
        return "已结束"
    if progress == "已解决":
        return "成功"
    if progress == "未解决":
        return "失败"
    return "执行中"


@router.get("/overview")
async def overview(user: CurrentUser, db: DbSession, days: Annotated[int, Query(ge=7, le=14)] = 14):
    if days not in (7, 14):
        raise HTTPException(422, "统计范围支持 7 天或 14 天")
    return await daily_overview(db, days)


@router.get("/source-ref-recommendation")
async def source_ref_recommendation(
    db: DbSession, _: CurrentUser, branch: Annotated[str, Query(min_length=1, max_length=255)],
    repository: Annotated[str | None, Query(min_length=1, max_length=255)] = None,
) -> SourceRecommendation:
    recommendation = await get_source_recommendation(db, branch, repository=repository)
    if recommendation is None:
        raise HTTPException(status_code=404, detail="该源码分支暂无可用的 Daily 推荐 SHA")
    return recommendation


def get_case_service(db: DbSession) -> DailyCaseService:
    return DailyCaseService(DailyCaseRepository(db))


CaseService = Annotated[DailyCaseService, Depends(get_case_service)]


def get_history_service(db: DbSession) -> DailyTriggerHistoryService:
    return DailyTriggerHistoryService(DailyTriggerHistoryRepository(db))


HistoryService = Annotated[DailyTriggerHistoryService, Depends(get_history_service)]


class HistoryIds(BaseModel):
    ids: set[Annotated[int, Field(gt=0)]] = Field(min_length=1)


class ManualTriggerInput(BaseModel):
    includeInRecommendation: bool = True


@router.post("/trigger")
async def manual_trigger(user: CurrentAdminUser, db: DbSession, body: ManualTriggerInput | None = None):
    try:
        return await trigger_daily_pipeline(db, include_in_recommendation=body.includeInRecommendation if body else True)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/trigger-history")
async def list_trigger_history(
    user: CurrentUser,
    service: HistoryService,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 5,
):
    return await service.list_history(page, page_size)


@router.get("/trigger-history/{history_id}")
async def get_trigger_history(
    history_id: Annotated[int, ApiPath(gt=0)], user: CurrentUser, service: HistoryService,
):
    try:
        return await service.get_history(history_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.delete("/trigger-history")
async def delete_trigger_history(body: HistoryIds, user: CurrentAdminUser, service: HistoryService):
    return await service.delete_history(body.ids)


class RecommendedCase(BaseModel):
    name: str
    hardware: str


class CaseSelection(BaseModel):
    nightlyCaseIds: list[str]
    agentRecommendationEnabled: Annotated[bool, Field(strict=True)] | None = None
    agentRecommendationSchedule: CaseRecommendationSchedule | None = None
    limitChanges: dict[str, Annotated[int, Field(ge=0, strict=True)] | None] | None = None


CaseStatus = Literal["启用", "禁用"]
TagName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class CaseIds(BaseModel):
    ids: set[str] = Field(min_length=1)


class CaseStatusUpdate(CaseIds):
    status: CaseStatus


class CaseEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tags: list[TagName] | None = Field(default=None, min_length=1)
    status: CaseStatus | None = None


class ScheduleInput(BaseModel):
    cron: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class TriggerTokenInput(BaseModel):
    githubToken: SecretStr | None = Field(default=None, max_length=4096)


class TriggerConfigInput(TriggerTokenInput):
    cron: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None
    workflowInputs: dict[str, WorkflowInputValue] | None = None


@router.post("/trigger-config/test-connection")
async def test_connection(body: TriggerTokenInput, user: CurrentAdminUser, db: DbSession):
    token = body.githubToken.get_secret_value().strip() if body.githubToken else None
    try:
        return await check_trigger_connection(db, token)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except httpx.HTTPStatusError as exc:
        messages = {
            401: "GitHub Token 无效或已过期",
            403: "GitHub 拒绝访问，请检查授权或 API 限额",
            404: "目标仓库或工作流不存在，或 Token 无权访问",
            429: "GitHub 请求受限，请稍后重试",
        }
        raise HTTPException(502, messages.get(exc.response.status_code, "GitHub 服务响应异常")) from exc
    except httpx.RequestError as exc:
        raise HTTPException(502, "无法连接 GitHub，请稍后重试") from exc


@router.get("/trigger-config")
async def get_trigger_config(user: CurrentUser, db: DbSession):
    return await trigger_config(db)


@router.put("/trigger-config")
async def update_trigger_config(body: TriggerConfigInput, user: CurrentAdminUser, db: DbSession):
    token = body.githubToken.get_secret_value().strip() if body.githubToken else None
    try:
        return await save_trigger_config(db, body.cron, token, body.workflowInputs)
    except SchedulerUpdateError as exc:
        raise HTTPException(503, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/trigger-config/sync-workflow")
async def sync_trigger_workflow(user: CurrentAdminUser, db: DbSession):
    try:
        await sync_daily_workflow(db)
        return await trigger_config(db)
    except WorkflowSyncBusy as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "无法从 GitHub 读取 Daily Workflow") from exc
    except GitHubAuditUnavailable as exc:
        raise HTTPException(503, GITHUB_AUDIT_UNAVAILABLE_MESSAGE) from exc


@router.get("/schedule")
async def get_schedule(user: CurrentUser, db: DbSession):
    schedule = await read_schedule(db, TRIGGER_TASK)
    return preview_schedule(*schedule) if schedule else preview_schedule(None)


@router.post("/schedule/preview")
async def schedule_preview(body: ScheduleInput, user: CurrentUser, db: DbSession):
    schedule = await read_schedule(db, TRIGGER_TASK)
    try:
        return preview_schedule(body.cron, schedule[1] if schedule else DEFAULT_TIMEZONE)
    except ValueError as exc:
        raise HTTPException(422, "Cron 表达式无效") from exc


@router.get("/cases")
async def list_cases(user: CurrentUser, service: CaseService, is_daily: bool = True):
    try:
        return await service.list_cases(is_daily=is_daily)
    except CatalogSourceError as exc:
        raise HTTPException(502, "无法读取 Nightly 用例配置") from exc


@router.get("/cases/paginated")
async def list_cases_paginated(
    user: CurrentUser,
    service: CaseService,
    is_daily: bool = True,
    name: str | None = None,
    hardware: list[str] | None = Query(default=None),
    test_type: list[str] | None = Query(default=None),
    tags: list[str] | None = Query(default=None),
    status: list[str] | None = Query(default=None),
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 10,
):
    try:
        all_items = await service.list_cases(is_daily=is_daily)
    except CatalogSourceError as exc:
        raise HTTPException(502, "无法读取 Nightly 用例配置") from exc

    filter_options = {
        "hardware": sorted({str(item["hardware"]) for item in all_items if item.get("hardware")}),
        "testType": sorted({str(item["testType"]) for item in all_items if item.get("testType")}),
        "tags": sorted({str(tag) for item in all_items for tag in (item.get("tags") or []) if tag}),
        "status": sorted({str(item["status"]) for item in all_items if item.get("status")}),
    }

    kw = (name or "").strip().lower()
    hw_set = {v.strip() for v in (hardware or []) if v and v.strip()}
    tt_set = {v.strip() for v in (test_type or []) if v and v.strip()}
    tag_set = {v.strip() for v in (tags or []) if v and v.strip()}
    status_set = {v.strip() for v in (status or []) if v and v.strip()}

    filtered = [
        item for item in all_items
        if (not kw or kw in str(item.get("name") or "").lower())
        and (not hw_set or str(item.get("hardware") or "") in hw_set)
        and (not tt_set or str(item.get("testType") or "") in tt_set)
        and (not status_set or str(item.get("status") or "") in status_set)
        and (not tag_set or any(t in (item.get("tags") or []) for t in tag_set))
    ]
    total = len(filtered)
    offset = (page - 1) * page_size
    return {
        "items": filtered[offset : offset + page_size],
        "total": total,
        "page": page,
        "pageSize": page_size,
        "filterOptions": filter_options,
    }


@router.get("/cases/limits")
async def get_case_limits(user: CurrentUser, service: CaseService):
    return await service.case_limits()


@router.get("/cases/recommendations", response_model=list[RecommendedCase])
async def get_case_recommendations(user: CurrentUser, db: DbSession):
    return (await recommendation_preview(db))["cases"]


@router.get("/cases/recommendation-preview")
async def get_case_recommendation_preview(user: CurrentUser, db: DbSession):
    return await recommendation_preview(db)


@router.post("/cases/recommendations/analyze")
async def analyze_case_recommendations(user: CurrentAdminUser):
    try:
        return await scan_recommendations(manual=True)
    except RecommendationConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except CollectionSourceError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.get("/cases/selection")
async def get_case_selection_config(user: CurrentUser, service: CaseService):
    return await service.selection_config()


@router.put("/cases/selection")
async def save_selection(body: CaseSelection, user: CurrentAdminUser, service: CaseService):
    try:
        return await service.save_selection(
            set(body.nightlyCaseIds), body.limitChanges,
            agent_recommendation_enabled=body.agentRecommendationEnabled,
            agent_recommendation_schedule=body.agentRecommendationSchedule,
        )
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.delete("/cases")
async def remove_cases(body: CaseIds, user: CurrentAdminUser, service: CaseService):
    return await service.remove_cases(body.ids)


@router.patch("/cases/status")
async def set_case_status(body: CaseStatusUpdate, user: CurrentAdminUser, service: CaseService):
    try:
        return await service.set_enabled(body.ids, enabled=body.status == "启用")
    except LookupError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.patch("/cases/{case_id:path}")
async def edit_case(case_id: str, body: CaseEdit, user: CurrentAdminUser, service: CaseService):
    if body.status is None and body.tags is None:
        raise HTTPException(422, "请提供标签或状态")
    enabled = None if body.status is None else body.status == "启用"
    try:
        return await service.edit_case(case_id, tags=body.tags, enabled=enabled)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


def get_collection_service(db: DbSession) -> DailyCollectionService:
    return DailyCollectionService(DailyCollectionRepository(db))


CollectionService = Annotated[DailyCollectionService, Depends(get_collection_service)]


class CollectionRunIds(BaseModel):
    runIds: set[Annotated[int, Field(gt=0)]] = Field(min_length=1)


@router.get("/collection/runs")
async def list_collection_runs(user: CurrentUser, service: CollectionService):
    return await service.list_runs()


@router.get("/collection/runs/paginated")
async def list_collection_runs_paginated(
    user: CurrentUser,
    service: CollectionService,
    results: list[str] | None = Query(default=None),
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 10,
):
    all_runs = await service.list_runs()
    result_set = {v.strip() for v in (results or []) if v and v.strip()}
    filtered = [
        run for run in all_runs
        if not result_set or str(run.get("result") or "") in result_set
    ]
    total = len(filtered)
    offset = (page - 1) * page_size
    return {
        "items": filtered[offset : offset + page_size],
        "total": total,
        "page": page,
        "pageSize": page_size,
    }


@router.get("/collection/runs/{run_id}")
async def collection_detail(
    run_id: Annotated[int, ApiPath(gt=0)], user: CurrentUser, service: CollectionService,
):
    try:
        return await service.detail(run_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/collection/runs/{run_id}/workflows/{source_run_id}/rerun-failed")
async def rerun_collection_workflow(
    run_id: Annotated[int, ApiPath(gt=0)], source_run_id: Annotated[int, ApiPath(gt=0)],
    user: CurrentAdminUser, db: DbSession,
):
    try:
        return await rerun_failed_workflow(db, run_id, source_run_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    except CollectionSourceError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/collection/runs/{run_id}/recollect")
async def recollect_run(
    run_id: Annotated[int, ApiPath(gt=0)], user: CurrentAdminUser, service: CollectionService,
):
    try:
        return await service.recollect(run_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except SchedulerUpdateError as exc:
        raise HTTPException(503, str(exc)) from exc


@router.delete("/collection/runs")
async def delete_collection_runs(body: CollectionRunIds, user: CurrentAdminUser, service: CollectionService):
    return await service.delete(body.runIds)


@router.get("/issues/paginated")
async def tracking_issues_paginated(
    user: CurrentUser,
    db: DbSession,
    number: str | None = None,
    title: str | None = None,
    state: list[str] | None = Query(default=None),
    run_id: str | None = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 10,
):
    all_issues = await DailyTrackingService(db).issues()
    num_q = (number or "").strip().lstrip("#")
    title_q = (title or "").strip().lower()
    run_q = (run_id or "").strip()
    state_set = {v.strip() for v in (state or []) if v and v.strip()}

    filtered = [
        row for row in all_issues
        if (not num_q or num_q in str(row.get("number") or ""))
        and (not title_q or title_q in str(row.get("title") or "").lower())
        and (not state_set or str(row.get("state") or "") in state_set)
        and (not run_q or (row.get("runId") is not None and run_q in str(row.get("runId"))))
    ]
    total = len(filtered)
    offset = (page - 1) * page_size
    return {
        "items": filtered[offset : offset + page_size],
        "total": total,
        "page": page,
        "pageSize": page_size,
    }


@router.get("/issues/{number}")
async def collection_issue_detail(
    number: Annotated[int, ApiPath(gt=0)], user: CurrentUser, service: CollectionService,
):
    try:
        return await DailyTrackingService(service.repository.db).issue_detail(number)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except CollectionSourceError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.get("/failed-cases")
async def failed_cases(user: CurrentUser, db: DbSession):
    return await DailyTrackingService(db).failures()


@router.get("/failed-cases/paginated")
async def failed_cases_paginated(
    user: CurrentUser,
    db: DbSession,
    run_id: str | None = None,
    name: str | None = None,
    hardware: list[str] | None = Query(default=None),
    group: list[str] | None = Query(default=None),
    problem_category: list[str] | None = Query(default=None),
    collected_start: str | None = None,
    collected_end: str | None = None,
    issue: list[str] | None = Query(default=None),
    processing_progress: list[str] | None = Query(default=None),
    processing_result: list[str] | None = Query(default=None),
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 10,
):
    all_rows = await DailyTrackingService(db).failures()

    filter_options = {
        "hardware": sorted({str(row.get("hardware") or "") for row in all_rows if row.get("hardware")}),
        "problemCategory": sorted({str(row.get("problemCategory") or "未分类") for row in all_rows}),
        "issue": sorted({_failed_case_issue_value(row) for row in all_rows}),
        "processingProgress": sorted({str(row.get("processingProgress") or "") for row in all_rows if row.get("processingProgress")}),
    }

    name_q = (name or "").strip().lower()
    run_q = (run_id or "").strip()
    hw_set = {v.strip() for v in (hardware or []) if v and v.strip()}
    group_set = {v.strip() for v in (group or []) if v and v.strip()}
    cat_set = {v.strip() for v in (problem_category or []) if v and v.strip()}
    issue_set = {v.strip() for v in (issue or []) if v and v.strip()}
    progress_set = {v.strip() for v in (processing_progress or []) if v and v.strip()}
    result_set = {v.strip() for v in (processing_result or []) if v and v.strip()}
    start_ts = _parse_daily_filter_timestamp(collected_start)
    end_ts = _parse_daily_filter_timestamp(collected_end)

    filtered: list[dict] = []
    for row in all_rows:
        if name_q and name_q not in _failed_case_display_name(row).lower():
            continue
        if run_q and run_q not in str(row.get("runId") or ""):
            continue
        if hw_set and str(row.get("hardware") or "") not in hw_set:
            continue
        if group_set and str(row.get("group") or "") not in group_set:
            continue
        if cat_set and str(row.get("problemCategory") or "未分类") not in cat_set:
            continue
        if issue_set and _failed_case_issue_value(row) not in issue_set:
            continue
        if progress_set and str(row.get("processingProgress") or "") not in progress_set:
            continue
        if result_set and _failed_case_processing_result(row) not in result_set:
            continue
        if start_ts is not None or end_ts is not None:
            row_ts = _parse_daily_filter_timestamp(row.get("collectedAt"))
            if row_ts is None:
                continue
            if start_ts is not None and row_ts < start_ts:
                continue
            if end_ts is not None and row_ts > end_ts:
                continue
        filtered.append(row)

    total = len(filtered)
    offset = (page - 1) * page_size
    return {
        "items": filtered[offset : offset + page_size],
        "total": total,
        "page": page,
        "pageSize": page_size,
        "filterOptions": filter_options,
    }


class ProcessingFlowShareInput(BaseModel):
    failureIds: set[Annotated[int, Field(gt=0)]]
    targetFailureId: Annotated[int, Field(gt=0)]


@router.post("/failed-cases/processing-flow/share")
async def share_failed_case_processing_flow(body: ProcessingFlowShareInput, user: CurrentAdminUser, db: DbSession):
    try:
        return await share_processing_flow(db, body.failureIds, body.targetFailureId, operator=user.username)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/failed-cases/{failure_id}/processing-flow/unshare")
async def unshare_failed_case_processing_flow(failure_id: int, user: CurrentAdminUser, db: DbSession):
    try:
        return await unshare_processing_flow(db, failure_id, user.username)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/failed-cases/version-flow/share")
async def share_failed_case_version_flow(body: ProcessingFlowShareInput, user: CurrentAdminUser, db: DbSession):
    try:
        return await share_processing_flow(
            db, body.failureIds, body.targetFailureId, operator=user.username, version_only=True
        )
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


class VersionFlowActionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["external_recovered", "track_pr", "track_build", "complete_build"]
    repair_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None
    revert_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None
    build_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None
    message: Annotated[str, StringConstraints(strip_whitespace=True, max_length=10000)] | None = None


@router.post("/failed-cases/{failure_id}/version-flow")
async def update_failed_case_version_flow(
    failure_id: Annotated[int, ApiPath(gt=0)], body: VersionFlowActionInput, user: CurrentAdminUser, db: DbSession,
):
    try:
        return await submit_version_action(
            DailyTrackingService(db), failure_id, body.action, user.username, body.model_dump(exclude_none=True),
        )
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    except CollectionSourceError as exc:
        raise HTTPException(502, str(exc)) from exc


class VersionFlowRollbackInput(BaseModel):
    stage: Literal["version_resolution", "version_build"]


@router.post("/failed-cases/{failure_id}/version-flow/rollback")
async def rollback_failed_case_version_flow(
    failure_id: Annotated[int, ApiPath(gt=0)], body: VersionFlowRollbackInput, user: CurrentAdminUser, db: DbSession,
):
    try:
        return await rollback_version_stage(db, failure_id, body.stage, user.username)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/failed-cases/{failure_id}")
async def failed_case_detail(failure_id: int, user: CurrentUser, db: DbSession):
    try:
        return await DailyTrackingService(db).detail(failure_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/failed-cases/{failure_id}/rerun")
async def rerun_failed_case(failure_id: Annotated[int, ApiPath(gt=0)], user: CurrentAdminUser, db: DbSession):
    try:
        return await rerun_daily_case(db, failure_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    except CollectionSourceError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.get("/issues")
async def tracking_issues(user: CurrentUser, db: DbSession):
    return await DailyTrackingService(db).issues()


class IssueNumbers(BaseModel):
    numbers: set[Annotated[int, Field(gt=0)]] = Field(min_length=1)


@router.post("/issues/close")
async def close_tracking_issues(body: IssueNumbers, user: CurrentAdminUser, db: DbSession):
    try:
        return await DailyTrackingService(db).close(body.numbers)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except (ValueError, CollectionSourceError) as exc:
        raise HTTPException(502, str(exc)) from exc


@router.delete("/issues")
async def delete_tracking_issues(body: IssueNumbers, user: CurrentAdminUser, db: DbSession):
    try:
        return await DailyTrackingService(db).delete(body.numbers)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


class NodeStart(BaseModel):
    requestData: dict = Field(default_factory=dict)


class NodeFinish(BaseModel):
    success: bool
    result: dict = Field(default_factory=dict)
    message: str = Field(default="", max_length=10000)


@router.post("/processing/nodes/{node_id}/start")
async def start_processing_node(node_id: int, body: NodeStart, user: CurrentAdminUser, db: DbSession):
    try:
        return await DailyTrackingService(db).start_node(node_id, body.requestData)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/processing/executions/{execution_id}/finish")
async def finish_processing_node(execution_id: int, body: NodeFinish, user: CurrentAdminUser, db: DbSession):
    try:
        return await DailyTrackingService(db).finish_node(execution_id, body.success, body.result, body.message)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


class NodeWait(BaseModel):
    result: dict
    message: str = Field(default="等待外部结果", max_length=10000)


@router.post("/processing/executions/{execution_id}/wait")
async def wait_processing_node(execution_id: int, body: NodeWait, user: CurrentAdminUser, db: DbSession):
    try:
        return await DailyTrackingService(db).wait_node(execution_id, body.result, body.message)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


class ManualNodeResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category: Literal["code", "version", "environment"] | None = None
    revert_mode: Literal["auto", "manual", "optimize"] | None = None
    pr_number: Annotated[int, Field(strict=True, gt=0)] | None = None
    pr_repository: Annotated[str, StringConstraints(max_length=255)] | None = None
    pr_url: Annotated[str, StringConstraints(max_length=1000)] | None = None
    run_id: Annotated[int, Field(strict=True, gt=0)] | None = None


class ManualNodeFinish(BaseModel):
    model_config = ConfigDict(extra="forbid")
    success: bool = True
    result: ManualNodeResult = Field(default_factory=ManualNodeResult)
    message: Annotated[str, StringConstraints(strip_whitespace=True, max_length=10000)] = ""


@router.post("/processing/nodes/{node_id}/manual-complete")
async def manual_complete_processing_node(
    node_id: Annotated[int, ApiPath(gt=0)], body: ManualNodeFinish, user: CurrentAdminUser, db: DbSession,
):
    try:
        return await DailyTrackingService(db).manual_complete(
            node_id, body.success, body.result.model_dump(exclude_none=True), body.message, user.username,
        )
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ManualInputError as exc:
        raise HTTPException(422, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/processing/nodes/{node_id}/rollback")
async def rollback_daily_node(node_id: Annotated[int, ApiPath(gt=0)], user: CurrentAdminUser, db: DbSession):
    try:
        return await rollback_processing_node(db, node_id, user.username)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/processing/nodes/{node_id}/retry")
async def retry_processing_node(node_id: Annotated[int, ApiPath(gt=0)], user: CurrentAdminUser, db: DbSession):
    try:
        result = await DailyTrackingService(db).retry_processing(node_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ManualInputError as exc:
        raise HTTPException(422, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    if not result["queued"]:
        raise HTTPException(503, "自动处理任务未送达，请稍后重试")
    return result


class NotificationConfigInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: SecretStr | None = Field(default=None, max_length=4096)


@router.get("/notification-config")
async def get_notification_config(user: CurrentUser, db: DbSession):
    return await notification_config(db)


@router.put("/notification-config")
async def update_notification_config(body: NotificationConfigInput, user: CurrentAdminUser, db: DbSession):
    return await save_notification_config(db, body.token.get_secret_value() if body.token else None)


NotificationGitHubName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100, pattern=r"^[A-Za-z0-9][A-Za-z0-9-]*$"),
]


class FailureNotificationConfigInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    githubNames: list[NotificationGitHubName] = Field(max_length=100)


@router.get("/failure-notification-config")
async def get_failure_notification_config(user: CurrentUser, db: DbSession):
    return await failure_notification_config(db)


@router.put("/failure-notification-config")
async def update_failure_notification_config(body: FailureNotificationConfigInput, user: CurrentAdminUser, db: DbSession):
    return await save_failure_notification_config(db, body.githubNames)


class NotificationRecipientInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    githubName: NotificationGitHubName
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    account: SecretStr | None = Field(default=None, max_length=100)


def get_recipient_service(db: DbSession):
    return DailyNotificationRecipientService(DailyNotificationRecipientRepository(db))


RecipientService = Annotated[DailyNotificationRecipientService, Depends(get_recipient_service)]


@router.get("/notification-recipients")
async def list_notification_recipients(user: CurrentUser, service: RecipientService):
    return await service.list()


@router.post("/notification-recipients")
async def add_notification_recipient(body: NotificationRecipientInput, user: CurrentAdminUser, service: RecipientService):
    try:
        return await service.save(body.githubName, body.name, body.account.get_secret_value().strip() if body.account else None)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.put("/notification-recipients/{identity}")
async def edit_notification_recipient(identity: Annotated[int, ApiPath(gt=0)], body: NotificationRecipientInput, user: CurrentAdminUser, service: RecipientService):
    try:
        return await service.save(body.githubName, body.name, body.account.get_secret_value().strip() if body.account else None, identity)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.delete("/notification-recipients/{identity}")
async def delete_notification_recipient(identity: Annotated[int, ApiPath(gt=0)], user: CurrentAdminUser, service: RecipientService):
    try:
        return await service.delete(identity)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


class NotificationRecipientIds(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: set[Annotated[int, Field(gt=0)]] = Field(min_length=1)


@router.delete("/notification-recipients")
async def delete_notification_recipients(body: NotificationRecipientIds, user: CurrentAdminUser, service: RecipientService):
    try:
        return await service.delete_many(body.ids)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


class NotificationMessage(BaseModel):
    id: str
    content: str
    githubName: str
    receiptToken: str


class NotificationResult(BaseModel):
    id: str
    result: Literal["sent", "failed", "unknown"]
    alreadyProcessed: bool


def get_notification_consumption_service(db: DbSession):
    return DailyNotificationConsumptionService(DailyNotificationOutboxRepository(db))


NotificationConsumptionService = Annotated[
    DailyNotificationConsumptionService, Depends(get_notification_consumption_service)
]


@router.get("/notifications/claim", response_model=NotificationMessage | None)
async def claim_notification(user: CurrentAdminUser, service: NotificationConsumptionService, response: Response):
    """领取一条通知，无消息返回 null。需管理员 Bearer Token。

    返回 GitHub 用户名和通知内容；账号映射和小鲁班 Token 由消费端管理。
    消费端保存 id 和 receiptToken，发送后回传结果。领取后不自动重复投递。
    """
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    response.headers["Vary"] = "Authorization"
    try:
        return await service.claim(user.username)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/notifications/{identity}/result", response_model=NotificationResult)
async def acknowledge_notification(
    identity: Annotated[int, ApiPath(gt=0)],
    result: Annotated[Literal["sent", "failed", "unknown"], Query()],
    receipt_token: Annotated[SecretStr, Header(alias="X-Notification-Receipt", min_length=32, max_length=128)],
    user: CurrentAdminUser, service: NotificationConsumptionService, response: Response,
):
    """通过 result 查询参数回传 sent/failed/unknown。

    使用领取时同一管理员的 Bearer Token，以及 X-Notification-Receipt 请求头。
    重复回传相同终态幂等；仅 sent 完成通知节点。failed 可重试，unknown 等待确认。
    """
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    response.headers["Vary"] = "Authorization"
    try:
        return await service.acknowledge(identity, receipt_token.get_secret_value(), result, user.username)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/notification-records")
async def notification_consumption_records(
    user: CurrentUser, service: NotificationConsumptionService,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 10,
    result: Literal["waiting", "sent", "failed", "unknown", "ended", "discarded"] | None = None,
    status: Literal["pending", "processing", "completed", "ended", "discarded"] | None = None,
):
    """展示待消费及已消费通知，可按消费状态及发送结果筛选，不返回任何凭据。"""
    return await service.records(page, page_size, result, status)
