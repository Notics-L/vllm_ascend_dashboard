"""Execute advisory turns outside the request and collection transactions."""

import asyncio
import logging
from datetime import timedelta
from threading import Lock
from uuid import uuid4

from sqlalchemy import and_, or_, select, update

from daily_pipeline.agent_evaluation import record_analysis
from daily_pipeline.failure_analysis.agent import (
    TOOL_DIR,
    AnalysisError,
    AnalysisRequest,
    DailyFailureAgent,
)
from daily_pipeline.failure_analysis.dashboard import model_config, utcnow
from daily_pipeline.github_links import github_run_url
from daily_pipeline.harness_config import configured_harness
from daily_pipeline.recommendation_events import note_analysis_completed
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models.daily_pipeline_collection import (
    DailyPipelineCollectionNode as Node,
)
from infrastructure.persistence.models.daily_pipeline_collection import (
    DailyPipelineCollectionRun as Run,
)
from infrastructure.persistence.models.daily_pipeline_tracking import DailyAnalysisTurn as Turn
from infrastructure.persistence.models.daily_pipeline_tracking import (
    DailyPipelineFailure as Failure,
)

logger = logging.getLogger("daily_pipeline.analysis")
LEASE = timedelta(minutes=3)


async def claim_turn():
    now = utcnow()
    async with SessionLocal() as db:
        turn = await db.scalar(
            select(Turn)
            .where(
                or_(
                    Turn.status == "pending", and_(Turn.status == "running", Turn.lease_until < now)
                )
            )
            .order_by(Turn.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if not turn:
            return None
        if turn.status == "running":
            turn.events = [
                *(turn.events or []),
                {"kind": "recovered", "time": now.isoformat() + "Z"},
            ]
        turn.claim = uuid4().hex
        turn.status, turn.lease_until = "running", now + LEASE
        await db.commit()
        return turn


async def inputs(db, turn):
    config = await model_config(db)
    if not config.get("key"):
        raise AnalysisError("请先配置分析模型和 API Key")
    row = (
        await db.execute(
            select(Node, Run)
            .select_from(Failure)
            .join(Node, Node.id == Failure.node_id)
            .join(Run, Run.run_id == Node.run_id)
            .where(Failure.id == turn.failure_id)
        )
    ).one()
    node, run = row
    url = github_run_url(run.repository, node.source_run_id or node.run_id, node.source_id)
    if not url or not node.source_id:
        raise AnalysisError("采集记录缺少失败 Job 链接")
    baseline = (
        await db.scalar(
            select(Node)
            .join(Run, Run.run_id == Node.run_id)
            .where(
                Run.repository == run.repository,
                Run.source_branch == run.source_branch,
                Run.deleted_at.is_(None),
                Node.name == node.name,
                Node.hardware == node.hardware,
                Node.case_type == node.case_type,
                Node.vllm_version == node.vllm_version,
                Node.node_type == "test_job",
                Node.result == "success",
                Node.source_id.is_not(None),
                Node.execution_started_at < node.execution_started_at,
            )
            .order_by(Node.execution_started_at.desc(), Node.id.desc())
            .limit(1)
        )
        if node.execution_started_at
        else None
    )
    good = (
        github_run_url(
            run.repository, baseline.source_run_id or baseline.run_id, baseline.source_id
        )
        if baseline
        else None
    )
    request = AnalysisRequest(failure_url=url, success_url=good, case_name=node.name)
    context = {}
    if turn.kind == "chat":
        analysis = {}
        for kind, fields in (("classify", ("classification",)), ("locate", ("localization", "localization_error"))):
            previous = await db.scalar(
                select(Turn.analysis)
                .where(
                    Turn.failure_id == turn.failure_id,
                    Turn.kind.in_(("analysis", kind)),
                    Turn.status == "completed",
                    Turn.id < turn.id,
                )
                .order_by(Turn.id.desc())
                .limit(1)
            )
            if previous:
                analysis.update({key: previous[key] for key in fields if key in previous})
        messages = (
            await db.execute(
                select(Turn.question, Turn.answer)
                .where(
                    Turn.failure_id == turn.failure_id,
                    Turn.kind == "chat",
                    Turn.status == "completed",
                    Turn.id < turn.id,
                )
                .order_by(Turn.id.desc())
                .limit(10)
            )
        ).all()
        context = {
            "analysis": analysis,
            "conversation": [{"question": q, "answer": a} for q, a in reversed(messages)],
        }
    return config, request, context


def run_model(config, request, context, question, event, kind="analysis"):
    with configured_harness(config, TOOL_DIR / "dashboard.patch.yml", "analysis-harness", event) as options:
        agent = DailyFailureAgent(options)
        if kind == "classify":
            finding = agent.classify(request)
            return {"analysis": {"classification": finding.model_dump(mode="json")}}
        if kind == "locate":
            finding = agent.locate(request)
            return {"analysis": {"localization": finding.model_dump(mode="json")}}
        if question:
            return {"answer": agent.discuss(request, context, question)}
        return {"analysis": agent.analyze(request).model_dump(mode="json")}


async def persist(turn, **values):
    async with SessionLocal() as db:
        result = await db.execute(
            update(Turn).where(Turn.id == turn.id, Turn.claim == turn.claim).values(**values)
        )
        updated = result.rowcount == 1
        if updated and values.get("status") == "completed":
            record_analysis(db, turn, values.get("analysis"))
            if turn.kind == "analysis" and turn.operator is None:
                note_analysis_completed(db)
        await db.commit()
        return updated


async def process_turn(turn):
    events = list(turn.events or [])
    lock = Lock()

    def record(item):
        with lock:
            events.append({**item, "time": utcnow().isoformat() + "Z"})

    def snapshot():
        with lock:
            return list(events)

    try:
        async with SessionLocal() as db:
            config, request, context = await inputs(db, turn)
        await persist(turn, model=config["model"])
        record({"kind": "started", "detail": config["provider"] + " / " + config["model"]})
        task = asyncio.create_task(
            asyncio.to_thread(run_model, config, request, context, turn.question, record, turn.kind)
        )
        while not task.done():
            await asyncio.wait({task}, timeout=4)
            if not task.done() and not await persist(
                turn, events=snapshot(), lease_until=utcnow() + LEASE
            ):
                return
        output = task.result()
        await persist(
            turn, **output, events=snapshot(), status="completed", claim=None, lease_until=None
        )
    except Exception as exc:
        logger.warning(
            "Daily analysis failed turn_id=%s error_type=%s", turn.id, type(exc).__name__
        )
        message = (
            str(exc)
            if isinstance(exc, AnalysisError)
            else "分析调用失败，请检查服务、模型配置和调用记录"
        )
        await persist(
            turn, error=message, events=snapshot(), status="failed", claim=None, lease_until=None
        )


async def drain_analysis_queue():
    while turn := await claim_turn():
        await process_turn(turn)
