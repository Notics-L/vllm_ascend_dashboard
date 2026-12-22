"""Idempotent migration to simplify nightly_test_cases into a latest-only case table.

Changes:
- Removes historical snapshot column ``report_date`` and redundant columns
  (``workflow_name``, ``display_name``, ``deployment_type``, ``owner``, ``notes``, ``enabled``).
- Adds ``hardware``, ``section``, ``node_size``, ``runner_os``, ``run_on_recipe`` and widens ``test_model`` to TEXT.
- Preserves existing non-empty ``model_fo`` values into ``model_fo_mappings`` keyed by case name.
- Deduplicates rows to keep only the latest row per ``(source_branch, hardware, job_name)``.
- Replaces legacy unique indexes with ``uq_nightly_test_case_branch_hw_job``.
"""

from __future__ import annotations

import logging
import re

from sqlalchemy import inspect, text

from infrastructure.db.base import engine

logger = logging.getLogger(__name__)

_LEGACY_COLUMNS = (
    "report_date",
    "workflow_name",
    "display_name",
    "deployment_type",
    "owner",
    "notes",
    "enabled",
)

_LEGACY_INDEXES = (
    "uq_nightly_test_case_date_branch_wf_job",
    "uq_nightly_test_case_workflow_job",
    "ix_nightly_test_cases_report_date",
    "ix_nightly_test_cases_workflow_name",
    "ix_nightly_test_cases_enabled",
)


def _derive_hardware(workflow_name: str | None) -> str:
    raw = (workflow_name or "").strip()
    if raw.lower().startswith("nightly-"):
        return raw[len("nightly-") :].strip()
    return raw


def _derive_section_and_size(deployment_type: str | None) -> tuple[str, int]:
    dep = (deployment_type or "").strip().lower()
    if dep.startswith("multi-node-"):
        m = re.search(r"(\d+)$", dep)
        size = int(m.group(1)) if m else 2
        return ("double_node" if size == 2 else "multi_node"), size
    if dep == "multi-node":
        return "multi_node", 2
    return "single_node", 1


