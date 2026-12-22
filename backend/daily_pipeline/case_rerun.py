"""Rerun a test job classified as an environment failure in its original workflow."""
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from daily_pipeline.workflow_rerun import queue_rerun_collection, submit_rerun
from infrastructure.persistence.daily_pipeline_collection import DailyCollectionRepository
from infrastructure.persistence.daily_pipeline_tracking import ACTIVE
from infrastructure.persistence.models import DailyPipelineCollectionNode as Node
from infrastructure.persistence.models import DailyPipelineCollectionRun as Run
from infrastructure.persistence.models import DailyPipelineFailure as Failure


def can_rerun_case(failure: Failure, node: Node, run: Run) -> bool:
    return (
        failure.problem_category == "environment"
        and failure.processing_status in (*ACTIVE, "resolved")
        and failure.replaced_by_id is None
        and node.node_type == "test_job"
        and node.result == "failure"
        and node.is_current
        and bool(node.source_id and node.source_run_id and run.repository)
        and run.deleted_at is None
    )


async def rerun_daily_case(db: AsyncSession, failure_id: int):
    run_id = await db.scalar(
        select(Node.run_id).join(Failure, Failure.node_id == Node.id).where(Failure.id == failure_id),
    )
    if run_id is None:
        raise LookupError("失败记录不存在")
    await db.rollback()

    async with DailyCollectionRepository(db).collection_lease(run_id) as acquired:
        if not acquired:
            raise ValueError("流水线正在采集，请稍后重试")
        row = (await db.execute(
            select(Failure, Node, Run)
            .join(Node, Node.id == Failure.node_id)
            .join(Run, Run.run_id == Node.run_id)
            .where(Failure.id == failure_id),
        )).one_or_none()
        if row is None:
            raise LookupError("失败记录不存在")
        failure, node, run = row
        if not can_rerun_case(failure, node, run):
            raise ValueError("只能重跑已分类为环境问题的当前失败用例")
        repository, source_run_id, job_id = run.repository, node.source_run_id, node.source_id
        await submit_rerun(db, run, repository, source_run_id, job_id=job_id)
    return await queue_rerun_collection(run_id)
