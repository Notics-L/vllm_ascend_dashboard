"""Regression tests for production CI migration safety and idempotency."""

from __future__ import annotations

import json
from datetime import datetime

from database.migrations.add_nightly_case_pl import (
    _migrate_sync as migrate_nightly_case_pl_sync,
)
from database.migrations.ci_analysis_evaluations import (
    MIGRATION_VERSION,
)
from database.migrations.ci_analysis_evaluations import (
    _migrate_sync as migrate_ci_evals_sync,
)
from database.migrations.simplify_nightly_test_cases import (
    _derive_hardware,
    _derive_section_and_size,
)
from database.migrations.simplify_nightly_test_cases import (
    _migrate_sync as migrate_nightly_cases_sync,
)
from sqlalchemy import create_engine, text


def test_simplify_nightly_helpers() -> None:
    assert _derive_hardware("Nightly-A3-560T") == "A3-560T"
    assert _derive_hardware("nightly-310P") == "310P"
    assert _derive_hardware("A2") == "A2"
    assert _derive_section_and_size("single-node") == ("single_node", 1)
    assert _derive_section_and_size("multi-node-2") == ("double_node", 2)
    assert _derive_section_and_size("multi-node-4") == ("multi_node", 4)
    assert _derive_section_and_size("multi-node") == ("multi_node", 2)


def test_ci_analysis_evaluations_backfills_once_when_table_precreated() -> None:
    """create_tables_with_latest_schema() pre-creates empty ci_analysis_evaluations;
    the migration must still backfill historical completed analyses once and never
    re-backfill after a user deletes rows.
    """
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                CREATE TABLE migration_history (
                    version VARCHAR(100) PRIMARY KEY
                )
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE job_failure_analysis (
                    id INTEGER PRIMARY KEY,
                    job_id INTEGER NOT NULL,
                    run_id INTEGER NOT NULL,
                    workflow_name VARCHAR(100) NOT NULL,
                    job_name VARCHAR(500) NOT NULL,
                    failure_date TIMESTAMP NOT NULL,
                    analysis_status VARCHAR(20) NOT NULL,
                    problem_category VARCHAR(50),
                    root_cause_summary TEXT,
                    llm_model VARCHAR(100),
                    evidence_ledger TEXT,
                    created_at TIMESTAMP,
                    updated_at TIMESTAMP
                )
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE ci_analysis_evaluations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    analysis_id INTEGER,
                    job_id INTEGER NOT NULL,
                    run_id INTEGER NOT NULL,
                    workflow_name VARCHAR(100) NOT NULL,
                    job_name VARCHAR(500) NOT NULL,
                    case_name VARCHAR(255) NOT NULL,
                    branch VARCHAR(100),
                    hardware VARCHAR(50),
                    job_url VARCHAR(500),
                    failure_date TIMESTAMP NOT NULL,
                    analyzed_at TIMESTAMP NOT NULL,
                    llm_model VARCHAR(100),
                    problem_category VARCHAR(50),
                    secondary_categories TEXT,
                    headline VARCHAR(500),
                    pr_verdict VARCHAR(32),
                    culprit_pr_url VARCHAR(500),
                    candidate_prs TEXT,
                    has_classification INTEGER NOT NULL DEFAULT 0,
                    has_localization INTEGER NOT NULL DEFAULT 0,
                    classification VARCHAR(16),
                    localization VARCHAR(16),
                    reason TEXT,
                    reviewer VARCHAR(255),
                    evaluated_at TIMESTAMP,
                    created_at TIMESTAMP NOT NULL
                )
                """
            )
        )
        now = datetime(2026, 12, 20, 8, 0, 0)
        conn.execute(
            text(
                """
                INSERT INTO job_failure_analysis (
                    id, job_id, run_id, workflow_name, job_name, failure_date,
                    analysis_status, problem_category, root_cause_summary,
                    llm_model, evidence_ledger, created_at, updated_at
                ) VALUES
                (1, 101, 201, 'Nightly-A3', 'E2E (A3, DeepSeek-R1)', :now,
                 'completed', '代码问题', 'broken import', 'gpt-5', :ledger, :now, :now),
                (2, 102, 202, 'Nightly-A3', 'E2E (A3, Qwen3)', :now,
                 'failed', NULL, NULL, 'gpt-5', NULL, :now, :now)
                """
            ),
            {
                "now": now,
                "ledger": json.dumps(
                    {
                        "case_name": "DeepSeek-R1",
                        "branch": "main",
                        "hardware": "A3",
                        "classification": {"category": "代码问题", "headline": "broken import"},
                        "localization": {},
                    },
                    ensure_ascii=False,
                ),
            },
        )

        first = migrate_ci_evals_sync(conn)
        assert first == {"tables_created": 0, "upgraded": 0, "backfilled": 1}

        count_after_first = conn.execute(
            text("SELECT COUNT(*) FROM ci_analysis_evaluations")
        ).scalar_one()
        assert count_after_first == 1

        marker = conn.execute(
            text("SELECT version FROM migration_history WHERE version = :v"),
            {"v": MIGRATION_VERSION},
        ).scalar_one()
        assert marker == MIGRATION_VERSION

        # Simulate user deleting all evaluation rows, then re-running migration.
        conn.execute(text("DELETE FROM ci_analysis_evaluations"))
        second = migrate_ci_evals_sync(conn)
        assert second == {"tables_created": 0, "upgraded": 0, "backfilled": 0}
        count_after_second = conn.execute(
            text("SELECT COUNT(*) FROM ci_analysis_evaluations")
        ).scalar_one()
        assert count_after_second == 0


def test_nightly_recipe_migration_preserves_existing_rows_on_repeat() -> None:
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(text("""
            CREATE TABLE nightly_test_cases (
                id INTEGER PRIMARY KEY, source_branch TEXT, job_name TEXT, hardware TEXT,
                section TEXT, node_size INTEGER, runner_os TEXT,
                CONSTRAINT uq_nightly_test_case_branch_hw_job UNIQUE (source_branch, hardware, job_name)
            )
        """))
        conn.execute(text("CREATE INDEX ix_nightly_test_cases_hardware ON nightly_test_cases (hardware)"))
        conn.execute(text("INSERT INTO nightly_test_cases (job_name) VALUES ('demo')"))
        assert migrate_nightly_cases_sync(conn)["columns_added"] == 1
        query = text("SELECT run_on_recipe FROM nightly_test_cases WHERE job_name = 'demo'")
        assert conn.scalar(query) == 0
        conn.execute(text("UPDATE nightly_test_cases SET run_on_recipe = 1"))
        assert migrate_nightly_cases_sync(conn)["columns_added"] == 0
        assert conn.scalar(query) == 1


def test_add_nightly_case_pl_migration_is_idempotent() -> None:
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                CREATE TABLE model_fo_mappings (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    model_key VARCHAR(255) NOT NULL UNIQUE,
                    model_fo VARCHAR(100) NOT NULL DEFAULT ''
                )
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE nightly_test_cases (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source_branch VARCHAR(100) NOT NULL,
                    job_name VARCHAR(500) NOT NULL,
                    model_fo VARCHAR(100)
                )
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE daily_failure_records (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    job_name VARCHAR(500) NOT NULL,
                    model_fo VARCHAR(100)
                )
                """
            )
        )

        first = migrate_nightly_case_pl_sync(conn)
        assert first == {"columns_added": 3}

        second = migrate_nightly_case_pl_sync(conn)
        assert second == {"columns_added": 0}


