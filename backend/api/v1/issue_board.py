"""Issue 看板 API：实时读取 GitHub 仓库 issue（只读）。

数据全部来自 GitHub Search API，不落库。统计口径：
- 总数：仓库当前 open / closed 的 issue 总数（Search API 的 total_count）
- 周期新增 / 关闭：最近 ``days`` 天内创建 / 关闭的 issue
- 趋势：按自然周（周一为起点）统计周期内的新增与关闭数量
- 标签分布：周期内新增 issue 的标签分布；另有「本周」「当天」两个口径，
  未打标签的 issue 归入「未添加标签」并固定排在第一位

GitHub Search API 限流较紧（认证 30 次/分钟），因此 overview 结果在进程内缓存
``CACHE_TTL_SECONDS``，并且每个查询最多翻 ``MAX_PAGES`` 页。
"""
from __future__ import annotations

import asyncio
import logging
import time
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
from fastapi import APIRouter, Query

from api.deps import CurrentUser
from infrastructure.clients.github_http import GitHubAsyncClient
from infrastructure.core.config import settings
from infrastructure.core.github_credentials import global_github_credential

router = APIRouter()
logger = logging.getLogger(__name__)

MAX_PAGES = 10  # 每个查询最多翻 10 页，即 1000 条
PAGE_SIZE = 100
# Search API 限流（认证 30 次/分钟）下，翻页之间留一点间隔
PAGE_INTERVAL_SECONDS = 0.4
CACHE_TTL_SECONDS = 300

_overview_cache: dict[int, tuple[float, dict[str, Any]]] = {}
_overview_lock = asyncio.Lock()


def _repository() -> str:
    return f"{settings.GITHUB_OWNER or 'vllm-project'}/{settings.GITHUB_REPO or 'vllm-ascend'}"


def _parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _issue_row(item: dict[str, Any]) -> dict[str, Any]:
    """把 GitHub issue 原始结构裁剪成前端需要的字段。"""
    user = item.get("user") or {}
    return {
        "number": item.get("number"),
        "title": item.get("title") or "",
        "state": item.get("state"),
        "html_url": item.get("html_url"),
        "author": user.get("login"),
        "labels": [
            {"name": label.get("name"), "color": label.get("color")}
            for label in item.get("labels") or []
            if isinstance(label, dict)
        ],
        "assignees": [
            assignee.get("login")
            for assignee in item.get("assignees") or []
            if isinstance(assignee, dict)
        ],
        "comments": item.get("comments", 0),
        "created_at": item.get("created_at"),
        "updated_at": item.get("updated_at"),
        "closed_at": item.get("closed_at"),
    }


UNLABELED_NAME = "未添加标签"


