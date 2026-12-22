"""Idempotent migration for the standalone ``ci_analysis_evaluations`` table.

Each row represents one evaluable CI failure analysis snapshot together with
its human evaluation verdicts (``classification``, ``localization``, ``reason``).
Deleting a row removes it only from ``ci_analysis_evaluations`` without
affecting ``job_failure_analysis`` or ``daily_failure_records``.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime

from sqlalchemy import inspect, text

from infrastructure.core.config import settings
from infrastructure.db.base import engine

logger = logging.getLogger(__name__)
MIGRATION_VERSION = "20261221_ci_analysis_evaluations_backfill"

_CODE_RELATED_CATEGORIES = {"代码问题", "版本配套问题", "用例问题"}

_CREATE_TABLE_SQL = """
CREATE TABLE ci_analysis_evaluations (
    id INT NOT NULL AUTO_INCREMENT,
    analysis_id INT NULL,
    job_id BIGINT NOT NULL,
    run_id BIGINT NOT NULL,
    workflow_name VARCHAR(100) NOT NULL,
    job_name VARCHAR(500) NOT NULL,
    case_name VARCHAR(255) NOT NULL,
    branch VARCHAR(100) NULL,
    hardware VARCHAR(50) NULL,
    job_url VARCHAR(500) NULL,
    failure_date TIMESTAMP NOT NULL,
    analyzed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    llm_model VARCHAR(100) NULL,
    problem_category VARCHAR(50) NULL,
    secondary_categories JSON NULL,
    headline VARCHAR(500) NULL,
    pr_verdict VARCHAR(32) NULL,
    culprit_pr_url VARCHAR(500) NULL,
    candidate_prs JSON NULL,
    has_classification BOOLEAN NOT NULL DEFAULT 0,
    has_localization BOOLEAN NOT NULL DEFAULT 0,
    classification VARCHAR(16) NULL,
    localization VARCHAR(16) NULL,
    reason TEXT NULL,
    reviewer VARCHAR(255) NULL,
    evaluated_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY ix_ci_analysis_evaluations_analysis_id (analysis_id),
    KEY ix_ci_analysis_evaluations_job_id (job_id),
    KEY ix_ci_analysis_evaluations_run_id (run_id),
    KEY ix_ci_analysis_evaluations_workflow_name (workflow_name),
    KEY ix_ci_analysis_evaluations_failure_date (failure_date),
    KEY ix_ci_analysis_evaluations_analyzed_at (analyzed_at),
    KEY ix_ci_analysis_evaluations_problem_category (problem_category),
    CONSTRAINT fk_ci_analysis_eval_analysis
        FOREIGN KEY (analysis_id) REFERENCES job_failure_analysis (id)
        ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
"""


def _extract_case_name(job_name: str) -> str:
    raw = (job_name or "").strip()
    if "(" in raw and ")" in raw:
        inner = raw[raw.find("(") + 1 : raw.rfind(")")]
        parts = [p.strip() for p in inner.split(",") if p.strip()]
        if len(parts) >= 2:
            return parts[1][:255]
        if parts:
            return parts[0][:255]
    return raw[:255] or "unknown"


def _parse_json(value: object) -> dict:
    if isinstance(value, dict):
        return value
    if isinstance(value, (str, bytes)):
        try:
            loaded = json.loads(value)
            if isinstance(loaded, dict):
                return loaded
        except Exception:  # noqa: BLE001
            pass
    return {}


def _backfill_from_analyses(sync_conn, legacy_reviews: dict[int, dict]) -> int:
    inspector = inspect(sync_conn)
    if "job_failure_analysis" not in inspector.get_table_names():
        return 0

    rows = sync_conn.execute(
        text(
            """
            SELECT id, job_id, run_id, workflow_name, job_name, failure_date,
                   problem_category, root_cause_summary, llm_model,
                   evidence_ledger, created_at, updated_at
            FROM job_failure_analysis
            WHERE analysis_status IN ('completed', 'reused')
            ORDER BY failure_date ASC, id ASC
            """
        )
    ).mappings().all()

    default_repo = f"{settings.GITHUB_OWNER}/{settings.GITHUB_REPO}"
    inserted = 0
    now_utc = datetime.now(UTC).replace(tzinfo=None, microsecond=0)
    for row in rows:
        ledger = _parse_json(row.get("evidence_ledger"))
        cls = ledger.get("classification") if isinstance(ledger.get("classification"), dict) else {}
        loc = ledger.get("localization") if isinstance(ledger.get("localization"), dict) else {}

        raw_sec = cls.get("secondary_categories")
        secondary_categories = (
            [str(item).strip() for item in raw_sec if str(item).strip()]
            if isinstance(raw_sec, list)
            else []
        )

        raw_prs = loc.get("candidate_prs")
        candidate_prs: list[dict[str, str]] = []
        if isinstance(raw_prs, list):
            for pr in raw_prs:
                if not isinstance(pr, dict):
                    continue
                url = str(pr.get("url") or "").strip()
                if not url:
                    continue
                candidate_prs.append(
                    {
                        "url": url,
                        "title": str(pr.get("title") or "").strip(),
                        "confidence": str(pr.get("confidence") or "").strip(),
                    }
                )

        pr_verdict = str(cls.get("pr_verdict") or "").strip() or None
        culprit_pr_url = str(cls.get("culprit_pr_url") or "").strip() or None
        if culprit_pr_url and not any(pr["url"] == culprit_pr_url for pr in candidate_prs):
            candidate_prs.insert(0, {"url": culprit_pr_url, "title": "", "confidence": "high"})

        problem_category = (row.get("problem_category") or "").strip() or None
        has_classification = bool(problem_category or (cls.get("category") or "").strip())
        has_localization = bool(
            loc
            or candidate_prs
            or culprit_pr_url
            or (pr_verdict and pr_verdict != "not_applicable")
            or (problem_category in _CODE_RELATED_CATEGORIES)
            or "code" in secondary_categories
        )

        case_name = (
            str(ledger.get("case_name") or "").strip()
            or _extract_case_name(str(row.get("job_name") or ""))
        )[:255]
        branch = str(ledger.get("branch") or "").strip()[:100] or None
        hardware = str(ledger.get("hardware") or "").strip()[:50] or None
        job_url = (
            str(ledger.get("failure_url") or "").strip()
            or f"https://github.com/{default_repo}/actions/runs/{row['run_id']}/job/{row['job_id']}"
        )[:500]
        headline = str(cls.get("headline") or row.get("root_cause_summary") or "").strip()[:500] or None

        legacy = legacy_reviews.get(int(row["id"])) or {}
        sync_conn.execute(
            text(
                """
                INSERT INTO ci_analysis_evaluations (
                    analysis_id, job_id, run_id, workflow_name, job_name,
                    case_name, branch, hardware, job_url,
                    failure_date, analyzed_at, llm_model,
                    problem_category, secondary_categories, headline,
                    pr_verdict, culprit_pr_url, candidate_prs,
                    has_classification, has_localization,
                    classification, localization, reason, reviewer, evaluated_at, created_at
                ) VALUES (
                    :analysis_id, :job_id, :run_id, :workflow_name, :job_name,
                    :case_name, :branch, :hardware, :job_url,
                    :failure_date, :analyzed_at, :llm_model,
                    :problem_category, :secondary_categories, :headline,
                    :pr_verdict, :culprit_pr_url, :candidate_prs,
                    :has_classification, :has_localization,
                    :classification, :localization, :reason, :reviewer, :evaluated_at, :created_at
                )
                """
            ),
            {
                "analysis_id": row["id"],
                "job_id": row["job_id"],
                "run_id": row["run_id"],
                "workflow_name": str(row.get("workflow_name") or "")[:100],
                "job_name": str(row.get("job_name") or "")[:500],
                "case_name": case_name,
                "branch": branch,
                "hardware": hardware,
                "job_url": job_url,
                "failure_date": row.get("failure_date") or now_utc,
                "analyzed_at": row.get("updated_at") or row.get("created_at") or now_utc,
                "llm_model": (row.get("llm_model") or "")[:100] or None,
                "problem_category": problem_category,
                "secondary_categories": json.dumps(secondary_categories, ensure_ascii=False),
                "headline": headline,
                "pr_verdict": pr_verdict,
                "culprit_pr_url": culprit_pr_url,
                "candidate_prs": json.dumps(candidate_prs, ensure_ascii=False),
                "has_classification": 1 if has_classification else 0,
                "has_localization": 1 if has_localization else 0,
                "classification": legacy.get("classification"),
                "localization": legacy.get("localization"),
                "reason": legacy.get("reason"),
                "reviewer": legacy.get("reviewer"),
                "evaluated_at": legacy.get("updated_at"),
                "created_at": now_utc,
            },
        )
        inserted += 1
    return inserted


def _backfill_marker_exists(sync_conn, table_names: set[str]) -> bool:
    if "migration_history" not in table_names:
        return False
    row = sync_conn.execute(
        text("SELECT 1 FROM migration_history WHERE version = :version LIMIT 1"),
        {"version": MIGRATION_VERSION},
    ).first()
    return row is not None


def _record_backfill_marker(sync_conn, table_names: set[str]) -> None:
    if "migration_history" not in table_names:
        return
    if _backfill_marker_exists(sync_conn, table_names):
        return
    sync_conn.execute(
        text("INSERT INTO migration_history (version) VALUES (:version)"),
        {"version": MIGRATION_VERSION},
    )


def _migrate_sync(sync_conn) -> dict[str, int]:
    inspector = inspect(sync_conn)
    table_names = set(inspector.get_table_names())
    table_exists = "ci_analysis_evaluations" in table_names

    if table_exists:
        cols = {c["name"] for c in inspector.get_columns("ci_analysis_evaluations")}
        if "id" in cols and "case_name" in cols:
            if _backfill_marker_exists(sync_conn, table_names):
                return {"tables_created": 0, "upgraded": 0, "backfilled": 0}
            existing_count = int(
                sync_conn.execute(
                    text("SELECT COUNT(*) FROM ci_analysis_evaluations")
                ).scalar_one()
            )
            backfilled = 0
            if existing_count == 0:
                backfilled = _backfill_from_analyses(sync_conn, {})
            _record_backfill_marker(sync_conn, table_names)
            return {"tables_created": 0, "upgraded": 0, "backfilled": backfilled}

        # Upgrade from legacy narrow schema (analysis_id PK) to standalone table, preserving ratings.
        legacy_rows = sync_conn.execute(
            text(
                "SELECT analysis_id, classification, localization, reason, reviewer, updated_at "
                "FROM ci_analysis_evaluations"
            )
        ).mappings().all()
        legacy_reviews = {int(r["analysis_id"]): dict(r) for r in legacy_rows}
        sync_conn.execute(text("DROP TABLE ci_analysis_evaluations"))
        sync_conn.execute(text(_CREATE_TABLE_SQL))
        backfilled = _backfill_from_analyses(sync_conn, legacy_reviews)
        _record_backfill_marker(sync_conn, table_names)
        return {"tables_created": 0, "upgraded": 1, "backfilled": backfilled}

    sync_conn.execute(text(_CREATE_TABLE_SQL))
    backfilled = _backfill_from_analyses(sync_conn, {})
    _record_backfill_marker(sync_conn, table_names)
    return {"tables_created": 1, "upgraded": 0, "backfilled": backfilled}


async def run() -> dict[str, int]:
    async with engine.begin() as conn:
        stats = await conn.run_sync(_migrate_sync)
    logger.info("Applied ci_analysis_evaluations migration: %s", stats)
    return stats
