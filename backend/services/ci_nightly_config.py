"""Read, sync, and edit Nightly test cases backed by `nightly_test_cases` and `model_fo_mappings`."""

from __future__ import annotations

import asyncio
import csv
import io
import logging
import re
from datetime import UTC, datetime
from typing import Any

import httpx
import yaml
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from sqlalchemy import and_, delete, distinct, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients.github_cache import get_github_cache_for_repo
from infrastructure.clients.github_http import GitHubAsyncClient
from infrastructure.core.github_credentials import global_github_credential
from infrastructure.persistence.models import DailyFailureRecord, NightlyTestCase
from services.ci_run_sync import _extract_case_name_from_job, parse_repo_owner_name
from services.ci_workflow_watch import get_watch_config
from tooling.model_fo_mapping import (
    load_model_fo_and_pl_mappings,
    lookup_case_model_fo,
    lookup_case_pl,
    set_case_model_fo_and_pl_mapping,
    set_case_model_fo_mapping,
    set_case_pl_mapping,
)
from tooling.parsers.nightly_config_parser import (
    CONFIG_PATH,
    NightlyConfigParser,
)

logger = logging.getLogger(__name__)

HARDWARE_LABELS = {
    "a2": "A2",
    "a3": "A3",
    "a3-560t": "A3-560T",
    "a5": "A5",
    "310p": "310P",
}

SECTION_LABELS = {
    "single_node": "单机",
    "multi_node": "多机",
    "double_node": "双机",
    "multi_card": "多卡",
    "accuracy": "精度",
}

NIGHTLY_CASE_EXPORT_HEADERS = (
    "用例名称",
    "覆盖机型",
    "测试配置",
    "Runner",
    "模型FO",
    "PL",
    "run-on-recipe",
)

_IMPORT_HEADER_ALIASES: dict[str, str] = {
    "用例名称": "name",
    "模型fo": "model_fo",
    "模型 fo": "model_fo",
    "model_fo": "model_fo",
    "pl": "pl",
    "责任组pl": "pl",
    "责任组 pl": "pl",
    "owner_group_pl": "pl",
}


def hardware_from_workflow_name(workflow_name: str | None) -> str:
    """Derive canonical hardware label (e.g. A3-560T) from a Nightly workflow name."""
    raw = (workflow_name or "").strip()
    if raw.lower().startswith("nightly-"):
        raw = raw[len("nightly-") :].strip()
    return HARDWARE_LABELS.get(raw.lower(), raw)


def parse_branch_patterns(patterns_str: str | None) -> list[str]:
    """Split newline-separated branch regular expressions into clean patterns."""
    raw = (patterns_str or "").strip()
    if not raw:
        return []
    return [line.strip() for line in raw.splitlines() if line.strip()]


def matches_branch_patterns(branch: str, patterns_str: str | None) -> bool:
    """Return True if ``branch`` matches any configured regular expression."""
    name = (branch or "").strip()
    patterns = parse_branch_patterns(patterns_str)
    if not name or not patterns:
        return False
    for pattern in patterns:
        try:
            if re.search(pattern, name):
                return True
        except re.error:
            continue
    return False


async def _fetch_github_branch_names(db: AsyncSession, repository: str) -> list[str]:
    """Fetch repository branch names from GitHub API (best-effort, fail-fast)."""
    _ = db
    cred = global_github_credential(prefer_environment=True)
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    branches: list[str] = []
    endpoint = f"/repos/{repository}/branches"
    try:
        async with GitHubAsyncClient(
            audit_source="ci_nightly_config",
            credential=cred,
            timeout=15.0,
        ) as client:
            for page in range(1, 4):
                resp = await client.get(endpoint, params={"per_page": 100, "page": page}, headers=headers)
                if resp.status_code == 401 and cred:
                    async with GitHubAsyncClient(
                        audit_source="ci_nightly_config",
                        credential=global_github_credential(candidate=""),
                        timeout=15.0,
                    ) as anon_client:
                        resp = await anon_client.get(endpoint, params={"per_page": 100, "page": page}, headers=headers)
                if resp.status_code != 200:
                    break
                payload = resp.json()
                if not isinstance(payload, list) or not payload:
                    break
                for entry in payload:
                    if isinstance(entry, dict) and entry.get("name"):
                        branches.append(str(entry["name"]))
                if len(payload) < 100:
                    break
    except Exception as exc:  # noqa: BLE001
        logger.debug("GitHub branch listing failed for %s: %s", repository, exc)
    return branches


async def resolve_nightly_sync_branches(
    db: AsyncSession,
    repository: str | None,
    patterns_str: str | None,
    *,
    fetch_github: bool = False,
) -> list[str]:
    """Return repository branches matching regex ``patterns_str``, ordered with ``main`` first."""
    if not (repository or "").strip() or not parse_branch_patterns(patterns_str):
        return []
    candidates: set[str] = {"main"}

    db_branches = (
        await db.execute(select(distinct(NightlyTestCase.source_branch)))
    ).scalars().all()
    for b in db_branches:
        if b:
            candidates.add(str(b))

    try:
        owner, repo = parse_repo_owner_name(repository)
        cache = get_github_cache_for_repo(owner, repo)
        if cache._is_repo_cloned():
            for b in cache.get_remote_branches(""):
                if b:
                    candidates.add(b)
    except Exception:  # noqa: BLE001
        pass

    if fetch_github:
        for b in await _fetch_github_branch_names(db, repository):
            candidates.add(b)

    matched = [b for b in candidates if matches_branch_patterns(b, patterns_str)]
    other = sorted((b for b in matched if b != "main"), reverse=True)
    return (["main"] if "main" in matched else []) + other


