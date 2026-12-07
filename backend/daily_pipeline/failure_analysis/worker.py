"""Execute advisory turns outside the request and collection transactions."""

import asyncio
import json
import logging
import os
import stat
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from uuid import uuid4

from sqlalchemy import and_, or_, select, update

from daily_pipeline.failure_analysis.agent import (
    TOOL_DIR,
    AnalysisError,
    AnalysisRequest,
    DailyFailureAgent,
    HarnessOptions,
)
from daily_pipeline.failure_analysis.dashboard import model_config, utcnow
from daily_pipeline.github_links import github_run_url
from daily_pipeline.recommendation_events import note_analysis_completed
from infrastructure.core.config import settings
from infrastructure.core.security import decrypt_api_key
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


def _private_harness_home() -> Path:
    home = Path(settings.DATA_DIR).resolve() / "daily_pipeline" / "analysis-harness"
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == "posix":
        # Repair existing volumes from releases that recursively applied 0755.
        # Work as the application user; never read credentials or follow a file symlink.
        directory = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if stat.S_IMODE(os.fstat(directory).st_mode) != 0o700:
                os.fchmod(directory, 0o700)
            try:
                fd = os.open(
                    ".credentials.yaml",
                    os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                    dir_fd=directory,
                )
            except FileNotFoundError:
                pass  # Fresh volume: Harness creates its own credential file.
            else:
                try:
                    info = os.fstat(fd)
                    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
                        raise AnalysisError("Harness 凭据不是当前用户拥有的普通文件")
                    if stat.S_IMODE(info.st_mode) != 0o600:
                        os.fchmod(fd, 0o600)
                finally:
                    os.close(fd)
        finally:
            os.close(directory)
    return home


def run_model(config, request, context, question, event, kind="analysis"):
    with TemporaryDirectory(prefix="daily-advice-") as tmp:
        patch = Path(tmp, "daily-model.yml")
        adapter = {
            "api": config["api"],
            "baseURL": config["baseURL"],
            "apiKeyEnv": "DAILY_MODEL_API_KEY",
            "models": [{"id": config["model"], "maxTokens": config["maxTokens"]}],
        }
        patch.write_text(
            json.dumps(
                [{"id": "llm-pi-ai", "config": {"providers": {config["provider"]: adapter}}}]
            ),
            encoding="utf-8",
        )
        options = HarnessOptions(
            harness_home=_private_harness_home(),
            provider=config["provider"],
            model=config["model"],
            patches=(TOOL_DIR / "dashboard.patch.yml", patch),
            # The dashboard MCP obtains its own audited credential from the database.
            github_token="",
            runtime_env={
                "DAILY_MODEL_API_KEY": decrypt_api_key(config["key"]),
                "DATABASE_URL": settings.DATABASE_URL,
                "JWT_SECRET": settings.JWT_SECRET,
                "KUBECONFIG_ENCRYPTION_KEY": settings.KUBECONFIG_ENCRYPTION_KEY or "",
            },
            event_trace=event,
            stage_trace=lambda text: event({"kind": "stage", "detail": text}),
        )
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
        if updated and values.get("status") == "completed" and turn.kind == "analysis" and turn.operator is None:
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
