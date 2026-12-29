from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from daily_pipeline.case_recommendation import service
from daily_pipeline.cases import CaseRecommendationSchedule
from infrastructure.persistence import daily_pipeline_case_recommendation as persistence

# The scheduler persists naive UTC; the Daily cron uses Beijing time.
CRON = ("0 12,17 * * *", "Asia/Shanghai")
NOON = datetime(2026, 12, 22, 4)
MORNING = NOON - timedelta(hours=2, minutes=37)
SCAN = NOON - timedelta(minutes=30)
POLICY = CaseRecommendationSchedule(strategy="before_daily", leadMinutes=30)


@pytest.fixture
def scan(monkeypatch):
    settings = {
        "repository": "example/daily",
        "source_branch": "main",
        "nightly_config_path": "nightly",
        service.CASE_RECOMMENDATION_KEY: "true",
        service.CASE_RECOMMENDATION_SCHEDULE_KEY: POLICY.model_dump_json(),
    }
    db = MagicMock()
    batches = []
    dispatches = []

    def add(row):
        if isinstance(row, service.Batch):
            row.id = len(batches) + 1
            batches.append(row)
        else:
            dispatches.append(row)

    db.add.side_effect = add
    db.scalar = AsyncMock(return_value=None)
    sessions = MagicMock()
    sessions.return_value.__aenter__.return_value = db
    sessions.begin.return_value.__aenter__.return_value = db
    monkeypatch.setattr(service, "SessionLocal", sessions)
    repo = AsyncMock()
    monkeypatch.setattr(service, "DailyCaseRepository", lambda _: repo)
    monkeypatch.setattr(service, "scope_settings", AsyncMock(return_value=settings))
    monkeypatch.setattr(service, "active_dispatch", AsyncMock(return_value=None))
    monkeypatch.setattr(service, "window_start_for", AsyncMock(return_value=NOON - timedelta(days=1)))
    monkeypatch.setattr(service, "latest_batch", AsyncMock(side_effect=lambda *_: batches[-1] if batches else None))
    for name in ("active_dispatch", "window_start_for", "latest_batch"):
        monkeypatch.setattr(persistence, name, getattr(service, name))
    monkeypatch.setattr(service, "enabled_schedule", AsyncMock(return_value=CRON))
    monkeypatch.setattr(service, "model_config", AsyncMock(return_value={"key": "test"}))
    monkeypatch.setattr(service, "daily_github_credential", lambda _: object())
    client = MagicMock()
    client.return_value.__aenter__.return_value.json = AsyncMock(return_value={"sha": "a" * 40})
    monkeypatch.setattr(service, "DailyCollectionClient", client)
    pulls = AsyncMock(return_value=[{"number": 1, "sha": "a" * 40}])
    monkeypatch.setattr(service, "collect_batch_pulls", pulls)
    state = SimpleNamespace(now=MORNING, batches=batches, dispatches=dispatches, pulls=pulls, repo=repo)
    monkeypatch.setattr(service, "utcnow", lambda: state.now)
    return state


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["unchanged", "new_pr", "different_sha"])
async def test_manual_scan_does_not_consume_noon_scan(scan, change):
    await service.scan_recommendations(manual=True)
    (morning,) = scan.batches
    assert morning.requested_manually and morning.planned_for is None
    morning.status = "completed"
    morning.candidates = [{"caseId": "a3:example"}]

    scan.now = SCAN - timedelta(seconds=1)
    await service.scan_recommendations()
    assert scan.pulls.await_count == 1

    if change == "new_pr":
        scan.pulls.return_value = [*morning.pulls, {"number": 2, "sha": "b" * 40}]
    elif change == "different_sha":
        scan.pulls.return_value = [{"number": 1, "sha": "c" * 40}]
    scan.now = SCAN
    await service.scan_recommendations()
    assert scan.pulls.await_count == 2
    current = scan.batches[-1]
    assert current.planned_for == NOON
    assert current.checked_at == current.scanned_at == SCAN
    if change == "unchanged":
        assert current is morning and current.status == "completed"
        assert current.candidates == [{"caseId": "a3:example"}]
        assert scan.repo.clear_recommendations.await_count == 1
    else:
        assert current is not morning and current.status == "queued"
        assert current.pulls == scan.pulls.return_value
        assert current.candidates is None and not current.requested_manually
        assert scan.repo.clear_recommendations.await_count == 2

    # The scheduler ticks every ten seconds, not once per cron slot.
    scan.now += timedelta(seconds=10)
    await service.scan_recommendations()
    assert scan.pulls.await_count == 2

    scan.now = NOON
    assert await service.queue_scheduled_dispatch(CRON[0], NOON)
    (dispatch,) = scan.dispatches
    assert dispatch.batch_id == current.id


