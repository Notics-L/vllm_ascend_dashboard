"""Local-only receiver, edit, IAM and closure checks using fictional records."""

import asyncio
import json
import secrets
from contextlib import nullcontext
from datetime import datetime, timedelta
from pathlib import Path
from time import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
import pytest
import pytest_asyncio
import yaml
from database.migrations.task_queue import COLLECTION_TASKS_DDL
from fastapi import Depends, FastAPI, HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker
from sqlalchemy.schema import CreateTable
from tests.bugfix_https import publish_fixture, serve_git
from tests.mysql_test_db import create_test_engine, reset_tables

from api.v1 import system_config
from api.v1.main2main_bugfix import router
from iam import guard
from iam.catalog import PERMISSIONS, ROUTE_PERMISSIONS, builtin_permissions
from infrastructure.clients import github_http
from infrastructure.core import github_config
from infrastructure.db.base import get_db
from infrastructure.persistence.models import ProjectDashboardConfig
from infrastructure.persistence.models.main2main_bugfix import (
    Applied,
    Audit,
    Batch,
    ClosureCheck,
    Item,
    Snapshot,
    SyncState,
)
from main2main_bugfix import closure, delivery, jobs, service, sync
from main2main_bugfix.feed import BATCH, ITEM, SNAP, InvalidFeed, digest, load
from main2main_bugfix.fields import LIST_FIELDS, now, utc

pytestmark = pytest.mark.asyncio
PREFIX = "/api/v1/main2main/bugfix"
TIME = "2026-01-02 00:01:00 +08:00"


