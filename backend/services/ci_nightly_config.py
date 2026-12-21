"""Read, sync, and edit Nightly test cases backed by `nightly_test_cases` and `model_fo_mappings`."""

from __future__ import annotations

import asyncio
import logging
import re
from datetime import UTC, datetime
from typing import Any

import httpx
import yaml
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
        "size": row.node_size or 1,
        "model_fo": resolved_fo,
        "pl": resolved_pl,
    }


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
    coverage_options: list[str] = []
    seen_coverages: set[str] = set()
    combos_by_cov: dict[str, list[tuple[str, str, int]]] = {}
    synced_at: str | None = None
    total = 0
    paged_items: list[dict[str, Any]] = []

    if ref:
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

        where_clauses: list[Any] = [NightlyTestCase.source_branch == ref]
        cov_filter = (coverage or "").strip()
        kw_filter = (keyword or "").strip().lower()
        empty_result = False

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
