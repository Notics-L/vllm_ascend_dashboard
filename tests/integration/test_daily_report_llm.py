"""Tests for daily report LLM fix and scheduler SMTP query dedup.

1. _generate_ai_report must return LLM content (not None from AttributeError)
2. _send_daily_report_job must not issue duplicate SMTP config queries
"""
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

backend_dir = str(Path(__file__).resolve().parents[2] / "backend")
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from infrastructure.clients.llm_client import LLMResult  # noqa: E402
from reporting.daily_report import DailyReportService  # noqa: E402


@pytest.fixture
def mock_db():
    """Mock async DB session that returns a fake LLMProviderConfig."""
    db = AsyncMock()

    fake_config = MagicMock()
    fake_config.provider = "openai"
    fake_config.default_model = "gpt-4"
    fake_config.api_key = "sk-test"
    fake_config.api_base_url = "https://api.openai.com/v1"

    scalar_result = MagicMock()
    scalar_result.scalar_one_or_none.return_value = fake_config
    db.execute.return_value = scalar_result

    return db


@pytest.fixture
def report_data():
    return {
        "report_date": "2026-07-05",
        "yesterday": {"ci": {}, "model": {}, "github": {}, "performance": {}},
        "last_week": {"ci": {}, "model": {}, "github": {}, "performance": {}},
        "last_month": {"ci": {}, "model": {}, "github": {}, "performance": {}},
    }


