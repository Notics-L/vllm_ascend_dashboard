"""上游测试服务的缓存接线测试（不依赖数据库）。"""
from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

import upstream_test.service as upstream_service
from upstream_test.service import UpstreamTestService


class _FakeResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value


class _FakeSession:
    """只实现 sync()/缓存读取用到的那几个方法。"""

    def __init__(self, snapshot=None):
        self.snapshot = snapshot
        self.added: list[object] = []
        self.commit_count = 0

    async def execute(self, _statement):
        return _FakeResult(self.snapshot)

    def add(self, obj) -> None:
        self.added.append(obj)

    async def flush(self) -> None:
        for index, obj in enumerate(self.added, start=1):
            if getattr(obj, "id", None) is None:
                obj.id = index

    async def commit(self) -> None:
        self.commit_count += 1


def _snapshot(version: str | None = "v0.33.0", commit_sha: str | None = "sha-33"):
    return SimpleNamespace(
        version_name=version,
        upstream_tests={"version": version, "commit_sha": commit_sha},
    )


def _payload() -> dict:
    summary = {"total": 0, "passed": 0, "failed": 0, "skipped": 0, "unknown": 0}
    return {
        "fetched_at": datetime.now(UTC),
        "source_repo": "vllm-ascend/upstream-test",
        "weekly_file": "upstream_cases_20261123082035.csv",
        "weekly_cases": [],
        "weekly_summary": summary,
        "weekly_failure_reasons": [],
        "version_name": "v0.34.0",
        "version_file": "v0.34.0.csv",
        "previous_version_name": "v0.33.0",
        "version_cases": [],
        "version_summary": summary,
        "version_failure_reasons": [],
        "issues": [],
        "issue_summary": {"open": 0, "resolved": 0, "other": 0},
        "issue_added_count": 0,
        "upstream_tests": {
            "available": True,
            "version": "v0.34.0",
            "commit_sha": "sha-34",
            "count": 2049,
        },
        "ci_summary": {"available": False},
        "warnings": [],
    }


@pytest.mark.asyncio
async def test_cached_ref_uses_last_success_snapshot_for_the_same_version() -> None:
    service = UpstreamTestService(_FakeSession(_snapshot()))

    assert await service._cached_ref() == {"version": "v0.33.0", "commit_sha": "sha-33"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "snapshot",
    [
        None,
        _snapshot(version=None, commit_sha=None),
        _snapshot(commit_sha=None),
        SimpleNamespace(version_name="v0.33.0", upstream_tests=None),
        # 旧快照没有版本字段：视为没有缓存，重新解析一次
        SimpleNamespace(version_name="v0.33.0", upstream_tests={"commit_sha": "sha-33"}),
    ],
)
async def test_cached_ref_is_empty_without_a_usable_entry(snapshot) -> None:
    service = UpstreamTestService(_FakeSession(snapshot))

    assert await service._cached_ref() is None


@pytest.mark.asyncio
async def test_sync_forwards_cached_ref_and_stores_the_new_commit(monkeypatch) -> None:
    payload = _payload()
    recorded: dict = {}

    class _RecordingCollector:
        async def collect(self, **kwargs):
            recorded.update(kwargs)
            return payload

    monkeypatch.setattr(upstream_service, "UpstreamTestCollector", _RecordingCollector)
    session = _FakeSession(_snapshot())

    result = await UpstreamTestService(session).sync()

    assert result["success"] is True
    # 上一次成功快照里的 commit 会被带进采集，命中后不再解析 tag
    assert recorded["cached_ref"] == {"version": "v0.33.0", "commit_sha": "sha-33"}
    # 新快照记录本次使用的 commit，供下一次同步复用
    saved = session.added[0]
    assert saved.upstream_tests["commit_sha"] == "sha-34"
    assert saved.version_name == "v0.34.0"
