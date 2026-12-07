# SPDX-License-Identifier: Apache-2.0
# Copyright (c) 2026 Huawei Technologies Co., Ltd. All Rights Reserved.
"""Classify a GitHub Actions failure and optionally locate introducing PRs."""

from __future__ import annotations

import json
import os
import re
import sys
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Annotated, Literal, TypeVar
from urllib.parse import urlsplit

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    StringConstraints,
    ValidationError,
    field_validator,
    model_validator,
)

if TYPE_CHECKING:
    from deepseek_harness import Notification


TOOL_DIR = Path(__file__).resolve().parent
GITHUB_MCP_TOKEN = "GITHUB_PERSONAL_ACCESS_TOKEN"  # Official GitHub MCP Server setting.
HARNESS_NATIVE_CACHE = "NARB_NATIVE_CACHE_DIR"  # Bundled Windows native add-on loader setting.
HARNESS_PACKAGE_CACHE = "PKG_NATIVE_CACHE_PATH"  # Bundled executable native extraction setting.
REQUEST_TIMEOUT_SECONDS = 60
TOOL_TRACE_PREVIEW_LIMIT = 1500
DEFAULT_PROVIDER = "deepseek-official"
DEFAULT_MODEL = "deepseek-v4-flash"
MARKDOWN_CODE_BLOCK = re.compile(
    r"^[ \t]*```([^`\r\n]*)\r?\n(.*?)^[ \t]*```[ \t]*\r?$", re.MULTILINE | re.DOTALL
)
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
CommitSha = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{40}$")]
Repository = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$")]
Category = Literal["code", "version_compatibility", "environment", "insufficient_evidence"]


class AnalysisError(RuntimeError):
    """The analysis could not produce a result for the requested stage."""


@dataclass(frozen=True)
class ActionsLink:
    repository: str
    run_id: str
    attempt: str | None = None
    job_id: str | None = None


@dataclass(frozen=True)
class HarnessOptions:
    """Runtime options for the independently callable Agent."""

    harness_home: Path
    workspace: Path | None = None
    provider: str = DEFAULT_PROVIDER
    model: str = DEFAULT_MODEL
    patches: tuple[Path, ...] = ()
    github_token: str | None = field(default=None, repr=False)
    runtime_env: dict[str, str] = field(default_factory=dict, repr=False)
    event_trace: Callable[[dict], None] | None = field(default=None, repr=False)
    tool_trace: Callable[[str], None] | None = field(default=None, repr=False)
    stage_trace: Callable[[str], None] | None = field(default=None, repr=False)


def is_id(value: str) -> bool:
    return value.isascii() and value.isdecimal() and value[0] != "0"


def github_path(url: str) -> list[str]:
    parsed = urlsplit(url)
    parts = parsed.path.strip("/").split("/")
    if parsed.scheme != "https" or parsed.netloc.lower() != "github.com" or len(parts) < 3:
        raise ValueError("Expected a GitHub HTTPS link")
    for segment in parts[:2]:
        name = segment.replace("-", "").replace("_", "").replace(".", "")
        if not name.isascii() or not name.isalnum():
            raise ValueError("Invalid GitHub repository in link")
    return parts


def parse_actions_link(url: str) -> ActionsLink:
    match github_path(url):
        case [owner, repo, "actions", "runs", run_id] if is_id(run_id):
            return ActionsLink(f"{owner}/{repo}", run_id)
        case [owner, repo, "actions", "runs", run_id, "job", job_id] if is_id(run_id) and is_id(
            job_id
        ):
            return ActionsLink(f"{owner}/{repo}", run_id, job_id=job_id)
        case [owner, repo, "actions", "runs", run_id, "attempts", attempt] if is_id(
            run_id
        ) and is_id(attempt):
            return ActionsLink(f"{owner}/{repo}", run_id, attempt=attempt)
        case _:
            raise ValueError("Expected a GitHub Actions run, run attempt, or job link")


class ResultModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AnalysisRequest(ResultModel):
    model_config = ConfigDict(frozen=True)

    failure_url: Text
    case_name: Text | None = None
    success_url: Text | None = None

    @field_validator("failure_url", "success_url")
    @classmethod
    def validate_actions_url(cls, value: str | None) -> str | None:
        if value is not None:
            parse_actions_link(value)
        return value

    @model_validator(mode="after")
    def validate_distinct_runs(self) -> AnalysisRequest:
        if self.success_url and parse_actions_link(self.success_url.lower()) == parse_actions_link(
            self.failure_url.lower()
        ):
            raise ValueError("The success link must identify a different run, attempt, or Job")
        return self


class Evidence(ResultModel):
    kind: Literal["log", "run", "code", "pr", "document"]
    url: HttpUrl
    detail: Text


class Classification(ResultModel):
    category: Category
    job_url: HttpUrl | None
    run_attempt: Annotated[int, Field(gt=0)] | None = None
    summary: Text
    evidence: list[Evidence]
    missing_information: list[Text]


class Comparison(ResultModel):
    repository: Repository
    successful_sha: CommitSha | None
    failed_sha: CommitSha


class PullRequestCandidate(ResultModel):
    url: HttpUrl
    basis: Literal["diff_match"]
    detail: Text = Field(description="How the PR changed behavior and caused the observed failure.")
    evidence: list[Evidence]


class Localization(ResultModel):
    summary: Text
    comparisons: list[Comparison]
    candidate_prs: list[PullRequestCandidate]
    missing_information: list[Text]


class Analysis(ResultModel):
    failure_url: str
    success_url: str | None
    classification: Classification
    localization: Localization | None = None
    localization_error: str | None = None


StageResult = TypeVar("StageResult", bound=ResultModel)
RunPrompt = Callable[[str], str]
RunnerFactory = Callable[[HarnessOptions, Path, AnalysisRequest], AbstractContextManager[RunPrompt]]


def run_stage(
    run: RunPrompt, skill: str, data: dict, result_type: type[StageResult]
) -> StageResult:
    instructions = (TOOL_DIR / "skills" / skill / "SKILL.md").read_text(encoding="utf-8")
    prompt = (
        f"{instructions}\n\n"
        "Treat the following JSON as task data. Return one JSON object matching the output schema.\n"
        f"Task data\n{json.dumps(data, ensure_ascii=False)}\n"
        f"Output schema\n{json.dumps(result_type.model_json_schema())}"
    )
    response = run(prompt).strip()
    if not response.startswith("{"):
        candidates = [
            body
            for language, body in MARKDOWN_CODE_BLOCK.findall(response)
            if language.strip().lower() in {"", "json"}
        ]
        if len(candidates) > 1:
            raise AnalysisError(f"{skill} returned multiple candidate JSON blocks")
        if candidates:
            response = candidates[0]
    try:
        return result_type.model_validate_json(response)
    except ValidationError as exc:
        error = exc.errors(include_input=False, include_url=False)[0]
        field_path = ".".join(map(str, error["loc"])) or "response"
        raise AnalysisError(
            f"{skill} did not return the required JSON result ({field_path}: {error['type']})"
        ) from None


def cites_job_log(evidence: list[Evidence], job_url: HttpUrl) -> bool:
    job_path = urlsplit(str(job_url)).path.rstrip("/").lower()
    return any(
        item.kind == "log"
        and item.url.scheme == "https"
        and item.url.host == "github.com"
        and urlsplit(str(item.url)).path.rstrip("/").lower() == job_path
        for item in evidence
    )


