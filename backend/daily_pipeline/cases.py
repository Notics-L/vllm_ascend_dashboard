"""Daily case catalog and selection rules."""
import logging
import time
from collections import Counter
from datetime import UTC, datetime
from typing import Annotated, Literal

import httpx
import yaml
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from infrastructure.clients.daily_pipeline_config import read_nightly_config
from infrastructure.persistence.daily_pipeline_cases import DailyCaseRepository

logger = logging.getLogger(__name__)

# Hardware paths dispatched by schedule_daily_test.yaml.
HARDWARE = ("a2", "a3", "a3-560t", "a5")
TEST_TYPES = {
    "single_node": "单节点", "multi_node": "多节点", "double_node": "双节点",
    "multi_card": "多卡", "accuracy": "精度",
}


class ConfigCase(BaseModel):
    name: str = Field(min_length=1, max_length=255)


DEFAULT_RECOMMENDATION_MINUTES = 10
RecommendationMinutes = Annotated[int, Field(strict=True, ge=1, le=2**53 - 1)]


class CaseRecommendationSchedule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    strategy: Literal["interval", "before_daily"] = "interval"
    intervalMinutes: RecommendationMinutes = DEFAULT_RECOMMENDATION_MINUTES
    leadMinutes: RecommendationMinutes = DEFAULT_RECOMMENDATION_MINUTES


class CatalogSourceError(Exception):
    pass


def parse_catalog(content: str) -> dict[tuple[str, str], str]:
    return catalog_definitions(yaml.safe_load(content))


def catalog_definitions(config: object) -> dict[tuple[str, str], str]:
    if not isinstance(config, dict) or not any(hw in config for hw in HARDWARE):
        raise ValueError("Missing Daily hardware sections")
    case_list = TypeAdapter(list[ConfigCase])
    definitions = {}
    for hardware in HARDWARE:
        sections = config.get(hardware, {})
        if not isinstance(sections, dict):
            raise ValueError(f"Invalid hardware section: {hardware}")
        for section, groups in sections.items():
            if section not in TEST_TYPES:
                continue
            buckets = ("nightly", "pr_only") if section == "accuracy" else ("test_config",)
            if not isinstance(groups, dict) or not any(key in groups for key in buckets):
                raise ValueError(f"Invalid Nightly section: {hardware}/{section}")
            for bucket in buckets:
                entries = groups.get(bucket)
                if entries is None:
                    continue
                for case in case_list.validate_python(entries):
                    definitions[(case.name, hardware)] = section
    return definitions


def case_key(row):
    return f"{row.hardware}:{row.name}"


def case_view(row):
    key = case_key(row)
    return {
        "id": key, "name": row.name, "hardware": row.hardware.upper(),
        "testType": TEST_TYPES[row.test_type], "tags": row.tags,
        "status": "启用" if row.enabled and not row.auto_disabled else "禁用", "branch": row.source_branch,
        "isAgentRecommended": row.is_agent_recommended,
        "manualEnabled": row.enabled, "autoDisabled": row.auto_disabled,
        "successCount": row.success_count, "failureCount": row.failure_count,
        "dailyCaseId": key if row.is_daily else None, "nightlyCaseId": key, "executionTimes": [],
    }


