from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import ValidationError

from workflow_actions import function_schedules as schedules
from workflow_actions.function_models import ActionFunctionSchedule, FunctionRun, PythonFunction
from workflow_actions.function_schedules import (
    CommandScheduleGroupPayload,
    CommandScheduleGroupUpdate,
    CommandSchedulePayload,
    effective_group,
    next_run,
    parse_time,
    parse_wall_clock,
)


def test_wall_clock_is_beijing_time():
    assert parse_wall_clock("2026-12-30 02:00") == datetime(2026, 12, 29, 18, 0)
    with pytest.raises(ValueError):
        parse_wall_clock("2026-12-30T02:00")
    assert parse_time("02:05") == (2, 5)
    for invalid in ("25:00", "2", "ab:cd", "02:60"):
        with pytest.raises(ValueError):
            parse_time(invalid)


def test_next_run_daily_rolls_to_tomorrow():
    now = datetime(2026, 12, 29, 1, 0)  # 北京时间 2026-12-29 09:00（周二）
    assert next_run("daily", None, "02:00", [], now) == datetime(2026, 12, 29, 18, 0)
    assert next_run("daily", None, "10:00", [], now) == datetime(2026, 12, 29, 2, 0)


def test_next_run_weekly_picks_the_next_matching_weekday():
    now = datetime(2026, 12, 29, 1, 0)  # 周二 09:00
    assert next_run("weekly", None, "10:00", [1], now) == datetime(2026, 12, 29, 2, 0)  # 今天稍后
    assert next_run("weekly", None, "08:00", [1], now) == datetime(2027, 1, 5, 0, 0)  # 下周二
    assert next_run("weekly", None, "08:00", [0], now) == datetime(2027, 1, 4, 0, 0)  # 下周一


def test_next_run_once_only_in_the_future():
    now = datetime(2026, 12, 29, 1, 0)
    assert next_run("once", datetime(2026, 12, 29, 2, 0), None, [], now) == datetime(2026, 12, 29, 2, 0)
    assert next_run("once", datetime(2026, 12, 29, 1, 0), None, [], now) is None
    assert next_run("once", None, None, [], now) is None


def test_payload_requires_kind_specific_fields():
    once = CommandSchedulePayload(function_id=1, kind="once", run_at="2026-12-30 02:00", time_hhmm="03:00")
    assert once.time_hhmm is None and once.weekdays == []
    weekly = CommandSchedulePayload(function_id=1, kind="weekly", time_hhmm="02:00", weekdays=[3, 1, 1])
    assert weekly.weekdays == [1, 3] and weekly.run_at is None
    for invalid in (
        {"function_id": 1, "kind": "once"},
        {"function_id": 1, "kind": "daily"},
        {"function_id": 1, "kind": "daily", "time_hhmm": "25:00"},
        {"function_id": 1, "kind": "weekly", "time_hhmm": "02:00"},
        {"function_id": 1, "kind": "weekly", "time_hhmm": "02:00", "weekdays": [7]},
        {"function_id": 0, "kind": "daily", "time_hhmm": "02:00"},
    ):
        with pytest.raises(ValidationError):
            CommandSchedulePayload(**invalid)


def test_payload_rejects_oversized_event():
    with pytest.raises(ValidationError):
        CommandSchedulePayload(function_id=1, kind="daily", time_hhmm="02:00", event={"blob": "x" * 40000})


def test_effective_group_prefers_manual_then_branch():
    def schedule(group_name, event):
        return SimpleNamespace(group_name=group_name, event=event)

    assert effective_group(schedule("releases/v0.35.0rc", {"BRANCH": "main"})) == "releases/v0.35.0rc"
    assert effective_group(schedule(None, {"BRANCH": " main "})) == "main"
    assert effective_group(schedule(None, {"BRANCH": 7})) == "7"
    assert effective_group(schedule(None, {"BRANCH": ""})) == "其他"
    assert effective_group(schedule(None, {})) == "其他"
    assert effective_group(schedule(None, None)) == "其他"


def test_group_payload_validation():
    assert CommandScheduleGroupPayload(name="  main  ").name == "main"
    for invalid in ("", "   ", "其他"):
        with pytest.raises(ValidationError):
            CommandScheduleGroupPayload(name=invalid)
    assert CommandScheduleGroupUpdate(group_name=" main ").group_name == "main"
    assert CommandScheduleGroupUpdate(group_name="其他").group_name is None
    assert CommandScheduleGroupUpdate(group_name="  ").group_name is None
    assert CommandScheduleGroupUpdate().group_name is None


@pytest.mark.asyncio
@pytest.mark.parametrize(("existing", "enabled"), [(None, True), (False, True), (True, False), (True, True)])
async def test_edit_cannot_enable_disable_or_rewrite_an_active_task(monkeypatch, existing, enabled):
    user = SimpleNamespace(id=8, username="editor")
    db = MagicMock(get=AsyncMock(return_value=ActionFunctionSchedule(enabled=existing)))
    monkeypatch.setattr(schedules, "require_actions_permission", AsyncMock())
    check = AsyncMock(side_effect=PermissionError("missing toggle"))
    monkeypatch.setattr(schedules, "require_execution_user", check)
    payload = CommandSchedulePayload(function_id=2, kind="daily", time_hhmm="02:00", enabled=enabled)
    with pytest.raises(PermissionError, match="missing toggle"):
        if existing is None:
            await schedules.create_command_schedule(db, user, payload)
        else:
            await schedules.update_command_schedule(db, user, 1, payload)
    check.assert_awaited_once_with(db, user.id, "actions.schedule.toggle")
    db.add.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("scheduled", [True, False])
async def test_command_schedule_run_preserves_origin_before_queueing(monkeypatch, scheduled):
    now = datetime.now(UTC).replace(tzinfo=None)
    user = SimpleNamespace(id=8, username="operator")
    task = ActionFunctionSchedule(
        id=7, function_id=4, enabled=True, kind="daily", time_hhmm="02:00", next_run_at=now,
        setter_user_id=5, event={},
    )
    function = PythonFunction(id=4, name="example", source="pass")
    db = MagicMock(
        get=AsyncMock(side_effect=[function] if scheduled else [task, function]),
        scalars=AsyncMock(return_value=[task]), flush=AsyncMock(), commit=AsyncMock(),
    )
    db.__aenter__.return_value = db
    check = AsyncMock(return_value=user)
    monkeypatch.setattr(schedules, "SessionLocal", lambda: db)
    monkeypatch.setattr(schedules, "require_actions_permission", AsyncMock())
    monkeypatch.setattr(schedules, "require_function_user", check)
    monkeypatch.setattr(schedules, "_effective_event", AsyncMock(return_value={}))
    if scheduled:
        await schedules.enqueue_due_command_schedules()
    else:
        await schedules.trigger_command_schedule(db, user, task.id)
    check.assert_awaited_once_with(
        db, task.setter_user_id if scheduled else user.id, scheduled=scheduled, command_schedule_id=task.id,
    )
    run, = [call.args[0] for call in db.add.call_args_list if isinstance(call.args[0], FunctionRun)]
    assert (run.is_scheduled, run.command_schedule_id) == (scheduled, task.id)
