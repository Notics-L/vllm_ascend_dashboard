from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_backup_script_is_mysql_and_restore_verified():
    script = (ROOT / "operations" / "production" / "backup.sh").read_text(encoding="utf-8")
    assert "mysqldump" in script
    assert "--single-transaction" in script
    assert "--verify-restore" in script
    assert "restore_verified=" in script
    assert "sqlite" not in script.lower()
    assert script.index('ENV_FILE="${DASHBOARD_ENV_FILE') < script.index('source "$ENV_FILE"')


def test_deploy_script_enforces_backup_migration_health_and_login_order():
    script = (ROOT / "operations" / "production" / "deploy.sh").read_text(encoding="utf-8")
    checkpoints = [
        'step "1/9 Backup and restore verification"',
        'step "5/9 Run explicit MySQL migration"',
        'step "7/9 Health checks"',
        'step "8/9 Login and database preservation"',
    ]
    positions = [script.index(checkpoint) for checkpoint in checkpoints]
    assert positions == sorted(positions)
    assert "DEPLOY_ADMIN_USERNAME" in script
    assert "DEPLOY_ADMIN_PASSWORD" in script
    assert "SET @@GLOBAL.GTID_PURGED" in script
    assert "stream_backup_without_gtid" in script
    assert "--recover-failed-migration" in script
    assert "DASHBOARD_CONFIRM_RECOVER_FAILED_MIGRATION" in script
    assert "migration failed; database was not restored automatically" in script
    assert "systemctl" not in script
    assert "sqlite" not in script.lower()


def test_failed_migration_recovery_is_explicit_and_uses_only_verified_backups():
    script = (ROOT / "operations" / "production" / "deploy.sh").read_text(encoding="utf-8")

    assert "latest_verified_backup" in script
    assert 'bash "$SCRIPT_DIR/backup.sh" --check-latest' in script
    assert "restore_verified=true" in script
    assert "stop_database_writers" in script
    assert "wait_for_schema_lock_drain" in script
    assert "terminate_owned_schema_lock_holders" in script
    assert "leaving non-dashboard schema-lock holder untouched" in script
    assert "stream_backup_without_gtid \"$backup_file\"" in script


def test_application_startup_does_not_alter_existing_schema():
    main_source = (ROOT / "backend" / "api" / "main.py").read_text(encoding="utf-8")
    assert "ALTER TABLE" not in main_source
    assert "_migrate_test_case_columns" not in main_source


def test_release_only_checks_existing_snapshots_and_recovery_never_selects_core():
    production = ROOT / "operations" / "production"
    deploy = (production / "deploy.sh").read_text(encoding="utf-8")
    invocations = [line for line in deploy.splitlines() if 'bash "$SCRIPT_DIR/backup.sh"' in line]
    assert invocations and all("--check-latest" in line for line in invocations)
    assert "--check-latest --full" in deploy.split("latest_verified_backup() {")[1].split("\n}")[0]
    restore = deploy.split("restore_database() {")[1].split("\n}")[0]
    assert restore.index("scope=full") < restore.index("DROP DATABASE")
    cron = (production / "install-backup-cron.sh").read_text(encoding="utf-8")
    assert 'FREQUENCY="--daily"' in cron.split("while ")[0]
    assert "0 2 * * * $BACKUP_SCRIPT --core" in cron


def test_production_uses_one_explicit_migration_command():
    production_entrypoint = (ROOT / "operations" / "production" / "migrate.sh").read_text(encoding="utf-8")
    migration = (ROOT / "database" / "migrations" / "migrate.py").read_text(encoding="utf-8")
    initializer = (ROOT / "database" / "bootstrap.py").read_text(encoding="utf-8")

    assert "database/migrations/migrate.py" in production_entrypoint
    assert "scripts/init_db.py" not in production_entrypoint
    assert "migrate_mysql_schema" in migration
    assert "migrate_service_permissions" in migration
    assert "migrate_phase_a" in migration
    assert "forbidden in production" in initializer


def test_production_compose_uses_immutable_images_and_service_discovery():
    compose = (ROOT / "deploy" / "compose" / "production" / "compose.yml").read_text(encoding="utf-8")
    deploy = (ROOT / "operations" / "production" / "deploy.sh").read_text(encoding="utf-8")
    backup = (ROOT / "operations" / "production" / "backup.sh").read_text(encoding="utf-8")

    assert "container_name:" not in compose
    assert "build:" not in compose
    assert "main-latest" not in compose
    assert "DASHBOARD_BACKEND_IMAGE" in compose
    assert "DASHBOARD_FRONTEND_IMAGE" in compose
    assert "DASHBOARD_LITELLM_IMAGE" in compose
    assert "compose pull backend frontend litellm" in deploy
    assert "compose build" not in deploy
    assert "DASHBOARD_MYSQL_CONTAINER" not in backup
    assert "docker exec" not in backup


def test_collector_purge_permissions_are_table_scoped():
    from database.migrations.service_permissions import COLLECTOR_DELETE_TABLES

    assert set(COLLECTOR_DELETE_TABLES) == {
        "ci_results",
        "ci_jobs",
        "job_failure_analysis",
        "daily_failure_records",
        "nightly_test_cases",
        "ci_run_inputs_cache",
        "main2main_bugfix_closure_checks",
    }


def test_schema_altering_migrations_precede_orm_seed_migrations():
    migration = (ROOT / "database" / "migrations" / "migrate.py").read_text(encoding="utf-8")

    assert migration.index("await migrate_simplify_nightly_test_cases()") < migration.index(
        "await migrate_model_fo_mapping_seed()"
    )
    assert migration.index("await migrate_add_daily_failure_is_ci_issue()") < migration.index(
        "await migrate_model_fo_mapping_seed()"
    )
    assert migration.index("await migrate_release_multi_repo_scope()") < migration.index(
        "await migrate_release_compat_rules()"
    )
    assert migration.index("await migrate_release_multi_repo_scope()") < migration.index(
        "await migrate_release_gate_configs()"
    )


def test_backend_dockerfile_copies_all_runtime_backend_packages():
    dockerfile = (ROOT / "backend" / "api" / "Dockerfile").read_text(encoding="utf-8")
    required_packages = (
        "api",
        "collector",
        "failure_analysis",
        "infrastructure",
        "reporting",
        "scheduler",
        "services",
        "tooling",
    )
    for pkg in required_packages:
        assert f"COPY backend/{pkg}/ ./{pkg}/" in dockerfile, (
            f"backend/api/Dockerfile must copy backend/{pkg}/"
        )


def test_ci_publishes_versioned_images_with_supply_chain_metadata():
    workflow = (ROOT / ".github" / "workflows" / "build-and-push.yml").read_text(
        encoding="utf-8"
    )

    assert "pull_request:" in workflow
    assert "github.event_name != 'pull_request'" in workflow
    assert ":latest" not in workflow
    assert "provenance: mode=max" in workflow
    assert "sbom: true" in workflow
    assert "outputs.digest" in workflow
    assert "uv run --no-sync pytest -q" in workflow
    assert "uv run --no-sync pip-audit --strict" in workflow
    assert "pnpm audit --prod --audit-level=high" in workflow
    assert "skip_quality:" in workflow
    assert "if: github.event_name == 'pull_request'" in workflow