def encode(obj):
    return (json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def seed(root, **extra):
    directory = root / "selected-data"
    (directory / "records").mkdir(parents=True)
    (root / "updates").mkdir()
    batch = {
        "id": 1,
        "file_sha256": "a" * 64,
        "stored_path": "",
        "filename": "sample.csv",
        "imported_at": TIME,
        "warnings_json": "[]",
        "row_count": 1,
        "new_count": 1,
        "changed_count": 0,
        "unchanged_count": 0,
    }
    item = {
        **dict.fromkeys(LIST_FIELDS),
        "id": 1,
        "business_key": "example-1",
        "latest_batch_id": 1,
        "manual_fields_json": "{}",
        "merge_time": TIME,
        "first_seen_at": TIME,
        "status_changed_at": TIME,
        "pr_number": "123",
        "pr_title": "Example 100%",
        "status": "待适配",
        "ascend_conclusion": "需要适配",
        "owner": "sample",
        "responsibility_area": "a/b；c; c",
        "raw_json": "omit",
        "notes": "demo",
        **extra,
    }
    snap = {
        "id": 1,
        "item_id": 1,
        "batch_id": 1,
        "business_key": item["business_key"],
        "observed_at": TIME,
        "change_type": "new",
        "data_json": json.dumps(item),
    }
    body = encode([BATCH, batch]) + encode([ITEM, item]) + encode([SNAP, snap])
    (directory / "records/data.jsonl").write_bytes(body)
    meta = encode(
        {
            "files": [
                {
                    "path": "records/data.jsonl",
                    "bytes": len(body),
                    "sha256": digest(body),
                    "rows": 3,
                }
            ],
            "counts": {BATCH: 1, ITEM: 1, SNAP: 1},
        }
    )
    (directory / "inventory.json").write_bytes(meta)
    return item, digest(meta)


def delta(root, item, parent, seq=1):
    directory = root / "updates" / f"{seq:08d}"
    directory.mkdir(exist_ok=True)
    data = encode([ITEM, item])
    (directory / "00000.jsonl").write_bytes(data)
    meta = encode(
        {
            "version": 1,
            "sequence": seq,
            "previous": parent,
            "report_day": "2026-01-03",
            "hashes": {"00000.jsonl": digest(data)},
            "counts": {ITEM: 1},
        }
    )
    (directory / "manifest.json").write_bytes(meta)
    return digest(meta)


@pytest_asyncio.fixture
async def factory(monkeypatch):
    monkeypatch.setenv("BUGFIX_OFFLINE", "1")
    monkeypatch.delenv("BUGFIX_LOCAL_SCHEDULER", raising=False)
    monkeypatch.delenv("BUGFIX_SYNC_ENABLED", raising=False)
    engine = create_test_engine()
    try:
        await reset_tables(
            engine,
            [m.__table__ for m in (Applied, Audit, Batch, ClosureCheck, Item, Snapshot, SyncState)],
        )
        yield async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    finally:
        await engine.dispose()


async def write(factory, revision, **values):
    async with factory() as db:
        return await service.update(db, 1, revision, values, "example-editor")


async def test_replay_protects_clears_grouped_fields_and_derived_counts(tmp_path, factory):
    original, parent = seed(tmp_path)
    await sync.receive(factory, tmp_path)
    async with factory() as db:
        assert (await service.search(db, q="#123", page=3, page_size=1, responsibility_area="a/b"))[
            "page"
        ] == 1
        assert (await service.search(db, q="_", page=1, page_size=10))["total"] == 0
        assert (await service.search(db, q="%", page=1, page_size=10, responsibility_area="b"))[
            "total"
        ] == 0
        data = await service.details(db, 1)
        assert data["areas"] == ["a/b", "c"] and data["merge_time"] == "2026-01-01T16:01:00Z"
        assert "raw_json" not in data["snapshots"][0]["data"]
    await write(
        factory,
        1,
        owner="",
        status="静态闭环",
        special_owner="local",
        closure_pr="45",
        archive_scenario="demo",
    )
    delta(
        tmp_path,
        dict(
            original,
            owner="new",
            special_owner=None,
            pr_title="updated",
            status="待确认",
            status_changed_at=None,
        ),
        parent,
    )
    assert (await sync.receive(factory, tmp_path))["applied"] == 1
    assert not any((await sync.receive(factory, tmp_path))["rows"].values())
    async with factory() as db:
        data = await service.details(db, 1)
        assert data["owner"] is None and data["special_owner"] == "local"
        assert data["pr_title"] == "updated" and data["status"] == "静态闭环"
        assert data["closure_pr"].endswith("/45") and data["archive_scenario"] == "demo"
        assert data["check"] == "pending" and data["closed_at"] is None
        assert data["audit"][0]["changes"]["owner"] == ["sample", None]
        summary = await service.summary(db)
        assert summary["today"]["closed"] == 1 and summary["batches"] == summary["sequence"] == 1
        assert summary["statuses"]["静态闭环"] == 1 and summary["conclusions"]["需要适配"] == 1


async def test_mysql_preserves_fractional_merge_and_observation_times(tmp_path, factory):
    seed(tmp_path, merge_time="2026-01-01T23:59:59.999+08:00")
    feed = load(tmp_path)
    feed.tables[SNAP][1]["observed_at"] = "2026-01-01T23:59:59.234567+08:00"
    async with factory.begin() as db:
        await sync.apply(db, feed)
    async with factory() as db:
        data = await service.details(db, 1)
        assert data["merge_time"] == "2026-01-01T15:59:59.999000Z"
        assert data["snapshots"][0]["at"] == "2026-01-01T15:59:59.234567Z"


async def test_fold_source_manual_before_last_version(tmp_path):
    row, parent = seed(tmp_path, manual_fields_json='{"status":true}')
    parent = delta(
        tmp_path,
        dict(row, status="静态闭环", manual_fields_json="{}", status_changed_at=None),
        parent,
    )
    delta(tmp_path, dict(row, status="待确认", pr_title="new"), parent, seq=2)
    image = load(tmp_path).tables[ITEM][1]
    assert (
        image["status"] == "待适配"
        and image["status_changed_at"] == TIME
        and image["pr_title"] == "new"
    )


@pytest.mark.parametrize(
    "damage", ["parent", "gap", "digest", "relationship", "duplicates", "identity", "symlink"]
)
async def test_invalid_delivery(tmp_path, damage):
    row, parent = seed(tmp_path)
    if damage == "relationship":
        row["latest_batch_id"] = 2
    if damage == "identity":
        row["business_key"] = "other"
    delta(tmp_path, row, "bad" if damage == "parent" else parent, 2 if damage == "gap" else 1)
    data = tmp_path / "updates/00000001/00000.jsonl"
    if damage == "digest":
        data.write_bytes(b"\n")
    if damage == "duplicates":
        original = tmp_path / "selected-data/inventory.json"
        inv = json.loads(original.read_bytes())
        inv["files"] *= 2
        original.write_bytes(encode(inv))
    if damage == "symlink":
        original = data.with_name("link")
        data.rename(original)
        data.symlink_to(original)
    with pytest.raises(InvalidFeed):
        load(tmp_path)


async def test_failure_is_atomic_and_history_is_pinned(tmp_path, factory):
    row, parent = seed(tmp_path)
    await sync.receive(factory, tmp_path)
    delta(tmp_path, dict(row, pr_title="first"), parent)
    await sync.receive(factory, tmp_path)
    delta(tmp_path, dict(row, pr_title="rewritten"), parent)
    with pytest.raises(RuntimeError, match="已保留"):
        await sync.receive(factory, tmp_path)
    first = delta(tmp_path, dict(row, pr_title="first"), parent)
    delta(tmp_path, dict(row, pr_title="second", merge_time="invalid"), first, 2)
    with pytest.raises(RuntimeError):
        await sync.receive(factory, tmp_path)
    async with factory() as db:
        data = await service.summary(db)
        assert data["failed"] and data["sequence"] == 1
        assert (await db.get(Item, 1)).pr_title == "first"
    delta(tmp_path, dict(row, pr_title="valid"), first, 2)
    await sync.receive(factory, tmp_path)
    async with factory() as db:
        assert not (await service.summary(db))["failed"]


async def test_one_winner_on_concurrent_save(tmp_path, factory):
    seed(tmp_path)
    await sync.receive(factory, tmp_path)
    results = await asyncio.gather(
        write(factory, 1, owner="A"), write(factory, 1, owner="B"), return_exceptions=True
    )
    assert sum(isinstance(r, HTTPException) and r.status_code == 409 for r in results) == 1
    assert sum(isinstance(r, dict) and r["revision"] == 2 for r in results) == 1
    async with factory() as db:
        assert await db.scalar(select(func.count()).select_from(Audit)) == 1


async def test_full_edit_contract_and_actor(tmp_path, factory, monkeypatch):
    seed(tmp_path)
    await sync.receive(factory, tmp_path)
    app = FastAPI(dependencies=[Depends(guard.authorize_request)])
    app.include_router(router, prefix=PREFIX)

    async def session():
        async with factory() as db:
            yield db

    app.dependency_overrides[get_db] = session
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://example.invalid"
    ) as client:
        url = PREFIX + "/items/1"
        for path, spec in _schema().items():
            for method in spec:
                response = await client.request(method, PREFIX + path.format(item_id=1))
                assert response.status_code == 401, (method, path)
        client.headers["Authorization"] = "Bearer unit-test"
        assert (await client.get(url)).status_code == 401
        with monkeypatch.context() as context:
            context.setattr(guard, "security", AsyncMock(return_value=None))
            response = await client.get(url)
            assert response.status_code == 401 and response.headers["www-authenticate"] == "Bearer"
        actor = SimpleNamespace(id=1, role="user", is_active=True, username="tester")
        monkeypatch.setattr(guard, "get_current_user", AsyncMock(return_value=actor))
        access = AsyncMock(return_value={"permissions": [], "authorization_version": "v1"})
        monkeypatch.setattr(guard, "effective_access", access)
        assert (await client.get(PREFIX + "/summary")).status_code == 200
        assert (await client.get(PREFIX + "/items")).status_code == 200
        assert (await client.post(PREFIX + "/sync")).status_code == 503
        monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "1")
        monkeypatch.setenv("BUGFIX_DATA_DIR", str(tmp_path))
        submit = AsyncMock(return_value=True)
        monkeypatch.setattr(jobs, "submit", submit)
        assert (await client.post(PREFIX + "/sync")).json() == {"status": "queued"}
        submit.assert_awaited_once()
        for bad in (
            {},
            {"owner": "x" * 501},
            {"actor": "bad"},
            {"status": "invalid"},
            {"status": None},
            {"closure_pr": "123"},
            {"closure_pr": "https://example.invalid/pull/123", "archive_scenario": "a"},
        ):
            assert (await client.patch(url, json={"revision": 1, **bad})).status_code == 422
        values = {
            "owner": "example",
            "special_owner": "demo",
            "responsibility_area": "a/b;b",
            "status": "待确认",
            "closure_pr": "78",
            "archive_scenario": "demo",
        }
        assert (await client.patch(url, json={"revision": 1, **values})).status_code == 200
        assert (await client.patch(url, json={"revision": 1, **values})).status_code == 409
        assert (
            await client.patch(url, json={"revision": 2, "archive_scenario": None})
        ).status_code == 422
        data = (await client.get(url)).json()
        assert data["areas"] == ["a/b", "b"] and data["check"] == "pending"
        assert data["audit"][0]["actor"] == "tester" and data["status"] == "待确认"
        assert (await client.get(PREFIX + "/items/100")).status_code == 404
        assert (await client.get(PREFIX + "/items?page_size=101")).status_code == 422
        assert (await client.get(PREFIX + "/imports")).json()[0]["row_count"] == 1
        cleared = (await client.patch(url, json={"revision": 2, "closure_pr": None})).json()
        assert cleared["archive_scenario"] is None and cleared["check"] is None
        access.assert_not_awaited()


