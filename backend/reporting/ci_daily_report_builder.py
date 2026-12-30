"""CI 每日综合报错报告数据聚合服务。

核心目标：让流水线全绿。报告聚焦「失败详情」——哪些用例 / 模型失败了、
失败原因是什么、原始报错线索行、AI 定界类别、处理状态；多个失败全部统计。
若窗口内没有任何失败，则直接标记「全绿」。全量运行 / 耗时等综合信息作为
次级信息弱化展示。

聚合指定时间窗口（默认：昨日 20:00 ~ 当日 09:00，北京时间）内的：
- Workflow 运行（CIResult）
- Job（CIJob，含失败运行的全部 jobs 用于上下文）
- 失败记录物化表（DailyFailureRecord：分支/硬件/模型/用例/分类/处理状态）
- AI 失败分析（JobFailureAnalysis：定界类别/根因摘要/改进措施/报错线索行）
- 用例执行（TestRun + TestCase，用于失败用例级明细）

所有对外字段均为 JSON 可序列化类型，前端展示与 PDF / Excel 导出共用。
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import and_, false, func, literal, or_, select
from sqlalchemy import case as sa_case
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from failure_analysis.pr_links import PR_URL, confirmed_pr_url, github_pr_url, reported_attribution
from infrastructure.core.config import settings
from infrastructure.core.github_credentials import global_github_configured
from infrastructure.persistence.models import (
    CIAnalysisEvaluation,
    CIJob,
    CIResult,
    DailyFailureRecord,
    JobFailureAnalysis,
    ModelFoMaster,
    NightlyTestCase,
    TestRun,
)
from infrastructure.persistence.run_attempts import (
    extract_run_attempt,
    is_current_run_attempt,
    resolve_effective_jobs_by_run,
)

logger = logging.getLogger(__name__)

SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")

# Default window boundaries in Beijing time (start=previous day, end=current day).
DEFAULT_WINDOW_START_HOUR = 20
DEFAULT_WINDOW_END_HOUR = 9

# "Original error clue line" length cap.
ERROR_LINE_MAX_LEN = 500
# Top-N slowest failed jobs.
SLOW_TOP_N = 10
# Daily trend lookback (days before the window end date).
TREND_LOOKBACK_DAYS = 14
# 同一测试在此时长内再次运行，视为对上一次运行的「重跑」。
RERUN_WINDOW = timedelta(hours=12)

# Conclusions that count as "failed".
FAILED_CONCLUSIONS = {"failure", "cancelled", "timed_out", "startup_failure"}
PASSED_RESULTS = {"pass", "passed", "success", "succeeded", "ok"}
SKIPPED_RESULTS = {"skip", "skipped"}
FAILED_RESULTS = {"fail", "failed", "error", "failure"}

# Problem-category label normalization & palette (standard 6 CI categories).
CATEGORY_ALIASES: dict[str, str] = {
    "code": "代码问题",
    "开发代码": "代码问题",
    "代码问题": "代码问题",
    "version_compatibility": "版本配套问题",
    "版本配套问题": "版本配套问题",
    "environment": "环境问题",
    "基础设施": "环境问题",
    "环境问题": "环境问题",
    "test_case": "用例问题",
    "测试用例": "用例问题",
    "用例问题": "用例问题",
    "workflow_execution": "workflow执行问题",
    "workflow执行问题": "workflow执行问题",
    "unclassified": "未能分类",
    "insufficient_evidence": "未能分类",
    "其他": "未能分类",
    "未能分类": "未能分类",
}

CATEGORY_COLORS = {
    "代码问题": "#1677ff",
    "版本配套问题": "#722ed1",
    "环境问题": "#fa8c16",
    "用例问题": "#13c2c2",
    "workflow执行问题": "#eb2f96",
    "未能分类": "#8c8c8c",
    "未分类": "#94a3b8",
    "待分析": "#94a3b8",
}

_WORKFLOW_INFRA_JOB_KEYWORDS = (
    "build",
    "parse",
    "setup",
    "merge",
    "export",
    "generate",
    "remove",
    "clear",
)


def _is_infra_job_name(job_name: str | None) -> bool:
    lowered = str(job_name or "").lower()
    return any(keyword in lowered for keyword in _WORKFLOW_INFRA_JOB_KEYWORDS)


def _parse_json_obj(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except ValueError:
            return {}
    return {}


def _run_display_title(run: CIResult) -> str:
    payload = _parse_json_obj(run.data)
    name = payload.get("name") or payload.get("display_title")
    return str(name) if name else (run.workflow_name or "")


def _classify_run_category(run: CIResult) -> str:
    display_name = _run_display_title(run)
    lowered = display_name.lower()
    if "(pr)" in lowered or (run.event or "").lower() == "pull_request":
        return "PR"
    if "(daily)" in lowered or "schedule daily" in lowered:
        return "Daily"
    if display_name.startswith("Image") or "image build" in lowered:
        return "Image"
    if display_name.startswith("Nightly-"):
        return "scheduled"
    if display_name.startswith("Weekly"):
        return "Weekly"
    if "build" in lowered:
        return "Image"
    return "其他"


def _extract_pr_number(url: str | None) -> int | None:
    match = PR_URL.fullmatch(url) if url else None
    return int(match[2]) if match else None


def parse_branch_filters(branch: str | None) -> tuple[str, ...]:
    """Parse single or comma-separated branch filter(s).

    Empty strings or any token equal to ``"all"`` (case-insensitive) mean no
    branch restriction and return an empty tuple.
    """
    if not branch:
        return ()
    seen: set[str] = set()
    result: list[str] = []
    for raw in branch.split(","):
        cleaned = raw.strip()
        if not cleaned:
            continue
        lowered = cleaned.lower()
        if lowered == "all":
            return ()
        if lowered not in seen:
            seen.add(lowered)
            result.append(cleaned)
    return tuple(result)


def is_report_all_green(
    failures_data: list[dict[str, Any]],
    summary: dict[str, Any],
    case_stats: dict[str, Any],
) -> bool:
    """Return True only when runs/cases passed with zero workflow or case failures."""
    if failures_data:
        return False
    if int(summary.get("failed_runs") or 0) > 0:
        return False
    if int(case_stats.get("failed") or 0) > 0:
        return False
    return int(summary.get("passed_runs") or 0) > 0 or int(case_stats.get("passed") or 0) > 0


@dataclass(frozen=True)
class ReportRequest:
    """Resolved report request: explicit window in UTC + optional filters.

    branch: 过滤来源分支（DailyFailureRecord.source_branch / CIResult.branch），
             支持逗号分隔多选（如 ``main,releases/v0.34.0``）；传空或 ``"all"`` 表示不过滤。
    hardware: 过滤硬件。
    all_time: 为 True 时不限制起止时间窗口，聚合全部已保留记录。
    """

    start_utc: datetime
    end_utc: datetime
    hardware: str | None = None
    branch: str | None = None
    generated_at: datetime | None = None
    all_time: bool = False


# ---------------------------------------------------------------------------
# Window resolution & formatting
# ---------------------------------------------------------------------------

def _now_shanghai() -> datetime:
    return datetime.now(SHANGHAI_TZ)


def _to_utc(dt: datetime) -> datetime:
    """Normalize any datetime to a UTC naive datetime (DB stores UTC naive)."""
    if dt.tzinfo is None:
        return dt
    return dt.astimezone(UTC).replace(tzinfo=None)


def _within_window(ts: datetime | None, start_utc: datetime, end_utc: datetime) -> bool:
    """Return True when ``ts`` falls inside the [start, end) UTC window."""
    if ts is None:
        return False
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=UTC)
    ts_utc_naive = ts.astimezone(UTC).replace(tzinfo=None)
    return start_utc <= ts_utc_naive < end_utc


def compute_default_window() -> tuple[datetime, datetime]:
    """Default window: yesterday 20:00 -> today 09:00 (Beijing) as UTC."""
    now_s = _now_shanghai()
    today = now_s.date()
    window_start = datetime.combine(
        today - timedelta(days=1), time(hour=DEFAULT_WINDOW_START_HOUR), tzinfo=SHANGHAI_TZ
    )
    window_end = datetime.combine(today, time(hour=DEFAULT_WINDOW_END_HOUR), tzinfo=SHANGHAI_TZ)
    return _to_utc(window_start), _to_utc(window_end)


def parse_window(start: str | None, end: str | None) -> tuple[datetime, datetime]:
    """Parse explicit start/end (Beijing wall clock) into UTC datetimes.

    Accepts "YYYY-MM-DD HH:MM[:SS]" or "YYYY-MM-DD". If only one boundary is
    given, the other is derived using the default 20:00->09:00 (13h) window.
    """
    if not start and not end:
        return compute_default_window()

    span_hours = (24 - DEFAULT_WINDOW_START_HOUR) + DEFAULT_WINDOW_END_HOUR  # 13

    def _parse(value: str, *, is_start: bool) -> datetime:
        value = value.strip()
        fmts = ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d")
        parsed = None
        for fmt in fmts:
            try:
                parsed = datetime.strptime(value, fmt)
                break
            except ValueError:
                continue
        if parsed is None:
            raise ValueError(f"无法解析时间 {value!r}，请使用 'YYYY-MM-DD HH:MM'")
        if "%H" not in fmt:
            parsed = parsed.replace(hour=DEFAULT_WINDOW_START_HOUR if is_start else DEFAULT_WINDOW_END_HOUR)
        return parsed.replace(tzinfo=SHANGHAI_TZ)

    if start and end:
        return _to_utc(_parse(start, is_start=True)), _to_utc(_parse(end, is_start=False))
    if start:
        s = _parse(start, is_start=True)
        return _to_utc(s), _to_utc(s + timedelta(hours=span_hours))
    e = _parse(end, is_start=False)
    return _to_utc(e - timedelta(hours=span_hours)), _to_utc(e)


def format_beijing(value: datetime | None) -> str:
    if value is None:
        return ""
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d %H:%M:%S")


def format_beijing_date(value: datetime | None) -> str:
    if value is None:
        return ""
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")


def format_duration(seconds: float | int | None) -> str:
    if seconds is None or seconds < 0:
        return "-"
    total = int(round(seconds))
    if total < 60:
        return f"{total}s"
    minutes = total // 60
    secs = total % 60
    if minutes < 60:
        return f"{minutes}m{secs}s" if secs else f"{minutes}m"
    hours = minutes // 60
    minutes = minutes % 60
    return f"{hours}h{minutes}m"


# 结论值 → 中文显示（前端 / PDF / Excel 共用）
CONCLUSION_ZH = {
    "success": "成功",
    "failure": "失败",
    "cancelled": "已取消",
    "skipped": "已跳过",
    "timed_out": "超时",
    "startup_failure": "启动失败",
}


def format_conclusion_zh(conclusion: str | None) -> str:
    return CONCLUSION_ZH.get((conclusion or "").lower().strip(), conclusion or "未知")


def _classify_conclusion(conclusion: str | None) -> str:
    c = (conclusion or "").lower()
    if c in FAILED_CONCLUSIONS:
        return "failed"
    if c == "success":
        return "passed"
    if c == "skipped":
        return "skipped"
    if c in ("", "none"):
        return "unknown"
    return "other"


def _normalize_category_optional(category: str | None) -> str | None:
    """Map legacy or English AI category names onto the 6 standard Chinese CI categories."""
    c = (category or "").strip()
    if not c or c in ("未定界", "未分类", "待分析"):
        return None
    return CATEGORY_ALIASES.get(c) or CATEGORY_ALIASES.get(c.lower()) or c


def _normalize_category(category: str | None) -> str:
    """Normalize the actual problem category label for grouping/charts (fallback to 未分类)."""
    return _normalize_category_optional(category) or "未分类"


def _split_actual_categories(category: str | None) -> list[str]:
    """Split a comma-separated actual problem_category field into canonical unique category labels."""
    if not category:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for part in re.split(r"[,，;；]+", str(category)):
        norm = _normalize_category_optional(part)
        if norm and norm not in seen:
            seen.add(norm)
            out.append(norm)
    return out


# ---------------------------------------------------------------------------
# Error-line extraction (original error clue line from job log)
# ---------------------------------------------------------------------------

def _extract_error_line(log_text: str | None) -> str | None:
    """Return one compact, actionable error line from a GitHub Actions log.

    Reuses the scoring heuristics of the CI API's own log summarizer so the
    problem line matches what the user sees on the job detail page.
    """
    if not log_text:
        return None
    ansi_escape = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
    candidates: list[tuple[int, str]] = []
    for raw_line in log_text.splitlines():
        line = ansi_escape.sub("", raw_line).strip()
        lowered = line.lower()
        if not line or any(noise in lowered for noise in (
            'echo "::error::', "::error::upload failed", "process completed with exit code",
        )):
            continue
        # Skip source-code definition lines (not actual runtime log output)
        if re.match(r"^(\s*(def|class)\s|\w+\s*=\s*f?[\"']|\s*(import|from)\s)", line):
            continue
        score = 0
        if any(marker in lowered for marker in (
            "the following aisbench case failed",
            "performance verification failed",
            "accuracy verification failed",
        )):
            score = 10
        elif "traceback" in lowered:
            score = 5
        elif "assertionerror" in lowered or "exception" in lowered:
            score = 4
        elif "error:" in lowered or "[error]" in lowered:
            score = 3
        elif "failed:" in lowered:
            score = 2
        if score:
            candidates.append((score, line))
    if not candidates:
        return None
    best_score = max(item[0] for item in candidates)
    summary = [line for score, line in candidates if score == best_score][-1]
    if len(summary) > ERROR_LINE_MAX_LEN:
        summary = f"{summary[:ERROR_LINE_MAX_LEN - 3]}..."
    return summary


# Keyword-based auto-classification heuristics (fallback when problem_category is missing)
_INFRA_KEYWORDS = (
    "out of memory", "oomkilled", "segmentation fault", "core dumped",
    "fatal error", "fatal python error", "no space left", "disk quota",
    "connection reset", "connection refused", "timeout", "timed out",
    "npu driver", "driver error", "cann error", "runtime error: cuda",
    "hardware error", "device not found", "npu not available",
)
_TEST_KEYWORDS = (
    "aisbench case failed", "test case failed", "test failed",
    "accuracy verification failed", "performance verification failed",
    "result mismatch", "expected", "assertion", "tolerance",
    "case result", "validation failed", "check failed",
)
_CODE_KEYWORDS = (
    "assertionerror", "typeerror", "valueerror", "keyerror",
    "indexerror", "attributeerror", "importerror", "modulenotfounderror",
    "nameerror", "syntaxerror", "runtimeerror", "zerodivisionerror",
    "fileNotFoundError", "permissionerror", "traceback (most recent call last)",
)


def _infer_problem_category(error_text: str | None, failed_step: str | None) -> str | None:
    """Infer a rough problem_category from error text/step name when missing.

    Returns one of the standard 6 CI categories or None if no confidence.
    """
    text = ((error_text or "") + " " + (failed_step or "")).lower()
    if not text.strip():
        return None
    if any(kw in text for kw in _INFRA_KEYWORDS):
        return "环境问题"
    if any(kw in text for kw in _TEST_KEYWORDS):
        return "用例问题"
    if any(kw in text for kw in _CODE_KEYWORDS):
        return "代码问题"
    return None


def _format_problem_line(category: str | None, error_line: str | None) -> str:
    """Format the problem description as '[初步定界问题范畴][原始报错信息线索行]'."""
    scope = _normalize_category(category)
    line = (error_line or "").strip() or "未提取到原始报错行（点击 GitHub 链接查看完整日志）"
    return f"[{scope}][{line}]"


def _extract_first_failed_step(steps_data: str | None) -> str | None:
    """从 CIJob.steps_data（JSON）中解析首个处于失败态的 step 名称（兼容旧逻辑）。"""
    steps = _extract_all_failed_steps(steps_data)
    return steps[0] if steps else None


def _extract_all_failed_steps(steps_data: str | None) -> list[str]:
    """从 CIJob.steps_data 中解析所有处于失败态的 step 名称列表。

    steps_data 可能是 list（GitHub Actions steps 序列化）或 dict with "steps" key。
    失败态判定：conclusion in {failure, cancelled, timed_out, startup_failure}
    或 status == "failure"。
    """
    if not steps_data:
        return []
    try:
        data = json.loads(steps_data)
    except (ValueError, TypeError):
        return []
    if isinstance(data, dict):
        steps = data.get("steps") or data.get("jobs") or []
    elif isinstance(data, list):
        steps = data
    else:
        return []
    failed_conclusions = {"failure", "cancelled", "timed_out", "startup_failure"}
    out: list[str] = []
    for st in steps:
        if not isinstance(st, dict):
            continue
        conclusion = (st.get("conclusion") or "").lower()
        status = (st.get("status") or "").lower()
        if conclusion in failed_conclusions or status == "failure":
            name = st.get("name") or st.get("title") or st.get("id")
            if name:
                out.append(str(name)[:100])
    return out


def _parse_model_and_yaml(test_model: str | None) -> tuple[str | None, str | None]:
    """从 test_model 字段（如 'Qwen3.8-Flash-Next-w8a8-mxfp8-ntp-A5.yaml'）
    拆分为 (model_name, test_yaml)。

    - 如果包含 '.yaml' / '.yml' 后缀：model_name = 去后缀部分，test_yaml = 完整值
    - 如果无后缀：model_name = 完整值，test_yaml = None
    """
    if not test_model:
        return (None, None)
    name = test_model.strip()
    if not name:
        return (None, None)
    lower = name.lower()
    if lower.endswith(".yaml"):
        model = name[:-5]
        return (model, name)
    if lower.endswith(".yml"):
        model = name[:-4]
        return (model, name)
    return (name, None)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _mean(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def _percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    k = (len(ordered) - 1) * (pct / 100)
    f = int(k)
    c = f + 1
    if c >= len(ordered):
        return ordered[f]
    return ordered[f] + (k - f) * (ordered[c] - ordered[f])


def _count_by(items: list[Any]) -> dict[str, int]:
    out: dict[str, int] = {}
    for item in items:
        label = str(item) if item not in (None, "") else "未分类"
        out[label] = out.get(label, 0) + 1
    return dict(sorted(out.items(), key=lambda kv: kv[1], reverse=True))


def _parse_attempt_scalar(value: Any) -> int | None:
    """Parse scalar ``$.run_attempt`` returned by SQL ``JSON_EXTRACT``."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        cleaned = value.strip().strip('"')
        if not cleaned or cleaned.lower() == "null":
            return None
        try:
            return int(cleaned)
        except ValueError:
            return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _is_attr_unloaded(obj: Any, attr_name: str) -> bool:
    """Return True only when a DB-loaded ORM instance has ``attr_name`` deferred/unloaded."""
    state = sa_inspect(obj, raiseerr=False)
    if state is None:
        return False
    return bool(state.has_identity and attr_name in state.unloaded)


