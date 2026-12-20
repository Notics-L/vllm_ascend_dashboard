"""Unit tests for compatibility rule parsing and matching (P0-2 step B)."""
from release_management.compat_rule_service import (
    detect_rule_conflicts,
    dump_env,
    is_valid_rule_name,
    match_environment,
    normalize_rule_payload,
    parse_constraint,
    version_satisfies,
)


class TestConstraint:
    def test_empty_constraint_means_any(self):
        assert parse_constraint(None)["ok"] is True
        assert parse_constraint("  ")["normalized"] is None
        assert version_satisfies("2.13.0", None) is True

    def test_valid_specifiers(self):
        assert parse_constraint("==2.13.0")["ok"] is True
        assert parse_constraint(">=3.2,<3.3")["ok"] is True
        assert parse_constraint("~=2.13.0")["ok"] is True

    def test_invalid_specifier(self):
        parsed = parse_constraint("=>2.13")
        assert parsed["ok"] is False
        assert parsed["error"]

    def test_public_version_matching_variant(self):
        assert version_satisfies("2.13.0+cpu", "==2.13.0") is True
        assert version_satisfies("2.13.0+npu", ">=2.12,<2.14") is True
        assert version_satisfies("2.14.0", "==2.13.0") is False

    def test_wildcard(self):
        assert version_satisfies("2.13.5", "==2.13.*") is True
        assert version_satisfies("2.14.0", "==2.13.*") is False


class TestEnvironmentMatching:
    def test_no_constraints_matches(self):
        assert match_environment(None, {"python": "3.11"})["status"] == "matched"

    def test_all_dimensions_match(self):
        result = match_environment(
            {"python": ">=3.10,<3.12", "arch": ["aarch64"], "build_variant": ["cpu", "npu"]},
            {"python": "3.11.9", "arch": "aarch64", "build_variant": "cpu"},
        )
        assert result["status"] == "matched"
        assert result["details"]["arch"] == "matched"

    def test_known_mismatch(self):
        result = match_environment(
            {"arch": ["aarch64"]},
            {"arch": "x86_64"},
        )
        assert result["status"] == "not_matched"

    def test_unknown_environment(self):
        result = match_environment({"cann": "8.1.RC1"}, {})
        assert result["status"] == "unknown"

    def test_version_env(self):
        assert match_environment(
            {"cann": "==8.1.RC1"}, {"cann": "8.1.RC1"}
        )["status"] == "matched"
        assert match_environment(
            {"cann": "==8.1.RC1"}, {"cann": "8.0.RC1"}
        )["status"] == "not_matched"


class TestNormalizePayload:
    def test_defaults_and_canonical_components(self):
        payload = normalize_rule_payload({
            "left_component": "pytorch",
            "left_constraint": "==2.13.0+cpu",
            "right_component": "triton",
            "right_constraint": ">=3.2,<3.3",
            "relation": "requires",
        })
        assert payload["left_component"] == "torch"
        assert payload["left_constraint"] == "==2.13.0+cpu"
        assert payload["severity"] == "warn"
        assert payload["status"] == "draft"
        assert payload["source"] == "manual"
        assert payload["confidence"] == 1.0
        assert payload["validation_errors"] == []
        assert payload["rule_name"]

    def test_invalid_active_rule_is_downgraded(self):
        payload = normalize_rule_payload({
            "left_component": "torch",
            "right_component": "triton",
            "relation": "unknown",
            "status": "active",
        })
        assert "invalid_relation" in payload["validation_errors"]
        assert "active_rule_must_be_valid" in payload["validation_errors"]
        assert payload["status"] == "draft"

    def test_confidence_clamped(self):
        payload = normalize_rule_payload({
            "left_component": "torch",
            "right_component": "triton",
            "relation": "requires",
            "confidence": 2,
        })
        assert payload["confidence"] == 1.0

    def test_env_normalized(self):
        payload = normalize_rule_payload({
            "left_component": "torch",
            "right_component": "triton",
            "relation": "requires",
            "env_constraints": {
                "arch": ["aarch64", "aarch64"],
                "python": ">=3.10,<3.12",
                "empty": "",
            },
        })
        assert payload["env_constraints"]["arch"] == ["aarch64"]
        assert "empty" not in payload["env_constraints"]


class TestRuleConflicts:
    def test_duplicate(self):
        new_rule = normalize_rule_payload({
            "left_component": "torch",
            "left_constraint": "==2.13.0",
            "right_component": "triton",
            "right_constraint": ">=3.2,<3.3",
            "relation": "requires",
        })
        existing = dict(new_rule, id=1, rule_name="r1")
        conflicts = detect_rule_conflicts(new_rule, [existing])
        assert conflicts[0]["type"] == "duplicate"

    def test_contradiction(self):
        new_rule = normalize_rule_payload({
            "left_component": "torch",
            "left_constraint": "==2.13.0",
            "right_component": "triton",
            "right_constraint": ">=3.2,<3.3",
            "relation": "conflicts",
        })
        existing = normalize_rule_payload({
            "left_component": "torch",
            "left_constraint": "==2.13.0",
            "right_component": "triton",
            "right_constraint": ">=3.2,<3.3",
            "relation": "requires",
        })
        existing.update({"id": 2, "rule_name": "r2"})
        conflicts = detect_rule_conflicts(new_rule, [existing])
        assert any(item["type"] == "contradiction" for item in conflicts)

    def test_environment_without_overlap(self):
        new_rule = normalize_rule_payload({
            "left_component": "torch",
            "right_component": "triton",
            "relation": "requires",
            "env_constraints": {"arch": ["x86_64"]},
        })
        existing = normalize_rule_payload({
            "left_component": "torch",
            "right_component": "triton",
            "relation": "requires",
            "env_constraints": {"arch": ["aarch64"]},
        })
        existing.update({"id": 3, "rule_name": "r3"})
        assert detect_rule_conflicts(new_rule, [existing]) == []

    def test_different_pair_is_ignored(self):
        new_rule = normalize_rule_payload({
            "left_component": "torch",
            "right_component": "triton",
            "relation": "requires",
        })
        existing = {"id": 4, "left_component": "torch", "right_component": "cann",
                    "relation": "requires", "env_constraints": {}}
        assert detect_rule_conflicts(new_rule, [existing]) == []


class TestHelpers:
    def test_dump_env_is_stable(self):
        first = dump_env({"arch": ["b", "a"], "python": ">=3.10"})
        second = dump_env({"python": ">=3.10", "arch": ["a", "b"]})
        assert first == second

    def test_rule_name_validation(self):
        assert is_valid_rule_name("torch-triton-tested-with") is True
        assert is_valid_rule_name("bad name") is False


def test_normalize_rule_payload_repo_scope():
    payload = normalize_rule_payload({
        "rule_name": "scoped-rule",
        "left_component": "torch",
        "right_component": "triton",
        "relation": "tested_with",
        "repo_owner": "vllm-project",
        "repo_name": "vllm-ascend",
    })
    assert payload["repo_owner"] == "vllm-project"
    assert payload["repo_name"] == "vllm-ascend"
    assert payload["validation_errors"] == []


def test_normalize_rule_payload_repo_name_requires_owner():
    payload = normalize_rule_payload({
        "rule_name": "scoped-rule",
        "left_component": "torch",
        "right_component": "triton",
        "relation": "tested_with",
        "repo_name": "vllm-ascend",
    })
    assert "repo_name_requires_owner" in payload["validation_errors"]