class TestGenerateAiReport:
    """Verify _generate_ai_report returns LLM content after the fix."""

    @pytest.mark.asyncio
    async def test_returns_content_when_llm_succeeds(self, mock_db, report_data):
        """_generate_ai_report must return result.content, not None.

        Before the fix, result.model_used raised AttributeError (LLMResult has no
        such attribute), the except block caught it, and None was returned — so
        LLM never took effect.
        """
        service = DailyReportService(mock_db)

        fake_skill = MagicMock()
        fake_skill.content = "You are a report writer."

        fake_result = LLMResult(
            content="## 每日运行报告\n\n整体健康度: 良好",
            prompt_tokens=100,
            completion_tokens=200,
            generation_time=3,
        )

        with (
            patch(
                "agent.skill_registry.get_skill_registry"
            ) as mock_registry,
            patch("infrastructure.clients.llm_client.LLMClient") as mock_client_cls,
        ):
            mock_registry.return_value.get_skill_by_scope.return_value = fake_skill
            mock_client = MagicMock()
            mock_client.generate = AsyncMock(return_value=fake_result)
            mock_client_cls.return_value = mock_client

            result = await service._generate_ai_report(report_data)

        assert result is not None, (
            "_generate_ai_report returned None — the LLM result was discarded. "
            "Check that the logging line uses LLMResult attributes "
            "(prompt_tokens/completion_tokens), not ClaudeCodeResult attributes "
            "(model_used/total_tokens)."
        )
        assert "每日运行报告" in result

    @pytest.mark.asyncio
    async def test_returns_none_when_no_llm_config(self, report_data):
        """When no active LLMProviderConfig exists, return None gracefully."""
        db = AsyncMock()
        scalar_result = MagicMock()
        scalar_result.scalar_one_or_none.return_value = None
        db.execute.return_value = scalar_result

        service = DailyReportService(db)
        result = await service._generate_ai_report(report_data)
        assert result is None

    @pytest.mark.asyncio
    async def test_llm_result_attributes_match_usage(self):
        """Guard: LLMResult must NOT have model_used / total_tokens attributes.

        This test documents the root cause and prevents regressions if someone
        accidentally adds those attributes without updating callers.
        """
        r = LLMResult(
            content="x", prompt_tokens=1, completion_tokens=2, generation_time=0
        )
        assert not hasattr(r, "model_used"), (
            "LLMResult now has model_used — if this is intentional, update "
            "_generate_ai_report to use it."
        )
        assert not hasattr(r, "total_tokens"), (
            "LLMResult now has total_tokens — if this is intentional, update "
            "_generate_ai_report to use it."
        )
        assert r.prompt_tokens + r.completion_tokens == 3

    @pytest.mark.asyncio
    async def test_no_continuation_when_finish_reason_is_stop(self, mock_db, report_data):
        """When finish_reason is not 'length', no continuation should occur."""
        service = DailyReportService(mock_db)

        fake_skill = MagicMock()
        fake_skill.content = "You are a report writer."

        fake_result = LLMResult(
            content="## 完整报告内容",
            prompt_tokens=100,
            completion_tokens=200,
            generation_time=3,
            finish_reason="stop",
        )

        with (
            patch("agent.skill_registry.get_skill_registry") as mock_registry,
            patch("infrastructure.clients.llm_client.LLMClient") as mock_client_cls,
        ):
            mock_registry.return_value.get_skill_by_scope.return_value = fake_skill
            mock_client = MagicMock()
            mock_client.generate = AsyncMock(return_value=fake_result)
            mock_client_cls.return_value = mock_client

            result = await service._generate_ai_report(report_data)

        assert result == "## 完整报告内容"
        assert mock_client.generate.await_count == 1

    @pytest.mark.asyncio
    async def test_continues_when_finish_reason_is_length(self, mock_db, report_data):
        """When finish_reason='length', a continuation request must be issued and
        the content from both calls concatenated."""
        service = DailyReportService(mock_db)

        fake_skill = MagicMock()
        fake_skill.content = "You are a report writer."

        first_result = LLMResult(
            content="## 第一部分",
            prompt_tokens=100,
            completion_tokens=4096,
            generation_time=3,
            finish_reason="length",
        )
        second_result = LLMResult(
            content="## 第二部分",
            prompt_tokens=200,
            completion_tokens=500,
            generation_time=2,
            finish_reason="stop",
        )

        with (
            patch("agent.skill_registry.get_skill_registry") as mock_registry,
            patch("infrastructure.clients.llm_client.LLMClient") as mock_client_cls,
        ):
            mock_registry.return_value.get_skill_by_scope.return_value = fake_skill
            mock_client = MagicMock()
            mock_client.generate = AsyncMock(side_effect=[first_result, second_result])
            mock_client_cls.return_value = mock_client

            result = await service._generate_ai_report(report_data)

        assert "第一部分" in result
        assert "第二部分" in result
        assert mock_client.generate.await_count == 2

    @pytest.mark.asyncio
    async def test_appends_truncation_notice_when_continuation_limit_reached(
        self, mock_db, report_data
    ):
        """When all attempts return finish_reason='length', a truncation notice
        must be appended after MAX_REPORT_CONTINUATIONS + 1 attempts."""
        service = DailyReportService(mock_db)

        fake_skill = MagicMock()
        fake_skill.content = "You are a report writer."

        truncated_result = LLMResult(
            content="部分内容",
            prompt_tokens=100,
            completion_tokens=4096,
            generation_time=3,
            finish_reason="length",
        )

        from reporting.daily_report import MAX_REPORT_CONTINUATIONS

        expected_calls = MAX_REPORT_CONTINUATIONS + 1

        with (
            patch("agent.skill_registry.get_skill_registry") as mock_registry,
            patch("infrastructure.clients.llm_client.LLMClient") as mock_client_cls,
        ):
            mock_registry.return_value.get_skill_by_scope.return_value = fake_skill
            mock_client = MagicMock()
            mock_client.generate = AsyncMock(return_value=truncated_result)
            mock_client_cls.return_value = mock_client

            result = await service._generate_ai_report(report_data)

        assert mock_client.generate.await_count == expected_calls
        assert "部分内容" in result
        assert "截断" in result

    @pytest.mark.asyncio
    async def test_returns_partial_content_on_continuation_failure(
        self, mock_db, report_data
    ):
        """If a continuation call raises, the already-accumulated partial content
        must be returned instead of None."""
        service = DailyReportService(mock_db)

        fake_skill = MagicMock()
        fake_skill.content = "You are a report writer."

        first_result = LLMResult(
            content="## 已生成的部分报告",
            prompt_tokens=100,
            completion_tokens=4096,
            generation_time=3,
            finish_reason="length",
        )

        with (
            patch("agent.skill_registry.get_skill_registry") as mock_registry,
            patch("infrastructure.clients.llm_client.LLMClient") as mock_client_cls,
        ):
            mock_registry.return_value.get_skill_by_scope.return_value = fake_skill
            mock_client = MagicMock()
            mock_client.generate = AsyncMock(
                side_effect=[first_result, RuntimeError("network error")]
            )
            mock_client_cls.return_value = mock_client

            result = await service._generate_ai_report(report_data)

        assert result is not None
        assert "已生成的部分报告" in result


