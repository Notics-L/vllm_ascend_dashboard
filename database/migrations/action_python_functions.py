"""Create storage for Python function definitions and invocations."""
from sqlalchemy import inspect, text

from infrastructure.db.base import engine
from workflow_actions.function_models import FunctionRun, PythonFunction


async def run() -> None:
    async with engine.begin() as conn:
        for table in (PythonFunction.__table__, FunctionRun.__table__):
            await conn.run_sync(lambda sync: table.create(sync, checkfirst=True))
        columns = await conn.run_sync(lambda c: {col["name"] for col in inspect(c).get_columns("action_python_functions")})
        if "enabled" not in columns:
            await conn.execute(text("ALTER TABLE action_python_functions ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT TRUE"))
        if "cron" not in columns:
            await conn.execute(text("ALTER TABLE action_python_functions ADD COLUMN cron VARCHAR(100) NULL"))
        if "next_run_at" not in columns:
            await conn.execute(text("ALTER TABLE action_python_functions ADD COLUMN next_run_at DATETIME NULL"))
        indexes = await conn.run_sync(lambda c: inspect(c).get_indexes("action_python_functions"))
        if not any(idx["column_names"] == ["next_run_at"] for idx in indexes):
            await conn.execute(text("CREATE INDEX ix_action_python_functions_next_run_at ON action_python_functions (next_run_at)"))
        await conn.execute(text(
            "INSERT IGNORE INTO migration_history (version) VALUES ('20261208_action_python_functions')"
        ))