async def test_closure_limit_and_merged_results(monkeypatch):
    monkeypatch.setenv("BUGFIX_OFFLINE", "0")
    monkeypatch.setenv("BUGFIX_CLOSURE_ENABLED", "1")
    url = closure.reference("42")
    request = httpx.Request("GET", "https://example.invalid/")
    response = AsyncMock(
        side_effect=[
            httpx.Response(429, headers={"Retry-After": "120"}, request=request),
            httpx.Response(404, request=request),
            httpx.Response(200, json={"merged_at": "2026-01-02T09:00:00Z"}, request=request),
            httpx.ReadTimeout("test"),
        ]
    )
    client = AsyncMock()
    client.__aenter__.return_value.get = response
    monkeypatch.setattr(closure, "GitHubAsyncClient", Mock(return_value=client))
    start = now()
    assert (await closure.lookup(url)).retry >= start + timedelta(seconds=120)
    assert (await closure.lookup(url)).missing
    assert (await closure.lookup(url)).merged_at == datetime(2026, 1, 2, 9)
    assert (await closure.lookup(url)).retry
    monkeypatch.setenv("BUGFIX_OFFLINE", "1")
    assert (await closure.lookup(url)).retry and response.await_count == 4


async def test_late_result_never_overwrites_new_reference(tmp_path, factory, monkeypatch):
    seed(tmp_path)
    await sync.receive(factory, tmp_path)
    await write(factory, 1, closure_pr="12", archive_scenario="sample")
    async with factory.begin() as db:
        (await db.get(ClosureCheck, 1)).retry_at = now()
    lookup = closure.lookup

    async def changed(_url):
        monkeypatch.setattr(closure, "lookup", lookup)
        await write(factory, 2, closure_pr="13")
        await write(factory, 3, closure_pr="12")
        return closure.Result(merged_at=utc(TIME))

    monkeypatch.setattr(closure, "lookup", changed)
    await closure.retry_one(factory)
    async with factory.begin() as db:
        assert (await db.get(Item, 1)).closed_at is None
        (await db.get(ClosureCheck, 1)).retry_at = now()
    monkeypatch.setattr(
        closure, "lookup", AsyncMock(return_value=closure.Result(merged_at=utc(TIME)))
    )
    await closure.retry_one(factory)
    async with factory() as db:
        i = await db.get(Item, 1)
        assert i.closed_at == utc(TIME) and i.status == "待适配" and i.revision == 5
        assert await db.get(ClosureCheck, 1) is None


