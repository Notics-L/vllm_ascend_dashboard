import json
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from workflow_actions import function_cron, python_runner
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
            id=7, name="no-op", updated_by="tester", source="def handler(event): return 1", cron="* * * * *",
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
        with patch.object(function_cron, "SessionLocal", return_value=db):
            await function_cron.enqueue_due_functions()

        run, audit = db.entries
        self.assertIsInstance(run, FunctionRun)
        self.assertEqual(run.status, "queued")
        self.assertEqual(audit.action, "定时运行函数")
        self.assertTrue(audit.command_text.endswith("no-op (#23)"))
        self.assertIsInstance(db.next_run_at, datetime)
        self.assertTrue(db.committed)