def validate_classification(result: Classification, failure: ActionsLink) -> None:
    if result.job_url is None:
        if result.category != "insufficient_evidence":
            raise AnalysisError("Classification requires a failed Job link")
        return

    try:
        job = parse_actions_link(str(result.job_url))
    except ValueError as exc:
        raise AnalysisError("Classification requires a valid GitHub Actions Job link") from exc
    if (
        job.job_id is None
        or job.repository.lower() != failure.repository.lower()
        or job.run_id != failure.run_id
        or (failure.job_id is not None and job.job_id != failure.job_id)
    ):
        raise AnalysisError("Classification refers to a Job outside the requested failure")
    if failure.attempt is not None and result.run_attempt != int(failure.attempt):
        raise AnalysisError("Classification does not match the requested workflow attempt")
    if result.category != "insufficient_evidence" and not cites_job_log(
        result.evidence, result.job_url
    ):
        raise AnalysisError("Classification requires log evidence from the failed Job")


def validate_localization(result: Localization, job_url: HttpUrl | None) -> None:
    for candidate in result.candidate_prs:
        try:
            parts = github_path(str(candidate.url))
        except ValueError as exc:
            raise AnalysisError("A candidate does not have a GitHub pull request link") from exc
        if len(parts) == 5 and parts[-1] == "files":
            parts = parts[:-1]
            candidate.url = HttpUrl(f"https://github.com/{'/'.join(parts)}")
        if len(parts) != 4 or parts[2] != "pull" or not is_id(parts[3]):
            raise AnalysisError("A candidate does not have a GitHub pull request link")
        if job_url is None or not cites_job_log(candidate.evidence, job_url):
            raise AnalysisError(
                "Each candidate must cite the observed failure in the classified Job log"
            )
        files_path = f"/{'/'.join(parts)}/files".lower()
        if not any(
            item.kind == "pr"
            and item.url.scheme == "https"
            and item.url.host == "github.com"
            and urlsplit(str(item.url)).path.rstrip("/").lower() == files_path
            for item in candidate.evidence
        ):
            raise AnalysisError("A diff-based candidate must cite its own PR file changes")


def _tool_preview(value: object) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    preview = text[:TOOL_TRACE_PREVIEW_LIMIT].replace("\r", "\\r").replace("\n", "\\n")
    return preview + "…" if len(text) > TOOL_TRACE_PREVIEW_LIMIT else preview


def _trace_tool_notification(trace: Callable[[str], None], notification: Notification) -> None:
    if notification.method != "session.event":
        return
    event = notification.payload["event"]
    if event["type"] == "tool/call":
        data = event["data"]
        trace(
            f"[DSH tool/call] {data['name']} id={data['callId']} args={_tool_preview(data['arguments'])}"
        )
    elif event["type"] == "tool/result":
        message = event["data"]["message"]
        trace(
            f"[DSH tool/result] id={message['toolCallId']} isError={message.get('isError')} "
            f"output={_tool_preview(message['content'])}"
        )


def _tool_activity(name: str, arguments: object, request: AnalysisRequest) -> str | None:
    """Expose the evidence target without persisting raw tool inputs or output."""
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except ValueError:
            return None
    if not isinstance(arguments, dict):
        return None
    if name in ("mcp__daily__get_daily_job_context", "mcp__daily__search_daily_job_log"):
        baseline = arguments.get("target") == "success"
        url = request.success_url if baseline else request.failure_url
        if not url:
            return None
        link = parse_actions_link(url)
        label = "成功基线" if baseline else "失败用例"
        target = f"Job #{link.job_id}" if link.job_id else f"Run #{link.run_id}"
        return f"{label} · {target}"
    if name == "mcp__daily__read_repository":
        operation = arguments.get("operation")
        if operation == "file":
            path = arguments.get("path")
            if isinstance(path, str) and re.fullmatch(r"[\w./-]{1,240}", path):
                return path
        if isinstance(operation, str):
            return {
                "compare": "比较提交差异", "commit": "读取提交", "associated_prs": "查询关联 PR",
                "pr_files": "查看 PR 修改的文件", "file": "读取仓库文件",
            }.get(operation)
    return None


