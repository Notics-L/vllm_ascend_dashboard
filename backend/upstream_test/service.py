"""上游测试服务：采集落库与页面查询。"""
from __future__ import annotations

import asyncio
import logging
import re
from datetime import UTC, datetime, timedelta
from typing import Any, cast

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients.llm_client import LLMClient
from infrastructure.core.config import settings
from infrastructure.core.email import get_smtp_config, send_email
from infrastructure.persistence.models import (
    UpstreamTestCaseResult,
    UpstreamTestIssue,
    UpstreamTestLandscapeCache,
    UpstreamTestSnapshot,
)
from infrastructure.persistence.models.daily_summary import LLMProviderConfig
from upstream_test.collector import (
    UPSTREAM_TEST_OWNER,
    UPSTREAM_TEST_REPO,
    UpstreamTestCollector,
    UpstreamTestUnavailable,
    _is_removed,
    _norm_status,
    _request_error,
)
from upstream_test.feature_review import (
    build_evidence,
    build_report_prompt,
    build_selection_prompt,
    normalize_feature,
    parse_report,
    parse_selection,
)
from upstream_test.landscape import LANDSCAPE_SCHEMA, build_landscape
from upstream_test.report_email import format_beijing_time, render_report_email

logger = logging.getLogger(__name__)

# 「未通过」用例的状态集合：skipped 必须包含在内。
# 上游把"无法执行"的用例标成 skipped（例如「无法执行-后端」），只看 failed
# 会严重低估问题规模。首页统计与详情页列表都引用这一处，避免数字对不上。
NOT_PASSED_STATUSES = ("failed", "unknown", "skipped")

# 页面默认认为"数据过期"的阈值：每天一次同步，超过 36 小时没有成功快照就提示
STALE_AFTER = timedelta(hours=36)

# 特性视察属于人工触发的重操作：单次大模型调用最多等 3 分钟
LLM_TIMEOUT_SECONDS = 180


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value


def _version_sort_key(value: str) -> tuple[int, ...]:
    """版本号按语义升序排列；local（v0.32.0 之前的历史）排在最前。"""
    name = value.strip().lower()
    if not name or name == "local":
        return (-1,)
    numbers = tuple(int(part) for part in re.findall(r"\d+", name))
    return (0, *numbers) if numbers else (1,)