# ---------------------------------------------------------------------------
# Scheduler _send_daily_report_job — SMTP query dedup + early return guards
# ---------------------------------------------------------------------------

def _make_config_row(config_value: dict):
    """Create a mock ProjectDashboardConfig row."""
    row = MagicMock()
    row.config_value = config_value
    return row


def _make_mock_session(execute_results: list):
    """Create a mock async DB session that returns results in sequence.

    Each call to session.execute() pops the next result from execute_results.
    Raises if exhausted — this catches duplicate queries (the bug we fixed).
    """
    session = AsyncMock()
    call_log: list = []

    async def fake_execute(stmt):
        call_log.append(stmt)
        if not execute_results:
            raise AssertionError(
                f"DB execute() called {len(call_log)} times but only "
                f"{len(call_log) - 1} results were expected — duplicate query detected"
            )
        result = MagicMock()
        result.scalar_one_or_none.return_value = execute_results.pop(0)
        return result

    session.execute = fake_execute
    session.call_log = call_log
    return session


def _patch_scheduler_job(mock_session, mock_send=None):
    """Return a contextmanager that patches all dependencies of _send_daily_report_job.

    SessionLocal is imported at module load (scheduler.service:16), so patching
    create_async_engine/sessionmaker is too late — the engine already exists and
    the job would hit a real MySQL connection (leaking across event loops).
    Patch SessionLocal directly so the job uses the mock session instead.
    """
    mock_cm = AsyncMock()
    mock_cm.__aenter__.return_value = mock_session
    mock_cm.__aexit__.return_value = None
    mock_session_factory = MagicMock(return_value=mock_cm)

    patches = [
        patch("scheduler.service.settings"),
        patch("scheduler.service.SessionLocal", new=mock_session_factory),
    ]
    if mock_send is not None:
        patches.append(
            patch("reporting.daily_report.DailyReportService.send_report", new=mock_send)
        )
    return patches


class TestSendDailyReportJobSmtpDedup:
    """Verify _send_daily_report_job reads SMTP config exactly once."""

    @pytest.mark.asyncio
    async def test_no_duplicate_smtp_query_when_smtp_missing(self):
        """SMTP config must be queried only once, not twice.

        Before the fix, lines 729-735 issued a second identical SELECT for
        smtp_config. This test fails if the duplicate is reintroduced.
        """
        from scheduler.service import DataSyncScheduler

        scheduler = DataSyncScheduler.__new__(DataSyncScheduler)

        report_config_row = _make_config_row({"report_recipients": "a@b.com"})
        smtp_config_row = _make_config_row({"smtp_host": ""})
        mock_session = _make_mock_session([report_config_row, smtp_config_row])
        mock_send = AsyncMock()

        patches = _patch_scheduler_job(mock_session, mock_send)
        for p in patches:
            p.start()
        try:
            import scheduler.service as sched_mod
            sched_mod.settings.REPORT_ENABLED = True
            sched_mod.settings.DATABASE_URL = "mysql+aiomysql://dashboard:dashboard123@localhost:3306/vllm_dashboard_test"

            await scheduler._send_daily_report_job()
        finally:
            for p in patches:
                p.stop()

        mock_send.assert_not_called()
        assert len(mock_session.call_log) == 2, (
            f"Expected exactly 2 DB queries (report_config + smtp_config), "
            f"got {len(mock_session.call_log)} — duplicate SMTP query may be back"
        )

    @pytest.mark.asyncio
    async def test_skips_when_no_recipients(self):
        """Job must return early when report_recipients is empty."""
        from scheduler.service import DataSyncScheduler

        scheduler = DataSyncScheduler.__new__(DataSyncScheduler)

        report_config_row = _make_config_row({"report_recipients": ""})
        smtp_config_row = _make_config_row({"smtp_host": "smtp.example.com"})
        mock_session = _make_mock_session([report_config_row, smtp_config_row])
        mock_send = AsyncMock()

        patches = _patch_scheduler_job(mock_session, mock_send)
        for p in patches:
            p.start()
        try:
            import scheduler.service as sched_mod
            sched_mod.settings.REPORT_ENABLED = True
            sched_mod.settings.DATABASE_URL = "mysql+aiomysql://dashboard:dashboard123@localhost:3306/vllm_dashboard_test"

            await scheduler._send_daily_report_job()
        finally:
            for p in patches:
                p.stop()

        mock_send.assert_not_called()