async def prune_unmatched_nightly_branches(
    db: AsyncSession,
    patterns_str: str | None,
) -> int:
    """Remove Nightly cases whose branch does not match ``patterns_str``."""
    db_branches = (
        await db.execute(select(distinct(NightlyTestCase.source_branch)))
    ).scalars().all()
    unmatched = [
        str(b) for b in db_branches if b and not matches_branch_patterns(str(b), patterns_str)
    ]
    if not unmatched:
        return 0
    res = await db.execute(
        delete(NightlyTestCase).where(NightlyTestCase.source_branch.in_(unmatched))
    )
    return int(getattr(res, "rowcount", 0) or 0)


def parse_nightly_yaml_cases(raw_yaml: str, *, source_branch: str = "main") -> list[dict[str, Any]]:
    """Parse `.github/workflows/configs/nightly_config.yaml` into unified Nightly case dicts.

    Accuracy groups are kept as one row per group (instead of expanding model_list).
    """
    parsed = NightlyConfigParser.parse_content(raw_yaml, source_branch=source_branch)
    raw_doc = yaml.safe_load(raw_yaml) or {}

    items: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()

    for case in parsed:
        if case.section == "accuracy":
            continue
        hw_label = HARDWARE_LABELS.get(case.hardware.lower(), case.hardware.upper())
        key = (hw_label, case.name)
        if key in seen:
            continue
        seen.add(key)
        items.append({
            "hardware": hw_label,
            "section": case.section,
            "node_size": case.size or 1,
            "job_name": case.name,
            "test_model": case.model_path or "",
            "models": [],
            "runner_os": case.runner_os or "",
            "run_on_recipe": case.run_on_recipe,
        })

    if isinstance(raw_doc, dict):
        for hw_key in ("a2", "a3", "a3-560t", "a5", "310p"):
            hw_data = raw_doc.get(hw_key)
            if not isinstance(hw_data, dict):
                continue
            acc_data = hw_data.get("accuracy")
            if not isinstance(acc_data, dict):
                continue
            hw_label = HARDWARE_LABELS.get(hw_key, hw_key.upper())
            for sub in ("nightly", "pr_only"):
                group_list = acc_data.get(sub)
                if not isinstance(group_list, list):
                    continue
                for group in group_list:
                    if not isinstance(group, dict):
                        continue
                    group_name = str(group.get("name") or "").strip()
                    if not group_name or (hw_label, group_name) in seen:
                        continue
                    seen.add((hw_label, group_name))
                    models = [str(m).strip() for m in (group.get("model_list") or []) if str(m).strip()]
                    items.append({
                        "hardware": hw_label,
                        "section": "accuracy",
                        "node_size": 1,
                        "job_name": group_name,
                        "test_model": ", ".join(models),
                        "models": models,
                        "runner_os": str(group.get("os") or ""),
                        "run_on_recipe": group.get("run-on-recipe") is True,
                    })

    items.sort(key=lambda x: (x["hardware"], x["job_name"]))
    return items


async def sync_nightly_cases_from_yaml_content(
    db: AsyncSession,
    *,
    branch: str,
    raw_yaml: str,
) -> dict[str, int]:
    """Upsert latest Nightly cases for ``branch`` and prune cases removed from YAML.

    Model FO is populated strictly from ``model_fo_mappings`` keyed by ``job_name``.
    """
    ref = (branch or "main").strip() or "main"
    parsed_cases = parse_nightly_yaml_cases(raw_yaml, source_branch=ref)
    if not parsed_cases:
        return {"created": 0, "updated": 0, "deleted": 0, "total": 0}

    fo_map, pl_map = await load_model_fo_and_pl_mappings(db)
    existing_rows = (
        await db.execute(
            select(NightlyTestCase).where(NightlyTestCase.source_branch == ref)
        )
    ).scalars().all()
    existing_by_key = {(row.hardware, row.job_name): row for row in existing_rows}

    synced_now = datetime.now(UTC).replace(tzinfo=None)
    parsed_keys: set[tuple[str, str]] = set()
    created = 0
    updated = 0

    for item in parsed_cases:
        key = (item["hardware"], item["job_name"])
        parsed_keys.add(key)
        mapped_fo = lookup_case_model_fo(fo_map, item["job_name"])
        mapped_pl = lookup_case_pl(pl_map, item["job_name"])
        existing = existing_by_key.get(key)
        if existing is None:
            db.add(
                NightlyTestCase(
                    source_branch=ref,
                    job_name=item["job_name"],
                    hardware=item["hardware"],
                    section=item["section"],
                    node_size=item["node_size"],
                    test_model=item["test_model"],
                    runner_os=item["runner_os"],
                    run_on_recipe=item["run_on_recipe"],
                    model_fo=mapped_fo,
                    pl=mapped_pl,
                    created_at=synced_now,
                    updated_at=synced_now,
                )
            )
            created += 1
        else:
            existing.section = item["section"]
            existing.node_size = item["node_size"]
            existing.test_model = item["test_model"]
            existing.runner_os = item["runner_os"]
            existing.run_on_recipe = item["run_on_recipe"]
            if mapped_fo is not None:
                existing.model_fo = mapped_fo
            if mapped_pl is not None:
                existing.pl = mapped_pl
            existing.updated_at = synced_now
            updated += 1

    stale_ids = [
        row.id for key, row in existing_by_key.items() if key not in parsed_keys
    ]
    deleted = 0
    if stale_ids:
        res = await db.execute(
            delete(NightlyTestCase).where(NightlyTestCase.id.in_(stale_ids))
        )
        deleted = int(getattr(res, "rowcount", 0) or 0)

    return {
        "created": created,
        "updated": updated,
        "deleted": deleted,
        "total": len(parsed_cases),
    }


