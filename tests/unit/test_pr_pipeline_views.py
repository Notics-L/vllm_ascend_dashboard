"""Exercise PR queries against real SQL with isolated, fictional history."""

import os
import secrets
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

os.environ.setdefault("JWT_SECRET", secrets.token_hex(32))

from infrastructure.persistence.models import PullRequest
from pr_pipeline.pr_pipeline_service import PRPipelineService


@pytest.fixture
def pipeline():
    engine = create_engine("sqlite://")
    PullRequest.__table__.create(engine)
    today = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)

    def pr(number, created, stage, *, draft=False, finished=None, repo="sample"):
        state = stage if stage in {"merged", "closed"} else "open"
        end = today - timedelta(days=finished) if finished is not None else None
        return PullRequest(
            pr_number=number, owner="demo", repo=repo, title=f"Change {number}", author="author",
            base_branch="other" if repo != "sample" else ("main" if number % 2 == 0 else "release/1"),
            created_at=today - timedelta(days=created), updated_at=today, state=state,
            is_draft=draft, pipeline_stage=stage, closed_at=end, merged_at=end if state == "merged" else None,
        )

    with Session(engine) as session:
        session.add_all([
            pr(1, 12, "merged", finished=2),  # Old PR merged in the window.
            pr(2, 3, "merged", finished=1),   # GitHub also sets closed_at on merge.
            pr(3, 3, "closed", finished=2),
            pr(4, 3, "submitted"),
            pr(5, 2, None),
            pr(6, 1, "ci_failed", draft=True),
            pr(7, 1, "ci_failed", repo="other"),
            pr(8, 1, "ci_passed"),
            pr(9, 12, "closed", finished=8),
        ])
        session.commit()
        service = PRPipelineService()
        service._get_npu_stats = AsyncMock(return_value={})
        yield service, SimpleNamespace(execute=AsyncMock(side_effect=session.execute))
    engine.dispose()


@pytest.mark.asyncio
async def test_open_inventory_and_created_events_have_different_populations(pipeline):
    service, db = pipeline
    overview = await service.get_overview(db, "demo", "sample", days=7)
    assert (overview.open_count, overview.draft_count) == (4, 1)
    assert (overview.merged_count, overview.closed_count) == (2, 2)
    assert (overview.recent_opened_count, overview.recent_merged_count) == (6, 2)
    assert overview.pipeline_stage_distribution.submitted == 2
    drilldown = await service.get_list(db, "demo", "sample", state="open", pipeline_stage="submitted")
    assert [pr.pr_number for pr in drilldown.items] == [5, 4]


@pytest.mark.asyncio
async def test_duration_samples_use_the_creation_window_and_true_median(pipeline):
    service, db = pipeline
    metrics = await service.get_metrics(db, "demo", "sample", days=7)
    assert metrics.total_cycle_hours.count == 1  # PR 1 was created before the window.
    assert metrics.total_cycle_hours.p50 == 48
    assert metrics.merge_hours == metrics.total_cycle_hours
    assert metrics.survival_distribution[2]["cumulative_percent"] == 100

    start = datetime.now(UTC)
    db.execute.return_value = SimpleNamespace(all=lambda: [
        (i, start + timedelta(hours=i), start) for i in range(1, 11)
    ])
    db.execute.side_effect = None
    sample = await service._percentile(db, [], "merged_at", "created_at")
    assert (sample.p50, sample.p90) == (5.5, 9.0)


@pytest.mark.asyncio
async def test_kanban_filters_and_per_stage_limit_before_loading_jobs(pipeline):
    service, db = pipeline
    board = await service.get_kanban(db, "demo", "sample", limit_per_stage=1)
    assert [pr.pr_number for pr in board.submitted] == [5]
    assert [pr.pr_number for pr in board.ci_passed] == [8]
    assert not board.ci_failed and not board.merged and not board.closed
    assert {pr.pr_number for pr in service._get_npu_stats.await_args.args[1]} == {5, 8}
    all_states = await service.get_kanban(db, "demo", "sample", state="all", include_draft=True)
    assert [pr.pr_number for pr in all_states.ci_failed] == [6]
    assert len(all_states.merged) == len(all_states.closed) == len(all_states.submitted) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("days", [3, 365])