@pytest.mark.asyncio
async def test_legacy_early_marker_and_scan_failure_do_not_block_retry(scan):
    await service.scan_recommendations(manual=True)
    (batch,) = scan.batches
    batch.planned_for = NOON
    batch.status = "completed"
    scan.now = SCAN
    retry = service.ScanRetry()
    scan.pulls.side_effect = TimeoutError
    await service.scan_recommendations(retry)
    assert batch.checked_at == MORNING
    assert retry.attempted_at == SCAN
    scan.pulls.side_effect = None
    scan.now += timedelta(seconds=service.PRE_DAILY_SCAN_RETRY_SECONDS)
    await service.scan_recommendations(retry)
    assert batch.checked_at == scan.now
    assert service.next_check(POLICY, CRON, batch, scan.now) == (False, NOON)


@pytest.mark.asyncio
async def test_manual_scan_within_before_daily_window_satisfies_policy(scan):
    scan.now = SCAN + timedelta(minutes=5)
    await service.scan_recommendations(manual=True)
    (batch,) = scan.batches
    assert batch.requested_manually is True
    assert batch.planned_for == NOON
    assert batch.checked_at == SCAN + timedelta(minutes=5)
    batch.status = "completed"
    batch.candidates = [{"caseId": "a3:example"}]

    # Even if a new PR merges right after the in-window manual analysis,
    # the scheduled before_daily policy must not re-scan or re-analyze this slot.
    scan.pulls.return_value = [*batch.pulls, {"number": 2, "sha": "b" * 40}]
    scan.now += timedelta(seconds=10)
    await service.scan_recommendations()
    assert scan.pulls.await_count == 1
    assert len(scan.batches) == 1
    assert scan.batches[0] is batch

    scan.now = NOON
    assert await service.queue_scheduled_dispatch(CRON[0], NOON)
    (dispatch,) = scan.dispatches
    assert dispatch.batch_id == batch.id


@pytest.mark.asyncio
async def test_manual_scan_after_scheduled_scan_within_window_does_not_retrigger_scheduler(scan):
    scan.now = SCAN
    await service.scan_recommendations()
    (scheduled,) = scan.batches
    assert scheduled.planned_for == NOON
    scheduled.status = "completed"

    scan.now = SCAN + timedelta(minutes=10)
    await service.scan_recommendations(manual=True)
    assert len(scan.batches) == 2
    manual_batch = scan.batches[-1]
    assert manual_batch.requested_manually is True
    assert manual_batch.planned_for == NOON

    scan.pulls.return_value = [*manual_batch.pulls, {"number": 3, "sha": "d" * 40}]
    scan.now += timedelta(seconds=10)
    await service.scan_recommendations()
    assert scan.pulls.await_count == 2
    assert len(scan.batches) == 2


def test_legacy_manual_batch_inside_window_without_planned_for_satisfies_next_check():
    legacy_manual = SimpleNamespace(
        checked_at=SCAN + timedelta(minutes=5),
        planned_for=None,
        requested_manually=True,
    )
    assert service.next_check(POLICY, CRON, legacy_manual, SCAN + timedelta(minutes=6)) == (False, NOON)
    early_manual = SimpleNamespace(
        checked_at=SCAN - timedelta(minutes=1),
        planned_for=None,
        requested_manually=True,
    )
    assert service.next_check(POLICY, CRON, early_manual, SCAN) == (True, NOON)


@pytest.mark.asyncio
async def test_concurrent_scheduled_scan_backs_off_after_manual_scan_commits(scan):
    scan.now = SCAN

    async def pulls_while_manual_commits(*_args):
        if len(scan.batches) == 0:
            manual_batch = service.Batch(
                repository="example/daily",
                branch="main",
                catalog_path="nightly",
                source_sha="a" * 40,
                window_start=NOON - timedelta(days=1),
                scanned_at=SCAN,
                checked_at=SCAN,
                planned_for=NOON,
                pulls=[{"number": 1, "sha": "a" * 40}],
                status="queued",
                requested_manually=True,
            )
            manual_batch.id = 1
            scan.batches.append(manual_batch)
            scan.now = SCAN + timedelta(seconds=2)
        return [{"number": 1, "sha": "a" * 40}, {"number": 2, "sha": "b" * 40}]

    scan.pulls.side_effect = pulls_while_manual_commits
    await service.scan_recommendations()
    assert len(scan.batches) == 1
    assert scan.batches[0].status == "queued"
    assert scan.batches[0].requested_manually is True
