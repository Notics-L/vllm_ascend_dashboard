"""Unit tests for the compatibility evaluation engine (P0-3 step A)."""
from datetime import UTC, datetime, timedelta

from release_management.compat_engine import (
    aggregate_findings,
    build_component_index,
    evaluate_rule,
    evaluate_snapshot,
    infer_env_context,
    summarize,
)


def item(name, version, variant="unknown", phase="declared"):
    return {
        "component_name": name,
        "public_version": version,
        "raw_version": version if variant == "unknown" else f"{version}+{variant}",
        "variant": variant,
    }


def rule(**overrides):
    data = {
        "id": 1,
        "rule_name": "test-rule",
        "left_component": "torch",
        "left_constraint": "==2.13.0",
        "right_component": "triton",
        "right_constraint": ">=3.2,<3.3",
        "relation": "requires",
        "env_constraints": {},
        "severity": "warn",
        "confidence": 1.0,
        "effective_to": None,
    }
    data.update(overrides)
    return data


class TestComponentIndex:
    def test_aggregates_versions_and_variants(self):
        index = build_component_index([
            item("torch", "2.13.0", "cpu"),
            item("torch", "2.13.0", "npu"),
            item("torch", "2.12.0"),
        ])
        assert index["torch"]["versions"] == ["2.13.0", "2.12.0"]
        assert index["torch"]["variants"] == ["cpu", "npu", "unknown"]


class TestEnvInference:
    def test_explicit_wins(self):
        env = infer_env_context(
            [item("torch", "2.13.0", "cpu")],
            {"python": "3.11.9", "arch": "x86_64"},
        )
        assert env["python"] == "3.11.9"
        assert env["arch"] == "x86_64"
        assert env["build_variant"] == "cpu"

    def test_npu_component_infers_device(self):
        env = infer_env_context([item("torch-npu", "2.13.0")])
        assert env["device"] == "npu"

    def test_cann_and_python_versions(self):
        env = infer_env_context([
            item("CANN", "8.1.RC1"),
            item("Python", "3.11.9"),
        ])
        assert env["cann"] == "8.1.RC1"
        assert env["python"] == "3.11.9"

    def test_snapshot_env_used_when_no_explicit(self):
        env = infer_env_context([], {}, {"arch": "aarch64"})
        assert env["arch"] == "aarch64"


class TestEvaluateRule:
    def test_requires_pass(self):
        index = build_component_index([item("torch", "2.13.0"), item("triton", "3.2.0")])
        finding = evaluate_rule(rule(), index, {})
        assert finding["status"] == "pass"

    def test_requires_missing_component(self):
        index = build_component_index([item("torch", "2.13.0")])
        finding = evaluate_rule(rule(), index, {})
        assert finding["status"] == "violation"

    def test_requires_version_mismatch(self):
        index = build_component_index([item("torch", "2.13.0"), item("triton", "3.1.0")])
        finding = evaluate_rule(rule(), index, {})
        assert finding["status"] == "violation"

    def test_left_constraint_not_applicable(self):
        index = build_component_index([item("torch", "2.12.0"), item("triton", "3.2.0")])
        assert evaluate_rule(rule(), index, {}) is None

    def test_conflicts_hit_and_miss(self):
        index = build_component_index([item("torch", "2.13.0"), item("triton", "3.1.0")])
        conflict_rule = rule(relation="conflicts", right_constraint="<3.2")
        assert evaluate_rule(conflict_rule, index, {})["status"] == "violation"
        assert evaluate_rule(rule(relation="conflicts"), index, {})["status"] == "pass"

    def test_tested_with_is_warning(self):
        index = build_component_index([item("torch", "2.13.0"), item("triton", "3.1.0")])
        finding = evaluate_rule(rule(relation="tested_with"), index, {})
        assert finding["status"] == "warning"
        assert finding["severity"] == "warn"

    def test_environment_unknown(self):
        index = build_component_index([item("torch", "2.13.0"), item("triton", "3.2.0")])
        finding = evaluate_rule(rule(env_constraints={"arch": ["aarch64"]}), index, {})
        assert finding["status"] == "unknown"
        assert finding["severity"] == "info"

    def test_environment_not_matched_skips(self):
        index = build_component_index([item("torch", "2.13.0"), item("triton", "3.2.0")])
        finding = evaluate_rule(
            rule(env_constraints={"arch": ["aarch64"]}),
            index,
            {"arch": "x86_64"},
        )
        assert finding is None

    def test_low_confidence_downgrades_to_info(self):
        index = build_component_index([item("torch", "2.13.0")])
        finding = evaluate_rule(rule(confidence=0.3), index, {})
        assert finding["status"] == "violation"
        assert finding["severity"] == "info"

    def test_expired_rule_downgrades_to_info(self):
        index = build_component_index([item("torch", "2.13.0")])
        finding = evaluate_rule(
            rule(effective_to=datetime.now(UTC) - timedelta(days=1)),
            index,
            {},
        )
        assert finding["severity"] == "info"


class TestSummarize:
    def test_block_wins(self):
        findings = [
            {"status": "violation", "severity": "block"},
            {"status": "warning", "severity": "warn"},
            {"status": "pass", "severity": "warn"},
        ]
        summary = summarize(findings)
        assert summary["status"] == "block"
        assert summary["block_count"] == 1
        assert summary["warn_count"] == 1
        assert summary["pass_count"] == 1

    def test_warn_and_pass(self):
        assert summarize([{"status": "warning", "severity": "warn"}])["status"] == "warn"
        assert summarize([{"status": "pass", "severity": "warn"}])["status"] == "pass"


class TestEvaluateSnapshot:
    def test_sets_phase_and_snapshot_id(self):
        snapshot = {"id": 7, "phase": "declared", "env_context": {}}
        result = evaluate_snapshot(
            snapshot,
            [item("torch", "2.13.0"), item("triton", "3.2.0")],
            [rule()],
        )
        assert result["snapshot_id"] == 7
        assert result["phase"] == "declared"
        assert result["findings"][0]["phase"] == "declared"
        assert result["summary"]["status"] == "pass"


class TestAggregateFindings:
    def test_keeps_highest_severity_and_merges_phases(self):
        findings = [
            {"rule_id": 1, "left_component": "torch", "right_component": "triton",
             "status": "pass", "severity": "warn", "phase": "declared"},
            {"rule_id": 1, "left_component": "torch", "right_component": "triton",
             "status": "violation", "severity": "warn", "phase": "observed"},
        ]
        aggregated = aggregate_findings(findings)
        assert len(aggregated) == 1
        assert aggregated[0]["status"] == "violation"
        assert aggregated[0]["phases"] == ["declared", "observed"]

    def test_different_rules_are_kept(self):
        findings = [
            {"rule_id": 1, "left_component": "torch", "right_component": "triton",
             "status": "violation", "severity": "warn", "phase": "declared"},
            {"rule_id": 2, "left_component": "torch", "right_component": "cann",
             "status": "warning", "severity": "info", "phase": "declared"},
        ]
        assert len(aggregate_findings(findings)) == 2