def test_resource_dashboard_inventory_alias_handles_view_backed_table() -> None:
    import asyncio
    from types import SimpleNamespace

    from database.migrations.resource_dashboard_inventory_alias import _ensure_column

    executed_sql: list[str] = []
    responses = [
        SimpleNamespace(scalar_one_or_none=lambda: "VIEW"),
        SimpleNamespace(all=lambda: [("collection_db", "kubernetes_cluster_configs")]),
        SimpleNamespace(scalar_one_or_none=lambda: None),
        SimpleNamespace(),
        SimpleNamespace(scalar_one_or_none=lambda: None),
        SimpleNamespace(),
    ]

    class _FakeDB:
        async def execute(self, stmt, _params=None):
            executed_sql.append(str(stmt))
            return responses.pop(0)

    asyncio.run(_ensure_column(_FakeDB()))

    assert any(
        "ALTER TABLE `collection_db`.`kubernetes_cluster_configs` "
        "ADD COLUMN `inventory_cluster_names` VARCHAR(500) NULL" in sql
        for sql in executed_sql
    )
    assert any(
        "CREATE OR REPLACE VIEW `kubernetes_cluster_configs` AS "
        "SELECT * FROM `collection_db`.`kubernetes_cluster_configs`" in sql
        for sql in executed_sql
    )


def test_resource_dashboard_inventory_alias_handles_base_table() -> None:
    import asyncio
    from types import SimpleNamespace

    from database.migrations.resource_dashboard_inventory_alias import _ensure_column

    executed_sql: list[str] = []
    responses = [
        SimpleNamespace(scalar_one_or_none=lambda: "BASE TABLE"),
        SimpleNamespace(scalar_one_or_none=lambda: None),
        SimpleNamespace(),
    ]

    class _FakeDB:
        async def execute(self, stmt, _params=None):
            executed_sql.append(str(stmt))
            return responses.pop(0)

    asyncio.run(_ensure_column(_FakeDB()))

    assert any(
        "ALTER TABLE `kubernetes_cluster_configs` "
        "ADD COLUMN `inventory_cluster_names` VARCHAR(500) NULL" in sql
        for sql in executed_sql
    )
