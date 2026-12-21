#!/bin/bash
# Online MySQL backup for the production Docker deployment.
# Core snapshots for routine releases; full dumps for migration recovery.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_FILE="${DASHBOARD_COMPOSE_FILE:-$PROJECT_ROOT/deploy/compose/production/compose.yml}"
ENV_FILE="${DASHBOARD_ENV_FILE:-/etc/vllm-ascend-dashboard/production.env}"

# 自动加载 .env.production 中的 MYSQL_ROOT_PASSWORD 等
if [[ -f "$ENV_FILE" ]]; then
    set -a
    source "$ENV_FILE"
    set +a
fi
BACKUP_DIR="${DASHBOARD_BACKUP_DIR:-$PROJECT_ROOT/backups}"
SILENT=false
VERIFY_RESTORE=true
SCOPE=core
CHECK_LATEST=false
MAX_BACKUP_AGE_HOURS="${DASHBOARD_FAST_BACKUP_MAX_AGE_HOURS:-24}"

# By default back up the database selected by MYSQL_DATABASE. Additional
# databases can be supplied explicitly through DASHBOARD_BACKUP_DATABASES.
# This keeps a single-database production installation from silently backing
# up unrelated or empty names.
DATABASES="${DASHBOARD_BACKUP_DATABASES:-${MYSQL_DATABASE:-vllm_dashboard}}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --core) SCOPE=core; shift ;;
        --full) SCOPE=full; shift ;;
        --silent) SILENT=true; shift ;;
        --verify-restore) VERIFY_RESTORE=true; shift ;;
        --check-latest) CHECK_LATEST=true; shift ;;
        --retention) echo "Retention is fixed at two verified snapshots; --retention is obsolete" >&2; exit 2 ;;
        --databases) DATABASES="$2"; shift 2 ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done

log() { $SILENT || echo "[BACKUP] $1"; }
die() { echo "[ERROR] $1" >&2; exit 1; }

latest_verified_backup() {
    local latest_meta backup_file expected_checksum actual_checksum
    local metadata_users metadata_tables now_epoch modified_epoch age_seconds max_age_seconds

    [[ "$MAX_BACKUP_AGE_HOURS" =~ ^[0-9]+$ ]] \
        || die "DASHBOARD_FAST_BACKUP_MAX_AGE_HOURS must be a non-negative integer"
    max_age_seconds=$((MAX_BACKUP_AGE_HOURS * 3600))

    now_epoch="$(date +%s)"
    while IFS= read -r latest_meta; do
        [[ -f "$latest_meta" && ! -L "$latest_meta" ]] || continue

        backup_file="${latest_meta%.meta}"
        [[ -s "$backup_file" && ! -L "$backup_file" ]] || continue
        if [[ -e "$schema_marker" && ! "$backup_file" -nt "$schema_marker" ]]; then
            continue
        fi
        grep -q '^restore_verified=true$' "$latest_meta" || continue

        grep -Fxq "scope=$SCOPE" "$latest_meta" || continue
        grep -Fxq "databases=$DATABASES" "$latest_meta" || continue
        grep -Fxq "server_uuid=$server_uuid" "$latest_meta" || continue

        metadata_users="$(awk -F= '$1 == "users" { print $2; exit }' "$latest_meta")"
        metadata_tables="$(awk -F= '$1 == "tables" { print $2; exit }' "$latest_meta")"
        [[ "$metadata_users" =~ ^[1-9][0-9]*$ && "$metadata_tables" =~ ^[1-9][0-9]*$ ]] || continue

        modified_epoch="$(stat -c %Y "$backup_file" 2>/dev/null)" || continue
        age_seconds=$((now_epoch - modified_epoch))
        (( age_seconds >= 0 )) || continue
        (( age_seconds <= max_age_seconds )) || continue

        expected_checksum="$(awk -F= '$1 == "sha256" { print $2; exit }' "$latest_meta")"
        [[ "$expected_checksum" =~ ^[[:xdigit:]]{64}$ ]] || continue
        actual_checksum="$(sha256sum "$backup_file" | awk '{print $1}')"
        [[ "$actual_checksum" == "$expected_checksum" ]] || continue

        log "reusing verified backup: $backup_file (age=${age_seconds}s users=$metadata_users tables=$metadata_tables)"
        printf '%s\n' "$backup_file"
        return 0
    done < <(find "$BACKUP_DIR" -maxdepth 1 -type f \
        \( -name 'vllm_dashboard_*.sql.meta' -o -name 'vllm_dashboard_*.sql.zst.meta' \) \
        -printf '%T@ %p\n' 2>/dev/null | sort -nr | cut -d' ' -f2-)

    die "no recent restore-verified $SCOPE MySQL backup with a valid checksum found in $BACKUP_DIR"
}

