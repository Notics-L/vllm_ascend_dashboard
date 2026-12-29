"""GitHub closure metadata and rate-limited retry. Business status is independent."""

import os
import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import uuid4

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients.github_http import GitHubAsyncClient
from infrastructure.core.github_audit import GitHubAuditUnavailable
from infrastructure.core.github_credentials import global_github_credential
from infrastructure.persistence.models.main2main_bugfix import Audit, ClosureCheck, Item
from main2main_bugfix.fields import now, utc

PR_PATTERN = re.compile(
    r"https?://(?:www\.)?github\.com/([-\w.]+)/([-\w.]+)/pull/([1-9]\d*)/?(?:[?#].*)?", re.ASCII
)


def reference(value: str) -> str:
    if re.fullmatch(r"[1-9][0-9]*", value):
        value = f"https://github.com/vllm-project/vllm-ascend/pull/{value}"
    m = PR_PATTERN.fullmatch(value)
    if not m or any(v in {".", ".."} for v in m.groups()):
        raise ValueError("闭环 PR 请填写 GitHub PR 链接或纯数字编号")
    owner, repo, num = m.groups()
    return f"https://github.com/{owner}/{repo}/pull/{num}"


@dataclass(frozen=True)
class Result:
    merged_at: datetime | None = None
    retry: datetime | None = None
    missing: bool = False


async def lookup(url: str) -> Result:
    owner, repo, _, number = reference(url).split("/")[-4:]
    fallback = now() + timedelta(minutes=5)
    if os.getenv("BUGFIX_OFFLINE") == "1" or os.getenv("BUGFIX_CLOSURE_ENABLED") != "1":
        return Result(retry=fallback)
    # Do not forward the project's authenticated client to arbitrary repositories.
    credential = global_github_credential(
        None if owner == "vllm-project" and repo in {"vllm-ascend", "vllm"} else ""
    )
    try:
        async with GitHubAsyncClient(
            audit_source="main2main_bugfix", credential=credential, timeout=8
        ) as client:
            response = await client.get(f"/repos/{owner}/{repo}/pulls/{number}")
        if response.status_code == 404:
            return Result(missing=True)
        if response.status_code in (403, 429):
            headers = response.headers
            if headers.get("retry-after", "").isdigit():
                return Result(retry=now() + timedelta(seconds=max(60, int(headers["retry-after"]))))
            if headers.get("x-ratelimit-reset", "").isdigit():
                reset = utc_from_timestamp(int(headers["x-ratelimit-reset"]))
                return Result(retry=max(now() + timedelta(minutes=1), reset + timedelta(seconds=5)))
            return Result(retry=fallback)
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict) or "merged_at" not in data:
            return Result(retry=fallback)
        return Result(merged_at=utc(data["merged_at"]))
    except (
        httpx.HTTPError,
        ValueError,
        TypeError,
        AttributeError,
        OverflowError,
        OSError,
        GitHubAuditUnavailable,
    ):
        return Result(retry=fallback)


def utc_from_timestamp(value: int) -> datetime:
    from datetime import UTC

    return datetime.fromtimestamp(value, UTC).replace(tzinfo=None)


async def replace_check(db: AsyncSession, item: Item, result: Result) -> None:
    job = await db.get(ClosureCheck, item.id, with_for_update=True)
    if result.retry and item.closure_pr:
        if job is None:
            job = ClosureCheck(item_id=item.id)
            db.add(job)
        job.generation = uuid4().hex
        job.reference = item.closure_pr
        job.retry_at = result.retry
    elif job:
        await db.delete(job)


async def retry_one(factory) -> None:
    """No database lock across network calls. Discard stale jobs even after A→B→A."""
    async with factory() as db:
        job = await db.scalar(
            select(ClosureCheck)
            .where(ClosureCheck.retry_at <= now())
            .order_by(ClosureCheck.retry_at, ClosureCheck.item_id)
            .limit(1)
        )
        if not job:
            return
        item_id, url, generation = job.item_id, job.reference, job.generation
    result = await lookup(url)
    async with factory.begin() as db:
        item = await db.get(Item, item_id, with_for_update=True)
        current = await db.get(ClosureCheck, item_id, with_for_update=True)
        if not current or current.generation != generation or not item or item.closure_pr != url:
            return
        if result.retry or result.missing:
            current.retry_at = result.retry
            return
        if result.merged_at and item.closed_at != result.merged_at:
            item.closed_at = result.merged_at
            item.revision += 1
            db.add(
                Audit(
                    item_id=item_id,
                    actor="GitHub",
                    changed_at=now(),
                    changes={"closed_at": [None, item.closed_at.isoformat() + "Z"]},
                )
            )
        await db.delete(current)
