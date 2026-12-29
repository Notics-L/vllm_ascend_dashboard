import json
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from database.migrations.action_python_schedules import _ensure_command_schedule_origin
from sqlalchemy import create_engine, text

from workflow_actions import function_cron, permissions, python_runner
from workflow_actions.function_models import FunctionRun

ROOTLESS_INFO = {
    "SecurityOptions": ["name=rootless"],
    "CgroupVersion": "2",
    "MemoryLimit": True,
    "SwapLimit": True,
    "CpuCfsQuota": True,
    "PidsLimit": True,
    "NCPU": 2,
}


class SandboxTest(unittest.IsolatedAsyncioTestCase):
    def test_schedule_origin_migration_preserves_old_and_new_runs(self):
        with create_engine("sqlite:///:memory:").begin() as conn:
            conn.execute(text("CREATE TABLE action_python_runs (id INT PRIMARY KEY)"))
            conn.execute(text("INSERT INTO action_python_runs (id) VALUES (1)"))
            _ensure_command_schedule_origin(conn)
            conn.execute(text("INSERT INTO action_python_runs (id, command_schedule_id) VALUES (2, 9)"))
            _ensure_command_schedule_origin(conn)
            rows = conn.execute(text("SELECT id, command_schedule_id FROM action_python_runs ORDER BY id"))
            self.assertEqual(rows.all(), [(1, None), (2, 9)])

    async def test_function_user_checks_the_invocation_source(self):
        db = MagicMock()
        for scheduled, schedule_id, required in [
            (False, None, ()),
            (True, None, ("actions.command.schedule",)),
            (False, 9, ("actions.schedule.trigger",)),
            (True, 9, ("actions.schedule.toggle",)),
        ]:
            with self.subTest(scheduled=scheduled, schedule_id=schedule_id), patch.object(
                permissions, "require_execution_user",
            ) as check:
                await permissions.require_function_user(db, 2, scheduled, command_schedule_id=schedule_id)
                check.assert_awaited_once_with(db, 2, "actions.command.run", *required)

    def test_rejects_unsafe_sandbox(self):
        for key, value in [
            ("SecurityOptions", ["name=seccomp"]),
            ("CgroupVersion", "1"),
            ("MemoryLimit", False),
            ("PidsLimit", False),
            ("CpuCfsQuota", False),
        ]:
            with self.subTest(key=key, value=value), patch.object(
                python_runner.subprocess, "check_output", return_value=json.dumps({**ROOTLESS_INFO, key: value})
            ):
                with self.assertRaisesRegex(RuntimeError, "requires a rootless Docker engine"):
                    python_runner.check_sandbox()

    def test_accepts_rootless_daemon_and_checks_local_pinned_image(self):
        pinned = "python@sha256:" + "a" * 64
        with (
            patch.dict(python_runner.os.environ, {"ACTIONS_PYTHON_IMAGE": pinned}),
            patch.object(python_runner.subprocess, "check_output", return_value=json.dumps(ROOTLESS_INFO)),
            patch.object(python_runner.subprocess, "run") as run,
        ):
            python_runner.check_sandbox()
        run.assert_called_once_with(
            ["docker", "image", "inspect", pinned], check=True, stdout=python_runner.subprocess.DEVNULL, timeout=8
        )

    async def test_guest_probe_does_not_dispatch_to_github(self):
        async def fake_execute(source, event, dispatch):
            self.assertIn("handler", source)
            self.assertEqual(event, {"marker": "ready"})
            with self.assertRaisesRegex(ValueError, "dispatch is disabled"):
                await dispatch({"op": "request"})
            return '{"result":"ready"}'

        with patch.object(python_runner, "execute", side_effect=fake_execute):
            await python_runner.check_guest()

    async def test_due_function_is_enqueued_and_audited_together(self):
        item = SimpleNamespace(
            id=7, name="no-op", updated_by="tester", setter_user_id=42,
            source="def handler(event): return 1", cron="* * * * *",
        )

        class DB:
            def __init__(self):
                self.entries = []
                self.committed = False
                self.next_run_at = None

            async def __aenter__(self):
                return self

            async def __aexit__(self, *exc):
                pass

            async def scalars(self, _query):
                return [item]

            def add(self, entry):
                self.entries.append(entry)

            async def flush(self):
                self.entries[0].id = 23

            async def execute(self, statement):
                self.next_run_at = statement.compile().params["next_run_at"]

            async def commit(self):
                self.committed = True

        db = DB()
        with (
            patch.object(function_cron, "SessionLocal", return_value=db),
            patch.object(function_cron, "require_function_user", return_value=SimpleNamespace(id=42, username="renamed")),
        ):
            await function_cron.enqueue_due_functions()

        run, audit = db.entries
        self.assertIsInstance(run, FunctionRun)
        self.assertEqual(run.status, "queued")
        self.assertEqual(run.user_id, 42)
        self.assertTrue(run.is_scheduled)
        self.assertEqual(run.username, "renamed")
        self.assertEqual(audit.action, "定时运行函数")
        self.assertTrue(audit.command_text.endswith("no-op (#23)"))
        self.assertIsInstance(db.next_run_at, datetime)
        self.assertTrue(db.committed)

    async def test_legacy_cron_is_paused_and_logged_without_username_fallback(self):
        item = SimpleNamespace(name="no-op", setter_user_id=None, updated_by="old", enabled=True)
        db = MagicMock()
        db.scalars = AsyncMock(return_value=[item])
        db.flush, db.commit = AsyncMock(), AsyncMock()
        db.__aenter__.return_value = db
        with patch.object(function_cron, "SessionLocal", return_value=db):
            await function_cron.enqueue_due_functions()
        self.assertFalse(item.enabled)
        self.assertIsNone(item.next_run_at)
        run, audit = (call.args[0] for call in db.add.call_args_list)
        self.assertEqual(run.status, "failed")
        self.assertIn("用户归属", run.output)
        self.assertIn("用户归属", audit.command_text)
        db.commit.assert_awaited_once()

    async def test_worker_propagates_command_schedule_origin(self):
        run = FunctionRun(id=7, user_id=2, username="tester", is_scheduled=False, command_schedule_id=9,
                          status="queued", source="code", event={})
        db = MagicMock()
        db.scalar, db.execute, db.commit = AsyncMock(return_value=run), AsyncMock(), AsyncMock()
        db.__aenter__.return_value = db
        with (
            patch.object(python_runner, "SessionLocal", return_value=db),
            patch.object(permissions, "require_execution_user", return_value=SimpleNamespace(id=2, username="tester")) as check,
            patch.object(python_runner, "execute", return_value="done") as guest,
        ):
            self.assertTrue(await python_runner.process_next())
            check.assert_awaited_once_with(db, 2, "actions.command.run", "actions.schedule.trigger")
            dispatch = guest.await_args.args[2]
            self.assertEqual(dispatch.command_schedule_id, 9)
            self.assertFalse(dispatch.scheduled)

    async def test_revoked_queued_invocation_never_starts_guest(self):
        run = FunctionRun(id=7, user_id=2, username="tester", is_scheduled=True,
                          status="queued", source="code", event={"param": 1})
        db = MagicMock()
        db.scalar, db.execute, db.commit = AsyncMock(return_value=run), AsyncMock(), AsyncMock()
        db.__aenter__.return_value = db
        with (
            patch.object(python_runner, "SessionLocal", return_value=db),
            patch.object(python_runner, "require_function_user", side_effect=PermissionError("已撤权")) as check,
            patch.object(python_runner, "execute") as guest,
        ):
            self.assertTrue(await python_runner.process_next())
            check.assert_awaited_once_with(db, 2, True, command_schedule_id=None)
            guest.assert_not_awaited()
        self.assertEqual(run.status, "failed")
        self.assertIn("已撤权", run.output)
        self.assertEqual((run.source, run.event), ("", {}))
        db.commit.assert_awaited_once()
