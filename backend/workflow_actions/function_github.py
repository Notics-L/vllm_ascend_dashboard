"""Resolve a per-invocation handle for GitHub workflow operations and PR comments."""
import re
import secrets

from sqlalchemy import select

from infrastructure.clients.github_http import GITHUB_API_URL, GitHubAsyncClient
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import User
from workflow_actions.credentials import get_github_credential
from workflow_actions.permissions import require_actions_permission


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
        if message["op"] == "credential":
            return {"handle": self.handle}
        route = re.fullmatch(
            re.escape(GITHUB_API_URL) + r"(?P<path>/repos/(?P<repo>[A-Za-z0-9-]+/(?!\.{1,2}/)[A-Za-z0-9_.-]+)"
            r"/(?:actions/(?:workflows/(?P<workflow>[A-Za-z0-9_.-]+\.ya?ml)/dispatches"
            r"|runs/[1-9][0-9]*/(?P<run_action>cancel|force-cancel|rerun|rerun-failed-jobs))"
            r"|(?P<comment>issues/[1-9][0-9]*/comments)))",
            message.get("url", ""),
        )
        if (message["op"] != "request" or message.get("method") != "POST"
                or message.get("authorization") != "Bearer " + self.handle
                or route is None):
            raise ValueError("请使用本次运行的 GITHUB_TOKEN 调用工作流触发、取消、重跑或 PR 评论接口")
        payload = message.get("json")
        if route["workflow"] and not isinstance(payload, dict):
            raise ValueError("workflow dispatch 请求体必须为 JSON 对象")
        if route["comment"] and (
            not isinstance(payload, dict) or not isinstance(payload.get("body"), str) or not payload["body"].strip()
        ):
            raise ValueError("评论请求需要非空的 body 字段")
        rerun_payload = None
        if route["run_action"] in ("cancel", "force-cancel") and payload not in (None, {}):
            raise ValueError("取消工作流请求无需提供请求体")
        if route["run_action"] in ("rerun", "rerun-failed-jobs") and payload not in (None, {}):
            if (
                not isinstance(payload, dict)
                or set(payload) != {"enable_debug_logging"}
                or not isinstance(payload["enable_debug_logging"], bool)
            ):
                raise ValueError("重跑工作流请求体仅支持布尔字段 enable_debug_logging")
            rerun_payload = {"enable_debug_logging": payload["enable_debug_logging"]}
        async with GitHubAsyncClient(audit_source="workflow_actions", credential=credential,
                                     headers={"Accept": "application/vnd.github+json",
                                              "X-GitHub-Api-Version": "2022-11-28"},
                                     timeout=30.0, verify=True) as client:
            if route["workflow"]:
                response = await client.request("POST", route["path"], json={**payload, "return_run_details": True})
            elif route["comment"]:
                response = await client.request("POST", route["path"], json={"body": payload["body"]})
            elif rerun_payload is not None:
                response = await client.request("POST", route["path"], json=rerun_payload)
            else:
                response = await client.request("POST", route["path"])
        if route["workflow"] and response.is_success:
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
        return {"status": response.status_code, "body": response.text if route["comment"] else response.text[:4096]}
