"""Database-backed configuration and advisory requests for the Daily dashboard."""

import json
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, SecretStr, field_validator
from sqlalchemy import select

from infrastructure.core.security import encrypt_api_key
from infrastructure.persistence.daily_pipeline_settings import read_settings, set_setting
from infrastructure.persistence.models.daily_pipeline_tracking import (
    DailyAnalysisTurn,
    DailyPipelineFailure,
)

MODEL_SETTING = "failure_analysis_model"


def utcnow():
    return datetime.now(UTC).replace(tzinfo=None)


class ModelSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    provider: str = Field(default="daily-model", pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
    api: Literal["openai-completions", "anthropic-messages"] = "openai-completions"
    baseURL: HttpUrl
    model: str = Field(min_length=1, max_length=200)
    maxTokens: int = Field(ge=1, le=1048576)
    automatic: bool = False
    apiKey: SecretStr | None = Field(default=None, max_length=4096)

    @field_validator("baseURL")
    @classmethod
    def check_endpoint(cls, url):
        if url.scheme != "https" or url.username or url.password or url.query or url.fragment:
            raise ValueError("模型地址须为 HTTPS，且不包含账号、密码或查询参数")
        return url


async def model_config(db):
    raw = (await read_settings(db, MODEL_SETTING)).get(MODEL_SETTING)
    return json.loads(raw) if raw else {}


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
    rows = await db.scalars(
        select(DailyAnalysisTurn)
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
            "model": row.model,
            "answer": row.answer,
            "analysis": row.analysis,
            "events": row.events or [],
            "error": row.error,
            "createdAt": row.created_at.isoformat() + "Z",
        }
        for row in rows
    ]
