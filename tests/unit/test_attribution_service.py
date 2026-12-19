"""P1-C 溯源纯函数测试。"""
from release_management.attribution_service import (
    extract_failure_signals,
    rank_candidate_commits,
    score_verdict,
)


def _finding(status: str = "violation", severity: str = "block") -> dict:
    return {"status": status, "severity": severity, "rule_name": "rule-1"}


# ---------- extract_failure_signals ----------

def test_extract_empty_log():
    assert extract_failure_signals(None) == []
    assert extract_failure_signals("") == []


def test_extract_no_matching_distribution_with_components():
    log = "ERROR: No matching distribution found for torch==2.13.0+triton"
    signals = extract_failure_signals(log, ["torch", "triton"])
    assert signals
    assert signals[0]["type"] == "no_matching_distribution"
    assert "torch" in signals[0]["components"]


def test_extract_multiple_types_dedup():
    log = "\n".join([
        "No matching distribution found for torch",
        "Could not find a version that satisfies the requirement triton",
        "No matching distribution found for torch",
    ])
    signals = extract_failure_signals(log)
    types = [item["type"] for item in signals]
    assert "no_matching_distribution" in types
    assert "version_not_found" in types
    assert len(signals) == 2


def test_extract_undefined_symbol():
    signals = extract_failure_signals("ImportError: undefined symbol: _ZN3c104impl")
    assert signals[0]["type"] == "undefined_symbol"


# ---------- rank_candidate_commits ----------

def test_rank_empty():
    assert rank_candidate_commits([], ["requirements.txt"], ["requirements.txt"]) == []


def test_rank_no_overlap_returns_empty():
    commits = [{"sha": "a", "files": ["src/main.py"]}]
    assert rank_candidate_commits(commits, ["requirements.txt"], ["src/main.py"]) == []


def test_rank_orders_by_overlap():
    commits = [
        {"sha": "a", "files": ["src/main.py"]},
        {"sha": "b", "files": ["requirements.txt", "Dockerfile"]},
        {"sha": "c", "files": ["requirements.txt"]},
    ]
    ranked = rank_candidate_commits(
        commits, ["requirements.txt", "Dockerfile"], ["requirements.txt", "Dockerfile"]
    )
    assert [item["sha"] for item in ranked] == ["b", "c"]


def test_rank_without_file_info_keeps_order():
    commits = [{"sha": "a"}, {"sha": "b"}]
    ranked = rank_candidate_commits(commits, ["requirements.txt"], ["requirements.txt"])
    assert [item["sha"] for item in ranked] == ["a", "b"]


# ---------- score_verdict ----------

def test_score_no_evidence_insufficient():
    result = score_verdict()
    assert result["verdict"] == "insufficient"
    assert result["confidence"] == 0.0


def test_score_finding_only_candidate():
    result = score_verdict(finding=_finding())
    assert result["verdict"] == "candidate"
    assert result["confidence"] == 0.4
    assert result["strong"] is True


def test_score_finding_changed_pr_likely():
    result = score_verdict(
        finding=_finding(), component_in_changed=True, pr_found=True
    )
    assert result["verdict"] == "likely"
    assert result["confidence"] == 0.65


def test_score_full_evidence_confirmed():
    result = score_verdict(
        finding=_finding(),
        log_signals=[{"type": "no_matching_distribution"}],
        component_in_changed=True,
        last_success_had_combo=False,
        pr_found=True,
    )
    assert result["verdict"] == "confirmed"
    assert result["confidence"] == 1.0


def test_score_weak_evidence_capped_at_candidate():
    result = score_verdict(
        component_in_changed=True, last_success_had_combo=False, pr_found=True
    )
    assert result["strong"] is False
    assert result["verdict"] == "candidate"


def test_score_env_unknown_downgrades_confirmed():
    result = score_verdict(
        finding=_finding(),
        log_signals=[{"type": "no_matching_distribution"}],
        component_in_changed=True,
        last_success_had_combo=False,
        pr_found=True,
        env_known=False,
    )
    assert result["confidence"] == 0.85
    assert result["verdict"] == "likely"
    assert "environment_unknown" in result["counter_evidence"]


def test_score_combo_in_last_success_adds_counter():
    result = score_verdict(
        finding=_finding(), component_in_changed=True, last_success_had_combo=True
    )
    assert result["confidence"] == 0.45
    assert "combo_present_in_last_success" in result["counter_evidence"]


def test_score_component_not_in_changed_insufficient():
    result = score_verdict(
        finding=_finding(), component_in_changed=False, changed_known=True
    )
    assert result["confidence"] == 0.25
    assert result["verdict"] == "insufficient"
    assert "component_not_in_changed_files" in result["counter_evidence"]