async def test_trends_count_prior_open_prs_and_disjoint_outcomes_in_four_queries(pipeline, days):
    service, db = pipeline
    series = await service.get_trends(db, "demo", "sample", days=days)
    assert db.execute.await_count == 4
    assert len(series.trends) == days
    assert [(p.opened, p.merged, p.closed, p.open_total) for p in series.trends[-3:]] == [
        (3, 0, 0, 4), (1, 1, 1, 3), (2, 1, 0, 4),
    ]


@pytest.mark.asyncio
async def test_all_views_use_the_same_target_branches_and_creation_days(pipeline):
    unfiltered, db = pipeline
    assert await unfiltered.get_branches(db, "demo", "sample") == ["main", "release/1"]
    today = datetime.now(UTC).date()
    dates = {"start_date": today - timedelta(days=3), "end_date": today - timedelta(days=2)}
    service = PRPipelineService(["main"], **dates)
    service._get_npu_stats = AsyncMock(return_value={})
    overview = await service.get_overview(db, "demo", "sample")
    assert (overview.open_count, overview.draft_count, overview.merged_count, overview.closed_count) == (1, 0, 1, 0)
    assert overview.pipeline_stage_distribution.submitted == 1
    items = await service.get_list(db, "demo", "sample")
    assert {pr.pr_number for pr in items.items} == {2, 4}
    assert items.total == overview.recent_opened_count == 2
    board = await service.get_kanban(db, "demo", "sample")
    assert [pr.pr_number for pr in board.submitted] == [4]
    assert not board.ci_passed
    metrics = await service.get_metrics(db, "demo", "sample")
    assert metrics.total_cycle_hours.count == overview.recent_merged_count == 1
    assert [pr["pr_number"] for pr in metrics.slowest_prs] == [2]
    authors = await service.get_contributors(db, "demo", "sample", type="author")
    assert authors.items[0].pr_count == items.total
    assert authors.items[0].merged_count == overview.merged_count
    trends = await service.get_trends(db, "demo", "sample")
    assert [(p.opened, p.merged, p.closed) for p in trends.trends] == [(2, 1, 0), (0, 0, 0)]
    both = PRPipelineService(["main", "release/1", "main"], **dates)
    assert (await both.get_overview(db, "demo", "sample")).recent_opened_count == 4
    assert (await unfiltered.get_overview(db, "demo", "sample")).open_count == 4


@pytest.mark.asyncio
async def test_beijing_day_edges_and_all_time_include_older_prs(pipeline):
    _, db = pipeline
    midnight = datetime(2024, 12, 28, 16, tzinfo=UTC)
    for number, offset in enumerate([-1, 0, 86399, 86400], start=10):
        await db.execute(PullRequest.__table__.insert().values(
            pr_number=number, owner="demo", repo="sample", title="Test", author="author",
            state="open", base_branch="edge", created_at=midnight + timedelta(seconds=offset),
        ))
    day = date(2024, 12, 29)
    service = PRPipelineService(["edge"], start_date=day, end_date=day)
    service._get_npu_stats = AsyncMock(return_value={})
    page = await service.get_list(db, "demo", "sample")
    assert {pr.pr_number for pr in page.items} == {11, 12}
    trends = await service.get_trends(db, "demo", "sample")
    assert [(p.date, p.opened) for p in trends.trends] == [("2024-12-29", 2)]
    all_time = PRPipelineService(["edge"], all_time=True)
    overview = await all_time.get_overview(db, "demo", "sample")
    assert overview.open_count == overview.recent_opened_count == 4
    assert (await all_time.get_contributors(db, "demo", "sample", type="author")).items[0].pr_count == 4
    assert sum(p.opened for p in (await all_time.get_trends(db, "demo", "sample")).trends) == 4


def test_scope_receives_repeated_branch_parameters_and_rejects_ambiguous_dates():
    from api.v1.pr_pipeline import ScopedPipeline

    app = FastAPI()

    @app.get("/scope")
    def scope(pipeline: ScopedPipeline):
        return pipeline.base_branches

    with TestClient(app) as client:
        response = client.get("/scope?base_branch=main&base_branch=release%2F1&all_time=true")
        assert response.json() == ["main", "release/1"]
        assert client.get("/scope?start_date=2024-12-29").status_code == 422
        assert client.get("/scope?start_date=2024-12-30&end_date=2024-12-29").status_code == 422
        assert client.get("/scope?start_date=2024-12-29&end_date=2024-12-29&all_time=true").status_code == 422
