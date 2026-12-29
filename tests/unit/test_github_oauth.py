"""GitHub OAuth2 登录、配置加密存储与手动绑定/解绑单元测试。"""
from __future__ import annotations

import os
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlparse

os.environ.setdefault("JWT_SECRET", "test-secret-for-github-oauth-unit-tests-123456")
os.environ.setdefault("DATABASE_URL", "mysql+aiomysql://root:test@127.0.0.1:3306/vllm_test")

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from api.v1 import auth as auth_api
from api.v1 import system_config as system_config_api
from api.v1 import users as users_api
from iam.models import IAM_TABLES
from iam.sessions import begin_session
from infrastructure.core.rate_limiter import _rate_store
from infrastructure.core.security import hash_password
from infrastructure.db.base import get_db
from infrastructure.persistence.models import (
    ActionsModulePermission,
    Base,
    ProjectDashboardConfig,
    TokenBlacklist,
    User,
    UserLoginLog,
    UserOAuthAccount,
)
from services.github_oauth import (
    GITHUB_OAUTH_CONFIG_KEY,
    GitHubIdentity,
    user_has_local_password,
)


class _AsyncSessionShim:
    """Thin async adapter over stdlib sqlite3 SQLAlchemy Session for fast unit tests."""

    def __init__(self, sync_session: Session):
        self._s = sync_session

    def add(self, instance):
        self._s.add(instance)

    def add_all(self, instances):
        self._s.add_all(instances)

    async def execute(self, statement, params=None):
        return self._s.execute(statement, params or {})

    async def flush(self):
        self._s.flush()

    async def commit(self):
        self._s.commit()

    async def rollback(self):
        self._s.rollback()

    async def refresh(self, instance):
        self._s.refresh(instance)

    async def delete(self, instance):
        self._s.delete(instance)

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        self._s.close()


