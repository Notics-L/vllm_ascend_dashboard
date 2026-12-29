"""用户头像存储（自定义头像优先 + GitHub 头像本地缓存）、SSRF 防护与 IAM 权限单元测试。"""
from __future__ import annotations

import os
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlparse

os.environ.setdefault("JWT_SECRET", "test-secret-for-user-avatar-unit-tests-0123456789")
os.environ.setdefault("DATABASE_URL", "mysql+aiomysql://root:test@127.0.0.1:3306/vllm_test")

import httpx
import pytest
import pytest_asyncio
from database.migrations import user_avatars as user_avatars_migration
from fastapi import Depends, FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, event, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from api.v1 import auth as auth_api
from api.v1 import system_config as system_config_api
from api.v1 import users as users_api
from iam import guard
from iam.catalog import PERMISSIONS, ROUTE_PERMISSIONS, builtin_permissions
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
    UserAvatar,
    UserLoginLog,
    UserOAuthAccount,
)
from services import user_avatar as avatar_service
from services.github_oauth import GitHubIdentity

# Valid minimal magic-byte payloads for each allowed image format
_TINY_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc`\x00\x00"
    b"\x00\x02\x00\x01\xe2!\xbc3\x00\x00\x00\x00IEND\xaeB`\x82"
)
_TINY_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
_TINY_GIF = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
_TINY_WEBP = b"RIFF\x14\x00\x00\x00WEBPVP8 \x08\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00"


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

    async def get(self, entity, ident):
        return self._s.get(entity, ident)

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
async def avatar_env(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    tables = [
        User.__table__,
        UserAvatar.__table__,
        UserOAuthAccount.__table__,
        UserLoginLog.__table__,
        TokenBlacklist.__table__,
        ActionsModulePermission.__table__,
        *IAM_TABLES,
        ProjectDashboardConfig.__table__,
    ]
    Base.metadata.create_all(engine, tables=tables)
    sync_factory = sessionmaker(bind=engine, expire_on_commit=False)

    executed_sql: list[str] = []

    @event.listens_for(engine, "before_cursor_execute")
    def _capture_sql(_conn, _cursor, statement, _params, _context, _executemany):
        executed_sql.append(statement)

    def session_factory():
        return _AsyncSessionShim(sync_factory())

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app = FastAPI(dependencies=[Depends(guard.authorize_request)])
    app.include_router(auth_api.router, prefix="/api/v1/auth")
    app.include_router(users_api.router, prefix="/api/v1/users")
    app.include_router(system_config_api.router, prefix="/api/v1/system/config")
    app.dependency_overrides[get_db] = override_get_db

    _rate_store.clear()

    async with session_factory() as session:
        super_admin = User(
            username="rootadmin",
            email="root@example.invalid",
            password_hash=hash_password("SuperPass123"),
            role="super_admin",
            is_active=True,
        )
        alice = User(
            username="alice",
            email="alice@example.invalid",
            password_hash=hash_password("AlicePass123"),
            role="user",
            is_active=True,
        )
        bob = User(
            username="bob",
            email="bob@example.invalid",
            password_hash=hash_password("BobPass123"),
            role="user",
            is_active=True,
        )
        session.add_all([super_admin, alice, bob])
        await session.commit()
        await session.refresh(super_admin)
        await session.refresh(alice)
        await session.refresh(bob)

        admin_token = (await begin_session(session, super_admin))["access_token"]
        alice_token = (await begin_session(session, alice))["access_token"]
        bob_token = (await begin_session(session, bob))["access_token"]

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:3100") as client:
        yield {
            "client": client,
            "session_factory": session_factory,
            "admin_token": admin_token,
            "alice_token": alice_token,
            "bob_token": bob_token,
            "alice_id": int(alice.id),
            "bob_id": int(bob.id),
            "executed_sql": executed_sql,
            "monkeypatch": monkeypatch,
        }

    engine.dispose()


def test_avatar_priority_resolution_helper():
    ts_custom = datetime(2026, 12, 29, 10, 0, 0, tzinfo=UTC)
    ts_github = datetime(2026, 12, 29, 9, 0, 0, tzinfo=UTC)

    # 1. Custom takes precedence over DB GitHub and external GitHub URL
    res = avatar_service.resolve_user_avatar(
        42,
        avatar_service.AvatarMetadata(
            user_id=42,
            has_custom=True,
            custom_updated_at=ts_custom,
            has_github=True,
            github_updated_at=ts_github,
        ),
        "https://avatars.githubusercontent.com/u/42?v=4",
    )
    assert res.avatar_source == "custom"
    assert res.avatar_url == f"/api/v1/auth/avatars/42?v={int(ts_custom.timestamp())}"

    # 2. DB-cached GitHub avatar takes precedence over external GitHub URL
    res = avatar_service.resolve_user_avatar(
        42,
        avatar_service.AvatarMetadata(
            user_id=42,
            has_custom=False,
            has_github=True,
            github_updated_at=ts_github,
        ),
        "https://avatars.githubusercontent.com/u/42?v=4",
    )
    assert res.avatar_source == "github"
    assert res.avatar_url == f"/api/v1/auth/avatars/42?v={int(ts_github.timestamp())}"

    # 3. External GitHub binding avatar_url fallback
    res = avatar_service.resolve_user_avatar(
        42,
        None,
        "https://avatars.githubusercontent.com/u/42?v=4",
    )
    assert res.avatar_source == "github"
    assert res.avatar_url == "https://avatars.githubusercontent.com/u/42?v=4"

    # 4. No avatar
    res = avatar_service.resolve_user_avatar(42, None, None)
    assert res.avatar_source is None
    assert res.avatar_url is None


@pytest.mark.asyncio
async def test_upload_validation_formats_svg_and_size_limit(avatar_env):
    client: AsyncClient = avatar_env["client"]
    alice_headers = {"Authorization": f"Bearer {avatar_env['alice_token']}"}
    alice_id = avatar_env["alice_id"]

    # Unauthenticated calls rejected (401)
    assert (await client.put("/api/v1/auth/me/avatar", files={"file": ("a.png", _TINY_PNG, "image/png")})).status_code == 401
    assert (await client.delete("/api/v1/auth/me/avatar")).status_code == 401
    assert (await client.get(f"/api/v1/auth/avatars/{alice_id}")).status_code == 401

    # Reject empty payload
    empty_resp = await client.put(
        "/api/v1/auth/me/avatar",
        headers=alice_headers,
        files={"file": ("empty.png", b"", "image/png")},
    )
    assert empty_resp.status_code == 422

    # Reject SVG disguised as PNG
    svg_resp = await client.put(
        "/api/v1/auth/me/avatar",
        headers=alice_headers,
        files={"file": ("evil.png", b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>', "image/png")},
    )
    assert svg_resp.status_code == 422

    # Reject > 2 MB upload
    oversized = _TINY_PNG + (b"\x00" * (avatar_service.MAX_AVATAR_BYTES + 1 - len(_TINY_PNG)))
    big_resp = await client.put(
        "/api/v1/auth/me/avatar",
        headers=alice_headers,
        files={"file": ("huge.png", oversized, "image/png")},
    )
    assert big_resp.status_code == 422

    # Accept valid PNG, JPEG, GIF, and WebP (magic-byte sniffing determines media type)
    prev_url = None
    for filename, payload, expected_mime in [
        ("avatar.png", _TINY_PNG, "image/png"),
        ("avatar.jpg", _TINY_JPEG, "image/jpeg"),
        ("avatar.gif", _TINY_GIF, "image/gif"),
        ("avatar.webp", _TINY_WEBP, "image/webp"),
    ]:
        up = await client.put(
            "/api/v1/auth/me/avatar",
            headers=alice_headers,
            files={"file": (filename, payload, "application/octet-stream")},
        )
        assert up.status_code == 200
        body = up.json()
        assert body["avatar_source"] == "custom"
        assert body["avatar_url"].startswith(f"/api/v1/auth/avatars/{alice_id}?v=")
        if prev_url is not None:
            assert body["avatar_url"] != prev_url
        prev_url = body["avatar_url"]

        fetched = await client.get(body["avatar_url"], headers=alice_headers)
        assert fetched.status_code == 200
        assert fetched.headers["content-type"] == expected_mime
        assert fetched.headers["x-content-type-options"] == "nosniff"
        assert fetched.headers["cache-control"] == "private, max-age=3600"
        assert fetched.content == payload


@pytest.mark.asyncio
async def test_custom_overrides_github_and_github_sync_never_overwrites_custom(avatar_env):
    client: AsyncClient = avatar_env["client"]
    monkeypatch = avatar_env["monkeypatch"]
    admin_headers = {"Authorization": f"Bearer {avatar_env['admin_token']}"}
    alice_headers = {"Authorization": f"Bearer {avatar_env['alice_token']}"}
    bob_headers = {"Authorization": f"Bearer {avatar_env['bob_token']}"}
    alice_id = avatar_env["alice_id"]

    # Initially no avatar -> 404 on avatar bytes endpoint
    assert (await client.get(f"/api/v1/auth/avatars/{alice_id}", headers=alice_headers)).status_code == 404
    me_initial = (await client.get("/api/v1/auth/me", headers=alice_headers)).json()
    assert me_initial["avatar_url"] is None
    assert me_initial["avatar_source"] is None

    # Enable GitHub OAuth
    await client.put(
        "/api/v1/system/config/github-oauth",
        headers=admin_headers,
        json={
            "enabled": True,
            "client_id": "Ov23liAvatarTestId",
            "client_secret": "avatar-test-secret-xyz",
            "redirect_uri": "http://127.0.0.1:3100/auth/github/callback",
        },
    )

    gh_url = "https://avatars.githubusercontent.com/u/554433?v=4"
    monkeypatch.setattr(auth_api, "exchange_code_for_access_token", AsyncMock(return_value="gho_avatar_token"))
    monkeypatch.setattr(
        auth_api,
        "fetch_github_identity",
        AsyncMock(
            return_value=GitHubIdentity(
                provider_user_id="554433",
                login="alice-gh",
                email="alice-gh@example.invalid",
                avatar_url=gh_url,
            )
        ),
    )
    monkeypatch.setattr(
        avatar_service,
        "fetch_github_avatar_bytes",
        AsyncMock(return_value=(_TINY_PNG, "image/png")),
    )

    # 1. Alice binds GitHub -> GitHub avatar is cached in DB and served via /api/v1/auth/avatars/{id}
    bind_auth = await client.post(
        "/api/v1/auth/github/bind/authorize",
        headers=alice_headers,
        json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback"},
    )
    bind_state = parse_qs(urlparse(bind_auth.json()["authorize_url"]).query)["state"][0]
    bind_cb = await client.post(
        "/api/v1/auth/github/callback",
        headers=alice_headers,
        json={"code": "bind-code-1", "state": bind_state},
    )
    assert bind_cb.status_code == 200
    bind_body = bind_cb.json()
    assert bind_body["avatar_source"] == "github"
    assert bind_body["avatar_url"].startswith(f"/api/v1/auth/avatars/{alice_id}?v=")
    assert bind_body["github_avatar_url"] == gh_url

    # Another authenticated user (bob) can also fetch Alice's avatar image
    gh_img_resp = await client.get(f"/api/v1/auth/avatars/{alice_id}", headers=bob_headers)
    assert gh_img_resp.status_code == 200
    assert gh_img_resp.headers["content-type"] == "image/png"
    assert gh_img_resp.content == _TINY_PNG

    # 2. Alice uploads custom JPEG avatar -> custom takes priority over GitHub
    up = await client.put(
        "/api/v1/auth/me/avatar",
        headers=alice_headers,
        files={"file": ("me.jpg", _TINY_JPEG, "image/jpeg")},
    )
    assert up.status_code == 200
    assert up.json()["avatar_source"] == "custom"
    assert up.json()["github_avatar_url"] == gh_url

    me_custom = (await client.get("/api/v1/auth/me", headers=alice_headers)).json()
    assert me_custom["avatar_source"] == "custom"
    assert me_custom["avatar_url"].startswith(f"/api/v1/auth/avatars/{alice_id}?v=")

    custom_bytes_resp = await client.get(f"/api/v1/auth/avatars/{alice_id}", headers=alice_headers)
    assert custom_bytes_resp.status_code == 200
    assert custom_bytes_resp.headers["content-type"] == "image/jpeg"
    assert custom_bytes_resp.content == _TINY_JPEG

    # 3. Subsequent GitHub login updates github_* cache to WebP, MUST NOT overwrite custom_*!
    monkeypatch.setattr(
        avatar_service,
        "fetch_github_avatar_bytes",
        AsyncMock(return_value=(_TINY_WEBP, "image/webp")),
    )
    login_auth = await client.post(
        "/api/v1/auth/github/authorize",
        json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback"},
    )
    login_state = parse_qs(urlparse(login_auth.json()["authorize_url"]).query)["state"][0]
    login_cb = await client.post(
        "/api/v1/auth/github/callback",
        json={"code": "login-code-2", "state": login_state},
    )
    assert login_cb.status_code == 200
    login_body = login_cb.json()
    assert login_body["avatar_source"] == "custom"
    assert login_body["avatar_url"].startswith(f"/api/v1/auth/avatars/{alice_id}?v=")

    # Custom bytes are still served!
    still_custom = await client.get(f"/api/v1/auth/avatars/{alice_id}", headers=alice_headers)
    assert still_custom.status_code == 200
    assert still_custom.headers["content-type"] == "image/jpeg"
    assert still_custom.content == _TINY_JPEG

    # 4. Delete custom avatar -> cleanly falls back to the freshly synced DB GitHub WebP avatar
    deleted = await client.delete("/api/v1/auth/me/avatar", headers=alice_headers)
    assert deleted.status_code == 200
    del_body = deleted.json()
    assert del_body["avatar_source"] == "github"
    assert del_body["avatar_url"].startswith(f"/api/v1/auth/avatars/{alice_id}?v=")
    assert del_body["github_avatar_url"] == gh_url

    fallback_bytes = await client.get(f"/api/v1/auth/avatars/{alice_id}", headers=alice_headers)
    assert fallback_bytes.status_code == 200
    assert fallback_bytes.headers["content-type"] == "image/webp"
    assert fallback_bytes.content == _TINY_WEBP

    # Verify DB row cleared custom_* only
    async with avatar_env["session_factory"]() as db:
        row = (await db.execute(select(UserAvatar).where(UserAvatar.user_id == alice_id))).scalar_one()
        assert row.custom_image_data is None
        assert row.custom_content_type is None
        assert row.custom_size_bytes is None
        assert row.github_image_data == _TINY_WEBP
        assert row.github_content_type == "image/webp"

    # 5. Unbind GitHub -> clears github_* cache so /auth/me falls back to None and avatar returns 404
    unbind_resp = await client.delete("/api/v1/auth/github/bind", headers=alice_headers)
    assert unbind_resp.status_code == 200
    me_after_unbind = (await client.get("/api/v1/auth/me", headers=alice_headers)).json()
    assert me_after_unbind["avatar_url"] is None
    assert me_after_unbind["avatar_source"] is None
    assert (await client.get(f"/api/v1/auth/avatars/{alice_id}", headers=alice_headers)).status_code == 404


@pytest.mark.asyncio
async def test_github_avatar_network_failure_is_non_fatal_and_falls_back(avatar_env):
    client: AsyncClient = avatar_env["client"]
    monkeypatch = avatar_env["monkeypatch"]
    admin_headers = {"Authorization": f"Bearer {avatar_env['admin_token']}"}
    bob_headers = {"Authorization": f"Bearer {avatar_env['bob_token']}"}

    await client.put(
        "/api/v1/system/config/github-oauth",
        headers=admin_headers,
        json={
            "enabled": True,
            "client_id": "Ov23liFallbackId",
            "client_secret": "fallback-secret-xyz",
            "redirect_uri": "http://127.0.0.1:3100/auth/github/callback",
        },
    )

    gh_url = "https://avatars.githubusercontent.com/u/778899?v=4"
    monkeypatch.setattr(auth_api, "exchange_code_for_access_token", AsyncMock(return_value="gho_bob_token"))
    monkeypatch.setattr(
        auth_api,
        "fetch_github_identity",
        AsyncMock(
            return_value=GitHubIdentity(
                provider_user_id="778899",
                login="bob-gh",
                email="bob-gh@example.invalid",
                avatar_url=gh_url,
            )
        ),
    )

    # Simulate CDN unreachable inside httpx.AsyncClient
    class _FailingClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, *args, **kwargs):
            raise httpx.ConnectTimeout("GitHub CDN unreachable")

    monkeypatch.setattr(avatar_service.httpx, "AsyncClient", _FailingClient)

    bind_auth = await client.post(
        "/api/v1/auth/github/bind/authorize",
        headers=bob_headers,
        json={"redirect_uri": "http://127.0.0.1:3100/auth/github/callback"},
    )
    bind_state = parse_qs(urlparse(bind_auth.json()["authorize_url"]).query)["state"][0]
    bind_cb = await client.post(
        "/api/v1/auth/github/callback",
        headers=bob_headers,
        json={"code": "bob-bind-code", "state": bind_state},
    )
    assert bind_cb.status_code == 200
    # Falls back cleanly to external GitHub avatar URL
    assert bind_cb.json()["avatar_source"] == "github"
    assert bind_cb.json()["avatar_url"] == gh_url


@pytest.mark.asyncio
async def test_users_list_and_detail_batch_load_metadata_without_blobs(avatar_env):
    client: AsyncClient = avatar_env["client"]
    admin_headers = {"Authorization": f"Bearer {avatar_env['admin_token']}"}
    alice_headers = {"Authorization": f"Bearer {avatar_env['alice_token']}"}
    alice_id = avatar_env["alice_id"]
    bob_id = avatar_env["bob_id"]
    executed_sql: list[str] = avatar_env["executed_sql"]

    # Give Alice a custom avatar and Bob a cached GitHub avatar
    up = await client.put(
        "/api/v1/auth/me/avatar",
        headers=alice_headers,
        files={"file": ("alice.png", _TINY_PNG, "image/png")},
    )
    assert up.status_code == 200

    async with avatar_env["session_factory"]() as db:
        db.add(
            UserAvatar(
                user_id=bob_id,
                github_content_type="image/webp",
                github_size_bytes=len(_TINY_WEBP),
                github_image_data=_TINY_WEBP,
                github_updated_at=datetime.now(UTC),
            )
        )
        await db.commit()

    executed_sql.clear()
    list_resp = await client.get("/api/v1/users", headers=admin_headers)
    assert list_resp.status_code == 200
    rows = {u["id"]: u for u in list_resp.json()}
    assert rows[alice_id]["avatar_source"] == "custom"
    assert rows[alice_id]["avatar_url"].startswith(f"/api/v1/auth/avatars/{alice_id}?v=")
    assert rows[bob_id]["avatar_source"] == "github"
    assert rows[bob_id]["avatar_url"].startswith(f"/api/v1/auth/avatars/{bob_id}?v=")

    # Verify exactly one batch query against user_avatars and ZERO BLOB columns selected
    avatar_queries = [sql for sql in executed_sql if "user_avatars" in sql]
    assert len(avatar_queries) == 1
    assert "custom_image_data" not in avatar_queries[0]
    assert "github_image_data" not in avatar_queries[0]

    # Detail endpoint also returns avatar fields without selecting BLOBs
    executed_sql.clear()
    detail_resp = await client.get(f"/api/v1/users/{alice_id}", headers=admin_headers)
    assert detail_resp.status_code == 200
    assert detail_resp.json()["avatar_source"] == "custom"
    assert detail_resp.json()["avatar_url"].startswith(f"/api/v1/auth/avatars/{alice_id}?v=")
    detail_avatar_queries = [sql for sql in executed_sql if "user_avatars" in sql]
    assert len(detail_avatar_queries) == 1
    assert "custom_image_data" not in detail_avatar_queries[0]
    assert "github_image_data" not in detail_avatar_queries[0]


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("https://avatars.githubusercontent.com/u/12345?v=4", True),
        ("https://avatars0.githubusercontent.com/u/12345?v=4", True),
        ("https://github.com/octocat.png", True),
        ("https://identicons.github.com/abc.png", True),
        ("http://avatars.githubusercontent.com/u/12345", False),
        ("https://avatars.githubusercontent.com:8443/u/12345", False),
        ("https://avatars.githubusercontent.com.evil.invalid/u/12345", False),
        ("https://evil.invalid/avatar.png", False),
        ("https://127.0.0.1/avatar.png", False),
        ("https://169.254.169.254/latest/meta-data/", False),
        ("https://[::1]/avatar.png", False),
        ("https://user:pass@avatars.githubusercontent.com/u/12345", False),
        ("file:///etc/passwd", False),
        ("https://avatars.githubusercontent.com\\@evil.invalid/a.png", False),
        ("", False),
        (None, False),
    ],
)
def test_ssrf_github_avatar_host_allowlist(url, expected):
    assert avatar_service.is_allowed_github_avatar_url(url) is expected


