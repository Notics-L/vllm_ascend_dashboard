"""Unit tests for snapshot source registry and snapshot table models."""
from release_management.source_registry import (
    PHASE_DECLARED,
    PHASE_OBSERVED,
    PHASE_RESOLVED,
    SOURCE_BUILD_LOG,
    SOURCE_CONSTRAINT,
    SOURCE_DOCKERFILE,
    SOURCE_LOCKFILE,
    SOURCE_MANUAL,
    SOURCE_REQUIREMENTS,
    get_source_descriptor,
    is_phase_at_least,
    is_trusted,
    phase_for_source,
    source_confidence,
    source_priority,
)


class TestSourceRegistry:
    def test_phases(self):
        assert PHASE_DECLARED == "declared"
        assert PHASE_RESOLVED == "resolved"
        assert PHASE_OBSERVED == "observed"

    def test_declared_priority_ordering(self):
        assert source_priority(SOURCE_MANUAL) > source_priority(SOURCE_CONSTRAINT)
        assert source_priority(SOURCE_CONSTRAINT) > source_priority(SOURCE_REQUIREMENTS)
        assert source_priority(SOURCE_REQUIREMENTS) > source_priority(SOURCE_DOCKERFILE)

    def test_phase_for_source(self):
        assert phase_for_source(SOURCE_REQUIREMENTS) == PHASE_DECLARED
        assert phase_for_source(SOURCE_BUILD_LOG) == PHASE_OBSERVED
        assert phase_for_source(SOURCE_LOCKFILE) == PHASE_DECLARED

    def test_resolved_phase_descriptor(self):
        descriptor = get_source_descriptor(SOURCE_LOCKFILE, PHASE_RESOLVED)
        assert descriptor.phase == PHASE_RESOLVED
        assert descriptor.priority >= 80

    def test_confidence_and_trust(self):
        assert source_confidence(SOURCE_MANUAL) == 1.0
        assert is_trusted(SOURCE_REQUIREMENTS) is True
        assert is_trusted("unknown-source") is False

    def test_phase_rank(self):
        assert is_phase_at_least(PHASE_OBSERVED, PHASE_DECLARED) is True
        assert is_phase_at_least(PHASE_DECLARED, PHASE_OBSERVED) is False


class TestSnapshotModels:
    def test_tables_and_columns(self):
        from infrastructure.persistence.models import (
            ReleaseSnapshot,
            ReleaseSnapshotItem,
            ReleaseSnapshotItemSource,
        )

        assert ReleaseSnapshot.__tablename__ == "release_snapshots"
        assert ReleaseSnapshotItem.__tablename__ == "release_snapshot_items"
        assert ReleaseSnapshotItemSource.__tablename__ == "release_snapshot_item_sources"

        snapshot_columns = {c.name for c in ReleaseSnapshot.__table__.columns}
        assert {
            "workflow_id",
            "commit_sha",
            "phase",
            "revision",
            "snapshot_hash",
            "completeness",
        }.issubset(snapshot_columns)

        item_columns = {c.name for c in ReleaseSnapshotItem.__table__.columns}
        assert {"public_version", "local_version", "variant", "conflict_status"}.issubset(
            item_columns
        )

    def test_snapshot_unique_constraint(self):
        from infrastructure.persistence.models import ReleaseSnapshot

        names = {c.name for c in ReleaseSnapshot.__table__.constraints}
        assert "uq_release_snapshot_commit_phase" in names


class TestCompatRuleModels:
    def test_compat_tables_and_columns(self):
        from infrastructure.persistence.models import (
            ReleaseCompatFinding,
            ReleaseCompatRule,
        )

        assert ReleaseCompatRule.__tablename__ == "release_compat_rules"
        assert ReleaseCompatFinding.__tablename__ == "release_compat_findings"

        rule_columns = {c.name for c in ReleaseCompatRule.__table__.columns}
        assert {
            "rule_name",
            "left_component",
            "left_constraint",
            "right_component",
            "right_constraint",
            "relation",
            "env_constraints",
            "severity",
            "status",
            "source",
            "confidence",
        }.issubset(rule_columns)

        finding_columns = {c.name for c in ReleaseCompatFinding.__table__.columns}
        assert {"snapshot_id", "rule_id", "status", "severity", "evidence"}.issubset(
            finding_columns
        )


class TestPreflightModels:
    def test_preflight_result_table(self):
        from infrastructure.persistence.models import ReleasePreflightResult

        assert ReleasePreflightResult.__tablename__ == "release_preflight_results"
        columns = {c.name for c in ReleasePreflightResult.__table__.columns}
        assert {
            "workflow_id",
            "run_id",
            "commit_sha",
            "status",
            "block_count",
            "warn_count",
            "info_count",
            "pass_count",
            "phase_summary",
            "env_context",
            "report",
        }.issubset(columns)
