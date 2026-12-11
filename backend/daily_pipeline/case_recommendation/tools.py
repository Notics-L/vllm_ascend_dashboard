"""Expose only the PRs, source snapshot and Nightly catalog for this batch."""

import asyncio
import os
from pathlib import PurePosixPath
from typing import Annotated

import yaml
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import Field

from daily_pipeline.case_recommendation.agent import RecommendationRequest
from daily_pipeline.cases import case_key, catalog_definitions
from infrastructure.clients.daily_pipeline_collection import DailyCollectionClient
from infrastructure.core.github_audit import github_audit_writer
from infrastructure.core.github_credentials import daily_github_credential
from infrastructure.db.base import SessionLocal, engine
from infrastructure.persistence.daily_pipeline_cases import DailyCaseRepository
from infrastructure.persistence.daily_pipeline_settings import read_settings

CASE_PAGE_SIZE = 40
FILE_PAGE_SIZE = 8
MAX_PATCH_CHARS = 3000
MAX_FILE_CHARS = 12000
Offset = Annotated[int, Field(ge=0)]


async def serve() -> None:
    request = RecommendationRequest.model_validate_json(os.environ["DAILY_RECOMMENDATION_REQUEST"])
    allowed_prs = {pull.number for pull in request.pulls}
    cases = None
    async with SessionLocal() as db:
        credential = daily_github_credential(
            await read_settings(db, "github_token"),
            candidate=os.getenv("DAILY_RECOMMENDATION_DEBUG_GITHUB_TOKEN"),
        )
        if not request.use_source_catalog:
            rows = await DailyCaseRepository(db).list_cases()
            cases = {
                case_key(row): {
                    "caseId": case_key(row), "hardware": row.hardware, "testType": row.test_type, "tags": row.tags,
                }
                for row in rows
                if row.source_branch == request.branch and row.enabled and not row.auto_disabled and not row.is_daily
            }
    server = FastMCP("Daily case recommendation evidence")
    read_only = ToolAnnotations(readOnlyHint=True, destructiveHint=False)
    async with github_audit_writer("daily_rec_agent"), DailyCollectionClient(
        request.repository, credential, audit_source="daily_case_recommendation"
    ) as client:
        catalog = None

        async def read_catalog():
            nonlocal catalog
            if catalog is None:
                catalog = yaml.safe_load(await client.content(request.catalog_path, request.source_sha))
            return catalog

        async def available_cases():
            nonlocal cases
            if cases is None:
                cases = {
                    f"{hardware}:{name}": {
                        "caseId": f"{hardware}:{name}", "hardware": hardware, "testType": test_type, "tags": [],
                    }
                    for (name, hardware), test_type in catalog_definitions(await read_catalog()).items()
                }
            return cases

        @server.tool(annotations=read_only)
        async def candidate_cases(query: Annotated[str, Field(max_length=200)] = "", offset: Offset = 0) -> dict:
            """Find eligible Nightly cases by case name, hardware, test type or tags."""
            keyword = query.strip().lower()
            entries = [
                case for case in (await available_cases()).values()
                if keyword in " ".join([case["caseId"], case["testType"], *(case["tags"] or [])]).lower()
            ]
            end = offset + CASE_PAGE_SIZE
            return {"cases": entries[offset:end], "nextOffset": end if end < len(entries) else None}

        @server.tool(annotations=read_only)
        async def merged_pr_files(number: int, page: Annotated[int, Field(ge=1, le=375)] = 1) -> dict:
            """Read changed paths and patch excerpts for a PR in this recommendation batch."""
            if number not in allowed_prs:
                raise ValueError("PR outside this batch")
            response = await client.request(
                f"{client.prefix}/pulls/{number}/files", {"page": page, "per_page": FILE_PAGE_SIZE}
            )
            return {
                "files": [
                    {"path": item["filename"], "previousPath": item.get("previous_filename"),
                     "status": item["status"], "patch": item.get("patch", "")[:MAX_PATCH_CHARS]}
                    for item in response.json()
                ],
                "nextPage": page + 1 if response.links.get("next") and page < 375 else None,
            }

        @server.tool(annotations=read_only)
        async def case_configuration(case_id: str) -> dict:
            """Get one candidate's entry in the Nightly catalog, including its referenced configuration path."""
            case = (await available_cases()).get(case_id)
            if case is None:
                raise ValueError("Unknown or ineligible candidate")
            hardware, name = case_id.split(":", 1)
            section = (await read_catalog()).get(hardware, {}).get(case["testType"], {}) or {}
            for bucket in ("test_config", "nightly", "pr_only"):
                for entry in section.get(bucket) or []:
                    if entry.get("name") == name:
                        return {"catalogPath": request.catalog_path, "definition": entry}
            return {"catalogPath": request.catalog_path, "definition": None}

        @server.tool(annotations=read_only)
        async def repository_file(path: Annotated[str, Field(min_length=1, max_length=512)], offset: Offset = 0) -> dict:
            """Read a repository-relative source or configuration file at the batch's pinned commit."""
            if PurePosixPath(path).is_absolute() or any(part in {"", ".", ".."} for part in path.split("/")) or "\\" in path:
                raise ValueError("Expected a repository-relative file path")
            content = await client.content(path, request.source_sha)
            end = offset + MAX_FILE_CHARS
            return {"text": content[offset:end], "nextOffset": end if end < len(content) else None}

        await server.run_stdio_async()


async def main():
    try:
        await serve()
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