@pytest_asyncio.fixture
async def oauth_env(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    tables = [
        User.__table__,
        UserOAuthAccount.__table__,
        UserLoginLog.__table__,
        TokenBlacklist.__table__,
        ActionsModulePermission.__table__,
        *IAM_TABLES,
        ProjectDashboardConfig.__table__,
    ]
    Base.metadata.create_all(engine, tables=tables)
    sync_factory = sessionmaker(bind=engine, expire_on_commit=False)

    def session_factory():
        return _AsyncSessionShim(sync_factory())

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app = FastAPI()
    app.include_router(auth_api.router, prefix="/api/v1/auth")
    app.include_router(users_api.router, prefix="/api/v1/users")
    app.include_router(system_config_api.router, prefix="/api/v1/system/config")
    app.dependency_overrides[get_db] = override_get_db

    _rate_store.clear()

    async with session_factory() as session:
        super_admin = User(
            username="rootadmin",
            email="root@example.com",
            password_hash=hash_password("SuperPass123"),
            role="super_admin",
            is_active=True,
        )
        existing_user = User(
            username="alice",
            email="alice@example.com",
            password_hash=hash_password("AlicePass123"),
            role="user",
            is_active=True,
        )
        session.add_all([super_admin, existing_user])
        await session.commit()
        await session.refresh(super_admin)
        await session.refresh(existing_user)

        admin_token = (await begin_session(session, super_admin))["access_token"]
        alice_token = (await begin_session(session, existing_user))["access_token"]

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:3100") as client:
        yield {
            "client": client,
            "session_factory": session_factory,
            "admin_token": admin_token,
            "alice_token": alice_token,
            "alice_id": existing_user.id,
            "monkeypatch": monkeypatch,
        }

    engine.dispose()


@pytest.mark.asyncio
async def test_github_oauth_db_config_and_encryption(oauth_env):
    client: AsyncClient = oauth_env["client"]
    admin_headers = {"Authorization": f"Bearer {oauth_env['admin_token']}"}
    alice_headers = {"Authorization": f"Bearer {oauth_env['alice_token']}"}

    # Disabled by default
    resp = await client.get("/api/v1/auth/github/status")
    assert resp.status_code == 200
    assert resp.json() == {"enabled": False}

    # Non-super-admin rejected
    resp = await client.get("/api/v1/system/config/github-oauth", headers=alice_headers)
    assert resp.status_code == 403

    # Enabling without client_id/secret fails
    resp = await client.put(
        "/api/v1/system/config/github-oauth",
        headers=admin_headers,
        json={"enabled": True, "client_id": "cid-123"},
    )
    assert resp.status_code == 400

    # Save valid encrypted config
    resp = await client.put(
        "/api/v1/system/config/github-oauth",
        headers=admin_headers,
        json={
            "enabled": True,
            "client_id": "Ov23liTestClientId",
            "client_secret": "super-secret-value-xyz",
            "redirect_uri": "http://127.0.0.1:3100/auth/github/callback",
            "allowed_orgs": ["vllm-ascend", "VLLM-ASCEND", " vllm-project "],
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["enabled"] is True
    assert body["client_id"] == "Ov23liTestClientId"
    assert body["client_secret_configured"] is True
    assert "client_secret" not in body
    assert body["allowed_orgs"] == ["vllm-ascend", "vllm-project"]

    # Verify DB stores ciphertext, never plaintext
    async with oauth_env["session_factory"]() as db:
        row = (
            await db.execute(
                select(ProjectDashboardConfig).where(
                    ProjectDashboardConfig.config_key == GITHUB_OAUTH_CONFIG_KEY
                )
            )
        ).scalar_one()
        encrypted = row.config_value["client_secret_encrypted"]
        assert encrypted and "super-secret-value-xyz" not in encrypted

    # Status now enabled
    status_resp = await client.get("/api/v1/auth/github/status")
    assert status_resp.json() == {"enabled": True}

    # Updating without secret preserves existing secret
    resp = await client.put(
        "/api/v1/system/config/github-oauth",
        headers=admin_headers,
        json={"allowed_orgs": []},
    )
    assert resp.status_code == 200
    assert resp.json()["client_secret_configured"] is True
    assert resp.json()["allowed_orgs"] == []


@pytest.mark.asyncio
async def test_github_login_auto_registers_without_email_linking_and_prevents_state_replay(oauth_env):
    client: AsyncClient = oauth_env["client"]
    monkeypatch = oauth_env["monkeypatch"]
    admin_headers = {"Authorization": f"Bearer {oauth_env['admin_token']}"}

    await client.put(
        "/api/v1/system/config/github-oauth",
        headers=admin_headers,
        json={
            "enabled": True,
            "client_id": "Ov23liTestClientId",
            "client_secret": "super-secret-value-xyz",
        },
    )

    # Authorize
    auth_resp = await client.post(
        "/api/v1/auth/github/authorize",
        json={
            "redirect_uri": "http://127.0.0.1:3100/auth/github/callback",
            "next_path": "/models",
        },
    )
    assert auth_resp.status_code == 200
    authorize_url = auth_resp.json()["authorize_url"]
    assert "client_id=Ov23liTestClientId" in authorize_url
    assert "code_challenge_method=S256" in authorize_url
    state = parse_qs(urlparse(authorize_url).query)["state"][0]

    # Mock GitHub returning same email & login as existing local user "alice"
    monkeypatch.setattr(
        auth_api,
        "exchange_code_for_access_token",
        AsyncMock(return_value="gho_mock_oauth_token"),
    )
    monkeypatch.setattr(
        auth_api,
        "fetch_github_identity",
        AsyncMock(
            return_value=GitHubIdentity(
                provider_user_id="99887766",
                login="alice",
                email="alice@example.com",
                avatar_url="https://avatars.githubusercontent.com/u/99887766",
            )
        ),
    )

    cb_resp = await client.post(
        "/api/v1/auth/github/callback",
        json={"code": "code-abc", "state": state},
    )
    assert cb_resp.status_code == 200
    cb_data = cb_resp.json()
    assert cb_data["mode"] == "login"
    assert cb_data["created"] is True
    assert cb_data["next_path"] == "/models"
    assert cb_data["access_token"]

    # Replay of same state MUST fail
    replay_resp = await client.post(
        "/api/v1/auth/github/callback",
        json={"code": "code-abc", "state": state},
    )
    assert replay_resp.status_code == 400

    # Verify new account was created (NOT merged into existing alice!)
    me_resp = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {cb_data['access_token']}"},
    )
    assert me_resp.status_code == 200
    me = me_resp.json()
    assert me["id"] != oauth_env["alice_id"]
    assert me["username"] == "alice_2"
    assert me["email"] is None  # did not collide with existing alice@example.com
    assert me["has_password"] is False
    assert me["github_login"] == "alice"

    # Unbinding without setting a local password is blocked
    unbind_blocked = await client.delete(
        "/api/v1/auth/github/bind",
        headers={"Authorization": f"Bearer {cb_data['access_token']}"},
    )
    assert unbind_blocked.status_code == 400

    # Setting initial local password without old_password succeeds
    set_pwd = await client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {cb_data['access_token']}"},
        json={"new_password": "NewLocalPassword123"},
    )
    assert set_pwd.status_code == 200

    # Changing credentials revokes both halves of the old session.
    stale = await client.post("/api/v1/auth/refresh", headers={"Authorization": f"Bearer {cb_data['refresh_token']}"})
    assert stale.status_code == 401
    new_login = await client.post(
        "/api/v1/auth/login", json={"username": me["username"], "password": "NewLocalPassword123"},
    )
    assert new_login.status_code == 200
    unbind_ok = await client.delete(
        "/api/v1/auth/github/bind",
        headers={"Authorization": f"Bearer {new_login.json()['access_token']}"},
    )
    assert unbind_ok.status_code == 200


@pytest.mark.asyncio
async def test_github_manual_bind_and_allowed_orgs(oauth_env):
    client: AsyncClient = oauth_env["client"]
    monkeypatch = oauth_env["monkeypatch"]
    admin_headers = {"Authorization": f"Bearer {oauth_env['admin_token']}"}
    alice_headers = {"Authorization": f"Bearer {oauth_env['alice_token']}"}

    await client.put(
        "/api/v1/system/config/github-oauth",
        headers=admin_headers,
        json={
            "enabled": True,
            "client_id": "Ov23liTestClientId",
            "client_secret": "super-secret-value-xyz",
            "allowed_orgs": ["vllm-ascend"],
        },
    )

    # Existing user alice initiates bind
    bind_auth = await client.post(
        "/api/v1/auth/github/bind/authorize",
        headers=alice_headers,
        json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback", "next_path": "/"},
    )
    assert bind_auth.status_code == 200
    bind_state = parse_qs(urlparse(bind_auth.json()["authorize_url"]).query)["state"][0]

    monkeypatch.setattr(
        auth_api,
        "exchange_code_for_access_token",
        AsyncMock(return_value="gho_alice_token"),
    )
    monkeypatch.setattr(
        auth_api,
        "fetch_github_identity",
        AsyncMock(
            return_value=GitHubIdentity(
                provider_user_id="554433",
                login="alice-gh",
                email="alice-gh@example.com",
                avatar_url="https://avatars.githubusercontent.com/u/554433",
                orgs=["other-org"],
            )
        ),
    )

    # Bind succeeds with alice's token
    bind_cb = await client.post(
        "/api/v1/auth/github/callback",
        headers=alice_headers,
        json={"code": "bind-code", "state": bind_state},
    )
    assert bind_cb.status_code == 200
    assert bind_cb.json()["mode"] == "bind"
    assert bind_cb.json()["github_login"] == "alice-gh"

    # Login with non-member org is rejected (403)
    login_auth = await client.post(
        "/api/v1/auth/github/authorize",
        json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback"},
    )
    login_state = parse_qs(urlparse(login_auth.json()["authorize_url"]).query)["state"][0]
    denied = await client.post(
        "/api/v1/auth/github/callback",
        json={"code": "login-code-1", "state": login_state},
    )
    assert denied.status_code == 403

    # Login with allowed org signs into bound user alice (no duplicate user created)
    monkeypatch.setattr(
        auth_api,
        "fetch_github_identity",
        AsyncMock(
            return_value=GitHubIdentity(
                provider_user_id="554433",
                login="alice-gh-renamed",
                email="alice-gh@example.com",
                avatar_url="https://avatars.githubusercontent.com/u/554433",
                orgs=["vLLM-Ascend"],
            )
        ),
    )
    login_auth2 = await client.post(
        "/api/v1/auth/github/authorize",
        json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback"},
    )
    login_state2 = parse_qs(urlparse(login_auth2.json()["authorize_url"]).query)["state"][0]
    ok_resp = await client.post(
        "/api/v1/auth/github/callback",
        json={"code": "login-code-2", "state": login_state2},
    )
    assert ok_resp.status_code == 200
    assert ok_resp.json()["created"] is False

    # Verify /auth/me shows updated GitHub handle and has_password=True
    me_resp = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {ok_resp.json()['access_token']}"},
    )
    assert me_resp.json()["id"] == oauth_env["alice_id"]
    assert me_resp.json()["github_login"] == "alice-gh-renamed"
    assert me_resp.json()["has_password"] is True

    # Verify /users list also exposes github_login
    users_resp = await client.get("/api/v1/users", headers=admin_headers)
    assert users_resp.status_code == 200
    alice_row = next(u for u in users_resp.json() if u["id"] == oauth_env["alice_id"])
    assert alice_row["github_login"] == "alice-gh-renamed"

    # Verify DB binding row exists and user_has_local_password works
    async with oauth_env["session_factory"]() as db:
        user_obj = (await db.execute(select(User).where(User.id == oauth_env["alice_id"]))).scalar_one()
        assert user_has_local_password(user_obj) is True
        binding = (
            await db.execute(
                select(UserOAuthAccount).where(UserOAuthAccount.user_id == oauth_env["alice_id"])
            )
        ).scalar_one()
        assert binding.provider_login == "alice-gh-renamed"