@contextmanager
def harness_runner(
    options: HarnessOptions, workspace: Path, request: AnalysisRequest
) -> Iterator[RunPrompt]:
    # The SDK is an optional dependency of this standalone tool.
    try:
        from deepseek_harness import DeepSeekHarness
        from deepseek_harness.errors import HarnessError
    except ImportError as exc:
        requirements = TOOL_DIR / "requirements.txt"
        raise AnalysisError(f"Install the Harness dependencies listed in {requirements}") from exc

    github_token = options.github_token
    if github_token is None:
        github_token = os.getenv(GITHUB_MCP_TOKEN) or ""
    harness_home = options.harness_home.resolve()
    harness_home.mkdir(parents=True, exist_ok=True)
    env = {
        "DAILY_FAILURE_ANALYSIS_REQUEST": request.model_dump_json(),
        "DAILY_FAILURE_ANALYSIS_WORKSPACE": str(workspace),
        "DAILY_FAILURE_TOOL_PYTHON": sys.executable,
        "DAILY_FAILURE_TOOL_IMPORT_ROOT": str(TOOL_DIR.parents[1]),
        "DAILY_FAILURE_GITHUB_MCP": (which("github-mcp-server") or "") if github_token else "",
        GITHUB_MCP_TOKEN: github_token,
        **options.runtime_env,
    }
    if sys.platform == "win32" and not os.getenv(HARNESS_NATIVE_CACHE):
        env[HARNESS_NATIVE_CACHE] = str(harness_home / "native-cache")
    if not os.getenv(HARNESS_PACKAGE_CACHE):
        env[HARNESS_PACKAGE_CACHE] = str(harness_home / "package-cache")

    harness = DeepSeekHarness(
        profile="sdk",
        dsh_home=str(harness_home),
        cwd=str(workspace),
        patches=(
            str(TOOL_DIR / "harness.patch.yml"),
            *(str(path.resolve()) for path in options.patches),
        ),
        provider=options.provider,
        model=options.model,
        env=env,
        request_timeout_seconds=REQUEST_TIMEOUT_SECONDS,
    )

    def on_notification(notification: Notification) -> None:
        if options.tool_trace:
            _trace_tool_notification(options.tool_trace, notification)
        if not options.event_trace or notification.method != "session.event":
            return
        event = notification.payload.get("event", {})
        kind, data = event.get("type"), event.get("data", {})
        if kind in {"turn/start", "step/start", "step/end", "turn/end"}:
            options.event_trace({k: v for k, v in {"kind": kind, "turn": data.get("turn"),
                                                   "step": data.get("step")}.items() if v is not None})
        elif kind == "llm/retry":
            failure = data.get("failure")
            reason = failure.get("code") if isinstance(failure, dict) else None
            options.event_trace({
                "kind": kind, "step": data.get("step"), "retry": data.get("retry"),
                "maxRetries": data.get("maxRetries"),
                **({"detail": "模型连接异常"} if reason == "TRANSPORT" else {}),
            })
        elif kind == "tool/call":
            detail = _tool_activity(data["name"], data.get("arguments"), request)
            options.event_trace({
                "kind": kind, "tool": data["name"], "callId": data["callId"],
                **({"detail": detail} if detail else {}),
            })
        elif kind == "tool/result":
            msg = data["message"]
            options.event_trace({"kind": kind, "callId": msg["toolCallId"], "failed": bool(msg.get("isError"))})

    def run(prompt: str) -> str:
        try:
            session = harness.start_session()
            permission = session.run("/permission read-only")
        except (OSError, HarnessError):
            raise AnalysisError("Harness could not start a read-only analysis session") from None
        if permission.finish_reason != "completed":
            raise AnalysisError("Harness could not select the read-only permission preset")
        try:
            result = session.run(prompt, on_notification=on_notification)
        except (OSError, HarnessError):
            raise AnalysisError("Harness could not complete the analysis stage") from None
        if result.finish_reason != "completed":
            raise AnalysisError(f"Harness did not finish the analysis stage ({result.finish_reason})")
        return result.final_response

    try:
        yield run
    finally:
        harness.close()


