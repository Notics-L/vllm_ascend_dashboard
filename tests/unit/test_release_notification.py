"""Unit tests for release event severity mapping."""
from release_management.release_notification_service import (
    attribution_severity,
    event_severity,
)


class TestEventSeverity:
    def test_gate_block_is_critical(self):
        assert event_severity("block", "block") == "critical"

    def test_gate_warn_is_warning(self):
        assert event_severity("warn", "warn") == "warning"

    def test_preflight_warn_without_gate_is_warning(self):
        assert event_severity("warn", None) == "warning"

    def test_preflight_block_without_gate_is_warning(self):
        assert event_severity("block", "") == "warning"

    def test_pass_is_ignored(self):
        assert event_severity("pass", "pass") is None

    def test_skipped_is_ignored(self):
        assert event_severity("pass", "skipped") is None


class TestAttributionSeverity:
    def test_confirmed_is_critical(self):
        assert attribution_severity("confirmed") == "critical"

    def test_likely_is_warning(self):
        assert attribution_severity("likely") == "warning"

    def test_candidate_is_ignored(self):
        assert attribution_severity("candidate") is None

    def test_insufficient_is_ignored(self):
        assert attribution_severity("insufficient") is None