def test_client_ip_peels_trusted_proxy_hops_and_prevents_spoofing(monkeypatch):
    from types import SimpleNamespace

    from infrastructure.core.config import settings

    def _req(xff: str | None, host: str = "172.18.0.5"):
        headers = {"X-Forwarded-For": xff} if xff is not None else {}
        return SimpleNamespace(headers=headers, client=SimpleNamespace(host=host))

    monkeypatch.setattr(settings, "AUTH_TRUSTED_PROXY_IPS", "")
    monkeypatch.setattr(settings, "AUTH_TRUSTED_PROXY_HOPS", 1)

    # Production 2-hop chain: <client>, <outer-gateway> -> real client IP
    assert auth_api._client_ip(_req("203.0.113.10, 198.51.100.1")) == "203.0.113.10"
    # Spoofed leading entry behind gateway: <spoofed>, <real-client>, <outer-gateway> -> real client IP
    assert auth_api._client_ip(_req("192.0.2.99, 203.0.113.10, 198.51.100.1")) == "203.0.113.10"
    # Single-proxy deployment: <real-client> -> real client IP
    assert auth_api._client_ip(_req("203.0.113.10")) == "203.0.113.10"
    # Direct request without X-Forwarded-For -> peer address
    assert auth_api._client_ip(_req(None, "203.0.113.22")) == "203.0.113.22"

    # Explicit trusted proxy IP/CIDR allowlist strips matching trailing hops
    monkeypatch.setattr(settings, "AUTH_TRUSTED_PROXY_IPS", "198.51.100.1, 10.0.0.0/8")
    assert auth_api._client_ip(_req("192.0.2.99, 203.0.113.10, 198.51.100.1")) == "203.0.113.10"
    assert auth_api._client_ip(_req("203.0.113.10, 10.1.2.3, 198.51.100.1")) == "203.0.113.10"


