"""Unit tests for CI DSH MCP evidence server GitHub credential & audit bootstrap."""

from __future__ import annotations

import io
import json
import tarfile
import zipfile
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


@pytest.mark.asyncio
async def test_ci_dsh_mcp_read_ci_artifact_expands_nested_tar_gz(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    inner_buf = io.BytesIO()
    with tarfile.open(fileobj=inner_buf, mode="w:gz") as inner_tf:
        payload = b"boot\nERROR: rank 0 failed with ACL_ERROR_RT_MEMORY_ALLOCATION\n"
        info = tarfile.TarInfo(name="node-0/rank-0.log")
        info.size = len(payload)
        inner_tf.addfile(info, io.BytesIO(payload))

    outer_buf = io.BytesIO()
    with tarfile.open(fileobj=outer_buf, mode="w:gz") as outer_tf:
        inner_bytes = inner_buf.getvalue()
        info = tarfile.TarInfo(name="collected-logs/node0/external-dp/node_0_external_dp_logs.tar.gz")
        info.size = len(inner_bytes)
        outer_tf.addfile(info, io.BytesIO(inner_bytes))

    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("ascend-logs.tar.gz", outer_buf.getvalue())
    zip_bytes = zip_buf.getvalue()

    monkeypatch.setenv(
        "CI_DSH_CONTEXT_JSON",
        json.dumps(
            {
                "repository": "vllm-project/vllm-ascend",
                "failure_run_id": 51243028603,
                "failure_job_id": 158285021261,
                "case_name": "DeepSeek-V4.1-Flash-A5-PD",
            }
        ),
    )
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "test-token")

    async def _fake_load_runtime_config() -> bool:
        return True

    async def _fake_gh_get_json(_client, endpoint: str, params=None):
        assert endpoint == "/repos/vllm-project/vllm-ascend/actions/runs/51243028603/artifacts"
        return {
            "total_count": 1,
            "artifacts": [
                {
                    "id": 17627440219,
                    "name": "main-DeepSeek-V4.1-Flash-A5-PD-ascend-logs",
                    "size_in_bytes": len(zip_bytes),
                    "expired": False,
                }
            ],
        }

    async def _fake_download(_client, _repo: str, artifact_id: int, _has_cred: bool):
        assert artifact_id == 17627440219
        return zip_bytes, None

    registered: dict[str, object] = {}

    class _FakeGitHubClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

    class _FakeFastMCP:
        def __init__(self, _name: str):
            pass

        def tool(self, **_kwargs):
            def _decorator(fn):
                registered[fn.__name__] = fn
                return fn

            return _decorator

        async def run_stdio_async(self) -> None:
            list_tool = registered["list_ci_run_artifacts"]
            read_tool = registered["read_ci_artifact"]

            listed = await list_tool(target="failure")
            assert listed["artifacts"][0]["matches_case"] is True

            entries = await read_tool(artifact_id=17627440219, file_path="")
            assert entries["files"][0]["path"].endswith("!node-0/rank-0.log")

            rank0 = await read_tool(artifact_id=17627440219, file_path="rank-0.log", query="ACL_ERROR")
            assert rank0["lines"] == [
                {"line": 2, "text": "ERROR: rank 0 failed with ACL_ERROR_RT_MEMORY_ALLOCATION"}
            ]

    async def _fake_dispose() -> None:
        pass

    monkeypatch.setattr(mcp_tools, "load_github_runtime_config", _fake_load_runtime_config)
    monkeypatch.setattr(mcp_tools, "_gh_get_json", _fake_gh_get_json)
    monkeypatch.setattr(mcp_tools, "_gh_download_artifact_zip", _fake_download)
    monkeypatch.setattr(mcp_tools, "GitHubAsyncClient", _FakeGitHubClient)
    monkeypatch.setattr(mcp_tools, "FastMCP", _FakeFastMCP)
    monkeypatch.setattr(mcp_tools, "engine", SimpleNamespace(dispose=_fake_dispose))

    await mcp_tools.serve()
    assert "read_ci_artifact" in registered
