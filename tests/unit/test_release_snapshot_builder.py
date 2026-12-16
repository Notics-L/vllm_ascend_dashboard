"""Unit tests for the phase snapshot builder (pure functions, no database)."""
from release_management.snapshot_builder import build_snapshot
from release_management.source_registry import (
    PHASE_DECLARED,
    PHASE_OBSERVED,
    PHASE_RESOLVED,
)


def _item(component, version, **kwargs):
    data = {"component": component, "version": version}
    data.update(kwargs)
    return data


class TestSnapshotBuilder:
    def test_variant_conflict_is_explicit(self):
        result = build_snapshot(
            PHASE_DECLARED,
            "abc123",
            [
                _item("torch", "2.13.0", source_type="requirements"),
                _item("torch", "2.13.0+cpu", source_type="requirements"),
            ],
        )
        torch_groups = [g for g in result.groups if g.component == "torch"]
        assert len(torch_groups) == 2
        assert {g.variant for g in torch_groups} == {"unknown", "cpu"}
        assert all(g.conflict_status == "variant_conflict" for g in torch_groups)
        assert result.conflicts[0]["status"] == "variant_conflict"

    def test_version_conflict(self):
        result = build_snapshot(
            PHASE_OBSERVED,
            "abc123",
            [_item("triton", "3.1.0"), _item("triton", "3.2.0")],
        )
        assert result.conflicts[0]["status"] == "version_conflict"
        assert result.conflicts[0]["versions"] == ["3.1.0", "3.2.0"]

    def test_same_version_sources_are_merged(self):
        result = build_snapshot(
            PHASE_DECLARED,
            "abc123",
            [
                _item("torch", "2.13.0+cpu", source_type="requirements", source="a"),
                _item("torch", "2.13.0+cpu", source_type="pyproject", source="b"),
            ],
        )
        assert len(result.groups) == 1
        assert len(result.groups[0].sources) == 2
        assert result.source_coverage == {"requirements": 1, "pyproject": 1}

    def test_pinned_item_becomes_primary(self):
        result = build_snapshot(
            PHASE_RESOLVED,
            "abc123",
            [
                _item("torch", "2.13.0", source_type="build_log"),
                _item("torch", "2.13.0+cpu", source_type="lockfile", is_pinned=True),
            ],
        )
        primary = next(g for g in result.groups if g.primary)
        assert primary.variant == "cpu"
        assert primary.primary_reason == "pinned"

    def test_hash_is_stable_and_order_independent(self):
        items = [
            _item("torch", "2.13.0"),
            _item("triton", "3.2.0"),
        ]
        first = build_snapshot(PHASE_DECLARED, "abc123", items)
        second = build_snapshot(PHASE_DECLARED, "abc123", list(reversed(items)))
        assert first.snapshot_hash == second.snapshot_hash

    def test_observed_defaults_to_build_log(self):
        result = build_snapshot(
            PHASE_OBSERVED, "abc123", [_item("torch", "2.13.0")]
        )
        assert result.groups[0].sources[0]["source_type"] == "build_log"

    def test_completeness_uses_key_components(self):
        result = build_snapshot(
            PHASE_DECLARED,
            "abc123",
            [_item("torch", "2.13.0"), _item("CANN", "8.1.RC1")],
        )
        assert 0 < result.completeness < 1
        assert result.completeness == 2 / 6
