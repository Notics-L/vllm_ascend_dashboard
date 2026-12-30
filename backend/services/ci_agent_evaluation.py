"""Standalone Agent evaluation service for CI / Nightly failure analyses.

Completely decoupled from ``daily_pipeline`` and backed directly by the
``ci_analysis_evaluations`` table. Each completed CI failure analysis appends
an evaluation record that can be rated, filtered, and deleted independently of
``job_failure_analysis`` and ``daily_failure_records``.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import String, and_, cast, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from failure_analysis.pr_links import github_pr_url, reported_attribution
from infrastructure.core.config import settings
from infrastructure.persistence.models import (
    CIAnalysisEvaluation,
    JobFailureAnalysis,
)
from services.ci_run_sync import _extract_case_name_from_job
from services.problem_categories import resolve_special_category_names

Verdict = Literal["bingo", "garbage"]
RatingStatusFilter = Literal["all", "rated", "unrated", "garbage"]

_CODE_CATEGORY_NAMES = frozenset({"代码问题", "code"})
_UNCLASSIFIED_CATEGORY_NAMES = frozenset({"", "未能分类", "证据不足", "unclassified", "insufficient_evidence"})


def _is_code_issue_row(
    problem_category: str | None,
    secondary_categories: list[Any] | None,
    code_names: frozenset[str] = _CODE_CATEGORY_NAMES,
) -> bool:
    cat = (problem_category or "").strip()
    if cat in code_names:
        return True
    if isinstance(secondary_categories, list):
        for sec in secondary_categories:
            if str(sec or "").strip() in code_names:
                return True
    return False


def evaluate_ci_analysis_outcome(
    row: CIAnalysisEvaluation,
    *,
    code_names: frozenset[str] = _CODE_CATEGORY_NAMES,
    unclassified_names: frozenset[str] = _UNCLASSIFIED_CATEGORY_NAMES,
) -> tuple[str, str | None]:
    """Classify an evaluation row into (outcome, unlocated_reason).

    Business rules:
    1. Analysis failed / returned '未能分类' / '代码问题' without a confirmed PR link
       -> 'unlocated' (inherently counts as failed in accuracy calculation).
    2. '代码问题' (with a confirmed PR link) -> ONLY 'accurate' when BOTH
       classification == 'bingo' AND localization == 'bingo'; any 'garbage'
       means 'inaccurate'; otherwise 'pending'.
    3. Other categories -> 'garbage' on classification/localization means
       'inaccurate'; classification == 'bingo' means 'accurate'; else 'pending'.
    """
    cat = (row.problem_category or "").strip()
    secondary = row.secondary_categories if isinstance(row.secondary_categories, list) else []

    if not row.has_classification or cat in unclassified_names:
        reason = "分析失败" if not row.has_classification else (cat or "未能分类")
        return ("unlocated", reason)

    is_code = _is_code_issue_row(cat, secondary, code_names=code_names)
    _, culprit_url = reported_attribution(row.pr_verdict, row.culprit_pr_url)
    if is_code and not culprit_url:
        return ("unlocated", "代码问题未定位到具体 PR")

    if row.classification == "garbage" or row.localization == "garbage":
        return ("inaccurate", None)

    if is_code:
        if row.classification == "bingo" and row.localization == "bingo":
            return ("accurate", None)
        return ("pending", None)

    if row.classification == "bingo":
        return ("accurate", None)
    return ("pending", None)


def summarize_ci_evaluations(
    rows: list[CIAnalysisEvaluation],
    *,
    code_names: frozenset[str] = _CODE_CATEGORY_NAMES,
    unclassified_names: frozenset[str] = _UNCLASSIFIED_CATEGORY_NAMES,
) -> dict[str, Any]:
    """Compute overall Agent accuracy & breakdown directly from evaluation rows."""
    accurate = 0
    inaccurate = 0
    unlocated = 0
    pending = 0
    cls_rated = 0
    cls_bingo = 0
    loc_rated = 0
    loc_bingo = 0

    for row in rows:
        outcome, _ = evaluate_ci_analysis_outcome(
            row,
            code_names=code_names,
            unclassified_names=unclassified_names,
        )
        if outcome == "accurate":
            accurate += 1
        elif outcome == "inaccurate":
            inaccurate += 1
        elif outcome == "unlocated":
            unlocated += 1
        else:
            pending += 1

        if row.classification in ("bingo", "garbage"):
            cls_rated += 1
            if row.classification == "bingo":
                cls_bingo += 1
        if row.localization in ("bingo", "garbage"):
            loc_rated += 1
            if row.localization == "bingo":
                loc_bingo += 1

    counted = accurate + inaccurate + unlocated
    accuracy_rate = round(accurate / counted * 100, 1) if counted else None
    return {
        "total_records": len(rows),
        "counted": counted,
        "accurate": accurate,
        "inaccurate": inaccurate,
        "unlocated": unlocated,
        "pending": pending,
        "accuracy_rate": accuracy_rate,
        "classification_rated": cls_rated,
        "classification_accuracy": round(cls_bingo / cls_rated * 100, 1) if cls_rated else None,
        "localization_rated": loc_rated,
        "localization_accuracy": round(loc_bingo / loc_rated * 100, 1) if loc_rated else None,
    }


class CIEvaluationInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    classification: Verdict | None = None
    localization: Verdict | None = None
    reason: str = Field(default="", max_length=1000)
    previous_updated_at: str | None = None


class CIEvaluationConflict(Exception):
    """Raised when an evaluation row was modified concurrently."""


def _utc_now_seconds() -> datetime:
    # Match MySQL TIMESTAMP second precision so returned updated_at equals DB value.
    return datetime.now(UTC).replace(microsecond=0)


def _format_utc(value: datetime | None) -> str | None:
    if value is None:
        return None
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _serialize_review(row: CIAnalysisEvaluation) -> dict[str, Any] | None:
    if (
        row.classification is None
        and row.localization is None
        and not (row.reason or "").strip()
        and row.evaluated_at is None
    ):
        return None
    return {
        "classification": row.classification,
        "localization": row.localization,
        "reason": row.reason or "",
        "reviewer": row.reviewer or "",
        "updated_at": _format_utc(row.evaluated_at),
    }


def _extract_analysis_snapshot(analysis: JobFailureAnalysis) -> dict[str, Any]:
    raw_ledger = getattr(analysis, "evidence_ledger", None)
    ledger = raw_ledger if isinstance(raw_ledger, dict) else {}
    cls = ledger.get("classification") if isinstance(ledger.get("classification"), dict) else {}
    loc = ledger.get("localization") if isinstance(ledger.get("localization"), dict) else {}

    raw_secondary = cls.get("secondary_categories")
    secondary_categories = (
        [str(item).strip() for item in raw_secondary if str(item).strip()]
        if isinstance(raw_secondary, list)
        else []
    )

    raw_prs = loc.get("candidate_prs")
    candidate_prs: list[dict[str, str]] = []
    if isinstance(raw_prs, list):
        for pr in raw_prs:
            if not isinstance(pr, dict):
                continue
            url = github_pr_url(pr.get("url"))
            if not url:
                continue
            candidate_prs.append(
                {
                    "url": url,
                    "title": str(pr.get("title") or "").strip(),
                    "confidence": str(pr.get("confidence") or "").strip(),
                }
            )

    is_failed_run = (getattr(analysis, "analysis_status", None) or "").lower() == "failed"
    pr_verdict, culprit_pr_url = reported_attribution(
        None if is_failed_run else cls.get("pr_verdict"), cls.get("culprit_pr_url"),
    )
    raw_category = getattr(analysis, "problem_category", None)
    problem_category = None if is_failed_run else ((raw_category or "").strip() or None)
    has_classification = bool(
        not is_failed_run and (problem_category or (cls.get("category") or "").strip())
    )
    has_localization = bool(
        not is_failed_run
        and (
            loc
            or candidate_prs
            or culprit_pr_url
            or (pr_verdict and pr_verdict != "not_applicable")
            or _is_code_issue_row(problem_category, secondary_categories)
        )
    )

    default_repo = f"{settings.GITHUB_OWNER}/{settings.GITHUB_REPO}"
    job_name = getattr(analysis, "job_name", None) or ""
    run_id = getattr(analysis, "run_id", None) or 0
    job_id = getattr(analysis, "job_id", None) or 0
    case_name = (
        str(ledger.get("case_name") or "").strip()
        or (_extract_case_name_from_job(job_name) or "").strip()
        or job_name
    )[:255]
    branch = str(ledger.get("branch") or "").strip()[:100] or None
    hardware = str(ledger.get("hardware") or "").strip()[:50] or None
    job_url = (
        str(ledger.get("failure_url") or "").strip()
        or f"https://github.com/{default_repo}/actions/runs/{run_id}/job/{job_id}"
    )[:500]
    headline = (
        str(getattr(analysis, "error_message", None) or "分析失败").strip()[:500]
        if is_failed_run
        else (
            str(cls.get("headline") or getattr(analysis, "root_cause_summary", None) or "")
            .strip()[:500]
            or None
        )
    )

    return {
        "case_name": case_name,
        "branch": branch,
        "hardware": hardware,
        "job_url": job_url,
        "problem_category": problem_category,
        "secondary_categories": secondary_categories,
        "headline": headline,
        "pr_verdict": pr_verdict,
        "culprit_pr_url": culprit_pr_url,
        "candidate_prs": candidate_prs,
        "has_classification": has_classification,
        "has_localization": has_localization,
    }


def record_ci_analysis_evaluation(
    db: AsyncSession,
    *,
    analysis: JobFailureAnalysis,
) -> CIAnalysisEvaluation:
    """Append a standalone evaluation record into ``ci_analysis_evaluations``."""
    snap = _extract_analysis_snapshot(analysis)
    now_utc = _utc_now_seconds()
    entry = CIAnalysisEvaluation(
        analysis_id=getattr(analysis, "id", None),
        job_id=getattr(analysis, "job_id", None) or 0,
        run_id=getattr(analysis, "run_id", None) or 0,
        workflow_name=(getattr(analysis, "workflow_name", None) or "")[:100],
        job_name=(getattr(analysis, "job_name", None) or "")[:500],
        case_name=snap["case_name"],
        branch=snap["branch"],
        hardware=snap["hardware"],
        job_url=snap["job_url"],
        failure_date=getattr(analysis, "failure_date", None) or now_utc,
        analyzed_at=now_utc,
        llm_model=(getattr(analysis, "llm_model", None) or "")[:100] or None,
        problem_category=snap["problem_category"],
        secondary_categories=snap["secondary_categories"],
        headline=snap["headline"],
        pr_verdict=snap["pr_verdict"],
        culprit_pr_url=snap["culprit_pr_url"],
        candidate_prs=snap["candidate_prs"],
        has_classification=snap["has_classification"],
        has_localization=snap["has_localization"],
        created_at=now_utc,
    )
    db.add(entry)
    return entry


def _build_filters(
    *,
    start_date: date | None,
    end_date: date | None,
    keyword: str,
    category: str | None,
    rating_status: RatingStatusFilter,
    unclassified_names: frozenset[str] = _UNCLASSIFIED_CATEGORY_NAMES,
) -> list[Any]:
    if start_date and end_date and start_date > end_date:
        raise ValueError("开始日期不能晚于结束日期")

    filters: list[Any] = []
    if start_date:
        start_utc = datetime.combine(start_date, time.min) - timedelta(hours=8)
        filters.append(CIAnalysisEvaluation.failure_date >= start_utc)
    if end_date:
        end_utc = datetime.combine(end_date, time.min) + timedelta(days=1, hours=-8)
        filters.append(CIAnalysisEvaluation.failure_date < end_utc)

    kw = keyword.strip()
    if kw:
        filters.append(
            or_(
                CIAnalysisEvaluation.case_name.contains(kw, autoescape=True),
                CIAnalysisEvaluation.job_name.contains(kw, autoescape=True),
                CIAnalysisEvaluation.workflow_name.contains(kw, autoescape=True),
                cast(CIAnalysisEvaluation.run_id, String).contains(kw),
            )
        )

    cat = (category or "").strip()
    if cat:
        if cat in unclassified_names:
            non_empty_unclassified = tuple(sorted(name for name in unclassified_names if name))
            filters.append(CIAnalysisEvaluation.problem_category.in_(non_empty_unclassified))
        else:
            filters.append(CIAnalysisEvaluation.problem_category == cat)

    if rating_status == "rated":
        filters.append(
            or_(
                CIAnalysisEvaluation.classification.is_not(None),
                CIAnalysisEvaluation.localization.is_not(None),
            )
        )
    elif rating_status == "unrated":
        filters.append(
            and_(
                CIAnalysisEvaluation.classification.is_(None),
                CIAnalysisEvaluation.localization.is_(None),
            )
        )
    elif rating_status == "garbage":
        filters.append(
            or_(
                CIAnalysisEvaluation.classification == "garbage",
                CIAnalysisEvaluation.localization == "garbage",
            )
        )

    return filters


async def list_ci_evaluations(
    db: AsyncSession,
    *,
    page: int = 1,
    page_size: int = 20,
    start_date: date | None = None,
    end_date: date | None = None,
    keyword: str = "",
    category: str | None = None,
    rating_status: RatingStatusFilter = "all",
) -> dict[str, Any]:
    """Return server-paginated rows directly from ``ci_analysis_evaluations``."""
    code_names, unclassified_names = await resolve_special_category_names(db)
    filters = _build_filters(
        start_date=start_date,
        end_date=end_date,
        keyword=keyword,
        category=category,
        rating_status=rating_status,
        unclassified_names=unclassified_names,
    )

    total = int(
        (
            await db.execute(
                select(func.count(CIAnalysisEvaluation.id)).where(*filters)
            )
        ).scalar_one()
        or 0
    )

    offset = (page - 1) * page_size
    rows = (
        await db.execute(
            select(CIAnalysisEvaluation)
            .where(*filters)
            .order_by(
                CIAnalysisEvaluation.analyzed_at.desc(),
                CIAnalysisEvaluation.id.desc(),
            )
            .limit(page_size)
            .offset(offset)
        )
    ).scalars().all()

    default_repo = f"{settings.GITHUB_OWNER}/{settings.GITHUB_REPO}"
    items: list[dict[str, Any]] = []
    for row in rows:
        secondary = row.secondary_categories if isinstance(row.secondary_categories, list) else []
        candidate_prs = row.candidate_prs if isinstance(row.candidate_prs, list) else []
        pr_verdict, culprit_pr_url = reported_attribution(row.pr_verdict, row.culprit_pr_url)
        outcome, unlocated_reason = evaluate_ci_analysis_outcome(
            row,
            code_names=code_names,
            unclassified_names=unclassified_names,
        )
        items.append(
            {
                "id": row.id,
                "analysis_id": row.analysis_id,
                "job_id": row.job_id,
                "run_id": row.run_id,
                "run_url": f"https://github.com/{default_repo}/actions/runs/{row.run_id}",
                "job_url": row.job_url
                or f"https://github.com/{default_repo}/actions/runs/{row.run_id}/job/{row.job_id}",
                "workflow_name": row.workflow_name,
                "job_name": row.job_name,
                "case_name": row.case_name,
                "branch": row.branch,
                "hardware": row.hardware,
                "failure_date": _format_utc(row.failure_date),
                "analyzed_at": _format_utc(row.analyzed_at),
                "llm_model": row.llm_model,
                "problem_category": row.problem_category,
                "secondary_categories": secondary,
                "headline": row.headline or "",
                "pr_verdict": pr_verdict,
                "culprit_pr_url": culprit_pr_url,
                "candidate_prs": candidate_prs,
                "has_classification": bool(row.has_classification),
                "has_localization": bool(row.has_localization),
                "outcome": outcome,
                "unlocated_reason": unlocated_reason,
                "review": _serialize_review(row),
            }
        )

    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": items,
    }


async def save_ci_evaluation(
    db: AsyncSession,
    *,
    eval_id: int,
    body: CIEvaluationInput,
    reviewer: str,
) -> dict[str, Any] | None:
    """Update or clear human ratings on a ``ci_analysis_evaluations`` record."""
    row = await db.get(CIAnalysisEvaluation, eval_id, with_for_update=True)
    if row is None:
        raise LookupError("找不到对应的评价记录")

    if body.classification and not row.has_classification:
        raise ValueError("本次分析没有返回问题分类结果")
    if body.localization and not row.has_localization:
        raise ValueError("本次分析不涉及 PR 定位结果")

    current_updated = _format_utc(row.evaluated_at)
    if body.previous_updated_at != current_updated:
        raise CIEvaluationConflict("评价已被其他人修改，请刷新后重新评价")

    if not body.classification and not body.localization and not body.reason:
        row.classification = None
        row.localization = None
        row.reason = None
        row.reviewer = None
        row.evaluated_at = None
        await db.commit()
        return None

    row.classification = body.classification
    row.localization = body.localization
    row.reason = body.reason or None
    row.reviewer = reviewer
    row.evaluated_at = _utc_now_seconds()

    payload = _serialize_review(row)
    await db.commit()
    return payload


async def delete_ci_evaluations(
    db: AsyncSession,
    *,
    ids: list[int],
) -> int:
    """Delete one or more rows from ``ci_analysis_evaluations``."""
    unique_ids = sorted({int(i) for i in ids if int(i) > 0})
    if not unique_ids:
        return 0
    result = await db.execute(
        delete(CIAnalysisEvaluation).where(CIAnalysisEvaluation.id.in_(unique_ids))
    )
    await db.commit()
    return int(result.rowcount or 0)
