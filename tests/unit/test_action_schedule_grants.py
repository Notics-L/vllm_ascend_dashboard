"""Exercise the one-time permission split against in-memory role policies."""

import pytest
from database.migrations.action_schedule_grants import _additions, _migrate_sync
from sqlalchemy import create_engine, select, text

from iam.catalog import REQUIRED
from iam.models import CustomRole

READ = "actions.schedule.read"
COMMAND = "actions.command.read"
VIEW = "actions.command.schedule_view"
MANAGE = "actions.command.schedule"
RUN = "actions.command.run"
TRIGGER = "actions.command.trigger"
DELETE = "actions.command.unschedule"
BASE = [READ, COMMAND, VIEW]


@pytest.mark.parametrize(("old", "added"), [
    ([], []),
    ([READ], []),
    ([COMMAND, VIEW, MANAGE, RUN], []),
    ([READ, COMMAND, MANAGE, RUN], []),
    ([READ, VIEW, DELETE], []),
    ([*BASE, MANAGE], ["edit", "groups"]),
    ([*BASE, MANAGE, RUN], ["edit", "groups", "toggle"]),
    ([*BASE, TRIGGER], []),
    ([*BASE, TRIGGER, RUN], ["trigger"]),
    ([*BASE, DELETE], ["delete"]),
    ([*BASE, MANAGE, RUN, "actions.schedule.groups"], []),
])
def test_split_only_maps_complete_grants_in_one_role(old, added):
    mapped = _additions(old)
    assert set(mapped) == {f"actions.schedule.{suffix}" for suffix in added}
    for permission in mapped:
        assert REQUIRED[permission] <= set(old + mapped)


def test_migration_preserves_policies_and_does_not_restore_revoked_grants():
    engine = create_engine("sqlite:///:memory:")
    roles = CustomRole.__table__
    original = [*BASE, MANAGE, RUN, TRIGGER, DELETE, "project.read"]
    policies = {"admin": original, "user": [], "super_admin": original, "operator": [*BASE, DELETE]}
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE migration_history (version VARCHAR(100) PRIMARY KEY)"))
        roles.create(conn)
        conn.execute(roles.insert(), [
            {"code": code, "name": code, "permissions": permissions, "version": 7}
            for code, permissions in policies.items()
        ])
        _migrate_sync(conn)
        rows = {row.code: row for row in conn.execute(select(roles))}
        assert rows.keys() == policies.keys()
        assert set(rows["admin"].permissions) == set(original) | {
            "actions.schedule.edit", "actions.schedule.groups", "actions.schedule.toggle",
            "actions.schedule.trigger", "actions.schedule.delete",
        }
        assert rows["admin"].version == 8
        for code in ("user", "super_admin"):
            assert rows[code].permissions == policies[code]
            assert rows[code].version == 7
        assert set(rows["operator"].permissions) == {*BASE, DELETE, "actions.schedule.delete"}
        assert rows["operator"].version == 8
        conn.execute(roles.update().where(roles.c.code == "operator").values(
            permissions=policies["operator"], version=9,
        ))

    with engine.begin() as conn:
        _migrate_sync(conn)
        operator = conn.execute(select(roles).where(roles.c.code == "operator")).one()
        assert operator.permissions == policies["operator"]
        assert operator.version == 9
