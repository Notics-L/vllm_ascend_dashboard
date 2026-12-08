import json
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, PositiveInt, field_validator
from sqlalchemy import delete, select

from api.deps import CurrentUser, DbSession
from infrastructure.persistence.models import WorkflowActionLog
from workflow_actions.function_cron import next_occurrence
from workflow_actions.function_models import FunctionRun, PythonFunction
from workflow_actions.permissions import has_actions_permission

router = APIRouter()


async def operator(db: DbSession, current_user: CurrentUser):
    if not await has_actions_permission(db, current_user):
        raise HTTPException(403, "需要 Actions 模块操作权限")


class Definition(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    source: str = Field(min_length=1, max_length=16000)

    enabled: bool = True
    cron: str | None = Field(default=None, max_length=100)

    @field_validator("cron")
    @classmethod
    def validate_cron(cls, value: str | None) -> str | None:
        expression = " ".join((value or "").split()) or None
        next_occurrence(expression, datetime.now(UTC))
        return expression

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("请输入名称")
        return value.strip()


class EnabledUpdate(BaseModel):
    enabled: bool


class Selection(BaseModel):
    ids: set[PositiveInt] = Field(min_length=1)


class Invocation(BaseModel):
    event: dict = Field(default_factory=dict)

    @field_validator("event")
    @classmethod
    def limit_size(cls, event: dict) -> dict:
        if len(json.dumps(event).encode()) > 32768:
            raise ValueError("事件数据超过 32 KB")
        return event


async def find_function(db, function_id, *, lock=False):
    item = await db.get(PythonFunction, function_id, with_for_update=lock)
    if item is None:
        raise HTTPException(404, "函数不存在")
    return item


def set_schedule(item: PythonFunction, cron: str | None, enabled: bool) -> None:
    if (cron, enabled) != (item.cron, item.enabled):
        item.cron, item.enabled = cron, enabled
        item.next_run_at = next_occurrence(cron, datetime.now(UTC)) if enabled else None


def log(db, user, action, name):
    db.add(WorkflowActionLog(username=user.username, action=action, workflow_path="",
                             command_text=f"{action} {name}"))


@router.get("")
async def list_functions(db: DbSession, current_user: CurrentUser):
    rows = await db.execute(select(PythonFunction.id, PythonFunction.name, PythonFunction.enabled,
                                   PythonFunction.cron, PythonFunction.updated_by,
                                   PythonFunction.updated_at).order_by(PythonFunction.id.desc()))
    return {"items": rows.mappings().all()}


@router.get("/{function_id}")
async def get_function(function_id: int, db: DbSession, current_user: CurrentUser):
    return await find_function(db, function_id)


@router.post("", status_code=201, dependencies=[Depends(operator)])
async def create(request: Definition, db: DbSession, current_user: CurrentUser):
    item = PythonFunction(**request.model_dump(), updated_by=current_user.username)
    if item.enabled:
        item.next_run_at = next_occurrence(item.cron, datetime.now(UTC))
    db.add(item)
    log(db, current_user, "新建函数", item.name)
    await db.commit()
    return {"id": item.id}


@router.put("/{function_id}", dependencies=[Depends(operator)])
async def update(function_id: int, request: Definition, db: DbSession, current_user: CurrentUser):
    item = await find_function(db, function_id, lock=True)
    cron = request.cron if "cron" in request.model_fields_set else item.cron
    enabled = request.enabled if "enabled" in request.model_fields_set else item.enabled
    set_schedule(item, cron, enabled)
    item.name, item.source, item.updated_by = request.name, request.source, current_user.username
    log(db, current_user, "编辑函数", item.name)
    await db.commit()
    return {"id": item.id}


@router.patch("/{function_id}/enabled", dependencies=[Depends(operator)])
async def set_enabled(function_id: int, request: EnabledUpdate, db: DbSession, current_user: CurrentUser):
    item = await find_function(db, function_id, lock=True)
    if item.enabled != request.enabled:
        set_schedule(item, item.cron, request.enabled)
        item.updated_by = current_user.username
        log(db, current_user, "启用函数" if request.enabled else "禁用函数", item.name)
    await db.commit()
    return {"enabled": item.enabled}


@router.delete("", dependencies=[Depends(operator)])
async def remove(request: Selection, db: DbSession, current_user: CurrentUser):
    rows = (await db.execute(select(PythonFunction.id, PythonFunction.name)
                             .where(PythonFunction.id.in_(request.ids)).with_for_update())).all()
    for _, name in rows:
        log(db, current_user, "删除函数", name)
    await db.execute(delete(PythonFunction).where(PythonFunction.id.in_(request.ids)))
    await db.commit()
    return {"deleted": len(rows)}


@router.post("/{function_id}/runs", status_code=202, dependencies=[Depends(operator)])
async def invoke(function_id: int, request: Invocation, db: DbSession, current_user: CurrentUser):
    item = await find_function(db, function_id, lock=True)
    if not item.enabled:
        raise HTTPException(409, "函数已禁用，请先启用再运行")
    run = FunctionRun(username=current_user.username, source=item.source, event=request.event, status="queued")
    db.add(run)
    await db.flush()
    log(db, current_user, "运行函数", f"{item.name} (#{run.id})")
    await db.commit()
    return {"id": run.id}


@router.get("/runs/{run_id}")
async def result(run_id: int, db: DbSession, current_user: CurrentUser):
    run = await db.get(FunctionRun, run_id)
    if run is None or run.username != current_user.username:
        raise HTTPException(404, "运行记录不存在")
    return {"id": run.id, "status": run.status, "output": run.output}
