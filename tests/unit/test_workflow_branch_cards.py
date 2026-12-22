"""Unit tests for Workflow Status branch-aggregation cards and participateAggregation rule toggle."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from api.v1.ci import list_workflow_status_branch_cards
from infrastructure.persistence.models import CIJob, CIResult
from infrastructure.persistence.models.ci_workflow_watch import (
    CIRunInputsCache,
    CIWorkflowWatchConfig,
)
from services.ci_workflow_watch import (
    WorkflowWatchConfigSchema,
    WorkflowWatchRuleSchema,
    get_watch_config,
    save_watch_config,
)


class _AsyncSessionAdapter:
    """Thin async wrapper over an in-memory sync SQLAlchemy Session for unit tests."""

    def __init__(self, session: Session):
        self._session = session

    async def execute(self, stmt, *args, **kwargs):
        return self._session.execute(stmt, *args, **kwargs)

    async def get(self, entity, ident):
        return self._session.get(entity, ident)

    def add(self, obj) -> None:
        self._session.add(obj)

    async def flush(self) -> None:
        self._session.flush()

    async def commit(self) -> None:
        self._session.commit()

    async def refresh(self, obj) -> None:
        self._session.refresh(obj)

    async def delete(self, obj) -> None:
        self._session.delete(obj)

    async def close(self) -> None:
        self._session.close()


def _create_sqlite_session():
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        CIWorkflowWatchConfig.__table__.create(conn, checkfirst=True)
        CIRunInputsCache.__table__.create(conn, checkfirst=True)
        CIResult.__table__.create(conn, checkfirst=True)
        CIJob.__table__.create(conn, checkfirst=True)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    return engine, _AsyncSessionAdapter(factory())


@pytest.mark.asyncio
async def test_participate_aggregation_round_trip_and_default() -> None:
    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-agg-on",
                    workflowFile="schedule_nightly_test_a3.yaml",
                    workflowBranch="main",
                    displayName="Nightly-A3",
                    participateAggregation=True,
                    enabled=True,
                ),
                WorkflowWatchRuleSchema(
                    id="r-agg-default",
                    workflowFile="schedule_nightly_test_a5.yaml",
                    workflowBranch="main",
                    displayName="Nightly-A5",
                    enabled=True,
                ),
            ],
        )
        saved = await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]
        assert [r.participateAggregation for r in saved.rules] == [True, False]

        reloaded = await get_watch_config(db)  # type: ignore[arg-type]
        assert [r.participateAggregation for r in reloaded.rules] == [True, False]
    finally:
        await db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_branch_cards_returns_empty_when_no_rule_participates() -> None:
    engine, db = _create_sqlite_session()
    try:
        cfg = WorkflowWatchConfigSchema(
            defaultRepository="vllm-project/vllm-ascend",
            filterEnabled=True,
            rules=[
                WorkflowWatchRuleSchema(
                    id="r-off",
                    workflowFile="schedule_nightly_test_a3.yaml",
                    workflowBranch="main",
                    participateAggregation=False,
                    enabled=True,
                )
            ],
        )
        await save_watch_config(db, cfg, updated_by="tester")  # type: ignore[arg-type]

        resp = await list_workflow_status_branch_cards(
            db=db,  # type: ignore[arg-type]
            _=SimpleNamespace(username="tester"),  # type: ignore[arg-type]
        )
        assert resp.aggregation_rule_count == 0
        assert resp.cards == []
        assert resp.total_branches == 0
    finally:
        await db.close()
        engine.dispose()