def _migrate_sync(sync_conn) -> dict[str, int]:
    inspector = inspect(sync_conn)
    if "nightly_test_cases" not in inspector.get_table_names():
        return {"columns_added": 0, "columns_dropped": 0, "deduped": 0}

    cols = {c["name"]: c for c in inspector.get_columns("nightly_test_cases")}
    columns_added = 0
    columns_dropped = 0
    deduped = 0

    # 1) Add new columns
    new_cols = [
        ("hardware", "VARCHAR(50) NOT NULL DEFAULT ''"),
        ("section", "VARCHAR(50) NOT NULL DEFAULT 'single_node'"),
        ("node_size", "INT NOT NULL DEFAULT 1"),
        ("runner_os", "VARCHAR(150) NULL"),
        ("run_on_recipe", "BOOLEAN NOT NULL DEFAULT 0"),
    ]
    for col_name, col_def in new_cols:
        if col_name not in cols:
            sync_conn.execute(
                text(f"ALTER TABLE nightly_test_cases ADD COLUMN {col_name} {col_def}")
            )
            columns_added += 1

    # 2) Widen test_model to TEXT so accuracy group model lists never truncate
    if "test_model" in cols:
        col_type_str = str(cols["test_model"]["type"]).lower()
        if "text" not in col_type_str:
            sync_conn.execute(
                text("ALTER TABLE nightly_test_cases MODIFY COLUMN test_model TEXT NULL")
            )

    # 3) Preserve existing non-empty model_fo into model_fo_mappings keyed by case name
    #    before historical snapshot rows are deduplicated.
    has_wf = "workflow_name" in cols
    has_dep = "deployment_type" in cols
    has_rd = "report_date" in cols

    if "model_fo_mappings" in inspector.get_table_names():
        order_col = "report_date DESC, id DESC" if has_rd else "id DESC"
        fo_rows = sync_conn.execute(
            text(
                f"SELECT job_name, model_fo FROM nightly_test_cases "
                f"WHERE model_fo IS NOT NULL AND TRIM(model_fo) != '' "
                f"ORDER BY {order_col}"
            )
        ).mappings().all()
        seen_keys: set[str] = set()
        for row in fo_rows:
            key = (row.get("job_name") or "").strip().casefold()[:255]
            fo = (row.get("model_fo") or "").strip()[:100]
            if not key or not fo or key in seen_keys:
                continue
            seen_keys.add(key)
            existing_map = sync_conn.execute(
                text("SELECT id FROM model_fo_mappings WHERE model_key = :k LIMIT 1"),
                {"k": key},
            ).scalar_one_or_none()
            if existing_map is None:
                sync_conn.execute(
                    text(
                        "INSERT INTO model_fo_mappings (model_key, model_fo) "
                        "VALUES (:k, :fo)"
                    ),
                    {"k": key, "fo": fo},
                )

    # 4) Deduplicate rows FIRST keeping only the latest row per
    #    (source_branch, hardware, job_name) so backfill only updates surviving rows.
    order_col = "report_date DESC, id DESC" if has_rd else "id DESC"
    dedupe_fields = ["id", "source_branch", "hardware", "job_name"]
    if has_wf:
        dedupe_fields.append("workflow_name")
    all_rows = sync_conn.execute(
        text(
            f"SELECT {', '.join(dedupe_fields)} FROM nightly_test_cases "
            f"ORDER BY {order_col}"
        )
    ).mappings().all()
    seen_cases: set[tuple[str, str, str]] = set()
    ids_to_delete: list[int] = []
    for row in all_rows:
        hw = (row.get("hardware") or "").strip()
        if not hw and has_wf:
            hw = _derive_hardware(row.get("workflow_name"))[:50]
        case_key = (
            (row.get("source_branch") or "main").strip().casefold(),
            hw.casefold(),
            (row.get("job_name") or "").strip().casefold(),
        )
        if case_key in seen_cases:
            ids_to_delete.append(int(row["id"]))
        else:
            seen_cases.add(case_key)
    if ids_to_delete:
        # Delete in chunks to stay within MySQL parameter limits
        chunk_size = 500
        for i in range(0, len(ids_to_delete), chunk_size):
            chunk = ids_to_delete[i : i + chunk_size]
            placeholders = ", ".join(str(x) for x in chunk)
            sync_conn.execute(
                text(f"DELETE FROM nightly_test_cases WHERE id IN ({placeholders})")
            )
        deduped = len(ids_to_delete)

    # 5) Backfill hardware / section / node_size from legacy columns on surviving rows only
    if has_wf or has_dep:
        select_fields = ["id", "hardware"]
        if has_wf:
            select_fields.append("workflow_name")
        if has_dep:
            select_fields.append("deployment_type")
        rows = sync_conn.execute(
            text(f"SELECT {', '.join(select_fields)} FROM nightly_test_cases")
        ).mappings().all()
        for row in rows:
            updates: dict[str, object] = {}
            if has_wf and not (row.get("hardware") or "").strip():
                updates["hardware"] = _derive_hardware(row.get("workflow_name"))[:50]
            if has_dep:
                sec, size = _derive_section_and_size(row.get("deployment_type"))
                updates["section"] = sec
                updates["node_size"] = size
            if updates:
                set_clause = ", ".join(f"{k} = :{k}" for k in updates)
                updates["id"] = row["id"]
                sync_conn.execute(
                    text(f"UPDATE nightly_test_cases SET {set_clause} WHERE id = :id"),
                    updates,
                )

    # 6) Drop legacy indexes before dropping columns
    existing_indexes = {idx["name"] for idx in inspector.get_indexes("nightly_test_cases")}
    existing_uniques = {uc["name"] for uc in inspector.get_unique_constraints("nightly_test_cases")}
    all_idx = existing_indexes | existing_uniques
    for idx_name in _LEGACY_INDEXES:
        if idx_name in all_idx:
            sync_conn.execute(text(f"ALTER TABLE nightly_test_cases DROP INDEX `{idx_name}`"))

    # 7) Drop legacy columns
    refreshed_cols = {c["name"] for c in inspect(sync_conn).get_columns("nightly_test_cases")}
    for col_name in _LEGACY_COLUMNS:
        if col_name in refreshed_cols:
            sync_conn.execute(text(f"ALTER TABLE nightly_test_cases DROP COLUMN `{col_name}`"))
            columns_dropped += 1

    # 8) Ensure new unique constraint and hardware index exist
    final_inspector = inspect(sync_conn)
    final_idx = {idx["name"] for idx in final_inspector.get_indexes("nightly_test_cases")} | {
        uc["name"] for uc in final_inspector.get_unique_constraints("nightly_test_cases")
    }
    if "ix_nightly_test_cases_hardware" not in final_idx:
        sync_conn.execute(
            text("ALTER TABLE nightly_test_cases ADD INDEX ix_nightly_test_cases_hardware (hardware)")
        )
    if "uq_nightly_test_case_branch_hw_job" not in final_idx:
        sync_conn.execute(
            text(
                "ALTER TABLE nightly_test_cases "
                "ADD UNIQUE INDEX uq_nightly_test_case_branch_hw_job "
                "(source_branch, hardware, job_name(255))"
            )
        )

    return {
        "columns_added": columns_added,
        "columns_dropped": columns_dropped,
        "deduped": deduped,
    }


async def run() -> dict[str, int]:
    async with engine.begin() as conn:
        stats = await conn.run_sync(_migrate_sync)
    logger.info("Applied simplify_nightly_test_cases migration: %s", stats)
    return stats
