"""Create storage for command (function) schedules and their branch groups."""
from sqlalchemy import inspect, text

from infrastructure.db.base import engine
from workflow_actions.function_models import ActionFunctionSchedule, ActionFunctionScheduleGroup


def _create_table(sync_connection, table) -> None:
    table.create(sync_connection, checkfirst=True)


def _ensure_command_schedule_origin(connection) -> None:
    columns = inspect(connection).get_columns("action_python_runs")
    if not any(column["name"] == "command_schedule_id" for column in columns):
        connection.execute(text("ALTER TABLE action_python_runs ADD COLUMN command_schedule_id INT NULL"))


async def run() -> None:
    async with engine.begin() as conn:
        await conn.run_sync(_ensure_command_schedule_origin)
        for table in (ActionFunctionScheduleGroup.__table__, ActionFunctionSchedule.__table__):
            await conn.run_sync(_create_table, table)
        columns = await conn.run_sync(
            lambda c: {col["name"] for col in inspect(c).get_columns("action_python_schedules")}
        )
        if "group_name" not in columns:
            await conn.execute(text("ALTER TABLE action_python_schedules ADD COLUMN group_name VARCHAR(100) NULL"))
        indexes = await conn.run_sync(lambda c: inspect(c).get_indexes("action_python_schedules"))
        if not any(idx["column_names"] == ["group_name"] for idx in indexes):
            await conn.execute(text(
                "CREATE INDEX ix_action_python_schedules_group_name ON action_python_schedules (group_name)"
            ))
