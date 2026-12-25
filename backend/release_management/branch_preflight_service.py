"""工作流 + 分支维度的提前预检（不依赖已完成的执行）。"""
from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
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

logger = logging.getLogger(__name__)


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


def _commit_url(workflow: ReleaseWorkflow, sha: str | None) -> str | None:
    if not sha or not workflow.repo_owner or not workflow.repo_name:
        return None
    return (
        f"https://github.com/{workflow.repo_owner}/"
        f"{workflow.repo_name}/commit/{sha}"
    )


MAX_OPEN_PR_CANDIDATES = 10
MAX_MERGED_PR_CANDIDATES = 5
DEFAULT_MERGED_WINDOW_DAYS = 1


def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed


def _preflight_brief(preflight: dict[str, Any] | None) -> dict[str, Any] | None:
    if not preflight:
        return None
    findings = [
        {
            "left_component": finding.get("left_component"),
            "right_component": finding.get("right_component"),
            "severity": finding.get("severity"),
            "status": finding.get("status"),
            "message": finding.get("message"),
            "rule_name": finding.get("rule_name"),
            "confidence": finding.get("confidence"),
            "phases": finding.get("phases") or [],
            "evidence": finding.get("evidence") or {},
        }
        for finding in (preflight.get("findings") or [])
        if finding.get("status") != "pass"
    ]
    return {
        "id": preflight.get("id"),
        "status": preflight.get("status"),
        "summary": {
            "status": preflight.get("status"),
            "block": preflight.get("block_count"),
            "warn": preflight.get("warn_count"),
            "info": preflight.get("info_count"),
            "pass": preflight.get("pass_count"),
        },
        "findings": findings[:10],
        "created_at": preflight.get("created_at"),
    }


async def _latest_preflight_for_commit(
    db: AsyncSession, workflow_id: int, commit_sha: str | None
) -> dict[str, Any] | None:
    if not commit_sha:
        return None
    row = (await db.execute(
        select(ReleasePreflightResult)
        .where(
            ReleasePreflightResult.workflow_id == workflow_id,
            ReleasePreflightResult.commit_sha == commit_sha,
        )
        .order_by(ReleasePreflightResult.created_at.desc())
        .limit(1)
    )).scalars().first()
    if row is None:
        return None
    return _preflight_brief(PreflightService.to_dict(row))


