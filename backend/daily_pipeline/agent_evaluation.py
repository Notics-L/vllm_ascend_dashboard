"""Read historical Daily agent outcomes without changing failure processing."""

from datetime import date, datetime, time, timedelta
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from daily_pipeline.github_links import github_run_url
from daily_pipeline.pull_requests import located_pull_request
from infrastructure.persistence.daily_pipeline_tracking import now
from infrastructure.persistence.models import DailyCaseRecommendationBatch as Batch
from infrastructure.persistence.models import DailyPipelineCollectionNode as Job
from infrastructure.persistence.models import DailyPipelineCollectionRun as Run
from infrastructure.persistence.models import DailyPipelineFailure as Failure
from infrastructure.persistence.models import DailyPipelineProcessNode as Node
from infrastructure.persistence.models import DailyPipelineProcessNodeExecution as Execution
from infrastructure.persistence.models import DailyPipelineTriggerHistory as History
from infrastructure.persistence.models import DailyScheduledDispatch as Dispatch
from infrastructure.persistence.models.daily_pipeline_tracking import (
    DailyAnalysisEvaluation as Review,
)
from infrastructure.persistence.models.daily_pipeline_tracking import DailyAnalysisTurn as Turn

Verdict = Literal["bingo", "garbage"]


class EvaluationInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    classification: Verdict | None
    localization: Verdict | None
    reason: str = Field(default="", max_length=1000)
    previousUpdate: str | None = None


class EvaluationConflict(Exception):
    pass


def timestamp(value):
    return value.isoformat() + "Z" if value else None


def review_info(review):
    if not review:
        return None
    return {
        "classification": review.classification, "localization": review.localization,
        "reason": review.reason or "", "reviewer": review.reviewer,
        "updatedAt": timestamp(review.updated_at),
    }


def completed_results():
    # A follow-up conversation and an unsuccessful request are not predictions.
    return (
        Turn.status == "completed",
        Turn.kind.in_(("analysis", "classify", "locate")),
        or_(
            Turn.analysis["classification"]["category"].as_string().is_not(None),
            Turn.analysis["localization"]["summary"].as_string().is_not(None),
        ),
    )


async def save_evaluation(db: AsyncSession, turn_id: int, body: EvaluationInput, reviewer: str):
    visible_failure = (
        select(Failure.id).join(Job, Job.id == Failure.node_id).join(Run, Run.run_id == Job.run_id)
        .where(Failure.id == Turn.failure_id, Run.deleted_at.is_(None)).exists()
    )
    # Serialize competing edits on the turn without locking the case processing workflow.
    result_data = await db.scalar(
        select(Turn.analysis)
        .where(Turn.id == turn_id, visible_failure, *completed_results()).with_for_update()
    )
    if not result_data:
        raise LookupError("找不到可以评价的分析结果")
    if body.classification and not result_data.get("classification"):
        raise ValueError("本次分析没有返回分类结果")
    if body.localization and not result_data.get("localization"):
        raise ValueError("本次分析没有返回 PR 定位结果")
    review = await db.get(Review, turn_id, with_for_update=True)
    if body.previousUpdate != (timestamp(review.updated_at) if review else None):
        raise EvaluationConflict("评价已被其他人修改，请刷新后重新评价")
    if not body.classification and not body.localization and not body.reason:
        if review:
            await db.delete(review)
        await db.commit()
        return None
    if not review:
        review = Review(turn_id=turn_id)
        db.add(review)
    review.classification = body.classification
    review.localization = body.localization
    review.reason = body.reason or None
    review.reviewer = reviewer
    review.updated_at = now()
    result = review_info(review)
    await db.commit()
    return result


def round_filters(point, start: date | None, end: date | None, name: str):
    # Daily trigger timestamps are UTC, the dashboard displays Beijing calendar days.
    if start and end and start > end:
        raise ValueError("开始日期不能晚于结束日期")
    filters = [Run.deleted_at.is_(None)]
    if start:
        filters.append(point >= datetime.combine(start, time.min) - timedelta(hours=8))
    if end:
        filters.append(point < datetime.combine(end, time.min) + timedelta(days=1, hours=-8))
    if name.strip():
        filters.append(Job.name.contains(name.strip(), autoescape=True))
    return filters


def case_info(row):
    return {
        "failureId": str(row.failure_id), "runId": str(row.run_id),
        "triggeredAt": timestamp(row.round_time), "name": row.name,
        "hardware": row.hardware, "vllmVersion": row.vllm_version,
        "repository": row.repository,
        "jobUrl": github_run_url(row.repository, row.source_run_id or row.run_id, row.source_id),
    }


