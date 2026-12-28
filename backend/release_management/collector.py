"""
数据采集器 - 从 GitHub Actions API 拉取工作流运行数据
"""
import asyncio
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients.github_client import (
    GitHubAuthenticationError,
    GitHubClient,
)
from infrastructure.persistence.models import (
    ReleaseAnalysisTask,
    ReleaseBuildGroup,
    ReleaseBuildRun,
    ReleaseWorkflow,
)
from release_management.dependency_parser import (
    extract_python_version_constraints,
    parse_repository_dependency_edges,
)
from release_management.metric_parse import parse_image_size_bytes
from release_management.parser import JobNameParser
from release_management.runtime_signal_service import RuntimeSignalService
from release_management.snapshot_builder import SnapshotBuilder, build_snapshot
from release_management.source_registry import (
    PHASE_DECLARED,
    PHASE_OBSERVED,
    PHASE_RESOLVED,
)
from release_management.third_party_service import ThirdPartyService

logger = logging.getLogger(__name__)


def calc_duration(start: str | None, end: str | None) -> float:
    if not start or not end:
        return 0.0
    try:
        s = datetime.fromisoformat(start.replace("Z", "+00:00"))
        e = datetime.fromisoformat(end.replace("Z", "+00:00"))
        return max(0, (e - s).total_seconds())
    except Exception:
        return 0.0


_INCOMPLETE_RUN_STATUSES = {
    "in_progress",
    "queued",
    "waiting",
    "pending",
    "requested",
}


def run_preflight_ready(status: str | None) -> bool:
    """构建结束后才自动触发预检，避免对进行中的执行生成无效指标结论。"""
    normalized = str(status or "").strip().lower()
    return bool(normalized) and normalized not in _INCOMPLETE_RUN_STATUSES


async def repair_run_durations(
    db: AsyncSession,
    *,
    workflow_id: int | None = None,
    days: int = 90,
    limit: int = 200,
    only_inconsistent: bool = False,
) -> dict[str, int | str | None]:
    """按 GitHub 的 completed_at 重新计算历史构建耗时，修正 updated_at 口径问题。"""
    from infrastructure.core.github_credentials import global_github_configured

    if not global_github_configured():
        return {
            "repaired": 0,
            "failed": 0,
            "skipped": 0,
            "candidates": 0,
            "error": "未配置 GitHub 凭证",
        }
    since = datetime.now(UTC) - timedelta(days=days)
    stmt = select(ReleaseBuildRun).where(
        ReleaseBuildRun.created_at_remote >= since,
        ReleaseBuildRun.completed_at_remote.is_not(None),
    )
    if workflow_id is not None:
        stmt = stmt.where(ReleaseBuildRun.workflow_id == workflow_id)
    runs = list((await db.execute(
        stmt.order_by(ReleaseBuildRun.created_at_remote.desc()).limit(limit)
    )).scalars().all())
    clients: dict[tuple[str, str], GitHubClient] = {}
    repaired = 0
    failed = 0
    skipped = 0
    try:
        for run in runs:
            raw_wait = float(run.wait_duration or 0)
            raw_exec = float(run.exec_duration or 0)
            raw_wall = float(run.wall_duration or 0)
            if (
                only_inconsistent
                and raw_wall > 0
                and abs(raw_wall - (raw_wait + raw_exec)) <= 2
            ):
                skipped += 1
                continue
            workflow = await db.get(ReleaseWorkflow, run.workflow_id)
            if not workflow or not workflow.repo_owner or not workflow.repo_name:
                skipped += 1
                continue
            key = (workflow.repo_owner, workflow.repo_name)
            client = clients.get(key)
            if client is None:
                client = GitHubClient(owner=key[0], repo=key[1])
                clients[key] = client
            try:
                detail = await client.get_workflow_run(run.github_run_id)
            except Exception as exc:  # noqa: BLE001
                logger.debug("Repair run duration fetch failed for %s: %s", run.id, exc)
                detail = None
            if not detail:
                failed += 1
                continue
            created = detail.get("created_at", "")
            started = detail.get("run_started_at") or created
            completed = detail.get("completed_at") or detail.get("updated_at", "")
            run.created_at_remote = _to_dt(created)
            run.started_at_remote = _to_dt(started)
            run.completed_at_remote = _to_dt(completed)
            run.wait_duration = calc_duration(created, started)
            run.exec_duration = calc_duration(started, completed)
            run.wall_duration = calc_duration(created, completed)
            repaired += 1
        await db.commit()
    finally:
        for client in clients.values():
            await client.close()
    result = {
        "repaired": repaired,
        "failed": failed,
        "skipped": skipped,
        "candidates": len(runs),
        "error": None,
        "finished_at": datetime.now(UTC).isoformat(),
        "workflow_id": workflow_id,
    }
    try:
        from release_management.release_config_store import save_last_repair_result

        await save_last_repair_result(db, result)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Save last duration repair result failed: %s", exc)
    return result


