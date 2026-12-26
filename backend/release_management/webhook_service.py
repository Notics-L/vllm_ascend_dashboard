"""GitHub Webhook 事件解析与预检触发。"""
import asyncio
import hmac
import logging
from hashlib import sha256
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseSnapshot, ReleaseWorkflow
from release_management.dependency_parser import (
    extract_python_version_constraints,
    parse_repository_dependency_edges,
    parse_repository_files,
)
from release_management.gate_apply import CONCLUSION_MAP, build_summary, evaluate_gate
from release_management.preflight_service import PreflightService
from release_management.release_notification_service import (
    event_severity,
    publish_event,
)
from release_management.snapshot_builder import SnapshotBuilder, build_snapshot
from release_management.source_registry import PHASE_DECLARED, PHASE_RESOLVED

if TYPE_CHECKING:
    from infrastructure.clients.github_client import GitHubClient

logger = logging.getLogger(__name__)

SUPPORTED_PR_ACTIONS = {"opened", "synchronize", "reopened", "ready_for_review"}


def verify_signature(secret: str, body: bytes, signature: str | None) -> bool:
    """校验 GitHub `X-Hub-Signature-256`。空 secret 视为未启用。"""
    if not secret:
        return False
    if not signature:
        return False
    expected = "sha256=" + hmac.new(secret.encode(), body, sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


def extract_webhook_event(
    event: str | None, payload: dict[str, Any]
) -> dict[str, Any] | None:
    """从 GitHub webhook 载荷提取预检所需信息；不支持的事件返回 None。"""
    repo = payload.get("repository") or {}
    full_name = repo.get("full_name") or ""
    owner, _, name = full_name.partition("/")
    if not owner or not name:
        return None

    sender = (payload.get("sender") or {}).get("login")

    if event == "pull_request":
        action = payload.get("action")
        if action not in SUPPORTED_PR_ACTIONS:
            return None
        pr = payload.get("pull_request") or {}
        head = pr.get("head") or {}
        commit_sha = head.get("sha")
        if not commit_sha:
            return None
        return {
            "kind": "pull_request",
            "action": action,
            "repo_owner": owner,
            "repo_name": name,
            "commit_sha": commit_sha,
            "branch": head.get("ref"),
            "pr_number": payload.get("number") or pr.get("number"),
            "labels": [
                str(label.get("name"))
                for label in (pr.get("labels") or [])
                if label.get("name")
            ],
            "sender": sender,
        }

    if event == "push":
        if payload.get("deleted"):
            return None
        commit_sha = payload.get("after")
        if not commit_sha or set(commit_sha) == {"0"}:
            return None
        ref = payload.get("ref") or ""
        branch = ref.removeprefix("refs/heads/") if ref.startswith("refs/heads/") else None
        return {
            "kind": "push",
            "action": "push",
            "repo_owner": owner,
            "repo_name": name,
            "commit_sha": commit_sha,
            "branch": branch,
            "pr_number": None,
            "labels": [],
            "sender": sender,
        }

    return None


async def collect_commit_snapshots(
    db: AsyncSession,
    github: "GitHubClient",
    *,
    workflow_id: int,
    commit_sha: str,
    branch: str | None,
    refresh: bool = False,
) -> int:
    """为尚无快照的 commit 采集 declared / resolved 快照，返回写入阶段数。"""
    from release_management.collector import select_dependency_files

    existing = (await db.execute(
        select(ReleaseSnapshot.phase).where(
            ReleaseSnapshot.workflow_id == workflow_id,
            ReleaseSnapshot.commit_sha == commit_sha,
        )
    )).scalars().all()
    if existing and not refresh:
        return len(existing)

    try:
        paths = await github.list_repository_tree(commit_sha)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Webhook list tree failed for %s: %s", commit_sha, exc)
        return 0

    files: dict[str, str] = {}
    for path in select_dependency_files(paths):
        try:
            files[path] = await github.get_repository_file_content(path, commit_sha)
        except Exception as exc:  # noqa: BLE001
            logger.debug("Skip webhook file %s: %s", path, exc)

    items = parse_repository_files(files)
    if not items:
        return 0

    lock_items = [item for item in items if item.get("source_type") == "lockfile"]
    declared_items = [
        item for item in items if item.get("source_type") != "lockfile"
    ] or items

    builder = SnapshotBuilder(db)
    stored = 0
    dependency_edges = parse_repository_dependency_edges(files)
    python_constraints = extract_python_version_constraints(files)
    for phase, phase_items in (
        (PHASE_DECLARED, declared_items),
        (PHASE_RESOLVED, lock_items),
    ):
        if not phase_items:
            continue
        result = build_snapshot(
            phase,
            commit_sha,
            phase_items,
            env_context=(
                {"python_constraints": python_constraints}
                if python_constraints and phase == PHASE_DECLARED
                else None
            ),
        )
        await builder.store(
            workflow_id=workflow_id,
            run_id=None,
            github_run_id=None,
            commit_sha=commit_sha,
            branch=branch,
            result=result,
            edges=dependency_edges if phase == PHASE_RESOLVED else None,
        )
        stored += 1
    if stored:
        await db.commit()
    return stored


CHECK_CONCLUSION = {"pass": "success", "warn": "neutral", "block": "failure"}


def apply_branch_block_policy(
    gate: dict[str, Any] | None,
    branch: str | None,
    patterns: list[str] | None = None,
) -> dict[str, Any] | None:
    """仅允许配置的分支真正阻断，其余分支把 block 降级为 warn。"""
    if not gate or gate.get("decision") != "block":
        return gate
    if patterns is None:
        from infrastructure.core.config import settings

        patterns = [
            item.strip()
            for item in (settings.RELEASE_BLOCK_BRANCHES or "").split(",")
            if item.strip()
        ]
    if not patterns:
        return gate

    from release_management.gate_service import match_branch

    if any(match_branch(pattern, branch) for pattern in patterns):
        return gate
    downgraded = dict(gate)
    downgraded["decision"] = "warn"
    downgraded["reason"] = (
        f"{gate.get('reason') or ''}"
        f"（分支 {branch or '-'} 不在阻断范围，降级为告警）"
    ).strip()
    return downgraded


def apply_active_exemptions(
    gate: dict[str, Any] | None,
    exemptions: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """命中有效豁免时，把 block 降级为 warn。"""
    if not gate or gate.get("decision") != "block" or not exemptions:
        return gate
    from release_management.release_exemption_store import covers_findings

    blocked = gate.get("blocked_findings") or []
    matched = next(
        (
            exemption
            for exemption in exemptions
            if covers_findings(exemption, blocked)
        ),
        None,
    )
    if matched is None:
        return gate
    downgraded = dict(gate)
    downgraded["decision"] = "warn"
    downgraded["exempted"] = True
    downgraded["exemption_source"] = f"exemption:{matched.get('id')}"
    downgraded["reason"] = (
        f"{gate.get('reason') or ''}"
        f"（命中豁免：{matched.get('reason') or matched.get('id')}"
        f"，到期 {matched.get('expires_at') or '-'}）"
    ).strip()
    return downgraded


def build_detail_url(run_id: int | None) -> str | None:
    """拼装前端详情链接；未配置 DASHBOARD_PUBLIC_URL 时返回 None。"""
    from infrastructure.core.config import settings

    base = (settings.DASHBOARD_PUBLIC_URL or "").rstrip("/")
    if not base:
        return None
    if run_id:
        return f"{base}/release-management/runs/{run_id}"
    return f"{base}/release-management"


def render_summary_markdown(parsed: dict[str, Any], results: list[dict[str, Any]]) -> str:
    """将预检结果渲染为 PR 评论的 Markdown。"""
    short_sha = str(parsed.get("commit_sha") or "")[:8]
    lines = [f"## 发布件配套预检 · `{short_sha}`", ""]
    for item in results:
        if item["status"] != "evaluated":
            lines.append(
                f"- **{item['workflow_name']}**：待采集快照"
                f"（已写入 {item.get('collected_snapshots', 0)} 个阶段）"
            )
            continue
        summary = item.get("summary") or {}
        gate = item.get("gate") or {}
        gate_text = (
            f"｜门禁 `{gate.get('decision')}`（{gate.get('reason') or '—'}）"
            if gate
            else "｜门禁 未启用"
        )
        lines.append(
            f"- **{item['workflow_name']}**：`{summary.get('status', 'unknown')}`"
            f" — block {summary.get('block_count', 0)}"
            f" / warn {summary.get('warn_count', 0)}"
            f" / info {summary.get('info_count', 0)}"
            f" / pass {summary.get('pass_count', 0)}"
            f"{gate_text}"
        )
        details = item.get("findings") or []
        for detail in details[:10]:
            lines.append(
                f"  - `{detail.get('severity')}` {detail.get('component') or '—'}"
                f"：{detail.get('message') or '—'}"
            )
        if len(details) > 10:
            lines.append(f"  - … 共 {len(details)} 项，详见发布件管理")
    lines.extend([
        "",
        "_由发布件管理自动生成；阻断与豁免规则见「基线治理」页。_",
    ])
    return "\n".join(lines)


def render_check_summary(item: dict[str, Any]) -> str:
    summary = item.get("summary") or {}
    return (
        f"结论：{summary.get('status', 'unknown')}\n\n"
        f"- block: {summary.get('block_count', 0)}\n"
        f"- warn: {summary.get('warn_count', 0)}\n"
        f"- info: {summary.get('info_count', 0)}\n"
        f"- pass: {summary.get('pass_count', 0)}"
    )


async def publish_results(
    github: "GitHubClient",
    parsed: dict[str, Any],
    results: list[dict[str, Any]],
) -> dict[str, Any]:
    """回写 Check Run 与 PR 评论，失败不影响主流程。"""
    published: dict[str, Any] = {"check_runs": 0, "comment": False}
    for item in results:
        if item["status"] != "evaluated":
            continue
        summary = item.get("summary") or {}
        gate = item.get("gate") or {}
        decision = str(gate.get("decision") or "")
        conclusion = CONCLUSION_MAP.get(decision) or CHECK_CONCLUSION.get(
            str(summary.get("status", "")), "neutral"
        )
        title = (
            f"预检：{summary.get('status', 'unknown')}"
            f"｜门禁：{decision or '未启用'}"
        )
        body = (
            build_summary(gate, {**item, **summary})
            if gate
            else render_check_summary(item)
        )
        try:
            await github.create_check_run(
                name=f"三方件配套预检 · {item['workflow_name']}",
                head_sha=parsed["commit_sha"],
                title=title,
                summary=body,
                conclusion=conclusion,
                details_url=item.get("details_url"),
            )
            published["check_runs"] += 1
        except Exception as exc:  # noqa: BLE001
            logger.warning("Create check run failed: %s", exc)

    pr_number = parsed.get("pr_number")
    if pr_number:
        try:
            await github.create_pr_comment(
                int(pr_number), render_summary_markdown(parsed, results)
            )
            published["comment"] = True
        except Exception as exc:  # noqa: BLE001
            logger.warning("Create PR comment failed: %s", exc)
    return published


async def handle_webhook(
    db: AsyncSession,
    event: str | None,
    payload: dict[str, Any],
    background: bool = False,
) -> dict[str, Any]:
    """解析事件并对该仓库下所有启用的工作流执行 commit 预检。

    background=True 时立即返回 accepted，由后台任务完成采集/预检/回写。
    """
    parsed = extract_webhook_event(event, payload)
    if not parsed:
        return {"status": "ignored", "reason": "unsupported event or payload"}

    workflows = list((await db.execute(
        select(ReleaseWorkflow).where(
            ReleaseWorkflow.repo_owner == parsed["repo_owner"],
            ReleaseWorkflow.repo_name == parsed["repo_name"],
            ReleaseWorkflow.enabled.is_(True),
        )
    )).scalars().all())
    if not workflows:
        return {
            "status": "ignored",
            "reason": "no enabled workflow for repository",
            "event": parsed,
        }

    if background:
        workflow_ids = [workflow.id for workflow in workflows]
        asyncio.create_task(_run_webhook_background(parsed, workflow_ids))
        return {
            "status": "accepted",
            "event": parsed,
            "workflow_ids": workflow_ids,
        }

    return await _process_webhook(db, parsed, workflows)


async def _process_webhook(
    db: AsyncSession,
    parsed: dict[str, Any],
    workflows: list[ReleaseWorkflow],
) -> dict[str, Any]:
    from infrastructure.clients.github_client import GitHubClient
    from infrastructure.core.github_credentials import global_github_configured

    github: GitHubClient | None = None
    if global_github_configured():
        github = GitHubClient(
            owner=parsed["repo_owner"], repo=parsed["repo_name"]
        )

    results: list[dict[str, Any]] = []
    published: dict[str, Any] = {"check_runs": 0, "comment": False, "events": 0}
    try:
        for workflow in workflows:
            result = await PreflightService(db).preflight_by_commit(
                workflow_id=workflow.id,
                commit_sha=parsed["commit_sha"],
                pr_number=parsed["pr_number"],
                created_by=(
                    f"webhook:{parsed['sender']}" if parsed["sender"] else "webhook"
                ),
            )
            collected = 0
            if result is None and github is not None:
                collected = await collect_commit_snapshots(
                    db,
                    github,
                    workflow_id=workflow.id,
                    commit_sha=parsed["commit_sha"],
                    branch=parsed["branch"],
                )
                if collected:
                    result = await PreflightService(db).preflight_by_commit(
                        workflow_id=workflow.id,
                        commit_sha=parsed["commit_sha"],
                        pr_number=parsed["pr_number"],
                        created_by=(
                            f"webhook:{parsed['sender']}"
                            if parsed["sender"]
                            else "webhook"
                        ),
                    )
            gate = None
            preflight_id = (result or {}).get("id")
            if preflight_id is not None:
                try:
                    evaluated = await evaluate_gate(
                        db,
                        int(preflight_id),
                        labels=parsed.get("labels") or [],
                    )
                    gate = apply_branch_block_policy(
                        (evaluated or {}).get("decision"),
                        parsed.get("branch"),
                    )
                    from release_management.release_exemption_store import (
                        active_exemptions,
                    )

                    exemptions = await active_exemptions(
                        db,
                        workflow_id=workflow.id,
                        commit_sha=parsed.get("commit_sha"),
                        pr_number=parsed.get("pr_number"),
                    )
                    gate = apply_active_exemptions(gate, exemptions)
                except Exception as exc:  # noqa: BLE001
                    logger.warning("Gate evaluation failed: %s", exc)
            findings = [
                {
                    "component": finding.get("left_component")
                    or finding.get("right_component"),
                    "status": finding.get("status"),
                    "severity": finding.get("severity"),
                    "message": finding.get("message"),
                }
                for finding in ((result or {}).get("findings") or [])
                if finding.get("status") != "pass"
            ]
            results.append({
                "workflow_id": workflow.id,
                "workflow_name": workflow.workflow_name,
                "status": "evaluated" if result else "pending_snapshot",
                "collected_snapshots": collected,
                "summary": (result or {}).get("summary"),
                "gate": gate,
                "findings": findings,
                "details_url": build_detail_url((result or {}).get("run_id")),
            })
        for item in results:
            if item["status"] != "evaluated":
                continue
            summary = item.get("summary") or {}
            gate = item.get("gate") or {}
            severity = event_severity(summary.get("status"), gate.get("decision"))
            if severity is None:
                continue
            try:
                await publish_event(
                    db,
                    event_type="release_preflight",
                    severity=severity,
                    title=(
                        f"发布件预检 {summary.get('status', 'unknown')}"
                        f" · {item['workflow_name']}"
                    ),
                    summary=render_summary_markdown(parsed, [item]),
                    payload={
                        "workflow_id": item["workflow_id"],
                        "workflow_name": item["workflow_name"],
                        "commit_sha": parsed.get("commit_sha"),
                        "branch": parsed.get("branch"),
                        "pr_number": parsed.get("pr_number"),
                        "status": summary.get("status"),
                        "gate_decision": gate.get("decision"),
                        "findings": item.get("findings") or [],
                        "details_url": item.get("details_url"),
                    },
                    dedupe_key=(
                        f"release-gate:{item['workflow_id']}:"
                        f"{parsed.get('commit_sha')}"
                    ),
                    merge_window_minutes=10,
                    deliver=True,
                )
                published["events"] += 1
            except Exception as exc:  # noqa: BLE001
                logger.warning("Publish release event failed: %s", exc)

        if github is not None and results:
            published = {
                **published,
                **(await publish_results(github, parsed, results)),
            }
    finally:
        if github is not None:
            await github.close()

    pending = any(item["status"] == "pending_snapshot" for item in results)
    return {
        "status": "pending" if pending else "evaluated",
        "event": parsed,
        "results": results,
        "published": published,
    }


async def _run_webhook_background(
    parsed: dict[str, Any], workflow_ids: list[int]
) -> None:
    """后台独立 session 处理 webhook，避免请求内长时采集。"""
    from infrastructure.db.base import SessionLocal

    try:
        async with SessionLocal() as db:
            workflows = list((await db.execute(
                select(ReleaseWorkflow).where(
                    ReleaseWorkflow.id.in_(workflow_ids)
                )
            )).scalars().all())
            if workflows:
                await _process_webhook(db, parsed, workflows)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Background webhook processing failed: %s", exc)
