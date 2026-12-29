from datetime import datetime
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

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