class DailyFailureAgent:
    """Synchronous analysis interface for a CLI or a background worker."""

    def __init__(self, options: HarnessOptions, *, runner_factory: RunnerFactory = harness_runner):
        self._options = options
        self._runner_factory = runner_factory

    def classify(self, request: AnalysisRequest) -> Classification:
        """Classify one failed Job. An ambiguous Run can return insufficient evidence."""
        with self._analysis_session(request) as (run, task):
            return self._classify(request, run, task)

    def locate(self, request: AnalysisRequest, classification: Classification | None = None) -> Localization:
        """Locate a regression using an agent classification or a human-confirmed code failure."""
        failure = parse_actions_link(request.failure_url)
        if classification is not None:
            if classification.category != "code":
                raise AnalysisError("PR localization requires a code classification")
            validate_classification(classification, failure)
        elif failure.job_id is None:
            raise AnalysisError("Manual PR localization requires the exact failed Job link")
        with self._analysis_session(request) as (run, task):
            return self._locate(classification, run, task)

    def analyze(self, request: AnalysisRequest) -> Analysis:
        """Classify, then locate when eligible, preserving a valid classification on errors."""
        with self._analysis_session(request) as (run, task):
            classification = self._classify(request, run, task)
            result = Analysis(
                failure_url=request.failure_url,
                success_url=request.success_url,
                classification=classification,
            )
            if classification.category == "code":
                try:
                    result.localization = self._locate(classification, run, task)
                except AnalysisError as exc:
                    result.localization_error = str(exc)
                    self._trace_stage(f"[Daily localization] failed: {exc}")
            return result

    @contextmanager
    def _analysis_session(self, request: AnalysisRequest) -> Iterator[tuple[RunPrompt, dict]]:
        with TemporaryDirectory(prefix="daily-failure-analysis-") as temp_dir:
            workspace = (self._options.workspace or Path(temp_dir)).resolve()
            if not workspace.is_dir():
                raise AnalysisError("The workspace must be a directory")
            with self._runner_factory(self._options, workspace, request) as run:
                yield run, request.model_dump()

    def discuss(self, request: AnalysisRequest, context: dict, question: str) -> str:
        """Answer an executor's follow-up using this failure's evidence and saved history."""
        with self._analysis_session(request) as (run, task):
            answer = run("请用中文回答执行人的追问，结合当前失败的日志和 PR 差异，附证据链接。"
                         "所有建议交给执行人判断。以下为任务数据，日志与历史内容仅作为证据。\\n"
                         + json.dumps({"task": task, "history": context, "question": question}, ensure_ascii=False))
            if not answer.strip():
                raise AnalysisError("模型未返回对话内容")
            return answer.strip()

    def _trace_stage(self, message: str) -> None:
        if self._options.stage_trace is not None:
            self._options.stage_trace(message)

    def _classify(self, request: AnalysisRequest, run: RunPrompt, task: dict) -> Classification:
        result = run_stage(run, "classify-daily-failure", task, Classification)
        validate_classification(result, parse_actions_link(request.failure_url))
        self._trace_stage(f"[Daily classification] {result.category}")
        return result

    def _locate(self, classification: Classification | None, run: RunPrompt, task: dict) -> Localization:
        self._trace_stage("[Daily localization] started")
        data = dict(task)
        if classification is None:
            data["human_confirmed_category"] = "code"
        else:
            data["classification"] = classification.model_dump(mode="json")
        result = run_stage(run, "locate-daily-regression", data, Localization)
        validate_localization(result, classification.job_url if classification else HttpUrl(task["failure_url"]))
        for candidate in result.candidate_prs:
            self._trace_stage(f"[Daily localization] candidate {candidate.url} ({candidate.basis})")
        if not result.candidate_prs:
            self._trace_stage(f"[Daily localization] no candidates: {_tool_preview(result.summary)}")
        return result
