"""Run the Daily recommendation Agent locally for a selected PR merge window."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING
from zoneinfo import ZoneInfo

from dotenv import load_dotenv
from sqlalchemy.engine import URL

if TYPE_CHECKING:
    from daily_pipeline.case_recommendation.agent import RecommendationRequest

BEIJING = ZoneInfo("Asia/Shanghai")


def parse_time(value: str) -> datetime:
    try:
        point = datetime.fromisoformat(value)
    except ValueError:
        raise argparse.ArgumentTypeError("请使用 ISO 日期时间，例如 2026-12-08 10:13") from None
    if "T" not in value and " " not in value:
        raise argparse.ArgumentTypeError("请同时填写日期和时间")
    return point.replace(tzinfo=point.tzinfo or BEIJING).astimezone(UTC)


def configure_local_database() -> None:
    env_file = Path(__file__).resolve().parents[3] / ".env.local"
    if not env_file.is_file():
        raise ValueError("项目根目录缺少 .env.local")
    load_dotenv(env_file, override=True, encoding="utf-8-sig")
    password = os.getenv("MYSQL_PASSWORD")
    if password is None:
        raise ValueError(".env.local 缺少 MYSQL_PASSWORD")
    os.environ["DATABASE_URL"] = URL.create(
        "mysql+aiomysql",
        username=os.getenv("MYSQL_USER", "dashboard"),
        password=password,
        host="127.0.0.1",
        port=int(os.getenv("DEV_MYSQL_PORT", "3308")),
        database=os.getenv("MYSQL_DATABASE", "vllm_dashboard"),
    ).render_as_string(hide_password=False)


async def prepare_request(
    start: datetime,
    end: datetime,
    *,
    scan_only: bool,
    repository: str | None = None,
    branch: str | None = None,
    github_token: str | None = None,
) -> tuple[RecommendationRequest, dict]:
    # These modules load application settings. Import them after loading .env.local.
    from daily_pipeline.case_recommendation.agent import RecommendationRequest
    from daily_pipeline.case_recommendation.source import collect_batch_pulls
    from daily_pipeline.harness_config import model_config
    from infrastructure.clients.daily_pipeline_collection import DailyCollectionClient
    from infrastructure.core.github_audit import github_audit_writer
    from infrastructure.core.github_credentials import daily_github_credential
    from infrastructure.db.base import SessionLocal, engine
    from infrastructure.persistence.daily_pipeline_settings import read_settings

    try:
        async with SessionLocal() as db:
            settings = await read_settings(db, "repository", "source_branch", "nightly_config_path", "github_token")
            config = {} if scan_only else await model_config(db)
        configured_repo = settings.get("repository") or ""
        configured_branch = settings.get("source_branch")
        repository = repository or configured_repo
        catalog_path = settings.get("nightly_config_path") or ""
        if not repository:
            raise ValueError("请先配置 Daily 仓库，或传入 --repository")
        if not scan_only and not catalog_path:
            raise ValueError("请先配置 Nightly 用例目录")
        same_repository = repository.casefold() == configured_repo.casefold()
        if same_repository and branch is None:
            branch = configured_branch
        token = daily_github_credential(settings, candidate=github_token)
        if not token:
            raise ValueError("请传入 --github-token 或配置 Daily GitHub Token")

        async with github_audit_writer("daily_rec_debug"), DailyCollectionClient(
            repository, token, audit_source="daily_case_recommendation",
        ) as client:
            if not branch:
                metadata = await client.json(client.prefix)
                branch = metadata.get("default_branch")
                if not branch:
                    raise ValueError("无法获取 GitHub 仓库的默认分支，请传入 --branch")
            pulls = await collect_batch_pulls(
                client, branch, start.replace(tzinfo=None), end.replace(tzinfo=None),
            )
            sha = ""
            if pulls and not scan_only:
                commits = await client.json(f"{client.prefix}/commits", {
                    "sha": branch, "until": end.isoformat(), "per_page": 1,
                })
                if not commits:
                    raise ValueError("在时间窗口结束前找不到该分支的提交")
                sha = commits[0]["sha"]
        request = RecommendationRequest(
            repository=repository,
            branch=branch,
            source_sha=sha,
            catalog_path=catalog_path,
            pulls=pulls,
            use_source_catalog=not same_repository or branch != configured_branch,
        )
        return request, config
    finally:
        await engine.dispose()


def debug_model_config(saved: dict, args: argparse.Namespace) -> dict:
    from pydantic import ValidationError

    from daily_pipeline.failure_analysis.dashboard import ModelSettings

    overrides = {
        "provider": args.provider,
        "api": args.api,
        "baseURL": args.base_url,
        "model": args.model,
        "maxTokens": args.max_tokens,
    }
    values = {"maxTokens": 16384, **{name: value for name, value in saved.items() if name != "key"}}
    values.update({name: value for name, value in overrides.items() if value is not None})
    try:
        config = ModelSettings.model_validate(values).model_dump(mode="json", exclude={"apiKey"})
    except ValidationError as exc:
        fields = ", ".join(str(error["loc"][0]) for error in exc.errors(include_input=False))
        raise ValueError(f"请检查分析模型配置或调试参数（{fields}）") from None
    if not args.api_key and args.base_url is not None and config["baseURL"] != saved.get("baseURL"):
        raise ValueError("覆盖模型 API 地址时请同时传入 --api-key")
    config["key"] = saved.get("key")
    return config


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", required=True, type=parse_time, help="窗口起点，默认北京时间（不含）")
    parser.add_argument("--end", type=parse_time, help="窗口终点，默认当前时间（含）")
    parser.add_argument("--repository", metavar="OWNER/REPO", help="覆盖本次调试的 GitHub 仓库")
    parser.add_argument("--branch", metavar="BRANCH", help="覆盖本次调试的分支，换仓库时默认使用目标仓库的默认分支")
    parser.add_argument("--github-token", help="本次调试使用的 GitHub Token")
    parser.add_argument("--api-key", help="本次调试使用的模型 API Key")
    parser.add_argument("--base-url", help="本次调试使用的模型 API 地址")
    parser.add_argument("--model", help="本次调试使用的模型 ID")
    parser.add_argument("--provider", help="本次调试使用的 DSH provider 名称")
    parser.add_argument("--api", choices=("openai-completions", "anthropic-messages"), help="模型 API 协议")
    parser.add_argument("--max-tokens", type=int, help="模型单次最大输出 Token")
    parser.add_argument("--scan-only", action="store_true", help="只列出合入 PR")
    args = parser.parse_args()
    args.github_token = (args.github_token or "").strip() or None
    args.api_key = (args.api_key or "").strip() or None
    if args.repository is not None and (
        not re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", args.repository)
        or args.repository.split("/", 1)[1] in {".", ".."}
    ):
        parser.error("--repository 格式为 OWNER/REPO")
    if args.branch is not None and not args.branch.strip():
        parser.error("--branch 不能为空")
    end = args.end or datetime.now(UTC)
    if args.start >= end:
        parser.error("开始时间必须早于结束时间")

    try:
        configure_local_database()
    except ValueError as exc:
        parser.error(str(exc))

    from daily_pipeline.case_recommendation.agent import run_recommendation
    from daily_pipeline.harness_runtime import AnalysisError
    from infrastructure.clients.daily_pipeline_collection import CollectionSourceError
    from infrastructure.core.github_audit import (
        GITHUB_AUDIT_UNAVAILABLE_MESSAGE,
        GitHubAuditUnavailable,
    )

    try:
        request, config = asyncio.run(prepare_request(
            args.start, end, scan_only=args.scan_only, repository=args.repository,
            branch=args.branch, github_token=args.github_token,
        ))
        print(f"目标 {request.repository}@{request.branch}", flush=True)
        print(f"窗口 {args.start.astimezone(BEIJING):%F %T} 至 {end.astimezone(BEIJING):%F %T}（北京时间）", flush=True)
        print(f"合入 PR {len(request.pulls)} 条", flush=True)
        for pull in request.pulls:
            print(f"  #{pull.number} {pull.title}", flush=True)
        if args.scan_only or not request.pulls:
            return
        print(f"源码提交 {request.source_sha}", flush=True)
        result = run_recommendation(
            request, debug_model_config(config, args),
            lambda event: print(json.dumps(event, ensure_ascii=False), flush=True),
            github_token=args.github_token, api_key=args.api_key,
        )
        print(result.model_dump_json(indent=2))
    except GitHubAuditUnavailable:
        parser.exit(1, f"{GITHUB_AUDIT_UNAVAILABLE_MESSAGE}\n")
    except (AnalysisError, CollectionSourceError, ValueError) as exc:
        parser.exit(1, f"推荐调试失败：{exc}\n")


if __name__ == "__main__":
    main()
