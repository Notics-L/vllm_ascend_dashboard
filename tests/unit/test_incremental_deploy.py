"""Run the actual release driver against a disposable checkout without a daemon."""
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GIT_BASH = Path("C:/Program Files/Git/bin/bash.exe")
BASH = str(GIT_BASH) if GIT_BASH.exists() else shutil.which("bash")
pytestmark = pytest.mark.skipif(not BASH or not shutil.which("git"), reason="bash and git required")

HARNESS = r"""
set -eu
DASHBOARD_ENV_FILE=../runtime
DASHBOARD_COMPOSE_FILE=../compose
flock() { :; }
python3() { echo '{}'; }
curl() {
    if [[ "$*" == *'/auth/login'* ]]; then
        [[ $fail == no ]] || return 22
        echo '{"access_token":"fixture"}'
    fi
}
docker() {
    case "$1" in
        ps|volume) return 0 ;;
        inspect)
            if [[ "$*" == *State.Health* ]]; then echo healthy; else echo "repo/${!#}:old"; fi
            return 0 ;;
        compose)
            shift 7
            if [[ "$1" == -f && "$2" == */bugfix-https.yml ]]; then
                echo "HTTPS overlay" >&2
                shift 2
            fi ;;
        *) return 93 ;;
    esac
    if [[ "$1" == -f ]]; then
        cat
        shift 2
    fi
    case "$1" in
        ps)
            if [[ $2 == --status ]]; then
                printf '%s healthy\n' backend daily-catalog scheduler collector litellm
            else
                echo "${!#}"
            fi ;;
        exec)
            case "${!#}" in
                *server_uuid*) echo '11111111-1111-1111-1111-111111111111' ;;
                *'COUNT('* ) echo 3 ;;
                *MYSQL_DATABASE*) echo fixture ;;
                reload) echo reloaded ;;
            esac ;;
        pull|up|stop|run) echo "COMPOSE $*" ;;
        *) echo "Unexpected compose command: $*" >&2; return 94 ;;
    esac
}
fail=$1
shift
source operations/production/deploy.sh
"""


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode())


@pytest.fixture
def release(tmp_path):
    repo = tmp_path / "repo"
    production = repo / "operations/production"
    production.mkdir(parents=True)
    for name in ("deploy.sh", "release-plan.sh", "release-services.sh"):
        shutil.copyfile(ROOT / "operations/production" / name, production / name)
    write(production / "backup.sh", 'echo "$*" >> ../checks\necho ../snapshot\n')
    write(production / "migrate.sh", "echo SCHEMA_MIGRATION\n")
    write(tmp_path / "compose", "fixture")
    write(tmp_path / "snapshot", "fixture")
    write(tmp_path / "snapshot.meta",
          "scope=core\nserver_uuid=11111111-1111-1111-1111-111111111111\nrestore_verified=true\n")
    write(tmp_path / "runtime", """DASHBOARD_BACKUP_DIR=../snapshots
DASHBOARD_REQUIRE_EXTERNAL_CONFIG=false
DASHBOARD_BACKEND_IMAGE=repo/backend:next
DASHBOARD_FRONTEND_IMAGE=repo/frontend:next
MYSQL_DATABASE=fixture
WORKFLOW_ACTIONS_ENCRYPTION_KEY=fixture-only-aaaaaaaaaaaaaaaaaaaaaaaa
DEPLOY_ADMIN_USERNAME=fixture
DEPLOY_ADMIN_PASSWORD=fixture
""")

    def git(*args):
        return subprocess.check_output(["git", "-c", "user.name=test", "-c", "user.email=test@example.org",
                                        *args], cwd=repo, text=True).strip()

    def deploy(*args, fail=False):
        result = subprocess.run(
            [BASH, "--noprofile", "--norc", "-c", HARNESS, "deploy", "yes" if fail else "no", *args],
            cwd=repo, text=True, capture_output=True, timeout=30,
        )
        return result.returncode, result.stdout + result.stderr

    git("init", "-q", "-b", "main")
    git("add", ".")
    git("commit", "-qm", "base")
    git("remote", "add", "upstream", ".")
    status, log = deploy("--no-pull")
    assert status == 0 and "SCHEMA_MIGRATION" in log, log

    def advance(*paths):
        git("switch", "-q", "main")
        for path in paths:
            write(repo / path, "changed")
        git("add", ".")
        git("commit", "-qm", "release")
        git("switch", "-q", "--detach", "HEAD^")

    return deploy, advance


