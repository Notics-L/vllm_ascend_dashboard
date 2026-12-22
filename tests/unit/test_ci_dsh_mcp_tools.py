"""Unit tests for CI DSH MCP evidence server GitHub credential & audit bootstrap."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from failure_analysis.dsh import mcp_tools
from infrastructure.core.config import settings
from infrastructure.core.github_audit import require_github_audit


@pytest.mark.asyncio
async def test_ci_dsh_mcp_serve_loads_shared_runtime_token_and_starts_audit_writer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(
        "CI_DSH_CONTEXT_JSON",
        json.dumps(
            {
                "repository": "vllm-project/vllm-ascend",
                "failure_run_id": 51005739615,
                "failure_job_id": 157470407362,
            }
        ),
    )
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")

    observed: dict[str, object] = {}

    async def _fake_load_runtime_config() -> bool:
        settings.GITHUB_TOKEN = "test-shared-db-token"
        return True

    class _FakeGitHubClient:
        def __init__(self, *, audit_source: str, credential, timeout: float):
            observed["audit_source"] = audit_source
            observed["has_credential"] = bool(credential)
            observed["credential_source"] = credential.source
            observed["timeout"] = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

    class _FakeFastMCP:
        def __init__(self, _name: str):
            pass

        def tool(self, **_kwargs):
            def _decorator(fn):
                return fn

            return _decorator

        async def run_stdio_async(self) -> None:
            writer = require_github_audit()
            observed["audit_process"] = writer.process

    disposed = False

    async def _fake_dispose() -> None:
        nonlocal disposed
        disposed = True

    monkeypatch.setattr(mcp_tools, "load_github_runtime_config", _fake_load_runtime_config)
    monkeypatch.setattr(mcp_tools, "GitHubAsyncClient", _FakeGitHubClient)
    monkeypatch.setattr(mcp_tools, "FastMCP", _FakeFastMCP)
    monkeypatch.setattr(mcp_tools, "engine", SimpleNamespace(dispose=_fake_dispose))

    await mcp_tools.serve()

    assert observed["audit_source"] == "ci_dsh_mcp"
    assert observed["has_credential"] is True
    assert observed["credential_source"] == "global"
    assert observed["audit_process"] == "ci_dsh_mcp"
    assert disposed is True


@pytest.mark.asyncio
async def test_ci_dsh_mcp_serve_disposes_engine_when_runtime_config_load_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("CI_DSH_CONTEXT_JSON", "{}")
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")

    async def _boom() -> bool:
        raise RuntimeError("db temporarily unavailable")

    class _FakeGitHubClient:
        def __init__(self, *, audit_source: str, credential, timeout: float):
            self.credential = credential

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

    ran_stdio = False

    class _FakeFastMCP:
        def __init__(self, _name: str):
            pass

        def tool(self, **_kwargs):
            return lambda fn: fn

        async def run_stdio_async(self) -> None:
            nonlocal ran_stdio
            ran_stdio = True

    disposed = False

    async def _fake_dispose() -> None:
        nonlocal disposed
        disposed = True

    monkeypatch.setattr(mcp_tools, "load_github_runtime_config", _boom)
    monkeypatch.setattr(mcp_tools, "GitHubAsyncClient", _FakeGitHubClient)
    monkeypatch.setattr(mcp_tools, "FastMCP", _FakeFastMCP)
    monkeypatch.setattr(mcp_tools, "engine", SimpleNamespace(dispose=_fake_dispose))

    await mcp_tools.serve()

    assert ran_stdio is True
    assert disposed is True


@pytest.mark.asyncio
async def test_gh_download_artifact_zip_handles_missing_and_forbidden_token() -> None:
    class _ForbiddenClient:
        async def get(self, _endpoint: str, **_kwargs):
            return SimpleNamespace(status_code=403, headers={}, is_success=False)

    data, err = await mcp_tools._gh_download_artifact_zip(
        _ForbiddenClient(),  # type: ignore[arg-type]
        "vllm-project/vllm-ascend",
        17528557080,
        has_credential=False,
    )
    assert data is None
    assert err == "GitHub Token 未配置，无法下载 Artifact 压缩包"

    data, err = await mcp_tools._gh_download_artifact_zip(
        _ForbiddenClient(),  # type: ignore[arg-type]
        "vllm-project/vllm-ascend",
        17528557080,
        has_credential=True,
    )
    assert data is None
    assert err == "GitHub Token 无权访问该 Artifact"
