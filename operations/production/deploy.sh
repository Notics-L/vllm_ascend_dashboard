#!/bin/bash
# Safe production deployment for Docker Compose + MySQL.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
MIGRATE_SCRIPT="$SCRIPT_DIR/migrate.sh"
COMPOSE_FILE="${DASHBOARD_COMPOSE_FILE:-$PROJECT_ROOT/deploy/compose/production/compose.yml}"
ENV_FILE="${DASHBOARD_ENV_FILE:-/etc/vllm-ascend-dashboard/production.env}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"
MAX_WAIT=120
DATABASE_WRITERS=(backend scheduler collector daily-catalog image-build-scheduler)
COMPOSE_OPTIONS=(--profile full)
ACTIONS_FUNCTIONS_ENABLED=false
DO_PULL=true
DRY_RUN=false
RECOVER_FAILED_MIGRATION=false
FAST=false
MODE=auto
LOCK_DRAIN_SECONDS="${DASHBOARD_SCHEMA_LOCK_DRAIN_SECONDS:-30}"
ROLLBACK=false
rollback_armed=false
start_services=()
started=$SECONDS
step_started=$SECONDS
current_step=preflight

while [[ $# -gt 0 ]]; do
    case "$1" in
        --rollback) ROLLBACK=true; shift ;;
        --no-pull) DO_PULL=false; shift ;;
        --dry-run) DRY_RUN=true; shift ;;
        --recover-failed-migration) RECOVER_FAILED_MIGRATION=true; shift ;;
        --fast|--full)
            [[ "$MODE" = auto ]] || { echo "Choose only one deployment mode" >&2; exit 2; }
            MODE="${1#--}"; shift ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done

if [[ "$MODE" == fast ]] && $RECOVER_FAILED_MIGRATION; then
    echo "[ERROR] --fast cannot be combined with --recover-failed-migration" >&2
    exit 2
fi

if $ROLLBACK; then
    if $RECOVER_FAILED_MIGRATION || [[ "$MODE" != auto ]]; then
        echo "Application rollback cannot be combined with migration or deployment modes" >&2
        exit 2
    fi
    DO_PULL=false
fi

timing() { echo "[TIME] $current_step: $((SECONDS - step_started))s (total $((SECONDS - started))s)"; }
step() {
    timing
    step_started=$SECONDS
    current_step=$1
    echo "=== $1 ==="
}
finish_release() {
    local status=$?
    trap - EXIT
    if (( status != 0 )) && $rollback_armed; then
        warn "application release failed; reverting only the affected application images"
        if restore_applications; then
            warn "previous services restored; deployment still failed, verify login and data"
        else
            warn "application rollback failed; manual intervention required"
        fi
    fi
    timing
    exit "$status"
}
trap finish_release EXIT
ok() { echo "[OK] $1"; }
warn() { echo "[WARN] $1"; }
die() { echo "[ERROR] $1" >&2; exit 1; }
compose() {
    DASHBOARD_RUNTIME_ENV_FILE="$ENV_FILE" \
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "${COMPOSE_OPTIONS[@]}" "$@"
}

