"""Unit tests for release runtime config merging."""
from release_management.release_config_store import merge_runtime_config


class TestMergeRuntimeConfig:
    def test_defaults_without_stored(self):
        result = merge_runtime_config(None, {"webhook_async": False})
        assert result["webhook_async"] is False

    def test_stored_overrides_default(self):
        result = merge_runtime_config({"webhook_async": True}, {"webhook_async": False})
        assert result["webhook_async"] is True

    def test_unknown_fields_are_ignored(self):
        result = merge_runtime_config(
            {"webhook_async": True, "dangerous": "x"},
            {"webhook_async": False},
        )
        assert "dangerous" not in result