class DailyCaseService:
    def __init__(self, repository: DailyCaseRepository):
        self.repository = repository

    async def list_cases(self, *, is_daily: bool):
        rows = await self.repository.list_cases(is_daily=is_daily, include_recommended=True)
        if not is_daily and not rows and not await self.repository.has_cases():
            await self.refresh_catalog(only_if_empty=True)
            rows = await self.repository.list_cases(is_daily=is_daily, include_recommended=True)
        failures = await self.repository.active_failure_ids()
        return [
            {
                **case_view(row),
                "isAgentRecommended": is_daily and not row.is_daily,
                "processingFailureId": failures.get((row.name, row.hardware.lower())),
            }
            for row in rows
        ]

    async def list_cases_paginated(
        self,
        *,
        is_daily: bool,
        name: str | None = None,
        hardware: list[str] | None = None,
        test_type: list[str] | None = None,
        tags: list[str] | None = None,
        status: list[str] | None = None,
        page: int = 1,
        page_size: int = 10,
    ) -> dict:
        if not is_daily and not await self.repository.has_cases():
            await self.refresh_catalog(only_if_empty=True)

        tt_set = {v.strip() for v in (test_type or []) if v and v.strip()}
        test_type_codes: list[str] | None = None
        test_type_unmatched = False
        if tt_set:
            matched_codes = [code for code, label in TEST_TYPES.items() if label in tt_set]
            if matched_codes:
                test_type_codes = matched_codes
            else:
                test_type_unmatched = True

        rows, total, raw_opts = await self.repository.list_cases_paginated(
            is_daily=is_daily,
            name=name,
            hardware=hardware,
            test_type_codes=test_type_codes,
            test_type_unmatched=test_type_unmatched,
            tags=tags,
            status=status,
            page=page,
            page_size=page_size,
        )
        case_keys = {(row.name, row.hardware.lower()) for row in rows}
        failures = await self.repository.active_failure_ids(case_keys=case_keys)
        filter_options = {
            "hardware": sorted({str(hw).upper() for hw in raw_opts["hardware"] if hw}),
            "testType": sorted({TEST_TYPES[tt] for tt in raw_opts["test_type"] if tt in TEST_TYPES}),
            "tags": sorted(
                {str(tag) for tag_list in raw_opts["tag_lists"] for tag in (tag_list or []) if tag}
            ),
            "status": sorted(
                {"启用" if enabled and not auto_disabled else "禁用" for enabled, auto_disabled in raw_opts["status_pairs"]}
            ),
        }
        return {
            "items": [
                {
                    **case_view(row),
                    "isAgentRecommended": is_daily and not row.is_daily,
                    "processingFailureId": failures.get((row.name, row.hardware.lower())),
                }
                for row in rows
            ],
            "total": total,
            "page": page,
            "pageSize": page_size,
            "filterOptions": filter_options,
        }

    async def refresh_catalog(self, *, only_if_empty: bool = False):
        started_at = time.perf_counter()
        logger.info("Starting Daily catalog sync (only_if_empty=%s)", only_if_empty)
        try:
            async with self.repository.catalog_refresh_lock():
                # A concurrent request or the scheduler may have initialized the catalog.
                if only_if_empty and await self.repository.has_cases(for_update=True):
                    logger.info(
                        "Skipped Daily catalog sync: cases already exist (%.3fs)",
                        time.perf_counter() - started_at,
                    )
                    return
                try:
                    source = await self.repository.catalog_source()
                    branch = source.get("source_branch")
                    repository = source.get("repository")
                    path = source.get("nightly_config_path")
                    if not (branch and repository and path):
                        raise ValueError("Missing Daily pipeline catalog settings")
                    logger.info(
                        "Reading Daily catalog source: repository=%s branch=%s path=%s",
                        repository, branch, path,
                    )
                    definitions = parse_catalog(await read_nightly_config(repository, branch, path))
                except (httpx.HTTPError, yaml.YAMLError, ValueError) as exc:
                    raise CatalogSourceError from exc
                logger.info("Parsed %d Daily catalog cases", len(definitions))
                await self.repository.sync_catalog(branch, definitions)
            logger.info(
                "Daily catalog sync committed: %d cases in %.3fs",
                len(definitions), time.perf_counter() - started_at,
            )
        except Exception:
            logger.exception("Daily catalog sync failed after %.3fs", time.perf_counter() - started_at)
            raise

    async def case_limits(self):
        limits = await self.repository.selection_limits()
        return [
            {"key": hardware, "hardware": hardware.upper(), "limit": limits.get(hardware)}
            for hardware in HARDWARE
        ]

    async def selection_config(self):
        schedule = await self.repository.recommendation_schedule()
        return {
            "limits": await self.case_limits(),
            "agentRecommendationEnabled": await self.repository.agent_recommendation_enabled(),
            "agentRecommendationSchedule": (
                CaseRecommendationSchedule.model_validate_json(schedule) if schedule else CaseRecommendationSchedule()
            ),
        }

    async def save_selection(
        self, keys: set[str], limit_changes: dict[str, int | None] | None = None,
        *, agent_recommendation_enabled: bool | None = None,
        agent_recommendation_schedule: CaseRecommendationSchedule | None = None,
    ):
        if agent_recommendation_enabled is not None or agent_recommendation_schedule is not None:
            await self.repository.lock_recommendation_state()
        rows = await self.repository.list_cases(for_update=True)
        if keys.difference(case_key(row) for row in rows):
            raise ValueError("部分 Nightly 用例已变更，请刷新后重新选择")
        limits = await self.repository.selection_limits()
        for hardware, limit in (limit_changes or {}).items():
            if hardware not in HARDWARE:
                raise ValueError(f"未知硬件类型：{hardware}")
            if limit is None:
                limits.pop(hardware, None)
            else:
                limits[hardware] = limit

        fixed = Counter(row.hardware for row in rows if case_key(row) in keys)
        for hardware, count in fixed.items():
            maximum = limits.get(hardware)
            if maximum is not None and count > maximum:
                raise ValueError(f"{hardware.upper()} 已选 {count} 条固定用例，超过上限 {maximum}")

        if limit_changes:
            await self.repository.set_selection_limits(limits)
        if agent_recommendation_enabled is not None:
            await self.repository.set_agent_recommendation_enabled(agent_recommendation_enabled)
        if agent_recommendation_schedule is not None:
            await self.repository.set_recommendation_schedule(agent_recommendation_schedule.model_dump_json())
        added = removed = 0
        for row in rows:
            selected = case_key(row) in keys
            if selected or agent_recommendation_enabled is False:
                row.is_agent_recommended = False
            if selected != row.is_daily:
                row.is_daily = selected
                if selected:
                    added += 1
                else:
                    removed += 1
        await self.repository.commit()
        return {"added": added, "removed": removed}

    async def edit_case(self, key: str, *, tags: list[str] | None, enabled: bool | None):
        rows = await self.repository.lock_daily_cases({key})
        if not rows:
            raise LookupError("用例不存在或已移出 Daily 清单")
        row = rows[0]
        if tags is not None:
            row.tags = list(dict.fromkeys(tags))
        if enabled is not None:
            row.enabled = enabled
            row.manual_enabled_at = datetime.now(UTC).replace(tzinfo=None) if enabled else None
            await self.repository.reconcile_availability(rows)
        await self.repository.commit()
        return case_view(row)

    async def set_enabled(self, keys: set[str], enabled: bool):
        rows = await self.repository.lock_daily_cases(keys)
        if len(rows) != len(keys):
            raise LookupError("部分用例已移出 Daily 清单，请刷新后重试")
        changed = 0
        point = datetime.now(UTC).replace(tzinfo=None)
        for row in rows:
            if (row.enabled and not row.auto_disabled) != enabled:
                changed += 1
            row.enabled = enabled
            row.manual_enabled_at = point if enabled else None
        await self.repository.reconcile_availability(rows)
        await self.repository.commit()
        return {"updated": changed}

    async def remove_cases(self, keys: set[str]):
        rows = await self.repository.lock_daily_cases(keys)
        for row in rows:
            row.is_daily = False
            row.is_agent_recommended = False
        await self.repository.commit()
        return {"deleted": len(rows)}