@pytest.mark.asyncio
async def test_ssrf_blocks_disallowed_redirect_and_invalid_cdn_payloads(monkeypatch):
    # 1. Redirect from github.com to internal metadata IP must be blocked
    def _redirect_handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "github.com":
            return httpx.Response(
                302,
                headers={"Location": "http://169.254.169.254/latest/meta-data/"},
            )
        raise AssertionError(f"SSRF redirect was followed to {request.url}")

    real_client_cls = httpx.AsyncClient
    monkeypatch.setattr(
        avatar_service.httpx,
        "AsyncClient",
        lambda **kw: real_client_cls(transport=httpx.MockTransport(_redirect_handler), **kw),
    )
    assert await avatar_service.fetch_github_avatar_bytes("https://github.com/octocat.png") is None

    # 2. Valid redirect from github.com -> avatars.githubusercontent.com succeeds
    def _ok_redirect_handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "github.com":
            return httpx.Response(
                302,
                headers={"Location": "https://avatars.githubusercontent.com/u/1?v=4"},
            )
        if request.url.host == "avatars.githubusercontent.com":
            return httpx.Response(200, content=_TINY_PNG, headers={"Content-Type": "image/png"})
        raise AssertionError(f"Unexpected host {request.url.host}")

    monkeypatch.setattr(
        avatar_service.httpx,
        "AsyncClient",
        lambda **kw: real_client_cls(transport=httpx.MockTransport(_ok_redirect_handler), **kw),
    )
    fetched = await avatar_service.fetch_github_avatar_bytes("https://github.com/octocat.png")
    assert fetched == (_TINY_PNG, "image/png")

    # 3. SVG or >2MB response from allowed GitHub host is rejected
    def _svg_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"<svg></svg>", headers={"Content-Type": "image/svg+xml"})

    monkeypatch.setattr(
        avatar_service.httpx,
        "AsyncClient",
        lambda **kw: real_client_cls(transport=httpx.MockTransport(_svg_handler), **kw),
    )
    assert (
        await avatar_service.fetch_github_avatar_bytes("https://avatars.githubusercontent.com/u/1")
        is None
    )

    def _huge_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=_TINY_PNG + b"\x00" * (avatar_service.MAX_AVATAR_BYTES + 10),
        )

    monkeypatch.setattr(
        avatar_service.httpx,
        "AsyncClient",
        lambda **kw: real_client_cls(transport=httpx.MockTransport(_huge_handler), **kw),
    )
    assert (
        await avatar_service.fetch_github_avatar_bytes("https://avatars.githubusercontent.com/u/1")
        is None
    )


