"""P1-A 门禁决策纯函数测试。"""
from release_management.gate_service import (
    DEFAULT_CONFIG,
    decide_gate,
    is_blockable,
    match_branch,
    normalize_mode,
    resolve_config,
)


def _finding(
    *,
    status: str = "violation",
    severity: str = "block",
    confidence: float = 0.9,
    env_status: str = "matched",
    conflict: bool = False,
    rule_id: int = 1,
) -> dict:
    evidence: dict = {"env_match": {"status": env_status}}
    if conflict:
        evidence["rule_conflict"] = True
    return {
        "rule_id": rule_id,
        "rule_name": f"rule-{rule_id}",
        "status": status,
        "severity": severity,
        "confidence": confidence,
        "message": "测试消息",
        "evidence": evidence,
    }


def test_normalize_mode():
    assert normalize_mode("BLOCK") == "block"
    assert normalize_mode("unknown") == "warn"
    assert normalize_mode(None, "off") == "off"


def test_match_branch():
    assert match_branch("", "main")
    assert match_branch("*", "release/1.0")
    assert match_branch("release/*", "release/1.0")
    assert match_branch("*/hotfix", "release/hotfix")
    assert not match_branch("main", "dev")


def test_resolve_config_priority():
    configs = [
        {"id": 1, "workflow_id": None, "branch_pattern": "", "mode": "warn"},
        {"id": 2, "workflow_id": 10, "branch_pattern": "", "mode": "block"},
        {"id": 3, "workflow_id": 10, "branch_pattern": "release/*", "mode": "off"},
    ]
    assert resolve_config(configs, 10, "release/1.0")["mode"] == "off"
    assert resolve_config(configs, 10, "main")["mode"] == "block"
    assert resolve_config(configs, 20, "main")["mode"] == "warn"


def test_resolve_config_default():
    config = resolve_config([], 1, "main")
    assert config["mode"] == DEFAULT_CONFIG["mode"]
    assert config["min_confidence"] == DEFAULT_CONFIG["min_confidence"]


def test_is_blockable_requires_qualified_conditions():
    assert is_blockable(_finding(), 0.8)
    assert not is_blockable(_finding(confidence=0.7), 0.8)
    assert not is_blockable(_finding(env_status="unknown"), 0.8)
    assert not is_blockable(_finding(conflict=True), 0.8)
    assert not is_blockable(_finding(severity="warn"), 0.8)
    assert not is_blockable(_finding(status="warning"), 0.8)


def test_decide_gate_off():
    result = decide_gate({"status": "block", "findings": [_finding()]}, {"mode": "off"})
    assert result["decision"] == "skipped"


def test_decide_gate_non_block_status():
    assert decide_gate({"status": "pass"}, {"mode": "block"})["decision"] == "pass"
    assert decide_gate({"status": "warn"}, {"mode": "block"})["decision"] == "warn"


def test_decide_gate_exemption():
    result = decide_gate(
        {"status": "block", "findings": [_finding()]},
        {"mode": "block", "exempt_labels": ["compat-exempt"]},
        labels=["compat-exempt", "other"],
    )
    assert result["decision"] == "warn"
    assert result["exempted"] is True
    assert result["exemption_source"] == "label:compat-exempt"


def test_decide_gate_block():
    result = decide_gate(
        {"status": "block", "findings": [_finding()]},
        {"mode": "block", "min_confidence": 0.8},
    )
    assert result["decision"] == "block"
    assert len(result["blocked_findings"]) == 1


def test_decide_gate_low_confidence_downgrades():
    result = decide_gate(
        {"status": "block", "findings": [_finding(confidence=0.5)]},
        {"mode": "block", "min_confidence": 0.8},
    )
    assert result["decision"] == "warn"
    assert result["downgraded_findings"]
    assert "置信度" in result["reason"]


def test_decide_gate_env_unknown_downgrades():
    result = decide_gate(
        {"status": "block", "findings": [_finding(env_status="unknown")]},
        {"mode": "block"},
    )
    assert result["decision"] == "warn"
    assert "环境" in result["reason"]


def test_decide_gate_conflict_downgrades():
    result = decide_gate(
        {"status": "block", "findings": [_finding(conflict=True)]},
        {"mode": "block"},
    )
    assert result["decision"] == "warn"
    assert "冲突" in result["reason"]


def test_decide_gate_block_without_block_findings():
    result = decide_gate(
        {"status": "block", "findings": [_finding(severity="warn")]},
        {"mode": "block"},
    )
    assert result["decision"] == "warn"
    assert "fail-open" in result["reason"]


def test_decide_gate_warn_mode_never_blocks():
    result = decide_gate({"status": "block", "findings": [_finding()]}, {"mode": "warn"})
    assert result["decision"] == "warn"
