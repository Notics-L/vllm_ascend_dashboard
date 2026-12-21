#!/usr/bin/env bash
# Sourced by backup.sh. Unknown tables are retained until explicitly reviewed.
# Daily collection trees back the failure workflow; analysis turns can have
# human evaluations. Keep both, as well as model_reports (manual overrides).
SCHEMA_ONLY=(
    app_logs feature_usage_logs user_login_logs
    ci_results ci_jobs ci_npu_job_facts ci_npu_queue_snapshots ci_npu_sync_state
    github_workflow_run_metadata job_log_summaries job_failure_analysis
    resource_node_metrics resource_npu_metrics npu_occupancy_raw_envs npu_occupancy_sync_state
    performance_data pull_requests daily_prs daily_commits daily_issues daily_summaries daily_report_history
    code_metrics_snapshots code_metrics_complexity_details code_metrics_duplication_details
    code_metrics_security_details code_metrics_file_heatmap test_suite_snapshots
    contributor_sync_checkpoints contributor_sync_records contributor_metrics quadrant_snapshots
    upstream_test_snapshots upstream_test_case_results upstream_test_landscape_cache
    collection_tasks collector_heartbeats scheduler_heartbeat scheduler_leader_lease
    image_build_collection_runs action_python_runs
)
CONFIG_FILTER="config_key NOT IN ('e2e_feature_coverage','pr_pipeline_coverage_breadth','pr_pipeline_coverage_lines','coverage_sync_status','pr_pipeline_sync_state')"

core_dump() {
    local db table tables
    local -a ignored=() configs=() annotated=() evaluations=()
    for db in "$@"; do
        tables="$(mysql_root_exec "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db'")" || return 1
        [[ -n "$tables" ]] || return 1
        for table in "${SCHEMA_ONLY[@]}"; do
            ignored+=("--ignore-table=$db.$table")
        done
        if grep -Fxq ci_analysis_evaluations <<< "$tables"; then
            evaluations+=("$db")
        fi
        if grep -Fxq project_dashboard_config <<< "$tables"; then
            ignored+=("--ignore-table=$db.project_dashboard_config")
            configs+=("$db")
        fi
        if grep -Fxq test_runs <<< "$tables"; then
            ignored+=("--ignore-table=$db.test_runs")
            if grep -Fxq failure_annotations <<< "$tables"; then
                annotated+=("$db")
            fi
        fi
    done

    # MySQL 8.0 has no --ignore-table-data. Create ALL tables, then dump the
    # retained rows in one snapshot. Restore triggers only after loading data.
    local -a opts=(--set-gtid-purged=OFF --skip-triggers)
    local -a rows=("${opts[@]}" --no-create-info --no-create-db)
    dump_mysql "${opts[@]}" --no-data --databases "$@" || return 1
    dump_mysql "${rows[@]}" "${ignored[@]}" --databases "$@" || return 1
    # Preserve standalone human reviews, not the large generated reports.
    # Emit ON DELETE SET NULL semantics into the restore stream only: the
    # excluded parent rows were never inserted, so no FK action fires.
    for db in "${evaluations[@]}"; do
        printf 'UPDATE `%s`.`ci_analysis_evaluations` SET analysis_id=NULL WHERE analysis_id IS NOT NULL;\n' "$db"
    done
    # Separate reads for mixed-purpose tables. Check annotation links again
    # in the disposable MySQL before publishing this archive as verified.
    for db in "${configs[@]}"; do
        printf 'USE `%s`;\n' "$db"
        dump_mysql "${rows[@]}" --where="$CONFIG_FILTER" "$db" project_dashboard_config || return 1
    done
    for db in "${annotated[@]}"; do
        printf 'USE `%s`;\n' "$db"
        dump_mysql "${rows[@]}" --where='id IN (SELECT test_run_id FROM failure_annotations)' "$db" test_runs || return 1
    done
    dump_mysql --set-gtid-purged=OFF --no-create-info --no-create-db --no-data \
        --triggers --routines --events --databases "$@"
}