def test_avatar_routes_registered_in_iam_catalog():
    assert ROUTE_PERMISSIONS["PUT /api/v1/auth/me/profile"] == "self.profile"
    assert ROUTE_PERMISSIONS["PUT /api/v1/auth/me/avatar"] == "self.profile"
    assert ROUTE_PERMISSIONS["DELETE /api/v1/auth/me/avatar"] == "self.profile"
    assert ROUTE_PERMISSIONS["GET /api/v1/auth/avatars/{user_id}"] == "self.profile"
    assert PERMISSIONS["self.profile"]["level"] == "N"
    assert "self.profile" not in builtin_permissions("user")


@pytest.mark.asyncio
async def test_update_my_profile_email_phone_clear_uniqueness_and_security(avatar_env):
    client: AsyncClient = avatar_env["client"]
    alice_headers = {"Authorization": f"Bearer {avatar_env['alice_token']}"}
    alice_id = avatar_env["alice_id"]

    # Unauthenticated request rejected (401)
    unauth = await client.put("/api/v1/auth/me/profile", json={"email": "x@example.invalid"})
    assert unauth.status_code == 401

    # Give Alice a custom avatar + GitHub binding so we verify full UserResponse parity with /auth/me
    up = await client.put(
        "/api/v1/auth/me/avatar",
        headers=alice_headers,
        files={"file": ("me.png", _TINY_PNG, "image/png")},
    )
    assert up.status_code == 200
    async with avatar_env["session_factory"]() as db:
        db.add(
            UserOAuthAccount(
                user_id=alice_id,
                provider="github",
                provider_user_id="889900",
                provider_login="alice-octocat",
                provider_email="alice-octocat@example.invalid",
                avatar_url="https://avatars.githubusercontent.com/u/889900?v=4",
            )
        )
        await db.commit()

    # 1. Valid update of email & phone (trims surrounding whitespace)
    res = await client.put(
        "/api/v1/auth/me/profile",
        headers=alice_headers,
        json={"email": "  alice.new@example.invalid  ", "phone": "  +86 138-0013-8000  "},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["id"] == alice_id
    assert body["username"] == "alice"
    assert body["role"] == "user"
    assert body["is_active"] is True
    assert body["email"] == "alice.new@example.invalid"
    assert body["phone"] == "+86 138-0013-8000"
    assert body["github_login"] == "alice-octocat"
    assert body["github_avatar_url"] == "https://avatars.githubusercontent.com/u/889900?v=4"
    assert body["avatar_source"] == "custom"
    assert body["avatar_url"].startswith(f"/api/v1/auth/avatars/{alice_id}?v=")

    # Matches GET /api/v1/auth/me payload
    me_body = (await client.get("/api/v1/auth/me", headers=alice_headers)).json()
    assert body == me_body

    # 2. Partial update of phone preserves email; keeping own email (even different case) succeeds
    partial_phone = await client.put(
        "/api/v1/auth/me/profile",
        headers=alice_headers,
        json={"phone": "13900139000"},
    )
    assert partial_phone.status_code == 200
    assert partial_phone.json()["email"] == "alice.new@example.invalid"
    assert partial_phone.json()["phone"] == "13900139000"

    same_email = await client.put(
        "/api/v1/auth/me/profile",
        headers=alice_headers,
        json={"email": "ALICE.NEW@example.invalid"},
    )
    assert same_email.status_code == 200
    assert same_email.json()["email"] == "ALICE.NEW@example.invalid"
    assert same_email.json()["phone"] == "13900139000"

    # 3. Duplicate email belonging to another user (exact and case-insensitive) rejected with 409
    for dup_email in ("bob@example.invalid", "BOB@EXAMPLE.INVALID"):
        dup = await client.put(
            "/api/v1/auth/me/profile",
            headers=alice_headers,
            json={"email": dup_email},
        )
        assert dup.status_code == 409
        assert dup.json()["detail"] == "该邮箱已被其他账号使用"

    # 4. Concurrent IntegrityError on commit also returns 409 with clean message
    orig_commit = _AsyncSessionShim.commit

    async def _raise_integrity(self):
        raise IntegrityError("UPDATE users", {}, Exception("duplicate key"))

    avatar_env["monkeypatch"].setattr(_AsyncSessionShim, "commit", _raise_integrity)
    try:
        race = await client.put(
            "/api/v1/auth/me/profile",
            headers=alice_headers,
            json={"email": "race@example.invalid"},
        )
        assert race.status_code == 409
        assert race.json()["detail"] == "该邮箱已被其他账号使用"
    finally:
        avatar_env["monkeypatch"].setattr(_AsyncSessionShim, "commit", orig_commit)

    # 5. Invalid email & phone formats rejected with 422
    for bad_email in ("not-an-email", "a@", "@example.invalid", "a b@example.invalid", "a@nodot", "a" * 95 + "@b.com"):
        bad_e = await client.put(
            "/api/v1/auth/me/profile",
            headers=alice_headers,
            json={"email": bad_email},
        )
        assert bad_e.status_code == 422, bad_email

    for bad_phone in ("abc12345", "1234", "---", "13800138000;DROP", "1" * 33):
        bad_p = await client.put(
            "/api/v1/auth/me/profile",
            headers=alice_headers,
            json={"phone": bad_phone},
        )
        assert bad_p.status_code == 422, bad_phone

    # 6. Extra/privileged fields (role, username, is_active, password_hash) strictly rejected (422)
    for forbidden_payload in (
        {"role": "super_admin"},
        {"username": "hacked"},
        {"is_active": False},
        {"password_hash": "override"},
        {"email": "ok@example.invalid", "role": "admin"},
    ):
        forbid = await client.put(
            "/api/v1/auth/me/profile",
            headers=alice_headers,
            json=forbidden_payload,
        )
        assert forbid.status_code == 422, forbidden_payload

    # 7. Clearing email and phone to None (via empty/whitespace strings and null)
    cleared_blank = await client.put(
        "/api/v1/auth/me/profile",
        headers=alice_headers,
        json={"email": "   ", "phone": ""},
    )
    assert cleared_blank.status_code == 200
    assert cleared_blank.json()["email"] is None
    assert cleared_blank.json()["phone"] is None

    # Set again and clear explicitly with null
    await client.put(
        "/api/v1/auth/me/profile",
        headers=alice_headers,
        json={"email": "back@example.invalid", "phone": "13800138000"},
    )
    cleared_null = await client.put(
        "/api/v1/auth/me/profile",
        headers=alice_headers,
        json={"email": None, "phone": None},
    )
    assert cleared_null.status_code == 200
    assert cleared_null.json()["email"] is None
    assert cleared_null.json()["phone"] is None

    # Verify DB state reflects cleared email/phone and untouched privileged columns
    async with avatar_env["session_factory"]() as db:
        alice_row = (await db.execute(select(User).where(User.id == alice_id))).scalar_one()
        assert alice_row.username == "alice"
        assert alice_row.role == "user"
        assert alice_row.is_active is True
        assert alice_row.email is None
        assert alice_row.phone is None


@pytest.mark.asyncio
async def test_avatar_version_strictly_changes_within_same_second_across_transitions(avatar_env):
    client: AsyncClient = avatar_env["client"]
    monkeypatch = avatar_env["monkeypatch"]
    alice_headers = {"Authorization": f"Bearer {avatar_env['alice_token']}"}
    alice_id = avatar_env["alice_id"]

    # Freeze wall clock to a single exact second for all transitions
    fixed_now = datetime(2026, 12, 29, 12, 0, 0, tzinfo=UTC)

    class _FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

    monkeypatch.setattr(avatar_service, "datetime", _FrozenDateTime)
    monkeypatch.setattr(
        avatar_service,
        "fetch_github_avatar_bytes",
        AsyncMock(return_value=(_TINY_PNG, "image/png")),
    )

    def _version_of(avatar_url: str) -> int:
        return int(parse_qs(urlparse(avatar_url).query)["v"][0])

    # 1. GitHub avatar cached at frozen T
    async with avatar_env["session_factory"]() as db:
        gh_meta = await avatar_service.cache_github_avatar(
            db, alice_id, "https://avatars.githubusercontent.com/u/1001?v=4"
        )
    assert gh_meta is not None
    v_gh_initial = _version_of(avatar_service.resolve_user_avatar(alice_id, gh_meta).avatar_url or "")

    # 2. Custom upload in the exact same second -> ?v= MUST strictly differ from GitHub ?v=
    up1 = await client.put(
        "/api/v1/auth/me/avatar",
        headers=alice_headers,
        files={"file": ("first.jpg", _TINY_JPEG, "image/jpeg")},
    )
    assert up1.status_code == 200
    v_custom_1 = _version_of(up1.json()["avatar_url"])
    assert v_custom_1 > v_gh_initial

    # 3. GitHub re-sync in the same second -> does NOT overwrite custom, and gets strictly higher ?v=
    monkeypatch.setattr(
        avatar_service,
        "fetch_github_avatar_bytes",
        AsyncMock(return_value=(_TINY_WEBP, "image/webp")),
    )
    async with avatar_env["session_factory"]() as db:
        gh_resync = await avatar_service.cache_github_avatar(
            db, alice_id, "https://avatars.githubusercontent.com/u/1001?v=5"
        )
    assert gh_resync is not None

    # 4. Delete custom avatar in the same second -> falls back to freshly synced GitHub ?v= (distinct from both old GitHub & custom_1)
    deleted = await client.delete("/api/v1/auth/me/avatar", headers=alice_headers)
    assert deleted.status_code == 200
    assert deleted.json()["avatar_source"] == "github"
    v_gh_after_delete = _version_of(deleted.json()["avatar_url"])
    assert v_gh_after_delete > v_custom_1

    # 5. Re-upload custom avatar in the exact same second -> ?v= MUST strictly differ from all previous versions
    up2 = await client.put(
        "/api/v1/auth/me/avatar",
        headers=alice_headers,
        files={"file": ("second.gif", _TINY_GIF, "image/gif")},
    )
    assert up2.status_code == 200
    v_custom_2 = _version_of(up2.json()["avatar_url"])
    assert v_custom_2 > v_gh_after_delete
    assert len({v_gh_initial, v_custom_1, v_gh_after_delete, v_custom_2}) == 4

    # 6. User without GitHub: custom upload -> delete -> re-upload in the exact same second
    bob_headers = {"Authorization": f"Bearer {avatar_env['bob_token']}"}
    bob_up1 = await client.put(
        "/api/v1/auth/me/avatar",
        headers=bob_headers,
        files={"file": ("bob1.png", _TINY_PNG, "image/png")},
    )
    assert bob_up1.status_code == 200
    v_bob_1 = _version_of(bob_up1.json()["avatar_url"])

    bob_del = await client.delete("/api/v1/auth/me/avatar", headers=bob_headers)
    assert bob_del.status_code == 200
    assert bob_del.json()["avatar_url"] is None

    bob_up2 = await client.put(
        "/api/v1/auth/me/avatar",
        headers=bob_headers,
        files={"file": ("bob2.jpeg", _TINY_JPEG, "image/jpeg")},
    )
    assert bob_up2.status_code == 200
    v_bob_2 = _version_of(bob_up2.json()["avatar_url"])
    assert v_bob_2 > v_bob_1


@pytest.mark.asyncio
async def test_user_avatars_migration_idempotency_and_split_view():
    def _res(value):
        return SimpleNamespace(scalar_one=lambda: value, scalar_one_or_none=lambda: value)

    # Already exists -> idempotent no-op
    existing_conn = SimpleNamespace(execute=AsyncMock(side_effect=[_res(1)]))
    assert await user_avatars_migration.ensure_user_avatars(existing_conn) is False
    assert existing_conn.execute.await_count == 1

    # Single-schema MySQL creation
    single_conn = SimpleNamespace(execute=AsyncMock(side_effect=[_res(0), _res("BASE TABLE"), None]))
    assert await user_avatars_migration.ensure_user_avatars(single_conn) is True
    create_sql = str(single_conn.execute.await_args_list[-1].args[0])
    assert "CREATE TABLE IF NOT EXISTS user_avatars" in create_sql
    assert "MEDIUMBLOB" in create_sql
    assert "REFERENCES `users`(id) ON DELETE CASCADE" in create_sql

    # Split-DB view-backed users table
    view_conn = SimpleNamespace(
        execute=AsyncMock(
            side_effect=[
                _res(0),
                _res("VIEW"),
                SimpleNamespace(all=lambda: [("control_db", "users")]),
                None,
            ]
        )
    )
    assert await user_avatars_migration.ensure_user_avatars(view_conn, view_only=True) is True
    view_sql = str(view_conn.execute.await_args_list[-1].args[0])
    assert "REFERENCES `control_db`.`users`(id) ON DELETE CASCADE" in view_sql
