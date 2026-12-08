import asyncio
from contextlib import contextmanager
from datetime import UTC, datetime
import json
import unittest

from fastapi import Depends

from core.deps import (
    CurrentUser,
    get_unit_of_work,
    get_user_service,
    require_roles,
)
from main import create_app
from models.user import User
from models.user_session import UserSession
from schemas.common import ApiResponse
from service.user_service import UserService, _hash_password as hash_password


class _InMemoryUserDAO:
    def __init__(self, users: list[User]):
        self._next_id = max((user.id for user in users), default=0) + 1
        self._by_id = {user.id: user for user in users}

    def find_by_username(self, username: str) -> User | None:
        for user in self._by_id.values():
            if user.username == username:
                return user
        return None

    def find_by_id(self, user_id: int) -> User | None:
        return self._by_id.get(user_id)

    def find_by_email(self, email: str) -> User | None:
        for user in self._by_id.values():
            if user.email and user.email.lower() == email.lower():
                return user
        return None

    def find_by_login_identifier(self, identifier: str) -> User | None:
        return self.find_by_username(identifier) or self.find_by_email(identifier)

    def exists_by_role(self, role: str) -> bool:
        return any(user.role == role for user in self._by_id.values())

    def list_paginated(
        self,
        *,
        offset: int,
        limit: int,
        keyword: str | None = None,
        role: str | None = None,
    ) -> tuple[list[User], int]:
        items = sorted(self._by_id.values(), key=lambda u: u.id)
        if keyword:
            needle = keyword.lower()
            items = [u for u in items if needle in u.username.lower()]
        if role:
            items = [u for u in items if u.role == role]
        return items[offset : offset + limit], len(items)

    def add(self, user: User) -> None:
        if user.id is None:
            user.id = self._next_id
            self._next_id += 1
        if user.created_at is None:
            user.created_at = datetime.now(UTC)
        self._by_id[user.id] = user

    def flush(self) -> None:
        return None


class _InMemorySessionDAO:
    def __init__(self, users: _InMemoryUserDAO):
        self._users = users
        self._sessions: dict[str, UserSession] = {}

    def add(self, session_record: UserSession) -> None:
        self._sessions[session_record.token_hash] = session_record

    def find_user(self, token_hash: str, now: datetime) -> User | None:
        record = self._sessions.get(token_hash)
        if record is None or record.expires_at <= now:
            return None
        return self._users.find_by_id(record.user_id)

    def delete(self, token_hash: str) -> None:
        self._sessions.pop(token_hash, None)

    def delete_by_user_id(
        self, user_id: int, *, exclude_token_hash: str | None = None
    ) -> None:
        for token_hash in list(self._sessions.keys()):
            record = self._sessions[token_hash]
            if record.user_id == user_id and token_hash != exclude_token_hash:
                del self._sessions[token_hash]


async def _asgi_request(
    app,
    method: str,
    path: str,
    *,
    json_body: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, list[str]], dict]:
    raw_body = json.dumps(json_body).encode("utf-8") if json_body is not None else b""
    req_headers: list[tuple[bytes, bytes]] = []
    if json_body is not None:
        req_headers.append((b"content-type", b"application/json"))
    for key, value in (headers or {}).items():
        req_headers.append((key.lower().encode("latin-1"), value.encode("latin-1")))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("latin-1"),
        "query_string": b"",
        "headers": req_headers,
        "client": ("127.0.0.1", 12345),
        "server": ("127.0.0.1", 8009),
    }

    sent_body = False

    async def receive():
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": raw_body, "more_body": False}
        return {"type": "http.request", "body": b"", "more_body": False}

    status_code = 0
    response_headers: dict[str, list[str]] = {}
    body_chunks: list[bytes] = []

    async def send(message):
        nonlocal status_code
        if message["type"] == "http.response.start":
            status_code = message["status"]
            for name, val in message.get("headers", []):
                key = name.decode("latin-1").lower()
                response_headers.setdefault(key, []).append(val.decode("latin-1"))
        elif message["type"] == "http.response.body":
            body_chunks.append(message.get("body", b""))

    await app(scope, receive, send)
    payload = json.loads(b"".join(body_chunks).decode("utf-8"))
    return status_code, response_headers, payload


