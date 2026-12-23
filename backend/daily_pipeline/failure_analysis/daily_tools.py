"""Read-only GitHub Actions evidence tools for Daily failure analysis."""

from __future__ import annotations

import os
import re
import zipfile
from itertools import islice
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlparse

import httpx
from pydantic import Field

from infrastructure.storage.artifact_reader import (
    MAX_ARTIFACT_BYTES,
    ArtifactIndex,
    build_artifact_index,
    filter_and_sort_artifacts,
    read_artifact_text_file,
)

from .agent import GITHUB_MCP_TOKEN, AnalysisRequest, parse_actions_link

GITHUB_API = "https://api.github.com"
GITHUB_TIMEOUT_SECONDS = 15
JOBS_PER_PAGE = 100
MAX_JOB_PAGES = 5
MAX_LOG_BYTES = 8 * 1024 * 1024
MAX_LINE_LENGTH = 600
MAX_EXCERPT_LINES = 30
FAILURE_CONCLUSIONS = {"failure", "timed_out", "startup_failure"}
ANSI_ESCAPE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
Target = Literal["failure", "success"]


class DailyEvidence:
    def __init__(self, client: httpx.Client, request: AnalysisRequest, workspace: Path):
        self._client = client
        self._request = request
        self._workspace = workspace
        self._jobs: dict[Target, dict] = {}
        self._logs: dict[str, tuple[list[str], bool]] = {}
        self._run_artifacts: dict[Target, tuple[str, int, list[dict]]] = {}
        self._allowed_artifacts: dict[int, dict] = {}
        self._artifact_zips: dict[int, tuple[bytes, ArtifactIndex]] = {}

    def _list_jobs(self, path: str) -> list[dict] | None:
        jobs: list[dict] = []
        for page in range(1, MAX_JOB_PAGES + 1):
            result = self._get(path, params={"page": page, "per_page": JOBS_PER_PAGE})
            batch = result.json()["jobs"]
            jobs.extend(batch)
            if "next" not in result.links:
                return jobs
        return None

    def _get(self, path: str, **kwargs) -> httpx.Response:
        try:
            response = self._client.get(path, **kwargs)
            response.raise_for_status()
            return response
        except httpx.HTTPStatusError as exc:
            raise RuntimeError(
                f"GitHub job metadata unavailable (HTTP {exc.response.status_code})"
            ) from None
        except httpx.RequestError:
            raise RuntimeError("GitHub job metadata request failed") from None

    def get_daily_job_context(self, target: Target = "failure") -> dict:
        """Resolve the Job of the requested Daily failure or supplied successful baseline."""
        if target in self._jobs:
            return self._jobs[target]

        url = self._request.failure_url if target == "failure" else self._request.success_url
        if url is None:
            return {"job": None, "missing": "No successful comparison link supplied"}
        link = parse_actions_link(url)
        actions = f"/repos/{link.repository}/actions"

        if link.job_id is None:
            run_path = f"{actions}/runs/{link.run_id}"
            if link.attempt is not None:
                run_path += f"/attempts/{link.attempt}"
            jobs = self._list_jobs(f"{run_path}/jobs")
            if jobs is None:
                return {"job": None, "missing": "Job list exceeded the limit. Supply a Job link."}
        else:
            jobs = [self._get(f"{actions}/jobs/{link.job_id}").json()]

        conclusions = FAILURE_CONCLUSIONS if target == "failure" else {"success"}
        candidates = [
            job
            for job in jobs
            if str(job.get("run_id")) == link.run_id
            and job.get("conclusion") in conclusions
            and (link.job_id is None or str(job.get("id")) == link.job_id)
        ]
        if link.job_id is None and self._request.case_name:
            case_name = self._request.case_name.casefold()
            exact = [job for job in candidates if case_name == job["name"].casefold()]
            candidates = exact or [job for job in candidates if case_name in job["name"].casefold()]
        run_url = f"https://github.com/{link.repository}/actions/runs/{link.run_id}"
        if len(candidates) != 1:
            return {
                "job": None,
                "missing": "Supply the exact Job link"
                if candidates
                else "No matching completed Job",
                "candidates": [
                    {"name": job["name"], "url": f"{run_url}/job/{job['id']}"}
                    for job in candidates[:MAX_EXCERPT_LINES]
                ],
            }

        job = candidates[0]
        context = {
            "job": {
                "id": job["id"],
                "url": f"{run_url}/job/{job['id']}",
                "repository": link.repository,
                "name": job["name"],
                "conclusion": job["conclusion"],
                "run_attempt": int(link.attempt) if link.attempt else job.get("run_attempt"),
                "workflow_head_sha": job.get("head_sha"),
                "runner_labels": job.get("labels", []),
                "steps": [
                    {
                        "number": step["number"],
                        "name": step["name"],
                        "conclusion": step["conclusion"],
                    }
                    for step in job.get("steps", [])
                ],
            }
        }
        self._jobs[target] = context
        return context

    def _load_job_log(self, job: dict) -> tuple[list[str], bool]:
        if job["url"] in self._logs:
            return self._logs[job["url"]]

        path = self._workspace / f"job-{job['id']}.log"
        if path.is_file():
            with path.open("rb") as log:
                data = log.read(MAX_LOG_BYTES + 1)
        else:
            data = bytearray()
            try:
                with self._client.stream(
                    "GET",
                    f"/repos/{job['repository']}/actions/jobs/{job['id']}/logs",
                    follow_redirects=True,
                ) as response:
                    response.raise_for_status()
                    for chunk in response.iter_bytes(chunk_size=65536):
                        remaining = MAX_LOG_BYTES + 1 - len(data)
                        data.extend(chunk[:remaining])
                        if len(data) > MAX_LOG_BYTES:
                            break
            except httpx.HTTPStatusError as exc:
                raise RuntimeError(
                    f"GitHub Job log unavailable (HTTP {exc.response.status_code})"
                ) from None
            except httpx.RequestError:
                raise RuntimeError("GitHub Job log request failed") from None

        truncated = len(data) > MAX_LOG_BYTES
        text = data[:MAX_LOG_BYTES].decode("utf-8", errors="replace")
        if truncated:
            text = text.rpartition("\n")[0]
        result = (ANSI_ESCAPE.sub("", text).splitlines(), truncated)
        self._logs[job["url"]] = result
        return result

    def search_daily_job_log(
        self,
        target: Target = "failure",
        query: Annotated[str | None, Field(max_length=200)] = None,
        start_line: Annotated[int, Field(ge=1)] = 1,
        limit: Annotated[int, Field(ge=1, le=MAX_EXCERPT_LINES)] = 12,
    ) -> dict:
        """Search the selected Job's log for literal text, or read consecutive lines with no query."""
        context = self.get_daily_job_context(target)
        if context["job"] is None:
            return context
        job = context["job"]
        lines, truncated = self._load_job_log(job)
        query = query.casefold() if query else ""
        matches = (
            (index, line)
            for index, line in enumerate(lines, 1)
            if index >= start_line and query in line.casefold()
        )
        window = list(islice(matches, limit + 1))
        return {
            "job_url": job["url"],
            "lines": [
                {"line": index, "text": line[:MAX_LINE_LENGTH]} for index, line in window[:limit]
            ],
            "line_count": len(lines),
            "truncated": truncated,
            "next_line": window[limit][0] if len(window) > limit else None,
        }

    def _load_run_artifacts(self, target: Target) -> tuple[str | None, int | None, list[dict]]:
        url = self._request.failure_url if target == "failure" else self._request.success_url
        if url is None:
            return None, None, []
        if target in self._run_artifacts:
            return self._run_artifacts[target]
        link = parse_actions_link(url)
        run_id = int(link.run_id)
        collected: list[dict] = []
        for page in range(1, MAX_JOB_PAGES + 1):
            resp = self._get(
                f"/repos/{link.repository}/actions/runs/{run_id}/artifacts",
                params={"page": page, "per_page": JOBS_PER_PAGE},
            )
            payload = resp.json()
            for item in payload.get("artifacts") or []:
                artifact_id = int(item["id"])
                meta = {
                    "id": artifact_id,
                    "name": str(item.get("name") or ""),
                    "size_bytes": int(item.get("size_in_bytes") or 0),
                    "expired": bool(item.get("expired", False)),
                    "repository": link.repository,
                    "run_id": run_id,
                    "target": target,
                }
                collected.append(meta)
                self._allowed_artifacts[artifact_id] = meta
            if "next" not in resp.links:
                break
        self._run_artifacts[target] = (link.repository, run_id, collected)
        return link.repository, run_id, collected

    def list_daily_run_artifacts(
        self,
        target: Target = "failure",
        name_filter: Annotated[str, Field(max_length=200)] = "",
    ) -> dict:
        """List GitHub Actions artifacts for the failed or baseline Run, prioritizing case matches."""
        repository, run_id, artifacts = self._load_run_artifacts(target)
        if repository is None or run_id is None:
            return {"missing": f"No {target} Run available"}
        return {
            "run_id": run_id,
            "run_url": f"https://github.com/{repository}/actions/runs/{run_id}",
            "target": target,
        } | filter_and_sort_artifacts(
            artifacts,
            case_name=self._request.case_name or "",
            name_filter=name_filter,
        )

    def _download_artifact_zip(self, repository: str, artifact_id: int) -> tuple[bytes | None, str | None]:
        try:
            response = self._client.get(
                f"/repos/{repository}/actions/artifacts/{artifact_id}/zip",
                follow_redirects=False,
            )
        except httpx.RequestError:
            return None, "GitHub Artifact 下载请求失败"

        if response.status_code in (404, 410):
            return None, "GitHub Artifact 不存在或已过期"
        if response.status_code in (401, 403):
            return None, "GitHub Token 无权访问该 Artifact"

        if response.is_redirect:
            location = response.headers.get("location") or ""
            if urlparse(location).scheme != "https":
                return None, "GitHub 未返回有效的 Artifact 下载重定向地址"
            buf = bytearray()
            try:
                # Build an unauthenticated request so the GitHub Bearer token is never sent to signed storage URLs.
                redirect_request = httpx.Request("GET", location)
                stream_resp = self._client.send(
                    redirect_request, stream=True, follow_redirects=True
                )
                try:
                    if stream_resp.status_code in (404, 410):
                        return None, "GitHub Artifact 下载链接已失效"
                    stream_resp.raise_for_status()
                    for chunk in stream_resp.iter_bytes(chunk_size=65536):
                        buf.extend(chunk)
                        if len(buf) > MAX_ARTIFACT_BYTES:
                            return None, f"Artifact 体积超过 {MAX_ARTIFACT_BYTES // (1024 * 1024)} MB 上限"
                finally:
                    stream_resp.close()
                return bytes(buf), None
            except httpx.HTTPError:
                return None, "GitHub Artifact 下载失败"

        try:
            response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            return None, f"GitHub Artifact 下载失败 (HTTP {exc.response.status_code})"
        if len(response.content) > MAX_ARTIFACT_BYTES:
            return None, f"Artifact 体积超过 {MAX_ARTIFACT_BYTES // (1024 * 1024)} MB 上限"
        return response.content, None

    def read_daily_artifact(
        self,
        artifact_id: Annotated[int, Field(ge=1)],
        file_path: Annotated[str, Field(max_length=500)] = "",
        query: Annotated[str, Field(max_length=200)] = "",
        start_line: Annotated[int, Field(ge=1)] = 1,
        limit: Annotated[int, Field(ge=1, le=60)] = 40,
        from_end: bool = False,
    ) -> dict:
        """List files (file_path='') or read/search a text log inside a Run artifact zip (auto-expands nested .tar.gz/.tgz/.zip)."""
        if artifact_id not in self._allowed_artifacts:
            self._load_run_artifacts("failure")
            if self._request.success_url:
                self._load_run_artifacts("success")
        meta = self._allowed_artifacts.get(artifact_id)
        if not meta:
            raise ValueError("Artifact ID is outside the allowed Daily failure/success runs")
        if meta["expired"]:
            return {"missing": f"Artifact {meta['name']} ({artifact_id}) 已过期"}
        if meta["size_bytes"] > MAX_ARTIFACT_BYTES:
            return {
                "missing": (
                    f"Artifact {meta['name']} 体积 {meta['size_bytes'] / (1024 * 1024):.1f} MB "
                    f"超过 {MAX_ARTIFACT_BYTES // (1024 * 1024)} MB 安全上限"
                )
            }

        cached = self._artifact_zips.get(artifact_id)
        if cached is None:
            zip_bytes, err = self._download_artifact_zip(meta["repository"], artifact_id)
            if err or zip_bytes is None:
                return {"missing": err or "无法下载 Artifact"}
            try:
                index = build_artifact_index(zip_bytes)
            except zipfile.BadZipFile:
                return {"missing": f"Artifact {meta['name']} 不是有效的 ZIP 压缩包"}
            cached = (zip_bytes, index)
            self._artifact_zips[artifact_id] = cached

        zip_bytes, index = cached
        base = {
            "artifact_id": artifact_id,
            "artifact_name": meta["name"],
            "run_id": meta["run_id"],
            "run_url": f"https://github.com/{meta['repository']}/actions/runs/{meta['run_id']}",
            "target": meta["target"],
        }
        return base | read_artifact_text_file(
            zip_bytes,
            index,
            file_path,
            query=query,
            start_line=start_line,
            limit=limit,
            from_end=from_end,
            max_line_length=MAX_LINE_LENGTH,
        )


def main() -> None:
    from mcp.server.fastmcp import FastMCP
    from mcp.types import ToolAnnotations

    request = AnalysisRequest.model_validate_json(os.environ["DAILY_FAILURE_ANALYSIS_REQUEST"])
    workspace = Path(os.environ["DAILY_FAILURE_ANALYSIS_WORKSPACE"])
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    if token := os.getenv(GITHUB_MCP_TOKEN):
        headers["Authorization"] = f"Bearer {token}"

    with httpx.Client(
        base_url=GITHUB_API, headers=headers, timeout=GITHUB_TIMEOUT_SECONDS
    ) as client:
        evidence = DailyEvidence(client, request, workspace)
        server = FastMCP("Daily CI evidence")
        annotations = ToolAnnotations(readOnlyHint=True, destructiveHint=False)
        server.add_tool(evidence.get_daily_job_context, annotations=annotations)
        server.add_tool(evidence.search_daily_job_log, annotations=annotations)
        server.add_tool(evidence.list_daily_run_artifacts, annotations=annotations)
        server.add_tool(evidence.read_daily_artifact, annotations=annotations)
        server.run(transport="stdio")


if __name__ == "__main__":
    main()
