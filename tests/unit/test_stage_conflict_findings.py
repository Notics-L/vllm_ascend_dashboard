"""Unit tests for declared vs resolved stage conflict findings."""
from types import SimpleNamespace

from release_management.compat_engine import detect_stage_conflicts


def _item(name: str, version: str, *, pinned: bool = False):
    return SimpleNamespace(
        component_name=name,
        public_version=version,
        raw_version=version,
        is_pinned=pinned,
    )


class TestDetectStageConflicts:
    def test_pinned_version_mismatch_reports_finding(self):
        findings = detect_stage_conflicts({
            "declared": [_item("torch", "2.13.0", pinned=True)],
            "resolved": [_item("torch", "2.12.0")],
        })
        assert len(findings) == 1
        assert findings[0]["left_component"] == "torch"
        assert findings[0]["severity"] == "warn"
        assert findings[0]["evidence"]["resolved_version"] == "2.12.0"

    def test_unpinned_declaration_is_skipped(self):
        findings = detect_stage_conflicts({
            "declared": [_item("torch", "2.13.0", pinned=False)],
            "resolved": [_item("torch", "2.12.0")],
        })
        assert findings == []

    def test_equal_versions_no_finding(self):
        findings = detect_stage_conflicts({
            "declared": [_item("torch", "2.13.0", pinned=True)],
            "resolved": [_item("torch", "2.13.0")],
        })
        assert findings == []

    def test_variant_difference_reports_finding(self):
        findings = detect_stage_conflicts({
            "declared": [_item("torch", "2.13.0+cpu", pinned=True)],
            "resolved": [_item("torch", "2.13.0")],
        })
        assert len(findings) == 1

    def test_missing_phase_returns_empty(self):
        assert detect_stage_conflicts({"declared": [_item("torch", "2.13.0", pinned=True)]}) == []
