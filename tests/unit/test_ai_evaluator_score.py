"""Tests for AI trustworthiness evaluator compliance scoring."""
from types import SimpleNamespace

from release_management.ai_evaluator import TrustworthinessEvaluator


class TestComplianceScore:
    def test_defaults_to_full_score_without_preflights(self):
        score, basis = TrustworthinessEvaluator._calculate_compliance([])
        assert score == 15.0
        assert basis["preflights"] == 0

    def test_uses_pass_warn_block_weights(self):
        rows = [
            SimpleNamespace(status="pass"),
            SimpleNamespace(status="warn"),
            SimpleNamespace(status="block"),
            SimpleNamespace(status="pass"),
        ]
        score, basis = TrustworthinessEvaluator._calculate_compliance(rows)
        assert score == round(15 * (1 + 0.6 + 0.2 + 1) / 4, 1)
        assert basis == {
            "preflights": 4,
            "pass": 2,
            "warn": 1,
            "block": 1,
            "note": "按 pass=1、warn=0.6、block=0.2 折算合规性得分",
        }