mysql_root_exec() {
    compose exec -T mysql sh -c 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql -uroot -NB -e "$1"' sh "$1"
}
compose() {
    DASHBOARD_RUNTIME_ENV_FILE="$ENV_FILE" \
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" --profile full "$@"
}


command -v docker >/dev/null 2>&1 || die "docker is not installed"
[[ -f "$COMPOSE_FILE" ]] || die "compose file is missing: $COMPOSE_FILE"
[[ -f "$ENV_FILE" ]] || die "production environment file is missing: $ENV_FILE"
[[ -n "$(compose ps -q mysql)" ]] || die "MySQL service is unavailable"

read -ra dbs <<< "$DATABASES"
(( ${#dbs[@]} > 0 )) || die "no backup databases specified"
DATABASES="${dbs[*]}"
for db in "${dbs[@]}"; do
    [[ "$db" =~ ^[a-zA-Z0-9_]+$ ]] || die "invalid database name"
done
server_uuid="$(mysql_root_exec 'SELECT @@server_uuid')"
[[ "$server_uuid" =~ ^[a-fA-F0-9-]{36}$ ]] || die "missing MySQL server UUID"
mkdir -p "$BACKUP_DIR"
schema_marker="$BACKUP_DIR/.schema-$server_uuid"
if $CHECK_LATEST; then
    latest_verified_backup
    exit 0
fi

# A child of deploy.sh already holds the exclusive deployment lock on fd 8.
# Cron/manual backups must not observe a partially migrated schema.
if [[ ! /proc/self/fd/8 -ef "$BACKUP_DIR/.deploy.lock" ]]; then
    exec 8>"$BACKUP_DIR/.deploy.lock"
    flock -s -w 120 8 || die "deployment in progress"
fi
exec 9>"$BACKUP_DIR/.backup.lock"
flock -w 120 9 || die "another backup is in progress"
timestamp="$(date +%Y%m%d_%H%M%S)"
backup_file="$BACKUP_DIR/vllm_dashboard_${SCOPE}_${timestamp}.sql.zst"
metadata_file="$backup_file.meta"
[[ ! -e "$backup_file" && ! -e "$metadata_file" ]] || die "backup name collision"
partial="$(mktemp "$BACKUP_DIR/.dump.XXXXXXXX")"
trap 'rm -f -- "$partial" "$partial.meta"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# 记录备份前状态
pre_users=0
pre_tables_total=0
for db in "${dbs[@]}"; do
    count="$(mysql_root_exec "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db'" 2>/dev/null || echo 0)"
    [[ "$count" =~ ^[1-9][0-9]*$ ]] || die "missing or empty database: $db"
    pre_tables_total=$((pre_tables_total + count))
    if mysql_root_exec "SELECT 1 FROM information_schema.tables WHERE table_schema='$db' AND table_name='users'" 2>/dev/null | grep -q 1; then
        users="$(mysql_root_exec "SELECT COUNT(*) FROM \`$db\`.users" 2>/dev/null || echo 0)"
        [[ "$users" =~ ^[0-9]+$ ]] || die "live database user count is invalid for $db: $users"
        pre_users=$((pre_users + users))
    fi
done
[[ "$pre_users" =~ ^[0-9]+$ ]] && (( pre_users > 0 )) || die "live database user count is invalid: $pre_users"
[[ "$pre_tables_total" -gt 0 ]] || die "live database table count is invalid: $pre_tables_total"

log "creating $SCOPE MySQL dump for: $DATABASES"
dump_mysql() {
    compose exec -T mysql sh -c 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysqldump -uroot "$@"' \
        sh --single-transaction --quick --no-tablespaces --hex-blob "$@"
}
if [[ "$SCOPE" == core ]]; then
    source "$SCRIPT_DIR/core-backup.sh"
    core_dump "${dbs[@]}" | zstd -q > "$partial" || die "core mysqldump failed"
else
    dump_mysql --routines --triggers --events --source-data=2 --databases "${dbs[@]}" \
        | zstd -q > "$partial" || die "full mysqldump failed"
fi

# Validate the stream and extract optional full-dump coordinates in one pass.
coordinates="$(zstd -dc -- "$partial" | awk -F"'" '
    /^CREATE TABLE `users`/ { users=1 }
    /^-- Dump completed on/ { complete=1 }
    /^-- CHANGE (REPLICATION SOURCE|MASTER) TO / {
        file=$2; pos=$3; sub(/^.*_LOG_POS=/,"",pos); sub(/[^0-9].*$/,"",pos)
    }
    END { if (!users || !complete) exit 1; print file, pos }
')" || die "incomplete backup stream"
read -r binlog_file binlog_position <<< "$coordinates"

verify_image="$(docker inspect -f '{{.Image}}' "$(compose ps -q mysql)")"
bash "$SCRIPT_DIR/verify-isolated-mysql.sh" "$partial" "$verify_image" "$pre_users" "$pre_tables_total" "$SCOPE" "${dbs[@]}"
checksum="$(sha256sum "$partial" | awk '{print $1}')"
git_commit="$(git -C "$PROJECT_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
{
    echo "created_at=$(date --iso-8601=seconds)"
    echo "git_commit=$git_commit"
    echo "scope=$SCOPE"
    echo "databases=$DATABASES"
    echo "server_uuid=$server_uuid"
    echo "sha256=$checksum"
    echo "users=$pre_users"
    echo "tables=$pre_tables_total"
    echo "restore_verified=$VERIFY_RESTORE"
    echo "binlog_file=${binlog_file:-unknown}"
    echo "binlog_position=${binlog_position:-unknown}"
    echo "backup_time=$(date --iso-8601=seconds)"
} > "$partial.meta"
mv -- "$partial" "$backup_file"
mv -- "$partial.meta" "$metadata_file"

# Two verified recovery points per source, including any manual full dump.
# Never count corrupt archives towards the two or touch legacy files.
kept=0
while IFS= read -r meta; do
    file="${meta%.meta}"
    [[ -f "$file" && ! -L "$file" && ! -L "$meta" ]] || continue
    [[ "${file##*/}" =~ ^vllm_dashboard_(core|full)_[0-9]{8}_[0-9]{6}\.sql\.zst$ ]] || continue
    grep -Fxq "scope=${BASH_REMATCH[1]}" "$meta" || continue
    grep -Fxq "server_uuid=$server_uuid" "$meta" || continue
    grep -Fxq "databases=$DATABASES" "$meta" || continue
    grep -Fxq "restore_verified=true" "$meta" || continue
    if (( kept < 2 )); then
        expected="$(awk -F= '$1=="sha256"{print $2}' "$meta")"
        [[ "$expected" == "$(sha256sum "$file" | awk '{print $1}')" ]] || continue
    fi
    kept=$((kept+1))
    (( kept > 2 )) || continue
    [[ "$file" != "$backup_file" ]] || continue
    rm -- "$meta" "$file"
done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'vllm_dashboard_*_????????_??????.sql.zst.meta' \
    -printf '%T@ %p\n' | sort -nr | cut -d' ' -f2-)
log "verified $SCOPE backup: users=$pre_users tables=$pre_tables_total sha256=$checksum"
echo "$backup_file"
