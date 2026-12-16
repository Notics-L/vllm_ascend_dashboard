"""Unit tests for VersionRef and multi-source dependency parsing (P0-1 step A)."""
from release_management.dependency_parser import (
    canonical_component,
    parse_constraints,
    parse_dockerfile,
    parse_lockfile,
    parse_pyproject,
    parse_requirements,
)
from release_management.version_model import (
    normalize_public_version,
    normalize_version,
    parse_version,
)


class TestVersionRef:
    def test_plain_version(self):
        ref = parse_version("2.13.0")
        assert ref.public_version == "2.13.0"
        assert ref.local_version is None
        assert ref.variant == "unknown"
        assert ref.parse_ok is True

    def test_cpu_variant_is_preserved(self):
        ref = parse_version("2.13.0+cpu")
        assert ref.public_version == "2.13.0"
        assert ref.local_version == "cpu"
        assert ref.variant == "cpu"

    def test_npu_and_cuda_variants(self):
        assert parse_version("2.13.0+npu").variant == "npu"
        assert parse_version("2.13.0+cu121").variant == "cuda"
        assert parse_version("2.13.0+rocm5.7").variant == "rocm"

    def test_v_prefix_and_prerelease(self):
        ref = parse_version("v2.13.0-rc1")
        assert ref.public_version == "2.13.0rc1"
        assert ref.pre == "rc1"

    def test_wheel_filename(self):
        ref = parse_version(
            "1.3.1-cp312-cp312-manylinux_2_26_x86_64.whl"
        )
        assert ref.public_version == "1.3.1"
        assert ref.wheel_tags["python_abi"] == "cp312"
        assert ref.parse_ok is True

    def test_invalid_version_kept_as_raw(self):
        ref = parse_version("not-a-version")
        assert ref.raw == "not-a-version"
        assert ref.parse_ok is False

    def test_normalize_keeps_local_variant(self):
        assert normalize_version("2.13.0+cpu") == "2.13.0+cpu"
        assert normalize_public_version("2.13.0+cpu") == "2.13.0"
        assert normalize_version("v2.13.0") == "2.13.0"


class TestCanonicalComponent:
    def test_aliases(self):
        assert canonical_component("pytorch")[0] == "torch"
        assert canonical_component("torch_npu")[0] == "torch-npu"
        assert canonical_component("vllm_ascend")[0] == "vLLM Ascend"

    def test_unknown_component_kept(self):
        assert canonical_component("some-package")[0] == "some-package"


class TestRequirementsParsing:
    def test_pinned_variant_and_line_number(self):
        text = "# comment\ntorch==2.13.0+cpu\n"
        items = parse_requirements(text, "requirements.txt")
        assert len(items) == 1
        item = items[0]
        assert item["component"] == "torch"
        assert item["version"] == "2.13.0+cpu"
        assert item["variant"] == "cpu"
        assert item["is_pinned"] is True
        assert item["line_no"] == 2

    def test_range_constraint(self):
        items = parse_requirements("triton>=3.2,<3.3\n", "requirements.txt")
        assert items[0]["constraint"] == "<3.3,>=3.2"
        assert items[0]["is_pinned"] is False

    def test_constraints_source_type(self):
        items = parse_constraints("torch==2.13.0\n", "constraints.txt")
        assert items[0]["source_type"] == "constraint"


class TestPyprojectParsing:
    def test_dependencies_and_optional(self):
        text = """[project]
dependencies = ["torch==2.13.0+cpu"]
[project.optional-dependencies]
test = ["pytest>=7"]
"""
        items = parse_pyproject(text, "pyproject.toml")
        by_name = {item["component"]: item for item in items}
        assert by_name["torch"]["variant"] == "cpu"
        assert by_name["pytest"]["is_pinned"] is False
        assert by_name["torch"]["line_no"] is not None


class TestLockfileParsing:
    def test_uv_lock_package(self):
        text = """[[package]]
name = "torch"
version = "2.13.0+cpu"
source = { registry = "https://example.com" }
"""
        items = parse_lockfile(text, "uv.lock")
        assert len(items) == 1
        assert items[0]["component"] == "torch"
        assert items[0]["variant"] == "cpu"
        assert items[0]["source_type"] == "lockfile"


class TestDockerfileParsing:
    def test_arg_variant_and_line(self):
        text = "FROM ubuntu:22.04\nARG TORCH_VERSION=2.13.0+cpu\n"
        items = parse_dockerfile(text, "Dockerfile")
        torch = next(item for item in items if item["component"] == "torch")
        assert torch["variant"] == "cpu"
        assert torch["line_no"] == 2

    def test_cann_image(self):
        items = parse_dockerfile("FROM cann:8.1.RC1\n", "Dockerfile")
        cann = next(item for item in items if item["component"] == "CANN")
        assert cann["version"] == "8.1.RC1"
