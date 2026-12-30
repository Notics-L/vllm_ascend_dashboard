"""
贡献者数据采集模块（重构版）。

从 GitHub 拉取 PR / commits / reviews / files，按 7 维聚合后写入
contributor_profiles 宽表（每贡献者一行），并保留 ImageBuildPlan 构建计划。

7 维原始指标：
    commits      PR 提交数
    code_files   代码文件变更数（merged PR）
    doc_files    文档文件变更数
    prs          PR 明细（merged / open / closed）
    active_days  近 90 天活跃天数
    review       检视次数 / 批准次数（Reviewer 角色）
    span         首次/最后贡献时间
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import delete, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from contributor_board.classifier import classify_commit
from contributor_board.repositories import resolve_contributor_repos
from contributor_board.role_analytics import detect_roles
from contributor_board.scoring_engine import (
    assign_tier,
    calculate_role_score,
    get_default_weights,
    infer_role,
)
from infrastructure.clients.github_client import (
    GitHubAPIError,
    GitHubClient,
    GitHubRateLimitError,
)
from infrastructure.core.config import settings
from infrastructure.core.github_credentials import global_github_configured
from infrastructure.db.base import SessionLocal as AsyncSessionLocal
from infrastructure.persistence.models import (
    Contributor,
    ContributorProfile,
    ContributorReviewEvent,
    ContributorSyncCheckpoint,
    ContributorSyncCursor,
    DailyCommit,
    DailyPR,
    ImageBuildPlan,
)
from infrastructure.tasks.background_task import BackgroundTaskTracker

# ── 日度明细补录常量 ─────────────────────────────────────────────
DAILY_FLUSH_EVERY = 50   # 每处理 N 个 PR 提交一次 DB（避免 session 长期持有大量未提交对象）
DAILY_CANCEL_CHECK_EVERY = 20  # 每 N 个 PR 检查一次取消状态
DAILY_CHECKPOINT_EVERY = 100  # 每处理 N 个 PR 落一次断点（供 cancel/限流后恢复）

logger = logging.getLogger(__name__)

# "Revert "原 commit message""
_REVERT_MESSAGE_RE = re.compile(r'^Revert\s+"(.+)"', re.DOTALL)
# 从 email / bio 中提取内部工号 (如 Z0012345 / 30012345)
_EMPLOYEE_ID_RE = re.compile(r"\bZ?\d{7,8}\b")

# 文档/方案文件扩展名
_DOC_EXT = {".md", ".rst", ".txt"}
# 文档/方案目录前缀
_DOC_DIR_PREFIXES = ("docs/", "releases/", "release_notes/")


def _is_doc_file(filename: str) -> bool:
    """判断是否为文档/方案文件。"""
    low = filename.lower()
    if any(low.startswith(p) for p in _DOC_DIR_PREFIXES):
        return True
    ext = low[low.rfind("."):]
    return ext in _DOC_EXT


def _min_dt(left, right):
    if left is None:
        return right
    if right is None:
        return left
    return min(left, right)


def _max_dt(left, right):
    if left is None:
        return right
    if right is None:
        return left
    return max(left, right)


def _ensure_utc(value: datetime | None) -> datetime | None:
    """统一成 UTC aware，避免与 GitHub 返回的 aware 时间直接比较时报错。"""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _cursor_window_start(cursor: Any, overlap_minutes: int = 5) -> datetime | None:
    """由上次扫描窗口结束时间计算下一窗口起点，并保留重叠区。"""
    base = _ensure_utc(getattr(cursor, "last_window_end_at", None)) or _ensure_utc(
        getattr(cursor, "last_success_at", None)
    )
    if base is None:
        return None
    return base - timedelta(minutes=overlap_minutes)


def _empty_profile() -> dict[str, Any]:
    """新建一个空的贡献者画像聚合桶。"""
    return {
        "contributor_id": None,
        "is_reviewer_only": False,
        "commits": 0,
        "code_files": 0,
        "doc_files": 0,
        "code_additions": 0,
        "code_deletions": 0,
        "pr_merged": 0,
        "pr_open": 0,
        "pr_closed": 0,
        "active_days": set(),
        "first_seen": None,
        "last_seen": None,
        "review_count": 0,
        "approval_count": 0,
        "first_review_hours": None,
        "merge_hours": None,
    }


@dataclass
class SyncResult:
    """同步结果数据类（保持字段名兼容，便于 service/scheduler 读取）。"""

    contributors_synced: int = 0
    commits_classified: int = 0
    build_plans_created: int = 0
    total_prs_scanned: int = 0
    errors: list[str] = field(default_factory=list)
    duration_seconds: float = 0
    synced_at: datetime | None = None


class ContributorSyncCollector:
    """贡献者同步采集器（重构版）。

    流程：
    1. 拉取时间范围内的全部 PR
    2. 对每个 PR 拉取 reviews / commits / files
    3. 按 PR 作者和 reviewer 聚合 7 维指标
    4. 写入 ContributorProfile 宽表（每贡献者一行）
    5. 更新 Contributor 主表（身份/角色）
    6. 为 PR 创建 ImageBuildPlan 构建计划（保留）
    """

    def __init__(
        self,
        github_client: GitHubClient,
        db_session: AsyncSession,
        progress_callback=None,
        cancel_check_func=None,
    ) -> None:
        self.github = github_client
        self.db = db_session
        self.owner = github_client.owner
        self.repo = github_client.repo
        self.repo_name = f"{self.owner}/{self.repo}"
        self.progress_callback = progress_callback
        self.cancel_check_func = cancel_check_func
        # 日度明细追踪（本次同步扫到的 PR + 每个 PR 的 commit sha），
        # 用于收尾前清理本仓库 stale 日度数据，保证窗口一致、无重复
        self._daily_pr_numbers: set[int] = set()
        self._daily_commit_shas: set[str] = set()
        # 增量同步只把窗口内新建的 PR 计入画像，避免按 updated_at 反复
        # 扫到旧 PR 后重复累加计数。日度明细仍按 updated_at 正常刷新。
        self._profile_since: datetime | None = None
        self._full_sync = False
        self._details_cache: dict[int, tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]] = {}
        self._daily_pr_cache: dict[int, DailyPR] = {}
        self._daily_commit_cache: dict[str, DailyCommit] = {}
        self._review_event_cache: dict[tuple[int, str, datetime], ContributorReviewEvent] = {}
        self._build_plan_cache: dict[int, ImageBuildPlan] = {}

    # ── 入口方法 ──────────────────────────────────────────────────

    async def collect(
        self,
        since: datetime | None = None,
        until: datetime | None = None,
        commit_profiles: bool = True,
        full_resync: bool = True,
    ) -> SyncResult:
        start_time = datetime.now(UTC)
        result = SyncResult()

        if since is None:
            since = datetime(2025, 1, 1, tzinfo=UTC)
        if until is None:
            until = datetime.now(UTC)
        since = _ensure_utc(since)
        until = _ensure_utc(until)

        self._profile_since = None if full_resync else since
        self._full_sync = bool(full_resync)

        logger.info(
            "Starting contributor sync: %s since=%s until=%s",
            self.repo_name,
            since.isoformat(),
            until.isoformat(),
        )

        # ── 尝试恢复断点 ──
        resumed = False
        last_processed_pr = 0
        cp = await self._load_checkpoint(since, until)
        if cp:
            profiles, pr_numbers_seen, last_processed_pr = cp
            resumed = True
            logger.info(
                "Resuming from checkpoint: %d PRs done, %d contributors aggregated",
                len(pr_numbers_seen), len(profiles),
            )
            # 断点恢复后内存里的 daily 追踪集合是空的，从 DB 恢复
            await self._finalize_daily_from_db()
        else:
            profiles: dict[str, dict[str, Any]] = {}
            pr_numbers_seen: set[int] = set()

        interrupted = False
        cancelled = False
        skipped = 0
        processed_since_flush = 0

        try:
            prs = await self._fetch_prs(since, until)
            result.total_prs_scanned = len(prs)
            if not prs and not resumed:
                logger.warning(
                    "Fetched 0 PRs for %s (since=%s until=%s) — likely API error, "
                    "invalid token, or genuinely empty range",
                    self.repo_name, since.isoformat(), until.isoformat(),
                )
            else:
                logger.info(
                    "Fetched %d PRs for contributor sync (%s)",
                    len(prs),
                    "resuming from checkpoint" if resumed else "full scan",
                )
            if self.progress_callback:
                await self.progress_callback(5, f"Fetched {len(prs)} PRs, processing...")

            total = len(prs)

            async def _flush_and_checkpoint(reason: str) -> None:
                """提交当前批次并写入与已提交数据对齐的断点。

                全量同步原先只在结束时 commit，导致一个事务里堆积数万条
                PR/commit 行；SQLAlchemy 的 autoflush 会在每次查询前把整个
                pending 队列刷一遍，数据处理到中途后呈 O(n²) 退化，表现为
                进度长时间停住。这里按批次提交，既避免长事务，也让断点与
                已落库的日度数据保持一致，取消/限流后可安全续跑。
                """
                nonlocal processed_since_flush
                try:
                    await self.db.commit()
                except Exception as flush_exc:
                    logger.warning("Contributor sync flush failed: %s", flush_exc)
                    try:
                        await self.db.rollback()
                    except Exception:
                        pass
                    return
                processed_since_flush = 0
                try:
                    await self._save_checkpoint(
                        profiles, pr_numbers_seen,
                        last_processed_pr, total,
                        since, until,
                        len(result.errors),
                        reason,
                    )
                except Exception as ckpt_exc:
                    logger.error("Failed to save checkpoint: %s", ckpt_exc)

            for idx, pr in enumerate(prs, 1):
                pr_number = pr.get("number")
                if pr_number is None:
                    continue

                # 定期检查取消状态（20 个 PR 一次，避免高频 DB 查询）
                if self.cancel_check_func and idx % DAILY_CANCEL_CHECK_EVERY == 0:
                    try:
                        if await self.cancel_check_func():
                            logger.info("Contributor sync cancelled at PR #%s", pr_number)
                            cancelled = True
                            # 先提交本批次已处理完的数据再落断点，保证再次触发时
                            # 能从当前位置续跑，而不是从头开始。
                            await _flush_and_checkpoint(
                                f"cancelled at PR #{pr_number} ({idx}/{total})"
                            )
                            if self.progress_callback:
                                await self.progress_callback(
                                    99, f"Cancelled at PR #{pr_number} ({idx}/{total})"
                                )
                            if not interrupted:
                                result.errors.append(
                                    f"CANCELLED at PR #{pr_number} ({idx}/{total} done)"
                                )
                            break
                    except Exception:
                        pass

                # 每批预取 PR 详情，把 GitHub 网络等待并行化；DB 写入仍在
                # 主循环串行完成，避免并发写同一 session。
                batch_size = self._prefetch_batch_size()
                if (idx - 1) % batch_size == 0:
                    batch_numbers = [
                        item.get("number")
                        for item in prs[idx - 1:idx - 1 + batch_size]
                        if item.get("number") is not None
                        and not (resumed and item.get("number") in pr_numbers_seen)
                    ]
                    await self._prefetch_pr_details(batch_numbers)

                # 断点续跑：跳过已完成的 PR
                if resumed and pr_number in pr_numbers_seen:
                    skipped += 1
                    continue

                if idx % 5 == 0 or idx == total:
                    pct = min(95, int(idx / max(1, total) * 90) + 5)
                    if self.progress_callback:
                        await self.progress_callback(pct, f"Processing PRs: {idx}/{total}")
                try:
                    await self._process_pr(pr, pr_number, profiles, pr_numbers_seen, result)
                    last_processed_pr = pr_number
                    processed_since_flush += 1
                    if processed_since_flush >= DAILY_FLUSH_EVERY:
                        await _flush_and_checkpoint(f"periodic at {idx}/{total}")
                except GitHubRateLimitError as e:
                    # 限流（客户端层已等待 RESET 窗口仍失败）：
                    # 当前 PR 尚未写入，先移出已完成集合，再提交此前成功的 PR
                    # 并保存断点，重新触发时从断点续跑。
                    pr_numbers_seen.discard(pr_number)
                    logger.error(
                        "Rate limited at PR #%s, saving checkpoint and aborting: %s",
                        pr_number, e,
                    )
                    result.errors.append(f"Rate limit at PR #{pr_number}: {e}")
                    await _flush_and_checkpoint(f"rate limit at PR #{pr_number}")
                    interrupted = True
                    break
                except GitHubAPIError as e:
                    pr_numbers_seen.discard(pr_number)
                    logger.error("API error PR #%s: %s", pr_number, e)
                    result.errors.append(f"API error PR #{pr_number}: {e}")
                except Exception as e:
                    pr_numbers_seen.discard(pr_number)
                    logger.error("Unexpected error PR #%s: %s", pr_number, e, exc_info=True)
                    result.errors.append(f"PR #{pr_number}: {e}")
                    continue

            if interrupted:
                logger.warning("Sync interrupted by rate limit, checkpoint saved for resume")
                if self.progress_callback:
                    await self.progress_callback(
                        99,
                        f"Rate limited at PR #{last_processed_pr} - checkpoint saved, "
                        f"re-trigger to resume ({skipped}/{total} already done)",
                    )
                result.contributors_synced = 0
                result.errors.append(
                    f"INTERRUPTED: rate limit at PR #{last_processed_pr}, "
                    f"checkpoint saved ({len(pr_numbers_seen)}/{total} PRs done)"
                )
            elif cancelled:
                logger.warning("Sync cancelled by user at PR #%s", last_processed_pr)
                result.contributors_synced = 0
                # 错误已在上面 cancel_check_func 检测时追加
            else:
                if skipped:
                    logger.info("Skipped %d already-processed PRs from checkpoint", skipped)
                # 画像最终合并前再次确认任务仍归当前执行者所有。部署或租约
                # 回收后，旧进程不应继续提交画像，避免与新任务并发写入。
                expired_owner = False
                if self.cancel_check_func:
                    try:
                        expired_owner = bool(await self.cancel_check_func())
                    except Exception:
                        pass
                if expired_owner:
                    logger.warning("Sync owner lost before profile commit; aborting %s", self.repo_name)
                    result.errors.append("CANCELLED before profile commit: task ownership lost")
                    result.contributors_synced = 0
                else:
                    # 先把最后一批日度明细落库，避免画像重建期间长事务继续膨胀
                    try:
                        await self.db.commit()
                    except Exception as flush_exc:
                        logger.warning("Final daily flush failed: %s", flush_exc)
                        try:
                            await self.db.rollback()
                        except Exception:
                            pass
                    processed_since_flush = 0
                    # 全量重建：在同一事务内清空并写入，commit 才一次性生效（原子化）
                    # commit_profiles=False 时，由调用方统一 commit（便于外层原子控制）
                    if full_resync:
                        await self._rebuild_profiles(profiles, result, commit_on_success=commit_profiles)
                        # 仅全量同步才清理窗口外的历史日度明细
                        await self._cleanup_stale_daily()
                    else:
                        await self._merge_profiles(profiles, result, commit_on_success=commit_profiles)
                    # 同步完成：清除断点
                    await self._clear_checkpoint()

        except Exception as e:
            logger.error("Contributor sync failed: %s", e, exc_info=True)
            result.errors.append(f"Sync failed: {e}")
            try:
                await self.db.rollback()
            except Exception:
                pass

        end_time = datetime.now(UTC)
        result.duration_seconds = (end_time - start_time).total_seconds()
        result.synced_at = end_time
        logger.info(
            "Contributor sync finished: contributors=%d prs=%d errors=%d duration=%.1fs%s",
            result.contributors_synced, result.total_prs_scanned,
            len(result.errors), result.duration_seconds,
            " (resumed)" if resumed else "",
        )
        return result

    # ── 私有方法：PR 拉取 ─────────────────────────────────────────

    async def _fetch_prs(self, since: datetime, until: datetime) -> list[dict[str, Any]]:
        try:
            return await self.github.get_pull_requests_by_updated_range(
                self.owner, self.repo, since, until, max_items=None,
                progress_callback=self.progress_callback,
            )
        except (GitHubRateLimitError, GitHubAPIError):
            raise
        except Exception as e:
            logger.error("Failed to fetch PRs since %s: %s", since.isoformat(), e)
            return []

    def _prefetch_batch_size(self) -> int:
        base = max(1, int(getattr(settings, "CONTRIBUTOR_PR_PREFETCH", 4) or 4))
        tokens = max(1, int(getattr(self.github, "token_count", 1) or 1))
        return max(1, min(8, base + (tokens - 1) * 2))

    # ── 私有方法：处理单个 PR ─────────────────────────────────────

    async def _fetch_pr_details(
        self, pr_number: int
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
        """优先取预取缓存，否则并发拉取 reviews / commits / files。"""
        cached = self._details_cache.pop(pr_number, None)
        if cached is not None:
            return cached
        return await self.github.get_pr_details_concurrent(
            self.owner, self.repo, pr_number
        )

    async def _prefetch_pr_details(self, pr_numbers: list[int]) -> None:
        """按批并发预取 PR 详情，数据库写入仍由主循环串行完成。"""
        if not pr_numbers:
            return
        self._details_cache.clear()
        self._daily_pr_cache.clear()
        self._daily_commit_cache.clear()
        self._review_event_cache.clear()
        self._build_plan_cache.clear()
        details_map = await self.github.get_pr_details_batch(
            self.owner, self.repo, pr_numbers
        )
        missing = [number for number in pr_numbers if number not in details_map]
        results: list[Any] = []
        if missing:
            rest_results = await asyncio.gather(
                *(self.github.get_pr_details_concurrent(self.owner, self.repo, number)
                  for number in missing),
                return_exceptions=True,
            )
            for number, details in zip(missing, rest_results, strict=False):
                if isinstance(details, Exception):
                    logger.warning("Prefetch PR #%s details failed: %s", number, details)
                    details_map[number] = details
                else:
                    details_map[number] = details
        for number in pr_numbers:
            details = details_map.get(number)
            if details is None or isinstance(details, Exception):
                results.append(details if details is not None else RuntimeError("prefetch failed"))
                continue
            self._details_cache[number] = details
            results.append(details)
        await self._preload_detail_caches(pr_numbers, results)

    async def _preload_detail_caches(
        self,
        pr_numbers: list[int],
        results: list[Any],
        *,
        include_build_plans: bool = True,
    ) -> None:
        """按批预加载日度 PR、日度 Commit 和 Review 事件，减少逐条查询。"""
        successful_numbers = [
            number for number, details in zip(pr_numbers, results, strict=False)
            if not isinstance(details, Exception)
        ]
        if not successful_numbers:
            return
        commit_shas = {
            commit.get("sha", "")
            for details in results
            if not isinstance(details, Exception)
            for commit in details[1]
            if commit.get("sha")
        }

        pr_rows = (
            await self.db.execute(
                select(DailyPR).where(
                    DailyPR.project == self.repo_name,
                    DailyPR.pr_number.in_(successful_numbers),
                )
            )
        ).scalars().all()
        for row in pr_rows:
            existing = self._daily_pr_cache.get(row.pr_number)
            if existing is None or (row.id or 0) > (existing.id or 0):
                self._daily_pr_cache[row.pr_number] = row

        if commit_shas:
            commit_rows = (
                await self.db.execute(
                    select(DailyCommit).where(
                        DailyCommit.project == self.repo_name,
                        DailyCommit.sha.in_(commit_shas),
                    )
                )
            ).scalars().all()
            for row in commit_rows:
                existing = self._daily_commit_cache.get(row.sha)
                if existing is None or (row.id or 0) > (existing.id or 0):
                    self._daily_commit_cache[row.sha] = row

        review_rows = (
            await self.db.execute(
                select(ContributorReviewEvent).where(
                    ContributorReviewEvent.repo_name == self.repo_name,
                    ContributorReviewEvent.pr_number.in_(successful_numbers),
                )
            )
        ).scalars().all()
        for row in review_rows:
            key = (row.pr_number, row.reviewer, _ensure_utc(row.submitted_at))
            self._review_event_cache[key] = row

        if include_build_plans:
            plan_rows = (
                await self.db.execute(
                    select(ImageBuildPlan).where(
                        ImageBuildPlan.repo_name == self.repo_name,
                        ImageBuildPlan.pr_number.in_(successful_numbers),
                    )
                )
            ).scalars().all()
            for row in plan_rows:
                existing = self._build_plan_cache.get(row.pr_number)
                if existing is None or (row.id or 0) > (existing.id or 0):
                    self._build_plan_cache[row.pr_number] = row

    async def _fetch_backfill_details(
        self, pr_number: int
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        commits, files = await asyncio.gather(
            self.github.get_pr_commits(self.owner, self.repo, pr_number),
            self.github.get_pr_files(self.owner, self.repo, pr_number),
            return_exceptions=True,
        )
        for result in (commits, files):
            if isinstance(result, GitHubRateLimitError):
                raise result
        if isinstance(commits, Exception):
            logger.warning("backfill commits PR #%s failed: %s", pr_number, commits)
            commits = []
        if isinstance(files, Exception):
            logger.warning("backfill files PR #%s failed: %s", pr_number, files)
            files = []
        return (
            commits if isinstance(commits, list) else [],
            files if isinstance(files, list) else [],
        )

    async def _prefetch_backfill_details(self, pr_numbers: list[int]) -> None:
        if not pr_numbers:
            return
        self._details_cache.clear()
        self._daily_pr_cache.clear()
        self._daily_commit_cache.clear()
        self._review_event_cache.clear()
        self._build_plan_cache.clear()
        details_map = await self.github.get_pr_details_batch(
            self.owner, self.repo, pr_numbers, include_reviews=False
        )
        missing = [number for number in pr_numbers if number not in details_map]
        if missing:
            rest_results = await asyncio.gather(
                *(self._fetch_backfill_details(number) for number in missing),
                return_exceptions=True,
            )
            for number, details in zip(missing, rest_results, strict=False):
                if isinstance(details, Exception):
                    details_map[number] = details
                else:
                    details_map[number] = ([], details[0], details[1])
        preload_results: list[Any] = []
        for number in pr_numbers:
            details = details_map.get(number)
            if isinstance(details, Exception) or details is None:
                logger.warning("Prefetch backfill PR #%s details failed: %s", number, details)
                preload_results.append(details if details is not None else RuntimeError("prefetch failed"))
                continue
            self._details_cache[number] = details
            preload_results.append(details)
        await self._preload_detail_caches(
            pr_numbers, preload_results, include_build_plans=False
        )

    async def _record_review_event(
        self, review: dict[str, Any], pr_number: int
    ) -> bool:
        """写入一条 Review 事件，返回是否为首次看到该事件。"""
        reviewer = (review.get("user") or {}).get("login", "")
        submitted_at = self._parse_datetime(review.get("submitted_at"))
        if not reviewer or submitted_at is None:
            return False
        cache_key = (pr_number, reviewer, submitted_at)
        existing = self._review_event_cache.get(cache_key)
        if existing is None:
            existing = (
                await self.db.execute(
                    select(ContributorReviewEvent).where(
                        ContributorReviewEvent.repo_name == self.repo_name,
                        ContributorReviewEvent.pr_number == pr_number,
                        ContributorReviewEvent.reviewer == reviewer,
                        ContributorReviewEvent.submitted_at == submitted_at,
                    )
                )
            ).scalars().first()
        state = str(review.get("state") or "COMMENTED")
        if existing is not None:
            existing.state = state
            existing.review_id = review.get("id")
            self._review_event_cache[cache_key] = existing
            return False
        new_event = ContributorReviewEvent(
            repo_name=self.repo_name,
            pr_number=pr_number,
            reviewer=reviewer,
            review_id=review.get("id"),
            state=state,
            submitted_at=submitted_at,
        )
        self.db.add(new_event)
        self._review_event_cache[cache_key] = new_event
        return True

    async def _process_pr(
        self,
        pr: dict[str, Any],
        pr_number: int,
        profiles: dict[str, dict[str, Any]],
        pr_numbers_seen: set[int],
        result: SyncResult,
    ) -> None:
        pr_numbers_seen.add(pr_number)
        user_info = pr.get("user") or {}
        author = user_info.get("login") or ""
        if not author:
            return

        pr_created = self._parse_datetime(pr.get("created_at"))
        pr_merged_at = self._parse_datetime(pr.get("merged_at"))
        pr_state = pr.get("state", "closed")
        is_merged = bool(pr.get("merged_at")) or (pr_state == "closed" and bool(pr.get("merged")))
        count_for_profile = not (
            self._profile_since is not None
            and pr_created is not None
            and pr_created < self._profile_since
        )

        # 并发拉取 reviews / commits / files（优先使用批量预取缓存）
        reviews, commits, pr_files = await self._fetch_pr_details(pr_number)

        # 文件统计（用去重后的路径集，避免多 commit cherry-pick 重复计数）
        code_paths: set[str] = set()
        doc_paths: set[str] = set()
        for f in pr_files:
            fname = f.get("filename", "")
            if not fname:
                continue
            (doc_paths if _is_doc_file(fname) else code_paths).add(fname)

        # 活跃天数：PR 创建日 + 每个提交日 + 检视日
        active_days: set[date] = set()
        if pr_created:
            active_days.add(pr_created.date())

        # ── PR 作者 ──
        author_email = ""
        commit_shas: list[str] = []
        commit_types: list[str] = []
        commit_authors: dict[str, dict[str, Any]] = {}
        for commit in commits:
            sha = commit.get("sha", "")
            if not sha:
                continue
            commit_shas.append(sha)
            cmsg = (commit.get("commit") or {}).get("message", "")
            ccls = classify_commit(cmsg, [])
            commit_types.append(ccls.commit_type.value)
            commit_author = (commit.get("author") or {}).get("login", "")
            if not commit_author:
                commit_author = author
            commit_authors[commit_author] = commit.get("author") or {}
            cdt = self._parse_datetime((commit.get("author") or {}).get("date"))
            if cdt:
                active_days.add(cdt.date())
            email = (commit.get("commit", {}).get("author") or {}).get("email", "")
            if email and commit_author == author:
                author_email = email

        author_profile = self._ensure_profile(profiles, author, user_info)
        for commit_author, commit_user in commit_authors.items():
            self._ensure_profile(profiles, commit_author, commit_user)
        if count_for_profile:
            author_profile["active_days"] |= active_days  # type: ignore[operator]
            if pr_created:
                self._touch_profile(author_profile, pr_created)

        # 文件/提交计数（仅 merged PR 计入 code/doc files，避免未合入改动污染质量维）
        if count_for_profile and is_merged:
            author_profile["code_files"] += len(code_paths)
            author_profile["doc_files"] += len(doc_paths)
            author_profile["code_additions"] += int(pr.get("additions") or 0)
            author_profile["code_deletions"] += int(pr.get("deletions") or 0)
            author_profile["pr_merged"] += 1
            if pr_merged_at:
                created = pr_created or pr_merged_at
                if created and pr_merged_at > created:
                    hours = (pr_merged_at - created).total_seconds() / 3600
                    if author_profile["merge_hours"] is None:
                        author_profile["merge_hours"] = hours
                    else:
                        author_profile["merge_hours"] += hours
        elif count_for_profile and pr_state == "open":
            author_profile["pr_open"] += 1
        elif count_for_profile:
            author_profile["pr_closed"] += 1

        result.commits_classified += len(commits)
        if count_for_profile:
            author_profile["commits"] += len(commits)
            author_email_set = author_email
            if author_email_set:
                self._set_email(author_profile, author_email_set)

        # ── Reviewers ──
        # Review 事件独立落表。全量同步按事件全量重建，增量同步只对首次
        # 看到的事件累加，旧 PR 上的新 Review 可以进入画像而不会重复计数。
        for review in reviews:
            rv_login = (review.get("user") or {}).get("login", "")
            if not rv_login or rv_login == "app" or rv_login == author:
                continue
            is_new_event = await self._record_review_event(review, pr_number)
            rv_profile = self._ensure_profile(profiles, rv_login, None, reviewer_only=True)
            if not (self._full_sync or is_new_event):
                continue
            rv_profile["review_count"] += 1
            if review.get("state") == "APPROVED":
                rv_profile["approval_count"] += 1
            rdt = self._parse_datetime(review.get("submitted_at"))
            if rdt:
                # 让纯评审人的 last_seen/first_seen 也反映评审活动，
                # 否则按时间窗口筛选时会把最近只做 Review 的人误判为不活跃。
                self._touch_profile(rv_profile, rdt)
                if author_profile.get("_first_review_anchor") is None:
                    author_profile["_first_review_anchor"] = rdt
                # 首次检视响应时长
                if pr_created and rdt > pr_created:
                    hours = (rdt - pr_created).total_seconds() / 3600
                    if author_profile["first_review_hours"] is None:
                        author_profile["first_review_hours"] = hours
                    else:
                        author_profile["first_review_hours"] = min(author_profile["first_review_hours"], hours)

        # ── 日度明细（贡献者详情页趋势/热力图/分布/时间线）──
        # 注意：_write_daily_pr / _write_daily_commits 是 async 方法，必须 await
        # 否则 coroutine 被创建但从不执行，日度数据全部丢失
        try:
            await self._write_daily_pr(pr, pr_number, pr_state, is_merged, pr_created, pr_merged_at, commits, reviews)
        except Exception as e:
            logger.warning("daily PR #%s write skipped: %s", pr_number, e)
            result.errors.append(f"daily PR #{pr_number}: {e}")
        try:
            await self._write_daily_commits(pr, pr_number, author, commits, pr_files, reviews)
        except Exception as e:
            logger.warning("daily commits PR #%s write skipped: %s", pr_number, e)
            result.errors.append(f"daily commits PR #{pr_number}: {e}")

        # ── 构建计划（保留）──
        # Build Plan 失败不应影响画像聚合：若让它冒泡到 collect 的 except 分支，
        # 会触发共享 session 的 db.rollback()，连带撤销未提交的 DELETE/画像，
        # 导致后续 INSERT 撞上残留行报 1062。这里就地捕获并记录。
        try:
            await self._create_build_plan_from_pr(
                pr, pr_number, commit_shas, commit_types, sorted(code_paths | doc_paths), result
            )
        except Exception as e:
            logger.warning("build plan PR #%s skipped: %s", pr_number, e)
            result.errors.append(f"build plan PR #{pr_number}: {e}")

    # ── 私有方法：日度明细写入（贡献者详情页图表）────────────────────

    async def _write_daily_pr(
        self,
        pr: dict[str, Any],
        pr_number: int,
        pr_state: str,
        is_merged: bool,
        pr_created: datetime | None,
        pr_merged_at: datetime | None,
        commits: list[dict[str, Any]],
        reviews: list[dict[str, Any]],
    ) -> None:
        """把当前 PR 按 created_at 的 data_date 写入 daily_prs（幂等 upsert）。"""
        if pr_created is None:
            pr_created = pr_merged_at or datetime.now(UTC)
        data_date = pr_created.date()
        project = self.repo_name

        user_info = pr.get("user") or {}
        author = user_info.get("login") or ""
        if not author:
            self._daily_pr_numbers.add(pr_number)
            return

        # 拉取 PR 关联的 commit sha 列表（用于 commits JSON 列 + 后续清理追踪）
        pr_commit_shas: list[str] = []
        for c in commits:
            sha = c.get("sha", "")
            if sha:
                pr_commit_shas.append(sha)
        self._daily_pr_numbers.add(pr_number)
        self._daily_commit_shas.update(pr_commit_shas)

        row = self._daily_pr_cache.pop(pr_number, None)
        if row is None:
            stmt = (
                select(DailyPR)
                .where(DailyPR.project == project)
                .where(DailyPR.pr_number == pr_number)
                .order_by(DailyPR.id.desc())
            )
            qr = await self.db.execute(stmt)
            row = qr.scalars().first()

        title = pr.get("title") or f"PR #{pr_number}"
        html_url = pr.get("html_url") or f"https://github.com/{project}/pull/{pr_number}"
        labels = [label.get("name") for label in (pr.get("labels") or []) if label.get("name")]
        body = pr.get("body") or ""

        if row is None:
            row = DailyPR(
                project=project,
                pr_number=pr_number,
                title=title,
                state=pr_state,
                author=author,
                created_at=pr_created,
                merged_at=pr_merged_at,
                html_url=html_url,
                labels=labels,
                body=body,
                commits=pr_commit_shas,
                data_date=data_date,
                fetched_at=datetime.now(UTC),
            )
            self.db.add(row)
        else:
            row.title = title
            row.state = pr_state
            row.author = author
            row.created_at = pr_created
            row.merged_at = pr_merged_at
            row.html_url = html_url
            row.labels = labels
            row.body = body
            row.commits = pr_commit_shas
            row.data_date = data_date
            row.fetched_at = datetime.now(UTC)

    async def _write_daily_commits(
        self,
        pr: dict[str, Any],
        pr_number: int,
        author: str,
        commits: list[dict[str, Any]],
        pr_files: list[dict[str, Any]],
        reviews: list[dict[str, Any]],
    ) -> None:
        """把每个 commit 按其 author.date 的 data_date 写入 daily_commits。

        去重：同一个 sha 在同一 PR 里只写一次（GitHub /commits 已去重）。
        跨 PR 的同一 sha（cherry-pick）会保留多行（不同 pr_number），属正常。
        代码行增删：优先取 commit-level patch 行数（如果 API 已带）；
        否则用 PR 级 additions/deletions 按 commit 数均摊（近似，避免空图）。
        """
        project = self.repo_name
        if not commits:
            return

        pr_total_add = pr.get("additions") or 0
        pr_total_del = pr.get("deletions") or 0
        # 均摊到每个 commit（无 patch 级别的精确行数时用）
        per_commit_add = pr_total_add / len(commits)
        per_commit_del = pr_total_del / len(commits)

        pr_title = pr.get("title") or f"PR #{pr_number}"
        pr_desc = pr.get("body") or ""
        for commit in commits:
            sha = commit.get("sha", "")
            if not sha:
                continue
            self._daily_commit_shas.add(sha)

            cinfo = commit.get("commit") or {}
            cmsg = cinfo.get("message") or ""
            c_author_github = (commit.get("author") or {}).get("login") or author
            c_author_email = (cinfo.get("author") or {}).get("email") or ""
            c_committed_dt = (cinfo.get("author") or {}).get("date")
            c_committed = self._parse_datetime(c_committed_dt)
            # GitHub /commits 返回的 committed_date 在 commit.committed_date 字段
            c_committed_date = cinfo.get("committed_date")
            c_committed = self._parse_datetime(c_committed_date) or c_committed

            if c_committed is None:
                continue
            data_date = c_committed.date()

            # 增删行数：commit 级 patch 行（如有）否则均摊
            patch_lines = commit.get("stats") or {}
            additions = int(patch_lines.get("additions") or per_commit_add)
            deletions = int(patch_lines.get("deletions") or per_commit_del)

            # 文件变更：PR 级（commit 级通常没有）
            files_list: list[str] = [f.get("filename", "") for f in pr_files if f.get("filename")]

            short_sha = sha[:7]
            commit_html = f"https://github.com/{project}/commit/{sha}"

            row = self._daily_commit_cache.pop(sha, None)
            if row is None:
                stmt = (
                    select(DailyCommit)
                    .where(DailyCommit.project == project)
                    .where(DailyCommit.sha == sha)
                    .order_by(DailyCommit.id.desc())
                )
                qr = await self.db.execute(stmt)
                row = qr.scalars().first()

            if row is None:
                row = DailyCommit(
                    project=project,
                    sha=sha,
                    short_sha=short_sha,
                    message=cmsg[:1000],
                    full_message=cmsg,
                    author=c_author_github,
                    author_email=c_author_email or None,
                    committed_at=c_committed,
                    html_url=commit_html,
                    pr_number=pr_number,
                    pr_title=pr_title,
                    pr_description=pr_desc,
                    files_changed=files_list,
                    additions=additions,
                    deletions=deletions,
                    data_date=data_date,
                    fetched_at=datetime.now(UTC),
                )
                self.db.add(row)
            else:
                row.message = cmsg[:1000]
                row.full_message = cmsg
                row.author = c_author_github
                row.author_email = c_author_email or None
                row.committed_at = c_committed
                row.pr_number = pr_number
                row.pr_title = pr_title
                row.pr_description = pr_desc
                row.files_changed = files_list
                row.additions = additions
                row.deletions = deletions
                row.data_date = data_date
                row.fetched_at = datetime.now(UTC)

    async def _cleanup_stale_daily(self) -> None:
        """删除本仓库中：
        1. sha 不在本次 commit 集里的 daily_commits 行（PR 被合入后 commit 集外的残留）
        2. pr_number 不在本次 PR 集里的 daily_prs 行

        这是幂等 upsert + 全量重建语义下对 stale 数据的清理。
        仅删除本仓库（project=self.repo_name）的行，绝不动其它仓库。
        """
        if self._daily_pr_numbers:
            await self.db.execute(
                delete(DailyPR).where(
                    DailyPR.project == self.repo_name,
                    DailyPR.pr_number.not_in(self._daily_pr_numbers),
                )
            )
        if self._daily_commit_shas:
            # 批量 not_in 在 MySQL 有 65535 参数上限，分块处理
            shas = list(self._daily_commit_shas)
            for i in range(0, len(shas), 5000):
                chunk = shas[i:i + 5000]
                await self.db.execute(
                    delete(DailyCommit).where(
                        DailyCommit.project == self.repo_name,
                        DailyCommit.sha.not_in(chunk),
                    )
                )
        logger.info(
            "Cleaned stale daily rows for %s (prs=%d, commits=%d)",
            self.repo_name, len(self._daily_pr_numbers), len(self._daily_commit_shas),
        )

    # ── 私有方法：断点持久化（跨额度窗口续跑）───────────────────────

    @staticmethod
    def _serialize_profiles(profiles: dict[str, dict[str, Any]]) -> str:
        """把 profiles dict 序列化为 JSON（set 转 sorted list，date 转 iso）。"""

        def _conv(obj: Any) -> Any:
            if isinstance(obj, set):
                return sorted(str(x) for x in obj)
            if isinstance(obj, date):
                return obj.isoformat()
            if isinstance(obj, datetime):
                return obj.isoformat()
            return str(obj)

        return json.dumps(profiles, default=_conv, ensure_ascii=False)

    @staticmethod
    def _deserialize_profiles(raw: str) -> dict[str, dict[str, Any]]:
        """反序列化 profiles JSON，还原 set / date 对象。"""
        data: dict[str, dict[str, Any]] = json.loads(raw)
        for prof in data.values():
            ad = prof.get("active_days")
            if isinstance(ad, list):
                prof["active_days"] = {date.fromisoformat(s) for s in ad}
            for key in ("first_seen", "last_seen"):
                val = prof.get(key)
                if isinstance(val, str):
                    prof[key] = date.fromisoformat(val)
        return data

    async def _save_checkpoint(
        self,
        profiles: dict[str, dict[str, Any]],
        pr_numbers_done: set[int],
        last_processed_pr: int,
        total_prs: int,
        since: datetime,
        until: datetime,
        errors_count: int,
        abort_reason: str,
    ) -> None:
        """在独立 session 中保存断点（主 session 可能已 rollback）。

        仅保存 checkpoint_kind='full_sync'，与 daily_backfill 类型互不干扰。
        """
        profiles_json = self._serialize_profiles(profiles)
        async with AsyncSessionLocal() as cdb:
            existing = (
                await cdb.execute(
                    select(ContributorSyncCheckpoint).where(
                        ContributorSyncCheckpoint.repo_name == self.repo_name,
                        ContributorSyncCheckpoint.status == "active",
                        ContributorSyncCheckpoint.checkpoint_kind == "full_sync",
                    )
                )
            ).scalars().first()

            if existing:
                existing.last_processed_pr = last_processed_pr
                existing.total_prs = total_prs
                existing.since_date = since.date()
                existing.until_date = until.date()
                existing.profiles_snapshot = profiles_json
                existing.pr_numbers_done = sorted(pr_numbers_done)
                existing.contributors_count = len(profiles)
                existing.errors_count = errors_count
                existing.abort_reason = abort_reason[:500]
                existing.last_updated = datetime.now(UTC)
            else:
                cdb.add(ContributorSyncCheckpoint(
                    repo_name=self.repo_name,
                    checkpoint_kind="full_sync",
                    last_processed_pr=last_processed_pr,
                    total_prs=total_prs,
                    since_date=since.date(),
                    until_date=until.date(),
                    profiles_snapshot=profiles_json,
                    pr_numbers_done=sorted(pr_numbers_done),
                    contributors_count=len(profiles),
                    errors_count=errors_count,
                    abort_reason=abort_reason[:500],
                    status="active",
                    last_updated=datetime.now(UTC),
                ))
            await cdb.commit()
        logger.info(
            "Checkpoint saved: repo=%s last_pr=%d total=%d contributors=%d",
            self.repo_name, last_processed_pr, total_prs, len(profiles),
        )

    async def _load_checkpoint(
        self,
        since: datetime,
        until: datetime,
    ) -> tuple[dict[str, dict[str, Any]], set[int], int] | None:
        """加载匹配的 active checkpoint；窗口不匹配则清除旧 checkpoint。

        Returns:
            (profiles, pr_numbers_done, last_processed_pr) 或 None（无有效断点）
        """
        async with AsyncSessionLocal() as cdb:
            cp = (
                await cdb.execute(
                    select(ContributorSyncCheckpoint).where(
                        ContributorSyncCheckpoint.repo_name == self.repo_name,
                        ContributorSyncCheckpoint.status == "active",
                        ContributorSyncCheckpoint.checkpoint_kind == "full_sync",
                    )
                )
            ).scalars().first()
            if cp is None:
                return None

            # 校验时间窗口是否一致
            # until 允许 checkpoint 保存了原"至今"结束日期，新的"至今"请求可以续跑；
            # 只有当前结束日期早于断点（窗口缩小）时才丢弃，避免残留状态。
            cp_since: date = cp.since_date
            cp_until: date | None = cp.until_date
            since_d: date = since.date()
            until_d: date = until.date()
            if cp_since != since_d:
                logger.info(
                    "Checkpoint since mismatch (%s vs current %s), discarding",
                    cp_since, since_d,
                )
                cdb.delete(cp)
                await cdb.commit()
                return None
            if cp_until is not None and cp_until > until_d:
                logger.info(
                    "Checkpoint until is ahead of current window (%s vs %s), discarding",
                    cp_until, until_d,
                )
                cdb.delete(cp)
                await cdb.commit()
                return None

            profiles = self._deserialize_profiles(cp.profiles_snapshot)
            pr_done: set[int] = set(cp.pr_numbers_done or [])
            return profiles, pr_done, cp.last_processed_pr

    async def _clear_checkpoint(self) -> None:
        """同步完成后清除 active checkpoint（仅 full_sync 类型）。"""
        async with AsyncSessionLocal() as cdb:
            cps = (
                await cdb.execute(
                    select(ContributorSyncCheckpoint).where(
                        ContributorSyncCheckpoint.repo_name == self.repo_name,
                        ContributorSyncCheckpoint.status == "active",
                        ContributorSyncCheckpoint.checkpoint_kind == "full_sync",
                    )
                )
            ).scalars().all()
            for cp in cps:
                cdb.delete(cp)
            if cps:
                await cdb.commit()
                logger.info("Cleared %d active full_sync checkpoint(s) for %s", len(cps), self.repo_name)

    async def _finalize_daily_from_db(self) -> None:
        """从 daily_prs 表重建 _daily_pr_numbers / _daily_commit_shas，
        然后调用 _cleanup_stale_daily。用于跨窗口续跑：断点恢复后内存里的
        追踪集合是空的，需要从数据库里已有的行恢复，保证清理不会误删。"""
        result = await self.db.execute(
            select(DailyPR.pr_number, DailyPR.commits).where(
                DailyPR.project == self.repo_name
            )
        )
        self._daily_pr_numbers.clear()
        self._daily_commit_shas.clear()
        for row in result:
            self._daily_pr_numbers.add(row.pr_number)
            if row.commits:
                self._daily_commit_shas.update(row.commits)
        logger.info(
            "Rebuilt daily tracking from DB: prs=%d commits=%d",
            len(self._daily_pr_numbers), len(self._daily_commit_shas),
        )
        await self._cleanup_stale_daily()

    # ── 私有方法：画像聚合 ─────────────────────────────────────────

    async def _load_scoring_weights(self) -> dict[str, float]:
        """读取当前生效的评分配置，避免同步时又用默认权重覆盖已生效版本。"""
        from infrastructure.persistence.models import ContributorBoardSettings

        weights = get_default_weights()
        try:
            row = (
                await self.db.execute(
                    select(ContributorBoardSettings).where(
                        ContributorBoardSettings.setting_key == "scoring_weights"
                    )
                )
            ).scalars().first()
            if row and isinstance(row.setting_value, dict):
                for key in weights:
                    if key in row.setting_value:
                        weights[key] = float(row.setting_value[key])
        except Exception as exc:
            logger.warning("Failed to load scoring weights, using defaults: %s", exc)
        return weights

    def _ensure_profile(
        self,
        profiles: dict[str, dict[str, Any]],
        login: str,
        user_info: dict[str, Any] | None = None,
        reviewer_only: bool = False,
    ) -> dict[str, Any]:
        if login not in profiles:
            p = _empty_profile()
            if reviewer_only:
                p["is_reviewer_only"] = True
            if user_info:
                p["_github_id"] = user_info.get("id")
                p["_name"] = user_info.get("name")
                p["_avatar_url"] = user_info.get("avatar_url")
            profiles[login] = p
        return profiles[login]

    def _set_email(self, profile: dict[str, Any], email: str) -> None:
        profile["_email"] = email  # type: ignore[assignment]

    @staticmethod
    def _touch_profile(profile: dict[str, Any], dt: datetime | None) -> None:
        if profile is None or dt is None:
            return
        d = dt.date()
        profile["active_days"].add(d)  # type: ignore[union-attr]
        first = profile.get("first_seen")
        last = profile.get("last_seen")
        if first is None or d < first:
            profile["first_seen"] = d
        if last is None or d > last:
            profile["last_seen"] = d

    @staticmethod
    def _merge_active_dates(
        existing: list[Any] | None,
        new_dates: set[date] | list[date],
        cutoff: date,
    ) -> list[str]:
        """合并并裁剪近 90 天活跃日期，避免增量同步把旧值不断累加。"""
        merged: set[date] = set()
        for item in existing or []:
            try:
                merged.add(item if isinstance(item, date) else date.fromisoformat(str(item)))
            except (TypeError, ValueError):
                continue
        for item in new_dates or []:
            try:
                merged.add(item if isinstance(item, date) else date.fromisoformat(str(item)))
            except (TypeError, ValueError):
                continue
        kept = sorted(d for d in merged if d >= cutoff)
        return [d.isoformat() for d in kept]

    async def _load_daily_profile_metrics(self, logins: set[str]) -> dict[str, dict[str, Any]]:
        """从日度事实表重算作者指标，作为增量画像的幂等来源。

        画像增量原先按 updated_at 窗口直接累加计数，旧 PR 被评论或补提交时
        会重复计数。这里改为按仓库 + 作者重算：PR、commit、文件、增删行都从
        已去重的日度事实聚合，review 计数仍由调用方增量合并。
        """
        if not logins:
            return {}
        commit_rows = (
            await self.db.execute(
                select(
                    DailyCommit.author,
                    DailyCommit.pr_number,
                    DailyCommit.sha,
                    DailyCommit.files_changed,
                    DailyCommit.additions,
                    DailyCommit.deletions,
                    DailyCommit.committed_at,
                    DailyCommit.data_date,
                ).where(
                    DailyCommit.project == self.repo_name,
                    DailyCommit.author.in_(logins),
                )
            )
        ).all()

        commit_pr_numbers = {
            row.pr_number for row in commit_rows if row.pr_number is not None
        }
        pr_conditions = [DailyPR.author.in_(logins)]
        if commit_pr_numbers:
            pr_conditions.append(DailyPR.pr_number.in_(commit_pr_numbers))
        pr_rows = (
            await self.db.execute(
                select(
                    DailyPR.author,
                    DailyPR.pr_number,
                    DailyPR.state,
                    DailyPR.created_at,
                    DailyPR.merged_at,
                ).where(
                    DailyPR.project == self.repo_name,
                    or_(*pr_conditions),
                )
            )
        ).all()

        merged_pr_numbers = {
            row.pr_number for row in pr_rows
            if row.state == "merged" or row.merged_at is not None
        }
        buckets: dict[str, dict[str, Any]] = {}
        for row in pr_rows:
            if row.author not in logins:
                continue
            bucket = buckets.setdefault(row.author, {"prs": {}, "commits": {}, "files": {}, "dates": set()})
            bucket["prs"][row.pr_number] = row
            for dt in (row.created_at, row.merged_at):
                if dt is not None:
                    bucket["dates"].add(dt.date())
        for row in commit_rows:
            if not row.author or not row.sha:
                continue
            bucket = buckets.setdefault(row.author, {"prs": {}, "commits": {}, "files": {}, "dates": set()})
            bucket["commits"][row.sha] = row
            if row.pr_number is None or row.pr_number in merged_pr_numbers:
                file_group = row.pr_number if row.pr_number is not None else f"sha:{row.sha}"
                bucket["files"].setdefault(file_group, set()).update(
                    f for f in (row.files_changed or []) if f
                )
            if row.committed_at is not None:
                bucket["dates"].add(row.committed_at.date())
            elif row.data_date is not None:
                bucket["dates"].add(row.data_date)

        metrics: dict[str, dict[str, Any]] = {}
        for login, bucket in buckets.items():
            merged = open_prs = closed_prs = 0
            for row in bucket["prs"].values():
                is_merged = row.state == "merged" or row.merged_at is not None
                if is_merged:
                    merged += 1
                elif row.state == "open":
                    open_prs += 1
                else:
                    closed_prs += 1

            code_files = 0
            doc_files = 0
            for files in bucket["files"].values():
                for filename in files:
                    if _is_doc_file(filename):
                        doc_files += 1
                    else:
                        code_files += 1

            commits = list(bucket["commits"].values())
            merged_commits = [
                c for c in commits
                if c.pr_number is not None and c.pr_number in merged_pr_numbers
            ]
            metrics[login] = {
                "commit_count": len(commits),
                "code_files": code_files,
                "doc_files": doc_files,
                "code_additions": sum(int(c.additions or 0) for c in merged_commits),
                "code_deletions": sum(int(c.deletions or 0) for c in merged_commits),
                "pr_merged": merged,
                "pr_open": open_prs,
                "pr_closed": closed_prs,
                "active_dates": bucket["dates"],
            }
        return metrics

    # ── 私有方法：Contributor 主表 ─────────────────────────────────

    @staticmethod
    def _extract_employee_id(user_info: dict[str, Any], email: str) -> str | None:
        for candidate in (
            email, user_info.get("email", ""), user_info.get("bio", ""),
            user_info.get("company", ""), user_info.get("name", ""),
            user_info.get("login", ""),
        ):
            if candidate:
                matches = _EMPLOYEE_ID_RE.findall(candidate)
                if matches:
                    return matches[0]
        return None

    async def _upsert_contributor(
        self,
        login: str,
        user_info: dict[str, Any] | None,
        email: str,
    ) -> Contributor | None:
        """幂等 upsert：在独立事务中查询/创建 Contributor，避免污染主 session。

        使用独立 AsyncSession 做 contributor 的 SELECT+INSERT+COMMIT，
        与主 session（负责 build plan + profile 写入）完全隔离。
        即使 contributor 表出现 1062，也只影响独立 session，
        绝不触发主 session 的 rollback。
        """
        user_info = user_info or {}
        github_id = user_info.get("id")
        name = user_info.get("name", "")
        avatar_url = user_info.get("avatar_url", "")
        employee_id = self._extract_employee_id(user_info, email)
        actual_github_id = github_id if github_id and github_id != 0 else hash(login) % (2**32)

        async with AsyncSessionLocal() as cdb:
            try:
                if github_id is not None:
                    stmt = select(Contributor).where(Contributor.github_id == github_id)
                else:
                    stmt = select(Contributor).where(Contributor.login == login)
                result = await cdb.execute(stmt)
                existing = result.scalars().first()

                if existing:
                    if name:
                        existing.name = name
                    if avatar_url:
                        existing.avatar_url = avatar_url or existing.avatar_url
                    if email:
                        existing.email = email
                    if employee_id:
                        existing.employee_id = employee_id
                    existing.updated_at = datetime.now(UTC)
                    await cdb.commit()
                    return existing

                is_community = not bool(employee_id)
                new_c = Contributor(
                    github_id=actual_github_id,
                    login=login,
                    avatar_url=avatar_url or None,
                    email=email or None,
                    name=name or None,
                    is_community=is_community,
                    role_types=[],
                    company=(user_info.get("company") or None),
                    employee_id=employee_id,
                )
                cdb.add(new_c)
                await cdb.commit()
                await cdb.refresh(new_c)
                return new_c
            except Exception:
                await cdb.rollback()
                # 1062 兜底：按 login 重新查询（不触发主 session rollback）
                lookup = select(Contributor).where(Contributor.login == login)
                r = await cdb.execute(lookup)
                existing = r.scalars().first()
                if existing:
                    if name:
                        existing.name = name
                    if avatar_url:
                        existing.avatar_url = avatar_url or existing.avatar_url
                    if email:
                        existing.email = email
                    await cdb.commit()
                    return existing
                raise

    async def _prepare_contributors(
        self,
        profiles: dict[str, dict[str, Any]],
    ) -> dict[str, Contributor]:
        """批量读取/创建贡献者身份，避免每个贡献者独立 session 提交。"""
        logins = set(profiles)
        if not logins:
            return {}
        rows = (
            await self.db.execute(
                select(Contributor)
                .where(Contributor.login.in_(logins))
                .with_for_update()
            )
        ).scalars().all()
        by_login = {row.login: row for row in rows}

        github_ids = {
            int(prof["_github_id"])
            for prof in profiles.values()
            if prof.get("_github_id") not in (None, 0)
        }
        if github_ids:
            id_rows = (
                await self.db.execute(
                    select(Contributor)
                    .where(Contributor.github_id.in_(github_ids))
                    .with_for_update()
                )
            ).scalars().all()
            for row in id_rows:
                for login, prof in profiles.items():
                    if prof.get("_github_id") == row.github_id and login not in by_login:
                        by_login[login] = row

        created: list[Contributor] = []
        for login, prof in profiles.items():
            email = prof.get("_email", "") or ""
            user_info = {
                "id": prof.get("_github_id"),
                "name": prof.get("_name"),
                "avatar_url": prof.get("_avatar_url"),
                "login": login,
            }
            employee_id = self._extract_employee_id(user_info, email)
            row = by_login.get(login)
            if row is not None:
                if user_info.get("name"):
                    row.name = user_info["name"]
                if user_info.get("avatar_url"):
                    row.avatar_url = user_info["avatar_url"]
                if email:
                    row.email = email
                if employee_id:
                    row.employee_id = employee_id
                if user_info.get("company"):
                    row.company = user_info["company"]
                row.is_community = not bool(employee_id or row.employee_id)
                row.updated_at = datetime.now(UTC)
                continue

            github_id = user_info.get("id")
            actual_github_id = github_id if github_id and github_id != 0 else hash(login) % (2**32)
            new_row = Contributor(
                github_id=actual_github_id,
                login=login,
                avatar_url=user_info.get("avatar_url") or None,
                email=email or None,
                name=user_info.get("name") or None,
                is_community=not bool(employee_id),
                role_types=[],
                company=user_info.get("company") or None,
                employee_id=employee_id,
            )
            self.db.add(new_row)
            created.append(new_row)
            by_login[login] = new_row

        if created:
            await self.db.flush()
        return by_login

    # ── 私有方法：全量重建画像表 ───────────────────────────────────

    async def _rebuild_profiles(
        self,
        profiles: dict[str, dict[str, Any]],
        result: SyncResult,
        *,
        commit_on_success: bool = True,
    ) -> None:
        # 安全保护：0 个 profile 时不做任何 DB 变更，避免清空已有数据
        if not profiles:
            logger.warning(
                "_rebuild_profiles: 0 profiles for %s, skipping to preserve existing data",
                self.repo_name,
            )
            result.contributors_synced = 0
            return

        now = datetime.now(UTC)
        active_cutoff = (now - timedelta(days=90)).date()
        weights = await self._load_scoring_weights()
        daily_metrics = await self._load_daily_profile_metrics(set(profiles))

        # 1. 清空本仓库旧画像
        await self.db.execute(
            delete(ContributorProfile).where(ContributorProfile.repo_name == self.repo_name)
        )
        logger.info("Cleared %s contributor_profiles rows for rebuild", self.repo_name)

        contributor_map = await self._prepare_contributors(profiles)
        created = 0
        for login, prof in profiles.items():
            prof.pop("_email", None)
            daily = daily_metrics.get(login)
            if daily:
                # 全量与增量共用同一套归属：PR 数按 PR 作者，Commit 和
                # 代码行按 commit 作者。日度事实表是唯一的代码贡献来源。
                prof["commits"] = daily["commit_count"]
                prof["code_files"] = daily["code_files"]
                prof["doc_files"] = daily["doc_files"]
                prof["code_additions"] = daily["code_additions"]
                prof["code_deletions"] = daily["code_deletions"]
                prof["pr_merged"] = daily["pr_merged"]
                prof["pr_open"] = daily["pr_open"]
                prof["pr_closed"] = daily["pr_closed"]
                daily_dates = daily.get("active_dates") or set()
                prof["active_days"] |= daily_dates
                if daily_dates:
                    prof["first_seen"] = _min_dt(prof["first_seen"], min(daily_dates))
                    prof["last_seen"] = _max_dt(prof["last_seen"], max(daily_dates))
            pr_total = prof["pr_merged"] + prof["pr_open"] + prof["pr_closed"]
            # 近 90 天活跃天数
            active_dates = sorted(
                d.isoformat() for d in prof["active_days"] if d >= active_cutoff
            )
            active_days_90 = len(active_dates)
            # 持续期
            span_days = 0
            if prof["first_seen"] and prof["last_seen"]:
                span_days = (prof["last_seen"] - prof["first_seen"]).days

            # Reviewer / 检视指标
            review_count = prof["review_count"]
            approval_count = prof["approval_count"]
            review_ratio = round(review_count / max(1, review_count + pr_total), 4)

            # Contributor 主表（身份 + 角色）
            contributor = contributor_map.get(login)
            contributor_id = contributor.id if contributor else None

            # 角色推断
            roles = detect_roles(
                merged_pr_count=prof["pr_merged"],
                review_count=review_count,
                approval_count=approval_count,
                merge_count=prof["pr_merged"],
                code_additions=prof.get("code_additions", 0),
            )
            if contributor and contributor.role_types != roles:
                contributor.role_types = roles

            # 7 维评分
            metrics = {
                "commit_count": prof["commits"],
                "code_files": prof["code_files"],
                "doc_files": prof["doc_files"],
                "code_additions": prof.get("code_additions", 0),
                "code_deletions": prof.get("code_deletions", 0),
                "pr_merged": prof["pr_merged"],
                "pr_open": prof["pr_open"],
                "pr_closed": prof["pr_closed"],
                "active_days_90": active_days_90,
                "span_days": span_days,
                "review_count": review_count,
                "approval_count": approval_count,
            }
            role = infer_role(metrics)
            score = calculate_role_score(metrics, weights, role=role)
            tier = assign_tier(score, active_days_90)

            profile_row = ContributorProfile(
                repo_name=self.repo_name,
                login=login,
                contributor_id=contributor_id,
                commit_count=prof["commits"],
                code_files=prof["code_files"],
                doc_files=prof["doc_files"],
                code_additions=prof.get("code_additions", 0),
                code_deletions=prof.get("code_deletions", 0),
                pr_merged=prof["pr_merged"],
                pr_open=prof["pr_open"],
                pr_closed=prof["pr_closed"],
                active_days_90=active_days_90,
                active_dates_90=active_dates,
                span_days=span_days,
                review_count=review_count,
                approval_count=approval_count,
                review_ratio=review_ratio,
                total_score=score,
                tier=tier,
                role=role,
                first_seen=prof["first_seen"],
                last_seen=prof["last_seen"],
            )
            self.db.add(profile_row)
            created += 1

        if commit_on_success:
            await self.db.commit()
        result.contributors_synced = created
        logger.info(
            "Rebuilt contributor_profiles: %d rows for %s (commit=%s)",
            created, self.repo_name, commit_on_success,
        )

    async def _merge_profiles(
        self,
        profiles: dict[str, dict[str, Any]],
        result: SyncResult,
        *,
        commit_on_success: bool = True,
    ) -> None:
        if not profiles:
            logger.warning(
                "_merge_profiles: 0 profiles for %s, skipping to preserve existing data",
                self.repo_name,
            )
            result.contributors_synced = 0
            return

        now = datetime.now(UTC)
        active_cutoff = (now - timedelta(days=90)).date()
        weights = await self._load_scoring_weights()

        # 长事务在 MySQL REPEATABLE READ 下会固定早期快照；使用锁定读读取
        # 最新已提交记录，避免并发任务已插入的画像行不可见而再次 INSERT。
        existing_rows = (
            await self.db.execute(
                select(ContributorProfile)
                .where(
                    ContributorProfile.repo_name == self.repo_name,
                    ContributorProfile.login.in_(set(profiles)),
                )
                .with_for_update()
            )
        ).scalars().all()
        existing_map = {row.login: row for row in existing_rows}
        daily_metrics = await self._load_daily_profile_metrics(set(profiles))

        contributor_map = await self._prepare_contributors(profiles)
        affected = 0
        for login, prof in profiles.items():
            prof.pop("_email", None)
            new_active_dates = {d for d in prof["active_days"] if d >= active_cutoff}

            row = existing_map.get(login)
            if row is None:
                row = ContributorProfile(repo_name=self.repo_name, login=login)
                self.db.add(row)
                first_seen = prof["first_seen"]
                last_seen = prof["last_seen"]
                commit_count = prof["commits"]
                code_files = prof["code_files"]
                doc_files = prof["doc_files"]
                code_additions = prof.get("code_additions", 0)
                code_deletions = prof.get("code_deletions", 0)
                pr_merged = prof["pr_merged"]
                pr_open = prof["pr_open"]
                pr_closed = prof["pr_closed"]
                review_count = prof["review_count"]
                approval_count = prof["approval_count"]
                active_dates_90 = self._merge_active_dates(None, new_active_dates, active_cutoff)
                active_days_90 = len(active_dates_90)
            else:
                first_seen = _min_dt(row.first_seen, prof["first_seen"])
                last_seen = _max_dt(row.last_seen, prof["last_seen"])
                commit_count = (row.commit_count or 0) + prof["commits"]
                code_files = (row.code_files or 0) + prof["code_files"]
                doc_files = (row.doc_files or 0) + prof["doc_files"]
                code_additions = (row.code_additions or 0) + prof.get("code_additions", 0)
                code_deletions = (row.code_deletions or 0) + prof.get("code_deletions", 0)
                pr_merged = (row.pr_merged or 0) + prof["pr_merged"]
                pr_open = (row.pr_open or 0) + prof["pr_open"]
                pr_closed = (row.pr_closed or 0) + prof["pr_closed"]
                review_count = (row.review_count or 0) + prof["review_count"]
                approval_count = (row.approval_count or 0) + prof["approval_count"]
                if row.active_dates_90 is None:
                    # 旧数据没有逐日活跃日期，保留原计数并用新增活跃日期兜底，
                    # 不再做无上限累加。下次全量同步会补齐精确日期。
                    active_dates_90 = None
                    active_days_90 = min(
                        90, max(row.active_days_90 or 0, len(new_active_dates))
                    )
                else:
                    active_dates_90 = self._merge_active_dates(
                        row.active_dates_90, new_active_dates, active_cutoff
                    )
                    active_days_90 = len(active_dates_90)

            daily = daily_metrics.get(login)
            if daily:
                # 日度事实完整时，以事实表重算作者指标，避免窗口重复累加。
                commit_count = daily["commit_count"]
                code_files = daily["code_files"]
                doc_files = daily["doc_files"]
                code_additions = daily["code_additions"]
                code_deletions = daily["code_deletions"]
                pr_merged = daily["pr_merged"]
                pr_open = daily["pr_open"]
                pr_closed = daily["pr_closed"]
                daily_dates = daily.get("active_dates") or set()
                if daily_dates:
                    first_seen = _min_dt(first_seen, min(daily_dates))
                    last_seen = _max_dt(last_seen, max(daily_dates))
                active_dates_90 = self._merge_active_dates(
                    row.active_dates_90,
                    set(daily_dates) | new_active_dates,
                    active_cutoff,
                )
                active_days_90 = len(active_dates_90)

            span_days = 0
            if first_seen and last_seen:
                span_days = (last_seen - first_seen).days

            pr_total = pr_merged + pr_open + pr_closed
            review_ratio = round(review_count / max(1, review_count + pr_total), 4)
            metrics = {
                "commit_count": commit_count,
                "code_files": code_files,
                "doc_files": doc_files,
                "code_additions": code_additions,
                "code_deletions": code_deletions,
                "pr_merged": pr_merged,
                "pr_open": pr_open,
                "pr_closed": pr_closed,
                "active_days_90": active_days_90,
                "span_days": span_days,
                "review_count": review_count,
                "approval_count": approval_count,
            }
            role = infer_role(metrics)
            score = calculate_role_score(metrics, weights, role=role)
            tier = assign_tier(score, active_days_90)

            contributor = contributor_map.get(login)

            roles = detect_roles(
                merged_pr_count=pr_merged,
                review_count=review_count,
                approval_count=approval_count,
                merge_count=pr_merged,
                code_additions=code_additions,
            )
            if contributor and contributor.role_types != roles:
                contributor.role_types = roles

            row.contributor_id = contributor.id if contributor else None
            row.commit_count = commit_count
            row.code_files = code_files
            row.doc_files = doc_files
            row.code_additions = code_additions
            row.code_deletions = code_deletions
            row.pr_merged = pr_merged
            row.pr_open = pr_open
            row.pr_closed = pr_closed
            row.active_days_90 = active_days_90
            row.active_dates_90 = active_dates_90
            row.span_days = span_days
            row.review_count = review_count
            row.approval_count = approval_count
            row.review_ratio = review_ratio
            row.total_score = score
            row.tier = tier
            row.role = role
            row.first_seen = first_seen
            row.last_seen = last_seen
            affected += 1

        if commit_on_success:
            await self.db.commit()
        result.contributors_synced = affected
        logger.info(
            "Merged contributor_profiles: %d rows for %s (commit=%s)",
            affected, self.repo_name, commit_on_success,
        )

    # ── 私有方法：Build Plan（保留）────────────────────────────────

    @staticmethod
    def _derive_build_plan(
        commit_types: list[str], files_changed: list[str], additions: int, deletions: int
    ) -> tuple[str, float, str]:
        has_ci = "CI" in commit_types
        has_revert = "Revert" in commit_types
        has_perf = "Performance" in commit_types
        has_feature = "Feature" in commit_types

        modules_lower = [f.lower() for f in files_changed]
        touches_chip = any(
            p in m for p in ("910", "310", "a2", "a3", "a5", "npu", "cann", "ascend") for m in modules_lower
        )
        if all(t in ("Doc", "Test", "Misc") for t in commit_types):
            return "skip", 100.0, f"Commit 类型为 {', '.join(sorted(set(commit_types)))}，无需构建"
        if has_revert:
            core = any(km in m for km in ("attention", "kernel", "moe", "mrv2", "eplb") for m in modules_lower)
            if core or touches_chip:
                return "full_build", 0.0, "Revert 涉及核心/NPU 模块，需要全量重建"
            return "conservative", 40.0, "Revert 非核心模块，保守构建"
        if has_ci and not (has_feature or has_perf):
            return "nightly_only", 70.0, "CI 配置变更，仅需夜间构建验证"
        if has_perf or (has_feature and touches_chip):
            return "full_build", 0.0, "性能优化/新特性涉及 NPU 模块，需要全量构建"
        total_lines = additions + deletions
        if has_feature and total_lines > 500:
            return "full_build", 0.0, "新特性变更量大，需要全量构建"
        if len(files_changed) <= 5:
            return "minimal_build", 60.0, f"仅变更 {len(files_changed)} 个文件，可最小化构建"
        return "smart_check", 50.0, f"Commit 类型 {', '.join(sorted(set(commit_types)))}，智能检查构建"

    async def _create_build_plan_from_pr(
        self,
        pr: dict[str, Any],
        pr_number: int,
        commit_shas: list[str],
        commit_types: list[str],
        files_changed: list[str],
        result: SyncResult,
    ) -> None:
        pr_created = self._parse_datetime(pr.get("created_at"))
        additions = pr.get("additions") or 0
        deletions = pr.get("deletions") or 0

        build_type, saving_pct, reasoning = self._derive_build_plan(
            commit_types, files_changed, additions, deletions
        )
        unique_commit_type = commit_types[0] if commit_types else "Misc"

        existing = self._build_plan_cache.pop(pr_number, None)
        if existing is None:
            # 历史数据中同一 pr_number 可能堆积多行，取 id 最大的一行。
            stmt = (
                select(ImageBuildPlan)
                .where(ImageBuildPlan.pr_number == pr_number)
                .where(ImageBuildPlan.repo_name == self.repo_name)
                .order_by(ImageBuildPlan.id.desc())
            )
            qr = await self.db.execute(stmt)
            existing = qr.scalars().first()

        if existing:
            existing.commit_sha = commit_shas[0] if commit_shas else ""
            existing.commit_type = unique_commit_type
            existing.build_type = build_type
            existing.estimated_saving_percent = saving_pct
            existing.reasoning = reasoning
            existing.files_changed = files_changed or []
            if pr_created:
                existing.created_at = pr_created
            existing.actual_execution = False
            existing.repo_name = self.repo_name
        else:
            self.db.add(ImageBuildPlan(
                pr_number=pr_number,
                commit_sha=commit_shas[0] if commit_shas else "",
                commit_type=unique_commit_type,
                build_type=build_type,
                chips=[],
                os_list=["ubuntu22.04"],
                cache_strategy="smart_cache",
                estimated_saving_percent=saving_pct,
                actual_execution=False,
                reasoning=reasoning,
                files_changed=files_changed or [],
                repo_name=self.repo_name,
                created_at=pr_created,
            ))
            result.build_plans_created += 1

    # ── 工具方法 ──────────────────────────────────────────────────

    @staticmethod
    def _parse_datetime(dt_string: str | None) -> datetime | None:
        if not dt_string:
            return None
        try:
            return _ensure_utc(datetime.fromisoformat(str(dt_string).replace("Z", "+00:00")))
        except (ValueError, TypeError) as e:
            logger.warning("Failed to parse datetime '%s': %s", dt_string, e)
            return None


# ── 模块级入口函数 ──────────────────────────────────────────────

async def sync_contributors(
    since_date: datetime | None = None,
    until_date: datetime | None = None,
    repo_name: str | None = None,
    progress_callback=None,
    cancel_check_func=None,
    full_resync: bool = False,
    wait_callback=None,
    use_repo_cursors: bool = False,
) -> SyncResult:
    """执行贡献者数据同步的主入口（多仓库，并行）。"""
    import asyncio

    if not global_github_configured():
        logger.warning("GITHUB_TOKEN is not configured, skipping contributor sync")
        return SyncResult(errors=["GITHUB_TOKEN not configured"])

    all_repos = resolve_contributor_repos()
    if repo_name:
        if "/" in repo_name:
            target_repos = [repo_name.split("/", 1)]
        else:
            matched = [(o, r) for o, r in all_repos if r == repo_name]
            if not matched:
                return SyncResult(errors=[f"Repo not found in configured repos: {repo_name}"])
            target_repos = matched
    else:
        target_repos = all_repos

    logger.info("Contributor sync target repos: %s", target_repos)

    start_time = datetime.now(UTC)
    combined = SyncResult()
    total_repos = len(target_repos)
    semaphore = asyncio.Semaphore(min(5, total_repos))

    async def _sync_single_repo(owner: str, repo: str, repo_idx: int, total: int) -> SyncResult:
        repo_key = f"{owner}/{repo}"
        lock_name = "contributor_sync:" + hashlib.sha1(repo_key.encode("utf-8")).hexdigest()[:32]
        lock_db = AsyncSessionLocal()
        lock_acquired = False
        try:
            lock_result = await lock_db.execute(
                text("SELECT GET_LOCK(:lock_name, 0)"),
                {"lock_name": lock_name},
            )
            lock_acquired = int(lock_result.scalar() or 0) == 1
            if not lock_acquired:
                logger.warning("Another contributor sync is already running for %s", repo_key)
                return SyncResult(errors=[f"Repo {repo_key}: 已有另一个同步任务正在执行"])
            return await _sync_single_repo_core(owner, repo, repo_idx, total)
        finally:
            if lock_acquired:
                try:
                    await lock_db.execute(
                        text("SELECT RELEASE_LOCK(:lock_name)"),
                        {"lock_name": lock_name},
                    )
                except Exception as exc:
                    logger.warning("Failed to release sync lock for %s: %s", repo_key, exc)
            await lock_db.close()

    async def _sync_single_repo_core(owner: str, repo: str, repo_idx: int, total: int) -> SyncResult:
        repo_key = f"{owner}/{repo}"
        repo_base_pct = (repo_idx - 1) / total * 100 if total > 1 else 0
        repo_pct_range = 100 / total if total > 1 else 100
        repo_since = since_date
        repo_until = until_date
        repo_full = full_resync
        repo_window_end = _ensure_utc(repo_until) or datetime.now(UTC)
        if use_repo_cursors and since_date is None and until_date is None:
            try:
                async with AsyncSessionLocal() as cdb:
                    cursor = await cdb.get(ContributorSyncCursor, repo_key)
            except Exception as cursor_exc:
                logger.warning("Failed to load sync cursor for %s: %s", repo_key, cursor_exc)
                cursor = None
            if cursor is None:
                repo_full = True
            else:
                next_at = _cursor_window_start(cursor)
                if next_at is None:
                    repo_full = True
                else:
                    if next_at > repo_window_end:
                        logger.info("Sync cursor for %s is already up to date, skipping", repo_key)
                        return SyncResult(synced_at=datetime.now(UTC))
                    repo_since = next_at
        logger.info("=== Starting sync for repo: %s ===", repo_key)
        result = SyncResult(errors=[f"Repo {repo_key}: skipped"])
        try:
            async with GitHubClient(owner=owner, repo=repo) as github_client:
                github_client.cancel_check_func = cancel_check_func
                github_client.wait_callback = wait_callback
                async with AsyncSessionLocal() as db:
                    async def repo_progress(pct: int, msg: str):
                        if progress_callback:
                            global_pct = min(95, int(repo_base_pct + (pct / 100) * repo_pct_range))
                            await progress_callback(global_pct, f"[{repo_key}] {msg}")
                    collector = ContributorSyncCollector(
                        github_client, db,
                        progress_callback=repo_progress,
                        cancel_check_func=cancel_check_func,
                    )
                    # collect 不再自己提交，由外层统一 commit，实现 Build Plan + 画像原子化
                    result = await collector.collect(
                        since=repo_since, until=repo_window_end,
                        commit_profiles=False, full_resync=repo_full,
                    )
                    if result.total_prs_scanned == 0:
                        # 0 PR：可能是 token 失效 / 网络异常 / 日期范围无 PR，
                        # 此时 rebuild 已被内部跳过，不应 commit（保留旧数据）
                        logger.warning(
                            "Sync %s: 0 PRs fetched (likely API error or empty range), "
                            "skipping commit to preserve existing data",
                            repo_key,
                        )
                        try:
                            await db.rollback()
                        except Exception:
                            pass
                    elif result.errors and not result.contributors_synced:
                        # 被中断/完全失败/取消：直接回滚，保留上一份数据
                        logger.warning("Sync aborted for %s (no profiles synced), rolling back repo data", f"{owner}/{repo}")
                        try:
                            await db.rollback()
                        except Exception:
                            pass
                    else:
                        await db.commit()
            if use_repo_cursors and not result.errors:
                try:
                    async with AsyncSessionLocal() as cdb:
                        cursor = await cdb.get(ContributorSyncCursor, repo_key)
                        if cursor is None:
                            cursor = ContributorSyncCursor(repo_name=repo_key)
                            cdb.add(cursor)
                        cursor.last_success_at = result.synced_at or datetime.now(UTC)
                        cursor.last_window_start_at = repo_since
                        cursor.last_window_end_at = repo_window_end
                        cursor.last_since_date = repo_since.date() if repo_since else None
                        cursor.last_until_date = repo_window_end.date()
                        await cdb.commit()
                except Exception as cursor_exc:
                    logger.warning("Failed to update sync cursor for %s: %s", repo_key, cursor_exc)
        except Exception as e:
            logger.error("Sync failed for repo %s: %s", repo_key, e, exc_info=True)
            result = SyncResult(errors=[f"Repo {repo_key}: {e}"])
        return result

    async def _sync_with_semaphore(owner: str, repo: str, idx: int) -> SyncResult:
        async with semaphore:
            return await _sync_single_repo(owner, repo, idx, total_repos)

    tasks = [_sync_with_semaphore(o, r, i) for i, (o, r) in enumerate(target_repos, 1)]
    repo_results = await asyncio.gather(*tasks, return_exceptions=True)

    for result in repo_results:
        if isinstance(result, Exception):
            combined.errors.append(f"Unexpected error: {result}")
        else:
            combined.contributors_synced += result.contributors_synced
            combined.commits_classified += result.commits_classified
            combined.build_plans_created += result.build_plans_created
            combined.total_prs_scanned += result.total_prs_scanned
            combined.errors.extend(result.errors)
            if result.synced_at and (combined.synced_at is None or result.synced_at > combined.synced_at):
                combined.synced_at = result.synced_at

    if progress_callback:
        await progress_callback(98, "Finalizing...")

    if combined.synced_at is None:
        combined.synced_at = datetime.now(UTC)
    combined.duration_seconds = (datetime.now(UTC) - start_time).total_seconds()

    logger.info(
        "All repos sync finished: contributors=%d commits=%d build_plans=%d errors=%d",
        combined.contributors_synced, combined.commits_classified,
        combined.build_plans_created, len(combined.errors),
    )
    return combined


async def _sync_heartbeat_loop(
    record_id: int | None,
    *,
    interval_seconds: float = 20.0,
    lease_seconds: int = 600,
):
    """任务存活时持续刷新租约；进程退出后租约到期，后续触发可回收记录。"""
    if not record_id:
        return
    from infrastructure.db.base import SessionLocal as _SL
    from infrastructure.persistence.models import ContributorSyncRecord as _CSR

    try:
        while True:
            now = datetime.now(UTC)
            try:
                async with _SL() as db:
                    rec = await db.get(_CSR, record_id)
                    if rec and rec.status in ("running", "pending", "cancelling"):
                        rec.heartbeat_at = now
                        rec.lease_expires_at = now + timedelta(seconds=lease_seconds)
                        await db.commit()
                    elif rec and rec.status not in ("running", "pending", "cancelling"):
                        return
            except Exception as exc:
                logger.warning("Sync heartbeat update failed for record %s: %s", record_id, exc)
            await asyncio.sleep(interval_seconds)
    except asyncio.CancelledError:
        raise


async def sync_full_task_func(params: dict, tracker) -> dict:
    """全量贡献者同步的 BackgroundTaskTracker 任务函数。

    由 service.trigger_sync() 通过 BackgroundTaskTracker.create_and_run 调用，
    直接调用 sync_contributors 并同步更新 ContributorSyncRecord + background_task_records。
    """
    from infrastructure.db.base import SessionLocal as _SL
    from infrastructure.persistence.models import ContributorSyncRecord as _CSR

    record_id = params.get("sync_record_id")
    since_s = params.get("since_date")
    until_s = params.get("until_date")
    repo_name = params.get("repo_name")
    full_resync = params.get("sync_type") == "full"
    use_repo_cursors = bool(params.get("use_repo_cursors"))

    from infrastructure.core.github_config import load_github_runtime_config

    await load_github_runtime_config()

    since_dt = datetime.fromisoformat(since_s) if since_s else None
    until_dt = datetime.fromisoformat(until_s) if until_s else None

    async def _progress(pct: int, msg: str):
        # 用户已取消时不再回写 running/进度，避免把取消状态覆盖回去
        if record_id:
            try:
                async with _SL() as db:
                    rec = await db.get(_CSR, record_id)
                    if rec and rec.status in ("cancelled", "cancelling"):
                        return
                    if rec:
                        now = datetime.now(UTC)
                        rec.progress_percent = pct
                        rec.progress_message = msg
                        rec.heartbeat_at = now
                        rec.lease_expires_at = now + timedelta(minutes=10)
                        await db.commit()
            except Exception:
                pass
        await tracker.update_status("running", msg, float(pct))

    async def _note(msg: str):
        """只更新阶段消息和心跳，不改变进度百分比。"""
        if not record_id:
            return
        try:
            async with _SL() as db:
                rec = await db.get(_CSR, record_id)
                if rec and rec.status in ("running", "pending"):
                    now = datetime.now(UTC)
                    rec.progress_message = msg[:500]
                    rec.heartbeat_at = now
                    rec.lease_expires_at = now + timedelta(minutes=10)
                    await db.commit()
        except Exception:
            pass

    async def _cancel_check() -> bool:
        try:
            async with _SL() as db:
                if record_id:
                    rec = await db.get(_CSR, record_id)
                    if rec and rec.status in ("cancelled", "cancelling"):
                        return True
                row = (
                    await db.execute(
                        text(
                            f"SELECT status FROM {BackgroundTaskTracker.TABLE_NAME} WHERE id = :tid"
                        ),
                        {"tid": tracker.task_id},
                    )
                ).fetchone()
            if row:
                return row[0] in ("cancelled", "failed")
        except Exception:
            pass
        return False

    heartbeat = asyncio.create_task(_sync_heartbeat_loop(record_id))
    try:
        result = await sync_contributors(
            since_date=since_dt, until_date=until_dt,
            repo_name=repo_name, progress_callback=_progress,
            cancel_check_func=_cancel_check,
            full_resync=full_resync,
            wait_callback=_note,
            use_repo_cursors=use_repo_cursors,
        )
    except Exception as e:
        heartbeat.cancel()
        logger.error("sync_full_task_func failed: %s", e, exc_info=True)
        await tracker.fail(str(e))
        if record_id:
            try:
                async with _SL() as db:
                    rec = await db.get(_CSR, record_id)
                    if rec and rec.status not in ("cancelled", "cancelling"):
                        rec.status = "failed"
                        rec.errors = [f"Sync failed: {e}"]
                        rec.completed_at = datetime.now(UTC)
                        await db.commit()
            except Exception:
                pass
        return {"error": str(e)}
    finally:
        heartbeat.cancel()

    # 更新 ContributorSyncRecord 为完成/部分成功
    if record_id:
        try:
            async with _SL() as db:
                rec = await db.get(_CSR, record_id)
                if rec and rec.status == "cancelling":
                    rec.status = "cancelled"
                    rec.errors = result.errors or ["任务被用户取消"]
                    rec.completed_at = datetime.now(UTC)
                    rec.progress_message = "任务已取消"
                elif rec and rec.status in ("running", "pending"):
                    if not result.errors:
                        rec.status = "completed"
                    elif result.contributors_synced > 0:
                        rec.status = "partial"
                    else:
                        rec.status = "failed"
                    rec.contributors_synced = result.contributors_synced
                    rec.commits_classified = result.commits_classified
                    rec.build_plans_created = result.build_plans_created
                    rec.total_prs_scanned = result.total_prs_scanned
                    rec.errors = result.errors or []
                    rec.duration_seconds = result.duration_seconds
                    rec.synced_at = result.synced_at
                    rec.completed_at = datetime.now(UTC)
                    if rec.status in ("completed", "partial"):
                        rec.progress_percent = 100
                    await db.commit()
        except Exception:
            pass

    if not await tracker.is_cancelled():
        await tracker.complete(result_metadata={
            "contributors": result.contributors_synced,
            "prs": result.total_prs_scanned,
            "errors": len(result.errors),
        })
    return {
        "contributors_synced": result.contributors_synced,
        "total_prs": result.total_prs_scanned,
        "errors": len(result.errors),
    }


# ── 独立日度明细补录 ─────────────────────────────────────────────

async def backfill_daily_data(
    since_date: datetime | None = None,
    until_date: datetime | None = None,
    repo_name: str | None = None,
    progress_callback=None,
    cancel_check_func=None,
    wait_callback=None,
) -> SyncResult:
    """独立补录日度明细（daily_prs + daily_commits），不碰 contributor_profiles。

    用于：
    1. 全量同步时因限流跳过了日度写入，事后补录
    2. 日度数据丢失后重建
    3. 单独只刷新详情页图表数据

    需要 2 × PR 数 次 API 调用（commits + files），~16K PR ≈ ~5h
    （受 GitHub 5000/h 限额约束，RATE_LIMIT_WAIT_LOOPS=12 允许跨窗口等待）

    新增能力：
    - 每 DAILY_FLUSH_EVERY 个 PR 提交一次 DB（避免长事务 + 释放 session 资源）
    - 每 DAILY_CANCEL_CHECK_EVERY 个 PR 检查一次 cancel_check_func
    - 每 DAILY_CHECKPOINT_EVERY 个 PR 落一次 ContributorSyncCheckpoint
      (checkpoint_kind='daily_backfill')，cancel / 限流 / 崩溃后可断点续跑
    """

    if not global_github_configured():
        logger.warning("GITHUB_TOKEN is not configured, skipping daily backfill")
        return SyncResult(errors=["GITHUB_TOKEN not configured"])

    if since_date is None:
        since_date = datetime(2025, 1, 1, tzinfo=UTC)
    if until_date is None:
        until_date = datetime.now(UTC)

    all_repos = resolve_contributor_repos()
    if repo_name:
        if "/" in repo_name:
            target_repos = [repo_name.split("/", 1)]
        else:
            matched = [(o, r) for o, r in all_repos if r == repo_name]
            if not matched:
                return SyncResult(errors=[f"Repo not found: {repo_name}"])
            target_repos = matched
    else:
        target_repos = all_repos

    logger.info("Daily backfill target repos: %s since=%s until=%s",
                 target_repos, since_date.isoformat(), until_date.isoformat())

    start_time = datetime.now(UTC)
    combined = SyncResult()

    async def _load_backfill_checkpoint(repo_key: str) -> list[int] | None:
        """加载匹配 (repo, since_d, until_d) 的 active daily_backfill checkpoint。"""
        async with AsyncSessionLocal() as cdb:
            cp = (
                await cdb.execute(
                    select(ContributorSyncCheckpoint).where(
                        ContributorSyncCheckpoint.repo_name == repo_key,
                        ContributorSyncCheckpoint.status == "active",
                        ContributorSyncCheckpoint.checkpoint_kind == "daily_backfill",
                        ContributorSyncCheckpoint.since_date == since_date.date(),
                        ContributorSyncCheckpoint.until_date == until_date.date(),
                    )
                )
            ).scalars().first()
            if cp is None:
                return None
            return list(cp.pr_numbers_done or [])

    async def _save_backfill_checkpoint(
        repo_key: str, pr_numbers_done: set[int], last_pr: int, total: int,
        errors_count: int, reason: str,
    ) -> None:
        async with AsyncSessionLocal() as cdb:
            existing = (
                await cdb.execute(
                    select(ContributorSyncCheckpoint).where(
                        ContributorSyncCheckpoint.repo_name == repo_key,
                        ContributorSyncCheckpoint.status == "active",
                        ContributorSyncCheckpoint.checkpoint_kind == "daily_backfill",
                        ContributorSyncCheckpoint.since_date == since_date.date(),
                        ContributorSyncCheckpoint.until_date == until_date.date(),
                    )
                )
            ).scalars().first()
            if existing:
                existing.last_processed_pr = last_pr
                existing.total_prs = total
                existing.profiles_snapshot = None
                existing.pr_numbers_done = sorted(pr_numbers_done)
                existing.contributors_count = 0
                existing.errors_count = errors_count
                existing.abort_reason = reason[:500]
                existing.last_updated = datetime.now(UTC)
            else:
                cdb.add(ContributorSyncCheckpoint(
                    repo_name=repo_key,
                    checkpoint_kind="daily_backfill",
                    last_processed_pr=last_pr,
                    total_prs=total,
                    since_date=since_date.date(),
                    until_date=until_date.date(),
                    pr_numbers_done=sorted(pr_numbers_done),
                    contributors_count=0,
                    errors_count=errors_count,
                    abort_reason=reason[:500],
                    status="active",
                    last_updated=datetime.now(UTC),
                ))
            await cdb.commit()

    async def _clear_backfill_checkpoint(repo_key: str) -> None:
        async with AsyncSessionLocal() as cdb:
            cps = (
                await cdb.execute(
                    select(ContributorSyncCheckpoint).where(
                        ContributorSyncCheckpoint.repo_name == repo_key,
                        ContributorSyncCheckpoint.status == "active",
                        ContributorSyncCheckpoint.checkpoint_kind == "daily_backfill",
                        ContributorSyncCheckpoint.since_date == since_date.date(),
                        ContributorSyncCheckpoint.until_date == until_date.date(),
                    )
                )
            ).scalars().all()
            for cp in cps:
                cdb.delete(cp)
            if cps:
                await cdb.commit()
                logger.info("Cleared daily_backfill checkpoint for %s", repo_key)

    async def _backfill_single(owner: str, repo: str) -> SyncResult:
        repo_key = f"{owner}/{repo}"
        result = SyncResult()
        async with GitHubClient(owner=owner, repo=repo) as github:
            github.cancel_check_func = cancel_check_func
            github.wait_callback = wait_callback
            async with AsyncSessionLocal() as db:
                collector = ContributorSyncCollector(
                    github, db, progress_callback=None, cancel_check_func=cancel_check_func,
                )
                pr_numbers_done: set[int] = set()
                last_pr = 0
                cancelled = False
                try:
                    prs = await github.get_pull_requests_by_updated_range(
                        owner, repo, since_date, until_date, max_items=None,
                        progress_callback=progress_callback,
                    )
                    result.total_prs_scanned = len(prs)
                    logger.info("Backfill %s: fetched %d PRs", repo_key, len(prs))
                    if progress_callback:
                        await progress_callback(5, f"Fetched {len(prs)} PRs for daily backfill...")

                    total = len(prs)
                    done = 0
                    # 断点续跑：加载已完成集合
                    if total > 0:
                        prev_done = await _load_backfill_checkpoint(repo_key)
                        if prev_done:
                            pr_numbers_done.update(prev_done)
                            done = len(pr_numbers_done)
                            logger.info(
                                "Backfill %s: resuming, %d/%d already done",
                                repo_key, done, total,
                            )
                            if progress_callback:
                                await progress_callback(
                                    min(95, int(done / max(1, total) * 90) + 5),
                                    f"Resuming from checkpoint ({done}/{total} done)",
                                )

                    for idx, pr in enumerate(prs, 1):
                        pr_number = pr.get("number")
                        if pr_number is None:
                            continue

                        batch_size = collector._prefetch_batch_size()
                        if (idx - 1) % batch_size == 0:
                            batch_numbers = [
                                item.get("number")
                                for item in prs[idx - 1:idx - 1 + batch_size]
                                if item.get("number") is not None
                                and item.get("number") not in pr_numbers_done
                            ]
                            await collector._prefetch_backfill_details(batch_numbers)

                        # 跳过断点已完成的
                        if pr_number in pr_numbers_done:
                            continue

                        # 周期检查取消
                        if cancel_check_func and idx % DAILY_CANCEL_CHECK_EVERY == 0:
                            try:
                                if await cancel_check_func():
                                    logger.info(
                                        "Backfill %s cancelled at PR #%s (%d/%d done)",
                                        repo_key, pr_number, done, total,
                                    )
                                    cancelled = True
                                    await db.rollback()
                                    await _save_backfill_checkpoint(
                                        repo_key, pr_numbers_done, last_pr,
                                        total, len(result.errors),
                                        f"cancelled at PR #{pr_number} after {done} done",
                                    )
                                    if progress_callback:
                                        await progress_callback(
                                            99, f"Cancelled at PR #{pr_number} ({done}/{total} done)",
                                        )
                                    result.errors.append(
                                        f"CANCELLED at PR #{pr_number} ({done}/{total} done)"
                                    )
                                    break
                            except Exception:
                                pass

                        if idx % 5 == 0 or idx == total:
                            pct = min(95, int(idx / max(1, total) * 90) + 5)
                            if progress_callback:
                                await progress_callback(pct, f"Backfill daily: {idx}/{total}")

                        user_info = pr.get("user") or {}
                        author = user_info.get("login") or ""
                        if not author:
                            pr_numbers_done.add(pr_number)
                            done += 1
                            continue

                        pr_created = collector._parse_datetime(pr.get("created_at"))
                        pr_merged_at = collector._parse_datetime(pr.get("merged_at"))
                        pr_state = pr.get("state", "closed")
                        is_merged = bool(pr.get("merged_at")) or (
                            pr_state == "closed" and bool(pr.get("merged"))
                        )

                        # 优先使用批量预取结果，否则回退到两次单独请求。
                        commits: list[dict[str, Any]] = []
                        pr_files: list[dict[str, Any]] = []
                        cached = collector._details_cache.pop(pr_number, None)
                        if cached is not None:
                            _, commits, pr_files = cached
                        else:
                            try:
                                commits = await github.get_pr_commits(owner, repo, pr_number)
                            except GitHubRateLimitError:
                                raise
                            except Exception as e:
                                logger.warning("backfill commits PR #%s failed: %s", pr_number, e)
                            try:
                                pr_files = await github.get_pr_files(owner, repo, pr_number)
                            except GitHubRateLimitError:
                                raise
                            except Exception as e:
                                logger.warning("backfill files PR #%s failed: %s", pr_number, e)

                        # 写日度明细（幂等 upsert）
                        try:
                            await collector._write_daily_pr(
                                pr, pr_number, pr_state, is_merged,
                                pr_created, pr_merged_at, commits, [],
                            )
                        except Exception as e:
                            logger.warning("backfill daily PR #%s write skipped: %s", pr_number, e)
                        try:
                            await collector._write_daily_commits(
                                pr, pr_number, author, commits, pr_files, [],
                            )
                        except Exception as e:
                            logger.warning("backfill daily commits PR #%s write skipped: %s", pr_number, e)

                        result.commits_classified += len(commits)
                        pr_numbers_done.add(pr_number)
                        last_pr = pr_number
                        done += 1

                        # 周期性 commit + checkpoint
                        if done % DAILY_FLUSH_EVERY == 0:
                            try:
                                await db.commit()
                                logger.debug("Backfill %s: flush at %d/%d", repo_key, done, total)
                            except Exception as e:
                                logger.warning("Backfill %s: flush at %d failed: %s", repo_key, done, e)
                                try:
                                    await db.rollback()
                                except Exception:
                                    pass
                        if done % DAILY_CHECKPOINT_EVERY == 0:
                            try:
                                await _save_backfill_checkpoint(
                                    repo_key, pr_numbers_done, last_pr,
                                    total, len(result.errors),
                                    f"periodic at {done}/{total}",
                                )
                            except Exception as e:
                                logger.warning("Backfill %s: checkpoint save at %d failed: %s",
                                               repo_key, done, e)

                    # 完成后清除断点
                    if not cancelled:
                        await db.commit()
                        await _clear_backfill_checkpoint(repo_key)
                        logger.info(
                            "Backfill %s done: prs=%d commits=%d errors=%d (resumed=%d)",
                            repo_key, result.total_prs_scanned,
                            result.commits_classified, len(result.errors),
                            len(pr_numbers_done),
                        )
                    else:
                        result.contributors_synced = 0
                        # 已 append CANCELLED error
                    if result.commits_classified == 0 and not pr_numbers_done:
                        result.errors.append(f"{repo_key}: no PRs in range")

                except GitHubRateLimitError as e:
                    logger.error("Backfill %s interrupted by rate limit: %s", repo_key, e)
                    try:
                        await db.rollback()
                    except Exception:
                        pass
                    await _save_backfill_checkpoint(
                        repo_key, pr_numbers_done, last_pr,
                        result.total_prs_scanned, len(result.errors),
                        f"rate limit: {e}",
                    )
                    result.errors.append(f"Rate limit: {e}")
                    if progress_callback:
                        await progress_callback(99, "Rate limited - re-trigger to resume")
                except Exception as e:
                    logger.error("Backfill %s failed: %s", repo_key, e, exc_info=True)
                    try:
                        await db.rollback()
                    except Exception:
                        pass
                    await _save_backfill_checkpoint(
                        repo_key, pr_numbers_done, last_pr,
                        result.total_prs_scanned, len(result.errors),
                        f"exception: {e}",
                    )
                    result.errors.append(f"Backfill failed: {e}")
        return result

    semaphore = asyncio.Semaphore(min(2, len(target_repos)))

    async def _with_sem(owner: str, repo: str) -> SyncResult:
        async with semaphore:
            return await _backfill_single(owner, repo)

    tasks = [_with_sem(o, r) for o, r in target_repos]
    repo_results = await asyncio.gather(*tasks, return_exceptions=True)

    for r in repo_results:
        if isinstance(r, Exception):
            combined.errors.append(f"Backup error: {r}")
        else:
            combined.total_prs_scanned += r.total_prs_scanned
            combined.commits_classified += r.commits_classified
            combined.errors.extend(r.errors)
            if r.synced_at and (combined.synced_at is None or r.synced_at > combined.synced_at):
                combined.synced_at = r.synced_at

    if progress_callback:
        await progress_callback(100, "Daily backfill complete")

    combined.duration_seconds = (datetime.now(UTC) - start_time).total_seconds()
    combined.synced_at = combined.synced_at or datetime.now(UTC)
    logger.info(
        "All daily backfill done: prs=%d commits=%d errors=%d duration=%.1fs",
        combined.total_prs_scanned, combined.commits_classified,
        len(combined.errors), combined.duration_seconds,
    )
    return combined


# ── BackgroundTaskTracker 兼容包装 ─────────────────────────────

async def backfill_daily_task_func(params: dict, tracker) -> None:
    """BackgroundTaskTracker 包装：执行 daily backfill 并同步更新 ContributorSyncRecord。

    签名匹配 BackgroundTaskTracker.start() 的 task_func 要求：
        async def task_func(params: dict, tracker: BackgroundTaskTracker)
    """
    from datetime import UTC as _UTC
    from datetime import datetime as _dt

    from infrastructure.db.base import SessionLocal as _SL
    from infrastructure.persistence.models import ContributorSyncRecord as _CSR

    record_id = params.get("sync_record_id")
    since_s = params.get("since_date")
    until_s = params.get("until_date")
    repo_name = params.get("repo_name")

    since_dt = _dt.fromisoformat(since_s) if since_s else None
    until_dt = _dt.fromisoformat(until_s) if until_s else None

    from infrastructure.core.github_config import load_github_runtime_config

    await load_github_runtime_config()

    async def _progress(pct: int, msg: str):
        # 更新 background_task_records（tracker）+ contributor_sync_records（业务）
        if record_id:
            try:
                async with _SL() as db:
                    rec = await db.get(_CSR, record_id)
                    if rec and rec.status in ("cancelled", "cancelling"):
                        return
                    if rec:
                        now = _dt.now(_UTC)
                        rec.progress_percent = pct
                        rec.progress_message = msg
                        rec.heartbeat_at = now
                        rec.lease_expires_at = now + timedelta(minutes=10)
                        await db.commit()
            except Exception:
                pass
        await tracker.update_status("running", msg, float(pct))

    async def _note(msg: str):
        if not record_id:
            return
        try:
            async with _SL() as db:
                rec = await db.get(_CSR, record_id)
                if rec and rec.status in ("running", "pending"):
                    now = _dt.now(_UTC)
                    rec.progress_message = msg[:500]
                    rec.heartbeat_at = now
                    rec.lease_expires_at = now + timedelta(minutes=10)
                    await db.commit()
        except Exception:
            pass

    async def _cancel_check():
        """检查 background task 是否被 cancel（供 backfill_daily_data 周期调用）。"""
        try:
            async with _SL() as db:
                if record_id:
                    rec = await db.get(_CSR, record_id)
                    if rec and rec.status in ("cancelled", "cancelling"):
                        return True
                row = (
                    await db.execute(
                        text(
                            f"SELECT status FROM {BackgroundTaskTracker.TABLE_NAME} WHERE id = :tid"
                        ),
                        {"tid": tracker.task_id},
                    )
                ).fetchone()
            if row:
                return row[0] in ("cancelled", "failed")
        except Exception:
            pass
        return False

    heartbeat = asyncio.create_task(_sync_heartbeat_loop(record_id))
    try:
        result = await backfill_daily_data(
            since_date=since_dt, until_date=until_dt,
            repo_name=repo_name, progress_callback=_progress,
            cancel_check_func=_cancel_check,
            wait_callback=_note,
        )
    except Exception as e:
        heartbeat.cancel()
        logger.error("backfill_daily_task_func failed: %s", e, exc_info=True)
        await tracker.fail(str(e))
        if record_id:
            try:
                async with _SL() as db:
                    rec = await db.get(_CSR, record_id)
                    if rec and rec.status not in ("cancelled", "cancelling"):
                        rec.status = "failed"
                        rec.errors = [f"Daily backfill failed: {e}"]
                        rec.completed_at = _dt.now(_UTC)
                        await db.commit()
            except Exception:
                pass
        return
    finally:
        heartbeat.cancel()

    # 更新 ContributorSyncRecord（cancelled 状态保留，不被覆盖）
    if record_id:
        try:
            async with _SL() as db:
                rec = await db.get(_CSR, record_id)
                if rec and rec.status == "cancelling":
                    rec.status = "cancelled"
                    rec.errors = result.errors or ["任务被用户取消"]
                    rec.completed_at = _dt.now(_UTC)
                    rec.progress_message = "任务已取消"
                elif rec and rec.status in ("running", "pending"):
                    rec.status = "completed" if not result.errors else "failed"
                    rec.contributors_synced = 0
                    rec.commits_classified = result.commits_classified
                    rec.total_prs_scanned = result.total_prs_scanned
                    rec.errors = result.errors or []
                    rec.duration_seconds = result.duration_seconds
                    rec.synced_at = result.synced_at
                    rec.completed_at = _dt.now(_UTC)
                    if rec.status == "completed":
                        rec.progress_percent = 100
                    await db.commit()
        except Exception:
            pass

    # 仅当任务未取消时才标记 background task 完成
    try:
        if await tracker.is_cancelled():
            logger.info("backfill_daily_task_func %s skipped complete (cancelled)", tracker.task_id)
        else:
            await tracker.complete(result_metadata={
                "total_prs": result.total_prs_scanned,
                "commits": result.commits_classified,
                "errors": len(result.errors),
            })
    except Exception as e:
        logger.warning("backfill tracker.complete failed: %s", e)
