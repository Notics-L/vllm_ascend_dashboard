"""Split command-schedule grants once, without changing command or user grants."""

from sqlalchemy import JSON, Integer, String, column, select, table
from sqlalchemy.engine import Connection

MIGRATION_VERSION = "20261229_action_schedule_grants"

# Snapshot the dependencies at the split. Never infer access across different
# roles, or let a future permission catalog change the meaning of this migration.
_PREREQUISITES = {"actions.schedule.read", "actions.command.read", "actions.command.schedule_view"}
_SPLIT = {
    "actions.schedule.edit": {"actions.command.schedule"},
    "actions.schedule.groups": {"actions.command.schedule"},
    "actions.schedule.toggle": {"actions.command.schedule", "actions.command.run"},
    "actions.schedule.trigger": {"actions.command.trigger", "actions.command.run"},
    "actions.schedule.delete": {"actions.command.unschedule"},
}


def _additions(permissions: list[str]) -> list[str]:
    if not isinstance(permissions, list) or not all(isinstance(code, str) for code in permissions):
        return []
    granted = set(permissions)
    if not _PREREQUISITES <= granted or not granted.isdisjoint(_SPLIT):
        # A role already edited with the new catalog must keep its explicit choices.
        return []
    return [code for code, required in _SPLIT.items() if required <= granted]


def _migrate_sync(conn: Connection) -> None:
    # Claim the version in the same DML transaction as the role changes. A
    # retry after a rollback can run; a later deploy cannot undo revocations.
    history = table("migration_history", column("version", String))
    marker = history.insert().values(version=MIGRATION_VERSION)
    marker = marker.prefix_with("IGNORE", dialect="mysql").prefix_with("OR IGNORE", dialect="sqlite")
    if conn.execute(marker).rowcount != 1:
        return

    # Only stored policies participate. No join to users (which can be a view),
    # no creation of default policies or changes to the separate Actions grants.
    roles = table(
        "iam_roles", column("id", Integer), column("code", String),
        column("permissions", JSON), column("version", Integer),
    )
    rows = conn.execute(select(roles).where(roles.c.code != "super_admin").with_for_update()).all()
    for role in rows:
        added = _additions(role.permissions)
        if added:
            conn.execute(roles.update().where(roles.c.id == role.id).values(
                permissions=sorted([*role.permissions, *added]), version=role.version + 1,
            ))


async def run() -> None:
    from infrastructure.db.base import engine

    async with engine.begin() as conn:
        await conn.run_sync(_migrate_sync)
