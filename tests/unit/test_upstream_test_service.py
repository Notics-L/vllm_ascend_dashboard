"""上游测试服务的缓存接线测试（不依赖数据库）。"""
from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

import httpx
import pytest

import upstream_test.service as upstream_service
from upstream_test.landscape import LANDSCAPE_SCHEMA
from upstream_test.service import UpstreamTestService


class _FakeResult:
    def __init__(self, value, rows=None):
        self._value = value
        self._rows = rows or []

    def scalar_one_or_none(self):
        return self._value

    def all(self):
        return self._rows


class _FakeSession:
    """只实现 sync()/缓存读取/全景查询用到的那几个方法。"""

    def __init__(self, snapshot=None, rows=None):
        self.snapshot = snapshot
        self.rows = rows or []
        self.added: list[object] = []
        self.commit_count = 0

    async def execute(self, _statement):
        return _FakeResult(self.snapshot, self.rows)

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


def test_ref_cache_uses_last_success_snapshot_for_the_same_version() -> None:
    assert UpstreamTestService._ref_from_snapshot(_snapshot()) == {
        "version": "v0.33.0",
        "commit_sha": "sha-33",
    }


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
def test_ref_cache_is_empty_without_a_usable_entry(snapshot) -> None:
    assert UpstreamTestService._ref_from_snapshot(snapshot) is None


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


LANDSCAPE_TREE = [
    {"type": "blob", "path": "tests/v1/test_a.py", "size": 1024},
    {"type": "blob", "path": "tests/models/test_b.py", "size": 2048},
    {"type": "blob", "path": "tests/v1/helper.py", "size": 10},
]


