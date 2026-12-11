"""Run a read-only DSH session and report tool activity."""

from __future__ import annotations

import json
import os
import re
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, TypeVar

from pydantic import BaseModel, ValidationError

if TYPE_CHECKING:
    from deepseek_harness import Notification


HARNESS_NATIVE_CACHE = "NARB_NATIVE_CACHE_DIR"  # Bundled Windows native add-on loader setting.
HARNESS_PACKAGE_CACHE = "PKG_NATIVE_CACHE_PATH"  # Bundled executable native extraction setting.
REQUEST_TIMEOUT_SECONDS = 60
TOOL_TRACE_PREVIEW_LIMIT = 1500
DEFAULT_PROVIDER = "deepseek-official"
DEFAULT_MODEL = "deepseek-v4-flash"


class AnalysisError(RuntimeError):
    """The analysis could not produce a result for the requested stage."""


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


RunPrompt = Callable[[str], str]
StageResult = TypeVar("StageResult", bound=BaseModel)
MARKDOWN_CODE_BLOCK = re.compile(
    r"^[ \t]*```([^`\r\n]*)[\r\n]+(.*?)^[ \t]*```[ \t]*\r?$", re.MULTILINE | re.DOTALL
)


def parse_agent_result(response: str, result_type: type[StageResult], stage: str) -> StageResult:
    response = response.strip()
    if not response.startswith("{"):
        blocks = [
            body for language, body in MARKDOWN_CODE_BLOCK.findall(response)
            if language.strip().lower() in {"", "json"}
        ]
        if len(blocks) > 1:
            raise AnalysisError(f"{stage} returned multiple candidate JSON blocks")
        if blocks:
            response = blocks[0]
    try:
        return result_type.model_validate_json(response)
    except ValidationError as exc:
        error = exc.errors(include_input=False, include_url=False)[0]
        path = ".".join(map(str, error["loc"])) or "response"
        raise AnalysisError(
            f"{stage} did not return the required JSON result ({path}: {error['type']})"
        ) from None


@contextmanager
def open_harness(
    options: HarnessOptions, workspace: Path, env: dict[str, str],
    describe_tool: Callable[[str, object], str | None],
) -> Iterator[RunPrompt]:
    try:
        from deepseek_harness import DeepSeekHarness
        from deepseek_harness.errors import HarnessError
    except ImportError:
        raise AnalysisError("Missing Daily DeepSeek Harness dependency") from None

    harness_home = options.harness_home.resolve()
    harness_home.mkdir(parents=True, exist_ok=True)
    env = {**env, **options.runtime_env}
    if sys.platform == "win32" and not os.getenv(HARNESS_NATIVE_CACHE):
        env[HARNESS_NATIVE_CACHE] = str(harness_home / "native-cache")
    if not os.getenv(HARNESS_PACKAGE_CACHE):
        env[HARNESS_PACKAGE_CACHE] = str(harness_home / "package-cache")

    harness = DeepSeekHarness(
        profile="sdk",
        dsh_home=str(harness_home),
        cwd=str(workspace),
        patches=tuple(str(path.resolve()) for path in options.patches),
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
            detail = describe_tool(data["name"], data.get("arguments"))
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
