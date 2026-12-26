"""Tests for dependency constraint audit, lockfile edges and metric baselines."""
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from release_management.dependency_audit import (
    audit_baseline_versions,
    audit_dependency_constraints,
    audit_python_version_consistency,
    build_declared_roots,
    intersection_unsatisfiable,
    normalize_package_name,
)
from release_management.dependency_parser import (
    extract_python_version_constraints,
    parse_lockfile_edges,
    parse_repository_dependency_edges,
)
from release_management.metric_parse import parse_image_size_bytes
from release_management.release_metric_service import (
    _trailing_flags,
    build_anomaly_index,
    robust_baseline,
    select_stale_package_names,
    select_size_targets,
)


UV_LOCK = """
[[package]]
name = "torch"
version = "2.5.1"
dependencies = [{ name = "numpy" }]

[package.metadata]
requires-dist = [
  { name = "numpy", specifier = ">=1.26,<2" },
  { name = "typing-extensions", specifier = ">=4.10" },
]
"""


POETRY_LOCK = """
[[package]]
name = "vllm"
version = "0.8.0"

[package.dependencies]
numpy = ">=1.26,<2"
torch = { version = ">=2.0", markers = "platform_system == 'Linux'" }
"""


def _finding_kinds(findings):
    return {item["evidence"]["kind"] for item in findings}


class TestLockfileEdges:
    def test_uv_lock_requires_dist_edges(self):
        edges = parse_lockfile_edges(UV_LOCK, "uv.lock")
        assert {(e["parent_name"], e["child_name"], e["child_specifier"]) for e in edges} == {
            ("torch", "numpy", ">=1.26,<2"),
            ("torch", "typing-extensions", ">=4.10"),
        }

    def test_poetry_lock_dependency_edges(self):
        edges = parse_lockfile_edges(POETRY_LOCK, "poetry.lock")
        assert {(e["parent_name"], e["child_name"], e["child_specifier"]) for e in edges} == {
            ("vllm", "numpy", ">=1.26,<2"),
            ("vllm", "torch", ">=2.0"),
        }
        torch_edge = next(e for e in edges if e["child_name"] == "torch")
        assert torch_edge["marker"] == "platform_system == 'Linux'"

    def test_repository_ignores_non_lockfile(self):
        edges = parse_repository_dependency_edges({
            "requirements.txt": "numpy==1.26\n",
            "uv.lock": UV_LOCK,
        })
        assert len(edges) == 2


class TestPackageNormalization:
    def test_display_name_maps_to_pypi_name(self):
        assert normalize_package_name("vLLM") == "vllm"
        assert normalize_package_name("vLLM Ascend") == "vllm-ascend"
        assert normalize_package_name("flash_attn_npu") == "flash-attn-npu"

    def test_non_pypi_component_is_ignored(self):
        assert normalize_package_name("CANN") is None
        assert normalize_package_name("Base Image") is None


class TestIntersection:
    def test_different_pins_conflict(self):
        assert intersection_unsatisfiable(["==1.26.0", "==2.3.5"]) is True

    def test_bound_conflict(self):
        assert intersection_unsatisfiable([">=2.0", "<1.5"]) is True
        assert intersection_unsatisfiable([">=2.0", "<=2.0"]) is False

    def test_compatible_range(self):
        assert intersection_unsatisfiable([">=1.26,<2", ">=1.30"]) is False


class TestAudit:
    def test_declared_vs_resolved_mismatch(self):
        findings = audit_dependency_constraints(
            declared_items=[{
                "component_name": "numpy",
                "version_constraint": "==1.26.0",
                "source_file": "requirements.txt",
                "is_pinned": True,
                "public_version": "1.26.0",
            }],
            resolved_items=[{
                "component_name": "numpy",
                "public_version": "2.3.5",
                "source_file": "uv.lock",
            }],
            edges=[],
        )
        assert "declared_vs_resolved" in _finding_kinds(findings)

    def test_multiple_resolved_versions(self):
        findings = audit_dependency_constraints(
            declared_items=[],
            resolved_items=[
                {"component_name": "numpy", "public_version": "1.26.0"},
                {"component_name": "numpy", "public_version": "2.3.5"},
            ],
            edges=[],
        )
        assert "multi_version" in _finding_kinds(findings)

    def test_cross_source_declared_unsatisfiable(self):
        findings = audit_dependency_constraints(
            declared_items=[
                {"component_name": "numpy", "version_constraint": "==1.26.0", "source_file": "a.txt"},
                {"component_name": "numpy", "version_constraint": "==2.3.5", "source_file": "b.txt"},
            ],
            resolved_items=[],
            edges=[],
        )
        assert "declared_unsatisfiable" in _finding_kinds(findings)

    def test_edge_constraint_violation(self):
        findings = audit_dependency_constraints(
            declared_items=[],
            resolved_items=[{"component_name": "numpy", "public_version": "2.3.5"}],
            edges=[{
                "parent_name": "torch",
                "child_name": "numpy",
                "child_specifier": "==1.26.0",
                "source_file": "uv.lock",
                "confidence": 0.95,
            }],
        )
        assert "edge_vs_resolved" in _finding_kinds(findings)

    def test_edge_constraints_satisfied(self):
        findings = audit_dependency_constraints(
            declared_items=[],
            resolved_items=[{"component_name": "numpy", "public_version": "1.26.4"}],
            edges=[{
                "parent_name": "torch",
                "child_name": "numpy",
                "child_specifier": ">=1.26,<2",
                "source_file": "uv.lock",
                "confidence": 0.95,
            }],
        )
        assert findings == []


