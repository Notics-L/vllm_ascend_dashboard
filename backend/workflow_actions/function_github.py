"""Resolve a per-invocation handle for allowed GitHub workflow dispatch endpoints."""
import re
import secrets

from sqlalchemy import select

from infrastructure.clients.github_http import GITHUB_API_URL, GitHubAsyncClient
from infrastructure.core.config import settings
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import User
from workflow_actions.credentials import get_github_credential
from workflow_actions.permissions import require_actions_permission


class GitHubDispatch:
    def __init__(self, username):
        self.runs = []
        self.username = username
        self.handle = secrets.token_urlsafe(32)
        self.repository = settings.GITHUB_OWNER + "/" + settings.GITHUB_REPO

    async def __call__(self, message):
        async with SessionLocal() as db:
            user = await db.scalar(select(User).where(User.username == self.username, User.is_active.is_(True)))
            if not user:
                raise ValueError("用户已停用")
            await require_actions_permission(db, user)
            credential = await get_github_credential(db)
        if message["op"] == "credential":
            return {"handle": self.handle}
        url = message.get("url", "")
        route = re.fullmatch(
            re.escape(GITHUB_API_URL) + r"(?P<path>/repos/(?P<repo>[^/?#]+/[^/?#]+)"
            r"/actions/workflows/(?P<workflow>[A-Za-z0-9_.-]+\.ya?ml)/dispatches)",
            url,
        )
        if (message["op"] != "request" or message.get("method") != "POST"
                or message.get("authorization") != "Bearer " + self.handle
                or not route or route["repo"] != self.repository):
            raise ValueError("只支持配置仓库的 GitHub workflow dispatch 请求")
        payload = message["json"]
        if not isinstance(payload, dict):
            raise ValueError("workflow dispatch 请求体必须为 JSON 对象")
        async with GitHubAsyncClient(audit_source="workflow_actions", credential=credential,
                                     headers={"Accept": "application/vnd.github+json",
                                              "X-GitHub-Api-Version": "2022-11-28"},
                                     timeout=30.0, verify=True) as client:
            response = await client.request("POST", route["path"], json={**payload, "return_run_details": True})
        if response.is_success:
            run_id = None
            if response.content:
                try:
                    details = response.json()
                except ValueError:
                    details = None
                if isinstance(details, dict) and type(details.get("workflow_run_id")) is int:
                    run_id = str(details["workflow_run_id"])
            self.runs.append({"repository": route["repo"], "workflow": route["workflow"], "run_id": run_id})
            # Keep the 2022 API response contract seen by existing guest functions.
            if not payload.get("return_run_details"):
                return {"status": 204, "body": ""}
        return {"status": response.status_code, "body": response.text[:4096]}
