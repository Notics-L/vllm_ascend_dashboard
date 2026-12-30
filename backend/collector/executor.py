"""
CollectorRunner：桥接 CollectorWorker 与具体采集逻辑。

从 collection_tasks 领取任务，根据 task_type 分发执行。
"""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from collector.ci import CICollector
from collector.pr_pipeline import PRPipelineCollector
from infrastructure.clients.github_client import GitHubClient
from infrastructure.core.config import settings
from infrastructure.core.github_audit import github_feature
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import (
    CIJob,
    CIResult,
    DailyFailureRecord,
    JobFailureAnalysis,
    WorkflowConfig,
)
from infrastructure.tasks.sync_progress import SyncProgress
from services.ci_run_sync import RERUN_SUCCESS_NOTE

from .worker import CollectorWorker, TaskContext

logger = logging.getLogger(__name__)

# Cancelled jobs already have deterministic CI attribution (workflow执行问题 / 用例被cancel)
# and should not consume automatic LLM analysis quota; manual triggers remain allowed.
AUTO_FAILURE_ANALYSIS_CONCLUSIONS = ("failure", "timed_out", "startup_failure")

class CollectorRunner:
    """将具体采集逻辑绑定到 CollectorWorker。"""

    def __init__(self, worker: CollectorWorker):
        self.worker = worker

    async def run(self):
        """启动 Collector，使用 run_with_executor 绑定具体逻辑。"""
        await self.worker.run_with_executor(self._execute_task)

    async def _execute_task(self, ctx: TaskContext, renew_fn):
        """根据 task_type 执行具体采集，同时后台续约。"""
        # 从 DB 读取任务详情
        async with SessionLocal() as db:
            result = await db.execute(
                text("SELECT task_type, task_params, dedupe_key FROM collection_tasks WHERE id = :id"),
                {"id": ctx.task_id},
            )
            row = result.fetchone()
            if not row:
                logger.error("Task %d not found", ctx.task_id)
                return
            task_type, task_params, dedupe_key = row
            if isinstance(task_params, str):
                task_params = json.loads(task_params)
            task_params = task_params or {}
            # Tasks created by older Scheduler versions only contain
            # ``days_back``.  Their stable dedupe key still identifies them
            # as scheduled work, so upgrade them in memory to the incremental
            # execution path without rewriting queued task rows.
            if task_type == "pr_sync" and str(dedupe_key or "").startswith("pr_sync:scheduled:"):
                newer_result = await db.execute(
                    text(
                        """
                        SELECT 1
                        FROM collection_tasks
                        WHERE task_type = 'pr_sync'
                          AND dedupe_key LIKE 'pr_sync:scheduled:%'
                          AND id > :task_id
                          AND status IN ('pending', 'running')
                        LIMIT 1
                        """
                    ),
                    {"task_id": ctx.task_id},
                )
                if newer_result.scalar_one_or_none() is not None:
                    logger.info(
                        "Skipping stale scheduled PR task %d because a newer scheduled task exists",
                        ctx.task_id,
                    )
                    return
                task_params = {
                    **task_params,
                    "incremental": True,
                    "max_items": int(getattr(settings, "PR_PIPELINE_MAX_ITEMS_PER_SYNC", 50)),
                    "lookback_minutes": int(
                        getattr(settings, "PR_PIPELINE_INCREMENTAL_LOOKBACK_MINUTES", 15)
                    ),
                }

        from infrastructure.tasks.scheduler_config import load_scheduler_runtime_config

        await load_scheduler_runtime_config()

        if task_type in {
            "ci_sync",
            "nightly_data_sync",
            "pr_sync",
            "main2main_sync",
            "main2main_bugfix_closure",
            "pr_historical_sync",
            "model_sync",
            "test_board_sync",
            "coverage_sync",
            "code_heatmap_sync",
            "repo_cache_refresh",
        }:
            from infrastructure.core.github_config import load_github_runtime_config

            await load_github_runtime_config()

        logger.info("Executing task %d type=%s generation=%d", ctx.task_id, task_type, ctx.lease_generation)

        # 后台续约
        executing_task = asyncio.current_task()
        renew_task = asyncio.create_task(
            self._renew_loop(ctx.task_id, ctx.lease_token, renew_fn, executing_task)
        )

        feature = github_feature.set(task_type)
        try:
            if task_type == "ci_sync":
                await self._run_ci_sync(ctx, task_params)
            elif task_type == "nightly_data_sync":
                await self._run_nightly_data_sync(ctx, task_params)
            elif task_type == "pr_sync":
                await self._run_pr_sync(ctx, task_params)
            elif task_type == "main2main_sync":
                await self._run_main2main_sync()
            elif task_type in {"main2main_bugfix_sync", "main2main_bugfix_closure"}:
                from main2main_bugfix.jobs import run

                await run(task_type, SessionLocal)
            elif task_type == "pr_historical_sync":
                await self._run_pr_historical_sync(ctx, task_params)
            elif task_type == "failure_analysis":
                await self._run_failure_analysis(ctx, task_params)
            elif task_type == "issues_derivation":
                await self._run_issues_derivation(ctx)
            elif task_type == "test_board_sync":
                await self._run_test_board_sync(ctx, task_params)
            elif task_type == "coverage_sync":
                await self._run_coverage_sync(ctx, task_params)
            elif task_type == "support_matrix_sync":
                await self._run_support_matrix_sync(ctx, task_params)
            elif task_type == "model_sync":
                await self._run_model_sync(ctx, task_params)
            elif task_type == "code_metrics_collect":
                await self._run_code_metrics_collect(ctx, task_params)
            elif task_type == "code_heatmap_sync":
                await self._run_code_heatmap_sync(ctx, task_params)
            elif task_type == "resource_metrics_collect":
                await self._run_resource_metrics_collect(ctx)
            elif task_type == "resource_metrics_cleanup":
                await self._run_resource_metrics_cleanup(ctx)
            elif task_type == "npu_queue_snapshot":
                await self._run_npu_queue_snapshot(ctx)
            elif task_type == "npu_queue_snapshot_cleanup":
                await self._run_npu_queue_snapshot_cleanup(ctx)
            elif task_type == "data_artifact_cleanup":
                await self._run_data_artifact_cleanup(ctx)
            elif task_type == "repo_cache_refresh":
                await self._run_repo_cache_refresh(ctx, task_params)
            else:
                raise ValueError(f"Unsupported collection task type: {task_type}")
        finally:
            github_feature.reset(feature)
            renew_task.cancel()
            try:
                await renew_task
            except asyncio.CancelledError:
                pass

    async def _renew_loop(self, task_id: int, token: str, renew_fn, executing_task):
        """后台续约协程。"""
        while True:
            await asyncio.sleep(self.worker._renew_interval)
            try:
                ok = await renew_fn(task_id, token)
            except Exception:
                logger.exception("Task %d lease renewal raised an error", task_id)
                ok = False
            if not ok:
                logger.warning("Task %d lease renewal failed", task_id)
                if executing_task is not None and not executing_task.done():
                    executing_task.cancel()
                return

    async def _run_ci_sync(self, ctx: TaskContext, task_params: dict):
        """CI 数据同步（使用 CI 配置中的代码仓与启用 Workflow 规则）。"""
        from services.ci_run_sync import parse_repo_owner_name
        from services.ci_workflow_watch import get_watch_config

        async with SessionLocal() as cfg_db:
            watch_cfg = await get_watch_config(cfg_db)
        repo_str = (watch_cfg.defaultRepository or "").strip()
        active_rules = [r for r in watch_cfg.rules if r.enabled]
        if not repo_str or not active_rules:
            logger.info("Skipping ci_sync: CI repository or watch rules not configured")
            return {"collected": 0, "skipped": True}
        owner, repo = parse_repo_owner_name(repo_str)
        github = GitHubClient(owner=owner, repo=repo)
        try:
            async def persist_progress(progress: dict):
                await self.worker._write_checkpoint(
                    ctx.task_id,
                    ctx.lease_token,
                    progress,
                )

            async with SessionLocal() as db:
                collector = CICollector(
                    github,
                    db,
                    progress_callback=persist_progress,
                    sync_progress=SyncProgress(),
                )
                use_db_window = bool(task_params.get("use_db_sync_window")) or ("days_back" not in task_params)
                since_override = None
                if use_db_window:
                    cfg_days_back = int(watch_cfg.syncDaysBack or 0)
                    if cfg_days_back <= 0:
                        days_back = 0
                        since_override = watch_cfg.syncSinceAt or datetime.now(UTC).replace(tzinfo=None)
                    else:
                        days_back = cfg_days_back
                else:
                    days_back = int(task_params.get("days_back", settings.CI_SYNC_DAYS_BACK))

                collected = await collector.collect_workflow_runs(
                    days_back=days_back,
                    max_runs_per_workflow=int(task_params.get("max_runs", settings.CI_SYNC_MAX_RUNS_PER_WORKFLOW)),
                    force_full_refresh=bool(task_params.get("force_full_refresh", False)),
                    since_override=since_override,
                )
                # CI collection must remain successful even when the optional
                # repository cache is temporarily unavailable.  The durable
                # nightly_data_sync task retries the materialization later.
                try:
                    from collector.nightly_data import NightlyDataCollector

                    nightly_data = NightlyDataCollector(db)
                    materialized = await nightly_data.sync()
                    materialized_job_ids = (
                        collector.last_materialized_job_ids
                        | nightly_data.last_materialized_job_ids
                    )
                    auto_analysis = await self._enqueue_auto_failure_analysis(
                        db,
                        materialized_job_ids,
                        include_pending_since_watermark=True,
                    )
                    await db.commit()
                    logger.info(
                        "CI task %d completed: collected=%d nightly=%s auto_analysis=%s",
                        ctx.task_id,
                        collected,
                        materialized,
                        auto_analysis,
                    )
                except Exception:
                    logger.exception(
                        "CI task %d collected %d rows but Nightly materialization failed; "
                        "nightly_data_sync will retry",
                        ctx.task_id,
                        collected,
                    )
        finally:
            await github.close()

    async def _run_nightly_data_sync(self, ctx: TaskContext, task_params: dict):
        """Snapshot Nightly YAML and materialize daily failure records."""
        from collector.nightly_data import NightlyDataCollector

        async with SessionLocal() as db:
            nightly_data = NightlyDataCollector(db)
            result = await nightly_data.sync()
            auto_analysis = await self._enqueue_auto_failure_analysis(
                db,
                nightly_data.last_materialized_job_ids,
                include_pending_since_watermark=True,
            )
            await db.commit()
        logger.info(
            "Nightly data task %d completed: %s auto_analysis=%s",
            ctx.task_id,
            result,
            auto_analysis,
        )

    async def _enqueue_auto_failure_analysis(
        self,
        db: AsyncSession,
        job_ids: set[int],
        *,
        include_pending_since_watermark: bool = False,
    ) -> dict[str, int]:
        """Queue newly materialized failed Nightly jobs from this sync.

        Analysis is deliberately enqueued as a durable Collector task rather
        than executed inline, so a slow LLM or missing job log cannot extend
        or fail the CI synchronization task. Only jobs without an existing
        analysis row that completed after automatic analysis was enabled are
        eligible, preventing historical failures from being replayed when the
        switch is toggled on or during backfill syncs.

        When ``include_pending_since_watermark`` is True, also catches up
        unanalyzed failures completed after ``enabled_at`` (within the last 7
        days) that were materialized through realtime refresh or prior sync
        paths and have never had a ``failure_analysis`` task created since
        ``enabled_at``.
        """
        from infrastructure.tasks.task_manager import TaskManager
        from services.ci_agent_config import get_ci_auto_analysis_state

        if not getattr(settings, "CI_AUTO_FAILURE_ANALYSIS_ENABLED", True):
            return {"selected": 0, "queued": 0, "skipped": 0, "active": 0}

        new_job_ids = {int(job_id) for job_id in job_ids if job_id is not None}
        if not new_job_ids and not include_pending_since_watermark:
            return {"selected": 0, "queued": 0, "skipped": 0, "active": 0}

        auto_ready, enabled_at = await get_ci_auto_analysis_state(db)
        if not auto_ready:
            return {"selected": 0, "queued": 0, "skipped": 0, "active": 0}

        use_watermark_catchup = include_pending_since_watermark and enabled_at is not None
        if not new_job_ids and not use_watermark_catchup:
            return {"selected": 0, "queued": 0, "skipped": 0, "active": 0}

        # A queued failure-analysis task has no JobFailureAnalysis row until
        # the Collector starts it. Count and exclude those tasks explicitly;
        # otherwise every sync would repeatedly select the same queued jobs
        # and never fill an available slot with the next pending failure.
        # In watermark catch-up mode we also exclude any job that already had a
        # failure_analysis task created since enabled_at (completed/dead/cancelled)
        # so failed or manually cancelled jobs are never re-queued in a loop.
        if use_watermark_catchup:
            tasks_result = await db.execute(
                text("""
                    SELECT JSON_UNQUOTE(JSON_EXTRACT(task_params, '$.job_id')), status
                    FROM collection_tasks
                    WHERE task_type = 'failure_analysis'
                      AND (status IN ('pending', 'running') OR created_at >= :enabled_at)
                """),
                {"enabled_at": enabled_at},
            )
            task_rows = tasks_result.all()
            active_count = sum(1 for _job_id, status in task_rows if status in ("pending", "running"))
            excluded_job_ids = {
                int(job_id)
                for job_id, _status in task_rows
                if job_id is not None and str(job_id).strip().isdigit()
            }
        else:
            active_tasks_result = await db.execute(
                text("""
                    SELECT JSON_UNQUOTE(JSON_EXTRACT(task_params, '$.job_id'))
                    FROM collection_tasks
                    WHERE task_type = 'failure_analysis'
                      AND status IN ('pending', 'running')
                """)
            )
            active_task_rows = active_tasks_result.all()
            active_count = len(active_task_rows)
            excluded_job_ids = {
                int(job_id)
                for (job_id,) in active_task_rows
                if job_id is not None and str(job_id).strip().isdigit()
            }

        first_record_id = func.min(DailyFailureRecord.id)
        latest_job_started_at = func.max(CIJob.started_at)
        candidate_query = (
            select(DailyFailureRecord.job_id)
            .join(CIJob, CIJob.job_id == DailyFailureRecord.job_id)
            .join(
                CIResult,
                and_(
                    CIResult.run_id == CIJob.run_id,
                    CIResult.run_id == DailyFailureRecord.run_id,
                    CIResult.workflow_name == CIJob.workflow_name,
                    CIResult.workflow_name == DailyFailureRecord.workflow_name,
                ),
            )
            .join(
                WorkflowConfig,
                and_(
                    WorkflowConfig.workflow_name == CIResult.workflow_name,
                    WorkflowConfig.auto_failure_analysis_enabled.is_(True),
                ),
            )
            .outerjoin(JobFailureAnalysis, JobFailureAnalysis.job_id == DailyFailureRecord.job_id)
            .where(
                CIJob.conclusion.in_(AUTO_FAILURE_ANALYSIS_CONCLUSIONS),
                CIResult.deleted_at.is_(None),
                DailyFailureRecord.deleted_at.is_(None),
                DailyFailureRecord.job_id.isnot(None),
                or_(
                    DailyFailureRecord.notes.is_(None),
                    ~DailyFailureRecord.notes.contains(RERUN_SUCCESS_NOTE),
                ),
                # A queued Collector task has no analysis row until it starts;
                # TaskManager's stable dedupe key makes a repeated scan safe.
                JobFailureAnalysis.id.is_(None),
            )
            .group_by(DailyFailureRecord.job_id)
            .order_by(latest_job_started_at.desc(), first_record_id)
        )
        if use_watermark_catchup:
            assert enabled_at is not None
            catchup_since = max(
                enabled_at,
                datetime.now(UTC).replace(tzinfo=None) - timedelta(days=7),
            )
            if new_job_ids:
                candidate_query = candidate_query.where(
                    or_(
                        DailyFailureRecord.job_id.in_(new_job_ids),
                        func.coalesce(CIJob.completed_at, CIJob.started_at) >= catchup_since,
                    ),
                    func.coalesce(CIJob.completed_at, CIJob.started_at) >= enabled_at,
                )
            else:
                candidate_query = candidate_query.where(
                    func.coalesce(CIJob.completed_at, CIJob.started_at) >= catchup_since,
                )
        else:
            candidate_query = candidate_query.where(DailyFailureRecord.job_id.in_(new_job_ids))
            if enabled_at is not None:
                candidate_query = candidate_query.where(
                    func.coalesce(CIJob.completed_at, CIJob.started_at) >= enabled_at,
                )
        if excluded_job_ids:
            candidate_query = candidate_query.where(~DailyFailureRecord.job_id.in_(excluded_job_ids))

        records_result = await db.execute(candidate_query)
        selected_job_ids = list(dict.fromkeys(
            int(job_id) for (job_id,) in records_result.all() if job_id is not None
        ))
        if not selected_job_ids:
            return {
                "selected": 0,
                "queued": 0,
                "skipped": 0,
                "active": active_count,
            }

        queued = 0
        skipped = 0
        for job_id in selected_job_ids:
            task_id = await TaskManager.create_task(
                db,
                "failure_analysis",
                # Scheduler-originated analysis is always a real analysis for
                # this concrete GitHub job.  The worker derives force from
                # the origin; keeping no force=false payload here prevents
                # the obsolete cross-job reuse path from returning.
                {"job_id": job_id, "triggered_by": "scheduler"},
                f"failure_analysis:{job_id}",
                required_capability="python",
                # Keep automatic analysis behind collection/sync work. Manual
                # analysis requests still use their explicit higher priority.
                priority=-10,
            )
            if task_id is not None:
                queued += 1
            else:
                skipped += 1

        return {
            "selected": len(selected_job_ids),
            "queued": queued,
            "skipped": skipped,
            "active": active_count,
        }

    async def _run_model_sync(self, ctx: TaskContext, task_params: dict):
        """模型报告同步。"""
        from model_sync.model_sync_service import ModelSyncService

        github = GitHubClient()
        try:
            async with SessionLocal() as db:
                service = ModelSyncService(db, github)
                total, collected = await service.sync_all_enabled_configs(
                    days_back=int(task_params.get("days_back", settings.MODEL_SYNC_DAYS_BACK)),
                    runs_limit=int(task_params.get("runs_limit", settings.MODEL_SYNC_RUNS_LIMIT)),
                )
                logger.info(
                    "Model sync task %d completed: %d configs, %d reports",
                    ctx.task_id,
                    total,
                    collected,
                )
        finally:
            await github.close()

    async def _run_failure_analysis(self, ctx: TaskContext, task_params: dict):
        """Run one failure analysis from the durable task queue."""
        from failure_analysis.failure_analysis import FailureAnalysisService

        job_id = int(task_params["job_id"])
        triggered_by = str(task_params.get("triggered_by", "manual"))
        # Scheduler-originated work is always forced. Manual requests retain
        # their explicit force option for deliberate reruns.
        force = triggered_by == "scheduler" or bool(task_params.get("force", False))
        async with SessionLocal() as db:
            if triggered_by == "scheduler":
                from services.ci_agent_config import get_ci_auto_analysis_state

                auto_ready, enabled_at = await get_ci_auto_analysis_state(db)
                if not auto_ready:
                    logger.info("Skipping automatic failure analysis for job %d: CI Agent auto_analysis not ready", job_id)
                    return
                eligibility_filters = [
                    CIJob.job_id == job_id,
                    CIJob.conclusion.in_(AUTO_FAILURE_ANALYSIS_CONCLUSIONS),
                    CIResult.deleted_at.is_(None),
                    DailyFailureRecord.deleted_at.is_(None),
                    or_(
                        DailyFailureRecord.notes.is_(None),
                        ~DailyFailureRecord.notes.contains(RERUN_SUCCESS_NOTE),
                    ),
                ]
                if enabled_at is not None:
                    eligibility_filters.append(
                        func.coalesce(CIJob.completed_at, CIJob.started_at) >= enabled_at,
                    )
                eligible = await db.scalar(
                    select(CIJob.job_id)
                    .join(
                        CIResult,
                        and_(
                            CIResult.run_id == CIJob.run_id,
                            CIResult.workflow_name == CIJob.workflow_name,
                        ),
                    )
                    .join(
                        DailyFailureRecord,
                        and_(
                            DailyFailureRecord.job_id == CIJob.job_id,
                            DailyFailureRecord.run_id == CIResult.run_id,
                            DailyFailureRecord.workflow_name == CIResult.workflow_name,
                        ),
                    )
                    .join(
                        WorkflowConfig,
                        and_(
                            WorkflowConfig.workflow_name == CIResult.workflow_name,
                            WorkflowConfig.auto_failure_analysis_enabled.is_(True),
                        ),
                    )
                    .where(*eligibility_filters)
                    .limit(1)
                )
                if eligible is None:
                    logger.info(
                        "Skipping automatic failure analysis for job %d: ineligible workflow, conclusion, rerun succeeded, or predates auto-analysis activation",
                        job_id,
                    )
                    return
            else:
                from iam.guard import can_execute
                from infrastructure.persistence.models import JobFailureAnalysis, User

                actor_id = task_params.get("actor_id")
                actor = await db.get(User, actor_id) if actor_id else None
                action = "ci.failure.analyze_batch" if task_params.get("batch") else "ci.failure.analyze"
                if not await can_execute(db, actor, action):
                    from sqlalchemy import update

                    stmt = update(JobFailureAnalysis).where(
                        JobFailureAnalysis.job_id == job_id,
                        JobFailureAnalysis.analysis_status == "analyzing",
                        JobFailureAnalysis.analysis_phase == "queued",
                    )
                    if task_params.get("analysis_id"):
                        stmt = stmt.where(JobFailureAnalysis.id == task_params["analysis_id"])
                    await db.execute(stmt.values(
                        analysis_status="failed", analysis_phase="failed",
                        error_message="发起人缺失、账号已停用或分析权限已撤销，请重新提交",
                    ))
                    await db.commit()
                    logger.warning("Analysis skipped: job=%s actor=%s permission=%s", job_id, actor_id, action)
                    return
            await FailureAnalysisService().analyze_failed_job(
                job_id=job_id,
                db=db,
                force=force,
                triggered_by=triggered_by,
            )
            from failure_analysis.failure_errors import FailureAnalysisError, from_stored
            from infrastructure.persistence.models import JobFailureAnalysis

            record = await db.scalar(
                select(JobFailureAnalysis)
                .where(JobFailureAnalysis.job_id == job_id)
                .order_by(JobFailureAnalysis.id.desc())
                .limit(1)
            )
            if record is not None and record.analysis_status == "failed":
                from failure_analysis.retry_policy import decide_retry, load_policy_from_db

                policy = await load_policy_from_db(db)
                row = await db.execute(
                    text("SELECT failure_count FROM collection_tasks WHERE id = :id"),
                    {"id": ctx.task_id},
                )
                failure_count = int(row.scalar_one_or_none() or 0)
                decision = decide_retry(
                    record.error_category or "unknown", failure_count + 1, policy
                )
                if decision.should_retry and decision.retry_after_seconds is not None:
                    record.next_retry_at = (
                        datetime.now(UTC) + timedelta(seconds=decision.retry_after_seconds)
                    )
                await db.commit()
                raise FailureAnalysisError(from_stored(
                    record.error_category,
                    record.error_phase,
                    record.error_message,
                    record.error_detail,
                ))

    async def _run_code_metrics_collect(self, ctx: TaskContext, task_params: dict):
        """Run local code-metrics tools only in the Collector execution role."""
        from collector.code_metrics import CodeMetricsCollector

        async with SessionLocal() as db:
            result = await CodeMetricsCollector(db).collect(
                branch=str(task_params.get("branch", "main"))
            )
        logger.info("Code metrics task %d completed: %s", ctx.task_id, result)

    async def _run_repo_cache_refresh(self, ctx: TaskContext, task_params: dict) -> None:
        """Refresh both bare mirrors and their fixed main worktrees."""
        from infrastructure.clients.github_cache import get_github_cache, get_vllm_cache

        repo_type = str(task_params.get("repo_type", "all"))
        caches = {"ascend": get_github_cache(), "vllm": get_vllm_cache()}
        if repo_type not in {"ascend", "vllm", "all"}:
            raise ValueError(f"unsupported repository cache type: {repo_type}")
        selected = caches if repo_type == "all" else {repo_type: caches[repo_type]}
        repositories = {}
        for name, cache in selected.items():
            ready = await asyncio.to_thread(cache.pull)
            if not ready or not cache.fetch_full_history():
                raise RuntimeError(f"repository mirror refresh failed: {name}")
            repositories[name] = str(cache.cache_dir.resolve())
        logger.info("Repository mirror refresh task %d completed: %s", ctx.task_id, repositories)

    @staticmethod
    async def _run_main2main_sync() -> None:
        from project_dashboard.main2main_sync import sync_main2main

        async with SessionLocal() as db, GitHubClient() as github:
            # Let the next scheduled tick resume instead of tying up a worker for an hour.
            github.RATE_LIMIT_WAIT_LOOPS = 0
            if not github.authenticated:
                github.RATE_LIMIT_THRESHOLD = 1
            await sync_main2main(db, github)

    async def _run_code_heatmap_sync(self, ctx: TaskContext, task_params: dict):
        """Synchronize the code heatmap via GitHub from the Collector role."""
        from collector.heatmap import sync_heatmap_from_github

        github = GitHubClient()
        try:
            async with SessionLocal() as db:
                result = await sync_heatmap_from_github(
                    db,
                    github,
                    settings.GITHUB_OWNER,
                    settings.GITHUB_REPO,
                    days=int(task_params.get("days", 30)),
                )
            logger.info("Code heatmap task %d completed: %s", ctx.task_id, result)
        finally:
            await github.close()

    async def _run_resource_metrics_collect(self, ctx: TaskContext):
        """Collect node and NPU metrics from the Collector execution role."""
        from collector.alert_evaluator import AlertEvaluator
        from collector.resource_metrics import ResourceMetricsCollector

        async with SessionLocal() as db:
            count = await ResourceMetricsCollector(db).collect_snapshot()
            alerts = await AlertEvaluator(db).evaluate_all_rules()
        logger.info(
            "Resource metrics task %d completed: clusters=%d alerts=%d",
            ctx.task_id,
            count,
            alerts,
        )

    async def _run_resource_metrics_cleanup(self, ctx: TaskContext):
        """Delete expired resource metrics from the Collector execution role."""
        from collector.resource_metrics import ResourceMetricsCollector

        async with SessionLocal() as db:
            deleted = await ResourceMetricsCollector(db).cleanup_old_metrics()
        logger.info("Resource metrics cleanup task %d deleted %d rows", ctx.task_id, deleted)

    async def _run_npu_queue_snapshot(self, ctx: TaskContext):
        """Persist the current CI-derived queue state for the 24h trend."""
        from npu_queue.snapshots import collect_current_snapshot

        async with SessionLocal() as db:
            snapshot = await collect_current_snapshot(db)
        logger.info("NPU queue snapshot task %d captured at %s", ctx.task_id, snapshot.captured_at)

    async def _run_npu_queue_snapshot_cleanup(self, ctx: TaskContext):
        from npu_queue.snapshots import cleanup_snapshots

        async with SessionLocal() as db:
            deleted = await cleanup_snapshots(db, retention_days=settings.NPU_QUEUE_SNAPSHOT_RETENTION_DAYS)
        logger.info("NPU queue snapshot cleanup task %d deleted %d rows", ctx.task_id, deleted)

    async def _run_data_artifact_cleanup(self, ctx: TaskContext):
        """Prune dated disk artifacts while preserving the required windows."""
        from pathlib import Path

        from infrastructure.storage.analysis_workspaces import remove_abandoned_analysis_workspaces
        from infrastructure.storage.data_retention import (
            remove_expired_coverage,
            remove_older_than_days,
        )

        data_root = Path(settings.DATA_DIR)
        coverage_removed = remove_expired_coverage(data_root / "coverage")
        claude_removed = remove_older_than_days(
            data_root / "claude_logs",
            retention_days=settings.CLAUDE_LOG_RETENTION_DAYS,
        )
        workspaces_removed = await asyncio.to_thread(remove_abandoned_analysis_workspaces, data_root)
        logger.info(
            "Data artifact cleanup task %d removed coverage_files=%d claude_log_dates=%d analysis_workspaces=%d",
            ctx.task_id,
            len(coverage_removed),
            len(claude_removed),
            workspaces_removed,
        )

    async def _run_issues_derivation(self, ctx: TaskContext):
        """Derive test-board issue counts from durable worker execution."""
        from test_board.issues_found_derivator import IssuesFoundDerivator

        async with SessionLocal() as db:
            result = await IssuesFoundDerivator(db).derive_all()
            logger.info("issues derivation task %d completed: %s", ctx.task_id, result)

    async def _run_test_board_sync(self, ctx: TaskContext, task_params: dict):
        """Parse CI test results and derive issues in the Collector role."""
        from test_board.issues_found_derivator import IssuesFoundDerivator
        from test_board.test_board_service import TestBoardService

        github = GitHubClient()
        try:
            async with SessionLocal() as db:
                count = await TestBoardService(db, github).parse_ci_results(
                    days_back=int(task_params.get("days_back", 7))
                )
                derivation = await IssuesFoundDerivator(db).derive_all() if count else None
            logger.info("test-board task %d completed: parsed=%d derivation=%s", ctx.task_id, count, derivation)
        finally:
            await github.close()

    async def _run_coverage_sync(self, ctx: TaskContext, task_params: dict):
        """Read the external coverage.py artifact and persist normalized data."""
        from test_board.coverage_sync import sync_all_coverage

        async with SessionLocal() as db:
            result = await sync_all_coverage(
                db,
                source=str(task_params.get("source", "all")),
                strategy=str(task_params.get("strategy", "hourly")),
            )
        failed_sources = [
            name for name, value in result.items()
            if isinstance(value, dict) and value.get("success") is False
        ]
        if failed_sources:
            raise RuntimeError(
                "coverage synchronization failed for: " + ", ".join(failed_sources)
            )
        logger.info("coverage task %d completed: %s", ctx.task_id, result)

    async def _run_support_matrix_sync(self, ctx: TaskContext, task_params: dict):
        """Synchronize upstream support-matrix data in the Collector role."""
        from support_matrix.support_matrix_sync import sync_support_matrix

        async with SessionLocal() as db:
            result = await sync_support_matrix(db, dry_run=bool(task_params.get("dry_run", False)))
        if result.get("success") is False:
            # A collector task that returns a business-level failure must go
            # through the worker retry/dead-letter path.  Treating the
            # returned error as a successful coroutine completion would mark
            # the durable task ``completed`` and suppress all retries.
            raise RuntimeError(result.get("error") or "support matrix sync failed")
        logger.info("support-matrix task %d completed: %s", ctx.task_id, result)

    async def _run_pr_sync(self, ctx: TaskContext, task_params: dict):
        """Synchronize pull-request pipeline data from GitHub."""
        github = GitHubClient()
        try:
            async with SessionLocal() as db:
                collector = PRPipelineCollector(github, db)
                await collector.collect_prs(
                    settings.GITHUB_OWNER,
                    settings.GITHUB_REPO,
                    days_back=int(task_params.get("days_back", 7)),
                    incremental=bool(task_params.get("incremental", False)),
                    max_items=(
                        int(task_params["max_items"])
                        if task_params.get("max_items") is not None
                        else None
                    ),
                    lookback_minutes=int(task_params.get("lookback_minutes", 15)),
                )
        finally:
            await github.close()

    async def _run_pr_historical_sync(self, ctx: TaskContext, task_params: dict):
        """Collect historical PR data; this can be long-running and rate-limited."""
        from collector.pr_pipeline_historical import PRPipelineHistoricalCollector

        github = GitHubClient()
        try:
            async with SessionLocal() as db:
                result = await PRPipelineHistoricalCollector(github, db).collect_historical(
                    settings.GITHUB_OWNER,
                    settings.GITHUB_REPO,
                    phases=list(task_params.get("phases", ["A", "B"])),
                    months_back=int(task_params.get("months_back", 3)),
                )
            logger.info("Historical PR task %d completed: %s", ctx.task_id, result)
        finally:
            await github.close()
