"""上游测试 API。"""
from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from api.deps import CurrentAdminUser, CurrentUser, DbSession
from upstream_test.feature_review import HOT_FEATURES
from upstream_test.service import UpstreamTestService

router = APIRouter()

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class FeatureReviewRequest(BaseModel):
    feature: str = Field(min_length=1, max_length=120, description="要视察的特性，如 v1/messages")


class ReportRisk(BaseModel):
    risk: str = Field(min_length=1, max_length=500, description="风险描述")
    owner: str = Field(min_length=1, max_length=100, description="责任人")
    due_date: str = Field(min_length=1, max_length=50, description="计划完成时间")


class ReportEmailRequest(BaseModel):
    recipients: list[str] = Field(min_length=1, max_length=50, description="收件人邮箱")
    risks: list[ReportRisk] = Field(default_factory=list, max_length=50, description="风险列表")


@router.get("/overview")
async def get_overview(db: DbSession, _: CurrentUser) -> dict[str, Any]:
    """本周 CI 执行情况、最新版本执行情况、issue 概况。"""
    return await UpstreamTestService(db).get_overview()


@router.get("/cases")
async def list_cases(
    db: DbSession,
    _: CurrentUser,
    scope: str = Query(default="weekly", pattern="^(weekly|version)$"),
    status: str | None = Query(default=None),
    category: str | None = Query(default=None),
    keyword: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=200),
) -> dict[str, Any]:
    """用例明细。scope=weekly 为本周用例，scope=version 为最新版本用例。"""
    return await UpstreamTestService(db).list_cases(
        scope=scope,
        status=status,
        category=category,
        keyword=keyword,
        page=page,
        page_size=page_size,
    )


@router.get("/issues")
async def list_issues(
    db: DbSession,
    _: CurrentUser,
    state: str = Query(default="open", pattern="^(open|resolved|other)$"),
    keyword: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=200),
) -> dict[str, Any]:
    """上游用例关联的 issue。"""
    return await UpstreamTestService(db).list_issues(
        state=state,
        keyword=keyword,
        page=page,
        page_size=page_size,
    )


@router.get("/version-detail")
async def get_version_detail(
    db: DbSession,
    _: CurrentUser,
    status: str | None = Query(default=None),
    keyword: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=200),
) -> dict[str, Any]:
    """最新版本新增用例详情 + 未通过用例关联的 issue。"""
    return await UpstreamTestService(db).get_version_detail(
        status=status, keyword=keyword, page=page, page_size=page_size
    )


@router.get("/ci-detail")
async def get_ci_detail(
    db: DbSession,
    _: CurrentUser,
    status: str | None = Query(default=None),
    keyword: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=200),
) -> dict[str, Any]:
    """本周 CI 详情：用例明细 + 失败用例关联的 issue。"""
    return await UpstreamTestService(db).get_ci_detail(
        status=status, keyword=keyword, page=page, page_size=page_size
    )


@router.get("/landscape")
async def get_landscape(db: DbSession, _: CurrentUser) -> dict[str, Any]:
    """上游全量用例全景：当前分析版本 tag 下全部 test_*.py 的分布与覆盖。

    只在版本切换后计算一次并缓存，之后的同步/刷新都直接复用同一份结果。
    """
    return await UpstreamTestService(db).get_landscape()


@router.get("/feature-review/hot")
async def get_hot_features(_: CurrentUser) -> dict[str, Any]:
    """热门特性按钮（目前只有一个，后续可扩充）。"""
    return {"features": list(HOT_FEATURES)}


@router.post("/feature-review")
async def feature_review(
    body: FeatureReviewRequest, db: DbSession, _: CurrentUser
) -> dict[str, Any]:
    """特性覆盖视察：大模型挑出相关用例，并总结执行情况、相关 issue 与问题。"""
    return await UpstreamTestService(db).get_feature_review(body.feature)


@router.post("/sync")
async def trigger_sync(db: DbSession, _: CurrentAdminUser) -> dict[str, Any]:
    """手动触发一次同步（管理员）。"""
    service = UpstreamTestService(db)
    result = await service.sync()
    # 同步成功后裁剪历史，避免每日快照无限增长
    if result.get("success"):
        removed = await service.prune_history(keep=30)
        result["pruned"] = removed
    return result


@router.post("/report-email")
async def send_report_email(
    body: ReportEmailRequest, db: DbSession, _: CurrentAdminUser
) -> dict[str, Any]:
    """把当前上游测试周报以邮件发送给指定收件人（管理员）。"""
    recipients = [item.strip() for item in body.recipients if item.strip()]
    if not recipients:
        raise HTTPException(status_code=400, detail="请至少填写一个收件邮箱")
    invalid = [item for item in recipients if not _EMAIL_RE.fullmatch(item)]
    if invalid:
        raise HTTPException(status_code=400, detail=f"邮箱格式不正确：{', '.join(invalid)}")
    recipients = list(dict.fromkeys(recipients))
    risks = [
        {
            "risk": item.risk.strip(),
            "owner": item.owner.strip(),
            "due_date": item.due_date.strip(),
        }
        for item in body.risks
    ]
    if any(not r["risk"] or not r["owner"] or not r["due_date"] for r in risks):
        raise HTTPException(
            status_code=400,
            detail="风险的「风险」「责任人」「计划完成时间」都不能为空",
        )
    return await UpstreamTestService(db).send_report_email(
        recipients=recipients, risks=risks
    )
