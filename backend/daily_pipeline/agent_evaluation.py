"""Record new Daily agent outcomes at completion and serve the evaluation lists."""

from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import case, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from daily_pipeline.github_links import github_run_url
from daily_pipeline.pull_requests import located_pull_request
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
from infrastructure.persistence.models.daily_pipeline_tracking import (
    DailyRecommendationInterception as Hit,
)

Verdict = Literal["bingo", "garbage"]
EvaluationList = Literal["analyses", "interceptions"]
EvaluationKey = Annotated[str, Field(pattern=r"^[1-9][0-9]{0,18}(:[1-9][0-9]{0,18})?$")]


class EvaluationDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[EvaluationKey] = Field(min_length=1, max_length=100)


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
    if not review or not review.reviewer:
        return None
    return {
        "classification": review.classification, "localization": review.localization,
        "reason": review.reason or "", "reviewer": review.reviewer,
        "updatedAt": timestamp(review.updated_at),
    }


def record_analysis(db: AsyncSession, turn: Turn, analysis) -> None:
    """Called only after the worker's guarded completion update succeeds."""
    if turn.kind not in ("analysis", "classify", "locate") or not isinstance(analysis, dict):
        return

    # The agent validates each stage. A partial result or an empty candidate list still counts.
    stages = (analysis.get("classification"), analysis.get("localization"))
    if any(isinstance(stage, dict) and stage for stage in stages):
        point = datetime.now(UTC).replace(tzinfo=None)
        db.add(Review(turn_id=turn.id, recorded_at=point, updated_at=point))


def visible_reviews(*columns):
    return (
        select(*columns).select_from(Review)
        .join(Turn, Turn.id == Review.turn_id)
        .join(Failure, Failure.id == Turn.failure_id)
        .join(Job, Job.id == Failure.node_id)
        .join(Run, Run.run_id == Job.run_id)
        .where(Review.recorded_at.is_not(None), Review.deleted_at.is_(None), Run.deleted_at.is_(None))
    )


async def save_evaluation(db: AsyncSession, turn_id: int, body: EvaluationInput, reviewer: str):
    row = (await db.execute(
        visible_reviews(Review, Turn.analysis).where(Review.turn_id == turn_id).with_for_update()
    )).one_or_none()
    if row is None:
        raise LookupError("找不到可以评价的分析结果")
    review, result_data = row
    if body.classification and not result_data.get("classification"):
        raise ValueError("本次分析没有返回分类结果")
    if body.localization and not result_data.get("localization"):
        raise ValueError("本次分析没有返回 PR 定位结果")
    if body.previousUpdate != (timestamp(review.updated_at) if review.reviewer else None):
        raise EvaluationConflict("评价已被其他人修改，请刷新后重新评价")
    # Clearing a rating must leave the completed result available for another review.
    review.classification = body.classification
    review.localization = body.localization
    review.reason = body.reason or None
    review.reviewer = reviewer if body.classification or body.localization or body.reason else None
    review.updated_at = datetime.now(UTC).replace(tzinfo=None)
    result = review_info(review)
    await db.commit()
    return result


def round_filters(point, start: date | None, end: date | None, name: str):
    # Daily trigger timestamps are UTC, the dashboard displays Beijing calendar days.
    if start and end and start > end:
        raise ValueError("开始日期不能晚于结束日期")
    filters = []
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
        visible_reviews(Turn.id, Turn.created_at, Turn.model, Turn.analysis, Turn.kind, Turn.operator,
                        Review, *case_fields(point))
        .outerjoin(History, (History.run_id == Run.run_id) & (History.id == history_id))
        .outerjoin(Dispatch, Dispatch.history_id == History.id)
        .where(*round_filters(point, start, end, name))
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
                "triggerMode": "automatic" if row.operator is None else "manual",
                "kind": row.kind,
                "createdAt": timestamp(row.created_at),
                "analysis": row.analysis, "review": review_info(row._mapping[Review]),
            }
            for row in rows
        ],
    }


