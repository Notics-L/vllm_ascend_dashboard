#!/usr/bin/env bash
# Opt-in, local-only MySQL 8.0 exercise. No production env, mounts or ports.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d /tmp/dashboard-smoke.XXXXXXXX)
export DASHBOARD_ENV_FILE="$tmp/test.env" DASHBOARD_BACKUP_DIR="$tmp/archives"
export DASHBOARD_COMPOSE_FILE="$PWD/tests/migration/backup-fixture.yml"
export MYSQL_ROOT_PASSWORD="$(openssl rand -hex 24)" COMPOSE_PROJECT_NAME="backupsmoke$$"
export MYSQL_DATABASE=dashboard_fixture DASHBOARD_BACKUP_DATABASES=dashboard_fixture
touch "$DASHBOARD_ENV_FILE"
compose() { docker compose --env-file "$DASHBOARD_ENV_FILE" -f "$DASHBOARD_COMPOSE_FILE" "$@"; }
cleanup() {
    compose down -v
    [[ "$tmp" =~ ^/tmp/dashboard-smoke\.[a-zA-Z0-9]{8}$ ]] && rm -r -- "$tmp"
}
trap cleanup EXIT
compose up -d --pull never
sql() { compose exec -T mysql sh -c 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql -uroot -NB dashboard_fixture'; }
for ((i=0; i<60; i++)); do
    if compose exec -T mysql sh -c 'test "$(cat /proc/1/comm)" = mysqld' && sql <<< 'SELECT 1' 2>/dev/null; then break; fi
    sleep 1
done
sql <<'SQL'
CREATE TABLE users (id INT PRIMARY KEY);
INSERT INTO users VALUES (1);
CREATE TABLE app_logs (message TEXT);
INSERT INTO app_logs VALUES ('exclude-log');
CREATE TABLE job_failure_analysis (id INT PRIMARY KEY, report TEXT);
INSERT INTO job_failure_analysis VALUES (7,'exclude-analysis-report');
CREATE TABLE ci_analysis_evaluations (analysis_id INT NULL, reason TEXT,
    FOREIGN KEY (analysis_id) REFERENCES job_failure_analysis(id) ON DELETE SET NULL);
INSERT INTO ci_analysis_evaluations VALUES (7,'keep-review');
CREATE TABLE project_dashboard_config (config_key VARCHAR(80) PRIMARY KEY, config_value TEXT);
INSERT INTO project_dashboard_config VALUES ('github','keep-config'),('pr_pipeline_coverage_lines','exclude-cache');
CREATE TABLE test_runs (id INT PRIMARY KEY, label TEXT);
INSERT INTO test_runs VALUES (1,'keep-run'), (2,'exclude-run');
CREATE TABLE failure_annotations (test_run_id INT, FOREIGN KEY (test_run_id) REFERENCES test_runs(id));
INSERT INTO failure_annotations VALUES (1);
CREATE TABLE daily_pipeline_collection_nodes (id INT PRIMARY KEY, run_id INT, parent_id INT,
    UNIQUE(run_id,id), FOREIGN KEY (run_id,parent_id) REFERENCES daily_pipeline_collection_nodes(run_id,id));
INSERT INTO daily_pipeline_collection_nodes VALUES (9,3,NULL),(10,3,9);
CREATE TABLE daily_pipeline_failures (node_id INT, note TEXT, FOREIGN KEY (node_id) REFERENCES daily_pipeline_collection_nodes(id));
INSERT INTO daily_pipeline_failures VALUES (10,'keep-manual');
CREATE TRIGGER log_trigger BEFORE INSERT ON app_logs FOR EACH ROW SET NEW.message = 'triggered';
SQL
backup() { bash operations/production/backup.sh "$@"; }
mkdir "$DASHBOARD_BACKUP_DIR"
exec 8>"$DASHBOARD_BACKUP_DIR/.deploy.lock"
flock -n 8
backup --core
core=$(backup --check-latest --core --silent)
zstd -dc "$core" > "$tmp/core.sql"
for expected in keep-config keep-run keep-manual keep-review log_trigger 'CREATE TABLE `app_logs`'; do
    grep -Fq "$expected" "$tmp/core.sql"
done
if grep -q 'exclude-' "$tmp/core.sql"; then exit 1; fi
[[ "$(sql <<< 'SELECT analysis_id FROM ci_analysis_evaluations')" = 7 ]]
if backup --check-latest --full; then exit 1; fi
server_uuid=$(sql <<< 'SELECT @@server_uuid')
touch "$DASHBOARD_BACKUP_DIR/.schema-$server_uuid"
if backup --check-latest --core; then exit 1; fi
touch -d '1 week ago' "$DASHBOARD_BACKUP_DIR/.schema-$server_uuid"
backup --core
second=$(backup --check-latest --core --silent)
[[ "$second" != "$core" ]]
touch -d '2 days ago' "$second"
[[ "$(backup --check-latest --core --silent)" = "$core" ]]
touch "$second"
cp "$second" "$tmp/clean"
echo corrupt >> "$second"
[[ "$(backup --check-latest --core --silent)" = "$core" ]]
cp "$tmp/clean" "$second"
backup --full
full=$(backup --check-latest --full --silent)
[[ "$core" != "$full" ]]
[[ "$(backup --check-latest --core --silent)" = "$second" ]]
[[ "$(zstd -dc "$full" | grep -c 'exclude-')" -ge 3 ]]
grep -Eq '^binlog_position=[1-9][0-9]*$' "$full.meta"
[[ ! -e "$core" && ! -e "$core.meta" && -s "$second" && -s "$full" ]]
touch -d '2 days ago' "$second"
if backup --check-latest --core; then exit 1; fi
[[ "$(backup --check-latest --full --silent)" = "$full" ]]
echo 'PASS: verified separate core and full restores'
