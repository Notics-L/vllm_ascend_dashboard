"""Unit tests for third-party version normalization, compliance and extraction."""
import json
from types import SimpleNamespace

from release_management.third_party_service import (
    ThirdPartyService,
    derive_auto_baseline,
    detect_stage_conflict,
    normalize_version,
    select_promotable_baselines,
    split_artifact_version,
    version_key,
)


def _baseline(approved=None, min_version=None, max_version=None):
    return SimpleNamespace(
        approved_versions=json.dumps(approved or []),
        min_version=min_version,
        max_version=max_version,
    )


class TestVersionNormalization:
    def test_wheel_artifact_is_split(self):
        raw = "1.3.1-cp312-cp312-manylinux_2_26_x86_64.manylinux_2_28_x86_64.whl"
        assert split_artifact_version(raw) == (
            "1.3.1",
            "cp312-cp312-manylinux_2_26_x86_64.manylinux_2_28_x86_64.whl",
        )
        assert normalize_version(raw) == "1.3.1"

    def test_prerelease_is_not_treated_as_artifact(self):
        assert split_artifact_version("1.0.0-rc1") == ("1.0.0-rc1", None)
        assert normalize_version("1.0.0-rc1") == "1.0.0-rc1"

    def test_post_version_and_v_prefix(self):
        assert normalize_version("2.10.0.post7") == "2.10.0.post7"
        assert normalize_version("v1.2.3") == "1.2.3"

    def test_version_key(self):
        assert version_key("v2.10.0.post7") == (2, 10, 0, 7)
        assert version_key("921") == (921,)


class TestCompliance:
    def test_approved_version_matches_wheel_artifact(self):
        baseline = _baseline(approved=["1.3.1"])
        wheel = "1.3.1-cp312-cp312-manylinux_2_26_x86_64.whl"
        assert ThirdPartyService._check_compliance(wheel, baseline) is True

    def test_variant_matches_public_baseline(self):
        baseline = _baseline(approved=["2.13.0"])
        assert ThirdPartyService._check_compliance("2.13.0+cpu", baseline) is True

    def test_approved_version_mismatch(self):
        baseline = _baseline(approved=["1.3.1"])
        assert ThirdPartyService._check_compliance("1.3.2", baseline) is False

    def test_version_range(self):
        baseline = _baseline(min_version="1.0.0", max_version="2.0.0")
        assert ThirdPartyService._check_compliance("1.5.0", baseline) is True
        assert ThirdPartyService._check_compliance("0.9.0", baseline) is False
        assert ThirdPartyService._check_compliance("2.1.0", baseline) is False

    def test_approved_and_range_are_both_enforced(self):
        baseline = _baseline(approved=["1.3.1"], max_version="1.3.1")
        assert ThirdPartyService._check_compliance("1.3.1", baseline) is True
        assert ThirdPartyService._check_compliance("1.4.0", baseline) is False


class TestStorageConstraint:
    def test_run_component_version_unique_constraint_exists(self):
        from infrastructure.persistence.models import ReleaseThirdPartyVersion

        constraint_names = {
            c.name for c in ReleaseThirdPartyVersion.__table__.constraints
        }
        assert "uq_release_tp_run_component_version" in constraint_names


class TestLogExtraction:
    def test_duplicate_wheel_and_plain_version_are_deduped(self):
        service = ThirdPartyService(None)
        seen: set[tuple[str, str]] = set()
        detections = service._extract_from_log(
            "install memfabric_hybrid "
            "1.3.1-cp312-cp312-manylinux_2_26_x86_64.whl\n"
            "memfabric_hybrid 1.3.1",
            seen,
        )
        assert len(detections) == 1
        assert detections[0]["component"] == "memfabric_hybrid"
        assert detections[0]["version"] == "1.3.1"

    def test_multiple_logs_merge_and_dedupe(self):
        service = ThirdPartyService(None)
        seen: set[tuple[str, str]] = set()
        first = service._extract_from_log("torch 2.10.0", seen)
        second = service._extract_from_log(
            "torch 2.10.0\nCANN 921\nmemfabric_hybrid 1.3.1", seen
        )
        merged = first + second
        components = {item["component"]: item["version"] for item in merged}
        assert components == {
            "torch": "2.10.0",
            "CANN": "921",
            "memfabric_hybrid": "1.3.1",
        }


class TestAutoBaseline:
    def test_stable_version_becomes_soft_baseline(self):
        result = derive_auto_baseline({"torch": {"2.13.0": 4, "2.12.0": 1}}, 5)
        assert result["torch"]["version"] == "2.13.0"
        assert result["torch"]["ratio"] == 0.8
        assert result["torch"]["runs"] == 4

    def test_unstable_component_is_excluded(self):
        result = derive_auto_baseline({"triton": {"3.2.0": 2, "3.1.0": 3}}, 5)
        assert "triton" not in result

    def test_empty_history_returns_empty(self):
        assert derive_auto_baseline({"torch": {"2.13.0": 0}}, 0) == {}

    def test_tie_prefers_first_max(self):
        result = derive_auto_baseline({"torch": {"2.13.0": 5, "2.12.0": 5}}, 5)
        assert result["torch"]["ratio"] == 1.0


class TestPromotableBaselines:
    def test_insufficient_samples_not_promoted(self):
        counts = {"torch": {"2.13.0": 4}}
        assert select_promotable_baselines(counts, 4) == {}

    def test_stable_version_promoted(self):
        counts = {"torch": {"2.13.0": 9, "2.12.0": 1}}
        result = select_promotable_baselines(counts, 10)
        assert result["torch"]["version"] == "2.13.0"

    def test_low_coverage_not_promoted(self):
        counts = {"torch": {"2.13.0": 7, "2.12.0": 3}}
        assert "torch" not in select_promotable_baselines(counts, 10)

    def test_high_sample_low_stability_not_promoted(self):
        counts = {"triton": {"3.2.0": 5, "3.1.0": 4}}
        assert select_promotable_baselines(counts, 10) == {}


class TestStageConflict:
    def test_same_normalized_version_is_ok(self):
        assert detect_stage_conflict("2.13.0", "2.13.0") is False

    def test_different_version_conflicts(self):
        assert detect_stage_conflict("2.13.0", "2.12.0") is True

    def test_variant_difference_conflicts(self):
        assert detect_stage_conflict("2.13.0+cpu", "2.13.0") is True

    def test_missing_stage_is_ok(self):
        assert detect_stage_conflict(None, "2.13.0") is False
        assert detect_stage_conflict("2.13.0", "") is False
