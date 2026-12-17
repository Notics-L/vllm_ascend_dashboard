"""Unit tests for compatibility rule seed data."""
from release_management.compat_rule_seed import SEED_RULES
from release_management.compat_rule_service import (
    is_valid_rule_name,
    normalize_rule_payload,
)


class TestSeedRules:
    def test_names_are_unique_and_valid(self):
        names = [rule["rule_name"] for rule in SEED_RULES]
        assert len(names) == len(set(names))
        assert all(is_valid_rule_name(name) for name in names)

    def test_seed_rules_are_valid_drafts(self):
        for rule in SEED_RULES:
            payload = normalize_rule_payload(rule)
            assert payload["validation_errors"] == [], rule["rule_name"]
            assert payload["status"] == "draft"
            assert payload["severity"] in {"block", "warn", "info"}

    def test_seed_rules_cover_core_components(self):
        components = {
            rule["left_component"] for rule in SEED_RULES
        } | {
            rule["right_component"] for rule in SEED_RULES
        }
        assert {"torch", "triton", "torch-npu", "CANN", "vllm-ascend", "vllm"}.issubset(
            components
        )
