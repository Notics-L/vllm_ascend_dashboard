"""Regression tests for endpoint auth hardening, fail-closed blacklist, and health probes."""

from __future__ import annotations

import os
from unittest.mock import AsyncMock, MagicMock, patch

os.environ.setdefault("JWT_SECRET", "test-secret-key-for-security-unit-tests-32chars")
os.environ.setdefault("DATABASE_URL", "mysql+aiomysql://root:test@127.0.0.1:3306/vllm_test")

import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.testclient import TestClient

from api.deps import get_current_user
from api.main import create_app
from api.v1.auth import refresh_token
from infrastructure.core.security import create_access_token, create_refresh_token


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("POST", "/api/v1/workflows", {"workflow_name": "x", "workflow_file": "x.yml"}),
        ("PUT", "/api/v1/workflows/1", {"enabled": False}),
        ("DELETE", "/api/v1/workflows/1", None),
        ("POST", "/api/v1/workflows/1/toggle", None),
        ("POST", "/api/v1/job-owners", {"workflow_name": "w", "job_name": "j", "owner": "u"}),
        ("PUT", "/api/v1/job-owners/1", {"owner": "u"}),
        ("DELETE", "/api/v1/job-owners/1", None),
        ("POST", "/api/v1/job-owners/1/toggle-hidden", None),
        ("POST", "/api/v1/job-owners/toggle-hidden?workflow_name=w&job_name=j&is_hidden=true", None),
        ("POST", "/api/v1/ci/reports/comprehensive/collect-raw-logs", None),
        ("POST", "/api/v1/ci/reports/comprehensive/auto-analyze", None),
        ("PUT", "/api/v1/contributor-board/settings/quadrant", {"y_axis_mode": "weighted"}),
        ("PUT", "/api/v1/contributor-board/settings/scoring_weights", {"weights": {}}),
        ("PUT", "/api/v1/contributor-board/settings/role_thresholds", {"thresholds": {}}),
        ("PUT", "/api/v1/contributor-board/settings/sync-schedule", {"enabled": True, "interval_hours": 6}),
        ("POST", "/api/v1/contributor-board/settings/scoring/versions/compare?version_id_a=1&version_id_b=2", None),
        ("POST", "/api/v1/contributor-board/settings/scoring/auto-evaluate", None),
        ("POST", "/api/v1/contributor-board/settings/scoring/ai-evaluate", None),
        ("POST", "/api/v1/contributor-board/builds/evaluate", {"pr_number": 1, "changed_files": []}),
        ("POST", "/api/v1/models/1/startup-commands/generate", None),
        ("POST", "/api/v1/performance/upload", None),
        ("POST", "/api/v1/performance/sync", None),
        ("GET", "/api/v1/logs/sources", None),
        ("POST", "/api/v1/logs/query", {"page": 1, "page_size": 10}),
        ("GET", "/api/v1/logs/app:1", None),
        ("POST", "/api/v1/project-dashboard/compare-tags", {"base_tag": "v0.1", "head_tag": "v0.2"}),
        ("GET", "/api/v1/contributor-board/contributors", None),
        ("GET", "/api/v1/contributor-board/contributors/alice", None),
        ("GET", "/api/v1/contributor-board/settings", None),
        ("GET", "/api/v1/contributor-board/settings/sync-schedule", None),
        ("GET", "/api/v1/contributor-board/settings/reports/ai/1", None),
        ("GET", "/api/v1/contributor-board/settings/scoring/snapshots/1", None),
        ("GET", "/api/v1/contributor-board/settings/scoring/versions/active", None),
        ("GET", "/api/v1/contributor-board/scoring/versions", None),
        ("GET", "/api/v1/contributor-board/scoring/snapshots", None),
        ("GET", "/api/v1/contributor-board/scoring/audit", None),
    ],
)
def test_protected_endpoints_reject_unauthenticated_requests(
    method: str,
    path: str,
    body: dict | None,
) -> None:
    client = TestClient(create_app(), raise_server_exceptions=False)
    response = client.request(method, path, json=body)
    assert response.status_code in (401, 403), (
        f"Expected 401/403 for unauthenticated {method} {path}, got {response.status_code}"
    )


@pytest.mark.asyncio
async def test_get_current_user_fails_closed_on_blacklist_db_error() -> None:
    token = create_access_token({"sub": "alice", "user_id": 1, "role": "user"})
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    failing_db = AsyncMock()
    failing_db.execute.side_effect = RuntimeError("mysql unavailable")

    with pytest.raises(HTTPException) as exc_info:
        await get_current_user(credentials=credentials, db=failing_db)

    assert exc_info.value.status_code == 503


@pytest.mark.asyncio
async def test_refresh_token_fails_closed_on_blacklist_db_error() -> None:
    token = create_refresh_token({"sub": "alice", "user_id": 1, "role": "user"})
    fake_request = MagicMock()
    fake_request.headers = {"Authorization": f"Bearer {token}"}
    failing_db = AsyncMock()
    failing_db.execute.side_effect = RuntimeError("mysql unavailable")

    with pytest.raises(HTTPException) as exc_info:
        await refresh_token(request=fake_request, db=failing_db)

    assert exc_info.value.status_code == 503


def test_auth_no_store_and_health_probes() -> None:
    client = TestClient(create_app(), raise_server_exceptions=False)

    auth_res = client.post("/api/v1/auth/refresh")
    assert auth_res.status_code == 401
    assert auth_res.headers.get("cache-control") == "no-store"

    healthz = client.get("/healthz")
    assert healthz.status_code == 200
    assert healthz.json() == {"status": "ok"}

    ok_session = AsyncMock()
    ok_result = MagicMock()
    ok_result.scalar.return_value = 1
    ok_session.execute.return_value = ok_result
    ok_cm = AsyncMock()
    ok_cm.__aenter__.return_value = ok_session
    ok_cm.__aexit__.return_value = False

    with patch("infrastructure.db.base.SessionLocal", return_value=ok_cm):
        ready = client.get("/readyz")
        assert ready.status_code == 200
        assert ready.json() == {"status": "ready", "database": True}

    fail_cm = AsyncMock()
    fail_cm.__aenter__.side_effect = RuntimeError("db down")
    with patch("infrastructure.db.base.SessionLocal", return_value=fail_cm):
        unready = client.get("/readyz")
        assert unready.status_code == 503
        assert unready.json()["database"] is False
