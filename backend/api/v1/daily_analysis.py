from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, StringConstraints

from api.deps import CurrentAdminUser, CurrentUser, DbSession
from daily_pipeline.failure_analysis.dashboard import (
    ModelSettings,
    history,
    model_config,
    public_config,
    queue_turn,
    save_model_config,
)

router = APIRouter()


@router.get("/analysis/model")
async def get_model(db: DbSession, user: CurrentUser):
    return public_config(await model_config(db))


@router.put("/analysis/model")
async def save_model(body: ModelSettings, db: DbSession, user: CurrentAdminUser):
    try:
        return await save_model_config(db, body)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


class AdvisoryRequest(BaseModel):
    stage: Literal["classify", "locate"] | None = None
    question: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
        | None
    ) = None


@router.get("/failed-cases/{failure_id}/analysis")
async def get_analysis(failure_id: int, db: DbSession, user: CurrentUser):
    try:
        return await history(db, failure_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/failed-cases/{failure_id}/analysis", status_code=202)
async def submit_turn(
    failure_id: int, body: AdvisoryRequest, db: DbSession, user: CurrentAdminUser
):
    try:
        await queue_turn(db, failure_id, body.question, user.username, stage=body.stage)
        return {"status": "pending"}
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
