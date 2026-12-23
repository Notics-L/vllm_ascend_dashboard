"""GitHub Webhook 事件解析与预检触发。"""
import hmac
import logging
from hashlib import sha256
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ReleaseWorkflow
from release_management.preflight_service import PreflightService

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

    results: list[dict[str, Any]] = []
    for workflow in workflows:
        result = await PreflightService(db).preflight_by_commit(
            workflow_id=workflow.id,
            commit_sha=parsed["commit_sha"],
            pr_number=parsed["pr_number"],
            created_by=f"webhook:{parsed['sender']}" if parsed["sender"] else "webhook",
        )
        results.append({
            "workflow_id": workflow.id,
            "workflow_name": workflow.workflow_name,
            "status": "evaluated" if result else "pending_snapshot",
            "summary": (result or {}).get("summary"),
        })

    pending = any(item["status"] == "pending_snapshot" for item in results)
    return {
        "status": "pending" if pending else "evaluated",
        "event": parsed,
        "results": results,
    }
