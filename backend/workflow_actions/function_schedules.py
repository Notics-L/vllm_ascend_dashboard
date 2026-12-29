"""定时执行命令（Action 函数）：保存参数与时间，到点由执行器入队运行。"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, PositiveInt, field_validator, model_validator
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import User, WorkflowActionLog
from workflow_actions.function_models import (
    ActionFunctionSchedule,
    ActionFunctionScheduleGroup,
    FunctionRun,
    PythonFunction,
)
from workflow_actions.function_params import build_event, get_quick_config, resolve_function_meta
from workflow_actions.permissions import (
    require_actions_permission,
    require_execution_user,
    require_function_user,
)

logger = logging.getLogger(__name__)

SCHEDULE_TIMEZONE = ZoneInfo("Asia/Shanghai")
MAX_SCHEDULES = 20
MAX_EVENT_BYTES = 32768
# 超过该延迟仍未入队的任务视为错过，不再补跑
MISSED_GRACE = timedelta(minutes=30)
OTHER_GROUP = "其他"
MAX_GROUP_NAME = 100


def parse_wall_clock(value: str) -> datetime:
    """把北京时间的 'YYYY-MM-DD HH:mm' 转为 naive UTC。"""
    try:
        local = datetime.strptime(value.strip(), "%Y-%m-%d %H:%M")
    except ValueError as exc:
        raise ValueError("执行时间格式应为 YYYY-MM-DD HH:mm") from exc
    return local.replace(tzinfo=SCHEDULE_TIMEZONE).astimezone(UTC).replace(tzinfo=None)


def parse_time(value: str) -> tuple[int, int]:
    parts = value.strip().split(":")
    if len(parts) != 2 or not all(part.isdigit() for part in parts):
        raise ValueError("时间格式应为 HH:mm")
    hour, minute = int(parts[0]), int(parts[1])
    if hour > 23 or minute > 59:
        raise ValueError("时间格式应为 HH:mm")
    return hour, minute


def next_run(
    kind: str,
    run_at: datetime | None,
    time_hhmm: str | None,
    weekdays: list[int] | None,
    now: datetime,
) -> datetime | None:
    """下一次执行时刻（naive UTC）；没有可执行的时刻时返回 None。now 为 naive UTC。"""
    if kind == "once":
        return run_at if run_at is not None and run_at > now else None
    hour, minute = parse_time(time_hhmm or "")
    local_now = now.replace(tzinfo=UTC).astimezone(SCHEDULE_TIMEZONE)
    candidate = local_now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if kind == "daily":
        if candidate <= local_now:
            candidate += timedelta(days=1)
    else:
        days = set(weekdays or ())
        for offset in range(8):
            day = candidate + timedelta(days=offset)
            if day > local_now and day.weekday() in days:
                candidate = day
                break
        else:
            return None
    return candidate.astimezone(UTC).replace(tzinfo=None)


def effective_group(schedule: ActionFunctionSchedule) -> str:
    """手动分组优先；否则取参数里的 BRANCH；都没有归入“其他”。"""
    if schedule.group_name:
        return schedule.group_name
    branch = (schedule.event or {}).get("BRANCH")
    text = str(branch).strip() if branch is not None else ""
    return text or OTHER_GROUP


class CommandSchedulePayload(BaseModel):
    function_id: PositiveInt
    event: dict = Field(default_factory=dict)
    kind: Literal["once", "daily", "weekly"]
    run_at: str | None = None
    time_hhmm: str | None = None
    weekdays: list[int] = Field(default_factory=list)
    enabled: bool = True

    @field_validator("event")
    @classmethod
    def limit_event(cls, event: dict) -> dict:
        if len(json.dumps(event).encode()) > MAX_EVENT_BYTES:
            raise ValueError("事件数据超过 32 KB")
        return event

    @model_validator(mode="after")
    def check_kind(self):
        if self.kind == "once":
            if not self.run_at:
                raise ValueError("请选择执行时间")
            parse_wall_clock(self.run_at)
            self.time_hhmm, self.weekdays = None, []
        else:
            parse_time(self.time_hhmm or "")
            if self.kind == "weekly":
                days = sorted(set(self.weekdays))
                if not days:
                    raise ValueError("请至少选择一天")
                if any(day < 0 or day > 6 for day in days):
                    raise ValueError("星期只能是 0（周一）到 6（周日）")
                self.weekdays = days
            else:
                self.weekdays = []
            self.run_at = None
        return self


class CommandScheduleEnabled(BaseModel):
    enabled: bool


class CommandScheduleGroupPayload(BaseModel):
    name: str = Field(min_length=1, max_length=MAX_GROUP_NAME)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("分组名不能为空")
        if value == OTHER_GROUP:
            raise ValueError("分组名不能为“其他”")
        return value


class CommandScheduleGroupUpdate(BaseModel):
    # null 或“其他”表示清除手动归属，回到按分支参数自动归组
    group_name: str | None = None

    @field_validator("group_name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value or value == OTHER_GROUP:
            return None
        if len(value) > MAX_GROUP_NAME:
            raise ValueError(f"分组名最多 {MAX_GROUP_NAME} 个字符")
        return value


async def _function(db: AsyncSession, function_id: int) -> PythonFunction:
    item = await db.get(PythonFunction, function_id)
    if item is None:
        raise ValueError("命令不存在")
    return item


async def _effective_event(db: AsyncSession, function: PythonFunction, event: dict) -> dict:
    meta = resolve_function_meta(function.source, await get_quick_config(db, function.id))
    return build_event(meta["params"], event)


def _schedule_dict(schedule: ActionFunctionSchedule, function: PythonFunction | None) -> dict:
    return {
        "id": schedule.id,
        "function_id": schedule.function_id,
        "function_name": function.name if function else None,
        "event": schedule.event or {},
        "kind": schedule.kind,
        "run_at": schedule.run_at,
        "time_hhmm": schedule.time_hhmm,
        "weekdays": schedule.weekdays or [],
        "enabled": bool(schedule.enabled),
        "setter_username": schedule.setter_username,
        "next_run_at": schedule.next_run_at,
        "last_run_at": schedule.last_run_at,
        "last_ok": schedule.last_ok,
        "last_msg": schedule.last_msg,
        "group": effective_group(schedule),
        "group_name": schedule.group_name,
        "created_at": schedule.created_at,
        "updated_at": schedule.updated_at,
    }


async def list_command_schedules(db: AsyncSession) -> list[dict]:
    rows = (await db.execute(
        select(ActionFunctionSchedule, PythonFunction)
        .join(PythonFunction, PythonFunction.id == ActionFunctionSchedule.function_id, isouter=True)
        .order_by(ActionFunctionSchedule.id.desc())
    )).all()
    return [_schedule_dict(schedule, function) for schedule, function in rows]


def _plan(payload: CommandSchedulePayload, now: datetime) -> tuple[datetime | None, datetime | None]:
    run_at = parse_wall_clock(payload.run_at) if payload.kind == "once" and payload.run_at else None
    fire = next_run(payload.kind, run_at, payload.time_hhmm, payload.weekdays, now)
    if payload.enabled and fire is None:
        raise ValueError("执行时间必须晚于当前时间")
    return run_at, (fire if payload.enabled else None)


async def create_command_schedule(db: AsyncSession, user: User, payload: CommandSchedulePayload) -> dict:
    await require_actions_permission(db, user)
    if payload.enabled:
        await require_execution_user(db, user.id, "actions.schedule.toggle")
    total = int((await db.execute(select(func.count()).select_from(ActionFunctionSchedule))).scalar_one())
    if total >= MAX_SCHEDULES:
        raise ValueError(f"最多创建 {MAX_SCHEDULES} 个定时任务")
    function = await _function(db, payload.function_id)
    event = await _effective_event(db, function, payload.event)
    run_at, fire = _plan(payload, datetime.now(UTC).replace(tzinfo=None))
    schedule = ActionFunctionSchedule(
        function_id=function.id, event=event, kind=payload.kind, run_at=run_at,
        time_hhmm=payload.time_hhmm, weekdays=payload.weekdays, enabled=payload.enabled,
        setter_user_id=user.id, setter_username=user.username, next_run_at=fire,
    )
    db.add(schedule)
    db.add(WorkflowActionLog(username=user.username, action="新建定时任务", workflow_path="",
                             command_text=f"新建定时任务 {function.name}"))
    await db.commit()
    await db.refresh(schedule)
    return _schedule_dict(schedule, function)


async def update_command_schedule(
    db: AsyncSession, user: User, schedule_id: int, payload: CommandSchedulePayload,
) -> dict | None:
    await require_actions_permission(db, user)
    schedule = await db.get(ActionFunctionSchedule, schedule_id, with_for_update=True)
    if schedule is None:
        return None
    # Saving replaces the accountable user and next run, even if enabled stays true.
    if schedule.enabled or payload.enabled:
        await require_execution_user(db, user.id, "actions.schedule.toggle")
    function = await _function(db, payload.function_id)
    event = await _effective_event(db, function, payload.event)
    run_at, fire = _plan(payload, datetime.now(UTC).replace(tzinfo=None))
    schedule.function_id, schedule.event = function.id, event
    schedule.kind, schedule.run_at = payload.kind, run_at
    schedule.time_hhmm, schedule.weekdays = payload.time_hhmm, payload.weekdays
    schedule.enabled, schedule.next_run_at = payload.enabled, fire
    schedule.setter_user_id, schedule.setter_username = user.id, user.username
    db.add(WorkflowActionLog(username=user.username, action="修改定时任务", workflow_path="",
                             command_text=f"修改定时任务 {function.name} (#{schedule.id})"))
    await db.commit()
    await db.refresh(schedule)
    return _schedule_dict(schedule, function)


async def set_command_schedule_enabled(
    db: AsyncSession, user: User, schedule_id: int, enabled: bool,
) -> dict | None:
    await require_actions_permission(db, user)
    schedule = await db.get(ActionFunctionSchedule, schedule_id, with_for_update=True)
    if schedule is None:
        return None
    if schedule.enabled != enabled:
        fire = None
        if enabled:
            fire = next_run(schedule.kind, schedule.run_at, schedule.time_hhmm, schedule.weekdays,
                            datetime.now(UTC).replace(tzinfo=None))
            if fire is None:
                raise ValueError("执行时间已过，请修改执行时间后再启用")
        schedule.enabled, schedule.next_run_at = enabled, fire
        schedule.setter_user_id, schedule.setter_username = user.id, user.username
        db.add(WorkflowActionLog(username=user.username, action="启用定时任务" if enabled else "停用定时任务",
                                 workflow_path="", command_text=f"定时任务 #{schedule.id}"))
        await db.commit()
        await db.refresh(schedule)
    return _schedule_dict(schedule, await db.get(PythonFunction, schedule.function_id))


async def delete_command_schedule(db: AsyncSession, user: User, schedule_id: int) -> bool:
    await require_actions_permission(db, user)
    schedule = await db.get(ActionFunctionSchedule, schedule_id, with_for_update=True)
    if schedule is None:
        return False
    db.add(WorkflowActionLog(username=user.username, action="删除定时任务", workflow_path="",
                             command_text=f"定时任务 #{schedule.id}"))
    await db.delete(schedule)
    await db.commit()
    return True


async def trigger_command_schedule(db: AsyncSession, user: User, schedule_id: int) -> int | None:
    """立即执行一次，不改变下一次执行时间。返回函数运行记录 id。"""
    await require_actions_permission(db, user)
    schedule = await db.get(ActionFunctionSchedule, schedule_id)
    if schedule is None:
        return None
    function = await _function(db, schedule.function_id)
    event = await _effective_event(db, function, schedule.event or {})
    owner = await require_function_user(db, user.id, scheduled=False, command_schedule_id=schedule.id)
    run = FunctionRun(user_id=owner.id, username=owner.username, source=function.source,
                      event=event, status="queued", is_scheduled=False, command_schedule_id=schedule.id)
    db.add(run)
    await db.flush()
    db.add(WorkflowActionLog(username=owner.username, action="运行函数", workflow_path="",
                             command_text=f"（定时任务 #{schedule.id} 立即执行）{function.name} (#{run.id})"))
    await db.commit()
    return run.id


async def list_command_schedule_groups(db: AsyncSession) -> list[dict]:
    rows = (await db.execute(
        select(ActionFunctionScheduleGroup).order_by(ActionFunctionScheduleGroup.id)
    )).scalars().all()
    return [{"id": group.id, "name": group.name} for group in rows]


async def create_command_schedule_group(db: AsyncSession, user: User, payload: CommandScheduleGroupPayload) -> dict:
    await require_actions_permission(db, user)
    exists = await db.scalar(
        select(ActionFunctionScheduleGroup.id).where(ActionFunctionScheduleGroup.name == payload.name)
    )
    if exists:
        raise ValueError("分组已存在")
    group = ActionFunctionScheduleGroup(name=payload.name)
    db.add(group)
    db.add(WorkflowActionLog(username=user.username, action="新建定时任务分组", workflow_path="",
                             command_text=f"新建定时任务分组 {group.name}"))
    await db.commit()
    await db.refresh(group)
    return {"id": group.id, "name": group.name}


async def delete_command_schedule_group(db: AsyncSession, user: User, group_id: int) -> bool:
    await require_actions_permission(db, user)
    group = await db.get(ActionFunctionScheduleGroup, group_id)
    if group is None:
        return False
    # 该分组下的手动归属全部清除，记录回到按分支参数自动归组
    await db.execute(
        update(ActionFunctionSchedule).where(ActionFunctionSchedule.group_name == group.name).values(group_name=None)
    )
    db.add(WorkflowActionLog(username=user.username, action="删除定时任务分组", workflow_path="",
                             command_text=f"删除定时任务分组 {group.name}"))
    await db.delete(group)
    await db.commit()
    return True


async def set_command_schedule_group(
    db: AsyncSession, user: User, schedule_id: int, group_name: str | None,
) -> dict | None:
    await require_actions_permission(db, user)
    schedule = await db.get(ActionFunctionSchedule, schedule_id, with_for_update=True)
    if schedule is None:
        return None
    if schedule.group_name != group_name:
        schedule.group_name = group_name
        db.add(WorkflowActionLog(username=user.username, action="调整定时任务分组", workflow_path="",
                                 command_text=f"定时任务 #{schedule.id} → {group_name or '自动'}"))
        await db.commit()
        await db.refresh(schedule)
    return _schedule_dict(schedule, await db.get(PythonFunction, schedule.function_id))


async def enqueue_due_command_schedules() -> None:
    """把到点的定时任务加入函数执行队列；每次执行前重新校验设置人的权限。"""
    now = datetime.now(UTC).replace(tzinfo=None)
    async with SessionLocal() as db:
        due = await db.scalars(
            select(ActionFunctionSchedule)
            .where(ActionFunctionSchedule.enabled.is_(True), ActionFunctionSchedule.next_run_at <= now)
            .order_by(ActionFunctionSchedule.next_run_at, ActionFunctionSchedule.id)
            .limit(50).with_for_update(skip_locked=True)
        )
        for schedule in due:
            due_at = schedule.next_run_at
            try:
                following = next_run(schedule.kind, schedule.run_at, schedule.time_hhmm, schedule.weekdays, now)
            except ValueError as exc:
                schedule.enabled, schedule.next_run_at = False, None
                schedule.last_run_at, schedule.last_ok, schedule.last_msg = now, False, f"配置无效：{exc}"
                continue
            if schedule.kind == "once":
                schedule.enabled, schedule.next_run_at = False, None
            else:
                schedule.next_run_at = following
            if now - due_at > MISSED_GRACE:
                schedule.last_run_at, schedule.last_ok, schedule.last_msg = due_at, None, "错过执行时间，未触发"
                continue
            function = await db.get(PythonFunction, schedule.function_id)
            if function is None:
                schedule.last_run_at, schedule.last_ok, schedule.last_msg = now, False, "命令不存在"
                continue
            try:
                owner = await require_function_user(
                    db, schedule.setter_user_id, scheduled=True, command_schedule_id=schedule.id,
                )
            except PermissionError as exc:
                reason = f"定时任务已暂停：{exc}"
                schedule.enabled, schedule.next_run_at = False, None
                schedule.last_run_at, schedule.last_ok, schedule.last_msg = now, False, reason
                db.add(WorkflowActionLog(username=schedule.setter_username, action="定时任务暂停",
                                         workflow_path="", command_text=f"{function.name} {reason}"))
                continue
            try:
                event = await _effective_event(db, function, schedule.event or {})
            except ValueError as exc:
                schedule.last_run_at, schedule.last_ok, schedule.last_msg = now, False, f"参数无效：{exc}"
                continue
            run = FunctionRun(user_id=owner.id, username=owner.username, source=function.source,
                              event=event, status="queued", is_scheduled=True, command_schedule_id=schedule.id)
            db.add(run)
            await db.flush()
            db.add(WorkflowActionLog(username=owner.username, action="定时运行函数", workflow_path="",
                                     command_text=f"定时运行函数 {function.name}（定时任务 #{schedule.id}）(#{run.id})"))
            schedule.last_run_at, schedule.last_ok, schedule.last_msg = now, True, f"已加入执行队列（#{run.id}）"
        await db.commit()