def _label_distribution(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按标签统计 issue 数量，并附带其中仍未关闭（state=open）的数量。

    没打任何标签的 issue 归入「未添加标签」，并固定排在第一位（不管数量多少）。
    """
    counter: Counter[str] = Counter()
    open_counter: Counter[str] = Counter()
    colors: dict[str, str | None] = {}
    unlabeled = 0
    unlabeled_open = 0
    for item in items:
        is_open = item.get("state") == "open"
        names = [
            (str(label["name"]), label.get("color"))
            for label in item.get("labels") or []
            if isinstance(label, dict) and label.get("name")
        ]
        if not names:
            unlabeled += 1
            if is_open:
                unlabeled_open += 1
            continue
        for name, color in names:
            counter[name] += 1
            colors.setdefault(name, color)
            if is_open:
                open_counter[name] += 1

    rows: list[dict[str, Any]] = []
    if unlabeled:
        rows.append(
            {
                "name": UNLABELED_NAME,
                "count": unlabeled,
                "open_count": unlabeled_open,
                "color": None,
            }
        )
    rows.extend(
        {
            "name": name,
            "count": count,
            "open_count": open_counter.get(name, 0),
            "color": colors.get(name),
        }
        for name, count in counter.most_common(12)
    )
    return rows


async def _search(
    client: GitHubAsyncClient,
    query: str,
    *,
    page: int = 1,
    per_page: int = PAGE_SIZE,
    sort: str = "created",
    order: str = "desc",
) -> dict[str, Any]:
    response = await client.get(
        "/search/issues",
        params={
            "q": query,
            "sort": sort,
            "order": order,
            "per_page": per_page,
            "page": page,
        },
    )
    response.raise_for_status()
    return response.json()


async def _search_all(
    client: GitHubAsyncClient, query: str
) -> tuple[list[dict[str, Any]], int, bool]:
    """翻页拉取全部命中项，返回 (条目, total_count, 是否被截断)。"""
    first = await _search(client, query, page=1)
    total = int(first.get("total_count") or 0)
    items = list(first.get("items") or [])
    truncated = total > len(items)

    page = 2
    while page <= MAX_PAGES and len(items) < total:
        await asyncio.sleep(PAGE_INTERVAL_SECONDS)
        data = await _search(client, query, page=page)
        batch = data.get("items") or []
        if not batch:
            break
        items.extend(batch)
        truncated = total > len(items)
        if len(batch) < PAGE_SIZE:
            break
        page += 1
    return items, total, truncated


def _week_start(moment: datetime) -> datetime:
    """所在自然周的周一 00:00（UTC）。"""
    start = moment - timedelta(days=moment.weekday())
    return start.replace(hour=0, minute=0, second=0, microsecond=0)


async def _build_overview(days: int) -> dict[str, Any]:
    credential = global_github_credential()
    repository = _repository()
    if not credential:
        return {
            "available": False,
            "reason": "未配置 GITHUB_TOKEN，无法调用 GitHub API。请在系统配置中设置后再试。",
            "repository": repository,
            "days": days,
        }

    now = datetime.now(UTC)
    start = now - timedelta(days=days)
    start_date = start.date().isoformat()
    week_start_date = _week_start(now).date().isoformat()
    today = now.date().isoformat()
    base = f"repo:{repository} is:issue"

    try:
        async with GitHubAsyncClient(
            audit_source="issue_board",
            credential=credential,
            headers={
                "Accept": "application/vnd.github+json",
                "User-Agent": f"{repository}-dashboard",
            },
            timeout=30.0,
        ) as client:
            open_result = await _search(client, f"{base} is:open", per_page=1)
            closed_result = await _search(client, f"{base} is:closed", per_page=1)
            created_items, created_total, created_truncated = await _search_all(
                client, f"{base} created:>={start_date}"
            )
            closed_items, closed_total, closed_truncated = await _search_all(
                client, f"{base} is:closed closed:>={start_date}"
            )
            # 本周（自然周，周一起）与当天（UTC 自然日）新增的 issue，单独查询，
            # 这样统计口径不受 days 影响
            weekly_items, _, weekly_truncated = await _search_all(
                client, f"{base} created:>={week_start_date}"
            )
            daily_items, _, daily_truncated = await _search_all(
                client, f"{base} created:>={today}"
            )
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        logger.error("Issue 看板请求 GitHub 失败：HTTP %s", status)
        reason = (
            "GitHub API 限流，请稍后再试。"
            if status in (403, 429)
            else f"GitHub API 返回 HTTP {status}。"
        )
        return {"available": False, "reason": reason, "repository": repository, "days": days}
    except Exception as exc:  # noqa: BLE001 - 统一转成页面可读的提示
        logger.error("Issue 看板请求 GitHub 失败：%s", type(exc).__name__)
        return {
            "available": False,
            "reason": "请求 GitHub API 失败，请稍后再试。",
            "repository": repository,
            "days": days,
        }

    # 趋势：周期覆盖到的每个自然周都补一个桶，避免前端出现断档
    buckets: dict[str, dict[str, int]] = {}
    cursor = _week_start(start)
    while cursor <= now:
        buckets[cursor.date().isoformat()] = {"created": 0, "closed": 0}
        cursor += timedelta(days=7)

    label_counter: Counter[str] = Counter()
    label_open_counter: Counter[str] = Counter()
    label_colors: dict[str, str | None] = {}

    for item in created_items:
        created_at = _parse_time(item.get("created_at"))
        if created_at:
            key = _week_start(created_at).date().isoformat()
            if key in buckets:
                buckets[key]["created"] += 1
        is_open = item.get("state") == "open"
        for label in item.get("labels") or []:
            if not isinstance(label, dict) or not label.get("name"):
                continue
            name = str(label["name"])
            label_counter[name] += 1
            if is_open:
                label_open_counter[name] += 1
            label_colors.setdefault(name, label.get("color"))

    close_durations: list[float] = []
    for item in closed_items:
        closed_at = _parse_time(item.get("closed_at"))
        created_at = _parse_time(item.get("created_at"))
        if closed_at:
            key = _week_start(closed_at).date().isoformat()
            if key in buckets:
                buckets[key]["closed"] += 1
        if closed_at and created_at and closed_at >= created_at:
            close_durations.append((closed_at - created_at).total_seconds() / 86400)

    avg_close_days = (
        round(sum(close_durations) / len(close_durations), 1) if close_durations else None
    )

    return {
        "available": True,
        "repository": repository,
        "days": days,
        "generated_at": now.isoformat(),
        "cached": False,
        # 命中数超过 1000 时趋势与分布只统计到前 1000 条
        "truncated": created_truncated or closed_truncated,
        "totals": {
            "open": int(open_result.get("total_count") or 0),
            "closed": int(closed_result.get("total_count") or 0),
        },
        "period": {
            "start": start_date,
            "created": created_total,
            "closed": closed_total,
            "avg_close_days": avg_close_days,
            "close_sample": len(close_durations),
        },
        "trend": [
            {"week": week, "created": counts["created"], "closed": counts["closed"]}
            for week, counts in sorted(buckets.items())
        ],
        "labels": [
            {
                "name": name,
                "count": count,
                "open_count": label_open_counter.get(name, 0),
                "color": label_colors.get(name),
            }
            for name, count in label_counter.most_common(12)
        ],
        # 本周 / 当天新增 issue 的标签分布，「未添加标签」固定排第一
        "week_start": week_start_date,
        "today": today,
        "labels_weekly": _label_distribution(weekly_items),
        "labels_daily": _label_distribution(daily_items),
    }


@router.get("/overview")
async def get_overview(
    _: CurrentUser,
    days: int = Query(default=90, ge=7, le=365, description="统计周期天数"),
) -> dict[str, Any]:
    """Issue 总览：总数、周期新增/关闭、平均关闭时长、周趋势、标签与作者分布。"""
    async with _overview_lock:
        cached = _overview_cache.get(days)
        if cached and time.monotonic() - cached[0] < CACHE_TTL_SECONDS:
            return {**cached[1], "cached": True}
        result = await _build_overview(days)
        if result.get("available"):
            _overview_cache[days] = (time.monotonic(), result)
        return result


@router.get("/issues")
async def list_issues(
    _: CurrentUser,
    state: str = Query(default="all", pattern="^(all|open|closed)$"),
    label: str | None = Query(default=None, max_length=100),
    author: str | None = Query(default=None, max_length=100),
    keyword: str | None = Query(default=None, max_length=200),
    sort: str = Query(default="created", pattern="^(created|updated|comments)$"),
    created_from: date | None = Query(default=None, description="创建时间起（含），YYYY-MM-DD"),
    created_to: date | None = Query(default=None, description="创建时间止（含），YYYY-MM-DD"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> dict[str, Any]:
    """Issue 列表（分页 + 筛选）。Search API 最多只能翻到第 1000 条。"""
    credential = global_github_credential()
    repository = _repository()
    if not credential:
        return {
            "available": False,
            "reason": "未配置 GITHUB_TOKEN，无法调用 GitHub API。请在系统配置中设置后再试。",
            "items": [],
            "total": 0,
            "page": page,
            "page_size": page_size,
        }

    query = f"repo:{repository} is:issue"
    if state in ("open", "closed"):
        query += f" is:{state}"
    if label:
        query += f' label:"{label}"'
    if author:
        query += f" author:{author}"
    if keyword:
        query += f" {keyword}"

    # 起止日期写反时自动对调，避免查不到任何结果
    if created_from and created_to and created_from > created_to:
        created_from, created_to = created_to, created_from
    # 同一个 created: 限定符出现两次会被 GitHub 整条忽略，必须用区间语法
    if created_from and created_to:
        query += f" created:{created_from.isoformat()}..{created_to.isoformat()}"
    elif created_from:
        query += f" created:>={created_from.isoformat()}"
    elif created_to:
        query += f" created:<={created_to.isoformat()}"

    # Search API 只允许取到第 1000 条，再往后翻会返回 422
    if page * page_size > 1000:
        return {
            "available": False,
            "reason": "GitHub 搜索接口最多只能翻到第 1000 条，请用状态、标签、作者或关键词缩小范围。",
            "items": [],
            "total": 0,
            "page": page,
            "page_size": page_size,
        }

    try:
        async with GitHubAsyncClient(
            audit_source="issue_board",
            credential=credential,
            headers={
                "Accept": "application/vnd.github+json",
                "User-Agent": f"{repository}-dashboard",
            },
            timeout=30.0,
        ) as client:
            data = await _search(
                client, query, page=page, per_page=page_size, sort=sort, order="desc"
            )
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        logger.error("Issue 列表请求 GitHub 失败：HTTP %s", status)
        reason = (
            "GitHub API 限流，请稍后再试。"
            if status in (403, 429)
            else f"GitHub API 返回 HTTP {status}。"
        )
        return {
            "available": False,
            "reason": reason,
            "items": [],
            "total": 0,
            "page": page,
            "page_size": page_size,
        }
    except Exception as exc:  # noqa: BLE001 - 统一转成页面可读的提示
        logger.error("Issue 列表请求 GitHub 失败：%s", type(exc).__name__)
        return {
            "available": False,
            "reason": "请求 GitHub API 失败，请稍后再试。",
            "items": [],
            "total": 0,
            "page": page,
            "page_size": page_size,
        }

    total = int(data.get("total_count") or 0)
    return {
        "available": True,
        "repository": repository,
        "items": [_issue_row(item) for item in data.get("items") or []],
        "total": total,
        "page": page,
        "page_size": page_size,
        # Search API 最多只能取到第 1000 条，超过部分翻页会返回 422
        "truncated": total > 1000,
    }