@pytest.mark.asyncio
async def test_github_oauth_rate_limit_isolates_distinct_clients_behind_shared_gateway(oauth_env):
    from infrastructure.core.config import settings

    client: AsyncClient = oauth_env["client"]
    monkeypatch = oauth_env["monkeypatch"]
    admin_headers = {"Authorization": f"Bearer {oauth_env['admin_token']}"}

    await client.put(
        "/api/v1/system/config/github-oauth",
        headers=admin_headers,
        json={
            "enabled": True,
            "client_id": "Ov23liTestRateLimit",
            "client_secret": "rate-limit-secret-123",
            "redirect_uri": "http://127.0.0.1:3100/auth/github/callback",
        },
    )

    monkeypatch.setattr(settings, "AUTH_TRUSTED_PROXY_IPS", "")
    monkeypatch.setattr(settings, "AUTH_TRUSTED_PROXY_HOPS", 1)
    monkeypatch.setattr(settings, "AUTH_RATE_LIMIT_OAUTH_MAX", 2)
    _rate_store.clear()

    # 5 distinct clients arriving via the same outer gateway IP must each get their own bucket
    for idx in range(1, 6):
        resp = await client.post(
            "/api/v1/auth/github/authorize",
            headers={"X-Forwarded-For": f"203.0.113.{idx}, 198.51.100.1"},
            json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback"},
        )
        assert resp.status_code == 200

    # Same single client exceeding AUTH_RATE_LIMIT_OAUTH_MAX=2 IS rate-limited (429)
    ok2 = await client.post(
        "/api/v1/auth/github/authorize",
        headers={"X-Forwarded-For": "203.0.113.1, 198.51.100.1"},
        json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback"},
    )
    assert ok2.status_code == 200
    limited = await client.post(
        "/api/v1/auth/github/authorize",
        headers={"X-Forwarded-For": "203.0.113.1, 198.51.100.1"},
        json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback"},
    )
    assert limited.status_code == 429