async def test_scheduler_continues_after_bugfix_registration_errors(monkeypatch):
    from scheduler.service import DataSyncScheduler, settings

    monkeypatch.setenv("BUGFIX_OFFLINE", "0")
    monkeypatch.delenv("BUGFIX_LOCAL_SCHEDULER", raising=False)
    monkeypatch.setattr(settings, "PROJECT_DASHBOARD_CACHE_INTERVAL_MINUTES", 1440)

    def scheduled(fail=None):
        runner = DataSyncScheduler()
        runner._initialized = True
        runner.scheduler = Mock(running=False)
        runner.scheduler.get_jobs.return_value = []
        registered = set()

        def add_job(*args, **kwargs):
            if kwargs["id"] == fail:
                raise ValueError("registration failed")
            registered.add(kwargs["id"])

        runner.scheduler.add_job.side_effect = add_job
        runner.start()
        runner.scheduler.start.assert_called_once()
        return registered

    monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "0")
    monkeypatch.setenv("BUGFIX_CLOSURE_ENABLED", "0")
    baseline = scheduled()
    assert {"main2main_sync", "cleanup_logs", jobs.SYNC} <= baseline
    baseline.remove(jobs.SYNC)  # The default online mode polls for a saved token.
    monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "1")
    monkeypatch.setenv("BUGFIX_CLOSURE_ENABLED", "1")
    assert scheduled(jobs.SYNC) == baseline | {jobs.CLOSURE}
    assert scheduled(jobs.CLOSURE) == baseline | {jobs.SYNC}
    monkeypatch.setattr(jobs, "register", Mock(side_effect=ImportError))
    assert scheduled() == baseline


async def test_schedule_is_opt_in_and_deduplicated(tmp_path, factory, monkeypatch):
    monkeypatch.delenv("BUGFIX_SYNC_ENABLED", raising=False)
    scheduler = Mock()
    jobs.register(scheduler)
    scheduler.add_job.assert_not_called()
    monkeypatch.setenv("BUGFIX_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "1")
    monkeypatch.setattr(jobs, "SessionLocal", factory)
    create = AsyncMock()
    monkeypatch.setattr(jobs.TaskManager, "create_task", create)
    jobs.register(scheduler)
    assert scheduler.add_job.call_count == 1
    await jobs.enqueue(jobs.SYNC)
    assert create.await_args.args[1:] == (jobs.SYNC, {}, jobs.SYNC + ":active")
    seed(tmp_path)
    await jobs.run(jobs.SYNC, factory)
    await jobs.enqueue(jobs.SYNC)
    assert create.await_count == 1


@pytest_asyncio.fixture
async def sync_app(factory, monkeypatch):
    app = FastAPI()
    app.include_router(router, prefix=PREFIX)

    async def session():
        async with factory() as db:
            yield db

    app.dependency_overrides[get_db] = session
    monkeypatch.setattr(jobs, "SessionLocal", factory)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://example.invalid"
    ) as client:
        yield app, client