async def record_interceptions(db: AsyncSession, owner_id: int) -> None:
    """Check only the just-confirmed flow, including its explicitly shared members."""
    await db.flush()
    latest = (
        select(func.max(Execution.attempt_no))
        .where(Execution.node_id == Node.id, Execution.status == "completed")
        .correlate(Node).scalar_subquery()
    )
    query = (
        select(Failure.id, Run.repository, Job.name, Job.hardware, History.daily_cases,
               Dispatch.scheduled_at, Execution.id.label("execution_id"), Execution.result_data)
        .select_from(Failure)
        .join(Job, Job.id == Failure.node_id)
        .join(Run, Run.run_id == Job.run_id)
        .join(History, History.run_id == Run.run_id)
        .join(Dispatch, Dispatch.history_id == History.id)
        .join(Node, Node.failure_id == func.coalesce(Failure.shared_flow_owner_id, Failure.id))
        .join(Execution, Execution.node_id == Node.id)
        .where(
            Node.failure_id == owner_id, Node.stage_code == "locating", Node.status == "completed",
            Execution.source == "manual", Execution.status == "completed", Execution.attempt_no == latest,
            Failure.problem_category == "code", Run.deleted_at.is_(None),
            Job.case_type == "Daily", Job.node_type == "test_job", Job.result == "failure",
            Dispatch.status == "completed", Dispatch.batch_id.is_not(None),
            Dispatch.branch == History.source_branch, Dispatch.repository == Run.repository,
            History.repository == Run.repository,
        )
    )
    for row in await db.execute(query):
        key = f"{(row.hardware or '').lower()}:{row.name}"
        selected = next((item for item in row.daily_cases or []
                         if item.get("selectionSource") == "agent" and item.get("id") == key), None)
        if not selected or not selected.get("recommendedPrNumbers"):
            continue
        try:
            number = located_pull_request(row.result_data, row.repository)["pr_number"]
        except ValueError:
            continue
        if number not in selected["recommendedPrNumbers"]:
            continue
        await db.merge(Hit(
            failure_id=row.id, execution_id=row.execution_id, round_time=row.scheduled_at,
            confirmed_pr=number, pr_numbers=selected["recommendedPrNumbers"],
            reason=selected.get("recommendationReason"),
        ))


def visible_interceptions(start=None, end=None, name=""):
    # Archived nodes and unshared cases no longer count. Reruns count once per case and PR.
    point = Hit.round_time
    position = func.row_number().over(
        partition_by=(Job.run_id, Job.hardware, Job.name, Hit.confirmed_pr),
        order_by=(Hit.failure_id.desc(), Hit.execution_id.desc()),
    ).label("position")
    ranked = (
        select(*case_fields(point), Hit.execution_id, Hit.deleted_at, Hit.confirmed_pr,
               Hit.pr_numbers, Hit.reason, Execution.operator, position)
        .select_from(Hit)
        .join(Failure, Failure.id == Hit.failure_id)
        .join(Job, Job.id == Failure.node_id)
        .join(Run, Run.run_id == Job.run_id)
        .join(Execution, Execution.id == Hit.execution_id)
        .join(Node, Node.id == Execution.node_id)
        .where(
            Node.failure_id == func.coalesce(Failure.shared_flow_owner_id, Failure.id),
            Node.stage_code == "locating", Node.status == "completed", Failure.problem_category == "code",
            Run.deleted_at.is_(None), Job.result == "failure", *round_filters(point, start, end, name),
        )
        .subquery()
    )
    # Filter after ranking so deleting a hit does not promote an older rerun.
    return select(ranked).where(ranked.c.position == 1, ranked.c.deleted_at.is_(None))


async def interception_page(db: AsyncSession, page, size, start, end, name):
    query = visible_interceptions(start, end, name)
    total = await db.scalar(query.with_only_columns(func.count()))
    columns = query.selected_columns
    rows = await db.execute(
        query.order_by(columns.round_time.desc(), columns.failure_id.desc(), columns.execution_id.desc())
        .limit(size).offset((page - 1) * size)
    )
    return {
        "total": total,
        "items": [
            {
                **case_info(row), "id": f"{row.failure_id}:{row.execution_id}", "confirmedPr": row.confirmed_pr,
                "prNumbers": row.pr_numbers, "reason": row.reason, "operator": row.operator,
            }
            for row in rows
        ],
    }


async def delete_evaluations(db: AsyncSession, section: EvaluationList, body: EvaluationDelete):
    keys = {tuple(map(int, key.split(":"))) for key in body.ids}
    parts = 1 if section == "analyses" else 2
    if any(len(key) != parts or max(key) >= 2**63 for key in keys):
        raise ValueError("评价记录编号无效")
    if section == "analyses":
        query = visible_reviews(Review).where(Review.turn_id.in_([key[0] for key in keys]))
    else:
        visible = visible_interceptions().subquery()
        query = (
            select(Hit)
            .join(visible, (Hit.failure_id == visible.c.failure_id) & (Hit.execution_id == visible.c.execution_id))
            .where(tuple_(Hit.failure_id, Hit.execution_id).in_(keys), Hit.deleted_at.is_(None))
        )
    rows = (await db.execute(query.with_for_update())).scalars().all()
    if len(rows) != len(keys):
        raise EvaluationConflict("选中的记录已变更或删除，请刷新后重新选择")
    now = datetime.now(UTC).replace(tzinfo=None)
    for row in rows:
        row.deleted_at = now
    await db.commit()
    return {"deleted": len(rows)}