async def _pr_candidates(
    db: AsyncSession,
    github: Any,
    workflow: ReleaseWorkflow,
    branch: str,
    *,
    include_merged: bool = False,
    merged_days: int = DEFAULT_MERGED_WINDOW_DAYS,
) -> list[dict[str, Any]]:
    """列出以当前分支为 base 的待合入 PR，可选加入近期已合入 PR。"""
    open_prs = await github.list_pull_requests_by_base(
        branch, state="open", limit=MAX_OPEN_PR_CANDIDATES
    )
    merged_prs: list[dict[str, Any]] = []
    if include_merged:
        merged_prs = await github.list_pull_requests_by_base(
            branch, state="closed", limit=MAX_MERGED_PR_CANDIDATES
        )
    cutoff = datetime.now(UTC) - timedelta(days=max(1, merged_days))
    candidates: list[dict[str, Any]] = []
    seen: set[tuple[int | None, str | None]] = set()
    for pr in open_prs + merged_prs:
        if pr.get("state") == "merged":
            merged_at = _parse_dt(pr.get("merged_at") or pr.get("updated_at"))
            if merged_at is None or merged_at < cutoff:
                continue
        sha = pr.get("head_sha") or pr.get("merge_commit_sha")
        key = (pr.get("number"), sha)
        if key in seen:
            continue
        seen.add(key)
        snapshots = 0
        if sha:
            snapshots = len((await db.execute(
                select(ReleaseSnapshot.id).where(
                    ReleaseSnapshot.workflow_id == workflow.id,
                    ReleaseSnapshot.commit_sha == sha,
                )
            )).scalars().all())
        preflight = await _latest_preflight_for_commit(db, workflow.id, sha)
        candidates.append({
            "number": pr.get("number"),
            "title": pr.get("title"),
            "state": pr.get("state"),
            "url": pr.get("html_url"),
            "author": pr.get("author"),
            "base_branch": pr.get("base_branch") or branch,
            "head_branch": pr.get("head_branch"),
            "target_sha": sha,
            "target_short_sha": sha[:8] if sha else None,
            "commit_url": _commit_url(workflow, sha),
            "updated_at": pr.get("updated_at"),
            "merged_at": pr.get("merged_at"),
            "snapshots": snapshots,
            "preflight": preflight,
            "error": None,
        })
    return candidates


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
        "source": None,
        "head": None,
        "head_is_observed": False,
        "observed_run": _observed_summary(observed),
        "snapshots": 0,
        "preflight": None,
        "pr_candidates": [],
        "error": None,
    }

    head: dict[str, Any] | None = None
    if global_github_configured():
        github = GitHubClient(owner=workflow.repo_owner, repo=workflow.repo_name)
        try:
            head = await github.get_branch_head(branch)
            try:
                result["pr_candidates"] = await _pr_candidates(
                    db, github, workflow, branch
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("Load PR candidates failed for %s: %s", branch, exc)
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
        "url": _commit_url(workflow, sha),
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
        "notice": None,
        "error": None,
    }

    head: dict[str, Any] | None = None
    github = None
    if global_github_configured():
        github = GitHubClient(owner=workflow.repo_owner, repo=workflow.repo_name)
    try:
        if github is not None:
            try:
                head = await github.get_branch_head(branch)
            except Exception as exc:  # noqa: BLE001
                result["notice"] = (
                    f"读取 GitHub 分支最新提交失败：{exc}，已降级为已观测层"
                )
            if not head or not head.get("sha"):
                result["notice"] = (
                    result["notice"] or "无法获取分支最新提交，已降级为已观测层"
                )
        else:
            result["notice"] = "未配置 GitHub 凭证，已降级为已观测层"

        sha = str(head["sha"]) if head and head.get("sha") else None
        if sha:
            result["source"] = "github"
            observed = await _observed_run(db, workflow_id, sha)
            result["observed_run"] = _run_summary(observed)
            result["head_is_observed"] = observed is not None
            existing = (await db.execute(
                select(ReleaseSnapshot.id).where(
                    ReleaseSnapshot.workflow_id == workflow_id,
                    ReleaseSnapshot.commit_sha == sha,
                )
            )).scalars().all()
            if github is not None and (refresh or not existing):
                try:
                    result["collected"] = await collect_commit_snapshots(
                        db,
                        github,
                        workflow_id=workflow_id,
                        commit_sha=sha,
                        branch=branch,
                        refresh=refresh,
                    )
                except Exception as exc:  # noqa: BLE001
                    result["notice"] = (
                        f"采集分支快照失败：{exc}，将使用已有快照继续预检"
                    )
            result["head"] = {
                "sha": sha,
                "short_sha": sha[:8],
                "message": head.get("message"),
                "date": head.get("date"),
                "url": _commit_url(workflow, sha),
            }
        else:
            result["source"] = "observed"
            snapshot_commits = select(ReleaseSnapshot.commit_sha).where(
                ReleaseSnapshot.workflow_id == workflow_id,
                ReleaseSnapshot.commit_sha.is_not(None),
            )
            observed_branch = (await db.execute(
                select(ReleaseBuildRun)
                .where(
                    ReleaseBuildRun.workflow_id == workflow_id,
                    ReleaseBuildRun.branch == branch,
                    ReleaseBuildRun.commit_sha.in_(snapshot_commits),
                )
                .order_by(ReleaseBuildRun.created_at_remote.desc())
                .limit(1)
            )).scalars().first()
            if observed_branch is None or not observed_branch.commit_sha:
                result["error"] = "GitHub 不可用且该分支暂无已采集依赖快照的构建，无法提前预检"
                return result
            sha = observed_branch.commit_sha
            result["observed_run"] = _run_summary(observed_branch)
            result["head_is_observed"] = True
            result["head"] = {
                "sha": sha,
                "short_sha": sha[:8],
                "message": None,
                "date": (
                    observed_branch.created_at_remote.isoformat()
                    if observed_branch.created_at_remote else None
                ),
                "url": _commit_url(workflow, sha),
            }
            if refresh:
                result["notice"] = (
                    (result["notice"] or "")
                    + "；GitHub 不可用，已使用已有快照，未重新采集"
                ).lstrip("；")

        result["snapshots"] = len((await db.execute(
            select(ReleaseSnapshot.id).where(
                ReleaseSnapshot.workflow_id == workflow_id,
                ReleaseSnapshot.commit_sha == sha,
            )
        )).scalars().all())
    finally:
        if github is not None:
            await github.close()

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


