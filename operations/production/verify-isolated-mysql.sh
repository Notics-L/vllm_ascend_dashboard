#!/usr/bin/env bash
# Restore into a disposable, network-isolated instance of the exact production
# MySQL image. No published ports, production credentials, or host/volume binds.
set -euo pipefail
archive=$1 image=$2 expected_users=$3 expected_tables=$4 scope=$5
shift 5
[[ -s "$archive" && "$image" =~ ^sha256:[a-f0-9]{64}$ && "$expected_users" =~ ^[1-9][0-9]*$ && "$expected_tables" =~ ^[1-9][0-9]*$ && $# -gt 0 ]]
for db in "$@"; do [[ "$db" =~ ^[a-zA-Z0-9_]+$ ]]; done
case "$scope" in
    core) memory=768m; min_ram=1350000; min_disk=4194304 ;;
    full) memory=1536m; min_ram=2400000; min_disk=26214400 ;;
    *) exit 2 ;;
esac
(( $(awk '/^MemAvailable:/{print $2}' /proc/meminfo) >= min_ram )) || { echo "Insufficient available RAM for isolated verification" >&2; exit 1; }
docker_root=$(docker info --format '{{.DockerRootDir}}')
free_kb=$(df -Pk "$docker_root" | awk 'END{print $4}')
(( free_kb >= min_disk )) || { echo "Insufficient free disk for isolated verification" >&2; exit 1; }
cid=""
cleanup() {
    code=$?
    trap - EXIT
    if [[ "$cid" =~ ^[a-f0-9]{64}$ ]]; then docker rm -fv "$cid" >/dev/null || code=1; fi
    exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
MYSQL_ROOT_PASSWORD=$(openssl rand -hex 32)
export MYSQL_ROOT_PASSWORD
cid=$(docker create --network none --memory "$memory" --memory-swap "$memory" --cpus 1 --pids-limit 256 \
    -e MYSQL_ROOT_PASSWORD "$image" --skip-log-bin --event-scheduler=OFF \
    --innodb-buffer-pool-size=128M --innodb-flush-log-at-trx-commit=2)
[[ "$cid" =~ ^[a-f0-9]{64}$ ]]
docker start "$cid" >/dev/null
sql() { docker exec -i "$cid" sh -c 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql --protocol=SOCKET -uroot -NB "$@"' sh "$@"; }
ready=false
for ((i=0;i<120;i++)); do
    if docker exec "$cid" sh -c 'test "$(cat /proc/1/comm)" = mysqld' && sql -e 'SELECT 1' >/dev/null 2>&1; then ready=true; break; fi
    [[ "$(docker inspect -f '{{.State.Running}}' "$cid")" = true ]] || break
    sleep 1
done
$ready || { echo "Isolated MySQL failed to become ready" >&2; exit 1; }
zstd -dc -- "$archive" | sed '/^SET @@GLOBAL.GTID_PURGED=/d' | sql
users=0 tables=0
for db in "$@"; do
    count=$(sql -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db'")
    [[ "$count" =~ ^[0-9]+$ ]]; tables=$((tables+count))
    has_users=$(sql -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_name='users'")
    if [[ "$has_users" = 1 ]]; then
        count=$(sql -e "SELECT COUNT(*) FROM \`$db\`.users")
        [[ "$count" =~ ^[0-9]+$ ]]; users=$((users+count))
    fi
    if [[ "$scope" = core ]]; then
        # mysqldump temporarily disables FK checks. Verify retained links
        # explicitly, including the filtered test_runs and Daily node chains.
        links=$(sql -e "SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME,
                               REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
                        FROM information_schema.KEY_COLUMN_USAGE
                        WHERE TABLE_SCHEMA='$db' AND REFERENCED_TABLE_NAME IS NOT NULL
                        ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION")
        # Group composite keys, and send all checks in one Docker invocation.
        checks=$(awk -v db="$db" '
            function emit() {
                if (key != "") printf "SELECT \047%s\047 WHERE EXISTS (SELECT 1 FROM `%s`.`%s` c WHERE %s AND NOT EXISTS (SELECT 1 FROM `%s`.`%s` p WHERE %s));\n", key, db, child, required, parent_db, parent, matches
            }
            NF {
                if (NF != 6) exit 1
                for (i=1;i<=6;i++) if ($i !~ /^[a-zA-Z0-9_]+$/) exit 1
                if (key != $1 "." $2) {
                    emit()
                    key=$1 "." $2; child=$1; parent_db=$4; parent=$5
                    required=""; matches=""; sep=""
                }
                required=required sep "c.`" $3 "` IS NOT NULL"
                matches=matches sep "p.`" $6 "`=c.`" $3 "`"
                sep=" AND "
            }
            END { emit() }
        ' <<< "$links")
        missing=$(sql <<< "$checks")
        [[ -z "$missing" ]] || { echo "Orphaned references in $db: $missing" >&2; exit 1; }
    fi
done
[[ "$users" = "$expected_users" && "$tables" = "$expected_tables" ]] || { echo "Isolated restore mismatch: users=$users/$expected_users tables=$tables/$expected_tables" >&2; exit 1; }
echo "[BACKUP] isolated restore verified: users=$users tables=$tables"