async def test_local_toolbar_receives_new_deltas_and_rejects_concurrent_run(
    tmp_path, factory, sync_app, monkeypatch
):
    app, client = sync_app
    row, parent = seed(tmp_path)
    await sync.receive(factory, tmp_path)
    await write(factory, 1, owner="maintainer")
    delta(tmp_path, dict(row, pr_title="next", owner="upstream"), parent)
    monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "1")
    monkeypatch.setenv("BUGFIX_LOCAL_SCHEDULER", "1")
    monkeypatch.setenv("BUGFIX_DATA_DIR", str(tmp_path))
    async with app.router.lifespan_context(app):
        receiver = app.state.bugfix_receiver
        assert not jobs.enabled(jobs.SYNC)
        before = (await client.get(PREFIX + "/summary")).json()
        assert before["sync_enabled"] and before["sequence"] == 0
        assert not before["sync_running"]
        async with receiver.lock:
            assert (await client.get(PREFIX + "/summary")).json()["sync_running"]
            assert (await client.post(PREFIX + "/sync")).json() == {"status": "running"}
        reply = await client.post(PREFIX + "/sync", json={"source": "/not-used"})
        assert reply.json()["applied"] == 1 and reply.json()["status"] == "completed"
        item = (await client.get(PREFIX + "/items/1")).json()
        assert item["owner"] == "maintainer" and item["pr_title"] == "next"
        repeated = (await client.post(PREFIX + "/sync")).json()
        assert repeated["applied"] == 0 and not any(repeated["rows"].values())
        (tmp_path / "updates/00000001/00000.jsonl").write_bytes(b"invalid")
        failure = await client.post(PREFIX + "/sync")
        assert failure.status_code == 503 and str(tmp_path) not in failure.text
        current = (await client.get(PREFIX + "/summary")).json()
        assert current["failed"] and current["sequence"] == 1 and current["total"] == 1
    assert not hasattr(app.state, "bugfix_receiver")


async def test_toolbar_disabled_and_queue_modes(sync_app, monkeypatch):
    _, client = sync_app
    create = AsyncMock(side_effect=[32, None])
    monkeypatch.setattr(jobs.TaskManager, "create_task", create)
    assert not (await client.get(PREFIX + "/summary")).json()["sync_enabled"]
    assert (await client.post(PREFIX + "/sync")).status_code == 503
    create.assert_not_awaited()
    monkeypatch.setenv("BUGFIX_OFFLINE", "0")
    monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "1")
    monkeypatch.setattr(jobs, "queued", AsyncMock(return_value=True))
    assert (await client.get(PREFIX + "/summary")).json()["sync_running"]
    stats = AsyncMock(return_value={})
    monkeypatch.setattr(service, "summary", stats)
    assert (await client.get(PREFIX + "/summary?sync_only=true")).json() == {
        "sync_enabled": True,
        "sync_running": True,
    }
    stats.assert_not_awaited()
    assert (await client.post(PREFIX + "/sync")).json() == {"status": "queued"}
    assert (await client.post(PREFIX + "/sync")).json() == {"status": "running"}
    assert all(
        call.args[1:] == (jobs.SYNC, {}, jobs.SYNC + ":active") for call in create.await_args_list
    )
    monkeypatch.setenv("BUGFIX_LOCAL_SCHEDULER", "1")
    assert jobs.sync_mode() == "off"
    assert (await client.post(PREFIX + "/sync")).status_code == 503


