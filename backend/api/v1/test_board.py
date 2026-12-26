import csv
import io
import logging
from datetime import UTC, datetime
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from api.deps import (
    CurrentAdminUser,
    CurrentSuperAdminUser,
    DbSession,
    get_current_user,
)
from contracts.schemas.test_board import (
    FailureAnnotationRequest,
    TestBoardSyncRequest,
    TestCaseFeatureMatrixResponse,
    TestCaseResponse,
    TestCaseUpdateRequest,
    TestOverviewResponse,
)
from infrastructure.clients.github_client import GitHubClient
from infrastructure.core.github_credentials import global_github_configured
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import User
from infrastructure.persistence.models.test_board import TestCase
from test_board.test_board_service import TestBoardService
from tooling.analytics.test_case_matrix_service import get_case_feature_matrix

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/test-board", tags=["Test Board"])


async def get_db():
    async with SessionLocal() as session:
        yield session


def get_github():
    return (
        GitHubClient()
        if global_github_configured()
        else None
    )


@router.get("/overview", response_model=TestOverviewResponse)
async def get_overview(
    days: int = Query(7, ge=1, le=90),
    include_stale: bool = Query(False, description="是否包含已退出用例"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    svc = TestBoardService(db)
    data = await svc.get_overview(days=days, include_stale=include_stale)
    return data


@router.get("/suites")
async def get_suites(
    include_stale: bool = Query(False, description="是否包含已退出用例"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    svc = TestBoardService(db)
    return await svc.get_suites(include_stale=include_stale)


@router.get("/filter-options")
async def get_filter_options(
    db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    from sqlalchemy import distinct, select

    from infrastructure.persistence.models.test_board import TestCase

    test_types = (
        await db.execute(select(distinct(TestCase.test_type)).where(TestCase.test_type.isnot(None)))
    ).all()
    suites = (
        await db.execute(
            select(distinct(TestCase.test_suite)).where(TestCase.test_suite.isnot(None))
        )
    ).all()
    hardwares = (
        await db.execute(select(distinct(TestCase.hardware)).where(TestCase.hardware.isnot(None)))
    ).all()
    return {
        "test_types": [r[0] for r in test_types],
        "suites": [r[0] for r in suites],
        "hardwares": [r[0] for r in hardwares],
    }


@router.get("/cases")
async def get_cases(
    test_type: str | None = None,
    suite_name: str | None = None,
    module_name: str | None = None,
    hardware: str | None = None,
    result: str | None = None,
    health_level: str | None = None,
    is_flaky: bool | None = None,
    owner: str | None = None,
    include_stale: bool = Query(False, description="是否包含已退出用例"),
    sort: str = "health_score",
    order: str = "desc",
    page: int = 1,
    per_page: int = 20,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    normalized_sort = "last_run" if sort == "last_run_at" else sort
    filters = {
        "test_type": test_type,
        "test_suite": suite_name,
        "module_name": module_name,
        "hardware": hardware,
        "result": result,
        "health_level": health_level,
        "is_flaky": is_flaky,
        "owner": owner,
        "sort": normalized_sort,
        "order": order,
    }
    filters = {k: v for k, v in filters.items() if v is not None}
    svc = TestBoardService(db)
    data = await svc.get_cases(
        filters=filters, page=page, per_page=per_page, include_stale=include_stale
    )
    data["items"] = [TestCaseResponse.model_validate(item) for item in data["items"]]
    return data


@router.get("/cases/{case_id}")
async def get_case_detail(
    case_id: int, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    svc = TestBoardService(db)
    data = await svc.get_case_detail(case_id)
    if not data:
        return {"error": "Case not found"}
    data["case"] = TestCaseResponse.model_validate(data["case"])
    return data


@router.get("/runs")
async def get_runs(
    test_case_id: int | None = None,
    ci_run_id: int | None = None,
    workflow_name: str | None = None,
    result: str | None = None,
    search: str | None = Query(None, min_length=1, max_length=200),
    days: int = 30,
    page: int = 1,
    per_page: int = 20,
    format: str | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    from datetime import timedelta

    from sqlalchemy import desc, func, or_, select

    from infrastructure.persistence.models.test_board import TestCase, TestRun

    cutoff = datetime.now(UTC) - timedelta(days=days)
    stmt = select(TestRun, TestCase).join(TestCase, TestRun.test_case_id == TestCase.id).where(
        TestRun.started_at >= cutoff
    )
    if test_case_id:
        stmt = stmt.where(TestRun.test_case_id == test_case_id)
    if ci_run_id is not None:
        stmt = stmt.where(TestRun.ci_run_id == ci_run_id)
    if workflow_name:
        stmt = stmt.where(TestRun.workflow_name == workflow_name)
    if result:
        stmt = stmt.where(TestRun.result == result)
    if search:
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                TestRun.workflow_name.ilike(pattern),
                TestRun.job_name.ilike(pattern),
                TestRun.failure_message.ilike(pattern),
                TestRun.failure_category.ilike(pattern),
                TestCase.test_name.ilike(pattern),
                TestCase.test_suite.ilike(pattern),
            )
        )
    stmt = stmt.order_by(desc(TestRun.started_at))
    total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0
    stmt = stmt.offset((page - 1) * per_page).limit(per_page)
    rows = list((await db.execute(stmt)).all())
    items = []
    for test_run, test_case in rows:
        item = {
            column.name: getattr(test_run, column.name)
            for column in TestRun.__table__.columns
        }
        item.update({
            "test_name": test_case.test_name,
            "test_suite": test_case.test_suite,
            "test_hardware": test_case.hardware,
            "test_owner": test_case.owner,
        })
        items.append(item)
    if format == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(
            [
                "id",
                "test_case_id",
                "result",
                "duration_seconds",
                "failure_category",
                "head_sha",
                "started_at",
            ]
        )
        for item in items:
            writer.writerow(
                [
                    item["id"],
                    item["test_case_id"],
                    item["result"],
                    item["duration_seconds"],
                    item["failure_category"],
                    item["head_sha"],
                    item["started_at"],
                ]
            )
        return Response(
            content=output.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=test_runs.csv"},
        )
    return {"total": total, "items": items, "page": page, "page_size": per_page}


@router.get("/flaky")
async def get_flaky(
    min_flip_rate: float = 0.01,
    days: int = 30,
    suite_name: str | None = None,
    module_name: str | None = None,
    sort: str = "flip_rate",
    order: str = "desc",
    page: int = 1,
    per_page: int = 20,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    filters = {
        "suite_name": suite_name,
        "test_suite": suite_name,
        "module_name": module_name,
        "sort": sort,
        "order": order,
    }
    filters = {k: v for k, v in filters.items() if v is not None}
    svc = TestBoardService(db)
    if order == "asc":
        from sqlalchemy import asc, func

        from test_board.test_board_service import _active_case_filter

        stmt = select(TestCase).where(
            TestCase.is_flaky,
            TestCase.flaky_rate >= min_flip_rate,
            _active_case_filter(),
        )
        if suite_name:
            stmt = stmt.where(TestCase.test_suite == suite_name)
        if module_name:
            stmt = stmt.where(TestCase.module_name == module_name)
        sort_map = {
            "flip_rate": TestCase.flaky_rate,
            "flip_count": TestCase.flip_count_30d,
            "total_runs": TestCase.total_runs,
        }
        sort_col = sort_map.get(sort, TestCase.flaky_rate)
        stmt = stmt.order_by(asc(sort_col))
        total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0
        stmt = stmt.offset((page - 1) * per_page).limit(per_page)
        items = list((await db.execute(stmt)).scalars().all())
        flaky_details = []
        for test_case in items:
            runs = await svc._get_recent_results(test_case.id, days)
            suggested = (
                "紧急修复"
                if test_case.flaky_rate > 0.25
                else "需要治理"
                if test_case.flaky_rate > 0.10
                else "观察期"
            )
            flaky_details.append(
                {
                    "test_name": test_case.test_name,
                    "test_suite": test_case.test_suite,
                    "module_name": test_case.module_name,
                    "owner": test_case.owner,
                    "flip_rate": test_case.flaky_rate,
                    "total_runs": test_case.total_runs,
                    "flip_count": test_case.flip_count_30d,
                    "recent_results": runs[:10],
                    "suggested_action": suggested,
                }
            )
        return {"total": total, "items": flaky_details, "page": page, "page_size": per_page}
    return await svc.get_flaky_cases(
        min_flip_rate=min_flip_rate, days=days, filters=filters, page=page, per_page=per_page
    )


@router.get("/failures")
async def get_failures(
    days: int = 30,
    category: str | None = None,
    suite_name: str | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    svc = TestBoardService(db)
    return await svc.get_failure_breakdown(days=days, category=category, suite_name=suite_name)


@router.get("/duration")
async def get_duration(
    days: int = 30,
    suite_name: str | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    svc = TestBoardService(db)
    return await svc.get_duration_analysis(days=days, suite_name=suite_name)


@router.get("/owners")
async def get_owners(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)):
    svc = TestBoardService(db)
    return await svc.get_owner_matrix()


@router.get("/modules")
async def get_modules(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)):
    svc = TestBoardService(db)
    return await svc.get_module_health()


@router.get("/case-matrix", response_model=TestCaseFeatureMatrixResponse)
async def get_case_matrix(user: User = Depends(get_current_user)):
    try:
        return get_case_feature_matrix()
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="测试用例矩阵文件不存在"
        ) from exc


class CoverageSyncRequest(BaseModel):
    source: Literal["all", "e2e", "pr_breadth", "pr_lines"] = "all"
    strategy: Literal["hourly", "daily_baseline"] = "hourly"


@router.get("/coverage/e2e")
async def get_e2e_coverage(db: DbSession, user: User = Depends(get_current_user)):
    from test_board.coverage_sync import get_e2e_coverage as load_e2e_coverage

    return await load_e2e_coverage(db)


@router.get("/coverage/pr-pipeline/breadth")
async def get_pr_coverage_breadth(
    db: DbSession,
    user: User = Depends(get_current_user),
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=500),
    module: str | None = None,
    sort: str | None = None,
    order: str = "desc",
    format: str | None = None,
):
    from test_board.coverage_sync import get_pr_breadth

    result = await get_pr_breadth(
        db, page=page, per_page=per_page, module=module, sort=sort, order=order, fmt=format
    )
    if format == "csv" and "csv" in result:
        return Response(
            content=result["csv"],
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=pr_coverage_breadth.csv"},
        )
    return result


@router.get("/coverage/pr-pipeline/lines")
async def get_pr_coverage_lines(
    db: DbSession,
    user: User = Depends(get_current_user),
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=500),
    sort: str | None = None,
    order: str = "desc",
    format: str | None = None,
):
    from test_board.coverage_sync import get_pr_lines

    result = await get_pr_lines(db, page=page, per_page=per_page, sort=sort, order=order, fmt=format)
    if format == "csv" and "csv" in result:
        return Response(
            content=result["csv"],
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=pr_coverage_lines.csv"},
        )
    return result


@router.get("/coverage/pr-pipeline/source")
async def get_pr_coverage_source(
    db: DbSession, user: User = Depends(get_current_user), path: str = Query(...)
):
    from test_board.coverage_sync import get_pr_source

    try:
        return await get_pr_source(db, path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get("/coverage/status")
async def get_coverage_status(db: DbSession, user: User = Depends(get_current_user)):
    from test_board.coverage_sync import get_sync_status

    return await get_sync_status(db)


@router.post("/coverage/sync")
async def trigger_coverage_sync(request: CoverageSyncRequest, user: CurrentAdminUser):
    from infrastructure.tasks.task_manager import TaskManager

    async with SessionLocal() as db:
        task_id = await TaskManager.create_task(
            db,
            "coverage_sync",
            {"source": request.source, "strategy": request.strategy},
            f"coverage_sync:{request.source}:{request.strategy}:{uuid4()}",
            required_capability="python",
            priority=10,
        )
        await db.commit()
    return {
        "success": True,
        "task_id": task_id,
        "message": f"coverage sync ({request.source}, {request.strategy}) queued",
    }


@router.get("/trends")
async def get_trends(
    days: int = 30, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    from datetime import timedelta

    from sqlalchemy import select

    from infrastructure.persistence.models.test_board import TestSuiteSnapshot

    stmt = (
        select(TestSuiteSnapshot)
        .where(
            TestSuiteSnapshot.snapshot_date
            >= (datetime.now(UTC) - timedelta(days=days)).strftime("%Y-%m-%d")
        )
        .order_by(TestSuiteSnapshot.snapshot_date)
    )
    snapshots = list((await db.execute(stmt)).scalars().all())
    health_trend = [
        {"date": s.snapshot_date, "score": s.health_score, "level": s.health_level}
        for s in snapshots
    ]
    pass_rate_trend = [{"date": s.snapshot_date, "rate": s.pass_rate} for s in snapshots]
    return {"health_trend": health_trend, "pass_rate_trend": pass_rate_trend}


async def _run_derivation_background():
    """后台执行发现问题数推导，使用独立 DB session 避免与请求 session 冲突。"""
    try:
        from infrastructure.db.base import SessionLocal
        from test_board.issues_found_derivator import IssuesFoundDerivator

        async with SessionLocal() as db:
            result = await IssuesFoundDerivator(db).derive_all()
            logger.info("background derivation done: %s", result)
    except Exception as e:
        logger.error("background derivation failed: %s", e, exc_info=True)


@router.post("/sync")
async def trigger_sync(
    request: TestBoardSyncRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if user.role not in ("admin", "super_admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required",
        )
    gh = get_github()
    svc = TestBoardService(db, gh)
    count = await svc.parse_ci_results(days_back=request.days_back, force=request.force)
    # CI 同步后在后台跑发现问题数推导，避免 HTTP 超时
    from infrastructure.tasks.task_manager import TaskManager

    await TaskManager.create_task(
        db,
        "issues_derivation",
        {},
        f"issues_derivation:{uuid4()}",
        required_capability="python",
        priority=10,
    )
    await db.commit()
    return {
        "success": True,
        "message": f"Parsed {count} test results",
        "count": count,
        "derivation": "scheduled in background",
    }


@router.post("/annotate")
async def annotate_failure(
    request: FailureAnnotationRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    from infrastructure.persistence.models.test_board import FailureAnnotation

    annotation = FailureAnnotation(
        test_run_id=request.test_run_id,
        annotated_category=request.annotated_category,
        annotated_by=request.annotated_by,
        annotation_source="manual",
    )
    db.add(annotation)
    await db.commit()
    return {"success": True, "message": "Annotation saved"}


@router.patch("/cases/{case_id}", response_model=TestCaseResponse)
async def update_case(
    case_id: int,
    request: TestCaseUpdateRequest,
    db: DbSession,
    user: CurrentSuperAdminUser,
):
    """超级管理员维护测试用例元数据。

    可维护字段：发现问题数、疑似用例问题次数、Flaky 标记（含人工锁定）、负责人。
    所有变更写入审计日志（app_logs），记录操作人、用例 ID 与变更前后值。
    """
    case = (await db.execute(select(TestCase).where(TestCase.id == case_id))).scalar_one_or_none()
    if not case:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="测试用例不存在")

    # 记录变更前后值，用于审计
    changes: dict[str, tuple] = {}

    def _record(field: str, new_val):
        old_val = getattr(case, field)
        if new_val != old_val:
            changes[field] = (old_val, new_val)

    if request.issues_found is not None:
        _record("issues_found", request.issues_found)
        case.issues_found = request.issues_found
        case.issues_found_override = True
    if request.suspected_test_issue_count is not None:
        _record("suspected_test_issue_count", request.suspected_test_issue_count)
        case.suspected_test_issue_count = request.suspected_test_issue_count
        case.issues_found_override = True
    if request.is_flaky_manual is not None:
        _record("is_flaky_manual", request.is_flaky_manual)
        case.is_flaky_manual = request.is_flaky_manual
    if request.is_flaky is not None:
        _record("is_flaky", request.is_flaky)
        case.is_flaky = request.is_flaky
        # 仅当显式标记为 Flaky 且未指定锁定时，默认锁定为人工维护；
        # 标记为稳定（False）不自动锁定，保留自动检测继续观察
        if request.is_flaky_manual is None and request.is_flaky is True:
            _record("is_flaky_manual", True)
            case.is_flaky_manual = True
    if request.owner is not None:
        new_owner = request.owner or None
        _record("owner", new_owner)
        case.owner = new_owner
    if request.owner_email is not None:
        new_email = request.owner_email or None
        _record("owner_email", new_email)
        case.owner_email = new_email
    if request.use_auto_issues is True:
        _record("issues_found_override", False)
        case.issues_found_override = False
        # 保留原人工值不清零，effective 计算时不取它即可；用户误操作后可恢复

    await db.commit()
    await db.refresh(case)

    # 审计日志：谁、何时、改了什么（持久化到 app_logs，满足 requirements §10.3）
    if changes:
        logger.info(
            "test_case_metadata_updated: user=%s case_id=%s changes=%s",
            user.username,
            case_id,
            {k: {"from": v[0], "to": v[1]} for k, v in changes.items()},
        )
    return TestCaseResponse.model_validate(case)


@router.post("/derive-issues")
async def trigger_derive_issues(
    case_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """触发"发现问题数"自动推导。

    - 不传 case_id：全量推导（后台执行，立即返回 202）
    - 传 case_id：仅推导指定用例（同步返回结果）
    需 admin/super_admin 权限。
    """
    if user.role not in ("admin", "super_admin"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="需要管理员权限")
    from test_board.issues_found_derivator import IssuesFoundDerivator

    if case_id:
        derivator = IssuesFoundDerivator(db)
        result = await derivator.derive_single(case_id)
        if not result:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="用例不存在")
        return {"success": True, "result": result}
    else:
        from infrastructure.tasks.task_manager import TaskManager

        await TaskManager.create_task(
            db,
            "issues_derivation",
            {},
            f"issues_derivation:{uuid4()}",
            required_capability="python",
            priority=10,
        )
        await db.commit()