async def _notify_pr_preflight(
    db: AsyncSession,
    github: Any,
    workflow: ReleaseWorkflow,
    candidate: dict[str, Any],
    preflight: dict[str, Any],
    *,
    create_check: bool,
) -> None:
    """为 PR 预检的 warn/block 结果生成门禁决策、Check Run 与通知事件。"""
    from release_management.gate_apply import (
        CONCLUSION_MAP,
        build_summary,
        evaluate_gate,
    )
    from release_management.gate_store import GateStore
    from release_management.release_exemption_store import active_exemptions
    from release_management.release_notification_service import (
        event_severity,
        publish_event,
    )
    from release_management.webhook_service import (
        apply_active_exemptions,
        apply_branch_block_policy,
    )

    decision: dict[str, Any] = {
        "mode": "warn",
        "decision": preflight.get("status") or "warn",
        "reason": "关联 PR 预检存在风险",
        "blocked_findings": [],
        "downgraded_findings": [],
    }
    try:
        evaluated = await evaluate_gate(db, int(preflight["id"]), labels=[])
        if evaluated:
            decision = apply_branch_block_policy(
                evaluated["decision"], candidate.get("base_branch") or ""
            )
            exemptions = await active_exemptions(
                db,
                workflow_id=workflow.id,
                commit_sha=candidate.get("target_sha"),
                pr_number=candidate.get("number"),
            )
            decision = apply_active_exemptions(decision, exemptions)
            await GateStore(db).save_decision(
                preflight=preflight,
                decision=decision,
                details={
                    "config": evaluated.get("config"),
                    "labels": [],
                    "source": "pr-scan",
                    "blocked_findings": decision.get("blocked_findings"),
                    "downgraded_findings": decision.get("downgraded_findings"),
                },
            )
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "PR preflight gate evaluation failed for #%s: %s",
            candidate.get("number"),
            exc,
        )

    if create_check and candidate.get("target_sha"):
        try:
            check = await github.create_check_run(
                name="release-pr-preflight",
                head_sha=candidate["target_sha"],
                conclusion=CONCLUSION_MAP.get(decision.get("decision"), "neutral"),
                title=(
                    f"PR #{candidate.get('number')} 预检："
                    f"{decision.get('decision') or preflight.get('status')}"
                ),
                summary=build_summary(decision, preflight),
                details_url=candidate.get("commit_url"),
            )
            candidate["check_run_id"] = (check or {}).get("id")
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "PR preflight check writeback failed for #%s: %s",
                candidate.get("number"),
                exc,
            )

    severity = event_severity(preflight.get("status"), decision.get("decision"))
    if severity is None:
        return
    try:
        published = await publish_event(
            db,
            event_type="release_pr_preflight",
            severity=severity,
            title=(
                f"PR #{candidate.get('number')} 预检 "
                f"{preflight.get('status', 'unknown')} · {workflow.workflow_name}"
            ),
            summary=(
                f"PR #{candidate.get('number')} {candidate.get('title') or ''} "
                f"门禁决策 {decision.get('decision')}："
                f"阻断 {preflight.get('block_count', 0)}，"
                f"告警 {preflight.get('warn_count', 0)}"
            ),
            payload={
                "workflow_id": workflow.id,
                "workflow_name": workflow.workflow_name,
                "pr_number": candidate.get("number"),
                "pr_title": candidate.get("title"),
                "pr_url": candidate.get("url"),
                "branch": candidate.get("base_branch"),
                "commit_sha": candidate.get("target_sha"),
                "status": preflight.get("status"),
                "gate_decision": decision.get("decision"),
                "findings": _preflight_brief(preflight).get("findings", []),
            },
            dedupe_key=(
                f"release-pr-scan:{workflow.id}:{candidate.get('number')}:"
                f"{candidate.get('target_sha')}"
            ),
            deliver=True,
        )
        candidate["notified"] = bool(published.get("created"))
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "PR preflight notification failed for #%s: %s",
            candidate.get("number"),
            exc,
        )