async def test_daily_local_timer_honors_beijing_cutoff_and_catches_up(
    factory, monkeypatch, tmp_path
):
    monkeypatch.setenv("BUGFIX_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(jobs, "SessionLocal", factory)
    monkeypatch.setattr(jobs, "now", lambda: datetime(2026, 1, 2, 2, 29, 59))
    monkeypatch.setattr(sync, "now", jobs.now)
    seed(tmp_path)
    receiver = jobs.LocalReceiver()
    assert await receiver.receive() is not None
    assert await receiver.receive() is None
    monkeypatch.setattr(jobs, "now", lambda: datetime(2026, 1, 2, 2, 30))
    monkeypatch.setattr(sync, "now", jobs.now)
    assert await receiver.receive() is not None
    assert await receiver.receive() is None
    monkeypatch.setattr(jobs, "now", lambda: datetime(2026, 1, 3, 6))
    assert await receiver.receive() is not None


async def test_bugfix_requires_only_an_authenticated_session():
    expected = {
        f"{method.upper()} {PREFIX}{path}" for path, spec in _schema().items() for method in spec
    }
    assert len(expected) == 6
    assert {k for k, v in ROUTE_PERMISSIONS.items() if v == "session.authenticated"} == expected
    assert PERMISSIONS["session.authenticated"]["level"] == "N"
    assert not any(code.startswith("main2main.bugfix.") for code in PERMISSIONS)
    for role in ("user", "admin", "super_admin"):
        assert "session.authenticated" not in builtin_permissions(role)


async def test_deploy_key_transport_is_read_only_and_audited(
    tmp_path, monkeypatch, github_audit_records
):
    calls = []

    def fake_run(args, **kwargs):
        if args[1] == "fetch":
            assert github_audit_records[0]["result"] == "pending"
        calls.append((args, kwargs["env"]))

    monkeypatch.setattr(github_http.subprocess, "run", fake_run)
    monkeypatch.setattr(github_http, "wait_for_github_audit", asyncio.run)
    key = tmp_path / "sample"
    key.touch()

    def fetch(branch):
        github_http.fetch_private_delivery(
            cwd=str(tmp_path),
            repository="example/dashboard",
            branch=branch,
            key_file=str(key),
            hosts_file=str(key),
        )

    with pytest.raises(ValueError):
        fetch("-bad-ref")
    assert not calls
    await asyncio.to_thread(fetch, "data/example")
    assert [args[1] for args, _ in calls] == ["check-ref-format", "init", "fetch"]
    args, env = calls[-1]
    assert args[-1] == "refs/heads/data/example" and "--no-recurse-submodules" in args
    assert (
        env["GIT_ALLOW_PROTOCOL"] == "ssh" and "StrictHostKeyChecking=yes" in env["GIT_SSH_COMMAND"]
    )
    assert "SSH_AUTH_SOCK" not in env and "DATABASE_URL" not in env
    assert github_audit_records[0]["result"] == "success"
    assert github_audit_records[0]["source"] == "main2main_bugfix_deploy_key"
    assert github_audit_records[0]["credential_source"] is None
    assert github_audit_records[0]["repository"] is None


@pytest.fixture
def git_source(monkeypatch):
    monkeypatch.setenv("BUGFIX_REPOSITORY", "example/dashboard")
    monkeypatch.setenv("BUGFIX_BRANCH", "data/example")
    for key in ("BUGFIX_KEY_FILE", "BUGFIX_KNOWN_HOSTS", "BUGFIX_TOKEN_FILE"):
        monkeypatch.delenv(key, raising=False)

    def configure(path=None, *, mode="https"):
        monkeypatch.setenv("BUGFIX_OFFLINE", "0")
        monkeypatch.setenv("BUGFIX_AUTH_MODE", mode)
        if path is not None:
            monkeypatch.setenv("BUGFIX_TOKEN_FILE", str(path))

    return configure


@pytest.mark.parametrize(
    "mode, content",
    [
        pytest.param("https", None, id="missing"),
        pytest.param("https", "", id="empty"),
        pytest.param("https", "wrong-type", id="wrong-type"),
        pytest.param("https", "github_pat_a\nsecond", id="multiple-lines"),
        pytest.param("https", "github_pat_" + "a" * 520, id="oversized"),
        pytest.param("http", "github_pat_" + "fixture", id="unknown-mode"),
    ],
)
async def test_invalid_https_configuration_never_falls_back(
    tmp_path, monkeypatch, git_source, mode, content
):
    path = tmp_path / "token"
    if content is not None:
        path.write_text(content)
    git_source(path, mode=mode)
    # Keep SSH preflight viable even when the token is missing.
    for key in ("BUGFIX_KEY_FILE", "BUGFIX_KNOWN_HOSTS"):
        ssh_file = tmp_path / key
        ssh_file.touch()
        monkeypatch.setenv(key, str(ssh_file))
    error = "token file" if mode == "https" else "authentication mode"
    with patch("subprocess.run") as git, pytest.raises(ValueError, match=error):
        delivery.fetch()
    git.assert_not_called()


async def test_https_default_uses_only_the_existing_collector_mount(git_source):
    root = Path(__file__).resolve().parents[2]
    services = yaml.safe_load((root / "deploy/compose/production/compose.yml").read_text())["services"]
    mounts = [
        (name, volume)
        for name, service in services.items()
        for volume in service.get("volumes", [])
        if isinstance(volume, dict) and "DASHBOARD_BUGFIX_SSH_DIR" in volume.get("source", "")
    ]
    assert len(mounts) == 1
    name, mount = mounts[0]
    assert name == "collector" and mount["type"] == "bind" and mount["read_only"]
    assert mount["bind"]["create_host_path"] is False
    assert not (root / "deploy/config-templates/bugfix-ssh/token").exists()
    git_source()
    with patch.object(delivery, "fetch_private_delivery") as fetch, patch.object(delivery, "read_tree"):
        delivery.fetch()
    assert fetch.call_args.kwargs["token_file"] == f"{mount['target']}/token"


TOKEN_URL = "/api/v1/system/config/github/bugfix-token"


@pytest_asyncio.fixture
async def token_api(sync_app, factory, monkeypatch):
    app, client = sync_app
    app.include_router(system_config.router, prefix="/api/v1/system/config",
                       dependencies=[Depends(guard.authorize_request)])
    client.headers["Authorization"] = "Bearer unit-test"
    actor = SimpleNamespace(id=1, role="super_admin", auth_time=int(time()))
    grants = {"permissions": builtin_permissions(actor.role), "authorization_version": "v1"}

    async def user(*args, request, **kwargs):
        request.state.auth_time = actor.auth_time
        return actor

    monkeypatch.setattr(guard, "get_current_user", user)
    monkeypatch.setattr(guard, "effective_access", AsyncMock(return_value=grants))
    del app.dependency_overrides[get_db]  # Exercise the actual rollback and exception logger.
    monkeypatch.setattr("infrastructure.db.base.SessionLocal", factory)
    monkeypatch.setenv("BUGFIX_OFFLINE", "0")
    monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "0")
    # Shadow shared tables only on this test's connection.
    async with factory.kw["bind"].connect() as conn:
        config = CreateTable(ProjectDashboardConfig.__table__).compile(dialect=conn.dialect)
        for ddl in (str(config), COLLECTION_TASKS_DDL):
            await conn.exec_driver_sql(ddl.replace("CREATE TABLE", "CREATE TEMPORARY TABLE", 1))
        await conn.commit()
        factory.configure(bind=conn)
        yield client, actor, grants