runtime_file_path() {
    local path="$1"
    if [[ "$path" = /* ]]; then
        printf '%s\n' "$path"
    else
        printf '%s/%s\n' "$PROJECT_ROOT" "$path"
    fi
}

validate_runtime_files() {
    [[ "${DASHBOARD_REQUIRE_EXTERNAL_CONFIG:-true}" == "true" ]] || return 0
    local litellm_file mysql_file
    litellm_file="$(runtime_file_path "${DASHBOARD_LITELLM_CONFIG_FILE:-}")"
    mysql_file="$(runtime_file_path "${DASHBOARD_MYSQL_CONFIG_FILE:-}")"
    [[ "$litellm_file" = /* && -f "$litellm_file" ]] \
        || die "external LiteLLM config is missing: $litellm_file"
    [[ "$mysql_file" = /* && -f "$mysql_file" ]] \
        || die "external MySQL config is missing: $mysql_file"
}

validate_external_volumes() {
    local volume
    for volume in \
        "${DASHBOARD_BACKEND_VOLUME:-vllm_ascend_dashboard_backend_data}" \
        "${DASHBOARD_BACKEND_LOG_VOLUME:-vllm_ascend_dashboard_backend_logs}" \
        "${DASHBOARD_MYSQL_VOLUME:-vllm_ascend_dashboard_mysql_data}"; do
        docker volume inspect "$volume" >/dev/null 2>&1 \
            || die "required external volume is missing: $volume"
    done
}
service_container() { compose ps -q "$1"; }
service_container_any() { compose ps -q --all "$1"; }
service_image() {
    local container
    container="$(service_container "$1")"
    [[ -n "$container" ]] || return 1
    docker inspect --format '{{.Config.Image}}' "$container"
}
service_is_healthy() {
    local container
    container="$(service_container "$1")"
    [[ -n "$container" ]] || return 1
    [[ "$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null)" == "healthy" ]]
}
mysql_root() {
    compose exec -T mysql sh -c \
        'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE" -N -e "$1"' sh "$1"
}
get_user_count() { mysql_root 'SELECT COUNT(*) FROM users'; }
get_table_count() { mysql_root 'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE()'; }
get_user_list() { mysql_root 'SELECT id, username, role FROM users ORDER BY id'; }

stream_backup_without_gtid() {
    local backup_file="$1"
    if [[ "$backup_file" == *.zst ]]; then
        zstd -dc "$backup_file"
    else
        cat "$backup_file"
    fi | sed '/^SET @@GLOBAL.GTID_PURGED=/d'
}

latest_verified_backup() {
    local output
    output="$(bash "$SCRIPT_DIR/backup.sh" --check-latest --full 2>&1)" || die "no verified full backup is available: $output"
    printf '%s\n' "$output" | tail -1
}

backup_metadata_value() {
    local backup_file="$1" key="$2"
    awk -F= -v key="$key" '$1 == key { print $2; exit }' "$backup_file.meta"
}

schema_lock_rows() {
    mysql_root "
        SELECT DISTINCT p.ID, p.USER, p.HOST, p.TIME, LEFT(p.INFO, 160)
        FROM performance_schema.metadata_locks AS ml
        JOIN performance_schema.threads AS th ON th.THREAD_ID = ml.OWNER_THREAD_ID
        JOIN information_schema.PROCESSLIST AS p ON p.ID = th.PROCESSLIST_ID
        WHERE ml.OBJECT_SCHEMA = '$DATABASE_NAME'
          AND ml.LOCK_STATUS = 'GRANTED'
          AND p.ID <> CONNECTION_ID()
        ORDER BY p.TIME DESC"
}

show_schema_lock_diagnostics() {
    local rows
    rows="$(schema_lock_rows)" || die "unable to inspect schema metadata locks"
    if [[ -n "$rows" ]]; then
        warn "schema metadata locks are still held for database $DATABASE_NAME:"
        echo "$rows" | sed 's/^/  /'
        return 1
    fi
    return 0
}

wait_for_schema_lock_drain() {
    local elapsed=0
    [[ "$LOCK_DRAIN_SECONDS" =~ ^[0-9]+$ ]] || die "DASHBOARD_SCHEMA_LOCK_DRAIN_SECONDS must be a non-negative integer"
    while (( elapsed <= LOCK_DRAIN_SECONDS )); do
        if show_schema_lock_diagnostics; then
            return 0
        fi
        sleep 2
        elapsed=$((elapsed + 2))
    done
    return 1
}

stop_database_writers() {
    step "Stop database writers"
    compose stop "${DATABASE_WRITERS[@]}" || die "failed to stop database writer services"
    ok "database writer services stopped"
}

database_writer_ips() {
    local service container
    for service in "${DATABASE_WRITERS[@]}"; do
        container="$(service_container_any "$service")"
        [[ -n "$container" ]] || continue
        docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{"\n"}}{{end}}' "$container"
    done | awk 'NF && !seen[$0]++'
}

is_dashboard_writer_host() {
    local host="$1" ip candidate
    candidate="${host%%:*}"
    for ip in "${@:2}"; do
        [[ "$candidate" == "$ip" ]] && return 0
    done
    return 1
}

terminate_owned_schema_lock_holders() {
    local rows pid _user host _time _statement
    local -a writer_ips=("$@")
    (( ${#writer_ips[@]} > 0 )) || return 0

    rows="$(schema_lock_rows)" || die "unable to inspect schema metadata locks"
    [[ -n "$rows" ]] || return 0
    while IFS=$'\t' read -r pid _user host _time _statement; do
        [[ "$pid" =~ ^[0-9]+$ ]] || continue
        if is_dashboard_writer_host "$host" "${writer_ips[@]}"; then
            warn "terminating stale dashboard schema-lock holder: id=$pid host=$host"
            mysql_root "KILL $pid" || die "failed to terminate dashboard schema-lock holder $pid"
        else
            warn "leaving non-dashboard schema-lock holder untouched: id=$pid user=$_user host=$host"
        fi
    done <<< "$rows"
}

confirm_failed_migration_recovery() {
    [[ "${DASHBOARD_CONFIRM_RECOVER_FAILED_MIGRATION:-}" == "YES" ]] && return 0
    [[ -t 0 ]] || die "set DASHBOARD_CONFIRM_RECOVER_FAILED_MIGRATION=YES for non-interactive recovery"
    echo "[WARN] Recovery will replace $DATABASE_NAME with the selected verified backup."
    read -r -p "Type RECOVER to continue: " confirmation
    [[ "$confirmation" == "RECOVER" ]] || die "failed-migration recovery cancelled"
}

wait_for_health() {
    local deadline=$((SECONDS + MAX_WAIT)) service health
    local -a required=(backend daily-catalog scheduler collector) pending=()
    if $ACTIONS_FUNCTIONS_ENABLED; then required+=(actions-function-runner); fi
    if selected litellm; then required+=(litellm); fi
    while (( SECONDS < deadline )); do
        # One Compose query per poll, including services that were ready earlier.
        health="$(compose ps --status running --format '{{.Service}} {{.Health}}')" || return 1
        pending=()
        for service in "${required[@]}"; do
            [[ $'\n'"$health"$'\n' == *$'\n'"$service healthy"$'\n'* ]] || pending+=("$service")
        done
        if (( ${#pending[@]} == 0 )) &&
            curl -fsS --connect-timeout 2 --max-time 4 "http://127.0.0.1:${FRONTEND_PORT}/health" >/dev/null 2>&1 &&
            compose exec -T backend python -c 'from urllib.request import urlopen; urlopen("http://127.0.0.1:8000/health", timeout=3).close()' >/dev/null 2>&1; then
            return 0
        fi
        sleep 2
    done
    warn "health timeout: ${pending[*]:-HTTP probe}"
    return 1
}

restore_database() {
    local backup_file="$1"
    [[ -s "$backup_file" ]] || die "restore backup is missing: $backup_file"
    grep -Fxq 'scope=full' "$backup_file.meta" || die "recovery requires a full archive"
    compose exec -T mysql sh -c \
        'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "DROP DATABASE IF EXISTS \`$1\`; CREATE DATABASE \`$1\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"' sh "$DATABASE_NAME"
    # Every restore targets an already-running MySQL instance.  Strip the
    # bootstrap-only GTID_PURGED statement before importing either .sql or .zst.
    stream_backup_without_gtid "$backup_file" | compose exec -T mysql sh -c \
        'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$1"' sh "$DATABASE_NAME"
}

recover_failed_migration() {
    local backup_file="$1"
    local backup_users backup_tables post_users post_tables
    local -a writer_ips=()
    backup_users="$(backup_metadata_value "$backup_file" users)"
    backup_tables="$(backup_metadata_value "$backup_file" tables)"
    [[ "$backup_users" =~ ^[1-9][0-9]*$ && "$backup_tables" =~ ^[1-9][0-9]*$ ]] \
        || die "selected backup metadata is incomplete: $backup_file.meta"

    step "FAILED MIGRATION RECOVERY"
    echo "[RECOVERY] verified backup: $backup_file"
    echo "[RECOVERY] backup metadata: users=$backup_users tables=$backup_tables"
    confirm_failed_migration_recovery
    rm -f -- "$state" "$state.rollback"
    touch "$BACKUP_DIR/.schema-$server_uuid"
    mapfile -t writer_ips < <(database_writer_ips)
    stop_database_writers
    terminate_owned_schema_lock_holders "${writer_ips[@]}"
    if ! wait_for_schema_lock_drain; then
        die "schema metadata locks remain after writer shutdown; no database was replaced"
    fi

    restore_database "$backup_file"
    post_users="$(get_user_count)"
    post_tables="$(get_table_count)"
    (( post_users >= backup_users && post_tables >= backup_tables )) \
        || die "restored database validation failed: users=$post_users/$backup_users tables=$post_tables/$backup_tables"

    compose up -d mysql litellm frontend "${DATABASE_WRITERS[@]}"
    wait_for_health || die "database restored but services are unhealthy"
    ok "recovery complete: users=$post_users tables=$post_tables"
    get_user_list | sed 's/^/  /'
}

command -v docker >/dev/null 2>&1 || die "docker is not installed"
[[ -f "$COMPOSE_FILE" ]] || die "compose file is missing: $COMPOSE_FILE"
[[ -f "$ENV_FILE" ]] || die "production environment file is missing: $ENV_FILE"

# Runtime configuration is intentionally external to the Git checkout.
set -a
source "$ENV_FILE"
set +a
bugfix_mount=
if [[ "${BUGFIX_AUTH_MODE:-}" == https && "${BUGFIX_SYNC_ENABLED:-}" == 1 &&
      "${BUGFIX_OFFLINE:-}" != 1 && "${BUGFIX_LOCAL_SCHEDULER:-}" != 1 && -z "${BUGFIX_DATA_DIR:-}" ]]; then
    # This file is also passed to unrelated services via env_file.
    if grep -Eq '^[[:space:]]*(export[[:space:]]+)?DASHBOARD_BUGFIX_TOKEN_DIR[[:space:]]*=' "$ENV_FILE"; then
        die "Set DASHBOARD_BUGFIX_TOKEN_DIR in the deployment environment only"
    fi
    bugfix_mount="${DASHBOARD_BUGFIX_TOKEN_DIR:-}"
    [[ "$bugfix_mount" = /* && -d "$bugfix_mount" && -f "$bugfix_mount/token" && -s "$bugfix_mount/token" ]] \
        || die "HTTPS Bugfix sync requires an external directory with a non-empty token file"
    export DASHBOARD_BUGFIX_SSH_DIR=
    COMPOSE_OPTIONS+=(-f "$PROJECT_ROOT/deploy/compose/production/bugfix-https.yml")
fi
case "${DASHBOARD_ACTIONS_FUNCTIONS_ENABLED:-false}" in
    true)
        ACTIONS_FUNCTIONS_ENABLED=true
        COMPOSE_OPTIONS+=(--profile actions-functions)
        DATABASE_WRITERS+=(actions-function-runner)
        [[ -n "${ACTIONS_SANDBOX_DOCKER_SOCKET:-}" && -S "$ACTIONS_SANDBOX_DOCKER_SOCKET" ]] \
            || die "Actions requires its dedicated rootless Docker socket"
        [[ "$(realpath -e -- "$ACTIONS_SANDBOX_DOCKER_SOCKET")" != /run/docker.sock ]] \
            || die "Actions may not use the production Docker socket"
        [[ -n "${ACTIONS_SANDBOX_DOCKER_CLI:-}" && -x "$ACTIONS_SANDBOX_DOCKER_CLI" ]] \
            || die "Actions requires a compatible Docker CLI binary"
        [[ "${ACTIONS_PYTHON_IMAGE:-}" =~ (^|@)sha256:[a-f0-9]{64}$ ]] \
            || die "Actions requires a digest-pinned guest image"
        runner_jwt_secret="${ACTIONS_FUNCTION_RUNNER_JWT_SECRET:-}"
        [[ "$runner_jwt_secret" != "${JWT_SECRET:-}" && ${#runner_jwt_secret} -ge 32 ]] \
            || die "Actions requires its own settings-validation secret (not the web JWT signing key)"
        unset runner_jwt_secret
        ;;
    false)
        [[ -z "$(docker ps -q --filter "label=com.docker.compose.project=${DASHBOARD_COMPOSE_PROJECT:-vllm_ascend_dashboard}" \
            --filter label=com.docker.compose.service=actions-function-runner)" ]] \
            || die "Actions runner is still running; stop it explicitly before disabling the profile"
        ;;
    *) die "DASHBOARD_ACTIONS_FUNCTIONS_ENABLED must be true or false" ;;
esac
if [[ -z "${WORKFLOW_ACTIONS_ENCRYPTION_KEY:-}" || "${WORKFLOW_ACTIONS_ENCRYPTION_KEY}" == replace-with-* ]]; then
    die "WORKFLOW_ACTIONS_ENCRYPTION_KEY is missing or uses a placeholder"
fi
[[ ${#WORKFLOW_ACTIONS_ENCRYPTION_KEY} -ge 32 ]] \
    || die "WORKFLOW_ACTIONS_ENCRYPTION_KEY must be at least 32 characters"
validate_runtime_files
validate_external_volumes

mysql_container="$(service_container mysql)"
[[ -n "$mysql_container" ]] || die "MySQL service is not running"
DATABASE_NAME="$(compose exec -T mysql sh -c 'printf %s "$MYSQL_DATABASE"')"
[[ "$DATABASE_NAME" =~ ^[a-zA-Z0-9_]+$ ]] || die "unsafe MySQL database name"

BACKUP_DIR="${DASHBOARD_BACKUP_DIR:-$PROJECT_ROOT/backups}"
read -ra backup_dbs <<< "${DASHBOARD_BACKUP_DATABASES:-${MYSQL_DATABASE:-vllm_dashboard}}"
[[ " ${backup_dbs[*]} " == *" $DATABASE_NAME "* ]] || die "backup scope excludes the live database"
mkdir -p "$BACKUP_DIR"
exec 8>"$BACKUP_DIR/.deploy.lock"
flock -n 8 || die "another deployment is in progress"
server_uuid="$(mysql_root 'SELECT @@server_uuid')"
[[ "$server_uuid" =~ ^[a-fA-F0-9-]{36}$ ]] || die "invalid MySQL server UUID"
state="$BACKUP_DIR/.release-$server_uuid-$DATABASE_NAME"
if $RECOVER_FAILED_MIGRATION; then
    ! $DRY_RUN || die "recovery cannot be combined with dry run"
    latest_backup="$(latest_verified_backup)"
    [[ -s "$latest_backup" && -s "$latest_backup.meta" ]] || die "verified recovery backup artifacts are missing"
    grep -q '^restore_verified=true$' "$latest_backup.meta" || die "selected recovery backup is not restore-verified"
    grep -Fxq 'scope=full' "$latest_backup.meta" || die "recovery requires a full backup"
    recover_failed_migration "$latest_backup"
    exit 0
fi

if ! $DRY_RUN; then
    [[ -n "${DEPLOY_ADMIN_USERNAME:-}" && -n "${DEPLOY_ADMIN_PASSWORD:-}" ]] \
        || die "DEPLOY_ADMIN_USERNAME and DEPLOY_ADMIN_PASSWORD are required for login verification"
fi

[[ -z "$(git -C "$PROJECT_ROOT" status --porcelain)" ]] || die "production checkout has local changes"
pre_git_full="$(git -C "$PROJECT_ROOT" rev-parse HEAD)"
target="$pre_git_full"
if $DO_PULL; then
    remote=upstream
    if ! git -C "$PROJECT_ROOT" remote get-url upstream >/dev/null 2>&1; then
        remote=origin
        [[ "$(git -C "$PROJECT_ROOT" remote get-url origin)" =~ [:\/]vllm-ascend/vllm_ascend_dashboard(\.git)?$ ]] \
            || die "configure upstream; origin does not point at the upstream repository"
    fi
    git -C "$PROJECT_ROOT" fetch "$remote" main || die "cannot fetch $remote/main"
    target="$(git -C "$PROJECT_ROOT" rev-parse 'FETCH_HEAD^{commit}')"
    git -C "$PROJECT_ROOT" merge-base --is-ancestor "$pre_git_full" "$target" || die "release is not a fast-forward"
fi

source "$SCRIPT_DIR/release-plan.sh"
source "$SCRIPT_DIR/release-services.sh"
rollback_file="$state.rollback"
signature="$(runtime_signature)" || die "cannot fingerprint runtime configuration"
proxy_signature_now="$(proxy_signature)" || die "cannot fingerprint LiteLLM configuration"
previous_signature= previous_backend= previous_frontend= previous_proxy=
baseline=""
if [[ -s "$state" ]]; then
    {
        read -r baseline previous_image || baseline=""
        read -r previous_signature previous_backend previous_frontend previous_proxy || true
    } < "$state"
    running_image="$(service_image backend || true)"
    [[ -n "$running_image" && "$previous_image" == "$running_image" ]] || baseline=""
fi
if $ROLLBACK; then
    load_rollback "$pre_git_full"
    target=$rollback_target
    plan=fast
    runtime=false
    litellm=false
else
    plan_release "$baseline" "$target" || die "cannot compare release versions"
fi
if [[ "$MODE" = fast && "$plan" != fast ]]; then
    die "fast mode unsafe: missing trusted release baseline or database changes; use --full"
fi
if [[ "$MODE" != full && "$plan" == fast ]]; then
    FAST=true
fi
if ! $ROLLBACK; then
    if [[ -z "$previous_signature" || "$signature" != "$previous_signature" ]]; then
        # Older releases did not record external configuration. Reconcile once.
        runtime=true
    fi
    if [[ "$previous_frontend" != "$DASHBOARD_FRONTEND_IMAGE" ]]; then frontend=true; fi
    if [[ "$previous_proxy" != "$proxy_signature_now" ]]; then litellm=true; fi
    if ! $backend && [[ "$previous_backend" != "$DASHBOARD_BACKEND_IMAGE" ]]; then shared=true; fi
    select_services
fi
ok "release plan: baseline=${baseline:-unknown} target=$target fast=$FAST rollback=$ROLLBACK services=${start_services[*]:-none}"
if ! $ROLLBACK && $FAST && [[ "$baseline" == "$target" ]] && (( ${#start_services[@]} == 0 )); then
    ok "no release or runtime changes; nothing to deploy"
    exit 0
fi
step "1/9 Backup and restore verification"
# Migration mode controls which services stop and whether migrate.sh runs.
# It does not change the backup requirement. Whole-DB recovery is separate.
if backup_output="$(bash "$SCRIPT_DIR/backup.sh" --check-latest --core 2>&1)"; then
    scope=core
elif full_output="$(bash "$SCRIPT_DIR/backup.sh" --check-latest --full 2>&1)"; then
    scope=full
    backup_output="$full_output"
else
    die "No verified snapshot available. Check scheduled backups. Core: $backup_output; full: $full_output"
fi
backup_file="$(echo "$backup_output" | tail -1)"
[[ -s "$backup_file" && -s "$backup_file.meta" ]] || die "verified backup artifacts are missing"
grep -Fxq "scope=$scope" "$backup_file.meta" || die "wrong backup profile"
grep -Fxq "server_uuid=$server_uuid" "$backup_file.meta" || die "backup belongs to another server"
grep -Fxq 'restore_verified=true' "$backup_file.meta" || die "backup restore verification did not pass"
ok "verified $scope backup: $backup_file"

step "2/9 Record pre-deployment state"
pre_users="$(get_user_count)"
pre_tables="$(get_table_count)"
pre_git="$(git -C "$PROJECT_ROOT" rev-parse --short HEAD)"
(( pre_users > 0 && pre_tables > 0 )) || die "invalid pre-deployment database state"
if $FAST; then
    service_is_healthy mysql || die "fast mode requires a healthy MySQL container"
    selected litellm || service_is_healthy litellm || die "fast mode requires a healthy LiteLLM container"
fi
ok "commit=$pre_git users=$pre_users tables=$pre_tables"
get_user_list | sed 's/^/  /'

if $DRY_RUN; then
    ok "dry run complete; no code, schema, or service changes were made"
    exit 0
fi

step "3/9 Update source"
if $DO_PULL; then
    git -C "$PROJECT_ROOT" merge --ff-only "$target" || die "source update failed"
else
    warn "source pull skipped"
fi
new_git_full="$(git -C "$PROJECT_ROOT" rev-parse HEAD)"
if $ROLLBACK; then
    [[ "$new_git_full" == "$pre_git_full" ]] || die "checkout changed during rollback"
    new_git_full=$rollback_target
else
    [[ "$new_git_full" == "$target" ]] || die "checkout changed during backup"
fi
new_git="$(git -C "$PROJECT_ROOT" rev-parse --short "$new_git_full")"
ok "$pre_git -> $new_git"

step "4/9 Pull immutable release images"
if $ROLLBACK; then
    ok "using recorded application images"
elif $DO_PULL; then
    if $FAST; then
        if (( ${#pull_services[@]} )); then
            compose pull "${pull_services[@]}" || die "application image pull failed; running services were not changed"
        fi
    else
        compose pull backend frontend litellm || die "image pull failed; running services were not changed"
    fi
else
    warn "image pull skipped (--no-pull); using images already available on the host"
fi

step "5/9 Run explicit MySQL migration"
if ! $ROLLBACK && selected actions-function-runner; then
    compose run --rm --no-deps -T actions-function-runner --probe \
        || die "Actions sandbox probe failed; running services were not changed"
    ok "Actions sandbox probe passed without a GitHub dispatch"
fi
if $FAST; then
    warn "fast mode: database migrations skipped (use the standard mode for schema changes)"
else
    rm -f -- "$state" "$rollback_file"
    stop_database_writers
    if ! wait_for_schema_lock_drain; then
        die "schema metadata locks remain; deployment stopped before migration without restoring the database"
    fi
    if ! bash "$MIGRATE_SCRIPT"; then
        warn "migration failed; database was not restored automatically"
        if [[ "$scope" = core ]]; then
            die "inspect the migration error and repair forward; a core snapshot is not a whole-database rollback point"
        fi
        die "inspect the migration error, then run '$0 --recover-failed-migration' only if an explicit restore is required"
    fi

    post_migration_users="$(get_user_count)"
    post_migration_tables="$(get_table_count)"
    if (( post_migration_users < pre_users || post_migration_tables < pre_tables )); then
        die "database counts decreased during migration; database was not restored automatically"
    fi
    ok "migration verified: users=$post_migration_users tables=$post_migration_tables"
fi

step "6/9 Start updated containers"
if $ROLLBACK; then
    restore_applications || die "application rollback failed"
elif $FAST; then
    if (( ${#start_services[@]} )); then
        if $runtime || $litellm; then
            rm -f -- "$rollback_file"
        else
            save_rollback || die "cannot record previous application images"
            load_rollback "$new_git_full"
            rollback_armed=true
        fi
        app_services=("${start_services[@]}")
        if $litellm && ! $runtime; then
            # A changed bind-mounted wrapper or seed is invisible to Compose's config hash.
            compose up -d --no-deps --pull never --force-recreate litellm || die "LiteLLM startup failed"
            app_services=("${start_services[@]:1}")
        fi
        if (( ${#app_services[@]} )); then
            compose up -d --no-deps --pull never "${app_services[@]}" || die "application startup failed"
        fi
        refresh_proxy || die "cannot refresh frontend upstream"
    fi
else
    compose up -d "${start_services[@]}" || die "container startup failed; database was not restored automatically"
fi

step "7/9 Health checks"
if ! $ROLLBACK && ! wait_for_health; then
    die "services failed health checks; database was not restored automatically"
fi
curl -fsS --connect-timeout 2 --max-time 5 "http://127.0.0.1:${FRONTEND_PORT}/api/v1/daily-report/latest" >/dev/null 2>&1 \
    && warn "daily report endpoint unexpectedly allowed anonymous access" || true
ok "frontend, backend, and Daily scheduler containers are healthy"
if service_is_healthy image-build-scheduler; then
    ok "image build scheduler is healthy"
else
    warn "image build scheduler is not healthy yet; check its container status and logs independently"
fi

step "8/9 Login and database preservation"
login_payload="$(DEPLOY_ADMIN_USERNAME="$DEPLOY_ADMIN_USERNAME" DEPLOY_ADMIN_PASSWORD="$DEPLOY_ADMIN_PASSWORD" python3 -c 'import json,os; print(json.dumps({"username":os.environ["DEPLOY_ADMIN_USERNAME"],"password":os.environ["DEPLOY_ADMIN_PASSWORD"]}))')"
login_response="$(curl -fsS --connect-timeout 3 --max-time 10 -X POST "http://127.0.0.1:${FRONTEND_PORT}/api/v1/auth/login" -H 'Content-Type: application/json' --data-binary @- <<< "$login_payload")" \
    || die "admin login failed; database was not restored automatically"
echo "$login_response" | grep -q 'access_token' \
    || die "admin login response is invalid; database was not restored automatically"
post_users="$(get_user_count)"
post_tables="$(get_table_count)"
if (( post_users < pre_users || post_tables < pre_tables )); then
    die "post-deployment database counts decreased; database was not restored automatically"
fi
ok "login passed; users=$pre_users->$post_users tables=$pre_tables->$post_tables"
get_user_list | sed 's/^/  /'

step "9/9 Complete"
deployed_image="$(service_image backend)" || die "unable to record deployed image"
{
    printf '%s %s\n' "$new_git_full" "$deployed_image"
    if ! $ROLLBACK; then
        printf '%s %s %s %s\n' "$signature" "$DASHBOARD_BACKEND_IMAGE" "$DASHBOARD_FRONTEND_IMAGE" "$proxy_signature_now"
    fi
} > "$state.tmp"
mv -- "$state.tmp" "$state"
rollback_armed=false
if $ROLLBACK; then
    rm -f -- "$rollback_file"
    ok "application rollback complete; checkout and database unchanged"
    exit 0
fi
ok "deployment complete: $pre_git -> $new_git"
if $FAST; then
    ok "fast code-only deployment; verified backup retained at: $backup_file"
else
    ok "verified backup retained at: $backup_file"
fi