def test_bugfix_mount_preflight_and_relocation(release, tmp_path, monkeypatch):
    deploy, _ = release
    runtime = tmp_path / "runtime"
    original = runtime.read_text()
    mount = tmp_path / "fixture"
    monkeypatch.setenv("DASHBOARD_BUGFIX_TOKEN_DIR", str(mount))
    for config in ("BUGFIX_AUTH_MODE=ssh\nBUGFIX_SYNC_ENABLED=1", "BUGFIX_AUTH_MODE=https",
                   "BUGFIX_AUTH_MODE=https\nBUGFIX_SYNC_ENABLED=1\nBUGFIX_DATA_DIR=feed"):
        write(runtime, original + config + "\n")
        status, log = deploy("--no-pull")
        assert status == 0 and "HTTPS overlay" not in log, log

    write(runtime, original + "BUGFIX_AUTH_MODE=https\nBUGFIX_SYNC_ENABLED=1\n")
    status, log = deploy("--no-pull")
    assert status != 0 and "non-empty token file" in log and "COMPOSE" not in log
    assert str(mount) not in log
    for folder in (mount, tmp_path / "moved"):
        write(folder / "token", "fixture")
        monkeypatch.setenv("DASHBOARD_BUGFIX_TOKEN_DIR", str(folder))
        status, log = deploy("--no-pull")
        assert status == 0 and "HTTPS overlay" in log and "COMPOSE up" in log, log
        assert str(folder) not in log
    write(runtime, runtime.read_text() + "DASHBOARD_BUGFIX_TOKEN_DIR=fixture\n")
    status, log = deploy("--no-pull")
    assert status != 0 and "deployment environment only" in log and "COMPOSE" not in log


def test_frontend_noop_and_rollback(release, tmp_path):
    deploy, advance = release
    status, log = deploy()
    assert status == 0 and "nothing to deploy" in log and "COMPOSE" not in log, log
    assert (tmp_path / "checks").read_text().splitlines() == ["--check-latest --core"]
    advance("frontend/src/example.tsx")
    status, log = deploy()
    assert status == 0, log
    assert [line for line in log.splitlines() if line.startswith("COMPOSE")] == [
        "COMPOSE pull frontend", "COMPOSE up -d --no-deps --pull never frontend",
    ]
    status, log = deploy("--rollback")
    assert status == 0 and "frontend: {image: 'repo/frontend:old'}" in log, log
    assert "SCHEMA_MIGRATION" not in log and "COMPOSE stop" not in log


def test_login_failure_reverts_only_collector(release):
    deploy, advance = release
    advance("backend/collector/worker.py")
    status, log = deploy(fail=True)
    assert status != 0 and "admin login failed" in log, log
    assert "COMPOSE pull backend\n" in log
    assert "COMPOSE up -d --no-deps --pull missing collector\n" in log
    assert "previous services restored" in log


def test_query_is_not_a_migration(release):
    deploy, advance = release
    advance("backend/infrastructure/persistence/daily_pipeline_cases.py")
    status, log = deploy()
    assert status == 0 and "SCHEMA_MIGRATION" not in log, log
    assert "COMPOSE pull backend\n" in log and "reloaded" in log
    assert "COMPOSE up -d --no-deps --pull never backend scheduler collector" in log


def test_schema_cannot_use_fast_mode(release):
    deploy, advance = release
    advance("backend/workflow_actions/function_models.py")
    status, log = deploy("--fast")
    assert status != 0 and "fast mode unsafe" in log and "COMPOSE" not in log, log
    status, log = deploy()
    assert status == 0 and "SCHEMA_MIGRATION" in log and "COMPOSE stop" in log, log
    status, log = deploy("--rollback")
    assert status != 0 and "no compatible application rollback" in log, log


def test_proxy_change_without_commit(release, tmp_path):
    deploy, _ = release
    runtime = tmp_path / "runtime"
    write(runtime, runtime.read_text() + "DASHBOARD_LITELLM_IMAGE=repo/proxy:next\n")
    status, log = deploy()
    assert status == 0, log
    assert [line for line in log.splitlines() if line.startswith("COMPOSE")] == [
        "COMPOSE pull litellm", "COMPOSE up -d --no-deps --pull never --force-recreate litellm",
    ]


def test_scheduler_change_and_runtime_drift_prevent_stale_rollback(release, tmp_path):
    deploy, advance = release
    advance("backend/scheduler/service.py")
    status, log = deploy()
    assert status == 0 and "COMPOSE up -d --no-deps --pull never scheduler\n" in log, log
    runtime = tmp_path / "runtime"
    write(runtime, runtime.read_text() + "NEW_SETTING=1\n")
    status, log = deploy("--rollback")
    assert status != 0 and "runtime has changed" in log and "COMPOSE" not in log, log
