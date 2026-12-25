"""Tests for package download trend aggregation."""
from datetime import date

from release_management.package_trend_service import aggregate_download_periods


class TestDownloadTrendAggregation:
    def test_monthly_aggregation(self):
        rows = [
            (date(2026, 1, 1), 10),
            (date(2026, 1, 15), 5),
            (date(2026, 2, 1), 20),
        ]
        assert aggregate_download_periods(rows, "month") == [
            {"period": "2026-01", "downloads": 15},
            {"period": "2026-02", "downloads": 20},
        ]

    def test_yearly_aggregation(self):
        rows = [
            (date(2025, 12, 31), 10),
            (date(2026, 1, 1), 20),
            (date(2026, 6, 1), 30),
        ]
        assert aggregate_download_periods(rows, "year") == [
            {"period": "2025", "downloads": 10},
            {"period": "2026", "downloads": 50},
        ]

    def test_monthly_window_limited_to_24(self):
        rows = [(date(2024 + idx // 12, idx % 12 + 1, 1), 1) for idx in range(30)]
        result = aggregate_download_periods(rows, "month")
        assert len(result) == 24
        assert result[0]["period"] == "2024-07"