@pytest.mark.asyncio
async def test_github_oauth_retries_transient_connect_errors(monkeypatch):
    import httpx

    from services import github_oauth

    monkeypatch.setattr(github_oauth, "_OAUTH_CONNECT_RETRY_DELAYS", (0.0, 0.0))

    token_calls = 0

    class _FakeTokenClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, **kwargs):
            nonlocal token_calls
            token_calls += 1
            if token_calls == 1:
                raise httpx.ConnectError("transient connect failure")
            return httpx.Response(200, json={"access_token": "oauth_retry_token_placeholder"})

    monkeypatch.setattr(github_oauth.httpx, "AsyncClient", _FakeTokenClient)
    cfg = github_oauth.GitHubOAuthConfig(
        enabled=True,
        client_id="cid",
        client_secret="csec",
    )
    token = await github_oauth.exchange_code_for_access_token(
        cfg,
        code="abc",
        redirect_uri="https://example.invalid/auth/github/callback",
        code_verifier="ver",
    )
    assert token == "oauth_retry_token_placeholder"
    assert token_calls == 2

    user_calls = 0
    email_calls = 0

    class _FakeApiClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, path, **kwargs):
            nonlocal user_calls, email_calls
            if path == "/user":
                user_calls += 1
                if user_calls == 1:
                    raise httpx.ConnectTimeout("transient timeout")
                return httpx.Response(200, json={"id": 999001, "login": "retry-user"})
            if path == "/user/emails":
                email_calls += 1
                raise httpx.ConnectError("emails endpoint flaky")
            raise AssertionError(f"unexpected path {path}")

    monkeypatch.setattr(github_oauth, "GitHubAsyncClient", _FakeApiClient)
    identity = await github_oauth.fetch_github_identity("oauth_retry_token_placeholder", fetch_orgs=False)
    assert identity.provider_user_id == "999001"
    assert identity.login == "retry-user"
    assert identity.email is None
    assert user_calls == 2
    assert email_calls == 3


@pytest.mark.asyncio
async def test_password_hashing_runs_off_event_loop_thread():
    import threading

    from infrastructure.core import security

    main_thread_id = threading.get_ident()
    observed_threads: list[int] = []

    orig_hash = security.hash_password
    orig_verify = security.verify_password

    def _spy_hash(password: str) -> str:
        observed_threads.append(threading.get_ident())
        return orig_hash(password)

    def _spy_verify(plain: str, hashed: str) -> bool:
        observed_threads.append(threading.get_ident())
        return orig_verify(plain, hashed)

    security.hash_password = _spy_hash  # type: ignore[assignment]
    security.verify_password = _spy_verify  # type: ignore[assignment]
    try:
        hashed = await security.hash_password_async("ThreadOffloadPass#123")
        assert await security.verify_password_async("ThreadOffloadPass#123", hashed) is True
        assert await security.verify_password_async("WrongPass#123", hashed) is False
    finally:
        security.hash_password = orig_hash  # type: ignore[assignment]
        security.verify_password = orig_verify  # type: ignore[assignment]

    assert len(observed_threads) == 3
    assert all(tid != main_thread_id for tid in observed_threads)


