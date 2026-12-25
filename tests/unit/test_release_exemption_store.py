"""Unit tests for release exemption matching and expiry."""
from datetime import UTC, datetime, timedelta

from release_management.release_exemption_store import (
    covers_findings,
    is_active,
    match_exemption,
)


def _exemption(**extra):
    base = {"scope_type": "global", "scope_value": ""}
    base.update(extra)
    return base


class TestIsActive:
    def test_future_expiry_is_active(self):
        future = (datetime.now(UTC) + timedelta(days=1)).isoformat()
        assert is_active(_exemption(expires_at=future)) is True

    def test_past_expiry_is_inactive(self):
        past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
        assert is_active(_exemption(expires_at=past)) is False

    def test_missing_expiry_is_active(self):
        assert is_active(_exemption()) is True


class TestCoversFindings:
    def test_empty_rule_covers_all(self):
        findings = [{"rule_name": "torch-triton"}]
        assert covers_findings({"rule": ""}, findings) is True

    def test_rule_matching_all_findings(self):
        findings = [{"rule_name": "torch-triton"}, {"rule_name": "torch-triton"}]
        assert covers_findings({"rule": "torch-triton"}, findings) is True

    def test_rule_not_covering_other_finding(self):
        findings = [{"rule_name": "torch-triton"}, {"rule_name": "cann-python"}]
        assert covers_findings({"rule": "torch-triton"}, findings) is False

    def test_component_rule(self):
        findings = [{"left_component": "torch"}]
        assert covers_findings({"rule": "torch"}, findings) is True


class TestMatchExemption:
    def test_global_matches_any(self):
        assert match_exemption(
            _exemption(scope_type="global"),
            workflow_id=1,
            commit_sha="abc",
            pr_number=9,
        )

    def test_workflow_scope(self):
        ex = _exemption(scope_type="workflow", scope_value="12")
        assert match_exemption(ex, workflow_id=12, commit_sha=None, pr_number=None)
        assert not match_exemption(ex, workflow_id=13, commit_sha=None, pr_number=None)

    def test_commit_scope(self):
        ex = _exemption(scope_type="commit", scope_value="deadbeef")
        assert match_exemption(ex, workflow_id=1, commit_sha="deadbeef", pr_number=None)
        assert not match_exemption(ex, workflow_id=1, commit_sha="cafe", pr_number=None)

    def test_pr_scope(self):
        ex = _exemption(scope_type="pr", scope_value="42")
        assert match_exemption(ex, workflow_id=1, commit_sha=None, pr_number=42)
        assert not match_exemption(ex, workflow_id=1, commit_sha=None, pr_number=43)
