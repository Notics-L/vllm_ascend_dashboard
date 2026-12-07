"""Submit a rerun in the original GitHub workflow and resume collection of the Daily tree."""
import logging

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from daily_pipeline.collection_source import aggregate_result, execution_result
from daily_pipeline.github_links import github_run_url
from infrastructure.clients.daily_pipeline_collection import (
    CollectionSourceError,
    DailyCollectionClient,
)
from infrastructure.clients.daily_pipeline_scheduler import SchedulerUpdateError, start_collection
from infrastructure.core.github_credentials import daily_github_credential
from infrastructure.persistence.daily_pipeline_collection import DailyCollectionRepository
from infrastructure.persistence.daily_pipeline_settings import read_settings
from infrastructure.persistence.models import DailyPipelineCollectionRun as Run

logger = logging.getLogger(__name__)


def workflow_runs(tree):
    root, nodes, history = tree["run"], tree["nodes"], tree["history"]
    repository = root.repository or (history.repository if history else None)
    pending = root.pending_reruns or {}
    main_jobs = [node for node in nodes if node.parent_id is None and node.node_type != "workflow_run"]
    # The persisted root result includes Nightly failures. Inspect the main Run's own jobs.
    main_results = {job.result for job in main_jobs}
    main_result = aggregate_result(main_results) if main_results else (root.result if not nodes else None)
    main_ready = not main_results.intersection({"queued", "running"})
    targets = [(root.run_id, root.workflow, main_result, main_ready)]
    targets.extend(
        (node.source_id, node.name, node.result, True)
        for node in nodes if node.node_type == "workflow_run"
    )
    return [
        {"runId": str(run_id), "workflow": workflow, "githubUrl": github_run_url(repository, run_id),
         "result": result, "canRerun": ready and result == "failure" and bool(repository) and str(run_id) not in pending,
         "rerunPending": str(run_id) in pending}
        for run_id, workflow, result, ready in targets
    ]


async def rerun_failed_workflow(db: AsyncSession, run_id: int, source_run_id: int):
    collection = DailyCollectionRepository(db)
    async with collection.collection_lease(run_id) as acquired:
        if not acquired:
            raise ValueError("流水线正在采集，请稍后重试")
        tree = await collection.get_tree(run_id)
        if tree is None:
            raise LookupError("采集记录不存在")
        target = next((row for row in workflow_runs(tree) if row["runId"] == str(source_run_id)), None)
        if target is None:
            raise LookupError("该 Workflow Run 不属于本次采集")
        if target["rerunPending"]:
            raise ValueError("该流水线已有重跑任务，请等待采集完成")
        if not target["canRerun"]:
            raise ValueError("该流水线当前没有可重跑的失败任务")
        root = tree["run"]
        repository = root.repository or tree["history"].repository
        await submit_rerun(db, root, repository, source_run_id)
    return await queue_rerun_collection(run_id)


async def submit_rerun(db: AsyncSession, run: Run, repository: str, source_run_id: int, *, job_id: int | None = None):
    """Called with the root's collection lease held, including across the commit."""
    run_id = run.run_id
    pending = dict(run.pending_reruns or {})
    if str(source_run_id) in pending:
        raise ValueError("该流水线已有重跑任务，请等待采集完成")
    credential = daily_github_credential(await read_settings(db, "github_token"))
    if not credential:
        raise ValueError("请先配置 Daily GitHub Token")
    await db.rollback()

    async with DailyCollectionClient(repository, credential) as client:
        remote_run = await client.run(source_run_id)
        if remote_run.get("status") != "completed":
            raise ValueError("该流水线仍在执行，请等待完成后重跑")
        attempt = remote_run.get("run_attempt")
        if not isinstance(attempt, int) or attempt < 1:
            raise CollectionSourceError("GitHub 未返回有效的执行次数")
        if job_id is None:
            if execution_result(remote_run) != "failure":
                raise ValueError("GitHub 上该流水线当前没有失败结果，请重新采集")
            await client.rerun_failed_jobs(source_run_id)
        else:
            jobs = await client.latest_jobs(source_run_id, attempt)
            if not any(job["id"] == job_id and execution_result(job) == "failure" for job in jobs):
                raise ValueError("GitHub 上的用例执行结果已更新，请先刷新采集记录")
            await client.rerun_job(job_id)

    pending[str(source_run_id)] = attempt + 1
    await db.execute(
        update(Run).where(Run.run_id == run_id, Run.deleted_at.is_(None))
        .values(pending_reruns=pending, finished_at=None),
    )
    await db.commit()
    logger.info("Daily rerun accepted run_id=%s source_run_id=%s job_id=%s", run_id, source_run_id, job_id)


async def queue_rerun_collection(run_id: int):
    try:
        await start_collection(run_id)
    except SchedulerUpdateError:
        logger.warning("Daily rerun collection registration failed run_id=%s", run_id)
        return {"collectionQueued": False}
    return {"collectionQueued": True}
