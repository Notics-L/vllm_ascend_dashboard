import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = (ROOT / "operations/production/release-plan.sh").read_text(encoding="utf-8")
GIT_BASH = Path("C:/Program Files/Git/bin/bash.exe")
BASH = str(GIT_BASH) if GIT_BASH.exists() else shutil.which("bash")
pytestmark = pytest.mark.skipif(not BASH or not shutil.which("git"), reason="bash and git required")


def test_plan_uses_last_healthy_commit_even_when_checkout_already_advanced(tmp_path):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=tmp_path, text=True).strip()

    def commit(filename):
        path = tmp_path / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("fixture", encoding="utf-8")
        git("add", filename)
        git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", filename)
        return git("rev-parse", "HEAD")

    def plan(baseline):
        return subprocess.check_output(
            [BASH, "--noprofile", "--norc", "-c", SCRIPT + '\nPROJECT_ROOT=.\nchoose_release_mode "$1" HEAD',
             "plan", baseline], cwd=tmp_path, text=True,
        ).strip()

    git("init", "-q")
    start = commit("README.md")
    assert plan("") == "full"
    assert plan(start) == "fast"
    commit("frontend/page.tsx")
    commit("database/seed_local_demo.py")
    assert plan(start) == "fast"
    migrated = commit("database/migrations/v2.py")
    commit("backend/api/route.py")
    assert plan(start) == "full"
    assert plan(migrated) == "fast"
    modeled = commit("backend/infrastructure/persistence/models/foo.py")
    assert plan(migrated) == "full"
    commit("operations/production/migrate.sh")
    assert plan(modeled) == "full"


@pytest.mark.parametrize("path,images,scope", [
    ("docs/deploy.md", "false false", ""),
    ("frontend/src/login.tsx", "false true", "frontend"),
    ("scripts/backend_base_tag.sh", "true false", "backend scheduler collector"),
    ("backend/collector/worker.py", "true false", "collector"),
    ("backend/scheduler/service.py", "true false", "scheduler"),
    ("backend/collector/ci.py", "true false", "backend scheduler collector"),
    ("backend/scheduler/leadership.py", "true false", "backend scheduler collector"),
    ("backend/.agents/skills/example/SKILL.md", "true false", "backend scheduler collector"),
    ("deploy/compose/production/litellm-entrypoint.sh", "false false", "litellm"),
])
def test_ci_and_deploy_agree_on_consumers(path, images, scope):
    services = (ROOT / "operations/production/release-services.sh").read_text(encoding="utf-8")
    harness = """
set -eu
PROJECT_ROOT=.
git() {
    if [[ "$*" == *merge-base* ]]; then return 0; fi
    echo "$fixture"
}
fixture=$1
DATABASE_WRITERS=(backend scheduler collector)
plan_release 1111111111111111111111111111111111111111 HEAD
echo "$backend $frontend"
FAST=true
select_services
echo "${start_services[*]}"
"""
    output = subprocess.check_output(
        [BASH, "--noprofile", "--norc", "-c", SCRIPT + "\n" + services + "\n" + harness, "test", path],
        text=True, timeout=10,
    )
    assert output.splitlines() == [images, scope]


@pytest.mark.parametrize("available,expected", [
    ("core", ["--core"]), ("full", ["--core", "--full"]), ("none", ["--core", "--full"]),
])
def test_migration_preflight_reuses_snapshots_without_creating_one(tmp_path, available, expected):
    deploy = (ROOT / "operations/production/deploy.sh").read_text(encoding="utf-8")
    preflight = deploy[deploy.index('step "1/9'):deploy.index('step "2/9')]
    (tmp_path / "snapshot").write_text("fixture", encoding="utf-8")
    (tmp_path / "snapshot.meta").write_text(
        f"scope={available}\nserver_uuid=test\nrestore_verified=true\n", encoding="utf-8"
    )
    harness = """
set -euo pipefail
MODE=full plan=full FAST=false target=HEAD SCRIPT_DIR=. server_uuid=test available="$1"
ok() { :; }
step() { :; }
die() { echo "$1" >&2; exit 1; }
bash() {
    echo "$3" >> calls
    [[ "$1" == ./backup.sh && "$2" == --check-latest && "$3" == "--$available" ]] || return 1
    echo snapshot
}
"""
    result = subprocess.run(
        [BASH, "--noprofile", "--norc", "-c", harness + preflight + '\n[[ "$FAST" == false ]]', "test", available],
        cwd=tmp_path, text=True, capture_output=True, timeout=10,
    )
    assert result.returncode == (1 if available == "none" else 0), result.stderr
    assert (tmp_path / "calls").read_text().splitlines() == expected
    if available == "none":
        assert "No verified snapshot" in result.stderr