def _resolve_job_steps_data(
    job: CIJob | None,
    steps_data_by_job_id: dict[int, str | None] | None = None,
) -> str | None:
    if job is None:
        return None
    if steps_data_by_job_id is not None and job.job_id in steps_data_by_job_id:
        return steps_data_by_job_id[job.job_id]
    if _is_attr_unloaded(job, "steps_data"):
        return None
    return getattr(job, "steps_data", None)


# ---------------------------------------------------------------------------
# Aggregate service
# ---------------------------------------------------------------------------

class CIDailyReportBuilder:
    """Build the structural data for the CI daily comprehensive report."""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def _query_deleted_scope(
        self,
    ) -> tuple[set[int], set[tuple[int, int]], set[tuple[int, str]]]:
        """Load soft-deleted CIResult run_ids and DailyFailureRecord keys so every report
        section (runs, failures, case stats, trends, evaluations) excludes them uniformly."""
        deleted_runs_rows = (
            await self.db.execute(
                select(CIResult.run_id).where(CIResult.deleted_at.isnot(None))
            )
        ).scalars().all()
        deleted_run_ids = {int(rid) for rid in deleted_runs_rows if rid is not None}

        deleted_failure_rows = (
            await self.db.execute(
                select(
                    DailyFailureRecord.run_id,
                    DailyFailureRecord.job_id,
                    DailyFailureRecord.job_name,
                ).where(DailyFailureRecord.deleted_at.isnot(None))
            )
        ).all()
        deleted_job_ids: set[tuple[int, int]] = set()
        deleted_job_names: set[tuple[int, str]] = set()
        for rid, jid, jname in deleted_failure_rows:
            if rid is None:
                continue
            rid_int = int(rid)
            if jid is not None:
                deleted_job_ids.add((rid_int, int(jid)))
            if jname:
                deleted_job_names.add((rid_int, str(jname)))
        return deleted_run_ids, deleted_job_ids, deleted_job_names

    @staticmethod
    def _is_job_soft_deleted(
        job: CIJob,
        deleted_run_ids: set[int],
        deleted_job_ids: set[tuple[int, int]],
        deleted_job_names: set[tuple[int, str]],
    ) -> bool:
        if job.run_id in deleted_run_ids:
            return True
        if job.job_id is not None and (job.run_id, int(job.job_id)) in deleted_job_ids:
            return True
        if job.job_name and (job.run_id, str(job.job_name)) in deleted_job_names:
            return True
        return False

    async def build_report(self, request: ReportRequest) -> dict[str, Any]:
        start, end = request.start_utc, request.end_utc

        deleted_run_ids, deleted_job_ids, deleted_job_names = await self._query_deleted_scope()
        runs = await self._query_runs(request)
        raw_failure_records = await self._query_failure_records(
            request,
            deleted_run_ids=deleted_run_ids,
        )
        tracked_branch_map = await self._resolve_tracked_branch_map(runs, stats_only=True)
        tracked_run_ids = set(tracked_branch_map.keys())
        failure_records = await self._filter_failure_records_for_stats(
            raw_failure_records,
            runs,
            tracked_branch_map,
            deleted_run_ids=deleted_run_ids,
        )
        run_by_id = {r.run_id: r for r in runs}
        attempt_by_run = {rid: extract_run_attempt(run.data) for rid, run in run_by_id.items()}

        # Only tracked pipelines and failure records ever read job rows; skipping untracked
        # runs (PR/Image) avoids scanning thousands of irrelevant ci_jobs rows and off-page LOBs.
        needed_job_run_ids = sorted(
            tracked_run_ids | {rec.run_id for rec in failure_records if rec.run_id}
        )
        multi_attempt_run_ids = {
            rid for rid in needed_job_run_ids if (attempt_by_run.get(rid) or 1) > 1
        }
        job_attempts: dict[int, int | None] = {}
        jobs = await self._query_jobs(
            start,
            end,
            needed_job_run_ids,
            all_time=True,
            job_attempts_out=job_attempts,
            multi_attempt_run_ids=multi_attempt_run_ids,
        )

        # Re-run awareness: ONLY genuinely executed non-PR runs (success/failed, never skipped)
        # can resolve an earlier failure. Restrict lookup keys to actual failed jobs + records
        # rather than passing hundreds of succeeded/skipped jobs.
        rerun_keys = {
            (rec.workflow_name, rec.job_name, rec.source_branch or "main")
            for rec in failure_records
        }
        for rec in failure_records:
            rec_run = run_by_id.get(rec.run_id)
            if rec_run and rec_run.branch:
                rerun_keys.add((rec.workflow_name, rec.job_name, rec_run.branch))
        effective_window_jobs = resolve_effective_jobs_by_run(
            jobs,
            attempt_by_run=attempt_by_run,
            job_attempts=job_attempts,
        )
        for job in effective_window_jobs:
            if self._is_job_soft_deleted(job, deleted_run_ids, deleted_job_ids, deleted_job_names):
                continue
            if _classify_conclusion(job.conclusion) != "failed" or _is_infra_job_name(job.job_name):
                continue
            if job.run_id not in tracked_run_ids:
                continue
            run = run_by_id.get(job.run_id)
            if run is not None and _classify_run_category(run) == "PR":
                continue
            rerun_keys.add((job.workflow_name, job.job_name, (run.branch if run else "main") or "main"))
        rerun_runs_by_id: dict[int, CIResult] = {}
        rerun_map = await self._query_rerun_jobs(
            rerun_keys,
            start,
            all_time=request.all_time,
            runs_by_id_out=rerun_runs_by_id,
        )
        rerun_jobs = [job for values in rerun_map.values() for job in values]
        rerun_run_ids = {job.run_id for job in rerun_jobs} - set(run_by_id)
        extra_runs: list[CIResult] = [
            rerun_runs_by_id[rid] for rid in rerun_run_ids if rid in rerun_runs_by_id
        ]
        missing_rerun_run_ids = rerun_run_ids - set(rerun_runs_by_id)
        if missing_rerun_run_ids:
            extra_runs.extend(
                (await self.db.execute(
                    select(CIResult).where(
                        CIResult.run_id.in_(list(missing_rerun_run_ids)),
                        CIResult.deleted_at.is_(None),
                    )
                )).scalars().all()
            )
        all_runs = runs + extra_runs
        all_attempt_by_run = {
            **attempt_by_run,
            **{r.run_id: extract_run_attempt(r.data) for r in extra_runs if r.run_id},
        }
        job_ids = {j.job_id for j in jobs if j.job_id}
        all_jobs = jobs + [j for j in rerun_jobs if j.job_id not in job_ids]
        effective_all_jobs = resolve_effective_jobs_by_run(
            all_jobs,
            attempt_by_run=all_attempt_by_run,
            job_attempts=job_attempts,
        )
        failed_non_infra_jobs = [
            j
            for j in effective_all_jobs
            if not self._is_job_soft_deleted(j, deleted_run_ids, deleted_job_ids, deleted_job_names)
            and _classify_conclusion(j.conclusion) == "failed"
            and not _is_infra_job_name(j.job_name)
        ]
        analysis_job_ids = {rec.job_id for rec in failure_records if rec.job_id} | {
            j.job_id for j in failed_non_infra_jobs if j.job_id
        }
        analyses = await self._query_analyses(analysis_job_ids)

        failure_run_ids = {rec.run_id for rec in failure_records if rec.run_id} | {
            j.run_id for j in failed_non_infra_jobs if j.run_id
        }
        case_runs = (
            []
            if (request.all_time or not failure_records or not failure_run_ids)
            else await self._query_case_runs(start, end, run_ids=failure_run_ids)
        )
        case_detail_by_run_job = await self._case_detail_map(case_runs)

        runs_data = [self._run_to_dict(r) for r in runs]
        failures_data = await self._build_failures(
            failure_records,
            all_runs,
            all_jobs,
            analyses,
            case_detail_by_run_job,
            request,
            rerun_map,
            tracked_branch_map=tracked_branch_map,
            job_attempts=job_attempts,
            deleted_run_ids=deleted_run_ids,
            deleted_job_ids=deleted_job_ids,
            deleted_job_names=deleted_job_names,
        )
        case_stats = self._compute_case_stats(
            runs,
            jobs,
            case_runs,
            tracked_run_ids,
            job_attempts=job_attempts,
            deleted_run_ids=deleted_run_ids,
            deleted_job_ids=deleted_job_ids,
            deleted_job_names=deleted_job_names,
        )
        evaluation_summary = await self._query_evaluation_summary(
            request,
            deleted_run_ids=deleted_run_ids,
            deleted_job_ids=deleted_job_ids,
        )
        summary = self._build_summary(
            runs_data,
            failures_data,
            case_stats,
            evaluation_summary,
        )
        filter_options = await self._query_filter_options()
        trends = await self._build_trends(
            start,
            end,
            request,
            runs,
            failure_records,
            window_jobs=jobs,
            window_tracked_run_ids=tracked_run_ids,
            window_job_attempts=job_attempts,
            window_failures_data=failures_data,
            window_analyses=analyses,
            deleted_run_ids=deleted_run_ids,
            deleted_job_ids=deleted_job_ids,
            deleted_job_names=deleted_job_names,
        )

        if request.all_time:
            timestamps = [
                _to_utc(r.started_at) for r in runs if r.started_at
            ] + [
                _to_utc(rec.started_at or rec.completed_at)
                for rec in failure_records
                if (rec.started_at or rec.completed_at)
            ]
            win_start_dt = min(timestamps) if timestamps else start
            win_end_dt = max(timestamps) if timestamps else _to_utc(_now_shanghai())
        else:
            win_start_dt, win_end_dt = start, end

        parsed_branches = parse_branch_filters(request.branch)
        return {
            "all_green": is_report_all_green(failures_data, summary, case_stats),
            "window": {
                "start_beijing": format_beijing(win_start_dt),
                "end_beijing": format_beijing(win_end_dt),
                "start_date": format_beijing_date(win_start_dt),
                "end_date": format_beijing_date(win_end_dt),
                "all_time": request.all_time,
                "hardware": request.hardware,
                "branch": ", ".join(parsed_branches) if parsed_branches else None,
                "generated_at": format_beijing(request.generated_at or _now_shanghai()),
            },
            "summary": summary,
            "runs": runs_data,
            "failures": failures_data,
            "slowest_failed_jobs": sorted(
                [f for f in failures_data if f["duration_seconds"] is not None],
                key=lambda item: item["duration_seconds"] or 0,
                reverse=True,
            )[:SLOW_TOP_N],
            "case_stats": case_stats,
            "trends": trends,
            "filter_options": filter_options,
        }

    # ---- queries ----------------------------------------------------------

    async def _query_runs(self, request: ReportRequest) -> list[CIResult]:
        from services.ci_workflow_watch import (
            get_watch_config,
            watch_config_has_custom_tracking_branches,
        )

        stmt = select(CIResult).where(CIResult.deleted_at.is_(None))
        if not request.all_time:
            stmt = stmt.where(
                CIResult.started_at >= request.start_utc,
                CIResult.started_at < request.end_utc,
            )
        if request.hardware:
            stmt = stmt.where(func.lower(CIResult.hardware) == request.hardware.lower())
        filter_by_custom_branch = False
        branch_filters = parse_branch_filters(request.branch)
        if branch_filters:
            watch_config = await get_watch_config(self.db)
            if watch_config_has_custom_tracking_branches(watch_config):
                filter_by_custom_branch = True
            else:
                stmt = stmt.where(or_(*(CIResult.branch.like(f"{br}%") for br in branch_filters)))
        stmt = stmt.order_by(CIResult.started_at.desc())
        runs = list((await self.db.execute(stmt)).scalars().all())
        if not filter_by_custom_branch or not runs:
            return runs

        tracked_branch_map = await self._resolve_tracked_branch_map(runs)
        branch_prefixes = tuple(br.lower() for br in branch_filters)
        filtered: list[CIResult] = []
        for run in runs:
            effective_branch = (
                (tracked_branch_map.get(run.run_id) if run.run_id in tracked_branch_map else None)
                or run.branch
                or ""
            )
            eff_lower = effective_branch.lower()
            if any(eff_lower.startswith(prefix) for prefix in branch_prefixes):
                filtered.append(run)
        return filtered

    def _run_attempt_sql_expr(self, *, multi_attempt_run_ids: set[int] | None = None):
        """Extract ``$.run_attempt`` in SQL without fetching multi-MB ``ci_jobs.data`` TEXT.

        When ``multi_attempt_run_ids`` is provided, only rows belonging to runs with
        ``run_attempt > 1`` read ``ci_jobs.data`` (single-attempt runs cannot contain
        stale attempts, so MySQL short-circuits before touching off-page TEXT blobs).
        """
        if multi_attempt_run_ids is not None and not multi_attempt_run_ids:
            return literal(None)
        dialect_name = ""
        bind = getattr(self.db, "bind", None)
        if bind is None:
            inner = getattr(self.db, "_session", None)
            bind = getattr(inner, "bind", None) if inner is not None else None
        if bind is None and hasattr(self.db, "get_bind"):
            try:
                bind = self.db.get_bind()
            except Exception:
                bind = None
        if bind is not None and getattr(bind, "dialect", None) is not None:
            dialect_name = (bind.dialect.name or "").lower()
        if dialect_name in ("", "mysql", "mariadb", "sqlite"):
            conds = [CIJob.data.isnot(None), func.json_valid(CIJob.data) == 1]
            if multi_attempt_run_ids is not None:
                conds.insert(0, CIJob.run_id.in_(list(multi_attempt_run_ids)))
            return sa_case(
                (
                    and_(*conds),
                    func.json_extract(CIJob.data, "$.run_attempt"),
                ),
                else_=None,
            )
        return literal(None)

    @staticmethod
    def _is_job_current_attempt(
        job: CIJob,
        current_attempt: int | None,
        job_attempts: dict[int, int | None] | None = None,
    ) -> bool:
        if current_attempt is None:
            return True
        if job_attempts is not None and job.job_id in job_attempts:
            job_attempt = job_attempts[job.job_id]
            return job_attempt is None or job_attempt == current_attempt
        if _is_attr_unloaded(job, "data"):
            return True
        return is_current_run_attempt(job.data, current_attempt)

    async def _query_job_steps_data(self, job_ids: set[int]) -> dict[int, str | None]:
        """Batch-fetch ``steps_data`` strictly for failed jobs shown in the report."""
        if not job_ids:
            return {}
        rows = (
            await self.db.execute(
                select(CIJob.job_id, CIJob.steps_data).where(CIJob.job_id.in_(list(job_ids)))
            )
        ).all()
        return {int(job_id): steps_data for job_id, steps_data in rows if job_id is not None}

    async def _query_jobs(
        self,
        start: datetime,
        end: datetime,
        run_ids: list[int],
        *,
        all_time: bool = False,
        job_attempts_out: dict[int, int | None] | None = None,
        multi_attempt_run_ids: set[int] | None = None,
    ) -> list[CIJob]:
        # 窗口内跟踪流水线与失败记录关联的 jobs（用于准确统计用例通过率与失败明细）
        # 延迟加载大 TEXT JSON 列（data/steps_data/runner_labels），仅对多 attempt run 提取 run_attempt 标量。
        attempt_expr = self._run_attempt_sql_expr(multi_attempt_run_ids=multi_attempt_run_ids)
        deferred_opts = (
            defer(CIJob.data),
            defer(CIJob.steps_data),
            defer(CIJob.runner_labels),
        )
        if all_time:
            if not run_ids:
                return []
            stmt = (
                select(CIJob, attempt_expr)
                .options(*deferred_opts)
                .where(CIJob.run_id.in_(run_ids))
                .order_by(CIJob.started_at.asc())
            )
        else:
            time_cond = and_(CIJob.started_at >= start, CIJob.started_at < end)
            run_cond = CIJob.run_id.in_(run_ids) if run_ids else false()
            stmt = (
                select(CIJob, attempt_expr)
                .options(*deferred_opts)
                .where(or_(time_cond, run_cond))
                .order_by(CIJob.started_at.asc())
            )
        rows = (await self.db.execute(stmt)).all()
        jobs: list[CIJob] = []
        for job, raw_attempt in rows:
            jobs.append(job)
            if job_attempts_out is not None and job.job_id is not None:
                job_attempts_out[job.job_id] = _parse_attempt_scalar(raw_attempt)
        return jobs

    async def _query_failure_records(
        self,
        request: ReportRequest,
        *,
        deleted_run_ids: set[int] | None = None,
    ) -> list[DailyFailureRecord]:
        stmt = select(DailyFailureRecord).where(DailyFailureRecord.deleted_at.is_(None))
        if not request.all_time:
            start_utc, end_utc = request.start_utc, request.end_utc
            # 宽泛日期范围（覆盖跨午夜窗口），再用时间戳二次过滤
            start_date = start_utc.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).date() - timedelta(days=1)
            end_date = end_utc.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).date() + timedelta(days=1)
            stmt = stmt.where(
                DailyFailureRecord.report_date >= start_date,
                DailyFailureRecord.report_date <= end_date,
            )
        # 分支过滤在 SQL 层做（source_branch 直接存储在 record 上；支持逗号分隔多选）
        branch_filters = parse_branch_filters(request.branch)
        if branch_filters:
            stmt = stmt.where(
                or_(*(DailyFailureRecord.source_branch.like(f"{br}%") for br in branch_filters))
            )
        records = list((await self.db.execute(stmt)).scalars().all())
        if deleted_run_ids:
            records = [rec for rec in records if rec.run_id not in deleted_run_ids]

        # 按 (run_id, workflow_name, job_name) 去重，与「每日失败追踪」口径保持一致
        latest_by_key: dict[tuple[int, str, str], DailyFailureRecord] = {}
        for rec in records:
            key = (rec.run_id, rec.workflow_name, rec.job_name)
            prev = latest_by_key.get(key)
            if prev is None:
                latest_by_key[key] = rec
                continue
            prev_dt = prev.completed_at or prev.started_at
            curr_dt = rec.completed_at or rec.started_at
            prev_ts = prev_dt.replace(tzinfo=None).isoformat() if prev_dt else ""
            curr_ts = curr_dt.replace(tzinfo=None).isoformat() if curr_dt else ""
            if curr_ts > prev_ts or (curr_ts == prev_ts and rec.id > prev.id):
                latest_by_key[key] = rec
        records = list(latest_by_key.values())

        # 批量查 CIResult.hardware 作为 fallback
        run_ids = {rec.run_id for rec in records if rec.run_id}
        run_hw: dict[int, str | None] = {}
        if run_ids:
            run_hw = dict(
                (await self.db.execute(
                    select(CIResult.run_id, CIResult.hardware).where(
                        CIResult.run_id.in_(list(run_ids)),
                        CIResult.deleted_at.is_(None),
                    )
                )).all()
            )

        def _effective_hw(rec) -> str | None:
            if rec.hardware:
                return rec.hardware.lower()
            hw_val = run_hw.get(rec.run_id)
            return hw_val.lower() if hw_val else None

        def _in_window(rec) -> bool:
            if request.all_time:
                return True
            start_utc, end_utc = request.start_utc, request.end_utc
            start_date_bj = start_utc.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).date()
            end_inclusive = (end_utc - timedelta(microseconds=1)) if end_utc > start_utc else end_utc
            end_date_bj = end_inclusive.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).date()
            rd = rec.report_date
            if isinstance(rd, datetime):
                rd = rd.date()
            if rd is not None:
                return start_date_bj <= rd <= end_date_bj
            ts = rec.completed_at or rec.started_at
            return _within_window(ts, start_utc, end_utc)

        result = []
        for rec in records:
            if not _in_window(rec):
                continue
            if request.hardware:
                hw = _effective_hw(rec)
                if hw != request.hardware.lower():
                    continue
            result.append(rec)
        return result

    async def _query_case_runs(
        self,
        start,
        end,
        *,
        run_ids: set[int] | None = None,
    ) -> list[TestRun]:
        stmt = select(TestRun).where(
            TestRun.started_at >= start,
            TestRun.started_at < end,
            TestRun.workflow_name.isnot(None),
        )
        if run_ids is not None:
            if not run_ids:
                return []
            stmt = stmt.where(TestRun.ci_run_id.in_(list(run_ids)))
        return list((await self.db.execute(stmt)).scalars().all())

    async def _query_analyses(self, job_ids: set[int]) -> dict[int, JobFailureAnalysis]:
        if not job_ids:
            return {}
        stmt = (
            select(JobFailureAnalysis)
            .options(
                defer(JobFailureAnalysis.agent_trace),
                defer(JobFailureAnalysis.validation_result),
                defer(JobFailureAnalysis.error_detail),
                defer(JobFailureAnalysis.quality_issues),
                defer(JobFailureAnalysis.phase_durations),
            )
            .where(JobFailureAnalysis.job_id.in_(list(job_ids)))
            .order_by(JobFailureAnalysis.id.asc())
        )
        result = await self.db.execute(stmt)
        return {a.job_id: a for a in result.scalars().all() if a.job_id}

    async def _query_rerun_jobs(
        self,
        keys: set[tuple[str, str, str]],
        start: datetime,
        *,
        all_time: bool = False,
        runs_by_id_out: dict[int, CIResult] | None = None,
    ) -> dict[tuple[str, str, str], list[CIJob]]:
        """Load genuinely executed non-PR jobs (success/failure, never skipped) for rerun resolution."""
        if not keys:
            return {}
        wf_names = {k[0] for k in keys if k[0]}
        job_names = {k[1] for k in keys if k[1]}
        if not wf_names or not job_names:
            return {}
        now_naive = datetime.now(UTC).replace(tzinfo=None)
        executed_conclusions = list(FAILED_CONCLUSIONS) + ["success"]
        stmt = (
            select(CIJob, CIResult)
            .options(
                defer(CIJob.data),
                defer(CIJob.steps_data),
                defer(CIJob.runner_labels),
            )
            .join(CIResult, CIResult.run_id == CIJob.run_id)
            .where(
                CIResult.deleted_at.is_(None),
                CIJob.workflow_name.in_(list(wf_names)),
                CIJob.job_name.in_(list(job_names)),
                CIJob.conclusion.in_(executed_conclusions),
                CIJob.started_at <= now_naive,
            )
        )
        if not all_time:
            stmt = stmt.where(CIJob.started_at >= start - timedelta(days=2))
        grouped: dict[tuple[str, str, str], list[CIJob]] = {}
        for job, run in (await self.db.execute(stmt)).all():
            # PR presmoke runs must never resolve or overwrite scheduled/Daily failures
            if _classify_run_category(run) == "PR":
                continue
            key = (job.workflow_name, job.job_name, (run.branch or "main"))
            if key not in keys:
                continue
            if runs_by_id_out is not None and run.run_id is not None:
                runs_by_id_out[run.run_id] = run
            grouped.setdefault(key, []).append(job)
        for values in grouped.values():
            values.sort(
                key=lambda job: _to_utc(job.started_at or job.completed_at)
                or datetime.min
            )
        return grouped

    @staticmethod
    def _job_started(job: CIJob) -> datetime | None:
        return _to_utc(job.started_at or job.completed_at)

    def _latest_rerun_for_record(
        self,
        record: DailyFailureRecord,
        rerun_map: dict[tuple[str, str, str], list[CIJob]],
        *,
        actual_branch: str | None = None,
    ) -> CIJob | None:
        base = _to_utc(record.started_at or record.completed_at)
        if base is None:
            return None
        candidate_branches: list[str] = []
        if actual_branch:
            candidate_branches.append(actual_branch)
        rec_branch = record.source_branch or "main"
        if rec_branch not in candidate_branches:
            candidate_branches.append(rec_branch)
        candidates: list[CIJob] = []
        seen_ids: set[int | None] = set()
        for br in candidate_branches:
            for job in rerun_map.get((record.workflow_name, record.job_name, br), []):
                if job.job_id not in seen_ids:
                    seen_ids.add(job.job_id)
                    candidates.append(job)
        newer = [
            job
            for job in candidates
            if job.job_id != record.job_id
            and (started := self._job_started(job)) is not None
            and base < started <= base + RERUN_WINDOW
        ]
        return max(newer, key=self._job_started) if newer else None

    def _latest_rerun_for_job(
        self,
        job: CIJob,
        branch: str,
        rerun_map: dict[tuple[str, str, str], list[CIJob]],
    ) -> CIJob | None:
        base = self._job_started(job)
        if base is None:
            return None
        candidates = rerun_map.get((job.workflow_name, job.job_name, branch or "main"), [])
        newer = [
            candidate
            for candidate in candidates
            if candidate.job_id != job.job_id
            and (started := self._job_started(candidate)) is not None
            and base < started <= base + RERUN_WINDOW
        ]
        return max(newer, key=self._job_started) if newer else None

    async def _query_job_owners(self, pairs: set[tuple[str, str]]) -> list[tuple[str, str, str, str | None]]:
        """批量查 JobOwner，按 (workflow_name, job_name) 取责任人。
        返回 [(workflow_name, job_name, owner, email), ...]"""
        if not pairs:
            return []
        from infrastructure.persistence.models import JobOwner

        wf_names = {wf for wf, _ in pairs}
        jn_names = {jn for _, jn in pairs}
        stmt = select(
            JobOwner.workflow_name, JobOwner.job_name, JobOwner.owner, JobOwner.email
        ).where(
            JobOwner.workflow_name.in_(list(wf_names)),
            JobOwner.job_name.in_(list(jn_names)),
            JobOwner.is_hidden.is_(False),
        )
        result = await self.db.execute(stmt)
        return [r for r in result.all() if (r[0], r[1]) in pairs]

    async def _query_model_fo_master(
        self,
        test_yamls: set[str],
        model_names: set[str],
    ) -> dict[str, str]:
        """批量查 ModelFoMaster（模型-FO 映射主库）。

        返回 {key: model_fo}，key 同时包含 `yaml:{test_yaml}` 与
        `model:{model_name}` 两种索引，便于 fallback 时按优先级取值。
        仅取 enabled 记录。
        """
        test_yamls = {t for t in test_yamls if t}
        model_names = {m for m in model_names if m}
        if not test_yamls and not model_names:
            return {}
        stmt = select(ModelFoMaster.test_yaml, ModelFoMaster.model_name, ModelFoMaster.model_fo).where(
            ModelFoMaster.enabled.is_(True),
            or_(
                ModelFoMaster.test_yaml.in_(list(test_yamls)) if test_yamls else false(),
                func.lower(ModelFoMaster.model_name).in_([m.lower() for m in model_names]) if model_names else false(),
            ),
        )
        rows = (await self.db.execute(stmt)).all()
        mapping: dict[str, str] = {}
        for test_yaml, model_name, model_fo in rows:
            if test_yaml and model_fo:
                mapping.setdefault(f"yaml:{test_yaml}", model_fo)
            if model_name and model_fo:
                mapping.setdefault(f"model:{model_name.lower()}", model_fo)
        return mapping

    @staticmethod
    def _lookup_model_fo(
        master_map: dict[str, str],
        test_yaml: str | None,
        model_name: str | None,
    ) -> str | None:
        """按 test_yaml 精确 → model_name 小写 顺序查 ModelFoMaster。

        master_map 的 key 形如 `yaml:{test_yaml}` / `model:{model_name 小写}`，
        命中判断必须带同一前缀。
        """
        yaml_key = f"yaml:{test_yaml}" if test_yaml else ""
        if test_yaml and yaml_key in master_map:
            return master_map[yaml_key]
        if model_name:
            return master_map.get(f"model:{model_name.lower()}")
        return None

    async def _case_detail_map(self, case_runs) -> dict[tuple[int, int], dict[str, Any]]:
        """Map (ci_run_id, ci_job_id) -> {test_name, hardware, model...} for
        case-level failure detail. A failed job may correspond to one or more
        executed test cases; we keep the first matching case per job."""
        if not case_runs:
            return {}
        ids = {c.test_case_id for c in case_runs if c.test_case_id}
        case_map: dict[int, Any] = {}
        if ids:
            from infrastructure.persistence.models.test_board import TestCase

            stmt = select(TestCase).where(TestCase.id.in_(list(ids)))
            for tc in (await self.db.execute(stmt)).scalars().all():
                case_map[tc.id] = tc
        out: dict[tuple[int, int], dict[str, Any]] = {}
        for c in case_runs:
            key = (c.ci_run_id, c.ci_job_id) if c.ci_job_id else (c.ci_run_id, -1)
            if key in out:
                continue
            tc = case_map.get(c.test_case_id)
            out[key] = {
                "test_name": (tc.test_name if tc else c.job_name) or c.job_name,
                "hardware": (tc.hardware if tc and tc.hardware else None),
                "result": c.result,
                "failure_category": c.failure_category,
                "duration_seconds": c.duration_seconds,
            }
        return out

    # ---- dict builders ----------------------------------------------------

    def _run_to_dict(self, run: CIResult) -> dict[str, Any]:
        is_running = (run.status or "").lower() != "completed" and not run.conclusion
        return {
            "run_id": run.run_id,
            "run_number": run.run_number,
            "workflow_name": run.workflow_name,
            "display_title": _run_display_title(run),
            "category": _classify_run_category(run),
            "branch": run.branch or "main",
            "hardware": run.hardware or "未知",
            "event": run.event or "",
            "status": run.status or "",
            "conclusion": run.conclusion,
            "result": "running" if is_running else _classify_conclusion(run.conclusion),
            "started_at": format_beijing(run.started_at),
            "completed_at": format_beijing(run.completed_at),
            "duration_seconds": run.duration_seconds,
            "duration_text": format_duration(run.duration_seconds),
            "github_url": self._github_run_url(run.run_id),
        }

    async def _load_live_fo_lookup(self) -> tuple[dict[str, str], dict[str, str], set[str]]:
        """Load NightlyTestCase & model_fo_mappings for live case_name -> model_fo lookup."""
        from tooling.model_fo_mapping import load_model_fo_mappings

        fo_map = await load_model_fo_mappings(self.db)
        rows = (
            await self.db.execute(select(NightlyTestCase.job_name, NightlyTestCase.model_fo))
        ).all()
        nightly_case_names: set[str] = set()
        nightly_fo_by_case: dict[str, str] = {}
        for job_name, model_fo in rows:
            cleaned_name = (job_name or "").strip()
            if not cleaned_name:
                continue
            nightly_case_names.add(cleaned_name)
            cleaned_fo = (model_fo or "").strip()
            if cleaned_fo and cleaned_name not in nightly_fo_by_case:
                nightly_fo_by_case[cleaned_name] = cleaned_fo
        return fo_map, nightly_fo_by_case, nightly_case_names

    async def _build_failures(
        self,
        failure_records: list[DailyFailureRecord],
        runs: list[CIResult],
        jobs: list[CIJob],
        analyses: dict[int, JobFailureAnalysis],
        case_detail: dict[tuple[int, int], dict[str, Any]],
        request: ReportRequest,
        rerun_map: dict[tuple[str, str, str], list[CIJob]] | None = None,
        tracked_branch_map: dict[int, str | None] | None = None,
        job_attempts: dict[int, int | None] | None = None,
        deleted_run_ids: set[int] | None = None,
        deleted_job_ids: set[tuple[int, int]] | None = None,
        deleted_job_names: set[tuple[int, str]] | None = None,
    ) -> list[dict[str, Any]]:
        from services.ci_run_sync import _extract_case_name_from_job
        from tooling.model_fo_mapping import lookup_case_model_fo

        del_runs = deleted_run_ids or set()
        del_jids = deleted_job_ids or set()
        del_jnames = deleted_job_names or set()
        run_by_id = {r.run_id: r for r in runs}
        attempt_by_run = {rid: extract_run_attempt(run.data) for rid, run in run_by_id.items()}
        job_by_key = {(j.run_id, j.job_id): j for j in jobs if j.job_id}
        effective_jobs = resolve_effective_jobs_by_run(
            jobs,
            attempt_by_run=attempt_by_run,
            job_attempts=job_attempts,
        )
        failed_jobs = [
            job
            for job in effective_jobs
            if not self._is_job_soft_deleted(job, del_runs, del_jids, del_jnames)
            and _classify_conclusion(job.conclusion) == "failed"
            and not _is_infra_job_name(job.job_name)
            and (tracked_branch_map is None or job.run_id in tracked_branch_map)
        ]

        # 实时关联 Nightly 用例与 model_fo_mappings，与「每日失败追踪」口径 100% 一致
        live_fo_map, nightly_fo_by_case, nightly_case_names = await self._load_live_fo_lookup()

        owner_pairs = set()
        for rec in failure_records:
            owner_pairs.add((rec.workflow_name, rec.job_name))
        for job in failed_jobs:
            owner_pairs.add((job.workflow_name, job.job_name))
        owner_map: dict[tuple[str, str], str] = {}
        if owner_pairs:
            owners = await self._query_job_owners(owner_pairs)
            for (wf, jn, owner, _email) in owners:
                owner_map[(wf, jn)] = owner

        master_test_yamls: set[str] = set()
        master_model_names: set[str] = set()
        for rec in failure_records:
            mn, ty = _parse_model_and_yaml(rec.test_model)
            if mn:
                master_model_names.add(mn)
            if ty:
                master_test_yamls.add(ty)
        for job in failed_jobs:
            m_job, t_job = _parse_model_and_yaml(job.test_model if hasattr(job, "test_model") else None)
            if m_job:
                master_model_names.add(m_job)
            if t_job:
                master_test_yamls.add(t_job)
        for _key, case in case_detail.items():
            mn_c, ty_c = _parse_model_and_yaml(case.get("test_name"))
            if mn_c:
                master_model_names.add(mn_c)
            if ty_c:
                master_test_yamls.add(ty_c)
        master_map: dict[str, str] = {}
        if master_test_yamls or master_model_names:
            master_map = await self._query_model_fo_master(master_test_yamls, master_model_names)

        # 仅对失败项批量加载被 defer 的 steps_data，避免拉取数千条已通过 job 的 JSON
        steps_job_ids: set[int] = set()
        for rec in failure_records:
            if rec.job_id:
                rec_job = job_by_key.get((rec.run_id, rec.job_id))
                if rec_job is not None and _is_attr_unloaded(rec_job, "steps_data"):
                    steps_job_ids.add(rec.job_id)
        for job in failed_jobs:
            if job.job_id and _is_attr_unloaded(job, "steps_data"):
                steps_job_ids.add(job.job_id)
        steps_data_by_job_id = await self._query_job_steps_data(steps_job_ids)

        def _resolve_live_fo(
            wf: str,
            jn: str,
            case_name: str | None,
            model_fo_direct: str | None,
            test_model: str | None,
        ) -> str | None:
            cleaned_case = (case_name or "").strip()
            if cleaned_case:
                live = lookup_case_model_fo(live_fo_map, cleaned_case) or nightly_fo_by_case.get(cleaned_case)
                if live:
                    return live
                if cleaned_case in nightly_case_names:
                    return model_fo_direct or None
            if model_fo_direct:
                return model_fo_direct
            owner = owner_map.get((wf, jn))
            if owner:
                return owner
            mn, ty = _parse_model_and_yaml(test_model)
            return self._lookup_model_fo(master_map, ty, mn) or None

        items: list[dict[str, Any]] = []
        seen_run_job: set[tuple[int, int | None]] = set()
        seen_run_job_name: set[tuple[int, str]] = set()
        seen_run: set[int] = set()

        # 1) Materialized daily-failure records (authoritative source aligned with 每日失败追踪).
        for rec in failure_records:
            run = run_by_id.get(rec.run_id)
            job = job_by_key.get((rec.run_id, rec.job_id)) if rec.job_id else None
            analysis = analyses.get(rec.job_id) if rec.job_id else None
            case = case_detail.get((rec.run_id, rec.job_id)) or case_detail.get((rec.run_id, -1))

            # 重跑感知：同 Run 重跑或后续轮次重跑通过时均保留该追踪记录并标记 recovered_by_run_id，
            # 既保持与「每日失败追踪」（重跑成功自动填进展）和趋势数据 100% 一致，又直观提示该用例已恢复。
            rerun_job = (
                self._latest_rerun_for_record(
                    rec,
                    rerun_map,
                    actual_branch=run.branch if run else None,
                )
                if rerun_map
                else None
            )
            recovered_by_run_id: int | None = None
            if rerun_job is not None and (rerun_job.conclusion or "").lower() == "success":
                recovered_by_run_id = rerun_job.run_id

            branch = rec.source_branch or (run.branch if run else None) or "main"
            hw = rec.hardware or (run.hardware if run else None) or (job.hardware if job else None) or "未知"
            duration = rec.duration_seconds if rec.duration_seconds is not None else (
                job.duration_seconds if job else None
            )
            error_line = self._error_line_for(analysis, rec, case)
            # 实际问题分类仅取 DailyFailureRecord.problem_category，不用未确认的 AI 预测替代
            actual_category = rec.problem_category
            job_steps_data = _resolve_job_steps_data(job, steps_data_by_job_id)
            failed_step = _extract_first_failed_step(job_steps_data)
            model_name = rec.test_model or (case or {}).get("test_name")
            case_name = (
                (rec.display_name or "").strip()
                or (_extract_case_name_from_job(rec.job_name) or "").strip()
                or _parse_model_and_yaml(model_name)[0]
                or rec.job_name
            )
            resolved_fo = _resolve_live_fo(
                rec.workflow_name, rec.job_name, case_name, rec.model_fo, model_name,
            )
            owner = rec.owner or resolved_fo or owner_map.get((rec.workflow_name, rec.job_name))

            items.append(self._failure_item(
                id=rec.id,
                report_date=str(rec.report_date),
                source_branch=branch,
                workflow_name=rec.workflow_name,
                job_name=rec.job_name,
                case_name=case_name,
                run_id=rec.run_id,
                job_id=rec.job_id,
                display_name=rec.display_name or case_name,
                test_model=model_name,
                model_fo=resolved_fo,
                deployment_type=rec.deployment_type,
                hardware=hw,
                owner=owner,
                failed_step=failed_step,
                steps_data=job_steps_data,
                job=job,
                conclusion=rec.conclusion,
                started_at=rec.started_at,
                completed_at=rec.completed_at,
                duration=duration,
                category=actual_category,
                is_ci_issue=rec.is_ci_issue,
                error_line=error_line,
                analysis=analysis,
                related_pr=getattr(rec, "fixed_pr", None) or rec.related_pr,
                processing_status=rec.processing_status or "未处理",
                notes=rec.notes,
                github_url=rec.github_job_url,
                rerun_of_run_id=None,
                recovered_by_run_id=recovered_by_run_id,
            ))
            if rec.job_id:
                seen_run_job.add((rec.run_id, rec.job_id))
            if rec.run_id and rec.job_name:
                seen_run_job_name.add((rec.run_id, rec.job_name))
            seen_run.add(rec.run_id)

        # 2) Fallback: non-PR, non-infra failed jobs not yet materialized in daily_failure_records.
        for job in failed_jobs:
            if job.job_id and (job.run_id, job.job_id) in seen_run_job:
                continue
            if job.run_id and job.job_name and (job.run_id, job.job_name) in seen_run_job_name:
                continue
            run = run_by_id.get(job.run_id)
            if run is not None and _classify_run_category(run) == "PR":
                continue
            job_ts = job.started_at or job.completed_at or (run.started_at if run else None)
            if not request.all_time and not _within_window(job_ts, request.start_utc, request.end_utc):
                continue
            actual_branch = (run.branch if run else "main") or "main"
            branch = (
                (tracked_branch_map.get(job.run_id) if tracked_branch_map is not None else None)
                or actual_branch
            )
            if rerun_map:
                newer = self._latest_rerun_for_job(job, actual_branch, rerun_map)
                if newer is not None and (newer.conclusion or "").lower() == "success":
                    continue
            if request.hardware:
                job_hw = (job.hardware or (run.hardware if run else None) or "").lower()
                if job_hw != request.hardware.lower():
                    continue
            analysis = analyses.get(job.job_id) if job.job_id else None
            case = case_detail.get((job.run_id, job.job_id)) or case_detail.get((job.run_id, -1))
            error_line = self._error_line_for(analysis, None, case)
            category = None
            job_test_model = case.get("test_name") if case else None
            case_name = (
                (_extract_case_name_from_job(job.job_name) or "").strip()
                or _parse_model_and_yaml(job_test_model)[0]
                or job.job_name
            )
            resolved_fo = _resolve_live_fo(job.workflow_name, job.job_name, case_name, None, job_test_model)
            owner = resolved_fo or owner_map.get((job.workflow_name, job.job_name))
            job_steps_data = _resolve_job_steps_data(job, steps_data_by_job_id)
            failed_step = _extract_first_failed_step(job_steps_data)
            if not job.job_id and job.run_id in seen_run:
                continue
            is_cancelled_job = (job.conclusion or "").strip().lower() == "cancelled"
            items.append(self._failure_item(
                id=None,
                report_date=format_beijing_date(
                    (run.completed_at if run else None) or job.completed_at or job.started_at
                ),
                source_branch=branch,
                workflow_name=job.workflow_name,
                job_name=job.job_name,
                case_name=case_name,
                run_id=job.run_id,
                job_id=job.job_id,
                display_name=case_name,
                test_model=job_test_model,
                model_fo=resolved_fo,
                deployment_type=None,
                hardware=job.hardware or (run.hardware if run else None) or "未知",
                owner=owner,
                failed_step=failed_step,
                steps_data=job_steps_data,
                job=job,
                conclusion=job.conclusion,
                started_at=job.started_at,
                completed_at=job.completed_at,
                duration=job.duration_seconds,
                category="workflow执行问题" if is_cancelled_job else category,
                is_ci_issue=True if is_cancelled_job else None,
                error_line=error_line,
                analysis=analysis,
                related_pr=None,
                processing_status="未处理",
                notes="用例被cancel" if is_cancelled_job else None,
                github_url=self._github_job_url(job.run_id, job.job_id),
            ))
            if job.job_id:
                seen_run_job.add((job.run_id, job.job_id))
            seen_run.add(job.run_id)

        items.sort(
            key=lambda i: (i["report_datetime"] or i["report_date"], i["workflow_name"], i["case_name"]),
            reverse=True,
        )
        return items

    @staticmethod
    def _resolve_effective_is_ci_issue(
        explicit_ci_issue: Any,
        analysis: JobFailureAnalysis | None,
    ) -> str | None:
        """Resolve effective CI-issue verdict: explicit record field first, then reportable AI verdict."""
        if isinstance(explicit_ci_issue, bool):
            return "yes" if explicit_ci_issue else "no"
        if explicit_ci_issue in ("yes", "no"):
            return explicit_ci_issue
        reportable = (
            analysis
            if analysis is not None
            and (analysis.analysis_status or "") in ("completed", "reused")
            and (analysis.quality_status or "unknown") in ("ok", "degraded", "unknown")
            else None
        )
        ledger = (
            reportable.evidence_ledger
            if reportable is not None and isinstance(reportable.evidence_ledger, dict)
            else {}
        )
        cls = ledger.get("classification") if isinstance(ledger.get("classification"), dict) else {}
        ai_ci_issue = cls.get("is_ci_issue") if reportable else None
        if isinstance(ai_ci_issue, bool):
            return "yes" if ai_ci_issue else "no"
        return None

    def _failure_item(self, **kwargs: Any) -> dict[str, Any]:
        analysis = kwargs.get("analysis")
        reportable = (
            analysis
            if analysis is not None
            and (analysis.analysis_status or "") in ("completed", "reused")
            and (analysis.quality_status or "unknown") in ("ok", "degraded", "unknown")
            else None
        )
        ledger = (
            analysis.evidence_ledger
            if analysis is not None and isinstance(analysis.evidence_ledger, dict)
            else {}
        )
        cls = ledger.get("classification") if isinstance(ledger.get("classification"), dict) else {}
        loc = ledger.get("localization") if isinstance(ledger.get("localization"), dict) else {}

        # 实际问题分类严格来自 DailyFailureRecord.problem_category（支持逗号分隔多选），不再回退 AI 预测分类
        actual_categories = _split_actual_categories(kwargs.get("category"))
        category = actual_categories[0] if actual_categories else None
        ai_category = _normalize_category_optional(
            (reportable.problem_category if reportable else None)
            or (cls.get("category") if reportable else None)
        )

        raw_secondary = cls.get("secondary_categories") if reportable else None
        secondary_categories: list[str] = []
        if isinstance(raw_secondary, list):
            for sec in raw_secondary:
                norm = _normalize_category_optional(str(sec))
                if norm and norm != category and norm not in secondary_categories:
                    secondary_categories.append(norm)

        # CI 问题判定：DailyFailureRecord.is_ci_issue 为 Boolean (True/False/None)，
        # 人工/回填字段优先，其次 AI classification.is_ci_issue
        is_ci_issue = self._resolve_effective_is_ci_issue(kwargs.get("is_ci_issue"), analysis)
        ci_issue_reason = str(cls.get("ci_issue_reason") or "").strip() or None if reportable else None
        reached_test_step = (
            cls.get("reached_test_step")
            if reportable and isinstance(cls.get("reached_test_step"), bool)
            else None
        )

        # PR 定位提取
        pr_verdict, culprit_pr_url = reported_attribution(
            cls.get("pr_verdict") if reportable else None, cls.get("culprit_pr_url"),
        )
        candidate_prs: list[dict[str, Any]] = []
        raw_prs = loc.get("candidate_prs") if reportable else None
        if isinstance(raw_prs, list):
            for pr in raw_prs:
                if not isinstance(pr, dict):
                    continue
                url = github_pr_url(pr.get("url"))
                if not url:
                    continue
                title = str(pr.get("title") or "").strip()
                if not title:
                    detail_txt = str(pr.get("detail") or pr.get("reason") or "").strip()
                    if detail_txt:
                        title = re.split(r"[。；\n]|（提交|\(提交", detail_txt, maxsplit=1)[0].strip()[:140]
                candidate_prs.append({
                    "url": url,
                    "pr_number": _extract_pr_number(url),
                    "title": title,
                    "confidence": str(pr.get("confidence") or "").strip(),
                })

        # 精炼一句话核心结论
        raw_headline = str(cls.get("headline") or "").strip() if reportable else ""
        if not raw_headline and reportable and reportable.root_cause_summary:
            first_part = re.split(r"[\n。]", reportable.root_cause_summary.strip(), maxsplit=1)[0].strip()
            raw_headline = first_part[:200] if first_part else reportable.root_cause_summary.strip()[:200]
        headline = raw_headline or None

        error_line = kwargs.get("error_line")
        if not error_line:
            error_line = ledger.get("error_line")
        raw_log_lines = kwargs.get("raw_log_lines") or ledger.get("raw_log_lines")
        error_brief = kwargs.get("error_brief") or ledger.get("error_brief")
        started_at: datetime | None = kwargs.get("started_at")
        if isinstance(started_at, datetime):
            report_date_display = format_beijing(started_at)
        elif started_at and not isinstance(started_at, datetime):
            report_date_display = f"{started_at} 00:00:00"
        else:
            report_date_display = kwargs.get("report_date") or ""
        model_name, test_yaml = _parse_model_and_yaml(kwargs.get("test_model"))
        case_name = (
            kwargs.get("case_name")
            or kwargs.get("display_name")
            or model_name
            or kwargs.get("job_name")
        )
        if "steps_data" in kwargs:
            steps_data = kwargs.get("steps_data")
        else:
            steps_data = _resolve_job_steps_data(kwargs.get("job"))
        all_failed_steps = kwargs.get("failed_steps") or _extract_all_failed_steps(steps_data)
        if not all_failed_steps and kwargs.get("failed_step"):
            all_failed_steps = [kwargs["failed_step"]]
        return {
            "id": kwargs.get("id"),
            "report_date": kwargs.get("report_date"),
            "report_datetime": report_date_display,
            "source_branch": kwargs.get("source_branch") or "main",
            "workflow_name": kwargs.get("workflow_name"),
            "job_name": kwargs.get("job_name"),
            "case_name": case_name,
            "run_id": kwargs.get("run_id"),
            "job_id": kwargs.get("job_id"),
            "rerun_of_run_id": kwargs.get("rerun_of_run_id"),
            "recovered_by_run_id": kwargs.get("recovered_by_run_id"),
            "display_name": kwargs.get("display_name") or case_name,
            "test_model": kwargs.get("test_model"),
            "model_name": model_name,
            "test_yaml": test_yaml,
            "model_fo": kwargs.get("model_fo"),
            "deployment_type": kwargs.get("deployment_type"),
            "hardware": kwargs.get("hardware") or "未知",
            "owner": kwargs.get("owner"),
            "failed_step": kwargs.get("failed_step"),
            "failed_steps": all_failed_steps,
            "conclusion": kwargs.get("conclusion"),
            "conclusion_zh": format_conclusion_zh(kwargs.get("conclusion")),
            "started_at": format_beijing(started_at),
            "completed_at": format_beijing(kwargs.get("completed_at")),
            "duration_seconds": kwargs.get("duration"),
            "duration_text": format_duration(kwargs.get("duration")),
            "problem_category": category,
            "problem_categories": actual_categories,
            "ai_problem_category": ai_category,
            "secondary_categories": secondary_categories,
            "is_ci_issue": is_ci_issue,
            "ci_issue_reason": ci_issue_reason,
            "reached_test_step": reached_test_step,
            "headline": headline,
            "pr_verdict": pr_verdict,
            "culprit_pr_url": culprit_pr_url,
            "candidate_prs": candidate_prs,
            "error_line": error_line,
            "problem_line": _format_problem_line(category, error_line),
            "raw_log_lines": raw_log_lines,
            "error_brief": error_brief,
            "analysis_status": (
                analysis.analysis_status if analysis else kwargs.get("analysis_status")
            ) or ledger.get("analysis_status"),
            "analysis_id": analysis.id if analysis else None,
            "analysis_phase": analysis.analysis_phase if analysis else None,
            "root_cause_summary": (
                f"{reportable.root_cause_summary}（降级报告，结论为候选）"
                if reportable and reportable.quality_status == "degraded" and reportable.root_cause_summary
                else (reportable.root_cause_summary if reportable else None)
            ),
            "improvement_measures": reportable.improvement_measures_summary if reportable else None,
            "analysis_quality_status": analysis.quality_status if analysis else None,
            "analysis_report_source": analysis.report_source if analysis else None,
            "related_pr": kwargs.get("related_pr"),
            "processing_status": kwargs.get("processing_status") or "未处理",
            "notes": kwargs.get("notes"),
            "github_url": kwargs.get("github_url") or self._github_job_url(
                kwargs.get("run_id"), kwargs.get("job_id")
            ),
        }

    @staticmethod
    def _error_line_for(analysis, rec, case) -> str | None:
        """Best-effort original error clue line.

        Priority: AI root-cause summary > TestRun.failure_message > record notes.
        (The full GitHub log is not stored locally; the GitHub link is provided
        so the user can open the raw log.)
        """
        if (
            analysis
            and (analysis.analysis_status or "") in ("completed", "reused")
            and analysis.root_cause_summary
        ):
            return analysis.root_cause_summary
        if analysis and isinstance(analysis.evidence_ledger, dict):
            ledger_line = (analysis.evidence_ledger.get("error_line") or "").strip()
            if ledger_line:
                return ledger_line
        if analysis and analysis.root_cause_summary:
            return analysis.root_cause_summary
        if case and case.get("test_name"):
            # case-level failure_category is a hint, but we need the message;
            # if the record has notes use them, otherwise fall back to category.
            pass
        if rec is not None and rec.notes:
            return rec.notes
        if case and case.get("failure_category"):
            return f"失败类别: {case['failure_category']}"
        if analysis and analysis.improvement_measures_summary:
            return analysis.improvement_measures_summary
        return None

    # ---- 自动触发 AI 失败分析（复用 FailureAnalysisService + TaskManager）----

    async def auto_analyze_missing(self, report: dict[str, Any]) -> dict[str, Any]:
        """对报告中「尚无 AI 分析」的失败项（仅 conclusion=failure，跳过 cancelled/timed_out/
        startup_failure）自动入队触发 AI 失败分析。

        完全复用现有失败分析基础设施：与手动 ``POST /failure-analysis/analyze/{job_id}``
        相同的占位记录 + TaskManager 入队流程，由 Collector worker 在后台抓取 GitHub 日志、
        调用 LLM、落库报告。让「每日综合报错报告」无需逐条手动触发分析。

        返回 { triggered, skipped, total_failures, errors }；单条入队失败不中断整体。
        """

        from failure_analysis.failure_analysis import FailureAnalysisService
        from infrastructure.persistence.models import JobFailureAnalysis as _JFA
        from infrastructure.tasks.task_manager import TaskManager
        from services.ci_run_sync import RERUN_SUCCESS_NOTE

        failures = report.get("failures", [])
        # 尚无 AI 分析记录，或上次分析失败/取消/降级/待分析的失败项均需（重新）分析。
        # 跳过「重跑成功」、「分析中」与已成功的记录，避免重复或无效入队。
        retryable_statuses = {"failed", "cancelled", "degraded", "pending"}
        targets = [
            f for f in failures
            if (f.get("conclusion") or "").lower() == "failure"
            and f.get("job_id")
            and RERUN_SUCCESS_NOTE not in str(f.get("notes") or "")
            and (
                not f.get("analysis_id")
                or (f.get("analysis_status") or "") in retryable_statuses
            )
        ]
        if not targets:
            return {"triggered": 0, "skipped": 0, "total_failures": len(failures), "errors": []}

        service = FailureAnalysisService()
        triggered = 0
        errors: list[str] = []
        for f in targets:
            job_id = f["job_id"]
            try:
                # 读取 CIJob 以复用 compute_failure_fingerprint / workflow_name
                job = (await self.db.execute(
                    select(CIJob).where(CIJob.job_id == job_id)
                )).scalar_one_or_none()
                if job is None:
                    errors.append(f"{job_id}: CIJob 不存在")
                    continue
                conclusion_lower = (job.conclusion or "").lower()
                if conclusion_lower not in ("failure", "timed_out", "startup_failure", "cancelled"):
                    errors.append(f"{job_id}: conclusion 非失败态")
                    continue

                # 检查是否已在分析中：跳过避免重复入队
                existing = (await self.db.execute(
                    select(_JFA).where(_JFA.job_id == job_id)
                    .order_by(_JFA.id.desc()).limit(1)
                )).scalar_one_or_none()
                if existing and existing.analysis_status == "analyzing":
                    continue
                if existing and existing.analysis_status in ("completed", "reused"):
                    continue  # 已有 AI 分析结果，跳过

                # 创建或复用占位记录
                fingerprint = service.compute_failure_fingerprint(job)
                if existing:
                    placeholder = existing
                    placeholder.analysis_status = "analyzing"
                    placeholder.analysis_phase = "queued"
                    placeholder.error_message = None
                    placeholder.failure_fingerprint = fingerprint
                    placeholder.agent_trace = []
                    placeholder.agent_steps = 0
                    placeholder.evidence_ledger = None
                    placeholder.validation_result = None
                    placeholder.reused_analysis_id = None
                    placeholder.report_file_path = None
                    placeholder.pdf_file_path = None
                    placeholder.problem_category = None
                    placeholder.root_cause_summary = None
                    placeholder.improvement_measures_summary = None
                else:
                    placeholder = _JFA(
                        job_id=job_id,
                        run_id=job.run_id,
                        workflow_name=job.workflow_name,
                        job_name=job.job_name,
                        failure_date=job.completed_at,
                        failure_fingerprint=fingerprint,
                        analysis_status="analyzing",
                        analysis_phase="queued",
                    )
                    self.db.add(placeholder)
                await self.db.commit()

                # 入队 Collector worker 异步执行
                await TaskManager.create_task(
                    self.db,
                    "failure_analysis",
                    {"job_id": job_id, "force": False, "triggered_by": "comprehensive_report"},
                    f"failure_analysis:{job_id}",
                    required_capability="python",
                    priority=20,
                )
                await self.db.commit()
                triggered += 1
            except Exception as e:
                errors.append(f"{job_id}: {str(e)[:120]}")
                logger.warning("auto_analyze enqueue failed for job %s: %s", job_id, e)
        return {
            "triggered": triggered,
            "skipped": len(targets) - triggered,
            "total_failures": len(failures),
            "errors": errors[:10],
        }

    # ---- 自动抓取 GitHub 原始日志并解析报错线索 --------------------------

    RAW_LOG_CONCURRENCY = 4
    RAW_LOG_LINES_PER_FAILURE = 5

    @staticmethod
    def _extract_error_lines(log_text: str | None, max_lines: int) -> list[str]:
        """从完整 GitHub Actions 日志中抽取若干高价值的错误线索行。

        策略：
        1. 定位最后一个 traceback / fatal / fatal error 位置作为「失败锚点」
        2. 锚点之后 ± 窗口内的行按关键词打分
        3. 锚点之前的高分行（AISBench case failed / 验证失败）也纳入
        4. 取得分最高的 max_lines 条，同分取最靠近锚点的
        """
        if not log_text:
            return []
        ansi = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
        lines = log_text.splitlines()
        total = len(lines)
        if total == 0:
            return []

        # 找最后一个 traceback 位置（失败锚点）
        anchor = 0
        for i in range(total - 1, -1, -1):
            if "traceback" in lines[i].lower():
                anchor = i
                break

        # anchor 附近的窗口（取锚点前 5 行 ~ 末尾，最多 80 行）
        win_start = max(0, anchor - 5)
        win_end = min(total, anchor + 80) if anchor else total

        scored: list[tuple[int, int, str]] = []  # (score, line_idx, text)
        seen: set[str] = set()
        window = lines[win_start:win_end]
        for i, raw in enumerate(window):
            line = ansi.sub("", raw).strip()
            if not line:
                continue
            lowered = line.lower()
            if any(
                noise in lowered for noise in (
                    'echo "::error::', "::error::upload failed",
                    "process completed with exit code",
                    "##[warning]", "##[notice]",
                )
            ):
                continue
            # Skip source-code definition lines (not actual runtime log output)
            if re.match(r"^(\s*(def|class)\s|\w+\s*=\s*f?[\"']|\s*(import|from)\s)", line):
                continue
            score = 0
            if "the following aisbench case failed" in lowered:
                score = 12
            elif "performance verification failed" in lowered or "accuracy verification failed" in lowered:
                score = 11
            elif "fatal python error" in lowered or "fatal error" in lowered:
                score = 11
            elif "segmentation fault" in lowered or "core dumped" in lowered:
                score = 10
            elif "out of memory" in lowered or "oomkilled" in lowered:
                score = 10
            elif "runtimeerror" in lowered or "runtime error" in lowered:
                score = 9
            elif "assertionerror" in lowered or "assertion failed" in lowered:
                score = 8
            elif "exception" in lowered and "no exception" not in lowered:
                score = 7
            elif "traceback" in lowered:
                score = 6
            elif "error:" in lowered or "[error]" in lowered or "err!" in lowered:
                score = 5
            elif "failed" in lowered and "0 failed" not in lowered and "no failed" not in lowered:
                score = 3
            elif "canceled" in lowered or "cancelled" in lowered:
                score = 2
            if score and line not in seen:
                seen.add(line)
                idx = win_start + i
                proximity = abs(idx - anchor) if anchor else 0
                short = line if len(line) <= ERROR_LINE_MAX_LEN else f"{line[:ERROR_LINE_MAX_LEN - 3]}..."
                scored.append((score, (proximity, idx), short))

        if not scored:
            return []
        # 排序：得分降序 → 接近锚点 → 行号降序（越靠后越接近失败点）
        scored.sort(key=lambda x: (-x[0], x[1][0], -x[1][1]))
        return [item[2] for item in scored[:max_lines]]

    @staticmethod
    def _extract_job_timestamps(log_text: str) -> tuple[str | None, str | None, int | None]:
        """从 GitHub Actions 日志中提取 job 的开始/结束时间和耗时。

        返回 (started_beijing, completed_beijing, duration_seconds)。
        解析 "Job started" / "Job completed" 等标记行中的 UTC 时间戳，
        转为北京时间。若无法解析则返回 (None, None, None)。
        """
        ts_pattern = re.compile(
            r"(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[+-]\d{2}:\d{2}|Z)?)"
        )
        start_ts: datetime | None = None
        end_ts: datetime | None = None
        for raw_line in log_text.splitlines():
            lowered = raw_line.lower()
            ts_match = ts_pattern.search(raw_line)
            if not ts_match:
                continue
            raw_ts = ts_match.group(1)
            try:
                if "T" in raw_ts:
                    parsed = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
                else:
                    fmts = ("%Y-%m-%d %H:%M:%S.%f %z", "%Y-%m-%d %H:%M:%S %z", "%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S")
                    parsed = None
                    for fmt in fmts:
                        try:
                            parsed = datetime.strptime(raw_ts, fmt)
                            break
                        except ValueError:
                            continue
                    if parsed is None:
                        continue
                if parsed.tzinfo is None:
                    parsed = parsed.replace(tzinfo=UTC)
                if start_ts is None and ("job started" in lowered or "job started at" in lowered or "started at" in lowered):
                    start_ts = parsed
                if end_ts is None and ("job completed" in lowered or "completed at" in lowered or "job finished" in lowered):
                    end_ts = parsed
            except (ValueError, OverflowError):
                continue
            if start_ts and end_ts:
                break
        if not start_ts or not end_ts:
            return (None, None, None)
        duration = int((end_ts - start_ts).total_seconds())
        return (
            start_ts.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d %H:%M:%S"),
            end_ts.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d %H:%M:%S"),
            max(duration, 0),
        )

    async def _persist_raw_log_evidence(
        self,
        payloads: dict[int, dict[str, Any]],
    ) -> None:
        """Persist GitHub raw-log clues into JobFailureAnalysis.evidence_ledger.

        The daily report is rebuilt from the database for every query/export,
        so raw-log fallback must live in the DB; keeping it only in the HTTP
        response made exports lose the problem description.
        """
        if not payloads:
            return
        existing_rows = (
            await self.db.execute(
                select(JobFailureAnalysis).where(
                    JobFailureAnalysis.job_id.in_(list(payloads))
                )
            )
        ).scalars().all()
        existing_by_job = {row.job_id: row for row in existing_rows}
        created = 0
        for job_id, payload in payloads.items():
            analysis = existing_by_job.get(job_id)
            if analysis is None:
                job = (
                    await self.db.execute(
                        select(CIJob).where(CIJob.job_id == job_id)
                    )
                ).scalar_one_or_none()
                if job is None:
                    continue
                analysis = JobFailureAnalysis(
                    job_id=job_id,
                    run_id=int(payload.get("run_id") or job.run_id),
                    workflow_name=payload.get("workflow_name") or job.workflow_name,
                    job_name=payload.get("job_name") or job.job_name,
                    failure_date=job.started_at or job.completed_at or datetime.now(UTC).replace(tzinfo=None),
                    analysis_status="degraded",
                    analysis_phase="degraded",
                    triggered_by="raw_log",
                )
                self.db.add(analysis)
                created += 1
            ledger = dict(analysis.evidence_ledger or {})
            ledger.update(
                {
                    "raw_log_lines": payload.get("raw_log_lines") or [],
                    "error_line": payload.get("error_line"),
                    "error_brief": payload.get("error_brief"),
                    "collected_at": datetime.now(UTC).isoformat(),
                }
            )
            analysis.evidence_ledger = ledger
            if (analysis.analysis_status or "") not in ("completed", "reused", "analyzing"):
                analysis.analysis_status = payload.get("analysis_status") or "degraded"
                analysis.analysis_phase = "degraded"
        if created or payloads:
            await self.db.commit()

    async def collect_raw_logs(self, report: dict[str, Any]) -> dict[str, Any]:
        """对报告中的失败记录自动访问 GitHub 原始日志链接，拉取并解析报错线索。

        - 对具备 job_id 且 (error_line 缺失 / 未定界 / AI 分析失败) 的失败项拉取。
        - AI 分析失败（analysis_status='failed'）时自动降级：从 GitHub 日志提取完整
          报错 + 精炼一句话（【根因】：【原始线索行】）。
        - 并发受 RAW_LOG_CONCURRENCY 限制，单条抓取网络失败不中断整体。
        - 就地更新 report["failures"]，回写 error_line / raw_log_lines / error_brief。
        - 返回增强后的 report（同一对象）。
        """
        import asyncio

        failures: list[dict[str, Any]] = report.get("failures", [])
        targets = [
            f for f in failures
            if f.get("job_id")
            and (
                not (f.get("error_line") or "").strip()
                or (f.get("problem_category") in (None, "", "未定界"))
                or f.get("analysis_status") == "failed"
            )
        ]
        if not global_github_configured():
            logger.warning("GITHUB_TOKEN not configured; skip raw log collection")
            report["_raw_log_stats"] = {
                "targets": len(targets),
                "collected": 0,
                "skipped_no_token": True,
            }
            return report
        if not targets:
            report["_raw_log_stats"] = {"targets": 0, "collected": 0, "skipped_no_token": False}
            return report

        from infrastructure.clients.github_client import GitHubClient

        github = GitHubClient(
            owner=settings.GITHUB_OWNER,
            repo=settings.GITHUB_REPO,
        )
        sem = asyncio.Semaphore(self.RAW_LOG_CONCURRENCY)
        collected = 0
        persisted: dict[int, dict[str, Any]] = {}

        async def _one(f: dict[str, Any]) -> None:
            nonlocal collected
            job_id = f.get("job_id")
            if not job_id:
                return
            async with sem:
                try:
                    log_text = await github.get_job_logs(int(job_id))
                except Exception:
                    logger.warning("fetch raw logs failed for job %s", job_id, exc_info=True)
                    return
            if not log_text:
                return
            # 提取时间戳（即使没有错误行也回写时间）
            if not f.get("started_at") or not f.get("started_at").strip():
                ts_start, ts_end, ts_dur = self._extract_job_timestamps(log_text)
                if ts_start:
                    f["started_at"] = ts_start
                    f["report_datetime"] = ts_start
                if ts_end:
                    f["completed_at"] = ts_end
                if ts_dur is not None and not f.get("duration_seconds"):
                    f["duration_seconds"] = ts_dur
                    f["duration_text"] = format_duration(ts_dur)
            lines = self._extract_error_lines(log_text, self.RAW_LOG_LINES_PER_FAILURE)
            if not lines:
                return
            f["raw_log_lines"] = lines
            # 把抓到的首行提升为 error_line（若之前为空），并更新合成 problem_line
            if not (f.get("error_line") or "").strip():
                f["error_line"] = lines[0]
            f["problem_line"] = _format_problem_line(
                f.get("problem_category"), f.get("error_line")
            )
            # 精炼一句话：【根因】：【原始线索行】（AI 失败降级 / 无分析时提供）
            category = (f.get("problem_category") or "未定界").strip()
            clue = (f.get("error_line") or lines[0])[:120]
            f["error_brief"] = f"【{category}】：{clue}"
            # AI 分析失败时标记为降级（前端/报告用 raw_log 替代 AI 结果）
            if f.get("analysis_status") == "failed":
                f["analysis_status"] = "degraded"
            elif not f.get("analysis_status"):
                f["analysis_status"] = "raw_log_collected"
            persisted[int(job_id)] = {
                "run_id": f.get("run_id"),
                "workflow_name": f.get("workflow_name"),
                "job_name": f.get("job_name"),
                "raw_log_lines": lines,
                "error_line": f.get("error_line"),
                "error_brief": f.get("error_brief"),
                "analysis_status": f.get("analysis_status") or "degraded",
            }
            collected += 1

        await asyncio.gather(*(_one(f) for f in targets))
        if persisted:
            await self._persist_raw_log_evidence(persisted)
        report["_raw_log_stats"] = {
            "targets": len(targets),
            "collected": collected,
            "skipped_no_token": not global_github_configured(),
        }
        logger.info(
            "collected raw logs: %d/%d failures", collected, len(targets)
        )
        return report

    # ---- stats ------------------------------------------------------------

    async def _resolve_tracked_branch_map(
        self,
        runs: list[CIResult],
        *,
        stats_only: bool = False,
    ) -> dict[int, str | None]:
        """Return ``{run_id: custom_branch_or_none}`` for tracked (or stats-enabled) pipelines.

        仅收集不跟踪的流水线（如镜像构建、trackFailures=False 或未命中追踪规则的流水线）
        以及关闭「参与统计」（participateStats=False）的流水线不参与综合报告用例通过率与失败统计。
        """
        if not runs:
            return {}
        from services.ci_run_sync import resolve_tracked_branch_map_for_watch_config
        from services.ci_workflow_watch import get_watch_config

        watch_config = await get_watch_config(self.db)
        if not watch_config.rules:
            return {
                run.run_id: None
                for run in runs
                if run.run_id and _classify_run_category(run) != "Image"
            }

        run_entries: list[dict[str, Any]] = []
        for run in runs:
            if not run.run_id:
                continue
            payload = _parse_json_obj(run.data)
            run_entries.append(
                {
                    "run_id": run.run_id,
                    "workflow_name": run.workflow_name,
                    "display_name": str(payload.get("name") or payload.get("display_title") or run.workflow_name or ""),
                    "workflow_path": payload.get("path"),
                    "branch": run.branch,
                    "event": run.event,
                }
            )
        return await resolve_tracked_branch_map_for_watch_config(
            self.db, watch_config, run_entries, stats_only=stats_only
        )

    async def _resolve_tracked_run_ids(
        self,
        runs: list[CIResult],
        *,
        stats_only: bool = False,
    ) -> set[int]:
        """Return run_ids belonging to tracked (or stats-enabled) pipelines."""
        tracked_map = await self._resolve_tracked_branch_map(runs, stats_only=stats_only)
        return set(tracked_map.keys())

    async def _filter_failure_records_for_stats(
        self,
        failure_records: list[DailyFailureRecord],
        runs: list[CIResult],
        stats_branch_map: dict[int, str | None],
        *,
        deleted_run_ids: set[int] | None = None,
    ) -> list[DailyFailureRecord]:
        """Exclude failure records from rules with ``participateStats=False`` in comprehensive stats.

        Records still stay in「每日失败追踪」when ``trackFailures=True``; this filter only
        applies to「综合报告」failure distributions, top-failing cases, and trend charts.
        """
        if not failure_records:
            return []
        if deleted_run_ids:
            failure_records = [rec for rec in failure_records if rec.run_id not in deleted_run_ids]
            if not failure_records:
                return []
        from services.ci_run_sync import resolve_tracked_branch_map_for_watch_config
        from services.ci_workflow_watch import get_watch_config, load_or_fetch_run_inputs

        watch_config = await get_watch_config(self.db)
        active_rules = [r for r in watch_config.rules if r.enabled]
        if not active_rules:
            return failure_records

        has_non_stats_tracked_rule = any(
            r.trackFailures and not bool(r.participateStats) for r in active_rules
        )
        if not has_non_stats_tracked_rule:
            return failure_records

        known_run_ids = {r.run_id for r in runs if r.run_id}
        stats_run_ids = set(stats_branch_map.keys())
        rec_run_ids = {rec.run_id for rec in failure_records if rec.run_id}
        missing_run_ids = sorted(rec_run_ids - known_run_ids)

        if missing_run_ids:
            extra_runs = list(
                (
                    await self.db.execute(
                        select(CIResult).where(
                            CIResult.run_id.in_(missing_run_ids),
                            CIResult.deleted_at.is_(None),
                        )
                    )
                ).scalars().all()
            )
            if extra_runs:
                extra_known = {r.run_id for r in extra_runs if r.run_id}
                known_run_ids |= extra_known
                extra_stats_map = await self._resolve_tracked_branch_map(extra_runs, stats_only=True)
                stats_run_ids |= set(extra_stats_map.keys())

        still_missing_ids = sorted(rec_run_ids - known_run_ids)
        if still_missing_ids:
            # Fallback when CIResult was purged by retention but CIRunInputsCache still exists.
            cached_inputs = await load_or_fetch_run_inputs(
                self.db,
                watch_config.defaultRepository or "",
                {rid: {} for rid in still_missing_ids},
                fetch_missing=False,
            )
            cached_entries: list[dict[str, Any]] = []
            rec_by_run_id = {rec.run_id: rec for rec in failure_records if rec.run_id}
            for rid, cached in cached_inputs.items():
                rec = rec_by_run_id.get(rid)
                wf_name = rec.workflow_name if rec else ""
                cached_entries.append(
                    {
                        "run_id": rid,
                        "workflow_name": wf_name,
                        "display_name": wf_name,
                        "workflow_path": cached.workflow_path,
                        "branch": cached.head_branch or (rec.source_branch if rec else None),
                        "event": cached.event,
                    }
                )
            if cached_entries:
                known_run_ids |= set(cached_inputs.keys())
                cached_stats_map = await resolve_tracked_branch_map_for_watch_config(
                    self.db, watch_config, cached_entries, stats_only=True
                )
                stats_run_ids |= set(cached_stats_map.keys())

        return [
            rec
            for rec in failure_records
            if not rec.run_id or rec.run_id not in known_run_ids or rec.run_id in stats_run_ids
        ]

    def _compute_case_stats(
        self,
        runs: list[CIResult],
        jobs: list[CIJob],
        case_runs: list[TestRun],
        tracked_run_ids: set[int] | None = None,
        *,
        job_attempts: dict[int, int | None] | None = None,
        deleted_run_ids: set[int] | None = None,
        deleted_job_ids: set[tuple[int, int]] | None = None,
        deleted_job_names: set[tuple[int, str]] | None = None,
    ) -> dict[str, Any]:
        """Compute case pass rate strictly from tracked pipelines' succeeded + failed jobs.

        跳过（skipped/neutral）与未开启失败跟踪的流水线（如镜像构建）均不参与统计。
        """
        del_runs = deleted_run_ids or set()
        del_jids = deleted_job_ids or set()
        del_jnames = deleted_job_names or set()
        run_by_id = {
            r.run_id: r
            for r in runs
            if r.run_id
            and r.run_id not in del_runs
            and (tracked_run_ids is None or r.run_id in tracked_run_ids)
        }
        attempt_by_run = {rid: extract_run_attempt(run.data) for rid, run in run_by_id.items()}
        effective_jobs = resolve_effective_jobs_by_run(
            (job for job in jobs if job.run_id in run_by_id),
            attempt_by_run=attempt_by_run,
            job_attempts=job_attempts,
        )

        passed = 0
        failed = 0
        for job in effective_jobs:
            if self._is_job_soft_deleted(job, del_runs, del_jids, del_jnames):
                continue
            if _is_infra_job_name(job.job_name):
                continue
            concl = (job.conclusion or "").lower()
            if concl == "success":
                passed += 1
            elif concl in FAILED_CONCLUSIONS:
                failed += 1
            # skipped / neutral / in-progress 不参与用例成功率统计

        executed = passed + failed
        return {
            "total": executed,
            "executed": executed,
            "passed": passed,
            "failed": failed,
            "skipped": 0,
            "running": 0,
            "tracked_runs": len(run_by_id),
            "pass_rate": round(passed / executed * 100, 1) if executed else 0.0,
        }

    async def _query_evaluation_summary(
        self,
        request: ReportRequest,
        *,
        deleted_run_ids: set[int] | None = None,
        deleted_job_ids: set[tuple[int, int]] | None = None,
    ) -> dict[str, Any]:
        from services.ci_agent_evaluation import summarize_ci_evaluations
        from services.problem_categories import resolve_special_category_names

        code_names, unclassified_names = await resolve_special_category_names(self.db)
        stmt = select(CIAnalysisEvaluation)
        if not request.all_time:
            stmt = stmt.where(
                CIAnalysisEvaluation.failure_date >= request.start_utc,
                CIAnalysisEvaluation.failure_date < request.end_utc,
            )
        if request.hardware:
            stmt = stmt.where(func.lower(CIAnalysisEvaluation.hardware) == request.hardware.lower())
        branch_filters = parse_branch_filters(request.branch)
        if branch_filters:
            stmt = stmt.where(
                or_(*(CIAnalysisEvaluation.branch.like(f"{br}%") for br in branch_filters))
            )
        rows = list((await self.db.execute(stmt)).scalars().all())
        if deleted_run_ids or deleted_job_ids:
            del_runs = deleted_run_ids or set()
            del_jids = deleted_job_ids or set()
            rows = [
                row
                for row in rows
                if row.run_id not in del_runs and (row.run_id, row.job_id) not in del_jids
            ]
        return summarize_ci_evaluations(
            rows,
            code_names=code_names,
            unclassified_names=unclassified_names,
        )

    async def _query_filter_options(self) -> dict[str, list[str]]:
        run_hws = (
            await self.db.execute(
                select(CIResult.hardware).where(CIResult.deleted_at.is_(None)).distinct()
            )
        ).scalars().all()
        rec_hws = (
            await self.db.execute(
                select(DailyFailureRecord.hardware)
                .where(DailyFailureRecord.deleted_at.is_(None))
                .distinct()
            )
        ).scalars().all()
        run_brs = (
            await self.db.execute(
                select(CIResult.branch).where(CIResult.deleted_at.is_(None)).distinct()
            )
        ).scalars().all()
        rec_brs = (
            await self.db.execute(
                select(DailyFailureRecord.source_branch)
                .where(DailyFailureRecord.deleted_at.is_(None))
                .distinct()
            )
        ).scalars().all()

        hardwares = sorted({str(h).strip() for h in [*run_hws, *rec_hws] if h and str(h).strip()})
        branches = sorted(
            {str(b).strip() for b in [*run_brs, *rec_brs] if b and str(b).strip()},
            key=lambda name: (0 if name == "main" else 1, name),
        )
        return {
            "hardwares": hardwares,
            "branches": branches,
        }

    def _build_summary(
        self,
        runs_data: list[dict[str, Any]],
        failures_data: list[dict[str, Any]],
        case_stats: dict[str, Any],
        evaluation_summary: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        total_runs = len(runs_data)
        by_result = _count_by([r["result"] for r in runs_data])
        passed = by_result.get("passed", 0)
        failed = by_result.get("failed", 0)
        running = by_result.get("running", 0)
        skipped = by_result.get("skipped", 0)
        other = max(total_runs - passed - failed - running - skipped, 0)
        completed_runs = passed + failed
        success_rate = round(passed / completed_runs * 100, 1) if completed_runs else 0.0

        workflow_by_category = _count_by([r.get("category") or "其他" for r in runs_data])
        durations = [r["duration_seconds"] for r in runs_data if r["duration_seconds"] is not None]
        durations_sorted = sorted(durations)

        # Failure-side distributions (standard 6 categories + 未分类; supports multi-selected categories).
        all_actual_cats: list[str] = []
        for f in failures_data:
            cats = f.get("problem_categories") or []
            if cats:
                all_actual_cats.extend(cats)
            else:
                all_actual_cats.append(_normalize_category(f.get("problem_category")))
        failure_by_category = _count_by(all_actual_cats)
        failure_by_branch = _count_by([f["source_branch"] for f in failures_data])
        failure_by_hardware = _count_by([f["hardware"] for f in failures_data])
        failure_by_model: dict[str, int] = {}
        for f in failures_data:
            label = f.get("case_name") or f.get("display_name") or f.get("model_name") or f.get("job_name") or "未知"
            failure_by_model[str(label)] = failure_by_model.get(str(label), 0) + 1
        failure_by_model = dict(sorted(failure_by_model.items(), key=lambda kv: kv[1], reverse=True))

        # CI 问题分布
        ci_yes = sum(1 for f in failures_data if f.get("is_ci_issue") == "yes")
        ci_no = sum(1 for f in failures_data if f.get("is_ci_issue") == "no")
        ci_unset = len(failures_data) - ci_yes - ci_no
        ci_issue_distribution = {
            "CI 问题": ci_yes,
            "非 CI 问题": ci_no,
            "未标记": ci_unset,
        }

        # 模型 FO 分布（按总失败 + CI/非CI 拆解，不使用已废弃的待处理状态）
        fo_stats: dict[str, dict[str, int]] = {}
        for f in failures_data:
            fo = (f.get("model_fo") or "").strip() or "未分配"
            bucket = fo_stats.setdefault(fo, {"total": 0, "ci_issue": 0, "non_ci": 0, "unset": 0})
            bucket["total"] += 1
            ci_flag = f.get("is_ci_issue")
            if ci_flag == "yes":
                bucket["ci_issue"] += 1
            elif ci_flag == "no":
                bucket["non_ci"] += 1
            else:
                bucket["unset"] += 1
        fo_breakdown = [
            {"fo": fo, **stats}
            for fo, stats in sorted(
                fo_stats.items(),
                key=lambda kv: (kv[1]["total"], kv[0] != "未分配"),
                reverse=True,
            )
        ]
        failure_by_fo = {item["fo"]: item["total"] for item in fo_breakdown}

        # 覆盖机型 & 分支 按 CI/非CI 堆叠拆解
        def _ci_breakdown(key_name: str) -> list[dict[str, Any]]:
            grouped: dict[str, dict[str, int]] = {}
            for f in failures_data:
                label = str(f.get(key_name) or "未知")
                b = grouped.setdefault(label, {"total": 0, "ci_issue": 0, "non_ci": 0, "unset": 0})
                b["total"] += 1
                flag = f.get("is_ci_issue")
                if flag == "yes":
                    b["ci_issue"] += 1
                elif flag == "no":
                    b["non_ci"] += 1
                else:
                    b["unset"] += 1
            return [
                {"name": name, **vals}
                for name, vals in sorted(grouped.items(), key=lambda kv: kv[1]["total"], reverse=True)
            ]

        hardware_breakdown = _ci_breakdown("hardware")
        branch_breakdown = _ci_breakdown("source_branch")

        # 高频失败用例排行（带主因类别、机型、FO）
        case_agg: dict[str, dict[str, Any]] = {}
        for f in failures_data:
            label = str(f.get("case_name") or f.get("display_name") or f.get("model_name") or f.get("job_name") or "未知")
            entry = case_agg.setdefault(label, {
                "name": label,
                "count": 0,
                "categories": {},
                "hardware": f.get("hardware") or "未知",
                "model_fo": f.get("model_fo") or "未分配",
            })
            entry["count"] += 1
            cats = f.get("problem_categories") or [_normalize_category(f.get("problem_category"))]
            for cat in cats:
                entry["categories"][cat] = entry["categories"].get(cat, 0) + 1
        case_ranking = []
        for entry in sorted(case_agg.values(), key=lambda x: x["count"], reverse=True)[:12]:
            cats_sorted = sorted(entry["categories"].items(), key=lambda kv: kv[1], reverse=True)
            primary_cat = next((c for c, _ in cats_sorted if c != "未分类"), cats_sorted[0][0] if cats_sorted else "未分类")
            case_ranking.append({
                "name": entry["name"],
                "count": entry["count"],
                "category": primary_cat,
                "hardware": entry["hardware"],
                "model_fo": entry["model_fo"],
            })

        # 每条失败只归给已确认的 PR；候选仅补充同一 PR 的元数据，不参与计数。
        pr_agg: dict[str, dict[str, Any]] = {}
        conf_rank = {"high": 3, "medium": 2, "low": 1}
        for f in failures_data:
            url = confirmed_pr_url(f.get("pr_verdict"), f.get("culprit_pr_url"))
            if not url:
                continue
            case_label = str(f.get("case_name") or f.get("job_name") or "")
            pr = next((
                item for item in (f.get("candidate_prs") or [])
                if isinstance(item, dict) and github_pr_url(item.get("url")) == url
            ), {})
            conf = str(pr.get("confidence") or "").strip().lower()
            pr_entry = pr_agg.setdefault(url, {
                "url": url,
                "pr_number": _extract_pr_number(url),
                "title": "",
                "confidence": "",
                "confirmed": True,
                "count": 0,
                "cases": [],
            })
            pr_entry["count"] += 1
            if conf_rank.get(conf, 0) > conf_rank.get(pr_entry["confidence"], 0):
                pr_entry["confidence"] = conf
            if not pr_entry["title"] and pr.get("title"):
                pr_entry["title"] = pr["title"]
            if case_label and case_label not in pr_entry["cases"]:
                pr_entry["cases"].append(case_label)
        top_culprit_prs = sorted(
            pr_agg.values(),
            key=lambda p: (p["count"], conf_rank.get(p["confidence"], 0)),
            reverse=True,
        )[:8]

        processing_distribution = _count_by([f["processing_status"] for f in failures_data])
        unprocessed = processing_distribution.get("未处理", 0)
        processing_cnt = processing_distribution.get("处理中", 0)
        closed_cnt = processing_distribution.get("已关闭", 0) + processing_distribution.get("已修复", 0)
        cancelled_cnt = sum(1 for f in failures_data if (f.get("conclusion") or "").lower() == "cancelled")
        total_failed = len(failures_data)
        closure_rate = round(closed_cnt / total_failed * 100, 1) if total_failed else 100.0

        analysis_distribution = _count_by([f.get("analysis_status") or "未分析" for f in failures_data])
        ai_analyzed_count = sum(
            1 for f in failures_data if (f.get("analysis_status") or "") in ("completed", "reused")
        )
        ai_coverage_rate = round(ai_analyzed_count / total_failed * 100, 1) if total_failed else 100.0

        classified_cats = {k: v for k, v in failure_by_category.items() if k != "未分类"}
        top_category = next(iter(classified_cats), None) or next(iter(failure_by_category), None)

        return {
            "total_runs": total_runs,
            "passed_runs": passed,
            "failed_runs": failed,
            "running_runs": running,
            "skipped_runs": skipped,
            "other_runs": other,
            "success_rate": success_rate,
            "workflow_by_category": workflow_by_category,
            # Failure focus (primary).
            "total_failed": total_failed,
            "failure_by_category": failure_by_category,
            "failure_by_branch": failure_by_branch,
            "failure_by_hardware": failure_by_hardware,
            "failure_by_model": failure_by_model,
            "failure_by_fo": failure_by_fo,
            "fo_breakdown": fo_breakdown,
            "hardware_breakdown": hardware_breakdown,
            "branch_breakdown": branch_breakdown,
            "case_ranking": case_ranking,
            "ci_issue_distribution": ci_issue_distribution,
            "top_culprit_prs": top_culprit_prs,
            "processing_distribution": processing_distribution,
            "analysis_distribution": analysis_distribution,
            "unprocessed_failures": unprocessed,
            "processing_failures": processing_cnt,
            "closed_failures": closed_cnt,
            "cancelled_failures": cancelled_cnt,
            "closure_rate": closure_rate,
            "ai_analyzed_count": ai_analyzed_count,
            "ai_coverage_rate": ai_coverage_rate,
            "top_failure_category": top_category,
            "top_failure_category_count": failure_by_category.get(top_category, 0) if top_category else 0,
            "evaluation_summary": evaluation_summary,
            # Run-level context.
            "avg_duration_seconds": round(_mean(durations_sorted), 0) if durations_sorted else None,
            "p90_duration_seconds": _percentile(durations_sorted, 90),
            "max_duration_seconds": durations_sorted[-1] if durations_sorted else None,
            "case_total": case_stats["total"],
            "case_executed": case_stats.get("executed", 0),
            "case_pass_rate": case_stats["pass_rate"],
        }

    @staticmethod
    def _case_stats(case_runs) -> dict[str, Any]:
        if not case_runs:
            return {"total": 0, "passed": 0, "failed": 0, "skipped": 0, "pass_rate": 0.0}
        failed = sum(1 for c in case_runs if (c.result or "").lower() in FAILED_RESULTS)
        skipped = sum(1 for c in case_runs if (c.result or "").lower() in SKIPPED_RESULTS)
        exec_total = len(case_runs) - skipped
        passed_exec = sum(1 for c in case_runs if (c.result or "").lower() in PASSED_RESULTS)
        return {
            "total": len(case_runs),
            "passed": passed_exec,
            "failed": failed,
            "skipped": skipped,
            "pass_rate": round(passed_exec / exec_total * 100, 1) if exec_total else 0.0,
        }

    @staticmethod
    def _failure_item_date_str(item: dict[str, Any]) -> str | None:
        raw_date = str(item.get("report_date") or "").strip()
        if len(raw_date) >= 10 and raw_date[:10].count("-") == 2 and raw_date[:4].isdigit():
            return raw_date[:10]
        for key in ("completed_at", "started_at", "report_datetime"):
            raw_ts = str(item.get(key) or "").strip()
            if len(raw_ts) >= 10 and raw_ts[:10].count("-") == 2 and raw_ts[:4].isdigit():
                return raw_ts[:10]
        return None

    async def _build_trends(
        self,
        start: datetime,
        end: datetime,
        request: ReportRequest,
        window_runs: list[CIResult],
        window_failures: list[DailyFailureRecord],
        *,
        window_jobs: list[CIJob] | None = None,
        window_tracked_run_ids: set[int] | None = None,
        window_job_attempts: dict[int, int | None] | None = None,
        window_failures_data: list[dict[str, Any]] | None = None,
        window_analyses: dict[int, JobFailureAnalysis] | None = None,
        deleted_run_ids: set[int] | None = None,
        deleted_job_ids: set[tuple[int, int]] | None = None,
        deleted_job_names: set[tuple[int, str]] | None = None,
    ) -> list[dict[str, Any]]:
        """Daily run success rate & failure/closure trend over at least 7 days (up to 30 days)."""
        del_runs = deleted_run_ids or set()
        del_jids = deleted_job_ids or set()
        del_jnames = deleted_job_names or set()
        now_bj = _now_shanghai()
        today_bj = now_bj.date()
        now_utc = _to_utc(now_bj)
        reused_window = False
        trend_stats_branch_map: dict[int, str | None] | None = None
        trend_start_utc = start
        trend_end_utc = end
        if request.all_time:
            dates = [
                r.started_at.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).date()
                for r in window_runs
                if r.started_at
            ] + [
                (rec.report_date.date() if isinstance(rec.report_date, datetime) else rec.report_date)
                for rec in window_failures
                if rec.report_date
            ]
            end_date = max(dates) if dates else today_bj
            earliest = min(dates) if dates else end_date - timedelta(days=6)
            start_date = min(earliest, end_date - timedelta(days=6))
            if (end_date - start_date).days > 29:
                start_date = end_date - timedelta(days=29)
            trend_runs = window_runs
            trend_failures = window_failures
            reused_window = True
        else:
            start_bj_date = start.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).date()
            end_inclusive = (end - timedelta(microseconds=1)) if end > start else end
            end_date = end_inclusive.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).date()
            start_date = min(start_bj_date, end_date - timedelta(days=6))
            if (end_date - start_date).days > 29:
                start_date = end_date - timedelta(days=29)
            trend_start_utc = _to_utc(datetime.combine(start_date, time.min, tzinfo=SHANGHAI_TZ))
            trend_end_utc = _to_utc(datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=SHANGHAI_TZ))
            effective_trend_end_utc = min(trend_end_utc, now_utc) if end >= now_utc else trend_end_utc
            if start <= trend_start_utc and end >= effective_trend_end_utc:
                trend_runs = [
                    r for r in window_runs
                    if _within_window(r.started_at, trend_start_utc, trend_end_utc)
                ]
                trend_failures = []
                for rec in window_failures:
                    rd = rec.report_date
                    if isinstance(rd, datetime):
                        rd = rd.date()
                    if rd is not None:
                        if start_date <= rd <= end_date:
                            trend_failures.append(rec)
                    else:
                        ts = rec.completed_at or rec.started_at
                        if _within_window(ts, trend_start_utc, trend_end_utc):
                            trend_failures.append(rec)
                reused_window = True
            else:
                trend_req = ReportRequest(
                    start_utc=trend_start_utc,
                    end_utc=trend_end_utc,
                    hardware=request.hardware,
                    branch=request.branch,
                    all_time=False,
                )
                trend_runs = await self._query_runs(trend_req)
                raw_trend_failures = await self._query_failure_records(
                    trend_req,
                    deleted_run_ids=del_runs,
                )
                trend_stats_branch_map = await self._resolve_tracked_branch_map(
                    trend_runs, stats_only=True
                )
                trend_failures = await self._filter_failure_records_for_stats(
                    raw_trend_failures,
                    trend_runs,
                    trend_stats_branch_map,
                    deleted_run_ids=del_runs,
                )

        by_date: dict[str, dict[str, int]] = {}
        cat_by_date: dict[str, dict[str, int]] = {}
        non_ci_cat_by_date: dict[str, dict[str, int]] = {}

        def _ensure_day_bucket(dstr: str) -> dict[str, int]:
            return by_date.setdefault(dstr, {
                "total": 0,
                "passed": 0,
                "failed": 0,
                "failure_total": 0,
                "failure_ci_issue": 0,
                "failure_non_ci": 0,
                "failure_unset": 0,
            })

        def _record_failure_point(
            dstr: str,
            is_ci: str | None,
            cats: list[str],
        ) -> None:
            bucket = _ensure_day_bucket(dstr)
            bucket["failure_total"] += 1
            if is_ci == "yes":
                bucket["failure_ci_issue"] += 1
            elif is_ci == "no":
                bucket["failure_non_ci"] += 1
            else:
                bucket["failure_unset"] += 1
            effective_cats = cats or ["未分类"]
            cat_bucket = cat_by_date.setdefault(dstr, {})
            for cat in effective_cats:
                cat_bucket[cat] = cat_bucket.get(cat, 0) + 1
            if is_ci == "no":
                non_ci_bucket = non_ci_cat_by_date.setdefault(dstr, {})
                for cat in effective_cats:
                    non_ci_bucket[cat] = non_ci_bucket.get(cat, 0) + 1

        for r in trend_runs:
            if not r.started_at:
                continue
            dstr = r.started_at.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")
            bucket = _ensure_day_bucket(dstr)
            bucket["total"] += 1
            cls = _classify_conclusion(r.conclusion)
            if cls == "passed":
                bucket["passed"] += 1
            elif cls == "failed":
                bucket["failed"] += 1

        # 仅统计开启失败跟踪且开启「参与统计」流水线中的成功与失败用例（跳过与非统计流水线不参与统计）
        if reused_window and window_tracked_run_ids is not None:
            trend_run_id_set = {r.run_id for r in trend_runs if r.run_id}
            trend_tracked_ids = window_tracked_run_ids & trend_run_id_set
        elif trend_stats_branch_map is not None:
            trend_tracked_ids = set(trend_stats_branch_map.keys())
        else:
            trend_tracked_ids = await self._resolve_tracked_run_ids(trend_runs, stats_only=True)
        trend_tracked_run_by_id = {r.run_id: r for r in trend_runs if r.run_id in trend_tracked_ids}
        trend_attempt_by_run = {
            rid: extract_run_attempt(run.data) for rid, run in trend_tracked_run_by_id.items()
        }
        trend_jobs: list[CIJob] = []
        trend_job_attempts: dict[int, int | None] | None = None
        trend_case_by_date: dict[str, dict[str, int]] = {}
        if trend_tracked_ids:
            executed_conclusions = FAILED_CONCLUSIONS | {"success"}
            if reused_window and window_jobs is not None:
                trend_jobs = [
                    job
                    for job in window_jobs
                    if job.run_id in trend_tracked_ids
                    and (job.conclusion or "").lower() in executed_conclusions
                ]
                trend_job_attempts = window_job_attempts
            else:
                trend_multi_attempt_run_ids = {
                    rid for rid, att in trend_attempt_by_run.items() if (att or 1) > 1
                }
                attempt_expr = self._run_attempt_sql_expr(
                    multi_attempt_run_ids=trend_multi_attempt_run_ids
                )
                rows = (
                    await self.db.execute(
                        select(CIJob, attempt_expr)
                        .options(
                            defer(CIJob.data),
                            defer(CIJob.steps_data),
                            defer(CIJob.runner_labels),
                        )
                        .where(
                            CIJob.run_id.in_(list(trend_tracked_ids)),
                            CIJob.conclusion.in_(list(executed_conclusions)),
                        )
                    )
                ).all()
                trend_jobs = []
                trend_job_attempts = {}
                for job, raw_attempt in rows:
                    trend_jobs.append(job)
                    if job.job_id is not None:
                        trend_job_attempts[job.job_id] = _parse_attempt_scalar(raw_attempt)
            effective_trend_jobs = resolve_effective_jobs_by_run(
                trend_jobs,
                attempt_by_run=trend_attempt_by_run,
                job_attempts=trend_job_attempts,
            )
            for job in effective_trend_jobs:
                run = trend_tracked_run_by_id.get(job.run_id)
                if run is None or _is_infra_job_name(job.job_name):
                    continue
                if self._is_job_soft_deleted(job, del_runs, del_jids, del_jnames):
                    continue
                ts = job.started_at or run.started_at
                if not ts:
                    continue
                dstr = ts.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")
                cb = trend_case_by_date.setdefault(dstr, {"passed": 0, "failed": 0})
                if (job.conclusion or "").lower() == "success":
                    cb["passed"] += 1
                else:
                    cb["failed"] += 1
        else:
            effective_trend_jobs = []

        start_date_str = start_date.strftime("%Y-%m-%d")
        end_date_str = end_date.strftime("%Y-%m-%d")
        if reused_window and window_failures_data is not None:
            # 直接复用与 summary / 饼图完全同源的 failures_data，保证按天加总与上方卡片 100% 一致
            for item in window_failures_data:
                dstr = self._failure_item_date_str(item)
                if not dstr or not (start_date_str <= dstr <= end_date_str):
                    continue
                cats = list(item.get("problem_categories") or [])
                if not cats:
                    cats = _split_actual_categories(item.get("problem_category")) or ["未分类"]
                _record_failure_point(dstr, item.get("is_ci_issue"), cats)
        else:
            # 窗口短于 7 天时，按与 _build_failures 相同口径补齐 AI 归因回退与未落表失败 Job
            seen_run_job: set[tuple[int, int | None]] = {
                (rec.run_id, rec.job_id) for rec in trend_failures if rec.job_id
            }
            seen_run_job_name: set[tuple[int, str]] = {
                (rec.run_id, rec.job_name) for rec in trend_failures if rec.run_id and rec.job_name
            }
            seen_run: set[int] = {rec.run_id for rec in trend_failures if rec.run_id}
            candidate_fallback_jobs: list[CIJob] = []
            for job in effective_trend_jobs:
                if self._is_job_soft_deleted(job, del_runs, del_jids, del_jnames):
                    continue
                if _classify_conclusion(job.conclusion) != "failed" or _is_infra_job_name(job.job_name):
                    continue
                if job.job_id and (job.run_id, job.job_id) in seen_run_job:
                    continue
                if job.run_id and job.job_name and (job.run_id, job.job_name) in seen_run_job_name:
                    continue
                if not job.job_id and job.run_id in seen_run:
                    continue
                run = trend_tracked_run_by_id.get(job.run_id)
                if run is not None and _classify_run_category(run) == "PR":
                    continue
                job_ts = job.started_at or job.completed_at or (run.started_at if run else None)
                if not _within_window(job_ts, trend_start_utc, trend_end_utc):
                    continue
                if request.hardware:
                    job_hw = (job.hardware or (run.hardware if run else None) or "").lower()
                    if job_hw != request.hardware.lower():
                        continue
                candidate_fallback_jobs.append(job)

            fallback_failed_jobs: list[CIJob] = []
            if candidate_fallback_jobs:
                fallback_rerun_keys = {
                    (
                        job.workflow_name,
                        job.job_name,
                        (
                            (trend_tracked_run_by_id.get(job.run_id).branch if trend_tracked_run_by_id.get(job.run_id) else "main")
                            or "main"
                        ),
                    )
                    for job in candidate_fallback_jobs
                }
                fallback_rerun_map = await self._query_rerun_jobs(
                    fallback_rerun_keys,
                    trend_start_utc,
                    all_time=False,
                )
                for job in candidate_fallback_jobs:
                    run = trend_tracked_run_by_id.get(job.run_id)
                    actual_branch = (run.branch if run else "main") or "main"
                    if fallback_rerun_map:
                        newer = self._latest_rerun_for_job(job, actual_branch, fallback_rerun_map)
                        if newer is not None and (newer.conclusion or "").lower() == "success":
                            continue
                    fallback_failed_jobs.append(job)

            needed_analysis_ids: set[int] = {
                rec.job_id for rec in trend_failures if rec.job_id and rec.is_ci_issue is None
            } | {
                job.job_id
                for job in fallback_failed_jobs
                if job.job_id and (job.conclusion or "").strip().lower() != "cancelled"
            }
            trend_analyses: dict[int, JobFailureAnalysis] = dict(window_analyses or {})
            missing_analysis_ids = needed_analysis_ids - set(trend_analyses)
            if missing_analysis_ids:
                trend_analyses.update(await self._query_analyses(missing_analysis_ids))

            for rec in trend_failures:
                if rec.report_date:
                    rd = rec.report_date.date() if isinstance(rec.report_date, datetime) else rec.report_date
                    dstr = rd.strftime("%Y-%m-%d")
                elif rec.completed_at:
                    dstr = rec.completed_at.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")
                elif rec.started_at:
                    dstr = rec.started_at.replace(tzinfo=UTC).astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")
                else:
                    continue
                if not (start_date_str <= dstr <= end_date_str):
                    continue
                is_ci = self._resolve_effective_is_ci_issue(
                    rec.is_ci_issue,
                    trend_analyses.get(rec.job_id) if rec.job_id else None,
                )
                cats = _split_actual_categories(rec.problem_category) or ["未分类"]
                _record_failure_point(dstr, is_ci, cats)

            for job in fallback_failed_jobs:
                run = trend_tracked_run_by_id.get(job.run_id)
                dstr = format_beijing_date(
                    (run.completed_at if run else None) or job.completed_at or job.started_at
                )
                if not dstr or not (start_date_str <= dstr <= end_date_str):
                    continue
                is_cancelled_job = (job.conclusion or "").strip().lower() == "cancelled"
                is_ci = self._resolve_effective_is_ci_issue(
                    True if is_cancelled_job else None,
                    trend_analyses.get(job.job_id) if job.job_id else None,
                )
                cats = ["workflow执行问题"] if is_cancelled_job else ["未分类"]
                _record_failure_point(dstr, is_ci, cats)

        trends: list[dict[str, Any]] = []
        span = (end_date - start_date).days + 1
        for i in range(span):
            d = start_date + timedelta(days=i)
            dstr = d.strftime("%Y-%m-%d")
            bucket = by_date.get(dstr, {
                "total": 0,
                "passed": 0,
                "failed": 0,
                "failure_total": 0,
                "failure_ci_issue": 0,
                "failure_non_ci": 0,
                "failure_unset": 0,
            })
            completed = bucket["passed"] + bucket["failed"]
            rate = round(bucket["passed"] / completed * 100, 1) if completed else 0.0
            cb = trend_case_by_date.get(dstr, {"passed": 0, "failed": 0})
            case_exec = cb["passed"] + cb["failed"]
            case_rate = round(cb["passed"] / case_exec * 100, 1) if case_exec else 0.0
            trends.append({
                "date": dstr,
                "label": d.strftime("%m-%d"),
                "total": bucket["total"],
                "passed": bucket["passed"],
                "failed": bucket["failed"],
                "success_rate": rate,
                "case_pass_rate": case_rate,
                "failure_total": bucket["failure_total"],
                "failure_ci_issue": bucket["failure_ci_issue"],
                "failure_non_ci": bucket["failure_non_ci"],
                "failure_unset": bucket["failure_unset"],
                "category_counts": cat_by_date.get(dstr, {}),
                "non_ci_category_counts": non_ci_cat_by_date.get(dstr, {}),
            })
        return trends

    # ---- github urls ------------------------------------------------------

    @staticmethod
    def _github_run_url(run_id: int | None) -> str | None:
        if not run_id or not settings.GITHUB_OWNER or not settings.GITHUB_REPO:
            return None
        return f"https://github.com/{settings.GITHUB_OWNER}/{settings.GITHUB_REPO}/actions/runs/{run_id}"

    @staticmethod
    def _github_job_url(run_id: int | None, job_id: int | None) -> str | None:
        if not run_id or not job_id or not settings.GITHUB_OWNER or not settings.GITHUB_REPO:
            return None
        return f"https://github.com/{settings.GITHUB_OWNER}/{settings.GITHUB_REPO}/actions/runs/{run_id}/job/{job_id}"
