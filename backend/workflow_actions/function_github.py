"""Resolve a per-invocation handle for GitHub API requests from Action functions."""
import re
import secrets
from urllib.parse import urlsplit

from sqlalchemy import select

from infrastructure.clients.github_http import GITHUB_API_URL, GitHubAsyncClient
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import User
from workflow_actions.credentials import get_github_credential
from workflow_actions.function_policy import (
    ALLOWED_GITHUB_METHODS,
    check_github_request_allowed,
    get_github_policy,
)
from workflow_actions.permissions import require_actions_permission

_API_ORIGIN = urlsplit(GITHUB_API_URL)
_DISPATCH_PATH_RE = re.compile(
    r"/repos/(?P<repo>[A-Za-z0-9-]+/(?!\.{1,2}/)[A-Za-z0-9_.-]+)"
    r"/actions/workflows/(?P<workflow>[A-Za-z0-9_.-]+\.ya?ml)/dispatches"
)
_MAX_RESPONSE_BODY_CHARS = 262144


def _parse_github_target(url: str) -> tuple[str, str]:
    if not isinstance(url, str) or not url or any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise ValueError("仅允许使用本次运行的 GITHUB_TOKEN 调用 GitHub API 接口")
    parsed = urlsplit(url)
    if parsed.scheme != _API_ORIGIN.scheme or parsed.netloc != _API_ORIGIN.netloc or parsed.fragment:
        raise ValueError("仅允许使用本次运行的 GITHUB_TOKEN 调用 GitHub API 接口")
    path = parsed.path
    if not path.startswith("/") or ".." in path.split("/"):
        raise ValueError("仅允许使用本次运行的 GITHUB_TOKEN 调用 GitHub API 接口")
    target = f"{path}?{parsed.query}" if parsed.query else path
    return path, target


class GitHubDispatch:
    def __init__(self, username):
        self.runs = []
        self.username = username
        self.handle = secrets.token_urlsafe(32)

    async def __call__(self, message):
        async with SessionLocal() as db:
            user = await db.scalar(select(User).where(User.username == self.username, User.is_active.is_(True)))
            if not user:
                raise ValueError("用户已停用")
            await require_actions_permission(db, user)
            credential = await get_github_credential(db)
            policy = await get_github_policy(db)
        if message["op"] == "credential":
            return {"handle": self.handle}
        method = str(message.get("method") or "").upper()
        if (
            message["op"] != "request"
            or message.get("authorization") != "Bearer " + self.handle
            or method not in ALLOWED_GITHUB_METHODS
        ):
            raise ValueError("仅允许使用本次运行的 GITHUB_TOKEN 调用 GitHub API 接口")
        path, target = _parse_github_target(message.get("url", ""))
        check_github_request_allowed(method, path, policy)
        payload = message.get("json")
        dispatch_match = _DISPATCH_PATH_RE.fullmatch(path) if method == "POST" and target == path else None
        if dispatch_match and not isinstance(payload, dict):
            raise ValueError("workflow dispatch 请求体必须为 JSON 对象")
        async with GitHubAsyncClient(
            audit_source="workflow_actions",
            credential=credential,
            headers={
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
            timeout=30.0,
            verify=True,
        ) as client:
            if dispatch_match:
                response = await client.request("POST", path, json={**payload, "return_run_details": True})
            elif payload is not None:
                response = await client.request(method, target, json=payload)
            else:
                response = await client.request(method, target)
        if dispatch_match and response.is_success:
            run_id = None
            if response.content:
                try:
                    details = response.json()
                except ValueError:
                    details = None
                if isinstance(details, dict) and type(details.get("workflow_run_id")) is int:
                    run_id = str(details["workflow_run_id"])
            self.runs.append(
                {
                    "repository": dispatch_match["repo"],
                    "workflow": dispatch_match["workflow"],
                    "run_id": run_id,
                }
            )
            # Keep the 2022 API response contract seen by existing guest functions.
            if not payload.get("return_run_details"):
                return {"status": 204, "body": ""}
        return {"status": response.status_code, "body": response.text[:_MAX_RESPONSE_BODY_CHARS]}
