"""Canonical database migration command for the dashboard.

This command is safe to repeat: it creates missing current-schema tables and
then applies the explicit MySQL compatibility and task-queue migrations. It
never creates, resets, or deletes application users.
"""
from __future__ import annotations

import asyncio
import logging
import sys
from pathlib import Path

from sqlalchemy import text

repository_root = Path(__file__).resolve().parents[2]
# Source checkouts keep application code under ``backend/``; the production
# image copies it directly to ``/app``. Database code keeps the same package
# path in both layouts so the migration entrypoint is deterministic.
application_root = repository_root / "backend"
if not application_root.is_dir():
    application_root = repository_root
sys.path.insert(0, str(application_root))

from database.bootstrap import create_tables_with_latest_schema
from database.migrations.ci_npu_facts import run as migrate_ci_npu_facts
from database.migrations.ci_npu_queue_snapshot_physical_running import (
    run as migrate_ci_npu_queue_snapshot_physical_running,
)
from database.migrations.ci_npu_queue_snapshots import run as migrate_ci_npu_queue_snapshots
from database.migrations.ci_workflow_watch_config import run as migrate_ci_workflow_watch_config
from database.migrations.add_daily_failure_is_ci_issue import (
    run as migrate_add_daily_failure_is_ci_issue,
)
from database.migrations.ci_soft_delete import run as migrate_ci_soft_delete
from database.migrations.add_nightly_case_pl import (
    run as migrate_add_nightly_case_pl,
)
from database.migrations.ci_analysis_evaluations import (
    run as migrate_ci_analysis_evaluations,
)
from database.migrations.widen_job_failure_analysis_problem_category import (
    run as migrate_widen_job_failure_analysis_problem_category,
)
from database.migrations.simplify_nightly_test_cases import run as migrate_simplify_nightly_test_cases
from database.migrations.daily_pipeline_case_counts import run as migrate_daily_case_counts
from database.migrations.daily_pipeline_case_recommendation import run as migrate_daily_case_recommendation
from database.migrations.daily_pipeline_collection import run as migrate_daily_collection
from database.migrations.daily_pipeline_config import run as migrate_daily_pipeline_config
from database.migrations.daily_pipeline_manual_processing import (
    run as migrate_daily_manual_processing,
)
from database.migrations.daily_pipeline_scheduled_tasks import (
    run as migrate_daily_pipeline_schedules,
)
from database.migrations.daily_pipeline_tracking import run as migrate_daily_tracking
from database.migrations.daily_pipeline_retryable_nodes import run as migrate_daily_retryable_nodes
from database.migrations.daily_pipeline_merged_pr import run as migrate_daily_merged_pr
from database.migrations.daily_pipeline_notifications import run as migrate_daily_notifications
from database.migrations.daily_pipeline_issue_reopen import run as migrate_daily_issue_reopen
from database.migrations.daily_pipeline_trigger_history import run as migrate_daily_trigger_history
from database.migrations.github_operations import run as migrate_github_operations
from database.migrations.github_workflow_run_metadata import (
    run as migrate_github_workflow_run_metadata,
)
from database.migrations.image_build_collection import run as migrate_image_build_collection
from database.migrations.image_build_config import run as migrate_image_build_config
from database.migrations.image_build_monitor import run as migrate_image_build_monitor
from database.migrations.image_build_analysis_run_token import (
    run as migrate_image_build_analysis_run_token,
)
from database.migrations.image_build_monitor_lineage import (
    run as migrate_image_build_monitor_lineage,
)
from database.migrations.image_build_monitor_registry import (
    run as migrate_image_build_monitor_registry,
)
from database.migrations.image_build_monitor_retry import (
    run as migrate_image_build_monitor_retry,
)
from database.migrations.image_build_run_analysis import (
    run as migrate_image_build_run_analysis,
)
from database.migrations.image_build_repository import run as migrate_image_build_repository
from database.migrations.image_build_scheduled_tasks import run as migrate_image_build_schedules
from database.migrations.image_build_source_ref_mode import run as migrate_image_build_source_ref_mode
from database.migrations.image_build_trigger_record_details import (
    run as migrate_image_build_trigger_record_details,
)
from database.migrations.image_build_trigger_records import run as migrate_image_build_trigger_records
from database.migrations.image_build_trigger_tasks import run as migrate_image_build_trigger_tasks
from database.migrations.image_build_workflows import run as migrate_image_build_workflows
from database.migrations.upstream_test import run as migrate_upstream_test
from database.migrations.model_fo_mapping_seed import run as migrate_model_fo_mapping_seed
from database.migrations.mysql_schema import migrate as migrate_mysql_schema
from database.migrations.notifications import run as migrate_notifications
from database.migrations.user_avatars import run as migrate_user_avatars
from database.migrations.user_feedbacks import run as migrate_user_feedbacks
from database.migrations.user_oauth_accounts import run as migrate_user_oauth_accounts
from database.migrations.users_email_optional import run as migrate_users_email_optional
from database.migrations.npu_occupancy import run as migrate_npu_occupancy
from database.migrations.npu_occupancy_current_snapshot import (
    run as migrate_npu_occupancy_current_snapshot,
)
from database.migrations.npu_occupancy_pod_lookup import run as migrate_npu_occupancy_pod_lookup
from database.migrations.process_runtime import run as migrate_process_runtime
from database.migrations.resource_metrics_query_indexes import (
    run as migrate_resource_metrics_query_indexes,
)
from database.migrations.resource_dashboard_inventory_alias import (
    run as migrate_resource_dashboard_inventory_alias,
)
from database.migrations.resource_pod_timeline import run as migrate_resource_pod_timeline
from database.migrations.runner_health_snapshots import run as migrate_runner_health_snapshots
from database.migrations.runner_collection_snapshots import run as migrate_runner_collection_snapshots
from database.migrations.service_permissions import run as migrate_service_permissions
from database.migrations.task_queue import run as migrate_phase_a
from database.migrations.contributor_board import run as migrate_contributor_board
from database.migrations.contributor_board_enhancements import run as migrate_contributor_board_enhancements
from database.migrations.contributor_board_settings import run as migrate_contributor_board_settings
from database.migrations.contributor_metrics_add_commit_count import run as migrate_commit_count
from database.migrations.contributor_metrics_pr_efficiency import run as migrate_pr_efficiency
from database.migrations.contributor_board_repo_name import run as migrate_contributor_board_repo_name
from database.migrations.contributor_sync_checkpoint import run as migrate_contributor_sync_checkpoint
from database.migrations.contributor_sync_checkpoint_kind import run as migrate_contributor_sync_checkpoint_kind
from database.migrations.contributor_board_activity_sync_health import (
    run as migrate_contributor_board_activity_sync_health,
)
from database.migrations.contributor_board_review_events import (
    run as migrate_contributor_board_review_events,
)
from database.migrations.contributor_sync_cursor_timestamps import (
    run as migrate_contributor_sync_cursor_timestamps,
)
from database.migrations.contributor_sync_records import run as migrate_contributor_sync_records
from database.migrations.image_build_plans_reasoning import run as migrate_image_build_plans_reasoning
from database.migrations.image_build_plans_files_changed import run as migrate_image_build_plans_files_changed
from database.migrations.test_board_data import run as migrate_test_board_data
from database.migrations.contributor_scoring_version import run as migrate_contributor_scoring_version
from database.migrations.contributor_ai_report import run as migrate_contributor_ai_report
from database.migrations.contributor_ai_report_quality import run as migrate_contributor_ai_report_quality
from database.migrations.contributor_board_refactor import run as migrate_contributor_board_refactor
from database.migrations.release_analysis_task_columns import run as migrate_release_analysis_task_columns
from database.migrations.release_build_run_attempt import run as migrate_release_build_run_attempt
from database.migrations.release_build_groups_columns import run as migrate_release_build_groups_columns
from database.migrations.release_third_party_repository_url import run as migrate_release_third_party_repository_url
from database.migrations.release_metric_fields import run as migrate_release_metric_fields
from database.migrations.release_third_party_unique_version import (
    run as migrate_release_third_party_unique_version,
)
from database.migrations.release_third_party_source_metadata import (
    run as migrate_release_third_party_source_metadata,
)
from database.migrations.release_third_party_dependency_tree import (
    run as migrate_release_third_party_dependency_tree,
)
from database.migrations.release_dependency_edges import (
    run as migrate_release_dependency_edges,
)
from database.migrations.release_dependency_fallbacks import (
    run as migrate_release_dependency_fallbacks,
)
from database.migrations.release_package_download_history import (
    run as migrate_release_package_download_history,
)
from database.migrations.release_snapshot_phase_model import (
    run as migrate_release_snapshot_phase_model,
)
from database.migrations.release_attribution_findings import (
    run as migrate_release_attribution_findings,
)
from database.migrations.release_compat_rules import (
    run as migrate_release_compat_rules,
)
from database.migrations.release_gate_configs import (
    run as migrate_release_gate_configs,
)
from database.migrations.release_gate_block_types import (
    run as migrate_release_gate_block_types,
)
from database.migrations.release_preflight_results import (
    run as migrate_release_preflight_results,
)
from database.migrations.release_llm_analyses import (
    run as migrate_release_llm_analyses,
)
from database.migrations.release_multi_repo_scope import (
    run as migrate_release_multi_repo_scope,
)
from database.migrations.release_rule_candidates import (
    run as migrate_release_rule_candidates,
)
from database.migrations.release_runtime_signals import (
    run as migrate_release_runtime_signals,
)
from database.migrations.failure_analysis_quality import run as migrate_failure_analysis_quality
from database.migrations.action_python_functions import run as migrate_python_functions
from database.migrations.action_python_schedules import run as migrate_python_schedules
from database.migrations.action_schedule_grants import run as migrate_action_schedule_grants
from database.migrations.workflow_actions import run as migrate_workflow_actions
from database.migrations.workflow_action_schedules import run as migrate_workflow_action_schedules
from infrastructure.db.base import SessionLocal, engine

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
logger = logging.getLogger("database_migration")


