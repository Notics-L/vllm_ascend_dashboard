"""工作流 + 分支维度的提前预检（不依赖已完成的执行）。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleasePreflightResult,
    ReleaseSnapshot,
    ReleaseWorkflow,
)
from release_management.preflight_service import PreflightService


async def _observed_run(
    db: AsyncSession, workflow_id: int, commit_sha: str
) -> ReleaseBuildRun | None:
    return (await db.execute(
        select(ReleaseBuildRun)
        .where(
            ReleaseBuildRun.workflow_id == workflow_id,
            ReleaseBuildRun.commit_sha == commit_sha,
        )
        .order_by(ReleaseBuildRun.created_at_remote.desc())
        .limit(1)
    )).scalars().first()


def _run_summary(run: ReleaseBuildRun | None) -> dict[str, Any] | None:
    if not run:
        return None
    return {
        "id": run.id,
        "github_run_id": run.github_run_id,
        "status": run.status,
        "branch": run.branch,
        "commit_sha": (run.commit_sha or "")[:8],
        "created_at": (
            run.created_at_remote.isoformat() if run.created_at_remote else None
        ),
    }


async def list_workflow_branches(
    db: AsyncSession, workflow_id: int
) -> dict[str, Any]:
    """优先返回 GitHub 分支列表，网络不可用时降级为已同步执行的分支。"""
    from infrastructure.clients.github_client import GitHubClient
    from infrastructure.core.github_credentials import global_github_configured

    workflow = await db.get(ReleaseWorkflow, workflow_id)
    if not workflow:
        return {"branches": [], "source": "none", "error": "工作流不存在"}

    if global_github_configured():
        github = GitHubClient(owner=workflow.repo_owner, repo=workflow.repo_name)
        try:
            branches = await github.list_branches()
            if branches:
                return {"branches": branches, "source": "github", "error": None}
        finally:
            await github.close()

    rows = (await db.execute(
        select(ReleaseBuildRun.branch)
        .where(
            ReleaseBuildRun.workflow_id == workflow_id,
            ReleaseBuildRun.branch.is_not(None),
        )
        .order_by(ReleaseBuildRun.created_at_remote.desc())
        .limit(200)
    )).scalars().all()
    seen: set[str] = set()
    branches: list[dict[str, Any]] = []
    for name in rows:
        if not name or name in seen:
            continue
        seen.add(name)
        branches.append({"name": name, "sha": None})
    return {
        "branches": branches,
        "source": "observed",
        "error": None if branches else "GitHub 不可用且暂无已同步分支",
    }


def _observed_summary(run: ReleaseBuildRun | None) -> dict[str, Any] | None:
    if not run:
        return None
    summary = _run_summary(run)
    assert summary is not None
    summary.update({
        "commit_sha": run.commit_sha or "",
        "image_size_bytes": run.image_size_bytes,
        "wall_duration": run.wall_duration,
        "exec_duration": run.exec_duration,
    })
    return summary


async def branch_overview(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str,
) -> dict[str, Any]:
    """返回分支当前健康概览，不触发采集；用于进入页面即展示。"""
    from infrastructure.clients.github_client import GitHubClient
    from infrastructure.core.github_credentials import global_github_configured

    workflow = await db.get(ReleaseWorkflow, workflow_id)
    if not workflow:
        return {"error": "工作流不存在", "branch": branch}

    observed = (await db.execute(
        select(ReleaseBuildRun)
        .where(
            ReleaseBuildRun.workflow_id == workflow_id,
            ReleaseBuildRun.branch == branch,
        )
        .order_by(ReleaseBuildRun.created_at_remote.desc())
        .limit(1)
    )).scalars().first()

    result: dict[str, Any] = {
        "workflow_id": workflow_id,
        "workflow_name": workflow.workflow_name,
        "branch": branch,
        "head": None,
        "head_is_observed": False,
        "observed_run": _observed_summary(observed),
        "snapshots": 0,
        "preflight": None,
        "error": None,
    }

    head: dict[str, Any] | None = None
    if global_github_configured():
        github = GitHubClient(owner=workflow.repo_owner, repo=workflow.repo_name)
        try:
            head = await github.get_branch_head(branch)
        except Exception as exc:  # noqa: BLE001
            result["error"] = f"读取分支最新提交失败：{exc}"
        finally:
            await github.close()
    else:
        result["error"] = "未配置 GitHub 凭证，仅展示已观测层"

    if not head and observed and observed.commit_sha:
        head = {
            "sha": observed.commit_sha,
            "message": None,
            "date": (
                observed.created_at_remote.isoformat()
                if observed.created_at_remote else None
            ),
        }

    if not head or not head.get("sha"):
        return result

    sha = str(head["sha"])
    result["head"] = {
        "sha": sha,
        "short_sha": sha[:8],
        "message": head.get("message"),
        "date": head.get("date"),
    }

    observed_for_head = (await db.execute(
        select(ReleaseBuildRun.id).where(
            ReleaseBuildRun.workflow_id == workflow_id,
            ReleaseBuildRun.commit_sha == sha,
        ).limit(1)
    )).scalars().first()
    result["head_is_observed"] = observed_for_head is not None
    result["snapshots"] = len((await db.execute(
        select(ReleaseSnapshot.id).where(
            ReleaseSnapshot.workflow_id == workflow_id,
            ReleaseSnapshot.commit_sha == sha,
        )
    )).scalars().all())

    preflight = (await db.execute(
        select(ReleasePreflightResult)
        .where(
            ReleasePreflightResult.workflow_id == workflow_id,
            ReleasePreflightResult.commit_sha == sha,
        )
        .order_by(ReleasePreflightResult.created_at.desc())
        .limit(1)
    )).scalars().first()
    if preflight is not None:
        payload = PreflightService.to_dict(preflight)
        result["preflight"] = {
            "id": payload.get("id"),
            "commit_sha": sha[:8],
            "status": payload.get("status"),
            "summary": {
                "status": payload.get("status"),
                "block": payload.get("block_count"),
                "warn": payload.get("warn_count"),
                "info": payload.get("info_count"),
                "pass": payload.get("pass_count"),
            },
            "findings": payload.get("findings"),
            "created_at": payload.get("created_at"),
        }
    return result


async def branch_preflight(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str,
    refresh: bool = False,
    created_by: str | None = None,
) -> dict[str, Any]:
    """对分支最新提交执行提前预检，必要时采集该 commit 的依赖快照。"""
    from infrastructure.clients.github_client import GitHubClient
    from infrastructure.core.github_credentials import global_github_configured
    from release_management.webhook_service import collect_commit_snapshots

    workflow = await db.get(ReleaseWorkflow, workflow_id)
    if not workflow:
        return {"error": "工作流不存在", "branch": branch}

    result: dict[str, Any] = {
        "workflow_id": workflow_id,
        "workflow_name": workflow.workflow_name,
        "branch": branch,
        "head": None,
        "head_is_observed": False,
        "observed_run": None,
        "snapshots": 0,
        "collected": 0,
        "preflight": None,
        "error": None,
    }

    head: dict[str, Any] | None = None
    if global_github_configured():
        github = GitHubClient(owner=workflow.repo_owner, repo=workflow.repo_name)
        try:
            head = await github.get_branch_head(branch)
            sha = (head or {}).get("sha")
            if not sha:
                result["error"] = "无法获取分支最新提交（分支不存在或无权限）"
                return result

            observed = await _observed_run(db, workflow_id, sha)
            result["observed_run"] = _run_summary(observed)
            result["head_is_observed"] = observed is not None

            existing = (await db.execute(
                select(ReleaseSnapshot.id).where(
                    ReleaseSnapshot.workflow_id == workflow_id,
                    ReleaseSnapshot.commit_sha == sha,
                )
            )).scalars().all()

            if refresh or not existing:
                result["collected"] = await collect_commit_snapshots(
                    db,
                    github,
                    workflow_id=workflow_id,
                    commit_sha=sha,
                    branch=branch,
                    refresh=refresh,
                )
            result["snapshots"] = len((await db.execute(
                select(ReleaseSnapshot.id).where(
                    ReleaseSnapshot.workflow_id == workflow_id,
                    ReleaseSnapshot.commit_sha == sha,
                )
            )).scalars().all())
        finally:
            await github.close()
    else:
        result["error"] = "未配置 GitHub 凭证，无法读取分支最新提交"
        return result

    sha = head["sha"]
    result["head"] = {
        "sha": sha,
        "short_sha": sha[:8],
        "message": head.get("message"),
        "date": head.get("date"),
    }

    if result["snapshots"] == 0:
        result["error"] = "在该提交中未发现可识别的依赖声明或 lock 文件"
        return result

    preflight = await PreflightService(db).preflight_by_commit(
        workflow_id=workflow_id,
        commit_sha=sha,
        created_by=created_by or f"branch-preflight:{branch}",
    )
    if not preflight:
        result["error"] = "预检未生成结果"
        return result

    result["preflight"] = {
        "id": preflight.get("id"),
        "commit_sha": sha[:8],
        "status": preflight.get("status"),
        "summary": {
            "status": preflight.get("status"),
            "block": preflight.get("block_count"),
            "warn": preflight.get("warn_count"),
            "info": preflight.get("info_count"),
            "pass": preflight.get("pass_count"),
        },
        "findings": preflight.get("findings"),
        "created_at": preflight.get("created_at"),
    }
    return result
