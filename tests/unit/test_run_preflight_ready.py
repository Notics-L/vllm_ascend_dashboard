"""Tests for deciding when a completed build should auto-run preflight."""
from release_management.collector import run_preflight_ready


class TestRunPreflightReady:
    def test_completed_statuses_ready(self):
        assert run_preflight_ready("success") is True
        assert run_preflight_ready("failure") is True
        assert run_preflight_ready("cancelled") is True

    def test_in_progress_statuses_not_ready(self):
        for status in ("in_progress", "queued", "waiting", "pending", "requested", ""):
            assert run_preflight_ready(status) is False
