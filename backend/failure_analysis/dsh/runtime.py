"""Standalone DeepSeek Harness (DSH) runtime for CI/Nightly failure analysis.

Completely isolated from ``daily_pipeline``:
- Harness home: ``<DATA_DIR>/ci_failure_analysis/harness``
- API key env var: ``CI_MODEL_API_KEY``
- MCP tool server: ``failure_analysis.dsh.mcp_tools`` via ``ci_dsh.patch.yml``
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import stat
import sys
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from infrastructure.core.config import settings
from infrastructure.core.security import decrypt_api_key
from infrastructure.storage.analysis_workspaces import analysis_workspace

logger = logging.getLogger(__name__)

HARNESS_NATIVE_CACHE = "NARB_NATIVE_CACHE_DIR"
HARNESS_PACKAGE_CACHE = "PKG_NATIVE_CACHE_PATH"
REQUEST_TIMEOUT_SECONDS = 60
DSH_DIR = Path(__file__).resolve().parent
CI_DSH_PATCH_FILE = DSH_DIR / "ci_dsh.patch.yml"
CI_SKILLS_DIR = DSH_DIR / "skills"
CI_REGRESSION_SKILL = "locate-nightly-regression"


class CIHarnessError(RuntimeError):
    """Raised when a CI/Nightly DSH session cannot start or complete."""


@dataclass(frozen=True)
class CIAnalysisContext:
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
    failure_attempt: int | None = None
    success_attempt: int | None = None
    # Local receipts only. Do not serialize them into the prompt, trace or the next session.
    receipts: list[dict[str, Any]] = field(default_factory=list, repr=False, compare=False)

    def to_json(self) -> str:
        return json.dumps(
            {
                "repository": self.repository,
                "failure_run_id": self.failure_run_id,
                "failure_job_id": self.failure_job_id,
                "failure_url": self.failure_url,
                "success_run_id": self.success_run_id,
                "success_job_id": self.success_job_id,
                "success_url": self.success_url,
                "case_name": self.case_name,
                "branch": self.branch,
                "hardware": self.hardware,
                "failure_attempt": self.failure_attempt,
                "success_attempt": self.success_attempt,
            },
            ensure_ascii=False,
        )


@dataclass(frozen=True)
class CIHarnessOptions:
    harness_home: Path
    provider: str
    model: str
    patches: tuple[Path, ...] = ()
    runtime_env: dict[str, str] = field(default_factory=dict, repr=False)
    event_trace: Callable[[dict[str, Any]], None] | None = field(default=None, repr=False)


def _ci_harness_home() -> Path:
    root = Path(settings.DATA_DIR)
    if not root.is_absolute():
        root = Path.cwd() / root
    home = root.resolve() / "ci_failure_analysis" / "harness"
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == "posix":
        directory = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if stat.S_IMODE(os.fstat(directory).st_mode) != 0o700:
                os.fchmod(directory, 0o700)
        finally:
            os.close(directory)
    return home


def _backend_import_root() -> str:
    # backend/failure_analysis/dsh/runtime.py -> backend/
    backend_dir = DSH_DIR.parent.parent.resolve()
    repo_root = backend_dir.parent.resolve()
    return os.pathsep.join([str(repo_root), str(backend_dir)])


def _describe_ci_tool(name: str, arguments: Any) -> str:
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except ValueError:
            arguments = {}
    args = arguments if isinstance(arguments, dict) else {}
    if name == "skill":
        return "读取 Nightly 回归归因规则"
    if name.endswith("get_ci_job_context"):
        return "成功基线 Job" if args.get("target") == "success" else "失败 Job"
    if name.endswith("search_ci_job_log"):
        target = "成功基线日志" if args.get("target") == "success" else "失败日志"
        query = str(args.get("query") or "").strip()
        if query:
            return f"{target} · 关键词 {query[:60]}"
        if args.get("from_end"):
            return f"{target} · 末尾日志"
        return target
    if name.endswith("get_nightly_case_config"):
        return "查询 Nightly 用例配置"
    if name.endswith("list_ci_run_jobs"):
        return "成功基线同轮次 Job" if args.get("target") == "success" else "失败运行同轮次 Job"
    if name.endswith("list_ci_run_artifacts"):
        target = "成功基线 Artifact" if args.get("target") == "success" else "失败运行 Artifact"
        nf = str(args.get("name_filter") or "").strip()
        return f"{target} · 过滤 {nf[:50]}" if nf else target
    if name.endswith("read_ci_artifact"):
        fp = str(args.get("file_path") or "").strip()
        query = str(args.get("query") or "").strip()
        aid = args.get("artifact_id")
        if fp:
            short_fp = fp.split("/")[-1][:50]
            return f"读取 {short_fp} · 关键词 {query[:40]}" if query else f"读取 {short_fp}"
        return f"查看 Artifact #{aid} 文件列表" if aid else "查看 Artifact 文件列表"
    if name.endswith("read_ci_repository"):
        op_labels = {
            "compare": "比较提交差异",
            "commit": "读取提交详情",
            "associated_prs": "查询关联 PR",
            "pr_files": "查看 PR 变更文件",
            "file": "读取仓库文件",
        }
        op = str(args.get("operation") or "")
        label = op_labels.get(op, op or "查阅仓库")
        path = str(args.get("path") or "").strip()
        ref = str(args.get("ref") or "").strip()
        extra = path or (ref[:12] if ref else "")
        if op == "compare":
            extra += f" · 起始页 {args.get('page') or 1} · 偏移 {args.get('offset') or 0}"
        return f"{label} · {extra}" if extra else label
    return ""


def _run_dsh_session_sync(
    dsh_config: dict[str, Any],
    prompt: str,
    system_prompt: str,
    context: Any,
    workspace: Path | None,
    on_event: Callable[[dict[str, Any]], None] | None,
    cancel_event: threading.Event | None,
    patch_file: Path | None = None,
) -> tuple[str, int]:
    try:
        from deepseek_harness import DeepSeekHarness
        from deepseek_harness.errors import HarnessError
    except ImportError as exc:
        raise CIHarnessError("缺少 deepseek_harness 依赖，无法运行 CI DSH 分析") from exc

    encrypted_key = str(dsh_config.get("key") or "").strip()
    if not encrypted_key:
        raise CIHarnessError("请先在「CI 运行 → 配置 → 分析模型」中配置 API Key")

    provider = str(dsh_config.get("provider") or "ci-model").strip() or "ci-model"
    api = str(dsh_config.get("api") or "openai-completions").strip()
    base_url = str(dsh_config.get("baseURL") or "").strip()
    model = str(dsh_config.get("model") or "").strip()
    max_tokens = max(1, min(1048576, int(dsh_config.get("maxTokens") or 16384)))
    if not base_url or not model:
        raise CIHarnessError("请先在「CI 运行 → 配置 → 分析模型」中配置 API 地址和模型 ID")

    harness_home = _ci_harness_home()
    combined_prompt = (
        f"{system_prompt.strip()}\n\n---\n\n{prompt.strip()}"
        if system_prompt and system_prompt.strip()
        else prompt
    )

    events: list[dict[str, Any]] = []

    def emit(payload: dict[str, Any]) -> None:
        item = {"time": datetime.now(UTC).isoformat(), **payload}
        events.append(item)
        if on_event is not None:
            try:
                on_event(item)
            except Exception as exc:  # noqa: BLE001
                logger.debug("CI DSH on_event callback failed: %s", exc)

    with analysis_workspace(Path(settings.DATA_DIR), "ci-dsh-") as tmp_path:
        is_nightly = isinstance(context, CIAnalysisContext) and (patch_file is None or patch_file == CI_DSH_PATCH_FILE)
        evidence_file = tmp_path / "ci-evidence.jsonl"
        if is_nightly:
            context.receipts.clear()
            if not (CI_SKILLS_DIR / CI_REGRESSION_SKILL / "SKILL.md").is_file():
                raise CIHarnessError("缺少 Nightly 回归归因技能，无法启动分析")
            evidence_file.touch(mode=0o600)
        model_patch = tmp_path / "ci-model.yml"
        adapter = {
            "api": api,
            "baseURL": base_url,
            "apiKeyEnv": "CI_MODEL_API_KEY",
            "models": [{"id": model, "maxTokens": max_tokens}],
        }
        model_patch.write_text(
            json.dumps(
                [{"id": "llm-pi-ai", "config": {"providers": {provider: adapter}}}],
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

        env = dict(os.environ)
        if is_nightly:
            env["CI_DSH_SKILLS_DIR"] = str(CI_SKILLS_DIR)
            env["CI_DSH_EVIDENCE_FILE"] = str(evidence_file)
        env.update(
            {
                "CI_MODEL_API_KEY": decrypt_api_key(encrypted_key),
                "CI_DSH_TOOL_PYTHON": sys.executable,
                "CI_DSH_TOOL_PYTHONPATH": _backend_import_root(),
                "CI_DSH_CONTEXT_JSON": context.to_json(),
                "DATABASE_URL": settings.DATABASE_URL,
                "JWT_SECRET": settings.JWT_SECRET,
                "KUBECONFIG_ENCRYPTION_KEY": settings.KUBECONFIG_ENCRYPTION_KEY or "",
            }
        )
        if sys.platform == "win32" and not env.get(HARNESS_NATIVE_CACHE):
            env[HARNESS_NATIVE_CACHE] = str(harness_home / "native-cache")
        if not env.get(HARNESS_PACKAGE_CACHE):
            env[HARNESS_PACKAGE_CACHE] = str(harness_home / "package-cache")

        cwd = workspace.resolve() if workspace and workspace.exists() else (tmp_path / "work")
        cwd.mkdir(parents=True, exist_ok=True)

        harness = DeepSeekHarness(
            profile="sdk",
            dsh_home=str(harness_home),
            cwd=str(cwd),
            patches=(
                str((patch_file or CI_DSH_PATCH_FILE).resolve()),
                str(model_patch.resolve()),
            ),
            provider=provider,
            model=model,
            env=env,
            request_timeout_seconds=REQUEST_TIMEOUT_SECONDS,
        )

        def on_notification(notification: Any) -> None:
            if getattr(notification, "method", None) != "session.event":
                return
            event = (getattr(notification, "payload", None) or {}).get("event", {})
            kind = event.get("type")
            data = event.get("data") or {}
            if kind in {"turn/start", "step/start", "step/end", "turn/end"}:
                entry: dict[str, Any] = {"kind": kind}
                if data.get("turn") is not None:
                    entry["turn"] = data.get("turn")
                if data.get("step") is not None:
                    entry["step"] = data.get("step")
                emit(entry)
            elif kind == "llm/retry":
                failure = data.get("failure")
                reason = failure.get("code") if isinstance(failure, dict) else None
                entry = {
                    "kind": kind,
                    "step": data.get("step"),
                    "retry": data.get("retry"),
                    "maxRetries": data.get("maxRetries"),
                }
                if reason == "TRANSPORT":
                    entry["detail"] = "模型连接异常，正在重试"
                emit(entry)
            elif kind == "tool/call":
                tool_name = str(data.get("name") or "")
                detail = _describe_ci_tool(tool_name, data.get("arguments"))
                entry = {
                    "kind": kind,
                    "tool": tool_name,
                    "callId": data.get("callId"),
                }
                if detail:
                    entry["detail"] = detail
                emit(entry)
            elif kind == "tool/result":
                msg = data.get("message") or {}
                emit(
                    {
                        "kind": kind,
                        "callId": msg.get("toolCallId"),
                        "failed": bool(msg.get("isError")),
                    }
                )

        done_event = threading.Event()
        if cancel_event is not None:
            def _watch_cancel() -> None:
                while not done_event.is_set():
                    if cancel_event.wait(0.5):
                        if not done_event.is_set():
                            try:
                                harness.close()
                            except Exception:  # noqa: BLE001
                                pass
                        return

            threading.Thread(target=_watch_cancel, daemon=True, name="ci-dsh-cancel").start()

        try:
            if cancel_event is not None and cancel_event.is_set():
                raise CIHarnessError("分析已被用户取消")
            emit({"kind": "stage", "detail": "正在启动 CI 只读分析会话"})
            try:
                session = harness.start_session()
                permission = session.run("/permission read-only")
            except (OSError, HarnessError) as exc:
                if cancel_event is not None and cancel_event.is_set():
                    raise CIHarnessError("分析已被用户取消") from exc
                logger.warning(
                    "CI DSH failed to start read-only session (job_id=%s): %s: %s",
                    context.failure_job_id,
                    type(exc).__name__,
                    str(exc)[:400],
                )
                raise CIHarnessError("CI DSH 无法启动只读分析会话") from exc
            if permission.finish_reason != "completed":
                raise CIHarnessError("CI DSH 无法切换至只读权限模式")
            emit({"kind": "stage", "detail": "分析会话已就绪，开始模型分析"})
            try:
                result = session.run(combined_prompt, on_notification=on_notification)
            except (OSError, HarnessError) as exc:
                if cancel_event is not None and cancel_event.is_set():
                    raise CIHarnessError("分析已被用户取消") from exc
                logger.warning(
                    "CI DSH analysis session interrupted (job_id=%s): %s: %s",
                    context.failure_job_id,
                    type(exc).__name__,
                    str(exc)[:400],
                )
                raise CIHarnessError("CI DSH 执行失败分析中断") from exc
            if cancel_event is not None and cancel_event.is_set():
                raise CIHarnessError("分析已被用户取消")
            if result.finish_reason != "completed":
                raise CIHarnessError(f"CI DSH 未正常完成分析 ({result.finish_reason})")
            content = result.final_response
        finally:
            done_event.set()
            try:
                harness.close()
            except Exception:  # noqa: BLE001
                pass
        if is_nightly:
            try:
                with evidence_file.open(encoding="utf-8") as receipts:
                    for line in receipts:
                        record = json.loads(line)
                        if isinstance(record, dict):
                            context.receipts.append(record)
            except (OSError, ValueError):
                context.receipts.clear()
                logger.warning("CI evidence receipts unavailable; withholding PR attribution")

    step_count = sum(1 for item in events if item.get("kind") == "step/start")
    return content, max(1, step_count)


async def run_ci_dsh_session(
    dsh_config: dict[str, Any],
    *,
    prompt: str,
    system_prompt: str = "",
    context: Any | None = None,
    workspace: Path | None = None,
    on_event: Callable[[dict[str, Any]], None] | None = None,
    cancel_event: threading.Event | None = None,
    patch_file: Path | None = None,
) -> tuple[str, int]:
    """Run one standalone CI/Nightly DSH session off the asyncio event loop."""
    return await asyncio.to_thread(
        _run_dsh_session_sync,
        dsh_config,
        prompt,
        system_prompt,
        context or CIAnalysisContext(),
        workspace,
        on_event,
        cancel_event,
        patch_file,
    )
