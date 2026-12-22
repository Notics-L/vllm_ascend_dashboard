"""Standalone read-only MCP evidence server for CI/Nightly DSH sessions.

Uses CI's own global GitHub credentials and database tables without importing
or touching any ``daily_pipeline`` modules or settings.
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import re
import zipfile
from itertools import islice
from typing import Annotated, Any, Literal
from urllib.parse import quote

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field
from sqlalchemy import select

from infrastructure.clients.github_http import GitHubAsyncClient
from infrastructure.core.config import settings
from infrastructure.core.github_audit import github_audit_writer
from infrastructure.core.github_config import load_github_runtime_config
from infrastructure.core.github_credentials import global_github_credential
from infrastructure.db.base import SessionLocal, engine
from infrastructure.persistence.models import NightlyTestCase

logger = logging.getLogger(__name__)

ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
MAX_EXCERPT_LINES = 80
MAX_LINE_LENGTH = 500
MAX_ARTIFACT_BYTES = 30 * 1024 * 1024
MAX_ARTIFACT_TEXT_BYTES = 8 * 1024 * 1024
MAX_ARTIFACT_ENTRIES = 150
MAX_ARTIFACT_LIST_RETURNED = 50
MAX_RUN_JOBS_PAGES = 3
MAX_FAILED_JOBS_RETURNED = 50


class CIMcpContext(BaseModel):
    repository: str = ""
    failure_run_id: int | None = None
    failure_job_id: int | None = None
    failure_url: str = ""
    success_run_id: int | None = None
    success_job_id: int | None = None
    success_url: str = ""
    case_name: str = ""
    branch: str = ""
    hardware: str = ""


def _github_headers(*, accept: str = "application/vnd.github+json") -> dict[str, str]:
    return {
        "Accept": accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "vllm-ascend-ci-dsh",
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
            audit_source="ci_dsh_mcp",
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
            audit_source="ci_dsh_mcp",
            credential=global_github_credential(candidate=""),
            timeout=45.0,
        ) as anon_client:
            resp = await anon_client.get(endpoint, headers=headers, follow_redirects=True)
    if resp.status_code in (404, 410):
        return None
    resp.raise_for_status()
    return resp.text


async def _gh_download_artifact_zip(
    client: GitHubAsyncClient,
    repository: str,
    artifact_id: int,
    has_credential: bool,
) -> tuple[bytes | None, str | None]:
    """Download a GitHub Actions artifact zip safely without leaking Authorization across redirects."""
    if not has_credential:
        return None, "GitHub Token 未配置，无法下载 Artifact 压缩包"
    endpoint = f"/repos/{repository}/actions/artifacts/{artifact_id}/zip"
    headers = _github_headers()
    resp = await client.get(endpoint, headers=headers, follow_redirects=False)
    if resp.status_code in (404, 410):
        return None, "GitHub Artifact 不存在或已过期"
    if resp.status_code in (401, 403):
        return None, "GitHub Token 无权访问该 Artifact"

    download_url: str | None = None
    download_headers: dict[str, str] = {"User-Agent": "vllm-ascend-ci-dsh"}
    if resp.status_code in (301, 302, 303, 307, 308):
        location = resp.headers.get("location")
        if not location:
            return None, "GitHub 未返回有效的 Artifact 下载重定向地址"
        download_url = location
    elif resp.is_success:
        content = resp.content
        if len(content) > MAX_ARTIFACT_BYTES:
            return None, f"Artifact 体积超过 {MAX_ARTIFACT_BYTES // (1024 * 1024)} MB 上限，已跳过下载"
        return content, None
    else:
        resp.raise_for_status()

    buf = bytearray()
    async with httpx.AsyncClient(timeout=45.0) as blob_client:
        async with blob_client.stream("GET", download_url or "", headers=download_headers, follow_redirects=True) as stream_resp:
            if stream_resp.status_code in (404, 410):
                return None, "GitHub Artifact 下载链接已失效"
            stream_resp.raise_for_status()
            declared_length = stream_resp.headers.get("content-length")
            if declared_length and declared_length.isdigit() and int(declared_length) > MAX_ARTIFACT_BYTES:
                return None, f"Artifact 体积超过 {MAX_ARTIFACT_BYTES // (1024 * 1024)} MB 上限，已跳过下载"
            async for chunk in stream_resp.aiter_bytes(chunk_size=65536):
                buf.extend(chunk)
                if len(buf) > MAX_ARTIFACT_BYTES:
                    return None, f"Artifact 体积超过 {MAX_ARTIFACT_BYTES // (1024 * 1024)} MB 上限，已中止下载"
    return bytes(buf), None


def _normalize_match_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (value or "").casefold())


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


async def serve() -> None:
    raw_ctx = os.environ.get("CI_DSH_CONTEXT_JSON", "{}")
    ctx = CIMcpContext.model_validate_json(raw_ctx)
    try:
        await _serve_with_context(ctx)
    finally:
        await engine.dispose()


async def _serve_with_context(ctx: CIMcpContext) -> None:
    try:
        await load_github_runtime_config()
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Failed to load shared GitHub runtime config for ci_dsh_mcp: %s",
            type(exc).__name__,
        )
    repository = (ctx.repository or f"{settings.GITHUB_OWNER}/{settings.GITHUB_REPO}").strip()
    allowed_repos = {repository, "vllm-project/vllm"}
    cred = global_github_credential(prefer_environment=True)
    has_credential = bool(cred)

    log_cache: dict[str, tuple[str, list[str]]] = {}
    run_jobs_cache: dict[str, dict[str, Any]] = {}
    run_artifacts_cache: dict[str, list[dict[str, Any]]] = {}
    allowed_artifacts: dict[int, dict[str, Any]] = {}
    artifact_zip_cache: dict[int, bytes] = {}
    server = FastMCP("CI Nightly failure evidence")
    readonly = ToolAnnotations(readOnlyHint=True, destructiveHint=False)

    async with (
        github_audit_writer("ci_dsh_mcp"),
        GitHubAsyncClient(
            audit_source="ci_dsh_mcp",
            credential=cred,
            timeout=45.0,
        ) as client,
    ):

        async def _load_run_artifacts(target: Literal["failure", "success"]) -> tuple[int | None, list[dict[str, Any]]]:
            run_id = ctx.failure_run_id if target == "failure" else ctx.success_run_id
            if not run_id:
                return None, []
            if target in run_artifacts_cache:
                return run_id, run_artifacts_cache[target]

            collected: list[dict[str, Any]] = []
            for page in range(1, MAX_RUN_JOBS_PAGES + 1):
                payload = await _gh_get_json(
                    client,
                    f"/repos/{repository}/actions/runs/{run_id}/artifacts",
                    params={"per_page": 100, "page": page},
                )
                batch = payload.get("artifacts") or []
                for item in batch:
                    artifact_id = int(item["id"])
                    meta = {
                        "id": artifact_id,
                        "name": str(item.get("name") or ""),
                        "size_bytes": int(item.get("size_in_bytes") or 0),
                        "expired": bool(item.get("expired")),
                        "run_id": run_id,
                        "target": target,
                    }
                    collected.append(meta)
                    allowed_artifacts[artifact_id] = meta
                total_count = int(payload.get("total_count") or len(collected))
                if len(batch) < 100 or len(collected) >= total_count:
                    break
            run_artifacts_cache[target] = collected
            return run_id, collected

        @server.tool(annotations=readonly)
        async def get_ci_job_context(target: Literal["failure", "success"] = "failure") -> dict[str, Any]:
            """Read metadata and step statuses for the failed CI Job or its baseline successful Job."""
            job_id = ctx.failure_job_id if target == "failure" else ctx.success_job_id
            url = ctx.failure_url if target == "failure" else ctx.success_url
            if not job_id:
                return {"job": None, "missing": f"No {target} Job ID available"}
            job = await _gh_get_json(
                client,
                f"/repos/{repository}/actions/jobs/{job_id}",
            )
            return {
                "repository": repository,
                "case_name": ctx.case_name,
                "branch": ctx.branch,
                "hardware": ctx.hardware,
                "has_success_baseline": bool(ctx.success_job_id),
                "job": {
                    key: job.get(key)
                    for key in ("id", "run_id", "name", "run_attempt", "status", "conclusion", "labels", "steps")
                }
                | {"url": url or job.get("html_url", ""), "head_sha": job.get("head_sha")},
            }

        @server.tool(annotations=readonly)
        async def search_ci_job_log(
            target: Literal["failure", "success"] = "failure",
            query: Annotated[str, Field(max_length=200)] = "",
            start_line: Annotated[int, Field(ge=1)] = 1,
            limit: Annotated[int, Field(ge=1, le=MAX_EXCERPT_LINES)] = 40,
            from_end: bool = False,
        ) -> dict[str, Any]:
            """Search for a substring, read line slices, or read the tail (from_end=True) of the Job log."""
            if target not in log_cache:
                job_id = ctx.failure_job_id if target == "failure" else ctx.success_job_id
                url = ctx.failure_url if target == "failure" else ctx.success_url
                if not job_id:
                    return {"missing": f"No {target} Job ID available"}
                raw_log = await _gh_get_text(
                    client,
                    f"/repos/{repository}/actions/jobs/{job_id}/logs",
                )
                if raw_log is None:
                    return {"missing": "GitHub Job log unavailable or expired"}
                log_cache[target] = (url, ANSI_ESCAPE_RE.sub("", raw_log).splitlines())

            url, lines = log_cache[target]
            return {"job_url": url} | _slice_text_lines(
                lines,
                query=query,
                start_line=start_line,
                limit=limit,
                from_end=from_end,
            )

        @server.tool(annotations=readonly)
        async def list_ci_run_jobs(target: Literal["failure", "success"] = "failure") -> dict[str, Any]:
            """List sibling job pass/fail summary for the failure or baseline workflow run."""
            run_id = ctx.failure_run_id if target == "failure" else ctx.success_run_id
            current_job_id = ctx.failure_job_id if target == "failure" else ctx.success_job_id
            if not run_id:
                return {"missing": f"No {target} Run ID available"}
            if target in run_jobs_cache:
                return run_jobs_cache[target]

            jobs: list[dict[str, Any]] = []
            total_count = 0
            for page in range(1, MAX_RUN_JOBS_PAGES + 1):
                payload = await _gh_get_json(
                    client,
                    f"/repos/{repository}/actions/runs/{run_id}/jobs",
                    params={"per_page": 100, "page": page},
                )
                batch = payload.get("jobs") or []
                total_count = int(payload.get("total_count") or (len(jobs) + len(batch)))
                jobs.extend(batch)
                if len(batch) < 100 or len(jobs) >= total_count:
                    break

            counts = {
                "success": 0,
                "failure": 0,
                "cancelled": 0,
                "skipped": 0,
                "in_progress": 0,
                "other": 0,
            }
            failed_jobs: list[dict[str, Any]] = []
            for item in jobs:
                status_val = str(item.get("status") or "").lower()
                conclusion = str(item.get("conclusion") or "").lower()
                if status_val != "completed":
                    counts["in_progress"] += 1
                elif conclusion in ("success", "failure", "cancelled", "skipped"):
                    counts[conclusion] += 1
                else:
                    counts["other"] += 1

                if conclusion in ("failure", "cancelled", "timed_out"):
                    failed_step = ""
                    for step in item.get("steps") or []:
                        if str(step.get("conclusion") or "").lower() in ("failure", "cancelled", "timed_out"):
                            failed_step = str(step.get("name") or "")
                            break
                    failed_jobs.append(
                        {
                            "job_id": item.get("id"),
                            "name": item.get("name"),
                            "conclusion": conclusion,
                            "failed_step": failed_step,
                            "is_current_job": item.get("id") == current_job_id,
                            "url": item.get("html_url", ""),
                        }
                    )

            result = {
                "run_id": run_id,
                "run_url": f"https://github.com/{repository}/actions/runs/{run_id}",
                "target": target,
                "total_jobs": total_count,
                "inspected_jobs": len(jobs),
                "counts": counts,
                "failed_jobs": failed_jobs[:MAX_FAILED_JOBS_RETURNED],
                "failed_jobs_truncated": len(failed_jobs) > MAX_FAILED_JOBS_RETURNED,
            }
            run_jobs_cache[target] = result
            return result

        @server.tool(annotations=readonly)
        async def list_ci_run_artifacts(
            target: Literal["failure", "success"] = "failure",
            name_filter: Annotated[str, Field(max_length=200)] = "",
        ) -> dict[str, Any]:
            """List available GitHub Actions artifacts for the failure or baseline run, prioritizing case matches."""
            run_id, artifacts = await _load_run_artifacts(target)
            if not run_id:
                return {"missing": f"No {target} Run ID available"}

            case_key = _normalize_match_key(ctx.case_name)
            filter_needle = name_filter.strip().casefold()
            filter_key = _normalize_match_key(name_filter)

            def _matches_case(name: str) -> bool:
                if not case_key:
                    return False
                return case_key in _normalize_match_key(name)

            filtered = []
            for item in artifacts:
                name = item["name"]
                if filter_needle:
                    if filter_needle not in name.casefold() and (
                        not filter_key or filter_key not in _normalize_match_key(name)
                    ):
                        continue
                filtered.append(item | {"matches_case": _matches_case(name)})

            filtered.sort(
                key=lambda item: (
                    0 if item["matches_case"] else 1,
                    1 if item["expired"] else 0,
                    item["name"].casefold(),
                )
            )
            return {
                "run_id": run_id,
                "run_url": f"https://github.com/{repository}/actions/runs/{run_id}",
                "target": target,
                "total_artifacts": len(artifacts),
                "matched_count": len(filtered),
                "artifacts": [
                    {
                        "id": item["id"],
                        "name": item["name"],
                        "size_bytes": item["size_bytes"],
                        "expired": item["expired"],
                        "matches_case": item["matches_case"],
                    }
                    for item in filtered[:MAX_ARTIFACT_LIST_RETURNED]
                ],
                "truncated": len(filtered) > MAX_ARTIFACT_LIST_RETURNED,
            }

        @server.tool(annotations=readonly)
        async def read_ci_artifact(
            artifact_id: Annotated[int, Field(ge=1)],
            file_path: Annotated[str, Field(max_length=500)] = "",
            query: Annotated[str, Field(max_length=200)] = "",
            start_line: Annotated[int, Field(ge=1)] = 1,
            limit: Annotated[int, Field(ge=1, le=MAX_EXCERPT_LINES)] = 60,
            from_end: bool = False,
        ) -> dict[str, Any]:
            """Inspect entries (file_path='') or read/search a text file inside an allowed CI run artifact zip."""
            if artifact_id not in allowed_artifacts:
                await _load_run_artifacts("failure")
                if ctx.success_run_id:
                    await _load_run_artifacts("success")
            meta = allowed_artifacts.get(artifact_id)
            if not meta:
                raise ValueError("Artifact ID is outside the allowed CI failure/success runs")
            if meta.get("expired"):
                return {"missing": f"Artifact {meta['name']} ({artifact_id}) 已过期"}
            size_bytes = int(meta.get("size_bytes") or 0)
            if size_bytes > MAX_ARTIFACT_BYTES:
                return {
                    "missing": (
                        f"Artifact {meta['name']} 体积 {size_bytes / (1024 * 1024):.1f} MB "
                        f"超过 {MAX_ARTIFACT_BYTES // (1024 * 1024)} MB 安全上限"
                    )
                }

            zip_bytes = artifact_zip_cache.get(artifact_id)
            if zip_bytes is None:
                zip_bytes, err = await _gh_download_artifact_zip(client, repository, artifact_id, has_credential)
                if err or zip_bytes is None:
                    return {"missing": err or "无法下载 Artifact"}
                artifact_zip_cache[artifact_id] = zip_bytes

            run_id = meta["run_id"]
            run_url = f"https://github.com/{repository}/actions/runs/{run_id}"
            try:
                zf = zipfile.ZipFile(io.BytesIO(zip_bytes))
            except zipfile.BadZipFile:
                return {"missing": f"Artifact {meta['name']} 不是有效的 ZIP 压缩包"}

            with zf:
                file_infos = [info for info in zf.infolist() if not info.is_dir()]
                normalized_path = file_path.strip().lstrip("/")
                if not normalized_path:
                    needle = query.strip().casefold()
                    matched = [
                        info for info in file_infos
                        if not needle or needle in info.filename.casefold()
                    ]
                    matched.sort(key=lambda info: info.filename.casefold())
                    return {
                        "artifact_id": artifact_id,
                        "artifact_name": meta["name"],
                        "run_id": run_id,
                        "run_url": run_url,
                        "target": meta["target"],
                        "total_files": len(file_infos),
                        "matched_files": len(matched),
                        "files": [
                            {"path": info.filename, "size_bytes": info.file_size}
                            for info in matched[:MAX_ARTIFACT_ENTRIES]
                        ],
                        "truncated": len(matched) > MAX_ARTIFACT_ENTRIES,
                    }

                if any(part in ("..", "") for part in normalized_path.split("/")):
                    raise ValueError("Invalid artifact file path")
                info_map = {info.filename: info for info in file_infos}
                target_info = info_map.get(normalized_path)
                if target_info is None:
                    close = [
                        info.filename
                        for info in file_infos
                        if normalized_path.casefold() in info.filename.casefold()
                    ][:10]
                    return {
                        "missing": f"压缩包内未找到文件: {normalized_path}",
                        "suggestions": close,
                    }

                file_truncated = target_info.file_size > MAX_ARTIFACT_TEXT_BYTES
                with zf.open(target_info, "r") as handle:
                    raw_bytes = handle.read(MAX_ARTIFACT_TEXT_BYTES)
                if b"\x00" in raw_bytes[:4096]:
                    return {"missing": f"文件 {normalized_path} 为二进制文件，无法按文本读取"}

                text = ANSI_ESCAPE_RE.sub("", raw_bytes.decode("utf-8", errors="replace"))
                lines = text.splitlines()
                return {
                    "artifact_id": artifact_id,
                    "artifact_name": meta["name"],
                    "run_id": run_id,
                    "run_url": run_url,
                    "target": meta["target"],
                    "file_path": normalized_path,
                    "file_truncated": file_truncated,
                } | _slice_text_lines(
                    lines,
                    query=query,
                    start_line=start_line,
                    limit=limit,
                    from_end=from_end,
                )

        @server.tool(annotations=readonly)
        async def get_nightly_case_config() -> dict[str, Any]:
            """Read matching Nightly test case configuration from nightly_test_cases."""
            if not ctx.case_name:
                return {"cases": [], "note": "No case name specified"}
            async with SessionLocal() as db:
                stmt = select(NightlyTestCase).where(NightlyTestCase.job_name == ctx.case_name)
                if ctx.branch:
                    stmt = stmt.where(NightlyTestCase.source_branch == ctx.branch)
                rows = (await db.execute(stmt)).scalars().all()
            return {
                "cases": [
                    {
                        "branch": row.source_branch,
                        "hardware": row.hardware,
                        "section": row.section,
                        "node_size": row.node_size,
                        "job_name": row.job_name,
                        "test_model": row.test_model,
                        "runner_os": row.runner_os,
                        "model_fo": row.model_fo,
                    }
                    for row in rows
                ]
            }

        @server.tool(annotations=readonly)
        async def read_ci_repository(
            operation: Literal["compare", "commit", "associated_prs", "pr_files", "file"],
            ref: str,
            base: str = "",
            path: str = "",
            repo: str = "",
            page: Annotated[int, Field(ge=1, le=100)] = 1,
            offset: Annotated[int, Field(ge=0)] = 0,
        ) -> dict[str, Any]:
            """Read commit details, compare base...ref, PRs for a commit, PR changed files, or a file at a SHA."""
            target_repo = (repo or repository).strip()
            if target_repo not in allowed_repos:
                raise ValueError("Repository outside allowed CI investigation scope")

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
                    raw = {
                        "status": raw.get("status"),
                        "commits": [
                            {
                                "sha": item.get("sha"),
                                "title": str((item.get("commit") or {}).get("message") or "").splitlines()[0],
                            }
                            for item in raw.get("commits") or []
                        ],
                    }
                elif operation == "associated_prs":
                    raw_prs = await _gh_get_json(
                        client,
                        f"{base_api}/commits/{ref}/pulls",
                        params={"page": page, "per_page": 30},
                    )
                    raw = [
                        {"number": p.get("number"), "title": p.get("title"), "url": p.get("html_url")}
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


if __name__ == "__main__":
    asyncio.run(serve())
