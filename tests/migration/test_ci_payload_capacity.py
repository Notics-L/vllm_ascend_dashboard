"""GitHub's full workflow and job JSON can exceed MySQL TEXT's 65,535 bytes."""

import json
from uuid import uuid4

import pytest
from database.migrations.mysql_schema import _widen_ci_payload
from sqlalchemy import Column, MetaData, Table, select, text
from sqlalchemy.dialects import mysql, sqlite
from tests.mysql_test_db import create_test_engine

from infrastructure.persistence.models import CIJob, CIResult


@pytest.mark.parametrize("model", [CIResult, CIJob])
def test_ci_payload_column_type(model):
    data = model.__table__.c.data
    assert data.type.compile(dialect=mysql.dialect()) == "MEDIUMTEXT"
    assert data.type.compile(dialect=sqlite.dialect()) == "TEXT"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("original", "expected"),
    [(mysql.TEXT, "mediumtext"), (mysql.LONGTEXT, "longtext")],
)
async def test_ci_payload_upgrade_preserves_existing_json_and_capacity(
    original, expected
):
    engine = create_test_engine()
    table = Table(
        f"ci_payload_test_{uuid4().hex}",
        MetaData(),
        Column(
            "data", original(charset="utf8mb4", collation="utf8mb4_bin"), nullable=False
        ),
    )
    old = json.dumps({"id": 1})
    large = json.dumps(
        {"id": 2, "head_commit": {"message": "历史同步" * 7000}}, ensure_ascii=False
    )
    assert len(large) < 65535 < len(large.encode())
    try:
        async with engine.begin() as db:
            await db.run_sync(table.create)
            try:
                await db.execute(table.insert().values(data=old))
                await _widen_ci_payload(db, table.name)
                await db.execute(table.insert().values(data=large))
                await _widen_ci_payload(db, table.name)
                metadata = await db.execute(
                    text("""
                    SELECT DATA_TYPE, IS_NULLABLE, COLLATION_NAME
                    FROM information_schema.columns
                    WHERE table_schema = DATABASE() AND table_name = :table AND column_name = 'data'
                """),
                    {"table": table.name},
                )
                assert metadata.one() == (expected, "NO", "utf8mb4_bin")
                assert set((await db.execute(select(table.c.data))).scalars()) == {
                    old,
                    large,
                }
            finally:
                await db.run_sync(table.drop)
    finally:
        await engine.dispose()
