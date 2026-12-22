from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, StringConstraints

from api.deps import CurrentAdminUser, CurrentUser, DbSession
from daily_pipeline.agent_evaluation import (
    EvaluationConflict,
    EvaluationDelete,
    EvaluationInput,
    EvaluationList,
    analysis_page,
    delete_evaluations,
    interception_page,
    save_evaluation,
)
from daily_pipeline.failure_analysis.dashboard import (
    ModelSettings,
    history,
    model_config,
    public_config,
    queue_turn,
    save_model_config,
    test_model_config,
)

router = APIRouter()


@router.get("/agent-evaluation/analyses")
async def evaluated_analyses(
    db: DbSession, user: CurrentUser,
    page: int = Query(1, ge=1), size: int = Query(10, ge=1, le=100),
    start: date | None = None, end: date | None = None, name: str = Query("", max_length=255),
):
    try:
        return await analysis_page(db, page, size, start, end, name)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.put("/agent-evaluation/analyses/{turn_id}")
async def evaluate_analysis(turn_id: int, body: EvaluationInput, db: DbSession, user: CurrentAdminUser):
    try:
        return await save_evaluation(db, turn_id, body, user.username)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except EvaluationConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/agent-evaluation/interceptions")
async def recommendation_interceptions(
    db: DbSession, user: CurrentUser,
    page: int = Query(1, ge=1), size: int = Query(10, ge=1, le=100),
    start: date | None = None, end: date | None = None, name: str = Query("", max_length=255),
):
    try:
        return await interception_page(db, page, size, start, end, name)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/agent-evaluation/{section}")
async def delete_agent_evaluations(
    section: EvaluationList, body: EvaluationDelete, db: DbSession, user: CurrentAdminUser,
):
    try:
        return await delete_evaluations(db, section, body)
    except EvaluationConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/analysis/model")
async def get_model(db: DbSession, user: CurrentUser):
    return public_config(await model_config(db))


@router.put("/analysis/model")
async def save_model(body: ModelSettings, db: DbSession, user: CurrentAdminUser):
    try:
        return await save_model_config(db, body)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/analysis/model/test")
async def test_model(body: ModelSettings, db: DbSession, user: CurrentAdminUser):
    try:
        return await test_model_config(db, body)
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
