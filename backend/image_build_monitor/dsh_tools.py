"""Read-only MCP tools for image build failure DSH analysis.

只允许读取本次镜像构建运行尝试的 Job、失败步骤、Job 日志，以及受控仓库的
提交差异/文件，避免 Agent 访问未授权资源。
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from itertools import islice
from typing import Annotated, Any, Literal
from urllib.parse import quote

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field

from infrastructure.clients.github_http import GitHubAsyncClient
from infrastructure.core.config import settings
from infrastructure.core.github_audit import github_audit_writer
from infrastructure.core.github_config import load_github_runtime_config
from infrastructure.core.github_credentials import global_github_credential

logger = logging.getLogger(__name__)

ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
MAX_EXCERPT_LINES = 80
MAX_LINE_LENGTH = 500
MAX_JOBS_PAGES = 5
MAX_FAILED_JOBS_RETURNED = 30
FAILED_CONCLUSIONS = {"failure", "timed_out", "startup_failure", "cancelled"}
FAILED_STEP_CONCLUSIONS = {"failure", "timed_out", "startup_failure", "cancelled"}


class ImageBuildMcpContext(BaseModel):
    repository: str = ""
    run_id: int | None = None
    attempt: int = 1
    workflow_name: str = ""
    branch: str = ""
    head_sha: str = ""
    run_url: str = ""
    previous_success_sha: str = ""


def _github_headers(*, accept: str = "application/vnd.github+json") -> dict[str, str]:
    return {
        "Accept": accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "vllm-ascend-image-build-dsh",
    }


async def _gh_get_json(
    client: GitHubAsyncClient,
    endpoint: str,
    params: dict[str, Any] | None = None,
) -> Any:
    headers = _github_headers()
    resp = await client.get(endpoint, params=params, headers=headers)
    if resp.status_code == 401 and client._credential:
        async with GitHubAsyncClient(
            audit_source="image_build_monitor_mcp",
            credential=global_github_credential(candidate=""),
            timeout=45.0,
        ) as anon_client:
            resp = await anon_client.get(endpoint, params=params, headers=headers)
    resp.raise_for_status()
    return resp.json()


async def _gh_get_text(
    client: GitHubAsyncClient,
    endpoint: str,
    *,
    raw: bool = False,
) -> str | None:
    headers = _github_headers(
        accept="application/vnd.github.raw" if raw else "application/vnd.github+json",
    )
    resp = await client.get(endpoint, headers=headers, follow_redirects=True)
    if resp.status_code == 401 and client._credential:
        async with GitHubAsyncClient(
            audit_source="image_build_monitor_mcp",
            credential=global_github_credential(candidate=""),
            timeout=45.0,
        ) as anon_client:
            resp = await anon_client.get(endpoint, headers=headers, follow_redirects=True)
    if resp.status_code in (404, 410):
        return None
    resp.raise_for_status()
    return resp.text


def _slice_text_lines(
    lines: list[str],
    *,
    query: str = "",
    start_line: int = 1,
    limit: int = 60,
    from_end: bool = False,
) -> dict[str, Any]:
    needle = query.casefold()
    if from_end and not needle:
        tail_start = max(1, len(lines) - limit + 1)
        slice_lines = lines[tail_start - 1 :]
        return {
            "line_count": len(lines),
            "start_line": tail_start,
            "next_line": None,
            "lines": [
                {"line": tail_start + idx, "text": text[:MAX_LINE_LENGTH]}
                for idx, text in enumerate(slice_lines)
            ],
        }
    hits = list(
        islice(
            (
                (idx, line)
                for idx, line in enumerate(islice(lines, start_line - 1, None), start_line)
                if needle in line.casefold()
            ),
            limit + 1,
        )
    )
    return {
        "line_count": len(lines),
        "next_line": hits[-1][0] if len(hits) > limit else None,
        "lines": [{"line": idx, "text": text[:MAX_LINE_LENGTH]} for idx, text in hits[:limit]],
    }


def _failed_steps(job: dict[str, Any]) -> list[dict[str, Any]]:
    steps: list[dict[str, Any]] = []
    for step in job.get("steps") or []:
        conclusion = str(step.get("conclusion") or "").lower()
        if conclusion not in FAILED_STEP_CONCLUSIONS:
            continue
        steps.append(
            {
                "name": step.get("name"),
                "number": step.get("number"),
                "conclusion": conclusion,
                "status": step.get("status"),
            }
        )
    return steps


def _compact_job(job: dict[str, Any], *, include_steps: bool = True) -> dict[str, Any]:
    item: dict[str, Any] = {
        "job_id": job.get("id"),
        "name": job.get("name"),
        "status": job.get("status"),
        "conclusion": str(job.get("conclusion") or "").lower() or None,
        "url": job.get("html_url") or "",
        "started_at": job.get("started_at"),
        "completed_at": job.get("completed_at"),
        "is_failed": str(job.get("conclusion") or "").lower() in FAILED_CONCLUSIONS,
    }
    if include_steps:
        item["failed_steps"] = _failed_steps(job)
    return item


async def _serve_with_context(ctx: ImageBuildMcpContext) -> None:
    try:
        await load_github_runtime_config()
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Failed to load shared GitHub runtime config for image_build_monitor_mcp: %s",
            type(exc).__name__,
        )
    repository = (ctx.repository or f"{settings.GITHUB_OWNER}/{settings.GITHUB_REPO}").strip()
    allowed_repos = {
        repository,
        "vllm-project/vllm",
        "vllm-project/vllm-ascend",
    }
    cred = global_github_credential(prefer_environment=True)
    log_cache: dict[int, list[str]] = {}
    jobs_cache: dict[str, Any] = {}
    run_cache: dict[str, Any] = {}
    server = FastMCP("Image build failure evidence")
    readonly = ToolAnnotations(readOnlyHint=True, destructiveHint=False)

    async with (
        github_audit_writer("image_build_monitor_mcp"),
        GitHubAsyncClient(
            audit_source="image_build_monitor_mcp",
            credential=cred,
            timeout=45.0,
        ) as client,
    ):

        async def _load_jobs() -> list[dict[str, Any]]:
            if "jobs" in jobs_cache:
                return jobs_cache["jobs"]
            if not ctx.run_id:
                return []
            jobs: list[dict[str, Any]] = []
            total_count = 0
            attempt = max(int(ctx.attempt or 1), 1)
            base = (
                f"/repos/{repository}/actions/runs/{ctx.run_id}"
                f"/attempts/{attempt}/jobs"
            )
            for page in range(1, MAX_JOBS_PAGES + 1):
                payload = await _gh_get_json(
                    client, base, params={"per_page": 100, "page": page}
                )
                batch = payload.get("jobs") or []
                total_count = int(payload.get("total_count") or (len(jobs) + len(batch)))
                jobs.extend(batch)
                if len(batch) < 100 or len(jobs) >= total_count:
                    break
            jobs_cache["jobs"] = jobs
            jobs_cache["total_count"] = total_count
            return jobs

        async def _load_run() -> dict[str, Any]:
            if "run" in run_cache:
                return run_cache["run"]
            if not ctx.run_id:
                return {}
            attempt = max(int(ctx.attempt or 1), 1)
            run = await _gh_get_json(
                client,
                f"/repos/{repository}/actions/runs/{ctx.run_id}/attempts/{attempt}",
            )
            run_cache["run"] = run
            return run

        @server.tool(annotations=readonly)
        async def get_build_run_context() -> dict[str, Any]:
            """Read this build run attempt metadata, failed job list and failed steps."""
            if not ctx.run_id:
                return {"missing": "No run ID available"}
            run = await _load_run()
            jobs = await _load_jobs()
            counts = {
                "total": len(jobs),
                "success": 0,
                "failure": 0,
                "cancelled": 0,
                "skipped": 0,
                "in_progress": 0,
                "other": 0,
            }
            failed_jobs: list[dict[str, Any]] = []
            for job in jobs:
                status_val = str(job.get("status") or "").lower()
                conclusion = str(job.get("conclusion") or "").lower()
                if status_val != "completed":
                    counts["in_progress"] += 1
                elif conclusion == "success":
                    counts["success"] += 1
                elif conclusion == "failure":
                    counts["failure"] += 1
                elif conclusion == "cancelled":
                    counts["cancelled"] += 1
                elif conclusion == "skipped":
                    counts["skipped"] += 1
                else:
                    counts["other"] += 1
                if conclusion in FAILED_CONCLUSIONS:
                    failed_jobs.append(_compact_job(job))
            return {
                "repository": repository,
                "workflow_name": ctx.workflow_name or run.get("name") or "",
                "run_id": ctx.run_id,
                "attempt": ctx.attempt,
                "run_url": ctx.run_url
                or f"https://github.com/{repository}/actions/runs/{ctx.run_id}",
                "branch": ctx.branch or run.get("head_branch") or "",
                "head_sha": run.get("head_sha") or ctx.head_sha or "",
                "status": run.get("status"),
                "conclusion": run.get("conclusion"),
                "created_at": run.get("created_at"),
                "run_started_at": run.get("run_started_at"),
                "updated_at": run.get("updated_at"),
                "event": run.get("event"),
                "previous_success_sha": ctx.previous_success_sha or None,
                "job_counts": counts,
                "failed_jobs": failed_jobs[:MAX_FAILED_JOBS_RETURNED],
                "failed_jobs_truncated": len(failed_jobs) > MAX_FAILED_JOBS_RETURNED,
            }

        @server.tool(annotations=readonly)
        async def list_build_run_jobs(
            only_failed: bool = True,
        ) -> dict[str, Any]:
            """List jobs of this build run attempt with conclusions and failed steps."""
            if not ctx.run_id:
                return {"missing": "No run ID available"}
            jobs = await _load_jobs()
            items = [
                _compact_job(job)
                for job in jobs
                if not only_failed
                or str(job.get("conclusion") or "").lower() in FAILED_CONCLUSIONS
            ]
            return {
                "run_id": ctx.run_id,
                "attempt": ctx.attempt,
                "total_jobs": int(jobs_cache.get("total_count") or len(jobs)),
                "returned_jobs": len(items[:100]),
                "jobs": items[:100],
            }

        @server.tool(annotations=readonly)
        async def search_build_job_log(
            job_id: Annotated[int, Field(ge=1)],
            query: Annotated[str, Field(max_length=200)] = "",
            start_line: Annotated[int, Field(ge=1)] = 1,
            limit: Annotated[int, Field(ge=1, le=MAX_EXCERPT_LINES)] = 40,
            from_end: bool = False,
        ) -> dict[str, Any]:
            """Search, slice or read the tail (from_end=True) of a build job log."""
            jobs = await _load_jobs()
            allowed_jobs = {int(job["id"]): job for job in jobs if job.get("id")}
            if job_id not in allowed_jobs:
                raise ValueError("Job ID is outside this build run attempt")
            if job_id not in log_cache:
                raw_log = await _gh_get_text(
                    client,
                    f"/repos/{repository}/actions/jobs/{job_id}/logs",
                )
                if raw_log is None:
                    return {"missing": "GitHub job log unavailable or expired"}
                log_cache[job_id] = ANSI_ESCAPE_RE.sub("", raw_log).splitlines()
            lines = log_cache[job_id]
            job = allowed_jobs[job_id]
            return {
                "job_id": job_id,
                "job_name": job.get("name"),
                "job_url": job.get("html_url") or "",
                "conclusion": job.get("conclusion"),
            } | _slice_text_lines(
                lines,
                query=query,
                start_line=start_line,
                limit=limit,
                from_end=from_end,
            )

        @server.tool(annotations=readonly)
        async def read_build_repository(
            operation: Literal["compare", "commit", "associated_prs", "pr_files", "file"],
            ref: str,
            base: str = "",
            path: str = "",
            repo: str = "",
            page: Annotated[int, Field(ge=1, le=100)] = 1,
            offset: Annotated[int, Field(ge=0)] = 0,
        ) -> dict[str, Any]:
            """Read commit details, compare base...ref, PRs, PR files or a file at a SHA."""
            target_repo = (repo or repository).strip()
            if target_repo not in allowed_repos:
                raise ValueError("Repository outside allowed build investigation scope")
            base_api = f"/repos/{target_repo}"
            if operation == "pr_files":
                if not re.fullmatch(r"[1-9][0-9]{0,11}", ref):
                    raise ValueError("Expected a numeric PR number")
                raw = await _gh_get_json(
                    client,
                    f"{base_api}/pulls/{ref}/files",
                    params={"page": page, "per_page": 30},
                )
                data = json.dumps(raw, ensure_ascii=False)
            elif operation == "file":
                if not re.fullmatch(r"[a-fA-F0-9]{7,40}", ref):
                    raise ValueError("Expected a commit SHA")
                if not path or any(part in ("", ".", "..") for part in path.split("/")):
                    raise ValueError("Expected a repository-relative file path")
                content = await _gh_get_text(
                    client,
                    f"{base_api}/contents/{quote(path, safe='/')}?ref={quote(ref, safe='')}",
                    raw=True,
                )
                data = content or ""
            else:
                if not re.fullmatch(r"[a-fA-F0-9]{7,40}", ref):
                    raise ValueError("Expected a commit SHA")
                if operation == "compare":
                    if not re.fullmatch(r"[a-fA-F0-9]{7,40}", base):
                        raise ValueError("Expected a base commit SHA")
                    raw = await _gh_get_json(
                        client,
                        f"{base_api}/compare/{base}...{ref}",
                        params={"page": page, "per_page": 30},
                    )
                    files = [
                        {
                            "filename": item.get("filename"),
                            "status": item.get("status"),
                            "additions": item.get("additions"),
                            "deletions": item.get("deletions"),
                        }
                        for item in (raw.get("files") or [])
                    ]
                    raw = {
                        "status": raw.get("status"),
                        "ahead_by": raw.get("ahead_by"),
                        "behind_by": raw.get("behind_by"),
                        "commits": [
                            {
                                "sha": item.get("sha"),
                                "title": str(
                                    (item.get("commit") or {}).get("message") or ""
                                ).splitlines()[0],
                            }
                            for item in raw.get("commits") or []
                        ],
                        "files": files[:30],
                    }
                elif operation == "associated_prs":
                    raw_prs = await _gh_get_json(
                        client,
                        f"{base_api}/commits/{ref}/pulls",
                        params={"page": page, "per_page": 30},
                    )
                    raw = [
                        {
                            "number": p.get("number"),
                            "title": p.get("title"),
                            "url": p.get("html_url"),
                        }
                        for p in raw_prs
                    ]
                else:
                    raw = await _gh_get_json(client, f"{base_api}/commits/{ref}")
                data = json.dumps(raw, ensure_ascii=False)

            return {
                "text": data[offset : offset + 12000],
                "next_offset": offset + 12000 if len(data) > offset + 12000 else None,
            }

        await server.run_stdio_async()


async def serve() -> None:
    raw_ctx = os.environ.get("CI_DSH_CONTEXT_JSON", "{}")
    ctx = ImageBuildMcpContext.model_validate_json(raw_ctx)
    await _serve_with_context(ctx)


if __name__ == "__main__":
    asyncio.run(serve())
