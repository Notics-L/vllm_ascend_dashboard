"""Bugfix data contract. Timestamps in MySQL are naive UTC."""

import re
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

BEIJING = ZoneInfo("Asia/Shanghai")
EDITABLE = (
    "owner",
    "special_owner",
    "responsibility_area",
    "status",
    "closure_pr",
    "archive_scenario",
)
STATUSES = ("静态闭环", "待最小回归", "待适配", "待确认")
CONCLUSIONS = ("不受影响", "直接继承修复", "需要适配", "待确认")
LIST_FIELDS = (
    "pr_number",
    "upstream_pr_url",
    "pr_title",
    "merge_time",
    "merge_sha",
    "bugfix_summary",
    "impact_scenario",
    "ascend_conclusion",
    *EDITABLE,
    "closed_at",
)
ANALYSIS = (
    "record_id",
    "bug_category",
    "upstream_fix",
    "ascend_relation",
    "source_reachable",
    "fix_enters_ascend",
    "equivalent_handling",
    "rationale",
    "recommended_action",
    "priority",
    "validation_advice",
    "notes",
)


def now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None, microsecond=0)


def utc(value: str | None) -> datetime | None:
    if not value:
        return None
    value = re.sub(r"\s+([+-]\d\d:\d\d)$", r"\1", value.strip())
    day = re.fullmatch(r"(\d{4})[年./](\d\d?)[月./](\d\d?)日?", value)
    if day:
        year, month, day_of_month = day.groups()
        parsed = datetime(int(year), int(month), int(day_of_month))
    else:
        parsed = datetime.fromisoformat(value)
    if not parsed.tzinfo:
        parsed = parsed.replace(tzinfo=BEIJING)
    return parsed.astimezone(UTC).replace(tzinfo=None)


def areas(value: str | None) -> list[str]:
    return list(
        dict.fromkeys(v.strip() for v in re.split(r"[;；\r\n]", value or "") if v.strip())
    ) or ["待确认责任田"]


def protected_fields(keys) -> set[str]:
    protected = set(keys)
    for group in ({"status", "status_changed_at"}, {"closure_pr", "archive_scenario", "closed_at"}):
        if protected & group:
            protected.update(group)
    return protected