def _full_failure_reasons(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """邮件用：按原因分类聚合全部未通过用例，不截断分类名、不限制分类数量。

    与首页用的 ``_failure_reasons``（截断到 40 字、只取前 8 类）不同，
    邮件要求把完整分类都写出来。没有「原因分类」时退回完整「分析」。
    """
    counts: dict[str, int] = {}
    for row in rows:
        if _norm_status(row.get("status")) == "passed":
            continue
        category = (row.get("category") or "").strip()
        analysis = (row.get("analysis") or "").strip()
        label = category or analysis or "未分类"
        counts[label] = counts.get(label, 0) + 1
    # 「无法执行」开头的原因优先展示，其次按数量从多到少
    ordered = sorted(
        counts.items(),
        key=lambda item: (0 if item[0].startswith("无法执行") else 1, -item[1], item[0]),
    )
    return [{"reason": reason, "count": count} for reason, count in ordered]


class UpstreamTestService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    # ---------------------------------------------------------------- 同步

    @staticmethod
    def _ref_from_snapshot(snapshot: Any) -> dict[str, Any] | None:
        """从快照里取出可复用的「版本 + commit」缓存。"""
        if snapshot is None or not snapshot.version_name:
            return None
        info = cast(dict[str, Any], snapshot.upstream_tests or {})
        if info.get("version") != snapshot.version_name or not info.get("commit_sha"):
            return None
        return {"version": snapshot.version_name, "commit_sha": info["commit_sha"]}

    async def sync(self) -> dict[str, Any]:
        """抓取上游仓库并写入一份新快照。失败也记录，便于页面提示。"""
        collector = UpstreamTestCollector()
        # 缓存读取失败属于数据库问题，不该被当成"上游同步失败"
        previous = await self._latest_snapshot()
        cached_ref = self._ref_from_snapshot(previous)
        try:
            payload = await collector.collect(
                ci_owner=getattr(settings, "UPSTREAM_TEST_CI_OWNER", "vllm-project"),
                ci_repo=getattr(settings, "UPSTREAM_TEST_CI_REPO", "vllm-ascend"),
                ci_workflow_id=getattr(settings, "UPSTREAM_TEST_CI_WORKFLOW_ID", None) or None,
                cached_ref=cached_ref,
            )
        except Exception as exc:  # noqa: BLE001 - 记录失败快照而非静默
            logger.error("Upstream test sync failed (%s)", type(exc).__name__)
            error = str(exc) if isinstance(exc, UpstreamTestUnavailable) else "上游测试同步失败，请查看服务端日志"
            snapshot = UpstreamTestSnapshot(
                fetched_at=datetime.now(UTC),
                source_repo="vllm-ascend/upstream-test",
                status="failed",
                error_message=error,
            )
            self.db.add(snapshot)
            await self.db.commit()
            return {"success": False, "error": error, "snapshot_id": snapshot.id}

        snapshot = UpstreamTestSnapshot(
            fetched_at=payload["fetched_at"],
            source_repo=payload["source_repo"],
            status="success",
            weekly_file=payload["weekly_file"],
            weekly_summary=payload["weekly_summary"],
            weekly_failure_reasons=payload.get("weekly_failure_reasons"),
            version_name=payload["version_name"],
            version_file=payload["version_file"],
            previous_version_name=payload.get("previous_version_name"),
            version_summary=payload["version_summary"],
            version_failure_reasons=payload.get("version_failure_reasons"),
            issue_summary=payload["issue_summary"],
            issue_added_count=payload.get("issue_added_count"),
            upstream_tests=payload.get("upstream_tests"),
            local_case_summary=payload.get("local_case_summary"),
            local_case_status=payload.get("local_case_status"),
            ci_summary=payload["ci_summary"],
            weekly_cases=payload["weekly_cases"],
            version_cases=payload["version_cases"],
            issues=payload["issues"],
            warnings=payload.get("warnings") or None,
        )
        # 全量用例全景按版本单独缓存，不随快照走：这里不需要做任何继承
        self.db.add(snapshot)
        await self.db.flush()

        # 明细展开到独立表，便于按用例/原因分类聚合查询
        for row in payload["weekly_cases"]:
            self.db.add(
                UpstreamTestCaseResult(
                    snapshot_id=snapshot.id,
                    scope="weekly",
                    version_name=payload["version_name"],
                    test_path=row["test_path"][:500],
                    status=row["status"],
                    snippet=row["snippet"],
                    analysis=row["analysis"],
                    category=(row["category"] or None),
                    case_version=row["case_version"],
                    removed=row["removed"],
                )
            )
        for row in payload["version_cases"]:
            self.db.add(
                UpstreamTestCaseResult(
                    snapshot_id=snapshot.id,
                    scope="version",
                    version_name=payload["version_name"],
                    test_path=row["test_path"][:500],
                    status=row["status"],
                    snippet=row["snippet"],
                    analysis=row["analysis"],
                    category=(row["category"] or None),
                    case_version=row["case_version"],
                    removed=row["removed"],
                )
            )
        for row in payload["issues"]:
            self.db.add(
                UpstreamTestIssue(
                    snapshot_id=snapshot.id,
                    state=row["state"],
                    issue_number=row.get("issue_number"),
                    issue_url=row.get("issue_url"),
                    issue_title=(row.get("issue_title") or None),
                    test_path=(row.get("test_path") or None),
                    impact_level=row.get("impact_level"),
                    impact=row.get("impact"),
                    notes=row.get("notes"),
                )
            )

        await self.db.commit()
        logger.info(
            "Upstream test sync stored snapshot %s: weekly=%s version=%s issues=%s",
            snapshot.id,
            payload["weekly_summary"],
            payload["version_name"],
            payload["issue_summary"],
        )
        return {
            "success": True,
            "snapshot_id": snapshot.id,
            "weekly_summary": payload["weekly_summary"],
            "version_name": payload["version_name"],
            "version_summary": payload["version_summary"],
            "issue_summary": payload["issue_summary"],
            "warnings": payload.get("warnings") or [],
        }

    # ---------------------------------------------------------------- 查询

    async def _latest_snapshot(self) -> UpstreamTestSnapshot | None:
        stmt = (
            select(UpstreamTestSnapshot)
            .where(UpstreamTestSnapshot.status == "success")
            .order_by(UpstreamTestSnapshot.fetched_at.desc())
            .limit(1)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    async def get_overview(self) -> dict[str, Any]:
        """页面主视图：新增用例、本周 CI、全量 issue 三个板块。"""
        snapshot = await self._latest_snapshot()
        if snapshot is None:
            latest_any = (
                await self.db.execute(
                    select(UpstreamTestSnapshot)
                    .order_by(UpstreamTestSnapshot.fetched_at.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
            return {
                "available": False,
                "has_snapshot": latest_any is not None,
                "last_error": getattr(latest_any, "error_message", None),
                "message": "尚未同步上游测试结果",
            }

        fetched = _aware(snapshot.fetched_at)
        stale = bool(fetched and datetime.now(UTC) - fetched > STALE_AFTER)

        # 原因分类分布（本周失败/未知用例）
        category_rows = (
            await self.db.execute(
                select(
                    UpstreamTestCaseResult.category,
                    func.count(UpstreamTestCaseResult.id),
                )
                .where(
                    UpstreamTestCaseResult.snapshot_id == snapshot.id,
                    UpstreamTestCaseResult.scope == "weekly",
                    UpstreamTestCaseResult.category.is_not(None),
                )
                .group_by(UpstreamTestCaseResult.category)
                .order_by(func.count(UpstreamTestCaseResult.id).desc())
                .limit(12)
            )
        ).all()

        return {
            "available": True,
            "snapshot_id": snapshot.id,
            "fetched_at": fetched.isoformat() if fetched else None,
            "stale": stale,
            "source_repo": snapshot.source_repo,
            "warnings": snapshot.warnings or [],
            "weekly": {
                "file": snapshot.weekly_file,
                "summary": snapshot.weekly_summary or {},
                "categories": [
                    {"category": row[0], "count": int(row[1])} for row in category_rows
                ],
                "failure_reasons": snapshot.weekly_failure_reasons or [],
                # 本周失败用例关联的开启中 issue 数（与 CI 详情页那块口径一致）
                "issue_count": await self._count_issues_for_failed_cases(
                    snapshot.id, "weekly"
                ),
            },
            "version": {
                "name": snapshot.version_name,
                "file": snapshot.version_file,
                "previous_name": snapshot.previous_version_name,
                "summary": snapshot.version_summary or {},
                "failure_reasons": snapshot.version_failure_reasons or [],
            },
            "issues": {
                "summary": snapshot.issue_summary or {},
                "added_count": snapshot.issue_added_count,
            },
            "upstream_tests": snapshot.upstream_tests or {"available": False},
            "ci": snapshot.ci_summary or {"available": False},
        }

    # ---------------------------------------------------------------- 周报邮件

    async def send_report_email(
        self,
        *,
        recipients: list[str],
        risks: list[dict[str, str]],
    ) -> dict[str, Any]:
        """把最新快照渲染成周报邮件并发送（使用系统配置里的 SMTP）。"""
        snapshot = await self._latest_snapshot()
        if snapshot is None:
            return {
                "success": False,
                "recipients": recipients,
                "error": "尚未同步上游测试结果，无法生成周报邮件",
            }
        history = await self._upstream_history(snapshot)
        context = await self._report_context(snapshot, history)
        subject, html_content = render_report_email(context, risks)
        smtp_config = await get_smtp_config(self.db)
        if not str(smtp_config.get("smtp_host") or "").strip():
            return {
                "success": False,
                "recipients": recipients,
                "subject": subject,
                "error": "SMTP 未配置：请先在「管理 → 通知服务」填写 SMTP 服务器、账号与发件人",
            }
        result = await send_email(
            subject=subject,
            html_content=html_content,
            recipients=recipients,
            smtp_host=str(smtp_config.get("smtp_host") or ""),
            smtp_port=int(smtp_config.get("smtp_port") or 587),
            smtp_username=str(smtp_config.get("smtp_username") or ""),
            smtp_password=str(smtp_config.get("smtp_password") or ""),
            smtp_use_tls=bool(smtp_config.get("smtp_use_tls", True)),
            from_email=str(smtp_config.get("from_email") or ""),
        )
        return {
            "success": bool(result.get("success")),
            "recipients": recipients,
            "subject": subject,
            "error": result.get("error"),
        }

    async def _report_context(
        self,
        snapshot: UpstreamTestSnapshot,
        upstream_history: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """把快照整理成邮件渲染需要的上下文（口径与页面一致）。"""
        fetched = _aware(cast(datetime | None, snapshot.fetched_at))
        fetched_at_text = format_beijing_time(fetched)
        report_date = fetched_at_text[:10] if fetched_at_text != "-" else ""

        weekly_summary = dict(cast(dict[str, Any], snapshot.weekly_summary or {}))
        version_summary = dict(cast(dict[str, Any], snapshot.version_summary or {}))
        issue_summary = dict(cast(dict[str, Any], snapshot.issue_summary or {}))
        upstream_meta = dict(cast(dict[str, Any], snapshot.upstream_tests or {}))
        ci_summary = dict(cast(dict[str, Any], snapshot.ci_summary or {}))

        weekly_rows = cast(list[dict[str, Any]], snapshot.weekly_cases or [])
        version_rows = cast(list[dict[str, Any]], snapshot.version_cases or [])
        issue_rows_all = cast(list[dict[str, Any]], snapshot.issues or [])

        weekly_paths = {
            str(row.get("test_path"))
            for row in weekly_rows
            if row.get("test_path")
        }
        version_paths = {
            str(row.get("test_path"))
            for row in version_rows
            if row.get("test_path") and not _is_removed(row.get("removed"))
        }
        # 本版待迁移上 CI：只算「本版已通过」且「还没进入本周 CI 用例集合」的用例。
        # 已经包含在本周 CI 全量（1246 条）里的不能再重复计入分子。
        version_passed_paths = {
            str(row.get("test_path"))
            for row in version_rows
            if row.get("test_path")
            and not _is_removed(row.get("removed"))
            and row.get("status") == "passed"
        }
        pending = len(version_passed_paths - weekly_paths)

        weekly_total = int(weekly_summary.get("total") or 0)
        weekly_passed = int(weekly_summary.get("passed") or 0)
        version_total = int(version_summary.get("total") or 0)
        upstream_available = bool(upstream_meta.get("available"))
        upstream_count: int | None = None
        if upstream_available and upstream_meta.get("count") is not None:
            try:
                upstream_count = int(upstream_meta["count"])
            except (TypeError, ValueError):
                upstream_count = None

        numerator = weekly_total + pending
        rate_text = f"{numerator / upstream_count * 100:.1f}%" if upstream_count else "-"
        weekly_pass_rate = (
            f"{weekly_passed / weekly_total * 100:.1f}%" if weekly_total else "-"
        )

        version_name = cast(str | None, snapshot.version_name) or upstream_meta.get("version")
        previous_version = cast(str | None, snapshot.previous_version_name)

        # 本版新增 issue：与最新版本用例关联的未关闭 issue（与首页「新增 issue」口径一致）
        version_issue_rows = [
            item
            for item in issue_rows_all
            if item.get("state") == "open"
            and item.get("test_path")
            and str(item.get("test_path")) in version_paths
        ]
        version_issue_rows.sort(key=lambda item: -(item.get("issue_number") or 0))
        added_issues = (
            snapshot.issue_added_count
            if snapshot.issue_added_count is not None
            else len(version_issue_rows)
        )

        weekly_issue_count = await self._count_issues_for_failed_cases(
            cast(int, snapshot.id), "weekly"
        )

        local_summary = dict(
            cast(dict[str, Any], getattr(snapshot, "local_case_summary", None) or {})
        )
        version_trend = sorted(
            local_summary.get("files") or [],
            key=lambda row: _version_sort_key(str(row.get("version") or "")),
        )

        # 邮件里原因分类要完整列出：基于明细行重新聚合，不使用首页那份被截断的列表
        weekly_failure_reasons = _full_failure_reasons(weekly_rows)
        version_failure_reasons = _full_failure_reasons(version_rows)

        # 看板详情链接：沿用每日报告的公开地址口径（DASHBOARD_PUBLIC_URL / CORS 来源）
        dashboard_base = settings.report_base_url().rstrip("/")
        dashboard_link = f"{dashboard_base}/upstream-test" if dashboard_base else ""

        delta_text = "-"
        for index, row in enumerate(upstream_history):
            if row["version"] == str(version_name or ""):
                if index > 0:
                    delta = int(row["count"]) - int(upstream_history[index - 1]["count"])
                    delta_text = f"+{delta}" if delta > 0 else str(delta)
                break

        opened = int(issue_summary.get("open") or 0)
        if upstream_count:
            conclusion = (
                f"{version_name or '当前版本'} 上游共 {upstream_count} 条用例："
                f"本周 CI 执行 {weekly_total} 条（通过率 {weekly_pass_rate}），"
                f"本版新增用例 {version_total} 条（其中 {pending} 条待迁入 CI），"
                f"需迁移率 {rate_text}；当前未关闭 issue {opened} 个、"
                f"本版新增 issue {added_issues} 个。"
            )
        else:
            conclusion = (
                f"{version_name or '当前版本'} 本周 CI 执行 {weekly_total} 条"
                f"（通过率 {weekly_pass_rate}），本版新增用例 {version_total} 条"
                f"（其中 {pending} 条待迁入 CI）；当前未关闭 issue {opened} 个、"
                f"本版新增 issue {added_issues} 个。"
                "上游全量用例数暂不可用，需迁移率无法计算。"
            )

        return {
            "version": version_name,
            "previous_version": previous_version,
            "report_date": report_date,
            "fetched_at_text": fetched_at_text,
            "source_repo": snapshot.source_repo,
            "dashboard_link": dashboard_link,
            "conclusion": conclusion,
            "migration": {
                "weekly": weekly_total,
                "pending": pending,
                "numerator": numerator,
                "denominator": upstream_count,
                "rate_text": rate_text,
            },
            "upstream": {
                "available": upstream_available,
                "count": upstream_count,
                "reason": upstream_meta.get("reason"),
            },
            "upstream_delta_text": delta_text,
            "weekly": {
                "file": snapshot.weekly_file,
                "summary": weekly_summary,
                "failure_reasons": weekly_failure_reasons,
                "issue_count": weekly_issue_count,
            },
            "version_info": {
                "name": version_name,
                "previous_name": previous_version,
                "summary": version_summary,
                "failure_reasons": version_failure_reasons,
            },
            "issues": {
                "summary": issue_summary,
                "added_count": added_issues,
                "version_issues": version_issue_rows,
            },
            "ci": {
                "available": bool(ci_summary.get("available")),
                "workflow_name": ci_summary.get("workflow_name"),
                "latest": ci_summary.get("latest"),
            },
            "version_trend": version_trend,
            "upstream_history": upstream_history,
        }

    async def _upstream_history(
        self, current: UpstreamTestSnapshot
    ) -> list[dict[str, Any]]:
        """各版本的上游全量用例数（用于规模与增减），按版本号升序。"""
        rows = (
            await self.db.execute(
                select(UpstreamTestSnapshot)
                .where(UpstreamTestSnapshot.status == "success")
                .order_by(UpstreamTestSnapshot.fetched_at.desc())
                .limit(60)
            )
        ).scalars().all()
        by_version: dict[str, int] = {}
        for snap in rows:
            meta = dict(cast(dict[str, Any], snap.upstream_tests or {}))
            name = cast(str | None, snap.version_name) or meta.get("version")
            if not name or str(name) in by_version:
                continue
            if not meta.get("available") or meta.get("count") is None:
                continue
            try:
                by_version[str(name)] = int(meta["count"])
            except (TypeError, ValueError):
                continue
        current_meta = dict(cast(dict[str, Any], current.upstream_tests or {}))
        current_name = cast(str | None, current.version_name) or current_meta.get("version")
        if (
            current_name
            and current_meta.get("available")
            and current_meta.get("count") is not None
        ):
            try:
                by_version[str(current_name)] = int(current_meta["count"])
            except (TypeError, ValueError):
                pass
        history: list[dict[str, Any]] = []
        previous: int | None = None
        for name, count in sorted(by_version.items(), key=lambda item: _version_sort_key(item[0])):
            history.append(
                {
                    "version": name,
                    "count": count,
                    "delta": None if previous is None else count - previous,
                }
            )
            previous = count
        return history

    async def _load_landscape_cache(self) -> UpstreamTestLandscapeCache | None:
        """读取全景缓存（只保留一行）。"""
        stmt = (
            select(UpstreamTestLandscapeCache)
            .order_by(UpstreamTestLandscapeCache.id.asc())
            .limit(1)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none()

    @staticmethod
    def _public_landscape(payload: dict[str, Any]) -> dict[str, Any]:
        """对外返回时去掉内部字段（全量路径清单只用于特性视察）。"""
        return {key: value for key, value in payload.items() if key != "paths"}

    async def get_landscape(self) -> dict[str, Any]:
        """上游全量用例全景：只在分析版本切换时计算一次。

        缓存按版本命中：版本仍是 v0.34.0 时，无论每天同步、手动同步还是手动
        刷新页面，都直接返回上一次的结果，不重新取用例、不重算；只有版本变了
        才重新读取一次 vLLM 文件树并整体覆盖缓存。计算失败不写缓存，下次
        访问会重试（这次重试属于"首次计算还没成功"，不是重复分析）。
        """
        snapshot = await self._latest_snapshot()
        if snapshot is None:
            return {"available": False, "message": "尚未同步上游测试结果"}

        meta = cast(dict[str, Any], snapshot.upstream_tests or {})
        version = cast(str | None, snapshot.version_name) or meta.get("version")
        # local/ 全部 CSV 的执行情况汇总（随每次同步更新，不随全景缓存冻结）
        local_tests: dict[str, Any] = getattr(snapshot, "local_case_summary", None) or {}
        issues_summary: dict[str, Any] = getattr(snapshot, "issue_summary", None) or {}

        cache = await self._load_landscape_cache()
        if cache is not None:
            cached_payload = cast(dict[str, Any], cache.payload or {})
            # 版本号未知（例如本次同步的 local/ 目录读取失败）时不能判断版本是否
            # 切换过，直接沿用上一份全景，避免因为一次网络抖动把页面清空。
            if version is None:
                return {
                    **self._public_landscape(cached_payload),
                    "available": True,
                    "cached": True,
                    "local_tests": local_tests,
                    "issues_summary": issues_summary,
                }
            # 缓存命中要求版本一致且 payload 结构版本一致：升级字段后服务端自己
            # 重算一次，不需要用户手动清缓存。
            if (
                cache.version == version
                and cached_payload.get("schema") == LANDSCAPE_SCHEMA
            ):
                return {
                    **self._public_landscape(cached_payload),
                    "available": True,
                    "cached": True,
                    "local_tests": local_tests,
                    "issues_summary": issues_summary,
                }

        commit_sha = meta.get("commit_sha")
        if not version or not commit_sha:
            return {
                "available": False,
                "version": version,
                "reason": "缺少版本对应的 commit sha，请先完成一次同步",
            }

        try:
            payload = await UpstreamTestCollector().fetch_test_tree(commit_sha=str(commit_sha))
        except Exception as exc:  # noqa: BLE001 - 页面需要可读的失败原因
            reason = _request_error(exc)
            logger.warning("Failed to load vLLM tree for landscape: %s", reason)
            return {
                "available": False,
                "version": version,
                "reason": f"无法读取 vLLM 仓库文件树：{reason}",
            }

        landscape = build_landscape(
            payload.get("tree") or [],
            version=cast(str | None, version),
            commit_sha=str(commit_sha),
            tree_sha=payload.get("sha"),
            source_repo=f"{UPSTREAM_TEST_OWNER}/{UPSTREAM_TEST_REPO}",
            truncated=bool(payload.get("truncated")),
        )
        # 单行缓存：版本没变时上面已经直接返回，走到这里必然是版本变了（或首次计算）
        if cache is None:
            cache = UpstreamTestLandscapeCache(id=1)
            self.db.add(cache)
        row = cast(Any, cache)  # 经典 declarative Column 对 mypy 不友好
        row.version = version
        row.commit_sha = str(commit_sha)
        row.payload = landscape
        row.updated_at = datetime.now(UTC)
        await self.db.commit()
        return {
            **self._public_landscape(landscape),
            "available": True,
            "cached": False,
            "local_tests": local_tests,
            "issues_summary": issues_summary,
        }

    async def _landscape_paths(self) -> list[str]:
        """当前版本的全量用例路径清单（来自全景缓存，必要时先算一次全景）。"""
        cache = await self._load_landscape_cache()
        payload = cast(dict[str, Any], cache.payload or {}) if cache else {}
        paths = [str(item) for item in (payload.get("paths") or [])]
        if paths:
            return paths
        await self.get_landscape()
        cache = await self._load_landscape_cache()
        payload = cast(dict[str, Any], cache.payload or {}) if cache else {}
        return [str(item) for item in (payload.get("paths") or [])]

    async def get_feature_review(self, feature: str) -> dict[str, Any]:
        """特性覆盖视察：让大模型挑出与该特性相关的上游用例，再结合执行情况与 issue 出报告。

        两段式调用：先在全量路径里挑选（只信真实存在的路径），再把挑选结果的
        执行状态、原因分类、关联 issue 作为证据交给模型写总结。执行状态与 issue
        始终以数据库为准，模型只负责"挑"和"解释"。
        """
        try:
            feature = normalize_feature(feature)
        except ValueError as exc:
            return {"available": False, "reason": str(exc)}

        snapshot = await self._latest_snapshot()
        if snapshot is None:
            return {"available": False, "reason": "尚未同步上游测试结果"}

        meta = cast(dict[str, Any], snapshot.upstream_tests or {})
        version = cast(str | None, snapshot.version_name) or meta.get("version")
        commit_sha = meta.get("commit_sha")
        if not version or not commit_sha:
            return {"available": False, "reason": "缺少版本对应的 commit sha，请先完成一次同步"}

        paths = await self._landscape_paths()
        if not paths:
            return {
                "available": False,
                "reason": "缺少当前版本的全量用例清单，请先打开「上游用例全景」生成一次",
            }

        provider = (
            await self.db.execute(
                select(LLMProviderConfig)
                .where(LLMProviderConfig.enabled, LLMProviderConfig.is_active)
                .limit(1)
            )
        ).scalar_one_or_none()
        api_key = provider.decrypted_api_key if provider is not None else ""
        if provider is None or not api_key:
            return {
                "available": False,
                "feature": feature,
                "reason": "未配置可用的大模型：请在「系统配置」中启用一个 LLM 提供商并填写 API Key",
            }

        provider_name = cast(str, provider.provider)
        model_name = cast(str, provider.default_model)
        api_base = cast(str | None, provider.api_base_url)
        llm = LLMClient()

        system_prompt, user_prompt = build_selection_prompt(feature, version, paths)
        try:
            selection_result = await asyncio.wait_for(
                llm.generate(
                    provider=provider_name,
                    model=model_name,
                    api_key=api_key,
                    api_base=api_base,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=0.1,
                    max_tokens=4000,
                ),
                timeout=LLM_TIMEOUT_SECONDS,
            )
        except TimeoutError:
            return {"available": False, "feature": feature, "reason": "大模型挑选用例超时，请稍后重试"}
        except Exception as exc:  # noqa: BLE001 - 模型调用失败要给页面可读原因
            logger.warning("Feature review selection failed: %s", exc)
            return {
                "available": False,
                "feature": feature,
                "reason": f"大模型调用失败：{type(exc).__name__}",
            }

        selection = parse_selection(selection_result.content, paths)
        matched = selection["paths"]
        base = {
            "available": True,
            "feature": feature,
            "version": version,
            "commit_sha": str(commit_sha),
            "provider": provider_name,
            "model": model_name,
            "generated_at": datetime.now(UTC).isoformat(),
            "interpretation": selection["interpretation"],
            "confidence": selection["confidence"],
            "reported_total": selection["reported_total"],
            "truncated": selection["truncated"],
        }
        if not matched:
            return {
                **base,
                "summary": "大模型没有从当前版本的用例路径中找到与该特性明显相关的用例。",
                "conclusion": "",
                "cases": [],
                "problems": [],
                "gaps": [],
                "matched_total": 0,
            }

        case_rows = (
            await self.db.execute(
                select(UpstreamTestCaseResult).where(
                    UpstreamTestCaseResult.snapshot_id == cast(int, snapshot.id),
                    UpstreamTestCaseResult.test_path.in_(matched),
                )
            )
        ).scalars().all()
        issue_rows = (
            await self.db.execute(
                select(UpstreamTestIssue).where(
                    UpstreamTestIssue.snapshot_id == cast(int, snapshot.id),
                    UpstreamTestIssue.test_path.in_(matched),
                )
            )
        ).scalars().all()
        evidence = build_evidence(matched, case_rows, issue_rows)

        # 全量用例情况：给每条相关用例补上它在 local CSV 里的执行结果
        local_status = cast(
            dict[str, Any], getattr(snapshot, "local_case_status", None) or {}
        )
        local_summary: dict[str, int] = {
            "total": len(matched),
            "recorded": 0,
            "passed": 0,
            "failed": 0,
            "skipped": 0,
            "unknown": 0,
            "missing": 0,
        }
        for item in evidence:
            entry = local_status.get(item["path"])
            item["local"] = entry
            if not entry:
                local_summary["missing"] += 1
                continue
            local_summary["recorded"] += 1
            status = str(entry.get("status") or "unknown")
            key = status if status in ("passed", "failed", "skipped", "unknown") else "unknown"
            local_summary[key] += 1
        base["local_summary"] = local_summary

        system_prompt, user_prompt = build_report_prompt(
            feature, selection["interpretation"], version, evidence
        )
        try:
            report_result = await asyncio.wait_for(
                llm.generate(
                    provider=provider_name,
                    model=model_name,
                    api_key=api_key,
                    api_base=api_base,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=0.2,
                    # 相关用例可能上百条，留足逐条「涉及情况」的输出空间
                    max_tokens=12000,
                ),
                timeout=LLM_TIMEOUT_SECONDS,
            )
        except TimeoutError:
            return {
                **base,
                "cases": [{**item, "involvement": ""} for item in evidence],
                "summary": "",
                "conclusion": "",
                "problems": [],
                "gaps": [],
                "matched_total": len(matched),
                "report_error": "大模型生成分析报告超时，以下仅展示用例与执行情况",
            }
        except Exception as exc:  # noqa: BLE001
            logger.warning("Feature review report failed: %s", exc)
            return {
                **base,
                "cases": [{**item, "involvement": ""} for item in evidence],
                "summary": "",
                "conclusion": "",
                "problems": [],
                "gaps": [],
                "matched_total": len(matched),
                "report_error": "大模型生成分析报告失败，以下仅展示用例与执行情况",
            }

        report = parse_report(report_result.content, matched)
        cases = [
            {**item, "involvement": report["involvements"].get(item["path"], "")}
            for item in evidence
        ]
        return {
            **base,
            "summary": report["summary"],
            "conclusion": report["conclusion"],
            "problems": report["problems"],
            "gaps": report["gaps"],
            "cases": cases,
            "matched_total": len(matched),
        }

    async def list_cases(
        self,
        *,
        scope: str = "weekly",
        status: str | None = None,
        category: str | None = None,
        keyword: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> dict[str, Any]:
        snapshot = await self._latest_snapshot()
        if snapshot is None:
            return {"items": [], "total": 0, "page": page, "page_size": page_size}

        conditions = [
            UpstreamTestCaseResult.snapshot_id == snapshot.id,
            UpstreamTestCaseResult.scope == scope,
        ]
        if status:
            conditions.append(UpstreamTestCaseResult.status == status)
        if category:
            conditions.append(UpstreamTestCaseResult.category == category)
        if keyword:
            conditions.append(UpstreamTestCaseResult.test_path.like(f"%{keyword}%"))

        total = int(
            (
                await self.db.execute(
                    select(func.count(UpstreamTestCaseResult.id)).where(*conditions)
                )
            ).scalar_one()
        )

        rows = (
            await self.db.execute(
                select(UpstreamTestCaseResult)
                .where(*conditions)
                .order_by(UpstreamTestCaseResult.test_path.asc())
                .offset(max(0, (page - 1) * page_size))
                .limit(page_size)
            )
        ).scalars().all()

        return {
            "items": [
                {
                    "id": row.id,
                    "test_path": row.test_path,
                    "status": row.status,
                    "snippet": row.snippet,
                    "analysis": row.analysis,
                    "category": row.category,
                    "case_version": row.case_version,
                    "removed": row.removed,
                }
                for row in rows
            ],
            "total": total,
            "page": page,
            "page_size": page_size,
        }

    async def list_issues(
        self,
        *,
        state: str = "open",
        keyword: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> dict[str, Any]:
        snapshot = await self._latest_snapshot()
        if snapshot is None:
            return {"items": [], "total": 0, "page": page, "page_size": page_size}

        conditions = [
            UpstreamTestIssue.snapshot_id == snapshot.id,
            UpstreamTestIssue.state == state,
        ]
        if keyword:
            conditions.append(UpstreamTestIssue.issue_title.like(f"%{keyword}%"))

        total = int(
            (
                await self.db.execute(select(func.count(UpstreamTestIssue.id)).where(*conditions))
            ).scalar_one()
        )
        rows = (
            await self.db.execute(
                select(UpstreamTestIssue)
                .where(*conditions)
                .order_by(UpstreamTestIssue.issue_number.desc())
                .offset(max(0, (page - 1) * page_size))
                .limit(page_size)
            )
        ).scalars().all()

        return {
            "items": [
                {
                    "id": row.id,
                    "issue_number": row.issue_number,
                    "issue_url": row.issue_url,
                    "issue_title": row.issue_title,
                    "test_path": row.test_path,
                    "impact_level": row.impact_level,
                    "impact": row.impact,
                    "notes": row.notes,
                }
                for row in rows
            ],
            "total": total,
            "page": page,
            "page_size": page_size,
        }

    # ---------------------------------------------------------------- 详情

    async def get_version_detail(
        self,
        *,
        status: str | None = None,
        keyword: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> dict[str, Any]:
        """「新增用例」详情：最新版本用例表 + 与未通过用例关联的 issue。"""
        snapshot = await self._latest_snapshot()
        if snapshot is None:
            return {
                "cases": {"items": [], "total": 0, "page": page, "page_size": page_size},
                "issues": [],
                "version": None,
            }

        cases = await self.list_cases(
            scope="version", status=status, keyword=keyword, page=page, page_size=page_size
        )
        failed_paths = (
            await self.db.execute(
                select(UpstreamTestCaseResult.test_path)
                .where(
                    UpstreamTestCaseResult.snapshot_id == snapshot.id,
                    UpstreamTestCaseResult.scope == "version",
                    UpstreamTestCaseResult.status.in_(NOT_PASSED_STATUSES),
                )
                .distinct()
            )
        ).scalars().all()

        issues = await self._issues_for_paths(snapshot.id, list(failed_paths))
        return {
            "cases": cases,
            "issues": issues,
            "version": {
                "name": snapshot.version_name,
                "previous_name": snapshot.previous_version_name,
                "summary": snapshot.version_summary or {},
                "failure_reasons": snapshot.version_failure_reasons or [],
            },
        }

    async def get_ci_detail(
        self,
        *,
        status: str | None = None,
        keyword: str | None = None,
        page: int = 1,
        page_size: int = 20,
    ) -> dict[str, Any]:
        """「本周 CI」详情：本周用例表 + 失败用例关联的 issue。"""
        snapshot = await self._latest_snapshot()
        if snapshot is None:
            return {
                "cases": {"items": [], "total": 0, "page": page, "page_size": page_size},
                "issues": [],
                "ci": {"available": False},
            }

        cases = await self.list_cases(
            scope="weekly", status=status, keyword=keyword, page=page, page_size=page_size
        )
        failed_paths = (
            await self.db.execute(
                select(UpstreamTestCaseResult.test_path)
                .where(
                    UpstreamTestCaseResult.snapshot_id == snapshot.id,
                    UpstreamTestCaseResult.scope == "weekly",
                    UpstreamTestCaseResult.status.in_(NOT_PASSED_STATUSES),
                )
                .distinct()
            )
        ).scalars().all()

        issues = await self._issues_for_paths(snapshot.id, list(failed_paths))
        return {
            "cases": cases,
            "issues": issues,
            "ci": snapshot.ci_summary or {"available": False},
            "weekly": {
                "file": snapshot.weekly_file,
                "summary": snapshot.weekly_summary or {},
                "failure_reasons": snapshot.weekly_failure_reasons or [],
            },
        }

    async def _count_issues_for_failed_cases(
        self, snapshot_id: int, scope: str
    ) -> int:
        """统计某 scope 下未通过用例关联的开启中 issue 去重数量。

        与 CI 详情页「失败用例关联的 issue」同一口径，避免首页数字和详情页对不上。
        同一 issue 关联多个用例时只算一个。
        """
        stmt = (
            select(func.count(func.distinct(UpstreamTestIssue.issue_number)))
            .select_from(UpstreamTestIssue)
            .join(
                UpstreamTestCaseResult,
                (UpstreamTestCaseResult.snapshot_id == UpstreamTestIssue.snapshot_id)
                & (UpstreamTestCaseResult.test_path == UpstreamTestIssue.test_path),
            )
            .where(
                UpstreamTestIssue.snapshot_id == snapshot_id,
                UpstreamTestIssue.state == "open",
                UpstreamTestCaseResult.scope == scope,
                UpstreamTestCaseResult.status.in_(NOT_PASSED_STATUSES),
            )
        )
        return int((await self.db.execute(stmt)).scalar_one() or 0)

    async def _issues_for_paths(
        self, snapshot_id: int, test_paths: list[str]
    ) -> list[dict[str, Any]]:
        """取出与给定用例路径关联的未关闭 issue。"""
        if not test_paths:
            return []
        rows = (
            await self.db.execute(
                select(UpstreamTestIssue)
                .where(
                    UpstreamTestIssue.snapshot_id == snapshot_id,
                    UpstreamTestIssue.state == "open",
                    UpstreamTestIssue.test_path.in_(test_paths),
                )
                .order_by(UpstreamTestIssue.issue_number.desc())
            )
        ).scalars().all()
        return [
            {
                "id": row.id,
                "issue_number": row.issue_number,
                "issue_url": row.issue_url,
                "issue_title": row.issue_title,
                "test_path": row.test_path,
                "impact_level": row.impact_level,
                "impact": row.impact,
                "notes": row.notes,
            }
            for row in rows
        ]

    async def prune_history(self, keep: int = 30) -> int:
        """只保留最近 N 份快照，避免每日同步无限膨胀。"""
        ids = (
            await self.db.execute(
                select(UpstreamTestSnapshot.id)
                .order_by(UpstreamTestSnapshot.fetched_at.desc())
                .offset(keep)
            )
        ).scalars().all()
        if not ids:
            return 0
        await self.db.execute(
            delete(UpstreamTestIssue).where(UpstreamTestIssue.snapshot_id.in_(ids))
        )
        await self.db.execute(
            delete(UpstreamTestCaseResult).where(
                UpstreamTestCaseResult.snapshot_id.in_(ids)
            )
        )
        await self.db.execute(delete(UpstreamTestSnapshot).where(UpstreamTestSnapshot.id.in_(ids)))
        await self.db.commit()
        return len(ids)
