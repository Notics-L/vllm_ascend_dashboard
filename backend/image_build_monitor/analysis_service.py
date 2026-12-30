"""镜像构建监控的异步 AI 失败分析服务。

用户点击「AI 分析」后，接口只负责任务落库并立即返回；后台任务通过只读
DSH Agent 工具读取 GitHub Actions 的失败 Job 日志、步骤与提交差异，生成
结构化定位结论，前端轮询分析状态即可。
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import threading
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import (
    ImageBuildMonitorTarget,
    ImageBuildRunAnalysis,
    ReleaseBuildRun,
    ReleaseWorkflow,
)
from services.ci_agent_config import resolve_ci_agent_runtime_config, run_ci_dsh_analysis

logger = logging.getLogger(__name__)

IMAGE_BUILD_DSH_PATCH_FILE = Path(__file__).resolve().parent / "dsh_patch.yml"
BACKGROUND_TASKS: set[asyncio.Task[Any]] = set()
_ANALYSIS_SEMAPHORE: asyncio.Semaphore | None = None
ACTIVE_STATUSES = {"pending", "analyzing"}
STALE_AFTER = timedelta(minutes=30)
ANALYSIS_TIMEOUT = timedelta(minutes=25)

JsonCategory = Literal[
    "code",
    "dependency",
    "workflow",
    "environment",
    "infrastructure",
    "unclassified",
]

MARKDOWN_CODE_BLOCK_RE = re.compile(
    r"^[ \t]*```([^`\r\n]*)[\r\n]+(.*?)^[ \t]*```[ \t]*\r?$",
    re.MULTILINE | re.DOTALL,
)


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _iso(value: datetime | None) -> str | None:
    dt = _as_utc(value)
    return dt.isoformat() if dt else None


def _is_stale(row: ImageBuildRunAnalysis) -> bool:
    updated = _as_utc(row.updated_at)
    if updated is None:
        return True
    return datetime.now(UTC) - updated > STALE_AFTER


async def recover_stale_image_build_analyses(
    db: AsyncSession | None = None,
) -> int:
    """把执行进程已退出或超时的 AI 分析记录落为失败，解除永久 analyzing。"""
    now = datetime.now(UTC)
    cutoff = now - STALE_AFTER

    async def _recover(session: AsyncSession) -> int:
        rows = (
            await session.execute(
                select(ImageBuildRunAnalysis).where(
                    ImageBuildRunAnalysis.status.in_(list(ACTIVE_STATUSES))
                )
            )
        ).scalars().all()
        recovered = 0
        for row in rows:
            updated = _as_utc(row.updated_at) or _as_utc(row.created_at)
            if updated is not None and updated >= cutoff:
                continue
            row.status = "failed"
            row.error = (
                f"AI 分析超过 {int(STALE_AFTER.total_seconds() // 60)} 分钟无进度，"
                "执行进程可能已退出，已自动终止"
            )
            row.result = None
            row.run_token = None
            row.updated_at = now
            recovered += 1
        if recovered:
            await session.commit()
            logger.warning("Recovered %d stale image build AI analysis record(s)", recovered)
        return recovered

    if db is not None:
        return await _recover(db)
    async with SessionLocal() as session:
        return await _recover(session)


def _semaphore() -> asyncio.Semaphore:
    global _ANALYSIS_SEMAPHORE
    if _ANALYSIS_SEMAPHORE is None:
        _ANALYSIS_SEMAPHORE = asyncio.Semaphore(2)
    return _ANALYSIS_SEMAPHORE


class ImageBuildAnalysisContext(BaseModel):
    """传给 DSH MCP 只读工具的最小上下文。"""

    repository: str = ""
    run_id: int | None = None
    attempt: int = 1
    workflow_name: str = ""
    branch: str = ""
    head_sha: str = ""
    run_url: str = ""
    previous_success_sha: str = ""

    def to_json(self) -> str:
        return self.model_dump_json()


class ImageBuildAnalysisResult(BaseModel):
    model_config = ConfigDict(extra="ignore")

    headline: str = ""
    root_cause: str = ""
    category: JsonCategory = "unclassified"
    failed_job: str = ""
    failed_step: str = ""
    error_signal: str = ""
    evidence: list[str] = Field(default_factory=list)
    suggestions: list[str] = Field(default_factory=list)
    confidence: Literal["high", "medium", "low"] = "medium"


def _extract_json_candidate(raw: str) -> str | None:
    text = (raw or "").strip()
    if text.startswith("{") and text.endswith("}"):
        return text
    blocks = [
        body.strip()
        for lang, body in MARKDOWN_CODE_BLOCK_RE.findall(text)
        if lang.strip().lower() in {"", "json"} and body.strip().startswith("{")
    ]
    if blocks:
        return blocks[-1]
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        return text[start : end + 1]
    return None


def _normalize_result(parsed: ImageBuildAnalysisResult) -> ImageBuildAnalysisResult:
    if not parsed.headline.strip() and parsed.root_cause.strip():
        first = re.split(r"[。\n]", parsed.root_cause.strip(), maxsplit=1)[0].strip()
        parsed.headline = first[:80]
    if not parsed.root_cause.strip() and parsed.headline.strip():
        parsed.root_cause = parsed.headline.strip()
    parsed.evidence = [str(item).strip() for item in parsed.evidence if str(item).strip()][:8]
    parsed.suggestions = [
        str(item).strip() for item in parsed.suggestions if str(item).strip()
    ][:5]
    if parsed.confidence not in {"high", "medium", "low"}:
        parsed.confidence = "medium"
    return parsed


def parse_image_build_output(raw: str) -> tuple[ImageBuildAnalysisResult, bool]:
    """解析 Agent 输出；无法解析时保留原始文本，避免用户看不到任何结论。"""
    cleaned = re.sub(r"<think>.*?</think>", "", raw or "", flags=re.DOTALL).strip()
    candidate = _extract_json_candidate(cleaned)
    if candidate:
        try:
            parsed = _normalize_result(
                ImageBuildAnalysisResult.model_validate_json(candidate)
            )
            if parsed.headline.strip() or parsed.root_cause.strip():
                return parsed, True
        except (ValidationError, ValueError):
            try:
                obj = json.loads(candidate)
                if isinstance(obj, dict):
                    parsed = _normalize_result(ImageBuildAnalysisResult.model_validate(obj))
                    if parsed.headline.strip() or parsed.root_cause.strip():
                        return parsed, True
            except Exception:  # noqa: BLE001
                pass
    fallback = ImageBuildAnalysisResult(
        headline="分析完成（模型未按结构化 JSON 返回）",
        root_cause=cleaned[:4000] if cleaned else "模型未返回有效分析内容",
        category="unclassified",
        confidence="low",
        suggestions=[],
    )
    return _normalize_result(fallback), False


def build_analysis_prompt(context: ImageBuildAnalysisContext) -> str:
    schema = ImageBuildAnalysisResult.model_json_schema()
    task_data = {
        "repository": context.repository,
        "run_id": context.run_id,
        "attempt": context.attempt,
        "workflow_name": context.workflow_name,
        "branch": context.branch or None,
        "head_sha": context.head_sha or None,
        "run_url": context.run_url,
        "previous_success_sha": context.previous_success_sha or None,
    }
    return (
        "请分析下面这次 Workflow 执行失败，定位直接原因、失败 Job/步骤和最可能引入问题的改动，"
        "并用简体中文给出结构化结论。\n\n"
        "调查步骤要求：\n"
        "1. 先调用 `get_build_run_context` 查看本次运行/尝试的结论、失败 Job 列表、"
        "每个失败 Job 的失败步骤与当前 head_sha。\n"
        "2. 对每个失败 Job 调用 `search_build_job_log(job_id=..., from_end=True, limit=80)` "
        "查看日志尾部报错；必要时用关键词（如 `Error`、`Exception`、`FAILED`、`docker`、"
        "`npm ERR`、`No space left`、`timeout`、`permission denied`）继续检索上下文。\n"
        "3. 在怀疑 workflow 配置、构建脚本、依赖或代码回归时，先调用 `list_build_run_jobs` "
        "确认失败是否集中在同一阶段/同一 Job；如存在 `previous_success_sha`，调用 "
        "`read_build_repository(operation=\"compare\", base=previous_success_sha, ref=head_sha)` "
        "查看提交差异，并通过 `associated_prs` / `pr_files` / `file` 核对相关改动。"
        "不要编造未查到的日志、文件、PR 或提交。\n"
        "4. 证据不足时，在 `root_cause` 中明确说明缺什么证据，`confidence` 填 `low`。\n\n"
        "输出字段要求：\n"
        "- `headline`：一句不超过 40 字的直接结论；\n"
        "- `root_cause`：2~4 句说明哪里坏了、为什么坏，引用具体报错/步骤/文件；\n"
        "- `category`：从 `code`（代码问题）、`dependency`（依赖/版本问题）、`workflow`"
        "（GitHub Actions 编排/脚本问题）、`environment`（Runner/容器/网络/磁盘/NPU 环境问题）、"
        "`infrastructure`（GitHub/基础设施或外部服务问题）、`unclassified`（证据不足）中选择；\n"
        "- `failed_job` / `failed_step`：首个关键失败 Job 名称与失败步骤名称；\n"
        "- `error_signal`：最关键的 1 条报错，不超过 120 字；\n"
        "- `evidence`：2~6 条证据，每条不超过 100 字，注明来自哪个 Job 日志或代码差异；\n"
        "- `suggestions`：1~3 条可执行的处理建议，每条不超过 100 字，避免空泛套话；\n"
        "- `confidence`：`high` / `medium` / `low`。\n\n"
        "只返回一个符合下方 JSON Schema 的 JSON 对象（可用 ```json 代码块包裹），不要输出额外说明。\n\n"
        f"任务数据：\n```json\n{json.dumps(task_data, ensure_ascii=False, indent=2)}\n```\n\n"
        f"输出 Schema：\n```json\n{json.dumps(schema, ensure_ascii=False)}\n```"
    )


def serialize_analysis(row: ImageBuildRunAnalysis) -> dict[str, Any]:
    return {
        "id": row.id,
        "target_id": row.target_id,
        "github_run_id": row.github_run_id,
        "run_attempt": int(row.run_attempt or 1),
        "status": row.status,
        "result": row.result,
        "error": row.error,
        "provider": row.provider,
        "model": row.model,
        "triggered_by": row.triggered_by,
        "created_at": _iso(row.created_at),
        "updated_at": _iso(row.updated_at),
    }


async def load_analysis_map(
    db: AsyncSession,
    target_id: int,
    *,
    github_run_ids: list[int] | None = None,
) -> dict[tuple[int, int], dict[str, Any]]:
    """按 (github_run_id, attempt) 批量读取某个目标的 AI 分析结果。"""
    conditions = [ImageBuildRunAnalysis.target_id == target_id]
    if github_run_ids is not None:
        if not github_run_ids:
            return {}
        conditions.append(ImageBuildRunAnalysis.github_run_id.in_(github_run_ids))
    rows = (
        await db.execute(select(ImageBuildRunAnalysis).where(*conditions))
    ).scalars().all()
    return {
        (int(row.github_run_id), int(row.run_attempt or 1)): serialize_analysis(row)
        for row in rows
    }


class ImageBuildRunAnalysisService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_analysis(
        self,
        target_id: int,
        github_run_id: int,
        run_attempt: int,
    ) -> dict[str, Any] | None:
        target = await self.db.get(ImageBuildMonitorTarget, target_id)
        if not target:
            raise LookupError("监控目标不存在")
        row = (
            await self.db.execute(
                select(ImageBuildRunAnalysis).where(
                    ImageBuildRunAnalysis.target_id == target_id,
                    ImageBuildRunAnalysis.github_run_id == github_run_id,
                    ImageBuildRunAnalysis.run_attempt == run_attempt,
                )
            )
        ).scalar_one_or_none()
        return serialize_analysis(row) if row else None

    async def start_analysis(
        self,
        target_id: int,
        github_run_id: int,
        run_attempt: int,
        *,
        user: str,
        force: bool = False,
    ) -> dict[str, Any]:
        if run_attempt < 1:
            raise ValueError("尝试次数必须大于等于 1")
        target = await self.db.get(ImageBuildMonitorTarget, target_id)
        if not target:
            raise LookupError("监控目标不存在")
        wf = await self.db.get(ReleaseWorkflow, target.release_workflow_id)
        if not wf:
            raise LookupError("监控目标的 Workflow 不存在")
        row = (
            await self.db.execute(
                select(ImageBuildRunAnalysis).where(
                    ImageBuildRunAnalysis.target_id == target_id,
                    ImageBuildRunAnalysis.github_run_id == github_run_id,
                    ImageBuildRunAnalysis.run_attempt == run_attempt,
                )
            )
        ).scalar_one_or_none()

        if row:
            if row.status in ACTIVE_STATUSES and not _is_stale(row):
                return serialize_analysis(row)
            if row.status == "completed" and not force:
                return serialize_analysis(row)

        if row is None:
            row = ImageBuildRunAnalysis(
                target_id=target_id,
                release_workflow_id=wf.id,
                github_run_id=github_run_id,
                run_attempt=run_attempt,
                status="pending",
                triggered_by=user,
                run_token=uuid.uuid4().hex,
            )
            self.db.add(row)
        else:
            row.status = "pending"
            row.result = None
            row.raw_output = None
            row.error = None
            row.provider = None
            row.model = None
            row.triggered_by = user
            row.run_token = uuid.uuid4().hex
            row.updated_at = datetime.now(UTC)
        await self.db.commit()
        await self.db.refresh(row)

        task = asyncio.create_task(_run_analysis(row.id, row.run_token))
        BACKGROUND_TASKS.add(task)
        task.add_done_callback(BACKGROUND_TASKS.discard)
        logger.info(
            "Queued image build AI analysis id=%s run=%s attempt=%s user=%s",
            row.id,
            github_run_id,
            run_attempt,
            user,
        )
        return serialize_analysis(row)


async def _mark_failed(db: AsyncSession, row: ImageBuildRunAnalysis, error: str) -> None:
    row.status = "failed"
    row.error = error[:2000]
    row.result = None
    row.run_token = None
    await db.commit()


async def _run_analysis(analysis_id: int, run_token: str | None = None) -> None:
    """后台执行一次分析，不在请求生命周期内等待 Agent 完成。"""
    async with _semaphore():
        context_payload: ImageBuildAnalysisContext | None = None
        dsh_config: dict[str, Any] | None = None
        provider = ""
        model = ""
        try:
            async with SessionLocal() as db:
                row = await db.get(ImageBuildRunAnalysis, analysis_id)
                if not row or row.status not in ACTIVE_STATUSES:
                    return
                if run_token is not None and row.run_token != run_token:
                    return
                row.status = "analyzing"
                row.error = None
                row.result = None
                row.updated_at = datetime.now(UTC)
                await db.commit()
                target = await db.get(ImageBuildMonitorTarget, row.target_id)
                wf = await db.get(ReleaseWorkflow, row.release_workflow_id)
                if not target or not wf:
                    await _mark_failed(db, row, "监控目标或 Workflow 不存在，无法分析")
                    return
                try:
                    _, dsh_config = await resolve_ci_agent_runtime_config(db)
                except Exception as exc:  # noqa: BLE001
                    await _mark_failed(db, row, str(exc))
                    return
                provider = str(dsh_config.get("provider") or "")
                model = str(dsh_config.get("model") or "")

                run = (
                    await db.execute(
                        select(ReleaseBuildRun).where(
                            ReleaseBuildRun.workflow_id == wf.id,
                            ReleaseBuildRun.github_run_id == row.github_run_id,
                        )
                    )
                ).scalar_one_or_none()
                previous = None
                if run:
                    prev_stmt = select(ReleaseBuildRun).where(
                        ReleaseBuildRun.workflow_id == wf.id,
                        ReleaseBuildRun.status == "success",
                        ReleaseBuildRun.github_run_id != run.github_run_id,
                    )
                    if run.created_at_remote:
                        prev_stmt = prev_stmt.where(
                            ReleaseBuildRun.created_at_remote < run.created_at_remote
                        )
                    previous = (
                        await db.execute(
                            prev_stmt.order_by(ReleaseBuildRun.created_at_remote.desc()).limit(1)
                        )
                    ).scalar_one_or_none()

                context_payload = ImageBuildAnalysisContext(
                    repository=f"{wf.repo_owner}/{wf.repo_name}",
                    run_id=row.github_run_id,
                    attempt=int(row.run_attempt or 1),
                    workflow_name=wf.workflow_name,
                    branch=(run.branch if run else "") or "",
                    head_sha=(run.commit_sha if run else "") or "",
                    run_url=(
                        f"https://github.com/{wf.repo_owner}/{wf.repo_name}"
                        f"/actions/runs/{row.github_run_id}/attempts/{int(row.run_attempt or 1)}"
                    ),
                    previous_success_sha=(previous.commit_sha if previous else "") or "",
                )

            assert context_payload is not None and dsh_config is not None
            cancel_event = threading.Event()
            try:
                content, _steps = await asyncio.wait_for(
                    run_ci_dsh_analysis(
                        dsh_config,
                        prompt=build_analysis_prompt(context_payload),
                        context=context_payload,
                        cancel_event=cancel_event,
                        patch_file=IMAGE_BUILD_DSH_PATCH_FILE,
                    ),
                    timeout=ANALYSIS_TIMEOUT.total_seconds(),
                )
            except TimeoutError as exc:
                cancel_event.set()
                raise TimeoutError(
                    f"AI 分析超过 {int(ANALYSIS_TIMEOUT.total_seconds() // 60)} 分钟未完成，已自动终止"
                ) from exc
            parsed, structured = parse_image_build_output(content)
            result_payload = parsed.model_dump()
            result_payload["structured"] = structured

            async with SessionLocal() as db:
                row = await db.get(ImageBuildRunAnalysis, analysis_id)
                if not row or (run_token is not None and row.run_token != run_token):
                    return
                row.status = "completed"
                row.result = result_payload
                row.raw_output = (content or "")[:200000]
                row.error = None
                row.provider = provider or None
                row.model = model or None
                row.run_token = None
                row.updated_at = datetime.now(UTC)
                await db.commit()
            logger.info("Image build AI analysis completed id=%s", analysis_id)
        except Exception as exc:  # noqa: BLE001
            logger.exception("Image build AI analysis failed id=%s: %s", analysis_id, exc)
            try:
                async with SessionLocal() as db:
                    row = await db.get(ImageBuildRunAnalysis, analysis_id)
                    if row and (run_token is None or row.run_token == run_token):
                        row.status = "failed"
                        row.error = str(exc)[:2000]
                        row.result = None
                        row.run_token = None
                        row.updated_at = datetime.now(UTC)
                        await db.commit()
            except Exception:  # noqa: BLE001
                logger.exception("Failed to persist image build AI analysis error id=%s", analysis_id)