async def test_bugfix_token_permissions_and_redaction(token_api, monkeypatch, caplog):
    client, actor, grants = token_api
    actor.auth_time = 0
    for method in ("GET", "PUT", "DELETE"):
        for permission in ("system.read", "system.github"):
            grants["permissions"] = [permission]
            assert (await client.request(method, TOKEN_URL)).status_code == 403
        grants["permissions"] = builtin_permissions(actor.role)
        assert (await client.request(method, TOKEN_URL)).status_code == (200 if method == "GET" else 428)
    actor.auth_time = int(time())
    marker = secrets.token_hex(12)
    for body in ({"other": marker}, {"token": [marker]}, {"token": marker}):
        response = await client.put(TOKEN_URL, json=body)
        assert response.status_code == 400 and marker not in response.text + caplog.text
    monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "1")
    assert (await client.get(TOKEN_URL)).json() == {"status": "disabled"}
    assert (await client.delete(TOKEN_URL)).status_code == 409


async def test_bugfix_token_atomic_queue_and_removal(token_api, factory, caplog):
    client, _, _ = token_api
    payload = {"token": "github_pat_" + secrets.token_hex(16)}
    await jobs.enqueue(jobs.SYNC)
    assert (await client.post(PREFIX + "/sync")).status_code == 503
    with patch.object(jobs.TaskManager, "create_task", side_effect=RuntimeError("queue down")):
        reply = await client.put(TOKEN_URL, json=payload)
        assert reply.status_code == 503 and "queue down" not in reply.text + caplog.text
    assert (await client.get(TOKEN_URL)).json() == {"status": "unset"}
    assert (await client.put(TOKEN_URL, json=payload)).json() == {"status": "pending"}
    assert (await client.post(PREFIX + "/sync")).json() == {"status": "running"}
    other = {"token": "github_pat_" + secrets.token_hex(16)}
    assert (await client.put(TOKEN_URL, json=other)).status_code == 409
    async with factory() as db:
        row = (await db.scalars(select(ProjectDashboardConfig))).one()
        assert row.config_key == github_config.BUGFIX_TOKEN_KEY and payload["token"] not in str(row.config_value)
        assert await db.scalar(text("SELECT task_params FROM collection_tasks")) == "{}"
    async with github_config.bugfix_token_file(factory) as path:
        assert Path(path).read_text() == payload["token"]
        assert (await client.delete(TOKEN_URL)).status_code == 200
    assert not Path(path).exists()
    with patch.object(delivery, "fetch") as fetch:
        await jobs.run(jobs.SYNC, factory)
        fetch.assert_not_called()
    async with factory() as db:
        assert not await jobs.sync_enabled(db) and not await db.get(SyncState, 1)