@pytest.mark.asyncio
async def test_github_oauth_shared_transport_reuses_pool_without_closing_or_sharing_cookies():
    import httpx

    from services import github_oauth

    await github_oauth.close_github_oauth_http_clients()
    transport1 = github_oauth._get_shared_oauth_transport()
    transport2 = github_oauth._get_shared_oauth_transport()
    assert transport1 is transport2

    # Exiting a per-request AsyncClient must NOT close the shared pool carrier.
    async with httpx.AsyncClient(transport=transport1, verify=True) as client_a:
        client_a.cookies.set("session_cookie", "user_a_only")
    assert github_oauth._oauth_pool_client is not None
    assert github_oauth._oauth_pool_client.is_closed is False

    # Next per-request AsyncClient has an isolated cookie jar.
    async with httpx.AsyncClient(transport=transport2, verify=True) as client_b:
        assert "session_cookie" not in client_b.cookies

    # Explicit shutdown closes the underlying pool client.
    pool_ref = github_oauth._oauth_pool_client
    await github_oauth.close_github_oauth_http_clients()
    assert pool_ref.is_closed is True
    assert github_oauth._oauth_pool_client is None


@pytest.mark.asyncio
async def test_github_oauth_config_cache_and_invalidation(monkeypatch):
    from sqlalchemy.ext.asyncio import AsyncSession

    from services import github_oauth

    github_oauth.invalidate_github_oauth_config_cache()

    exec_calls = 0

    class _FakeRow:
        config_value = {
            "enabled": True,
            "client_id": "cached-cid",
            "client_secret_encrypted": "",
            "redirect_uri": "https://example.invalid/auth/github/callback",
            "allowed_orgs": ["vllm-ascend"],
        }

    class _FakeResult:
        def scalar_one_or_none(self):
            return _FakeRow()

    class _FakeAsyncSession(AsyncSession):
        def __init__(self):
            self._fake_bind = object()

        def get_bind(self, *args, **kwargs):
            return self._fake_bind

        async def execute(self, *args, **kwargs):
            nonlocal exec_calls
            exec_calls += 1
            return _FakeResult()

    fake_db = _FakeAsyncSession()
    cfg1 = await github_oauth.load_github_oauth_config(fake_db)
    cfg2 = await github_oauth.load_github_oauth_config(fake_db)
    assert cfg1.client_id == "cached-cid"
    assert cfg2.client_id == "cached-cid"
    assert exec_calls == 1

    # Mutating returned allowed_orgs must not corrupt the cached copy.
    cfg1.allowed_orgs.append("mutated-org")
    cfg3 = await github_oauth.load_github_oauth_config(fake_db)
    assert cfg3.allowed_orgs == ["vllm-ascend"]
    assert exec_calls == 1

    # Explicit invalidation forces a fresh DB read.
    github_oauth.invalidate_github_oauth_config_cache()
    await github_oauth.load_github_oauth_config(fake_db)
    assert exec_calls == 2
    github_oauth.invalidate_github_oauth_config_cache()


@pytest.mark.asyncio
async def test_fetch_github_identity_runs_profile_emails_orgs_in_parallel(monkeypatch):
    import asyncio
    import time

    import httpx

    from services import github_oauth

    in_flight = 0
    max_in_flight = 0

    class _ParallelApiClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, path, **kwargs):
            nonlocal in_flight, max_in_flight
            in_flight += 1
            max_in_flight = max(max_in_flight, in_flight)
            try:
                await asyncio.sleep(0.08)
                if path == "/user":
                    return httpx.Response(200, json={"id": 424242, "login": "parallel-user"})
                if path == "/user/emails":
                    return httpx.Response(
                        200,
                        json=[{"email": "parallel@example.invalid", "primary": True, "verified": True}],
                    )
                if path == "/user/orgs":
                    return httpx.Response(200, json=[{"login": "vllm-ascend"}])
                raise AssertionError(f"unexpected path {path}")
            finally:
                in_flight -= 1

    monkeypatch.setattr(github_oauth, "GitHubAsyncClient", _ParallelApiClient)
    started = time.perf_counter()
    identity = await github_oauth.fetch_github_identity("oauth_parallel_token_placeholder", fetch_orgs=True)
    elapsed = time.perf_counter() - started

    assert identity.provider_user_id == "424242"
    assert identity.login == "parallel-user"
    assert identity.email == "parallel@example.invalid"
    assert identity.orgs == ["vllm-ascend"]
    assert max_in_flight == 3
    assert elapsed < 0.20


