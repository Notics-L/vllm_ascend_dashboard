import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/build-and-push.yml"
GIT_BASH = Path("C:/Program Files/Git/bin/bash.exe")
BASH = str(GIT_BASH) if GIT_BASH.exists() else shutil.which("bash")
requires_bash = pytest.mark.skipif(not BASH, reason="bash required")


@requires_bash
def test_base_tag_tracks_dependency_inputs_not_application_code(tmp_path):
    dockerfile = tmp_path / "backend/api/Dockerfile"
    dockerfile.parent.mkdir(parents=True)
    shutil.copyfile(ROOT / "backend/api/Dockerfile", dockerfile)
    inputs = ["api/Dockerfile.dockerignore", "pyproject.toml", "uv.lock", "README.md"]
    for name in inputs:
        (tmp_path / "backend" / name).write_text("initial", encoding="utf-8")

    def tag():
        return subprocess.check_output(
            [BASH, "--noprofile", "--norc", "-c", (ROOT / "scripts/backend_base_tag.sh").read_text()],
            cwd=tmp_path, text=True, timeout=10,
        ).strip()

    original = tag()
    assert re.fullmatch("deps-[0-9a-f]{64}", original)
    source = dockerfile.read_text(encoding="utf-8")
    dockerfile.write_text(source + "\nCOPY backend/new/ ./new/\n", encoding="utf-8")
    assert tag() == original
    for name in inputs:
        path = tmp_path / "backend" / name
        path.write_text("updated", encoding="utf-8")
        assert tag() != original
        path.write_text("initial", encoding="utf-8")
    dockerfile.write_text("# changed base\n" + source, encoding="utf-8")
    assert tag() != original
    dockerfile.write_text("FROM scratch\n", encoding="utf-8")
    with pytest.raises(subprocess.CalledProcessError):
        tag()


@requires_bash
@pytest.mark.parametrize("refresh,exists,expected", [
    ("false", "true", "false"),
    ("false", "false", "true"),
    ("true", "true", "true"),
])
def test_backend_base_selection(tmp_path, refresh, exists, expected):
    jobs = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]
    resolve = next(s for s in jobs["build-backend"]["steps"] if s.get("id") == "base")
    harness = """
set -eu
REGISTRY=ghcr.io IMAGE_NAME_BACKEND=Org/Repo-backend GITHUB_OUTPUT=outputs
REFRESH=$1
available=$2
bash() { echo deps-fixture; }
docker() {
    [[ "$REFRESH" == false ]] || exit 2
    [[ "$*" == 'buildx imagetools inspect ghcr.io/org/repo-backend-base:deps-fixture' ]] || exit 3
    "$available"
}
"""
    subprocess.run(
        [BASH, "--noprofile", "--norc", "-c", harness + resolve["run"], "test", refresh, exists],
        cwd=tmp_path, check=True, timeout=10,
    )
    output = (tmp_path / "outputs").read_text(encoding="utf-8").splitlines()
    assert "image=ghcr.io/org/repo-backend-base:deps-fixture" in output
    assert f"build={expected}" in output


def test_only_dependency_stages_export_actions_cache():
    jobs = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]
    for job, target in [("build-backend", "dashboard-base"), ("build-frontend", "dependencies")]:
        steps = jobs[job]["steps"]
        exports = [s["with"] for s in steps if "cache-to" in s.get("with", {})]
        assert [e["target"] for e in exports] == [target]
        assert "mode=min" in exports[0]["cache-to"]
        release = next(s["with"] for s in steps if s.get("id", "").endswith("_image"))
        assert release["push"] and release["sbom"] and release["provenance"] == "mode=max"
        if job == "build-backend":
            assert "BACKEND_BASE=${{ steps.base.outputs.image }}" in release["build-args"]