def case_fields(point):
    return (
        Failure.id.label("failure_id"), Run.run_id, Run.repository, point.label("round_time"),
        Job.name, Job.hardware, Job.vllm_version, Job.source_run_id, Job.source_id,
    )


async def analysis_page(db: AsyncSession, page, size, start, end, name):
    point = func.coalesce(Dispatch.scheduled_at, History.triggered_at, Run.started_at, Failure.discovered_at)
    history_id = (
        select(func.max(History.id)).where(History.run_id == Run.run_id)
        .correlate(Run).scalar_subquery()
    )
    query = (
        select(Turn.id, Turn.created_at, Turn.model, Turn.analysis,
               Review, *case_fields(point))
        .select_from(Turn)
        .join(Failure, Failure.id == Turn.failure_id)
        .join(Job, Job.id == Failure.node_id)
        .join(Run, Run.run_id == Job.run_id)
        .outerjoin(History, History.id == history_id)
        .outerjoin(Dispatch, Dispatch.history_id == History.id)
        .outerjoin(Review, Review.turn_id == Turn.id)
        .where(*completed_results(), *round_filters(point, start, end, name))
    )

    def totals(column):
        return func.count(column), func.count(case((column == "bingo", 1)))

    total, classified, correct, located, hits = (
        await db.execute(query.with_only_columns(
            func.count(Turn.id), *totals(Review.classification), *totals(Review.localization)
        ))
    ).one()
    rows = await db.execute(
        query.order_by(point.desc(), Turn.id.desc()).limit(size).offset((page - 1) * size)
    )
    return {
        "total": total,
        "classification": {"rated": classified, "bingo": correct},
        "localization": {"rated": located, "bingo": hits},
        "items": [
            {
                **case_info(row), "id": str(row.id), "model": row.model,
                "createdAt": timestamp(row.created_at),
                "analysis": row.analysis, "review": review_info(row._mapping[Review]),
            }
            for row in rows
        ],
    }


def matched_recommendation(row):
    """Only score cases that were actually dispatched from this batch, never the live catalog."""
    case_id = f"{(row.hardware or '').lower()}:{row.name}"
    if not any(
        item.get("selectionSource") == "agent" and item.get("id") == case_id
        for item in row.daily_cases or []
    ):
        return None
    try:
        pr = located_pull_request(row.result_data, row.repository)
    except ValueError:
        return None
    for candidate in row.candidates or []:
        if candidate.get("caseId") == case_id and pr["pr_number"] in candidate.get("prNumbers", []):
            return {
                **case_info(row), "id": str(row.failure_id),
                "confirmedPr": pr["pr_number"], "prNumbers": list(dict.fromkeys(candidate["prNumbers"])),
                "reason": candidate.get("reason"), "operator": row.operator,
            }
    return None


async def interception_page(db: AsyncSession, page, size, start, end, name):
    # Re-read the effective node so a rollback, correction or shared flow is reflected immediately.
    latest = (
        select(func.max(Execution.attempt_no))
        .where(Execution.node_id == Node.id, Execution.status == "completed")
        .correlate(Node).scalar_subquery()
    )
    point = Dispatch.scheduled_at
    query = (
        select(*case_fields(point), History.daily_cases, Batch.candidates,
               Execution.result_data, Execution.operator)
        .select_from(Dispatch)
        .join(History, History.id == Dispatch.history_id)
        .join(Batch, Batch.id == Dispatch.batch_id)
        .join(Run, Run.run_id == History.run_id)
        .join(Job, Job.run_id == Run.run_id)
        .join(Failure, Failure.node_id == Job.id)
        .join(Node, Node.failure_id == func.coalesce(Failure.shared_flow_owner_id, Failure.id))
        .join(Execution, Execution.node_id == Node.id)
        .where(
            Dispatch.status == "completed", Batch.repository == Run.repository,
            Batch.branch == History.source_branch, History.repository == Run.repository,
            Job.case_type == "Daily", Job.node_type == "test_job", Job.result == "failure",
            Failure.problem_category == "code", Node.stage_code == "locating",
            Node.status == "completed", Execution.source == "manual",
            Execution.status == "completed", Execution.attempt_no == latest,
            *round_filters(point, start, end, name),
        )
        .order_by(point.desc(), Failure.id.desc())
    )
    # Several matrix jobs or reruns may expose the same regression in one recommended case.
    seen = set()
    items = []
    offset = (page - 1) * size
    rows = await db.stream(query.execution_options(yield_per=100))
    async for row in rows:
        match = matched_recommendation(row)
        if not match:
            continue
        key = (row.run_id, row.hardware, row.name, match["confirmedPr"])
        if key not in seen:
            if offset <= len(seen) < offset + size:
                items.append(match)
            seen.add(key)
    return {"total": len(seen), "items": items}