def _landscape_snapshot(**overrides):
    values = {
        "id": 7,
        "version_name": "v0.34.0",
        "upstream_tests": {"version": "v0.34.0", "commit_sha": "sha-34"},
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def _landscape_service(monkeypatch, *, snapshot, cache=None):
    """用假快照 / 假缓存构造服务，避免依赖 MySQL。"""
    session = _FakeSession()
    service = UpstreamTestService(session)

    async def latest():
        return snapshot

    async def load_cache():
        return cache

    monkeypatch.setattr(service, "_latest_snapshot", latest)
    monkeypatch.setattr(service, "_load_landscape_cache", load_cache)
    return service, session


def _fake_tree_collector(monkeypatch, *, error=None, calls=None):
    class _Collector:
        async def fetch_test_tree(self, *, commit_sha):
            if calls is not None:
                calls.append(commit_sha)
            if error is not None:
                raise error
            return {"sha": "tree-1", "tree": LANDSCAPE_TREE, "truncated": False}

    monkeypatch.setattr(upstream_service, "UpstreamTestCollector", _Collector)


@pytest.mark.asyncio
async def test_landscape_is_computed_and_cached_by_version(monkeypatch) -> None:
    service, session = _landscape_service(monkeypatch, snapshot=_landscape_snapshot())
    calls: list[str] = []
    _fake_tree_collector(monkeypatch, calls=calls)

    result = await service.get_landscape()

    assert result["available"] is True
    assert result["cached"] is False
    assert calls == ["sha-34"]
    assert result["totals"]["files"] == 2
    saved = session.added[0]
    assert saved.version == "v0.34.0"
    assert saved.commit_sha == "sha-34"
    assert saved.payload["totals"]["files"] == 2
    assert session.commit_count == 1


@pytest.mark.asyncio
async def test_landscape_keeps_the_same_result_while_version_is_unchanged(monkeypatch) -> None:
    cached_payload = {
        "schema": LANDSCAPE_SCHEMA,
        "version": "v0.34.0",
        "totals": {"files": 2049},
        "areas": [],
    }
    cache = SimpleNamespace(version="v0.34.0", payload=cached_payload)
    service, session = _landscape_service(
        monkeypatch, snapshot=_landscape_snapshot(), cache=cache
    )
    _fake_tree_collector(monkeypatch, error=AssertionError("同版本不应重新取用例"))

    result = await service.get_landscape()

    assert result["cached"] is True
    assert result["totals"]["files"] == 2049
    assert session.added == []


@pytest.mark.asyncio
async def test_landscape_recomputes_when_payload_schema_is_outdated(monkeypatch) -> None:
    """升级 payload 结构后自动重算一次，不需要用户清缓存。"""
    cache = SimpleNamespace(
        version="v0.34.0",
        payload={"version": "v0.34.0", "totals": {"files": 2049}},  # 没有 schema
    )
    service, session = _landscape_service(monkeypatch, snapshot=_landscape_snapshot(), cache=cache)
    calls: list[str] = []
    _fake_tree_collector(monkeypatch, calls=calls)

    result = await service.get_landscape()

    assert result["cached"] is False
    assert calls == ["sha-34"]
    assert cache.payload["schema"] == LANDSCAPE_SCHEMA


@pytest.mark.asyncio
async def test_landscape_ignores_commit_drift_within_the_same_version(monkeypatch) -> None:
    """版本没变就不重算：即使快照里记录的 commit 变了，也沿用上一次的结果。"""
    snapshot = _landscape_snapshot(
        upstream_tests={"version": "v0.34.0", "commit_sha": "sha-moved"}
    )
    cache = SimpleNamespace(
        version="v0.34.0",
        payload={
            "schema": LANDSCAPE_SCHEMA,
            "version": "v0.34.0",
            "totals": {"files": 2049},
        },
    )
    service, _ = _landscape_service(monkeypatch, snapshot=snapshot, cache=cache)
    _fake_tree_collector(monkeypatch, error=AssertionError("同版本不应重新取用例"))

    result = await service.get_landscape()

    assert result["cached"] is True
    assert result["totals"]["files"] == 2049


@pytest.mark.asyncio
async def test_landscape_falls_back_to_cache_when_version_is_unknown(monkeypatch) -> None:
    """本次同步没读到 local/ 目录时，不应因为版本未知把已有全景清空。"""
    snapshot = _landscape_snapshot(version_name=None, upstream_tests={})
    cache = SimpleNamespace(
        version="v0.34.0", payload={"version": "v0.34.0", "totals": {"files": 2049}}
    )
    service, _ = _landscape_service(monkeypatch, snapshot=snapshot, cache=cache)
    _fake_tree_collector(monkeypatch, error=AssertionError("不应重新取用例"))

    result = await service.get_landscape()

    assert result["cached"] is True
    assert result["version"] == "v0.34.0"


@pytest.mark.asyncio
async def test_landscape_recomputes_and_replaces_cache_when_version_changes(monkeypatch) -> None:
    snapshot = _landscape_snapshot(
        version_name="v0.35.0",
        upstream_tests={"version": "v0.35.0", "commit_sha": "sha-35"},
    )
    old_cache = SimpleNamespace(
        version="v0.34.0", payload={"version": "v0.34.0", "totals": {"files": 2049}}
    )
    service, session = _landscape_service(monkeypatch, snapshot=snapshot, cache=old_cache)
    calls: list[str] = []
    _fake_tree_collector(monkeypatch, calls=calls)

    result = await service.get_landscape()

    assert result["cached"] is False
    assert calls == ["sha-35"]
    # 单行缓存被就地覆盖：旧版本的全景不再保留
    assert old_cache.version == "v0.35.0"
    assert old_cache.commit_sha == "sha-35"
    assert session.added == []


@pytest.mark.asyncio
async def test_landscape_does_not_cache_a_failed_computation(monkeypatch) -> None:
    service, session = _landscape_service(monkeypatch, snapshot=_landscape_snapshot())
    _fake_tree_collector(monkeypatch, error=httpx.ReadTimeout("boom"))

    result = await service.get_landscape()

    assert result["available"] is False
    assert "无法读取 vLLM 仓库文件树" in result["reason"]
    assert session.added == []
    assert session.commit_count == 0


@pytest.mark.asyncio
async def test_landscape_requires_a_pinned_commit(monkeypatch) -> None:
    service, _ = _landscape_service(
        monkeypatch,
        snapshot=_landscape_snapshot(upstream_tests={"version": "v0.34.0"}),
    )

    result = await service.get_landscape()

    assert result["available"] is False
    assert "缺少版本对应的 commit sha" in result["reason"]


@pytest.mark.asyncio
async def test_sync_never_touches_the_landscape_cache(monkeypatch) -> None:
    payload = _payload()

    class _RecordingCollector:
        async def collect(self, **kwargs):
            return payload

    monkeypatch.setattr(upstream_service, "UpstreamTestCollector", _RecordingCollector)
    session = _FakeSession(_snapshot())

    await UpstreamTestService(session).sync()

    # 手动同步只写快照，不读也不写全景缓存：版本不变就保持上一次的分析
    assert not any(
        isinstance(obj, upstream_service.UpstreamTestLandscapeCache) for obj in session.added
    )