@pytest.mark.asyncio
async def test_single_query_session_auth_enforces_token_blacklist(oauth_env):
    from datetime import UTC, datetime, timedelta

    from infrastructure.core.security import decode_token

    client: AsyncClient = oauth_env["client"]
    alice_token = oauth_env["alice_token"]
    alice_headers = {"Authorization": f"Bearer {alice_token}"}

    # Valid active session works
    ok_resp = await client.get("/api/v1/auth/me", headers=alice_headers)
    assert ok_resp.status_code == 200

    # Blacklisting the token's jti must immediately reject with 401 "Token 已被撤销"
    payload = decode_token(alice_token)
    assert payload is not None and payload.get("jti")
    async with oauth_env["session_factory"]() as db:
        db.add(
            TokenBlacklist(
                token_jti=str(payload["jti"]),
                expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=1),
            )
        )
        await db.commit()

    revoked_resp = await client.get("/api/v1/auth/me", headers=alice_headers)
    assert revoked_resp.status_code == 401
    assert "撤销" in revoked_resp.json()["detail"]


@pytest.mark.asyncio
async def test_pure_asgi_usage_tracking_middleware_tracks_and_excludes(monkeypatch):
    from api.middleware import usage_tracking
    from infrastructure.core.github_audit import github_actor
    from infrastructure.core.security import create_access_token

    recorded: list[dict[str, object]] = []
    monkeypatch.setattr(usage_tracking, "_enqueue_usage_record", recorded.append)

    app = FastAPI()
    app.add_middleware(usage_tracking.UsageTrackingMiddleware)

    @app.get("/api/v1/auth/me")
    async def _me():
        github_actor.set("leak-check-user")
        return {"ok": True}

    @app.get("/api/v1/auth/github/status")
    async def _gh_status():
        return {"enabled": True}

    token = create_access_token({"sub": "alice", "user_id": 77, "sid": "sid-1"})
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:3100") as client:
        r1 = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
        assert r1.status_code == 200
        assert github_actor.get() is None  # ContextVar reset cleanly

        # OAuth status route is excluded even if Authorization header is present
        r2 = await client.get("/api/v1/auth/github/status", headers={"Authorization": f"Bearer {token}"})
        assert r2.status_code == 200

    assert len(recorded) == 1
    assert recorded[0]["user_id"] == 77
    assert recorded[0]["request_path"] == "/api/v1/auth/me"
    assert recorded[0]["metadata_json"] == {"method": "GET", "status_code": 200}


def test_rate_limiter_throttles_expired_key_purge(monkeypatch):
    from infrastructure.core import rate_limiter

    rate_limiter._rate_store.clear()
    monkeypatch.setattr(rate_limiter, "_last_purge_at", 0.0)

    purge_calls = 0
    orig_purge = rate_limiter._purge_expired

    def _spy_purge(now: float) -> None:
        nonlocal purge_calls
        purge_calls += 1
        orig_purge(now)

    monkeypatch.setattr(rate_limiter, "_purge_expired", _spy_purge)

    # Rapid checks within the 60s purge window only trigger purge once
    fake_now = 1_700_000_000.0
    monkeypatch.setattr(rate_limiter.time, "time", lambda: fake_now)
    rate_limiter.check_rate_limit("203.0.113.10", "oauth_authorize")
    rate_limiter.check_rate_limit("203.0.113.11", "oauth_authorize")
    rate_limiter.check_rate_limit("203.0.113.12", "oauth_authorize")
    assert purge_calls == 1

    # After 60s elapse, purge runs again
    monkeypatch.setattr(rate_limiter.time, "time", lambda: fake_now + 61.0)
    rate_limiter.check_rate_limit("203.0.113.13", "oauth_authorize")
    assert purge_calls == 2
    rate_limiter._rate_store.clear()


@pytest.mark.asyncio
async def test_begin_session_prunes_expired_rows_by_pk_without_affecting_active_session(oauth_env):
    from datetime import UTC, datetime, timedelta

    from iam.models import AuthSession

    async with oauth_env["session_factory"]() as db:
        alice = (await db.execute(select(User).where(User.id == oauth_env["alice_id"]))).scalar_one()
        now = datetime.now(UTC).replace(tzinfo=None)
        db.add(
            AuthSession(
                sid="expired-sid-for-prune-test",
                user_id=alice.id,
                expires_at=now - timedelta(minutes=5),
            )
        )
        await db.commit()

        issued = await begin_session(db, alice)
        assert issued["access_token"]

        remaining = (
            await db.execute(select(AuthSession.sid).where(AuthSession.user_id == alice.id))
        ).scalars().all()
        assert "expired-sid-for-prune-test" not in remaining
        assert len(remaining) >= 1