async def test_bugfix_token_rotation(token_api, factory, tmp_path, monkeypatch, github_audit_records):
    client, _, _ = token_api
    monkeypatch.setattr(github_http, "wait_for_github_audit", asyncio.run)
    monkeypatch.setattr(delivery, "DEFAULT_REPOSITORY", "example/dashboard")
    monkeypatch.setattr(delivery, "DEFAULT_BRANCH", "data/example")
    seed(tmp_path / "feed")
    publish_fixture(tmp_path)
    first, new = ("github_pat_" + secrets.token_hex(16) for _ in range(2))
    with serve_git(tmp_path, monkeypatch) as (server, events):
        for supplied, accepted, status in (
            (first, new, "failed"), (None, first, "verified"),
            (new, first, "retained"), (new, new, "verified"),
        ):
            server.token = accepted.encode()
            if supplied:
                assert (await client.put(TOKEN_URL, json={"token": supplied})).status_code == 200
                # A cancelled worker must leave both initial setup and rotation retryable.
                with (
                    patch.object(delivery, "fetch", side_effect=asyncio.CancelledError),
                    pytest.raises(asyncio.CancelledError),
                ):
                    await jobs.run(jobs.SYNC, factory)
                assert (await client.get(TOKEN_URL)).json() == {"status": "pending"}
            else:
                await jobs.enqueue(jobs.SYNC)  # Retry the first credential without another PUT.
            async with factory() as db:
                assert await jobs.queued(db)
            with nullcontext() if status == "verified" else pytest.raises(RuntimeError, match="已保留原数据"):
                await jobs.run(jobs.SYNC, factory)
            assert (await client.get(TOKEN_URL)).json() == {"status": status}
            if status == "retained":
                async with github_config.bugfix_token_file(factory) as path:
                    assert Path(path).read_text() == first
            async with factory.begin() as db:
                await db.execute(text("UPDATE collection_tasks SET status='completed' WHERE status='pending'"))
        assert events.count("rejected") == 2
        assert [r["result"] for r in github_audit_records] == ["failed", "success"] * 2
    async with factory() as db:
        assert (await db.get(Item, 1)).pr_title == "Example 100%"


async def test_https_delivery_move_and_rotation(
    factory, tmp_path, github_audit_records, monkeypatch, git_source
):
    monkeypatch.setattr(github_http, "wait_for_github_audit", asyncio.run)
    monkeypatch.setenv("GIT_TRACE_CURL", "1")
    monkeypatch.setenv("GITHUB_TOKEN", "unrelated")
    feed = tmp_path / "feed"
    item, parent = seed(feed)
    publish_fixture(tmp_path)
    with serve_git(tmp_path, monkeypatch) as (server, events):
        server.token, rotated = (b"github_pat_" + secrets.token_hex(16).encode() for _ in range(2))
        first, second = (tmp_path / host / "token" for host in ("first", "second"))
        for path in (first, second):
            path.parent.mkdir()
            path.write_bytes(server.token + b"\n")

        git_source(first)
        assert (await sync.receive(factory))["sequence"] == 0
        await write(factory, 1, owner="manual")
        first.unlink()
        git_source(second)
        repeat = await sync.receive(factory)
        assert repeat["applied"] == 0 and not any(repeat["rows"].values())

        delta(feed, dict(item, pr_title="new analysis", owner="upstream"), parent)
        publish_fixture(tmp_path)
        server.token = rotated
        with pytest.raises(RuntimeError, match="已保留原数据"):
            await sync.receive(factory)
        async with factory() as db:
            assert (await db.get(Item, 1)).owner == "manual"
            assert (await db.get(SyncState, 1)).last_failure_at is not None
            assert await db.get(Applied, 1) is None

        replacement = second.with_suffix(".new")
        replacement.write_bytes(server.token)
        replacement.replace(second)
        assert (await sync.receive(factory))["sequence"] == 1
        async with factory() as db:
            row = await db.get(Item, 1)
            assert row.owner == "manual" and row.pr_title == "new analysis"
            assert (await db.get(SyncState, 1)).last_failure_at is None
    assert events.count("rejected") == 1 and events.count("POST") >= 3
    assert [r["result"] for r in github_audit_records] == ["success", "success", "failed", "success"]
    for record in github_audit_records:
        assert record["source"] == "main2main_bugfix_https_pat"
        assert record["repository"] is None and record["credential_source"] is None


async def test_offline_mode_never_fetches(monkeypatch):
    monkeypatch.setenv("BUGFIX_OFFLINE", "1")
    monkeypatch.setenv("BUGFIX_SYNC_ENABLED", "1")
    monkeypatch.delenv("BUGFIX_DATA_DIR", raising=False)
    transport = Mock()
    monkeypatch.setattr(delivery, "fetch_private_delivery", transport)
    with pytest.raises(RuntimeError):
        delivery.fetch()
    assert not jobs.enabled(jobs.SYNC)
    transport.assert_not_called()


def _schema():
    app = FastAPI()
    app.include_router(router)
    return app.openapi()["paths"]