async def scan_branch_prs(
    db: AsyncSession,
    *,
    workflow_id: int,
    branch: str,
    include_merged: bool = False,
    merged_days: int = DEFAULT_MERGED_WINDOW_DAYS,
    notify: bool = False,
    create_check: bool = False,
    created_by: str | None = None,
) -> dict[str, Any]:
    """对以当前分支为 base 的待合入 PR 做预检筛查，可选加入近期已合入 PR。"""
    from infrastructure.clients.github_client import GitHubClient
    from infrastructure.core.github_credentials import global_github_configured
    from release_management.webhook_service import collect_commit_snapshots

    workflow = await db.get(ReleaseWorkflow, workflow_id)
    if not workflow:
        return {"workflow_id": workflow_id, "branch": branch, "candidates": [], "error": "工作流不存在"}
    if not global_github_configured():
        return {
            "workflow_id": workflow_id,
            "branch": branch,
            "candidates": [],
            "error": "未配置 GitHub 凭证，无法筛查关联 PR",
        }

    github = GitHubClient(owner=workflow.repo_owner, repo=workflow.repo_name)
    try:
        candidates = await _pr_candidates(
            db,
            github,
            workflow,
            branch,
            include_merged=include_merged,
            merged_days=merged_days,
        )
        results: list[dict[str, Any]] = []
        for candidate in candidates:
            sha = candidate.get("target_sha")
            if not sha:
                candidate["error"] = "PR 缺少可用 commit"
                results.append(candidate)
                continue
            if candidate.get("snapshots", 0) == 0:
                try:
                    candidate["collected"] = await collect_commit_snapshots(
                        db,
                        github,
                        workflow_id=workflow_id,
                        commit_sha=sha,
                        branch=candidate.get("head_branch") or branch,
                    )
                except Exception as exc:  # noqa: BLE001
                    logger.warning(
                        "Collect PR snapshot failed for %s: %s", candidate.get("number"), exc
                    )
            candidate["snapshots"] = len((await db.execute(
                select(ReleaseSnapshot.id).where(
                    ReleaseSnapshot.workflow_id == workflow_id,
                    ReleaseSnapshot.commit_sha == sha,
                )
            )).scalars().all())
            if candidate["snapshots"] == 0:
                candidate["error"] = "在该 PR 提交中未发现可识别的依赖声明或 lock 文件"
                results.append(candidate)
                continue
            preflight = await PreflightService(db).preflight_by_commit(
                workflow_id=workflow_id,
                commit_sha=sha,
                pr_number=candidate.get("number"),
                created_by=created_by or f"branch-pr-scan:{branch}",
            )
            if preflight:
                candidate["preflight"] = _preflight_brief(preflight)
                if notify and preflight.get("status") in {"warn", "block"}:
                    await _notify_pr_preflight(
                        db,
                        github,
                        workflow,
                        candidate,
                        preflight,
                        create_check=create_check,
                    )
            else:
                candidate["error"] = "预检未生成结果"
            results.append(candidate)
        return {
            "workflow_id": workflow_id,
            "branch": branch,
            "candidates": results,
            "error": None,
        }


    finally:
        await github.close()


async def patrol_open_pr_risks(
    db: AsyncSession,
    *,
    lookback_days: int = 7,
) -> dict[str, Any]:
    """定时巡检近期活跃分支的待合入 PR，发现风险时投递通知。"""
    from infrastructure.core.github_credentials import global_github_configured

    if not global_github_configured():
        return {
            "workflows": 0,
            "branches": 0,
            "candidates": 0,
            "high_risk": 0,
            "error": "未配置 GitHub 凭证",
        }
    workflows = (await db.execute(
        select(ReleaseWorkflow).where(ReleaseWorkflow.enabled.is_(True))
    )).scalars().all()
    since = datetime.now(UTC) - timedelta(days=max(1, lookback_days))
    branches_scanned = 0
    candidates_total = 0
    high_risk = 0
    for workflow in workflows:
        branches = (await db.execute(
            select(ReleaseBuildRun.branch)
            .where(
                ReleaseBuildRun.workflow_id == workflow.id,
                ReleaseBuildRun.created_at_remote >= since,
                ReleaseBuildRun.branch.is_not(None),
            )
            .distinct()
        )).scalars().all()
        for branch in branches:
            if not branch:
                continue
            try:
                result = await scan_branch_prs(
                    db,
                    workflow_id=workflow.id,
                    branch=branch,
                    include_merged=False,
                    notify=True,
                    create_check=False,
                    created_by="patrol:pr-risk",
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "PR risk patrol failed for workflow %s branch %s: %s",
                    workflow.id,
                    branch,
                    exc,
                )
                continue
            branches_scanned += 1
            candidates = result.get("candidates") or []
            candidates_total += len(candidates)
            high_risk += sum(
                1 for candidate in candidates
                if (candidate.get("preflight") or {}).get("status") in {"warn", "block"}
            )
    return {
        "workflows": len(workflows),
        "branches": branches_scanned,
        "candidates": candidates_total,
        "high_risk": high_risk,
        "error": None,
    }