async def _user_count() -> int:
    async with SessionLocal() as db:
        return int((await db.execute(text("SELECT COUNT(*) FROM users"))).scalar_one())


async def migrate() -> None:
    if engine.dialect.name != "mysql":
        raise RuntimeError(f"Production migration requires MySQL, got {engine.dialect.name}")

    # Rename existing GitHub audit history before metadata can create a new table.
    await migrate_github_operations()
    await create_tables_with_latest_schema()
    users_before = await _user_count()
    # phase_a creates migration_history first, so it must run before other migrations
    await migrate_phase_a()
    await migrate_daily_pipeline_schedules()
    await migrate_daily_pipeline_config()
    await migrate_daily_trigger_history()
    await migrate_daily_collection()
    await migrate_daily_case_counts()
    await migrate_daily_case_recommendation()
    await migrate_daily_tracking()
    await migrate_daily_merged_pr()
    await migrate_daily_manual_processing()
    await migrate_daily_notifications()
    await migrate_daily_issue_reopen()
    await migrate_daily_retryable_nodes()
    await migrate_mysql_schema()
    await migrate_process_runtime()
    await migrate_simplify_nightly_test_cases()
    await migrate_add_daily_failure_is_ci_issue()
    await migrate_add_nightly_case_pl()
    model_fo_result = await migrate_model_fo_mapping_seed()
    permission_result = await migrate_service_permissions()
    await migrate_npu_occupancy()
    await migrate_npu_occupancy_current_snapshot()
    await migrate_npu_occupancy_pod_lookup()
    await migrate_github_workflow_run_metadata()
    await migrate_resource_metrics_query_indexes()
    await migrate_resource_pod_timeline()
    await migrate_resource_dashboard_inventory_alias()
    await migrate_runner_health_snapshots()
    await migrate_runner_collection_snapshots()
    await migrate_ci_npu_facts()
    await migrate_ci_npu_queue_snapshots()
    await migrate_ci_npu_queue_snapshot_physical_running()
    test_board_result = await migrate_test_board_data()
    contributor_board_result = await migrate_contributor_board()
    contributor_board_enhancements_result = await migrate_contributor_board_enhancements()
    contributor_board_settings_result = await migrate_contributor_board_settings()
    commit_count_result = await migrate_commit_count()
    pr_efficiency_result = await migrate_pr_efficiency()
    contributor_board_repo_name_result = await migrate_contributor_board_repo_name()
    contributor_sync_checkpoint_result = await migrate_contributor_sync_checkpoint()
    contributor_sync_checkpoint_kind_result = await migrate_contributor_sync_checkpoint_kind()
    contributor_sync_records_result = await migrate_contributor_sync_records()
    build_plan_reasoning_result = await migrate_image_build_plans_reasoning()
    build_plan_files_changed_result = await migrate_image_build_plans_files_changed()
    scoring_version_result = await migrate_contributor_scoring_version()
    ai_report_result = await migrate_contributor_ai_report()
    await migrate_contributor_ai_report_quality()
    contributor_refactor_result = await migrate_contributor_board_refactor()
    await migrate_contributor_board_activity_sync_health()
    await migrate_contributor_board_review_events()
    await migrate_contributor_sync_cursor_timestamps()
    release_task_result = await migrate_release_analysis_task_columns()
    await migrate_release_build_run_attempt()
    release_groups_result = await migrate_release_build_groups_columns()
    release_tp_url_result = await migrate_release_third_party_repository_url()
    await migrate_release_metric_fields()
    release_tp_unique_result = await migrate_release_third_party_unique_version()
    await migrate_release_third_party_source_metadata()
    await migrate_release_third_party_dependency_tree()
    await migrate_release_dependency_edges()
    await migrate_release_dependency_fallbacks()
    await migrate_release_package_download_history()
    await migrate_release_snapshot_phase_model()
    await migrate_release_multi_repo_scope()
    await migrate_release_compat_rules()
    await migrate_release_preflight_results()
    await migrate_release_gate_configs()
    await migrate_release_gate_block_types()
    await migrate_release_attribution_findings()
    await migrate_release_runtime_signals()
    await migrate_release_rule_candidates()
    await migrate_release_llm_analyses()
    await migrate_failure_analysis_quality()
    image_build_monitor_result = await migrate_image_build_monitor()
    await migrate_image_build_analysis_run_token()
    await migrate_image_build_monitor_lineage()
    await migrate_image_build_monitor_registry()
    await migrate_image_build_monitor_retry()
    await migrate_image_build_run_analysis()
    await migrate_image_build_workflows()
    await migrate_image_build_schedules()
    await migrate_image_build_trigger_tasks()
    await migrate_image_build_source_ref_mode()
    await migrate_image_build_trigger_records()
    await migrate_image_build_trigger_record_details()
    await migrate_image_build_collection()
    await migrate_image_build_config()
    await migrate_image_build_repository()
    upstream_test_result = await migrate_upstream_test()
    await migrate_workflow_actions()
    await migrate_workflow_action_schedules()
    await migrate_python_functions()
    await migrate_python_schedules()
    await migrate_action_schedule_grants()
    await migrate_ci_workflow_watch_config()
    await migrate_ci_soft_delete()
    await migrate_ci_analysis_evaluations()
    await migrate_widen_job_failure_analysis_problem_category()
    notifications_result = await migrate_notifications()
    await migrate_user_oauth_accounts()
    await migrate_user_avatars()
    await migrate_user_feedbacks()
    await migrate_users_email_optional()
    users_after = await _user_count()
    if users_after != users_before:
        raise RuntimeError(
            f"User count changed during migration: {users_before} -> {users_after}"
        )
    logger.info(
        "Migration completed; users=%d model_fo=%s permissions=%s test_board=%s contributor_board=%s enhancements=%s settings=%s commit_count=%s pr_efficiency=%s repo_name=%s sync_checkpoint=%s sync_checkpoint_kind=%s sync_records=%s build_plan_reasoning=%s build_plan_files_changed=%s scoring_version=%s ai_report=%s contributor_refactor=%s release_task=%s release_groups=%s release_tp_url=%s release_tp_unique=%s image_build_monitor=%s upstream_test=%s notifications=%s",
        users_after,
        model_fo_result,
        permission_result,
        test_board_result,
        contributor_board_result,
        contributor_board_enhancements_result,
        contributor_board_settings_result,
        commit_count_result,
        pr_efficiency_result,
        contributor_board_repo_name_result,
        contributor_sync_checkpoint_result,
        contributor_sync_checkpoint_kind_result,
        contributor_sync_records_result,
        build_plan_reasoning_result,
        build_plan_files_changed_result,
        scoring_version_result,
        ai_report_result,
        contributor_refactor_result,
        release_task_result,
        release_groups_result,
        release_tp_url_result,
        release_tp_unique_result,
        image_build_monitor_result,
        upstream_test_result,
        notifications_result,
    )


async def main() -> None:
    try:
        await migrate()
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