FAILED_RUN_STATUSES = {"failure", "timed_out", "startup_failure"}


def is_failed_run_status(status: str | None) -> bool:
    """判断构建状态是否属于需要自动溯源的失败类。"""
    return str(status or "").lower() in FAILED_RUN_STATUSES


def select_dependency_files(paths: list[str], limit: int = 20) -> list[str]:
    """从仓库文件树中挑选与三方依赖相关的文件，根目录优先。"""
    selected: list[str] = []
    for path in paths:
        basename = path.rsplit("/", 1)[-1]
        if (
            (basename.startswith("requirements") and basename.endswith(".txt"))
            or (basename.startswith("constraints") and basename.endswith(".txt"))
            or basename in ("pyproject.toml", "uv.lock", "poetry.lock", "requirements.lock")
            or basename.endswith(".lock")
            or basename.startswith("Dockerfile")
            or basename == "build.sh"
        ):
            selected.append(path)
    selected.sort(key=lambda p: (p.count("/"), p))
    return selected[:limit]


class ReleaseWorkflowCollector:
    """发布件工作流采集器"""

    def __init__(self, db: AsyncSession, github_client: GitHubClient):
        self.db = db
        self.github = github_client

    async def discover_workflows(self, owner: str, repo: str) -> list[dict[str, Any]]:
        """列出仓库所有 workflow"""
        try:
            workflows = await self.github.list_workflows(owner, repo, per_page=100)
        except Exception as e:
            logger.error(f"Failed to discover workflows for {owner}/{repo}: {e}")
            workflows = {"workflows": []}
        return workflows.get("workflows", [])

    async def register_workflows(
        self, owner: str, repo: str, workflows: list[dict[str, Any]]
    ) -> int:
        """将 workflow 注册到数据库"""
        registered = 0
        for wf in workflows:
            existing = (
                await self.db.execute(
                    select(ReleaseWorkflow).where(
                        ReleaseWorkflow.repo_owner == owner,
                        ReleaseWorkflow.repo_name == repo,
                        ReleaseWorkflow.workflow_path == wf.get("path", ""),
                    )
                )
            ).scalar_one_or_none()

            if existing:
                existing.workflow_id = wf.get("id", 0)
                existing.workflow_name = wf.get("name", "")
                existing.updated_at = datetime.now(UTC)
            else:
                wf_type = self._detect_workflow_type(wf.get("name", ""))
                new_wf = ReleaseWorkflow(
                    repo_owner=owner,
                    repo_name=repo,
                    workflow_id=wf.get("id", 0),
                    workflow_name=wf.get("name", ""),
                    workflow_path=wf.get("path", ""),
                    workflow_type=wf_type,
                )
                self.db.add(new_wf)
                registered += 1

        await self.db.commit()
        return registered

    async def sync_workflow_runs(
        self, workflow_config: ReleaseWorkflow, api_task_id: int,
        days_back: int = 30, max_runs: int = 100,
        sync_mode: str = "incremental", since_date: str | None = None,
        until_date: str | None = None
    ) -> int:
        """同步指定 workflow 的构建记录到数据库

        sync_mode: 'full' | 'incremental' | 'range'
        since_date: YYYY-MM-DD (for incremental: start from this date; for range: start)
        until_date: YYYY-MM-DD (for range only: end date)

        Args:
            api_task_id: API 层创建的 ReleaseAnalysisTask 的 ID，用于更新进度
        Returns:
            新采集的记录数量
        """

        collected = 0
        new_runs_for_tp: list[tuple[int, list[dict]]] = []

        # Determine sync window based on mode
        since_dt: datetime | None = None
        if sync_mode == 'full':
            since_str: str | None = None  # no date filter — full sync
        elif sync_mode == 'range' and since_date:
            since_str = since_date
        elif sync_mode == 'incremental' and since_date:
            since_str = since_date
        else:
            # Fallback: incremental from last_sync_at
            since_dt = workflow_config.last_sync_at
            if since_dt:
                since_str = since_dt.strftime('%Y-%m-%d')
            else:
                since_str = (datetime.now(UTC) - timedelta(days=days_back)).strftime('%Y-%m-%d')

        try:
            # Build GitHub API time filter: >=start,<=end
            if sync_mode == 'range' and until_date:
                created_filter = f">={since_str},<={until_date}" if since_str else f"<={until_date}"
            elif since_str:
                created_filter = f">={since_str}"
            else:
                created_filter = None  # full sync, no time filter
            runs = await self.github.get_workflow_runs(
                workflow_id_or_name=str(workflow_config.workflow_id),
                per_page=max_runs,
                created=created_filter,
            )

            # Filter out runs already synced (incremental)
            if since_dt:
                # Ensure since_dt is timezone-aware for comparison
                if since_dt.tzinfo is None:
                    since_dt = since_dt.replace(tzinfo=UTC)
                filtered_runs = []
                for run in runs:
                    run_created = _to_dt(run.get("created_at", ""))
                    if run_created and run_created > since_dt:
                        filtered_runs.append(run)
                    elif not filtered_runs:
                        # Always keep the newest run if nothing is truly new
                        filtered_runs.append(run)
                runs = filtered_runs

            total_runs = max(len(runs), 1)
            for idx, run in enumerate(runs):
                # Check cancelled
                if self._is_task_cancelled(api_task_id):
                    logger.info(f"Sync task {api_task_id} cancelled during run loop")
                    break

                try:
                    existing = (
                        await self.db.execute(
                            select(ReleaseBuildRun).where(
                                ReleaseBuildRun.workflow_id == workflow_config.id,
                                ReleaseBuildRun.github_run_id == run["id"],
                            )
                        )
                    ).scalar_one_or_none()

                    jobs = await self.github.get_job_list(run["id"])

                    run_record_id = None
                    if existing:
                        from sqlalchemy import delete as sa_delete
                        await self.db.execute(
                            sa_delete(ReleaseBuildGroup).where(ReleaseBuildGroup.run_id == existing.id)
                        )
                        await self._update_run_record(existing, workflow_config, run, jobs)
                        run_record_id = existing.id
                        # 已存在的 run 也重新检测，便于补齐历史缺失的三方件数据
                        new_runs_for_tp.append((run_record_id, jobs))
                        collected += 1
                        self._update_api_task(api_task_id, idx + 1, total_runs, f"已更新 {collected} 条记录...")
                    else:
                        run_record_id = await self._persist_run_data(workflow_config, run, jobs)
                        new_runs_for_tp.append((run_record_id, jobs))
                        collected += 1
                        self._update_api_task(api_task_id, idx + 1, total_runs, f"已采集 {collected} 条新记录...")

                    # Flush progress immediately so poll sees it
                    await self.db.flush()
                    await self.db.commit()
                except Exception as e:
                    logger.error(f"Error processing run {run.get('id')}: {e}")
                    try:
                        await self.db.rollback()
                    except Exception:
                        pass
                    continue

            # Update last_sync_at before returning (so next sync is incremental)
            if not self._is_task_cancelled(api_task_id):
                workflow_config.last_sync_at = datetime.now(UTC)
                try:
                    await self.db.commit()
                except Exception:
                    pass

            # Fire-and-forget third-party detection (don't block sync response)
            if new_runs_for_tp:
                latest_run_id, latest_jobs = new_runs_for_tp[0]
                asyncio.create_task(self._detect_third_party_bg(latest_run_id, latest_jobs))

            return collected

        except GitHubAuthenticationError:
            await self._mark_api_task_failed(api_task_id, "GitHub authentication failed")
            raise
        except Exception as e:
            logger.error(f"Sync failed for workflow {workflow_config.id}: {e}")
            await self._mark_api_task_failed(api_task_id, str(e))
            raise

    def _is_task_cancelled(self, task_id: int) -> bool:
        """检查任务是否已被取消"""
        try:
            result = self.db.execute(
                select(ReleaseAnalysisTask.status).where(ReleaseAnalysisTask.id == task_id)
            )
            status = result.scalar_one_or_none()
            return status == "cancelled"
        except Exception:
            return False

    def _update_api_task(self, task_id: int, processed: int, total: int, message: str):
        """使用 flush 更新 API 层任务进度（不 commit，由调用方统一 commit）"""
        from sqlalchemy import update as sa_update
        progress = int(processed / max(total, 1) * 100)
        try:
            self.db.execute(
                sa_update(ReleaseAnalysisTask)
                .where(ReleaseAnalysisTask.id == task_id)
                .values(
                    processed_items=processed,
                    progress=progress,
                    progress_message=message,
                )
            )
            self.db.flush()
        except Exception as e:
            logger.warning(f"Failed to update api task {task_id}: {e}")

    async def _mark_api_task_failed(self, task_id: int, error: str):
        """标记 API 层任务为失败"""
        from sqlalchemy import update as sa_update
        try:
            self.db.execute(
                sa_update(ReleaseAnalysisTask)
                .where(ReleaseAnalysisTask.id == task_id)
                .values(
                    status="failed",
                    error_message=error,
                    progress_message=f"同步失败: {error[:200]}",
                    completed_at=datetime.now(UTC),
                )
            )
            await self.db.commit()
        except Exception as e:
            logger.warning(f"Failed to mark api task {task_id} as failed: {e}")

    async def _update_run_record(
        self, run_record: ReleaseBuildRun, workflow_config: ReleaseWorkflow, run: dict[str, Any], jobs: list[dict]
    ):
        """更新已有的 run 记录"""
        created = run.get("created_at", "")
        started = run.get("run_started_at", created) or created
        completed = run.get("completed_at") or run.get("updated_at", "")

        run_record.run_attempt = int(run.get("run_attempt") or 1)
        run_record.status = run.get("conclusion") or run.get("status") or ""
        run_record.event = run.get("event") or ""
        run_record.display_title = (
            run.get("display_title") or run.get("name") or ""
        )[:500]
        run_record.branch = run.get("head_branch") or run.get("head_tag") or ""
        run_record.commit_sha = run.get("head_sha") or ""
        run_record.created_at_remote = _to_dt(created)
        run_record.started_at_remote = _to_dt(started)
        run_record.completed_at_remote = _to_dt(completed)
        run_record.wait_duration = calc_duration(created, started)
        run_record.exec_duration = calc_duration(started, completed)
        run_record.wall_duration = calc_duration(created, completed)
        run_record.num_jobs = len(jobs)
        run_record.conclusion_summary = json.dumps(self._build_conclusion_summary(jobs))

        await self.db.flush()

        for job in jobs:
            parsed = JobNameParser.parse(
                job.get("name") or "", workflow_config.workflow_type
            )
            job_duration = calc_duration(
                job.get("started_at"), job.get("completed_at")
            )

            steps_data = []
            for step in job.get("steps", []):
                step_dur = calc_duration(step.get("started_at"), step.get("completed_at"))
                steps_data.append({
                    "name": step.get("name") or "",
                    "number": step.get("number", 0),
                    "status": step.get("conclusion") or step.get("status") or "",
                    "duration": step_dur,
                })

            group = ReleaseBuildGroup(
                run_id=run_record.id,
                group_name=parsed["group_key"],
                target=parsed.get("target", ""),
                os_name=parsed.get("os_name", ""),
                phase=parsed.get("phase", ""),
                status=job.get("conclusion") or job.get("status") or "",
                total_duration=job_duration,
                runner_name=job.get("runner_name") or "",
                architecture=parsed.get("architecture", ""),
                sub_job_name=parsed.get("sub_name", ""),
                steps_json=json.dumps(steps_data),
            )
            self.db.add(group)

    async def _persist_run_data(
        self, workflow_config: ReleaseWorkflow, run: dict[str, Any], jobs: list[dict]
    ) -> int:
        """持久化单次运行的数据，返回 run_record.id"""
        created = run.get("created_at", "")
        started = run.get("run_started_at", created) or created
        completed = run.get("completed_at") or run.get("updated_at", "")

        run_record = ReleaseBuildRun(
            workflow_id=workflow_config.id,
            github_run_id=run["id"],
            run_attempt=int(run.get("run_attempt") or 1),
            status=run.get("conclusion") or run.get("status") or "",
            event=run.get("event") or "",
            display_title=(run.get("display_title") or run.get("name") or "")[:500],
            branch=run.get("head_branch") or run.get("head_tag") or "",
            commit_sha=run.get("head_sha") or "",
            created_at_remote=_to_dt(created),
            started_at_remote=_to_dt(started),
            completed_at_remote=_to_dt(completed),
            wait_duration=calc_duration(created, started),
            exec_duration=calc_duration(started, completed),
            wall_duration=calc_duration(created, completed),
            num_jobs=len(jobs),
            conclusion_summary=json.dumps(self._build_conclusion_summary(jobs)),
        )
        self.db.add(run_record)
        await self.db.flush()

        for job in jobs:
            parsed = JobNameParser.parse(
                job.get("name") or "", workflow_config.workflow_type
            )
            job_duration = calc_duration(
                job.get("started_at"), job.get("completed_at")
            )

            steps_data = []
            for step in job.get("steps", []):
                step_dur = calc_duration(step.get("started_at"), step.get("completed_at"))
                steps_data.append({
                    "name": step.get("name") or "",
                    "number": step.get("number", 0),
                    "status": step.get("conclusion") or step.get("status") or "",
                    "duration": step_dur,
                })

            group = ReleaseBuildGroup(
                run_id=run_record.id,
                group_name=parsed["group_key"],
                target=parsed.get("target", ""),
                os_name=parsed.get("os_name", ""),
                phase=parsed.get("phase", ""),
                status=job.get("conclusion") or job.get("status") or "",
                total_duration=job_duration,
                runner_name=job.get("runner_name") or "",
                architecture=parsed.get("architecture", ""),
                sub_job_name=parsed.get("sub_name", ""),
                steps_json=json.dumps(steps_data),
            )
            self.db.add(group)

        return run_record.id

    async def _detect_third_party(self, run_record_id: int, jobs: list[dict]) -> int:
        """从多个 build/install 相关 Job 日志合并检测三方件版本。

        除日志外，还会拉取该 commit 下的 requirements/pyproject/Dockerfile，
        补充声明与约束信息（P0 多源采集）。
        """
        detected: list[dict] = []
        job_names: list[str] = []
        if jobs:
            keywords = ["build", "install", "compile", "dependency", "wheel", "package"]
            scored_jobs: list[tuple[int, dict]] = []
            for job in jobs:
                name_lower = (job.get("name") or "").lower()
                score = sum(1 for kw in keywords if kw in name_lower)
                if score > 0:
                    scored_jobs.append((score, job))
            scored_jobs.sort(key=lambda x: -x[0])

            # 合并前若干个相关 Job，避免只采到单架构/单阶段的信息
            targets = [job for _, job in scored_jobs[:3]] or jobs[:1]
            log_contents: list[str] = []
            for job in targets:
                job_id = job.get("id")
                if not job_id:
                    continue
                try:
                    log_content = await self.github.get_job_logs(job_id)
                    if log_content:
                        log_contents.append(log_content)
                        job_names.append(job.get("name") or str(job_id))
                except Exception as e:
                    logger.warning(
                        f"Failed to fetch third-party log from job {job.get('name')}: {e}"
                    )

            if log_contents:
                image_size = parse_image_size_bytes(log_contents)
                if image_size:
                    run = await self.db.get(ReleaseBuildRun, run_record_id)
                    if run is not None and not run.image_size_bytes:
                        run.image_size_bytes = image_size
                        await self.db.commit()
                tp_service = ThirdPartyService(self.db)
                try:
                    detected = await tp_service.detect_from_logs_batch(
                        run_record_id, log_contents
                    )
                except Exception as e:
                    logger.warning(f"Failed to detect third-party logs for run {run_record_id}: {e}")
                try:
                    await RuntimeSignalService(self.db).detect(run_record_id, log_contents)
                except Exception as e:
                    logger.warning(
                        f"Failed to detect runtime signals for run {run_record_id}: {e}"
                    )

        repo_files = await self._collect_repository_files(run_record_id)
        repo_items: list[dict] = []
        if repo_files:
            try:
                repo_items = await ThirdPartyService(self.db).detect_from_repository(
                    run_record_id, repo_files
                )
            except Exception as e:
                logger.warning(
                    f"Failed to detect third-party repository files for run {run_record_id}: {e}"
                )

        await self._store_phase_snapshots(
            run_record_id, repo_items, detected, repo_files
        )

        total = len(detected) + len(repo_items)
        if total:
            logger.info(
                f"Detected {total} third-party components from run {run_record_id} "
                f"jobs {job_names} files {list(repo_files)}"
            )
        return total

    async def _store_phase_snapshots(
        self,
        run_record_id: int,
        repo_items: list[dict],
        log_items: list[dict],
        repo_files: dict[str, str] | None = None,
    ) -> None:
        """将多来源条目写入 declared / resolved / observed 三阶段快照。"""
        run = await self.db.get(ReleaseBuildRun, run_record_id)
        if not run or not run.commit_sha:
            return

        lockfile_items = [
            item for item in repo_items
            if item.get("source_type") == "lockfile"
        ]
        declared_items = [
            item for item in repo_items
            if item.get("source_type") != "lockfile"
        ]
        if not declared_items:
            declared_items = repo_items

        phases: list[tuple[str, list[dict]]] = [
            (PHASE_DECLARED, declared_items),
            (PHASE_RESOLVED, lockfile_items),
            (PHASE_OBSERVED, log_items),
        ]

        builder = SnapshotBuilder(self.db)
        stored = 0
        dependency_edges = parse_repository_dependency_edges(repo_files or {})
        python_constraints = extract_python_version_constraints(repo_files or {})
        try:
            for phase, items in phases:
                if not items:
                    continue
                result = build_snapshot(
                    phase,
                    run.commit_sha,
                    items,
                    env_context=(
                        {"python_constraints": python_constraints}
                        if python_constraints and phase == PHASE_DECLARED
                        else None
                    ),
                )
                await builder.store(
                    workflow_id=run.workflow_id,
                    run_id=run.id,
                    github_run_id=run.github_run_id,
                    commit_sha=run.commit_sha,
                    branch=run.branch,
                    result=result,
                    edges=dependency_edges if phase == PHASE_RESOLVED else None,
                )
                stored += 1
            if stored:
                await self.db.commit()
        except Exception as e:
            logger.warning(
                f"Failed to store phase snapshots for run {run_record_id}: {e}"
            )
            try:
                await self.db.rollback()
            except Exception:
                pass

    async def _collect_repository_files(self, run_record_id: int) -> dict[str, str]:
        """拉取该 commit 下与三方件相关的仓库文件内容。"""
        run = await self.db.get(ReleaseBuildRun, run_record_id)
        if not run or not run.commit_sha:
            return {}
        try:
            paths = await self.github.list_repository_tree(run.commit_sha)
        except Exception as e:
            logger.warning(f"Failed to list repository tree for run {run_record_id}: {e}")
            return {}

        # 根目录优先，限制数量控制 API 调用
        selected = select_dependency_files(paths)

        files: dict[str, str] = {}
        for path in selected:
            try:
                files[path] = await self.github.get_repository_file_content(
                    path, run.commit_sha
                )
            except Exception as e:
                logger.debug(f"Skip repository file {path}: {e}")
        return files

    async def _detect_third_party_bg(self, run_record_id: int, jobs: list[dict]):
        """后台执行三方件检测，不阻塞主流程。

        使用独立 Session，避免与主请求共享 AsyncSession 造成并发事务风险。
        """
        from infrastructure.db.base import SessionLocal

        try:
            async with SessionLocal() as db:
                collector = ReleaseWorkflowCollector(db, self.github)
                await collector._detect_third_party(run_record_id, jobs)
                await collector._auto_attribute_if_failed(run_record_id)
                await collector._auto_promote_baselines_if_green(run_record_id)
                await collector._auto_preflight_if_ready(run_record_id)
                await collector._auto_resolve_dependency_tree(run_record_id)
        except Exception as e:
            logger.warning(f"Background third-party detection failed: {e}")

    async def _auto_resolve_dependency_tree(
        self, run_record_id: int
    ) -> dict[str, Any] | None:
        """构建结束后自动用 lock 快照或已持久化的回退图生成依赖树。"""
        from release_management.dependency_tree_service import DependencyTreeService

        run = await self.db.get(ReleaseBuildRun, run_record_id)
        if not run or not run.commit_sha or not run_preflight_ready(run.status):
            return None
        try:
            result = await DependencyTreeService(self.db).resolve_tree(
                run.id, cache_only=True
            )
            if result:
                logger.info(
                    "Auto-resolved lock dependency tree for run %s: %s nodes",
                    run.id,
                    result.get("node_count"),
                )
            return result
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Auto resolve dependency tree failed for run %s: %s",
                run.id,
                exc,
            )
            return None

    async def _auto_promote_baselines_if_green(self, run_record_id: int) -> None:
        """绿色构建后，把持续稳定的软基线自动晋级为硬基线。"""
        run = await self.db.get(ReleaseBuildRun, run_record_id)
        if not run or str(run.status or "").lower() != "success":
            return
        from release_management.third_party_service import ThirdPartyService

        try:
            promoted = await ThirdPartyService(self.db).auto_promote_stable_baselines(
                run.workflow_id
            )
            if promoted:
                logger.info(
                    "Auto-promoted %s baselines for workflow %s",
                    len(promoted),
                    run.workflow_id,
                )
        except Exception as e:
            logger.warning(
                f"Auto promote baselines failed for run {run_record_id}: {e}"
            )

    async def _auto_attribute_if_failed(self, run_record_id: int) -> None:
        """构建失败时自动生成溯源结论；外部依赖异常不影响主流程。"""
        run = await self.db.get(ReleaseBuildRun, run_record_id)
        if not run or not is_failed_run_status(run.status):
            return
        from infrastructure.core.github_credentials import global_github_configured
        from release_management.attribution_service import AttributionService

        try:
            records = await AttributionService(self.db).recompute(
                run_record_id, include_github=global_github_configured()
            )
            await self._publish_attribution_events(run, records or [])
        except Exception as e:
            logger.warning(
                f"Auto attribution failed for run {run_record_id}: {e}"
            )

    async def _auto_preflight_if_ready(
        self, run_record_id: int, *, force: bool = False
    ) -> dict[str, Any] | None:
        """构建完成后自动生成预检结论，并投递门禁决策与通知事件。"""
        from sqlalchemy import select as sa_select

        from infrastructure.persistence.models import (
            ReleasePreflightResult,
            ReleaseWorkflow,
        )
        from release_management.gate_apply import evaluate_gate
        from release_management.gate_store import GateStore
        from release_management.preflight_service import PreflightService
        from release_management.release_exemption_store import active_exemptions
        from release_management.release_notification_service import (
            event_severity,
            publish_event,
        )
        from release_management.webhook_service import (
            apply_active_exemptions,
            apply_branch_block_policy,
            build_detail_url,
        )

        run = await self.db.get(ReleaseBuildRun, run_record_id)
        if not run or not run.commit_sha or not run_preflight_ready(run.status):
            return None
        if not force:
            existing = (await self.db.execute(
                sa_select(ReleasePreflightResult.created_at)
                .where(ReleasePreflightResult.run_id == run.id)
                .order_by(ReleasePreflightResult.created_at.desc())
                .limit(1)
            )).scalars().first()
            if existing is not None:
                completed = run.completed_at_remote
                if completed is None:
                    return None
                existing_aware = (
                    existing.replace(tzinfo=UTC)
                    if existing.tzinfo is None else existing
                )
                completed_aware = (
                    completed.replace(tzinfo=UTC)
                    if completed.tzinfo is None else completed
                )
                if existing_aware >= completed_aware:
                    return None

        try:
            result = await PreflightService(self.db).preflight_by_run(
                run.id, created_by="auto:run-completed"
            )
            if not result:
                return None
        except Exception as exc:  # noqa: BLE001
            logger.warning("Auto preflight failed for run %s: %s", run.id, exc)
            return None

        gate: dict[str, Any] | None = None
        try:
            evaluated = await evaluate_gate(self.db, int(result["id"]), labels=[])
            if evaluated:
                decision = apply_branch_block_policy(
                    evaluated["decision"], run.branch
                )
                exemptions = await active_exemptions(
                    self.db,
                    workflow_id=run.workflow_id,
                    commit_sha=run.commit_sha,
                    pr_number=None,
                )
                decision = apply_active_exemptions(decision, exemptions)
                gate = decision
                record = await GateStore(self.db).save_decision(
                    preflight=result,
                    decision=decision,
                    details={
                        "config": evaluated.get("config"),
                        "labels": [],
                        "auto": True,
                        "blocked_findings": decision.get("blocked_findings"),
                        "downgraded_findings": decision.get("downgraded_findings"),
                    },
                )
                if decision.get("decision") not in (None, "skipped"):
                    try:
                        from infrastructure.clients.github_api import (
                            GitHubAPIService,
                        )
                        from infrastructure.core.github_credentials import (
                            global_github_configured,
                        )
                        from release_management.gate_apply import (
                            CONCLUSION_MAP,
                            build_summary,
                        )

                        if global_github_configured():
                            client = GitHubAPIService()
                            check = await client.create_check_run(
                                run.commit_sha,
                                CONCLUSION_MAP.get(decision["decision"], "neutral"),
                                f"构建预检：{decision['decision']}",
                                build_summary(decision, result),
                                details_url=build_detail_url(run.id),
                                name="release-build-preflight",
                            )
                            if check and check.get("id") is not None:
                                await GateStore(self.db).update_writeback(
                                    record["id"], check_run_id=check.get("id")
                                )
                    except Exception as exc:  # noqa: BLE001
                        logger.warning(
                            "Auto preflight check writeback failed for run %s: %s",
                            run.id,
                            exc,
                        )
        except Exception as exc:  # noqa: BLE001
            logger.warning("Auto gate evaluation failed for run %s: %s", run.id, exc)

        summary = result.get("summary") or {}
        severity = event_severity(
            summary.get("status"), (gate or {}).get("decision")
        )
        if severity is None:
            return result

        workflow = await self.db.get(ReleaseWorkflow, run.workflow_id)
        workflow_name = (
            workflow.workflow_name if workflow else f"workflow-{run.workflow_id}"
        )
        findings = [
            {
                "component": finding.get("left_component")
                or finding.get("right_component"),
                "status": finding.get("status"),
                "severity": finding.get("severity"),
                "message": finding.get("message"),
            }
            for finding in (result.get("findings") or [])
            if finding.get("status") != "pass"
        ]
        try:
            await publish_event(
                self.db,
                event_type="release_preflight",
                severity=severity,
                title=(
                    f"构建预检 {summary.get('status', 'unknown')}"
                    f" · {workflow_name} #{run.github_run_id}"
                ),
                summary=(
                    f"构建 #{run.github_run_id} 预检结论：{summary.get('status')}"
                    f"（block={summary.get('block_count', 0)}, "
                    f"warn={summary.get('warn_count', 0)}, "
                    f"info={summary.get('info_count', 0)}）"
                ),
                payload={
                    "workflow_id": run.workflow_id,
                    "workflow_name": workflow_name,
                    "run_id": run.id,
                    "github_run_id": run.github_run_id,
                    "commit_sha": run.commit_sha,
                    "branch": run.branch,
                    "status": summary.get("status"),
                    "gate_decision": (gate or {}).get("decision"),
                    "findings": findings,
                    "details_url": build_detail_url(run.id),
                },
                dedupe_key=(
                    f"release-run-preflight:{run.workflow_id}:"
                    f"{run.commit_sha}:{run.id}"
                ),
                deliver=True,
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Auto preflight notification failed for run %s: %s", run.id, exc
            )
        return result

    async def _publish_attribution_events(self, run, records: list[dict]) -> None:
        """将高置信度溯源结论投递到通知中心。"""
        from release_management.release_notification_service import (
            attribution_severity,
            publish_event,
        )

        for record in records:
            severity = attribution_severity(record.get("verdict"))
            if severity is None:
                continue
            component = record.get("component_name") or "unknown"
            try:
                await publish_event(
                    self.db,
                    event_type="release_attribution",
                    severity=severity,
                    title=(
                        f"构建溯源 [{record.get('verdict')}]"
                        f" · {record.get('component_name') or '未定位组件'}"
                    ),
                    summary=record.get("verdict_reason"),
                    payload={
                        "run_id": run.id,
                        "workflow_id": run.workflow_id,
                        "commit_sha": run.commit_sha,
                        "attribution_id": record.get("id"),
                        "component_name": record.get("component_name"),
                        "verdict": record.get("verdict"),
                        "confidence": record.get("confidence"),
                        "authors": record.get("authors") or [],
                        "candidate_prs": record.get("candidate_prs") or [],
                    },
                    dedupe_key=(
                        f"release-attribution:{run.id}:{component}:"
                        f"{record.get('verdict')}"
                    ),
                    merge_window_minutes=10,
                    deliver=True,
                )
            except Exception as e:
                logger.warning(f"Publish attribution event failed: {e}")

    @staticmethod
    def _build_conclusion_summary(jobs: list[dict]) -> dict:
        summary = {"total": len(jobs), "success": 0, "failure": 0, "skipped": 0, "other": 0}
        for job in jobs:
            c = (job.get("conclusion") or job.get("status") or "other").lower()
            if c == "success":
                summary["success"] += 1
            elif c == "failure":
                summary["failure"] += 1
            elif c == "skipped":
                summary["skipped"] += 1
            else:
                summary["other"] += 1
        return summary

    @staticmethod
    def _detect_workflow_type(name: str) -> str:
        name_lower = name.lower()
        if "nightly" in name_lower and "base" in name_lower:
            return "nightly_with_base"
        if "image" in name_lower and ("build" in name_lower or "push" in name_lower):
            return "image_build"
        if "nightly" in name_lower and "image" in name_lower:
            return "nightly_with_base"
        return "image_build"


def _to_dt(s: str) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except Exception:
        return None