class TestMetricBaseline:
    def test_cold_start_returns_none(self):
        assert robust_baseline([1, 2, 3, 4], 0.3) is None

    def test_baseline_median_and_mad(self):
        baseline = robust_baseline([10, 10, 10, 10, 10, 14], 0.3)
        assert baseline is not None
        assert baseline["median"] == 10
        assert baseline["mad"] == 0
        assert baseline["threshold"] == 13

    def test_trailing_flags_use_previous_successful_runs(self):
        runs = [
            SimpleNamespace(status="success"),
            SimpleNamespace(status="success"),
            SimpleNamespace(status="success"),
            SimpleNamespace(status="success"),
            SimpleNamespace(status="success"),
            SimpleNamespace(status="success"),
            SimpleNamespace(status="failed"),
        ]
        points = _trailing_flags(runs, [10, 10, 10, 10, 10, 40, 999], 1.0)
        assert points[-2]["anomaly"] is True
        assert points[-1]["anomaly"] is False


class TestImageSizeMarker:
    def test_explicit_marker_has_priority(self):
        logs = [
            "some build output size: 4 GB",
            "IMAGE_SIZE_BYTES=2147483648",
        ]
        assert parse_image_size_bytes(logs) == 2147483648

    def test_generic_size_line_is_not_treated_as_image_size(self):
        assert parse_image_size_bytes(["layer cache size: 4 GB"]) is None


class TestDeclaredRoots:
    def test_roots_skip_non_pypi_and_unconstrained(self):
        roots = build_declared_roots([
            {
                "component_name": "numpy",
                "version_constraint": ">=1.26,<2",
                "component_category": "library",
                "is_pinned": False,
            },
            {
                "component_name": "vLLM",
                "version_constraint": "==0.8.0",
                "component_category": "vllm",
                "is_pinned": True,
            },
            {
                "component_name": "CANN",
                "version_constraint": "==8.0",
                "component_category": "core",
            },
            {
                "component_name": "pandas",
                "version_constraint": "",
                "component_category": "library",
            },
        ])
        assert [root["name"] for root in roots] == ["numpy", "vllm"]
        assert roots[1]["constraint"] == "==0.8.0"


class TestAnomalyIndex:
    def test_anomaly_index_flags_oversized_run(self):
        runs = [
            SimpleNamespace(
                id=index,
                status="success",
                image_size_bytes=100,
                wall_duration=60.0,
                exec_duration=60.0,
            )
            for index in range(1, 6)
        ]
        runs.append(SimpleNamespace(
            id=6,
            status="success",
            image_size_bytes=1000,
            wall_duration=60.0,
            exec_duration=60.0,
        ))
        index = build_anomaly_index(runs, {run.id: 10 for run in runs})
        assert index.get(6) == ["image_size"]


class TestStalePackageSelection:
    def test_fresh_packages_are_skipped(self):
        now = datetime.now(UTC)
        rows = [
            ("fresh", now - timedelta(days=1)),
            ("never", None),
            ("old", now - timedelta(days=10)),
        ]
        names = select_stale_package_names(rows, now - timedelta(days=7))
        assert names == ["never", "old"]

    def test_size_targets_prefer_latest_run(self):
        rows = [
            ("pkg-a", "1.0", 1),
            ("pkg-b", "2.0", 5),
            ("pkg-c", None, 3),
        ]
        assert select_size_targets(rows, limit=2) == [
            ("pkg-b", "2.0"),
            ("pkg-c", None),
        ]


class TestPythonVersionConsistency:
    def test_extracts_pyproject_and_build_sh_constraints(self):
        files = {
            "pyproject.toml": "[project]\nname='torch-npu'\nrequires-python = '>=3.10,<3.15'\n",
            "build.sh": 'PYTHON_VERSION="3.15"\necho "build"\n',
        }
        entries = extract_python_version_constraints(files)
        assert {"source_type": "pyproject", "source_file": "pyproject.toml", "constraint": ">=3.10,<3.15"} in entries
        assert {"source_type": "build_sh", "source_file": "build.sh", "constraint": "==3.15"} in entries

    def test_pin_outside_declared_range_is_flagged(self):
        items = [
            {"source_type": "pyproject", "source_file": "pyproject.toml", "constraint": ">=3.10,<3.15"},
            {"source_type": "build_sh", "source_file": "build.sh", "constraint": "==3.15"},
        ]
        findings = audit_python_version_consistency(items)
        assert len(findings) == 1
        assert findings[0]["rule_name"] == "python-version-mismatch"
        assert findings[0]["left_component"] == "python"


class TestBaselineVersionAudit:
    def test_version_outside_baseline_is_flagged(self):
        baselines = [
            SimpleNamespace(
                component_name="CANN",
                approved_versions="9.1,9.2",
                min_version="9.1",
                max_version="9.2",
                is_active=True,
            ),
        ]
        findings = audit_baseline_versions(baselines, {"CANN": "8.5"})
        assert len(findings) == 1
        assert findings[0]["rule_name"] == "baseline-version"
        assert findings[0]["left_component"] == "CANN"

    def test_version_inside_baseline_passes(self):
        baselines = [
            SimpleNamespace(
                component_name="CANN",
                approved_versions="9.1,9.2",
                min_version="9.1",
                max_version="9.2",
                is_active=True,
            ),
        ]
        assert audit_baseline_versions(baselines, {"CANN": "9.2"}) == []