async def _fetch_yaml_from_github(
    db: AsyncSession,
    repository: str,
    branch: str,
) -> str | None:
    _ = db
    cred = global_github_credential(prefer_environment=True)
    headers = {
        "Accept": "application/vnd.github.raw",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    endpoint = f"/repos/{repository}/contents/{CONFIG_PATH}"
    for attempt in range(2):
        try:
            async with GitHubAsyncClient(
                audit_source="ci_nightly_config",
                credential=cred,
                timeout=15.0,
            ) as client:
                resp = await client.get(endpoint, params={"ref": branch}, headers=headers)
                if resp.status_code == 401 and cred:
                    async with GitHubAsyncClient(
                        audit_source="ci_nightly_config",
                        credential=global_github_credential(candidate=""),
                        timeout=15.0,
                    ) as anon_client:
                        resp = await anon_client.get(endpoint, params={"ref": branch}, headers=headers)
                if resp.status_code == 404:
                    return None
                resp.raise_for_status()
                return resp.text
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code in (403, 404):
                return None
            if attempt == 0:
                await asyncio.sleep(0.5)
        except Exception as exc:  # noqa: BLE001
            logger.debug(
                "GitHub YAML fetch attempt %d failed (%s@%s): %s",
                attempt + 1,
                repository,
                branch,
                exc,
            )
            if attempt == 0:
                await asyncio.sleep(0.5)
    return None


_NODE_SIZE_LABELS: dict[int, str] = {
    2: "双机",
    3: "三机",
    4: "四机",
    8: "八机",
}


def _format_coverage_model(item: dict[str, Any]) -> str:
    hw = str(item.get("hardware") or "").strip()
    section = str(item.get("section") or "").strip()
    size = int(item.get("size") or 1)
    if section in ("double_node", "multi_node"):
        if size > 1:
            return f"{hw}{_NODE_SIZE_LABELS.get(size, f'{size}机')}"
        return f"{hw}多机"
    return f"{hw}单机"


def _serialize_case_row(
    row: NightlyTestCase,
    fo_map: dict[str, str],
    pl_map: dict[str, str] | None = None,
) -> dict[str, Any]:
    test_model = row.test_model or ""
    models = (
        [m.strip() for m in test_model.split(",") if m.strip()]
        if row.section == "accuracy"
        else []
    )
    resolved_fo = lookup_case_model_fo(fo_map, row.job_name)
    if resolved_fo is None:
        resolved_fo = (row.model_fo or "").strip()
    resolved_pl = lookup_case_pl(pl_map or {}, row.job_name)
    if resolved_pl is None:
        resolved_pl = (getattr(row, "pl", None) or "").strip()
    return {
        "key": f"{row.hardware}::{row.job_name}",
        "workflow": row.workflow_name,
        "hardware": row.hardware,
        "section": row.section,
        "section_label": SECTION_LABELS.get(row.section, row.section),
        "deployment": row.deployment_type,
        "name": row.job_name,
        "model_path": test_model,
        "models": models,
        "runner_os": row.runner_os or "",
        "run_on_recipe": row.run_on_recipe,
        "size": row.node_size or 1,
        "model_fo": resolved_fo,
        "pl": resolved_pl,
    }


async def _query_filtered_nightly_cases(
    db: AsyncSession,
    *,
    ref: str,
    coverage: str,
    keyword: str,
    fo_map: dict[str, str],
    pl_map: dict[str, str],
) -> tuple[list[str], str | None, list[Any], bool]:
    """Build coverage options, synced_at, and SQLAlchemy WHERE clauses for a Nightly branch."""
    coverage_options: list[str] = []
    seen_coverages: set[str] = set()
    combos_by_cov: dict[str, list[tuple[str, str, int]]] = {}
    synced_at: str | None = None
    where_clauses: list[Any] = [NightlyTestCase.source_branch == ref]
    empty_result = False

    if not ref:
        return coverage_options, synced_at, where_clauses, True

    combo_rows = (
        await db.execute(
            select(
                NightlyTestCase.hardware,
                NightlyTestCase.section,
                NightlyTestCase.node_size,
            )
            .where(NightlyTestCase.source_branch == ref)
            .distinct()
            .order_by(
                NightlyTestCase.hardware,
                NightlyTestCase.section,
                NightlyTestCase.node_size,
            )
        )
    ).all()
    for hw, sec, sz in combo_rows:
        combo = (hw or "", sec or "single_node", int(sz or 1))
        cov = _format_coverage_model({"hardware": combo[0], "section": combo[1], "size": combo[2]})
        if cov not in seen_coverages:
            seen_coverages.add(cov)
            coverage_options.append(cov)
        combos_by_cov.setdefault(cov, []).append(combo)

    latest_ts = (
        await db.execute(
            select(
                func.max(func.coalesce(NightlyTestCase.updated_at, NightlyTestCase.created_at))
            ).where(NightlyTestCase.source_branch == ref)
        )
    ).scalar_one_or_none()
    if latest_ts is not None:
        synced_at = (
            latest_ts.replace(tzinfo=UTC)
            if latest_ts.tzinfo is None
            else latest_ts.astimezone(UTC)
        ).isoformat()

    cov_filter = (coverage or "").strip()
    kw_filter = (keyword or "").strip().lower()

    if cov_filter:
        matched_combos = combos_by_cov.get(cov_filter, [])
        if not matched_combos:
            empty_result = True
        else:
            where_clauses.append(
                or_(
                    *(
                        and_(
                            NightlyTestCase.hardware == hw,
                            NightlyTestCase.section == sec,
                            NightlyTestCase.node_size == sz,
                        )
                        for hw, sec, sz in matched_combos
                    )
                )
            )

    if not empty_result and kw_filter:
        kw_clauses: list[Any] = [
            func.lower(NightlyTestCase.job_name).contains(kw_filter, autoescape=True),
            and_(
                NightlyTestCase.run_on_recipe.is_(True),
                func.lower(NightlyTestCase.job_name + "-Recipe").contains(kw_filter, autoescape=True),
            ),
            func.lower(func.coalesce(NightlyTestCase.test_model, "")).contains(
                kw_filter, autoescape=True
            ),
            func.lower(func.coalesce(NightlyTestCase.model_fo, "")).contains(
                kw_filter, autoescape=True
            ),
            func.lower(func.coalesce(NightlyTestCase.pl, "")).contains(
                kw_filter, autoescape=True
            ),
            func.lower(func.coalesce(NightlyTestCase.runner_os, "")).contains(
                kw_filter, autoescape=True
            ),
        ]
        for cov_label, combos in combos_by_cov.items():
            if kw_filter in cov_label.lower():
                for hw, sec, sz in combos:
                    kw_clauses.append(
                        and_(
                            NightlyTestCase.hardware == hw,
                            NightlyTestCase.section == sec,
                            NightlyTestCase.node_size == sz,
                        )
                    )
        matched_case_keys = sorted(
            {
                *(k for k, v in fo_map.items() if kw_filter in (v or "").lower()),
                *(k for k, v in pl_map.items() if kw_filter in (v or "").lower()),
            }
        )
        if matched_case_keys:
            for i in range(0, len(matched_case_keys), 500):
                kw_clauses.append(
                    func.lower(NightlyTestCase.job_name).in_(matched_case_keys[i : i + 500])
                )
        where_clauses.append(or_(*kw_clauses))

    return coverage_options, synced_at, where_clauses, empty_result


async def get_nightly_config_cases(
    db: AsyncSession,
    *,
    branch: str = "",
    coverage: str = "",
    keyword: str = "",
    page: int = 1,
    page_size: int = 20,
) -> dict[str, Any]:
    """Read latest Nightly cases strictly from `nightly_test_cases` + `model_fo_mappings` with server-side filtering & pagination."""
    watch_cfg = await get_watch_config(db)
    repository = (watch_cfg.defaultRepository or "").strip()
    patterns_str = watch_cfg.nightlySyncBranchPatterns
    safe_page = max(1, int(page or 1))
    safe_page_size = max(1, min(200, int(page_size or 20)))

    if not repository or not parse_branch_patterns(patterns_str):
        return {
            "repository": repository,
            "branch": "",
            "config_path": CONFIG_PATH,
            "github_url": "",
            "source": "unconfigured",
            "fetched_at": datetime.now(UTC).isoformat(),
            "synced_at": None,
            "branches": [],
            "coverage_options": [],
            "page": safe_page,
            "page_size": safe_page_size,
            "total": 0,
            "items": [],
        }

    owner, repo = parse_repo_owner_name(repository)
    branches = await resolve_nightly_sync_branches(db, repository, patterns_str, fetch_github=False)
    requested = (branch or "").strip()
    if requested and requested in branches:
        ref = requested
    elif branches:
        ref = branches[0]
    else:
        ref = ""

    fo_map, pl_map = await load_model_fo_and_pl_mappings(db)
    coverage_options, synced_at, where_clauses, empty_result = await _query_filtered_nightly_cases(
        db,
        ref=ref,
        coverage=coverage,
        keyword=keyword,
        fo_map=fo_map,
        pl_map=pl_map,
    )
    total = 0
    paged_items: list[dict[str, Any]] = []

    if not empty_result:
        total = int(
            (
                await db.execute(
                    select(func.count(NightlyTestCase.id)).where(*where_clauses)
                )
            ).scalar_one()
            or 0
        )
        offset = (safe_page - 1) * safe_page_size
        page_rows = list(
            (
                await db.execute(
                    select(NightlyTestCase)
                    .where(*where_clauses)
                    .order_by(
                        NightlyTestCase.hardware,
                        NightlyTestCase.job_name,
                        NightlyTestCase.id,
                    )
                    .offset(offset)
                    .limit(safe_page_size)
                )
            ).scalars().all()
        )
        paged_items = [_serialize_case_row(row, fo_map, pl_map) for row in page_rows]

    return {
        "repository": repository,
        "branch": ref,
        "config_path": CONFIG_PATH,
        "github_url": f"https://github.com/{owner}/{repo}/blob/{ref}/{CONFIG_PATH}" if ref else "",
        "source": "database",
        "fetched_at": datetime.now(UTC).isoformat(),
        "synced_at": synced_at,
        "branches": branches,
        "coverage_options": coverage_options,
        "page": safe_page,
        "page_size": safe_page_size,
        "total": total,
        "items": paged_items,
    }


async def export_nightly_config_cases_xlsx(
    db: AsyncSession,
    *,
    branch: str = "",
    coverage: str = "",
    keyword: str = "",
) -> tuple[bytes, str, int]:
    """Export all matching Nightly config cases to an Excel (.xlsx) workbook."""
    watch_cfg = await get_watch_config(db)
    repository = (watch_cfg.defaultRepository or "").strip()
    patterns_str = watch_cfg.nightlySyncBranchPatterns

    ref = ""
    if repository and parse_branch_patterns(patterns_str):
        branches = await resolve_nightly_sync_branches(db, repository, patterns_str, fetch_github=False)
        requested = (branch or "").strip()
        if requested and requested in branches:
            ref = requested
        elif branches:
            ref = branches[0]
    elif (branch or "").strip():
        ref = branch.strip()
    else:
        first_branch = (
            await db.execute(select(NightlyTestCase.source_branch).distinct().limit(1))
        ).scalar_one_or_none()
        ref = str(first_branch or "main")

    fo_map, pl_map = await load_model_fo_and_pl_mappings(db)
    _, _, where_clauses, empty_result = await _query_filtered_nightly_cases(
        db,
        ref=ref,
        coverage=coverage,
        keyword=keyword,
        fo_map=fo_map,
        pl_map=pl_map,
    )
    items: list[dict[str, Any]] = []
    if not empty_result:
        rows = list(
            (
                await db.execute(
                    select(NightlyTestCase)
                    .where(*where_clauses)
                    .order_by(
                        NightlyTestCase.hardware,
                        NightlyTestCase.job_name,
                        NightlyTestCase.id,
                    )
                )
            ).scalars().all()
        )
        items = [_serialize_case_row(row, fo_map, pl_map) for row in rows]

    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Nightly用例"
    ws.freeze_panes = "A2"
    ws.views.sheetView[0].showGridLines = True

    font_family = "Microsoft YaHei"
    thin_side = Side(style="thin", color="CBD5E1")
    header_bottom = Side(style="medium", color="1E3A8A")
    header_side = Side(style="thin", color="334155")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
    header_border = Border(left=header_side, right=header_side, top=header_side, bottom=header_bottom)

    header_font = Font(name=font_family, bold=True, size=10.5, color="FFFFFF")
    readonly_header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    editable_header_fill = PatternFill(start_color="2563EB", end_color="2563EB", fill_type="solid")

    name_font = Font(name=font_family, bold=True, size=10, color="0F172A")
    body_font = Font(name=font_family, size=10, color="1E293B")
    muted_font = Font(name=font_family, size=9.5, color="475569")
    owner_font = Font(name=font_family, size=10, color="0F172A")

    zebra_even_fill = PatternFill(start_color="FFFFFF", end_color="FFFFFF", fill_type="solid")
    zebra_odd_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    editable_even_fill = PatternFill(start_color="F8FBFF", end_color="F8FBFF", fill_type="solid")
    editable_odd_fill = PatternFill(start_color="EFF6FF", end_color="EFF6FF", fill_type="solid")

    hw_styles: dict[str, tuple[PatternFill, Font]] = {
        "A2": (
            PatternFill(start_color="ECFEFF", end_color="ECFEFF", fill_type="solid"),
            Font(name=font_family, bold=True, size=9.5, color="0E7490"),
        ),
        "A3-560T": (
            PatternFill(start_color="F5F3FF", end_color="F5F3FF", fill_type="solid"),
            Font(name=font_family, bold=True, size=9.5, color="6D28D9"),
        ),
        "A3": (
            PatternFill(start_color="EFF6FF", end_color="EFF6FF", fill_type="solid"),
            Font(name=font_family, bold=True, size=9.5, color="1D4ED8"),
        ),
        "A5": (
            PatternFill(start_color="FFF7ED", end_color="FFF7ED", fill_type="solid"),
            Font(name=font_family, bold=True, size=9.5, color="C2410C"),
        ),
        "310P": (
            PatternFill(start_color="F1F5F9", end_color="F1F5F9", fill_type="solid"),
            Font(name=font_family, bold=True, size=9.5, color="475569"),
        ),
    }

    def _display_width(text: str) -> int:
        width = 0
        for ch in text:
            width += 2 if ord(ch) > 127 else 1
        return width

    ws.append(list(NIGHTLY_CASE_EXPORT_HEADERS))
    ws.row_dimensions[1].height = 30
    header_align_center = Alignment(horizontal="center", vertical="center")
    header_align_left = Alignment(horizontal="left", vertical="center", indent=1)
    for col_idx in range(1, len(NIGHTLY_CASE_EXPORT_HEADERS) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.font = header_font
        cell.fill = editable_header_fill if col_idx in (5, 6) else readonly_header_fill
        cell.border = header_border
        cell.alignment = header_align_center if col_idx in (2, 5, 6, 7) else header_align_left

    align_left = Alignment(horizontal="left", vertical="center", wrap_text=True)
    align_left_indent = Alignment(horizontal="left", vertical="center", indent=1, wrap_text=True)
    align_center = Alignment(horizontal="center", vertical="center", wrap_text=True)

    col_bounds = (
        (26, 42),  # 用例名称
        (13, 16),  # 覆盖机型
        (34, 54),  # 测试配置
        (22, 32),  # Runner
        (15, 22),  # 模型FO
        (15, 22),  # PL
        (17, 20),  # run-on-recipe
    )
    max_widths = [_display_width(h) + 6 for h in NIGHTLY_CASE_EXPORT_HEADERS]

    row_values_list: list[tuple[tuple[str, ...], str]] = []
    for item in items:
        coverage_label = _format_coverage_model(item)
        models = item.get("models") or []
        config_text = ", ".join(models) if models else (item.get("model_path") or "")
        row_tuple = (
            str(item.get("name") or ""),
            coverage_label,
            config_text,
            str(item.get("runner_os") or ""),
            str(item.get("model_fo") or ""),
            str(item.get("pl") or ""),
            "true" if item["run_on_recipe"] else "false",
        )
        row_values_list.append((row_tuple, str(item.get("hardware") or "").upper()))
        for idx, value in enumerate(row_tuple):
            max_widths[idx] = max(max_widths[idx], _display_width(value) + 4)

    final_widths = [
        max(bounds[0], min(bounds[1], w))
        for w, bounds in zip(max_widths, col_bounds, strict=True)
    ]
    for col_idx, width in enumerate(final_widths, start=1):
        ws.column_dimensions[get_column_letter(col_idx)].width = width

    config_col_width = max(20, final_widths[2] - 2)
    name_col_width = max(16, final_widths[0] - 2)

    for row_offset, (values, hw_code) in enumerate(row_values_list, start=2):
        ws.append(values)
        name_val, cfg_val = values[0], values[2]
        is_odd = (row_offset % 2) == 1
        base_fill = zebra_odd_fill if is_odd else zebra_even_fill
        edit_fill = editable_odd_fill if is_odd else editable_even_fill
        hw_fill, hw_font = hw_styles.get(hw_code, (base_fill, body_font))

        for col_idx in range(1, len(values) + 1):
            c = ws.cell(row=row_offset, column=col_idx)
            c.border = cell_border
            if col_idx == 1:
                c.font = name_font
                c.fill = base_fill
                c.alignment = align_left_indent
            elif col_idx == 2:
                c.font = hw_font
                c.fill = hw_fill
                c.alignment = align_center
            elif col_idx == 3:
                c.font = body_font
                c.fill = base_fill
                c.alignment = align_left
            elif col_idx in (4, 7):
                c.font = muted_font
                c.fill = base_fill
                c.alignment = align_center if col_idx == 7 else align_left
            else:
                c.font = owner_font
                c.fill = edit_fill
                c.alignment = align_center

        # Dynamic row height so wrapped test configs never clip vertically
        cfg_lines = max(1, (_display_width(cfg_val) + config_col_width - 1) // config_col_width)
        name_lines = max(1, (_display_width(name_val) + name_col_width - 1) // name_col_width)
        max_lines = min(6, max(cfg_lines, name_lines))
        ws.row_dimensions[row_offset].height = max(24, 10 + max_lines * 16)

    last_row = max(1, len(row_values_list) + 1)
    ws.auto_filter.ref = f"A1:{get_column_letter(len(NIGHTLY_CASE_EXPORT_HEADERS))}{last_row}"
    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True

    buf = io.BytesIO()
    wb.save(buf)
    safe_branch = re.sub(r"[^a-zA-Z0-9._-]+", "_", ref or "all").strip("_") or "all"
    filename = f"nightly_cases_{safe_branch}.xlsx"
    return buf.getvalue(), filename, len(row_values_list)


def _normalize_import_header(raw: Any) -> str:
    text = str(raw or "").strip().lstrip("\ufeff")
    return _IMPORT_HEADER_ALIASES.get(text.lower(), "")


def parse_nightly_cases_import_file(
    content: bytes,
    filename: str = "",
) -> tuple[bool, bool, list[dict[str, str]]]:
    """Parse an exported Nightly cases Excel (.xlsx) or CSV file for FO/PL batch updates."""
    lower_name = (filename or "").strip().lower()
    raw_rows: list[list[Any]] = []
    if lower_name.endswith(".csv"):
        decoded: str | None = None
        for enc in ("utf-8-sig", "utf-8", "gb18030"):
            try:
                decoded = content.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        if decoded is None:
            raise ValueError("CSV 文件编码无法识别，请使用 UTF-8 编码保存")
        raw_rows = [list(row) for row in csv.reader(io.StringIO(decoded))]
    else:
        try:
            wb = load_workbook(filename=io.BytesIO(content), read_only=True, data_only=True)
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"无法解析 Excel 文件，请上传有效的 .xlsx 文件: {exc}") from exc
        try:
            ws = wb.active
            if ws is None:
                raise ValueError("Excel 缺少有效工作表")
            raw_rows = [list(row) for row in ws.iter_rows(values_only=True) if row is not None]
        finally:
            wb.close()

    if not raw_rows:
        raise ValueError("导入文件为空")

    header_row = raw_rows[0]
    col_indices: dict[str, int] = {}
    for idx, cell in enumerate(header_row):
        canonical = _normalize_import_header(cell)
        if canonical and canonical not in col_indices:
            col_indices[canonical] = idx

    if "name" not in col_indices:
        raise ValueError(
            f"缺少必需列「用例名称」，请使用导出的模板格式（表头：{' / '.join(NIGHTLY_CASE_EXPORT_HEADERS)}）"
        )
    has_fo_col = "model_fo" in col_indices
    has_pl_col = "pl" in col_indices
    if not has_fo_col and not has_pl_col:
        raise ValueError("导入文件至少需要包含「模型FO」或「PL」列")

    def _cell_str(row: list[Any], idx: int | None) -> str:
        if idx is None or idx >= len(row) or row[idx] is None:
            return ""
        val = str(row[idx]).strip()
        return "" if val in ("—", "-") else val

    parsed_rows: list[dict[str, str]] = []
    for row in raw_rows[1:]:
        if all(v is None or (isinstance(v, str) and not v.strip()) for v in row):
            continue
        case_name = _cell_str(row, col_indices["name"])
        if not case_name:
            continue
        entry: dict[str, str] = {"name": case_name}
        if has_fo_col:
            entry["model_fo"] = _cell_str(row, col_indices["model_fo"])[:100]
        if has_pl_col:
            entry["pl"] = _cell_str(row, col_indices["pl"])[:100]
        parsed_rows.append(entry)

    return has_fo_col, has_pl_col, parsed_rows


async def import_nightly_config_cases_file(
    db: AsyncSession,
    *,
    content: bytes,
    filename: str = "",
) -> dict[str, Any]:
    """Batch-update Nightly cases' `model_fo` and `pl` from an exported `.xlsx`/`.csv` file."""
    has_fo_col, has_pl_col, parsed_rows = parse_nightly_cases_import_file(content, filename=filename)
    if not parsed_rows:
        return {
            "total_rows": 0,
            "updated_cases": 0,
            "updated_fo": 0,
            "updated_pl": 0,
            "unchanged": 0,
            "unmatched_count": 0,
            "unmatched_names": [],
        }

    fo_map, pl_map = await load_model_fo_and_pl_mappings(db)
    case_rows = (
        await db.execute(select(NightlyTestCase.job_name, NightlyTestCase.model_fo, NightlyTestCase.pl))
    ).all()
    canonical_name_by_key: dict[str, str] = {}
    current_fo_by_key: dict[str, str] = {}
    current_pl_by_key: dict[str, str] = {}
    for job_name, row_fo, row_pl in case_rows:
        cleaned = (job_name or "").strip()
        if not cleaned:
            continue
        key = cleaned.casefold()
        canonical_name_by_key.setdefault(key, cleaned)
        eff_fo = lookup_case_model_fo(fo_map, cleaned)
        if eff_fo is None:
            eff_fo = (row_fo or "").strip()
        eff_pl = lookup_case_pl(pl_map, cleaned)
        if eff_pl is None:
            eff_pl = (row_pl or "").strip()
        if eff_fo and key not in current_fo_by_key:
            current_fo_by_key[key] = eff_fo
        if eff_pl and key not in current_pl_by_key:
            current_pl_by_key[key] = eff_pl

    # Deduplicate by case key: when the same case name appears on multiple hardware
    # rows in an exported file and the user only edited one of them, prefer the edited value.
    merged_updates: dict[str, dict[str, str]] = {}
    unmatched_names: list[str] = []
    unmatched_seen: set[str] = set()

    for row in parsed_rows:
        raw_name = row["name"]
        key = raw_name.casefold()
        canonical = canonical_name_by_key.get(key)
        if canonical is None:
            if raw_name not in unmatched_seen:
                unmatched_seen.add(raw_name)
                unmatched_names.append(raw_name)
            continue
        prev = merged_updates.get(key)
        cur_fo = current_fo_by_key.get(key, "")
        cur_pl = current_pl_by_key.get(key, "")
        if prev is None:
            merged_updates[key] = {"name": canonical}
            if has_fo_col:
                merged_updates[key]["model_fo"] = row["model_fo"]
            if has_pl_col:
                merged_updates[key]["pl"] = row["pl"]
        else:
            if has_fo_col and row["model_fo"] != cur_fo:
                prev["model_fo"] = row["model_fo"]
            if has_pl_col and row["pl"] != cur_pl:
                prev["pl"] = row["pl"]

    updated_fo_map: dict[str, str] = {}
    updated_pl_map: dict[str, str] = {}
    updated_cases = 0
    unchanged = 0

    for key, entry in merged_updates.items():
        canonical = entry["name"]
        cur_fo = current_fo_by_key.get(key, "")
        cur_pl = current_pl_by_key.get(key, "")
        fo_changed = has_fo_col and entry["model_fo"] != cur_fo
        pl_changed = has_pl_col and entry["pl"] != cur_pl

        if not fo_changed and not pl_changed:
            unchanged += 1
            continue

        updated_cases += 1
        values_to_update: dict[str, Any] = {"updated_at": NightlyTestCase.updated_at}
        if fo_changed:
            next_fo = entry["model_fo"]
            values_to_update["model_fo"] = next_fo or None
            updated_fo_map[canonical] = next_fo
        if pl_changed:
            next_pl = entry["pl"]
            values_to_update["pl"] = next_pl or None
            updated_pl_map[canonical] = next_pl

        await set_case_model_fo_and_pl_mapping(
            db,
            canonical,
            model_fo=entry.get("model_fo"),
            pl=entry.get("pl"),
            update_fo=fo_changed,
            update_pl=pl_changed,
        )

        await db.execute(
            update(NightlyTestCase)
            .where(NightlyTestCase.job_name == canonical)
            .values(**values_to_update)
        )

    # Batch-propagate changed FO / PL values to daily_failure_records in one pass
    if updated_fo_map or updated_pl_map:
        fo_by_lower = {k.casefold(): v for k, v in updated_fo_map.items()}
        pl_by_lower = {k.casefold(): v for k, v in updated_pl_map.items()}
        failure_rows = (await db.execute(select(DailyFailureRecord))).scalars().all()
        for f_row in failure_rows:
            candidate_keys = [
                k
                for k in (
                    (f_row.display_name or "").strip().casefold(),
                    (_extract_case_name_from_job(f_row.job_name) or "").strip().casefold(),
                )
                if k
            ]
            for c_key in candidate_keys:
                if c_key in fo_by_lower:
                    f_row.model_fo = fo_by_lower[c_key] or None
                    break
            for c_key in candidate_keys:
                if c_key in pl_by_lower:
                    f_row.owner_group_pl = pl_by_lower[c_key] or None
                    break

    await db.commit()
    return {
        "total_rows": len(parsed_rows),
        "updated_cases": updated_cases,
        "updated_fo": len(updated_fo_map),
        "updated_pl": len(updated_pl_map),
        "unchanged": unchanged,
        "unmatched_count": len(unmatched_names),
        "unmatched_names": unmatched_names[:20],
    }


async def sync_nightly_config_cases(
    db: AsyncSession,
    *,
    branch: str = "",
) -> dict[str, Any]:
    """Sync all branches matching `nightlySyncBranchPatterns` from GitHub into DB and prune unmatched ones."""
    watch_cfg = await get_watch_config(db)
    repository = (watch_cfg.defaultRepository or "").strip()
    patterns_str = watch_cfg.nightlySyncBranchPatterns

    if not repository or not parse_branch_patterns(patterns_str):
        return {
            "repository": repository,
            "branch": "",
            "config_path": CONFIG_PATH,
            "github_url": "",
            "source": "unconfigured",
            "fetched_at": datetime.now(UTC).isoformat(),
            "synced_at": None,
            "branches": [],
            "total": 0,
            "items": [],
            "sync_stats": {"created": 0, "updated": 0, "deleted": 0, "total": 0, "branches_synced": 0},
        }

    owner, repo = parse_repo_owner_name(repository)
    target_branches = await resolve_nightly_sync_branches(
        db,
        repository,
        patterns_str,
        fetch_github=True,
    )

    agg = {"created": 0, "updated": 0, "deleted": 0, "total": 0, "branches_synced": 0}
    sources_used: set[str] = set()

    for target in target_branches:
        raw_yaml = await _fetch_yaml_from_github(db, repository, target)
        src = "github"
        if raw_yaml is None:
            try:
                cache = get_github_cache_for_repo(owner, repo)
                if cache._is_repo_cloned():
                    raw_yaml = cache.get_file_content(CONFIG_PATH, target)
                    if raw_yaml is not None:
                        src = "git_cache"
            except Exception as exc:  # noqa: BLE001
                logger.debug("Local git cache fallback failed for %s@%s: %s", repository, target, exc)

        if raw_yaml is None:
            continue
        sources_used.add(src)
        stats = await sync_nightly_cases_from_yaml_content(db, branch=target, raw_yaml=raw_yaml)
        agg["created"] += stats["created"]
        agg["updated"] += stats["updated"]
        agg["deleted"] += stats["deleted"]
        agg["total"] += stats["total"]
        agg["branches_synced"] += 1

    pruned_rows = await prune_unmatched_nightly_branches(db, patterns_str)
    agg["deleted"] += pruned_rows
    await db.commit()

    ref = (branch or "").strip()
    if ref not in target_branches:
        ref = target_branches[0] if target_branches else ""

    payload = await get_nightly_config_cases(db, branch=ref)
    if "github" in sources_used:
        payload["source"] = "github"
    elif "git_cache" in sources_used:
        payload["source"] = "git_cache"
    else:
        payload["source"] = "missing"
    payload["sync_stats"] = agg
    return payload


async def update_nightly_case_model_fo(
    db: AsyncSession,
    *,
    name: str,
    model_path: str | None = None,
    section: str | None = None,
    branch: str | None = None,
    model_fo: str | None = None,
) -> dict[str, Any]:
    """Update `nightly_test_cases.model_fo` by case name and propagate back to `model_fo_mappings`."""
    del model_path, section, branch
    cleaned_name = name.strip()
    cleaned_fo = (model_fo or "").strip()

    await db.execute(
        update(NightlyTestCase)
        .where(NightlyTestCase.job_name == cleaned_name)
        .values(model_fo=cleaned_fo or None, updated_at=NightlyTestCase.updated_at)
    )
    await set_case_model_fo_mapping(db, cleaned_name, cleaned_fo or None)
    await db.execute(
        update(DailyFailureRecord)
        .where(DailyFailureRecord.display_name == cleaned_name)
        .values(model_fo=cleaned_fo or None)
    )
    # Also backfill any historical daily failure rows whose display_name wasn't normalized yet.
    unlabeled_rows = (
        await db.execute(
            select(DailyFailureRecord).where(
                DailyFailureRecord.display_name != cleaned_name,
            )
        )
    ).scalars().all()
    for row in unlabeled_rows:
        if _extract_case_name_from_job(row.job_name) == cleaned_name:
            row.model_fo = cleaned_fo or None
    await db.commit()
    return {"name": cleaned_name, "model_fo": cleaned_fo}


async def update_nightly_case_pl(
    db: AsyncSession,
    *,
    name: str,
    model_path: str | None = None,
    section: str | None = None,
    branch: str | None = None,
    pl: str | None = None,
) -> dict[str, Any]:
    """Update `nightly_test_cases.pl` by case name, persist to `model_fo_mappings.pl`, and propagate to `daily_failure_records.owner_group_pl`."""
    del model_path, section, branch
    cleaned_name = name.strip()
    cleaned_pl = (pl or "").strip()

    await db.execute(
        update(NightlyTestCase)
        .where(NightlyTestCase.job_name == cleaned_name)
        .values(pl=cleaned_pl or None, updated_at=NightlyTestCase.updated_at)
    )
    await set_case_pl_mapping(db, cleaned_name, cleaned_pl or None)
    await db.execute(
        update(DailyFailureRecord)
        .where(DailyFailureRecord.display_name == cleaned_name)
        .values(owner_group_pl=cleaned_pl or None)
    )
    unlabeled_rows = (
        await db.execute(
            select(DailyFailureRecord).where(
                DailyFailureRecord.display_name != cleaned_name,
            )
        )
    ).scalars().all()
    for row in unlabeled_rows:
        if _extract_case_name_from_job(row.job_name) == cleaned_name:
            row.owner_group_pl = cleaned_pl or None
    await db.commit()
    return {"name": cleaned_name, "pl": cleaned_pl}
