"""GitHub Webhook 事件解析与预检触发。"""
import hmac
import logging
from hashlib import sha256
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseSnapshot, ReleaseWorkflow
from release_management.dependency_parser import parse_repository_files
from release_management.preflight_service import PreflightService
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
) -> int:
    """为尚无快照的 commit 采集 declared / resolved 快照，返回写入阶段数。"""
    from release_management.collector import select_dependency_files

    existing = (await db.execute(
        select(ReleaseSnapshot.id).where(
            ReleaseSnapshot.workflow_id == workflow_id,
            ReleaseSnapshot.commit_sha == commit_sha,
        )
    )).scalars().all()
    if existing:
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
    for phase, phase_items in (
        (PHASE_DECLARED, declared_items),
        (PHASE_RESOLVED, lock_items),
    ):
        if not phase_items:
            continue
        result = build_snapshot(phase, commit_sha, phase_items)
        await builder.store(
            workflow_id=workflow_id,
            run_id=None,
            github_run_id=None,
            commit_sha=commit_sha,
            branch=branch,
            result=result,
        )
        stored += 1
    if stored:
        await db.commit()
    return stored


async def handle_webhook(
    db: AsyncSession,
    event: str | None,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """解析事件并对该仓库下所有启用的工作流执行 commit 预检。"""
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

    from infrastructure.clients.github_client import GitHubClient
    from infrastructure.core.github_credentials import global_github_configured

    github: GitHubClient | None = None
    if global_github_configured():
        github = GitHubClient(
            owner=parsed["repo_owner"], repo=parsed["repo_name"]
        )

    results: list[dict[str, Any]] = []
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
            results.append({
                "workflow_id": workflow.id,
                "workflow_name": workflow.workflow_name,
                "status": "evaluated" if result else "pending_snapshot",
                "collected_snapshots": collected,
                "summary": (result or {}).get("summary"),
            })
    finally:
        if github is not None:
            await github.close()

    pending = any(item["status"] == "pending_snapshot" for item in results)
    return {
        "status": "pending" if pending else "evaluated",
        "event": parsed,
        "results": results,
    }
