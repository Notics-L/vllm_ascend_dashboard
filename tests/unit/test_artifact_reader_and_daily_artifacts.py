"""Unit tests for nested artifact reader and Daily failure artifact MCP tools."""

from __future__ import annotations

import gzip
import io
import json
import tarfile
import zipfile
from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx
import pytest

from daily_pipeline.failure_analysis import AnalysisRequest, daily_tools, dashboard_tools
from daily_pipeline.failure_analysis.agent import _tool_activity
from daily_pipeline.failure_analysis.daily_tools import DailyEvidence
from infrastructure.storage.artifact_reader import (
    MAX_ARTIFACT_BYTES,
    build_artifact_index,
    filter_and_sort_artifacts,
    read_artifact_text_file,
)

CHILD_RUN_ID = 51243028603
FAILURE_JOB_URL = (
    f"https://github.com/vllm-project/vllm-ascend/actions/runs/{CHILD_RUN_ID}/job/158285021261"
)
SUCCESS_JOB_URL = (
    "https://github.com/vllm-project/vllm-ascend/actions/runs/51200000001/job/158100000001"
)
ARTIFACT_ID = 17627440219


def _build_tar_gz_bytes(members: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data in members.items():
            info = tarfile.TarInfo(name=name)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def _build_realistic_ascend_artifact_zip() -> bytes:
    """Build a 3-level nested archive matching real vllm-ascend Daily/CI ascend-logs artifacts."""
    inner_dp_tar = _build_tar_gz_bytes(
        {
            "node-0/rank-0.log": (
                b"INFO init worker rank 0\n"
                b"INFO checking Ascend 950DT memory\n"
                b"ERROR RuntimeError: NPU HBM out of memory (allocated 92GiB / 98GiB)\n"
                b"INFO worker exiting with code 0\n"
            ),
            "node-0/rank-1.log": b"INFO rank 1 waiting for rank 0\n",
        }
    )
    plog_gz = gzip.compress(b"[EVENT] PLOG start\n[ERROR] DRV_ERR_MEM_ALLOC_FAILED\n")
    outer_tar = _build_tar_gz_bytes(
        {
            "collected-logs/node0/var/log/vllm-deepseek-0_logs.txt": (
                b"boot\n\x1b[31mERROR: engine died during startup\x1b[0m\n"
            ),
            "collected-logs/node0/external-dp/node_0_external_dp_logs.tar.gz": inner_dp_tar,
            "collected-logs/node0/root/ascend/log/run/plog/plog-123.log.gz": plog_gz,
            "../evil-traversal.txt": b"should never be indexed",
            "collected-logs/node0/corrupt.tar.gz": b"not a valid tar gz",
            "collected-logs/node0/binary.bin": b"\x00\x01\x02binarydata",
        }
    )
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("ascend-logs.tar.gz", outer_tar)
    return zip_buf.getvalue()


def test_nested_tar_gz_indexing_and_reading() -> None:
    zip_bytes = _build_realistic_ascend_artifact_zip()
    index = build_artifact_index(zip_bytes)

    paths = [entry.path for entry in index.files]
    expected_rank0 = (
        "ascend-logs.tar.gz!"
        "collected-logs/node0/external-dp/node_0_external_dp_logs.tar.gz!"
        "node-0/rank-0.log"
    )
    assert expected_rank0 in paths
    assert "ascend-logs.tar.gz!collected-logs/node0/var/log/vllm-deepseek-0_logs.txt" in paths
    assert "ascend-logs.tar.gz!collected-logs/node0/root/ascend/log/run/plog/plog-123.log.gz" in paths
    # Corrupt inner tar.gz falls back gracefully without breaking indexing.
    assert "ascend-logs.tar.gz!collected-logs/node0/corrupt.tar.gz" in paths
    # Traversal entry inside tar MUST be ignored.
    assert all("evil-traversal" not in path for path in paths)

    # Empty file_path lists flattened files with optional query filtering.
    listed = read_artifact_text_file(zip_bytes, index, "", query="rank-0")
    assert listed["matched_files"] == 1
    assert listed["files"][0]["path"] == expected_rank0

    # Passing nested archive path lists its expanded children.
    nested_list = read_artifact_text_file(
        zip_bytes,
        index,
        "collected-logs/node0/external-dp/node_0_external_dp_logs.tar.gz",
    )
    assert nested_list["matched_files"] == 2
    assert {item["path"] for item in nested_list["files"]} == {
        expected_rank0,
        expected_rank0.replace("rank-0.log", "rank-1.log"),
    }

    # Unique suffix read ("rank-0.log") locates the 3-level nested file directly.
    rank0 = read_artifact_text_file(zip_bytes, index, "rank-0.log", query="HBM")
    assert rank0["file_path"] == expected_rank0
    assert rank0["lines"] == [
        {
            "line": 3,
            "text": "ERROR RuntimeError: NPU HBM out of memory (allocated 92GiB / 98GiB)",
        }
    ]

    # Tail read (from_end=True) works on exact virtual path.
    tail = read_artifact_text_file(zip_bytes, index, expected_rank0, limit=2, from_end=True)
    assert [item["line"] for item in tail["lines"]] == [3, 4]

    # Plain .gz leaf log is transparently decompressed.
    plog = read_artifact_text_file(zip_bytes, index, "plog-123.log.gz", query="DRV_ERR")
    assert plog["lines"] == [{"line": 2, "text": "[ERROR] DRV_ERR_MEM_ALLOC_FAILED"}]

    # ANSI escape codes are stripped from extracted logs.
    vllm_log = read_artifact_text_file(zip_bytes, index, "vllm-deepseek-0_logs.txt", query="ERROR")
    assert vllm_log["lines"] == [{"line": 2, "text": "ERROR: engine died during startup"}]

    # Binary files are safely rejected as non-text.
    binary_res = read_artifact_text_file(zip_bytes, index, "binary.bin")
    assert "二进制文件" in binary_res["missing"]

    # Path traversal queries raise ValueError.
    with pytest.raises(ValueError, match="Invalid artifact file path"):
        read_artifact_text_file(zip_bytes, index, "../evil-traversal.txt")
    with pytest.raises(ValueError, match="Invalid artifact file path"):
        read_artifact_text_file(zip_bytes, index, "ascend-logs.tar.gz!../evil-traversal.txt")


def test_filter_and_sort_artifacts_prioritizes_matching_non_expired_case() -> None:
    items = [
        {"id": 1, "name": "other-case-ascend-logs", "size_in_bytes": 100, "expired": False},
        {
            "id": 2,
            "name": "main-DeepSeek-V4.1-Flash-A5-PD-ascend-logs",
            "size_in_bytes": 35030,
            "expired": False,
        },
        {
            "id": 3,
            "name": "main-DeepSeek-V4.1-Flash-A5-PD-old-logs",
            "size_in_bytes": 100,
            "expired": True,
        },
    ]
    result = filter_and_sort_artifacts(items, case_name="DeepSeek-V4.1-Flash-A5-PD")
    assert [item["id"] for item in result["artifacts"]] == [2, 3, 1]
    assert result["artifacts"][0]["matches_case"] is True
    assert result["artifacts"][2]["matches_case"] is False


def test_daily_evidence_lists_and_reads_nested_rank_log_without_forwarding_token(tmp_path) -> None:
    zip_bytes = _build_realistic_ascend_artifact_zip()
    download_calls = 0

    def handle(request: httpx.Request) -> httpx.Response:
        nonlocal download_calls
        if request.url.host == "pipelines.actions.githubusercontent.com":
            assert "Authorization" not in request.headers
            download_calls += 1
            return httpx.Response(200, content=zip_bytes)

        assert request.headers["Authorization"] == "Bearer fixture-token"
        if request.url.path == f"/repos/vllm-project/vllm-ascend/actions/runs/{CHILD_RUN_ID}/artifacts":
            return httpx.Response(
                200,
                json={
                    "artifacts": [
                        {
                            "id": ARTIFACT_ID,
                            "name": "main-DeepSeek-V4.1-Flash-A5-PD-ascend-logs",
                            "size_in_bytes": len(zip_bytes),
                            "expired": False,
                        },
                        {
                            "id": ARTIFACT_ID + 1,
                            "name": "expired-artifact",
                            "size_in_bytes": 100,
                            "expired": True,
                        },
                        {
                            "id": ARTIFACT_ID + 2,
                            "name": "huge-artifact",
                            "size_in_bytes": MAX_ARTIFACT_BYTES + 1,
                            "expired": False,
                        },
                    ]
                },
            )
        if request.url.path == f"/repos/vllm-project/vllm-ascend/actions/artifacts/{ARTIFACT_ID}/zip":
            return httpx.Response(
                302,
                headers={
                    "Location": "https://pipelines.actions.githubusercontent.com/signed/artifact.zip"
                },
            )
        raise AssertionError(f"Unexpected request: {request.url}")

    req = AnalysisRequest(
        failure_url=FAILURE_JOB_URL,
        case_name="DeepSeek-V4.1-Flash-A5-PD",
    )
    with httpx.Client(
        base_url=daily_tools.GITHUB_API,
        headers={"Authorization": "Bearer fixture-token"},
        transport=httpx.MockTransport(handle),
    ) as client:
        evidence = DailyEvidence(client, req, tmp_path)

        listed = evidence.list_daily_run_artifacts(target="failure")
        assert listed["run_id"] == CHILD_RUN_ID
        assert listed["artifacts"][0]["id"] == ARTIFACT_ID
        assert listed["artifacts"][0]["matches_case"] is True

        files = evidence.read_daily_artifact(ARTIFACT_ID, file_path="", query="rank-0")
        assert files["matched_files"] == 1

        rank0 = evidence.read_daily_artifact(ARTIFACT_ID, file_path="rank-0.log", query="HBM")
        assert rank0["lines"] == [
            {
                "line": 3,
                "text": "ERROR RuntimeError: NPU HBM out of memory (allocated 92GiB / 98GiB)",
            }
        ]
        # Downloaded once and reused from in-memory cache.
        assert download_calls == 1

        # Expired, oversized, and out-of-scope artifacts are rejected safely.
        assert "已过期" in evidence.read_daily_artifact(ARTIFACT_ID + 1)["missing"]
        assert "安全上限" in evidence.read_daily_artifact(ARTIFACT_ID + 2)["missing"]
        with pytest.raises(ValueError, match="outside the allowed Daily"):
            evidence.read_daily_artifact(999999999)


@pytest.mark.asyncio
async def test_dashboard_tools_serve_exposes_audited_artifact_inspection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    zip_bytes = _build_realistic_ascend_artifact_zip()
    request = AnalysisRequest(
        failure_url=FAILURE_JOB_URL,
        case_name="DeepSeek-V4.1-Flash-A5-PD",
    )
    monkeypatch.setenv("DAILY_FAILURE_ANALYSIS_REQUEST", request.model_dump_json())

    registered: dict[str, object] = {}

    class _FakeFastMCP:
        def __init__(self, _name: str):
            pass

        def tool(self, **_kwargs):
            def _decorator(fn):
                registered[fn.__name__] = fn
                return fn

            return _decorator

        async def run_stdio_async(self) -> None:
            list_tool = registered["list_daily_run_artifacts"]
            read_tool = registered["read_daily_artifact"]

            listed = await list_tool(target="failure", name_filter="ascend")
            assert listed["matched_count"] == 1
            assert listed["artifacts"][0]["id"] == ARTIFACT_ID

            rank0 = await read_tool(artifact_id=ARTIFACT_ID, file_path="rank-0.log", query="HBM")
            assert rank0["artifact_id"] == ARTIFACT_ID
            assert "NPU HBM out of memory" in rank0["lines"][0]["text"]

            with pytest.raises(ValueError, match="outside the allowed Daily"):
                await read_tool(artifact_id=999999999)

    class _FakeDailyClient:
        def __init__(self, repository: str, _credential, *, audit_source: str | None = None):
            self.repository = repository
            self.prefix = f"/repos/{repository}"
            self.audit_source = audit_source

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

        async def artifacts(self, run_id: int):
            assert run_id == CHILD_RUN_ID
            return [
                {
                    "id": ARTIFACT_ID,
                    "name": "main-DeepSeek-V4.1-Flash-A5-PD-ascend-logs",
                    "size_in_bytes": len(zip_bytes),
                    "expired": False,
                }
            ]

        async def download(self, path: str):
            assert path == f"/repos/vllm-project/vllm-ascend/actions/artifacts/{ARTIFACT_ID}/zip"
            return zip_bytes

    @asynccontextmanager
    async def _fake_audit_writer(_process: str):
        yield

    @asynccontextmanager
    async def _fake_session():
        yield SimpleNamespace()

    async def _fake_read_settings(_db, _key: str):
        return {}

    monkeypatch.setattr(dashboard_tools, "FastMCP", _FakeFastMCP)
    monkeypatch.setattr(dashboard_tools, "DailyCollectionClient", _FakeDailyClient)
    monkeypatch.setattr(dashboard_tools, "github_audit_writer", _fake_audit_writer)
    monkeypatch.setattr(dashboard_tools, "SessionLocal", _fake_session)
    monkeypatch.setattr(dashboard_tools, "read_settings", _fake_read_settings)

    await dashboard_tools.serve()
    assert "list_daily_run_artifacts" in registered
    assert "read_daily_artifact" in registered


def test_tool_activity_formats_daily_artifact_tools() -> None:
    req = AnalysisRequest(failure_url=FAILURE_JOB_URL, success_url=SUCCESS_JOB_URL)

    assert (
        _tool_activity("mcp__daily__list_daily_run_artifacts", {"target": "failure"}, req)
        == f"失败用例 · Run #{CHILD_RUN_ID}"
    )
    assert (
        _tool_activity("mcp__daily__list_daily_run_artifacts", {"target": "success"}, req)
        == "成功基线 · Run #51200000001"
    )
    assert (
        _tool_activity(
            "mcp__daily__read_daily_artifact",
            json.dumps(
                {
                    "artifact_id": ARTIFACT_ID,
                    "file_path": (
                        "ascend-logs.tar.gz!"
                        "collected-logs/node0/external-dp/node_0_external_dp_logs.tar.gz!"
                        "node-0/rank-0.log"
                    ),
                }
            ),
            req,
        )
        == "rank-0.log"
    )
    assert (
        _tool_activity(
            "mcp__daily__read_daily_artifact",
            {"artifact_id": ARTIFACT_ID, "file_path": ""},
            req,
        )
        == f"Artifact #{ARTIFACT_ID}"
    )
