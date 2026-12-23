"""Unit tests for preflight accuracy metrics."""
from release_management.preflight_metrics_service import compute_preflight_metrics


class TestComputePreflightMetrics:
    def test_confusion_matrix(self):
        pairs = [
            ("block", "failure"),   # TP
            ("block", "success"),   # FP
            ("pass", "failure"),    # FN
            ("pass", "success"),    # TN
            ("warn", "success"),    # TN（warn 视为不阻断）
        ]
        result = compute_preflight_metrics(pairs)
        assert result["true_positive"] == 1
        assert result["false_positive"] == 1
        assert result["false_negative"] == 1
        assert result["true_negative"] == 2
        assert result["evaluated"] == 5
        assert result["precision"] == 0.5
        assert result["recall"] == 0.5
        assert result["accuracy"] == 0.6

    def test_timed_out_counts_as_failure(self):
        result = compute_preflight_metrics([("block", "timed_out")])
        assert result["true_positive"] == 1

    def test_empty_returns_none_rates(self):
        result = compute_preflight_metrics([])
        assert result["evaluated"] == 0
        assert result["precision"] is None
        assert result["recall"] is None
        assert result["accuracy"] is None

    def test_only_false_positives_precision_zero(self):
        result = compute_preflight_metrics([("block", "success")])
        assert result["precision"] == 0.0
        assert result["recall"] is None
