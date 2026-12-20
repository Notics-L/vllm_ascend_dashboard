"""Database-backed configuration and advisory requests for the Daily dashboard."""

import json
from datetime import UTC, datetime

from sqlalchemy import select

from daily_pipeline.agent_evaluation import review_info
from daily_pipeline.harness_config import MODEL_SETTING, model_config
from daily_pipeline.harness_config import ModelSettings as ModelSettings
from infrastructure.clients.llm_connectivity import probe_llm_connectivity
from infrastructure.core.security import decrypt_api_key, encrypt_api_key
from infrastructure.persistence.daily_pipeline_settings import set_setting
from infrastructure.persistence.models.daily_pipeline_tracking import (
    DailyAnalysisEvaluation,
    DailyAnalysisTurn,
    DailyPipelineFailure,
)


def utcnow():
    return datetime.now(UTC).replace(tzinfo=None)


def public_config(config):
    return {
        **{k: v for k, v in config.items() if k != "key"},
        "keyConfigured": bool(config.get("key")),
    }


async def save_model_config(db, body):
    previous = await model_config(db)
    values = body.model_dump(mode="json", exclude={"apiKey"})
    secret = body.apiKey.get_secret_value().strip() if body.apiKey else ""
    if secret:
        values["key"] = encrypt_api_key(secret)
    elif previous.get("key") and previous.get("baseURL") == values["baseURL"]:
        values["key"] = previous["key"]
    else:
        raise ValueError("首次配置或变更模型地址时，请填写 API Key")
    await set_setting(db, MODEL_SETTING, json.dumps(values))
    await db.commit()
    return public_config(values)


async def test_model_config(db, body: ModelSettings) -> dict[str, object]:
    """Verify Daily's analysis model endpoint, auth, and model ID without persisting changes."""
    values = body.model_dump(mode="json", exclude={"apiKey"})
    target_url = str(values["baseURL"]).strip().rstrip("/")
    secret = body.apiKey.get_secret_value().strip() if body.apiKey else ""
    if not secret:
        previous = await model_config(db)
        previous_url = str(previous.get("baseURL") or "").strip().rstrip("/")
        if previous.get("key") and previous_url == target_url:
            secret = decrypt_api_key(previous["key"])
        else:
            raise ValueError("首次测试或变更模型地址时，请填写 API Key")

    result = await probe_llm_connectivity(
        api=values["api"],
        base_url=target_url,
        model=values["model"],
        api_key=secret,
    )
    return result.to_dict()


def new_turn(failure_id, kind, *, question=None, operator=None):
    return DailyAnalysisTurn(
        failure_id=failure_id,
        kind=kind,
        question=question,
        operator=operator,
        status="pending",
        created_at=utcnow(),
        events=[],
    )


async def queue_turn(db, failure_id, question, operator, *, stage=None):
    failure = await db.scalar(
        select(DailyPipelineFailure)
        .where(DailyPipelineFailure.id == failure_id)
        .with_for_update()
    )
    if failure is None:
        raise LookupError("失败用例不存在")
    if stage and question:
        raise ValueError("节点分析与追问请分别提交")
    if stage == "locate" and failure.problem_category != "code":
        raise ValueError("请先将失败用例确认为代码问题，再定位引入问题的 PR")
    if not (await model_config(db)).get("key"):
        raise ValueError("请先在 Daily 配置中保存分析模型")
    if await db.scalar(
        select(DailyAnalysisTurn.id)
        .where(
            DailyAnalysisTurn.failure_id == failure_id,
            DailyAnalysisTurn.status.in_(("pending", "running")),
        )
        .limit(1)
    ):
        raise ValueError("本用例已有待执行或正在运行的分析")
    row = new_turn(
        failure_id, "chat" if question else stage or "analysis", question=question, operator=operator
    )
    db.add(row)
    await db.commit()


async def history(db, failure_id):
    if not await db.get(DailyPipelineFailure, failure_id):
        raise LookupError("失败用例不存在")
    rows = await db.execute(
        select(DailyAnalysisTurn, DailyAnalysisEvaluation)
        .outerjoin(
            DailyAnalysisEvaluation,
            (DailyAnalysisEvaluation.turn_id == DailyAnalysisTurn.id)
            & DailyAnalysisEvaluation.recorded_at.is_not(None)
            & DailyAnalysisEvaluation.deleted_at.is_(None),
        )
        .where(DailyAnalysisTurn.failure_id == failure_id)
        .order_by(DailyAnalysisTurn.id)
    )
    return [
        {
            "id": str(row.id),
            "kind": row.kind,
            "status": row.status,
            "question": row.question,
            "operator": row.operator,
            "triggerMode": "automatic" if row.operator is None else "manual",
            "model": row.model,
            "answer": row.answer,
            "analysis": row.analysis,
            "canEvaluate": review is not None,
            "review": review_info(review),
            "events": row.events or [],
            "error": row.error,
            "createdAt": row.created_at.isoformat() + "Z",
        }
        for row, review in rows
    ]