class FrameworkAndAuthTest(unittest.TestCase):
    admin_password_hash: str
    member_password_hash: str

    @classmethod
    def setUpClass(cls) -> None:
        cls.admin_password_hash = hash_password("SuperSecret123!")
        cls.member_password_hash = hash_password("MemberPass123!")

    def setUp(self) -> None:
        now = datetime.now(UTC)
        self.admin = User(
            id=1,
            username="admin",
            password_hash=self.admin_password_hash,
            role="admin",
            is_active=True,
            created_at=now,
        )
        self.member = User(
            id=2,
            username="member",
            password_hash=self.member_password_hash,
            role="user",
            is_active=True,
            created_at=now,
        )
        self.user_dao = _InMemoryUserDAO([self.admin, self.member])
        self.session_dao = _InMemorySessionDAO(self.user_dao)
        self.user_service = UserService(self.user_dao, self.session_dao)

        class _FakeBundle:
            def __init__(self, users, sessions):
                self.users = users
                self.sessions = sessions
                self.verification_codes = None

            def detach(self, _obj):
                return None

        class _FakeUoW:
            def __init__(self, bundle):
                self._bundle = bundle

            @contextmanager
            def transaction(self):
                yield self._bundle

            @contextmanager
            def readonly(self):
                yield self._bundle

        self.uow = _FakeUoW(_FakeBundle(self.user_dao, self.session_dao))

        self.app = create_app()
        self.app.dependency_overrides[get_unit_of_work] = lambda: self.uow
        self.app.dependency_overrides[get_user_service] = lambda: self.user_service

        @self.app.get("/api/v1/test/admin-only")
        def admin_only(_user: User = Depends(require_roles("admin"))) -> ApiResponse[str]:
            return ApiResponse[str].ok(data="secret")

        @self.app.get("/api/v1/test/boom")
        def boom(_user: CurrentUser):
            raise RuntimeError("sensitive internal detail")

    def _request(self, method: str, path: str, **kwargs):
        return asyncio.run(_asgi_request(self.app, method, path, **kwargs))

    def _login(self, username: str, password: str) -> str:
        status, headers, _body = self._request(
            "POST",
            "/api/v1/auth/login",
            json_body={"username": username, "password": password},
            headers={"X-Dashboard-Request": "1"},
        )
        self.assertEqual(status, 200)
        return headers["set-cookie"][0].split(";", 1)[0]

    def test_csrf_required_on_login(self) -> None:
        status, headers, body = self._request(
            "POST",
            "/api/v1/auth/login",
            json_body={"username": "admin", "password": "SuperSecret123!"},
            headers={"X-Request-ID": "req-csrf-1"},
        )
        self.assertEqual(status, 403)
        self.assertEqual(body["code"], "auth.csrf_check_failed")
        self.assertEqual(body["request_id"], "req-csrf-1")
        self.assertEqual(headers["x-request-id"], ["req-csrf-1"])
        self.assertEqual(headers["cache-control"], ["no-store"])

    def test_validation_error_unified_and_sanitized(self) -> None:
        status, _headers, body = self._request(
            "POST",
            "/api/v1/auth/login",
            json_body={"username": "", "password": ""},
            headers={"X-Dashboard-Request": "1", "Accept-Language": "en-US"},
        )
        self.assertEqual(status, 422)
        self.assertEqual(body["code"], "common.validation_error")
        self.assertEqual(body["message"], "Request validation failed.")
        self.assertTrue(body["request_id"])
        self.assertIsInstance(body["data"], list)
        self.assertGreaterEqual(len(body["data"]), 1)
        for item in body["data"]:
            self.assertNotIn("input", item)

    def test_not_found_unified(self) -> None:
        status, headers, body = self._request(
            "GET",
            "/api/v1/does-not-exist",
            headers={"Accept-Language": "zh-CN"},
        )
        self.assertEqual(status, 404)
        self.assertEqual(body["code"], "common.not_found")
        self.assertEqual(body["message"], "请求的资源不存在。")
        self.assertEqual(headers["x-request-id"], [body["request_id"]])

    def test_full_auth_lifecycle_and_protected_routes(self) -> None:
        # 1. Unauthenticated access to protected route -> 401
        status, _headers, body = self._request("GET", "/api/v1/auth/me")
        self.assertEqual(status, 401)
        self.assertEqual(body["code"], "auth.login_required")

        # 2. Login as member -> 200 + Set-Cookie with Path=/api
        status, headers, body = self._request(
            "POST",
            "/api/v1/auth/login",
            json_body={"username": "member", "password": "MemberPass123!"},
            headers={"X-Dashboard-Request": "1"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["code"], "ok")
        set_cookie = headers["set-cookie"][0]
        self.assertIn("Path=/api", set_cookie)
        self.assertIn("HttpOnly", set_cookie)
        cookie_pair = set_cookie.split(";", 1)[0]

        # 3. /api/v1/auth/me -> 200 with user info and permissions
        status, _headers, body = self._request(
            "GET",
            "/api/v1/auth/me",
            headers={"Cookie": cookie_pair},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["data"]["username"], "member")
        self.assertEqual(body["data"]["role"], "user")
        self.assertNotIn("system.users:manage", body["data"]["permissions"])

        # 4. Role / permission guard rejects non-admin with 403
        status, _headers, body = self._request(
            "GET",
            "/api/v1/test/admin-only",
            headers={"Cookie": cookie_pair},
        )
        self.assertEqual(status, 403)
        self.assertEqual(body["code"], "auth.forbidden")

        status, _headers, body = self._request(
            "GET",
            "/api/v1/users",
            headers={"Cookie": cookie_pair},
        )
        self.assertEqual(status, 403)
        self.assertEqual(body["code"], "auth.forbidden")

        # 6. Unhandled exception returns unified 500 without leaking internals
        status, headers, body = self._request(
            "GET",
            "/api/v1/test/boom",
            headers={"Cookie": cookie_pair, "X-Request-ID": "req-boom-1"},
        )
        self.assertEqual(status, 500)
        self.assertEqual(body["code"], "common.internal_error")
        self.assertEqual(body["request_id"], "req-boom-1")
        self.assertEqual(headers["x-request-id"], ["req-boom-1"])
        self.assertNotIn("sensitive internal detail", json.dumps(body))

        # 7. Logout invalidates session
        status, _headers, body = self._request(
            "POST",
            "/api/v1/auth/logout",
            headers={"Cookie": cookie_pair, "X-Dashboard-Request": "1"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["code"], "ok")

        status, _headers, body = self._request(
            "GET",
            "/api/v1/auth/me",
            headers={"Cookie": cookie_pair},
        )
        self.assertEqual(status, 401)
        self.assertEqual(body["code"], "auth.login_required")

    def test_user_management_and_password_change(self) -> None:
        admin_cookie = self._login("admin", "SuperSecret123!")

        # Admin /me includes system.users:manage
        status, _headers, body = self._request(
            "GET", "/api/v1/auth/me", headers={"Cookie": admin_cookie}
        )
        self.assertEqual(status, 200)
        self.assertIn("system.users:manage", body["data"]["permissions"])

        # Create maintainer user
        status, _headers, body = self._request(
            "POST",
            "/api/v1/users",
            json_body={
                "username": "alice",
                "password": "AlicePassword1!",
                "role": "maintainer",
            },
            headers={"Cookie": admin_cookie, "X-Dashboard-Request": "1"},
        )
        self.assertEqual(status, 200)
        alice_id = body["data"]["id"]
        self.assertEqual(body["data"]["role"], "maintainer")

        # Maintainer logs in and checks permissions
        alice_cookie = self._login("alice", "AlicePassword1!")
        status, _headers, body = self._request(
            "GET", "/api/v1/auth/me", headers={"Cookie": alice_cookie}
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["data"]["role"], "maintainer")
        self.assertNotIn("system.users:manage", body["data"]["permissions"])

        # Alice changes her own password
        status, _headers, body = self._request(
            "POST",
            "/api/v1/auth/password",
            json_body={
                "current_password": "WrongPassword1!",
                "new_password": "NewAlicePass1!",
            },
            headers={"Cookie": alice_cookie, "X-Dashboard-Request": "1"},
        )
        self.assertEqual(status, 401)
        self.assertEqual(body["code"], "auth.invalid_current_password")

        status, _headers, body = self._request(
            "POST",
            "/api/v1/auth/password",
            json_body={
                "current_password": "AlicePassword1!",
                "new_password": "NewAlicePass1!",
            },
            headers={"Cookie": alice_cookie, "X-Dashboard-Request": "1"},
        )
        self.assertEqual(status, 200)

        # Admin cannot disable self
        status, _headers, body = self._request(
            "PATCH",
            f"/api/v1/users/{self.admin.id}",
            json_body={"is_active": False},
            headers={"Cookie": admin_cookie, "X-Dashboard-Request": "1"},
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["code"], "user.cannot_modify_self")

        # Admin disables Alice -> Alice's session is immediately revoked
        status, _headers, body = self._request(
            "PATCH",
            f"/api/v1/users/{alice_id}",
            json_body={"is_active": False},
            headers={"Cookie": admin_cookie, "X-Dashboard-Request": "1"},
        )
        self.assertEqual(status, 200)
        self.assertFalse(body["data"]["is_active"])

        status, _headers, body = self._request(
            "GET", "/api/v1/auth/me", headers={"Cookie": alice_cookie}
        )
        self.assertEqual(status, 401)
        self.assertEqual(body["code"], "auth.login_required")


if __name__ == "__main__":
    unittest.main()
