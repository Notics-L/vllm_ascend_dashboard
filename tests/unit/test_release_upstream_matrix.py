"""Unit tests for upstream support matrix evaluation."""
from release_management.release_upstream_matrix import (
    evaluate_matrix,
    normalize_entries,
    parse_matrix_content,
)


class TestNormalizeEntries:
    def test_accepts_list_and_wrapper(self):
        raw = [{"component": "vllm-ascend", "version": "0.9.0", "requires": {"torch": "2.6.0"}}]
        assert normalize_entries(raw)[0]["component"] == "vllm-ascend"
        assert normalize_entries({"entries": raw}) == normalize_entries(raw)

    def test_skips_invalid_items(self):
        assert normalize_entries([{"component": "", "version": "1"}]) == []
        assert normalize_entries("not-a-list") == []


class TestParseMatrixContent:
    def test_parse_array(self):
        text = '[{"component":"a","version":"1","requires":{"b":"2"}}]'
        assert parse_matrix_content(text)[0]["component"] == "a"

    def test_parse_wrapper(self):
        text = '{"entries":[{"component":"a","version":"1","requires":{}}]}'
        assert parse_matrix_content(text)[0]["version"] == "1"

    def test_invalid_json_raises(self):
        import pytest

        with pytest.raises(ValueError):
            parse_matrix_content("{not json")


class TestEvaluateMatrix:
    def _entries(self):
        return [{
            "component": "vllm-ascend",
            "version": "0.9.0",
            "requires": {"torch": "2.6.0"},
        }]

    def test_matching_dependency_no_finding(self):
        versions = {"vllm-ascend": "0.9.0", "torch": "2.6.0"}
        assert evaluate_matrix(self._entries(), versions) == []

    def test_mismatched_dependency_reports(self):
        versions = {"vllm-ascend": "0.9.0", "torch": "2.7.0"}
        findings = evaluate_matrix(self._entries(), versions)
        assert len(findings) == 1
        assert findings[0]["right_component"] == "torch"
        assert findings[0]["severity"] == "warn"

    def test_entry_not_applicable_when_base_differs(self):
        versions = {"vllm-ascend": "1.0.0", "torch": "2.7.0"}
        assert evaluate_matrix(self._entries(), versions) == []

    def test_missing_dependency_skipped(self):
        versions = {"vllm-ascend": "0.9.0"}
        assert evaluate_matrix(self._entries(), versions) == []

    def test_variant_is_respected(self):
        versions = {"vllm-ascend": "0.9.0", "torch": "2.6.0+cpu"}
        assert len(evaluate_matrix(self._entries(), versions)) == 1
