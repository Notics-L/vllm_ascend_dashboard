"""P2-B LLM 辅助纯函数测试。"""
import json
from decimal import Decimal

from release_management.llm_analysis_service import (
    build_evidence,
    build_user_prompt,
    parse_content,
    prompt_hash,
    validate_analysis,
)


def _valid_content() -> dict:
    return {
        "summary": "torch 与 triton 版本不匹配",
        "root_cause": "requirements 中 torch 版本超出已验证组合",
        "confidence": 0.8,
        "evidence_sufficiency": "partial",
        "supporting_evidence": ["预检命中"],
        "counter_evidence": [],
        "recommendations": [
            {"action": "回退 torch 到 2.5.1", "priority": "P0", "rationale": "与 triton 匹配"}
        ],
        "missing_evidence": ["完整日志"],
    }


def test_build_evidence_whitelist_and_truncation():
    attribution = {
        "verdict": "likely",
        "confidence": 0.7,
        "verdict_reason": "x" * 800,
        "component_name": "torch",
        "rule_id": 2,
        "candidate_commits": [{"sha": str(i), "title": "t"} for i in range(8)],
        "candidate_prs": [{"number": i, "title": "p"} for i in range(5)],
        "authors": ["alice"],
        "reviewers": ["bob"],
        "evidence": {"log": "y" * 900, "count": 3},
        "counter_evidence": ["c1"],
        "secret_token": "should-not-appear",
    }
    evidence = build_evidence(attribution)
    assert "secret_token" not in evidence
    assert len(evidence["candidate_commits"]) == 5
    assert len(evidence["candidate_prs"]) == 3
    assert evidence["verdict_reason"].endswith("…")
    assert evidence["evidence"]["log"].endswith("…")
    assert evidence["evidence"]["count"] == 3


def test_build_evidence_serializes_decimal_confidence():
    evidence = build_evidence({"verdict": "likely", "confidence": Decimal("0.700")})
    assert evidence["confidence"] == 0.7
    json.dumps(evidence)


def test_build_user_prompt_contains_evidence_json():
    evidence = {"verdict": "likely", "component_name": "torch"}
    prompt = build_user_prompt(evidence)
    assert "证据不足" in prompt
    assert json.dumps(evidence, ensure_ascii=False, sort_keys=True) in prompt


def test_prompt_hash_stable_and_model_sensitive():
    evidence = {"verdict": "likely"}
    assert prompt_hash(evidence) == prompt_hash(evidence)
    assert prompt_hash(evidence, "m1") != prompt_hash(evidence, "m2")


def test_parse_content_plain_and_fenced():
    data, error = parse_content('{"a": 1}')
    assert error is None and data == {"a": 1}
    fenced, error = parse_content('```json\n{"a": 2}\n```')
    assert error is None and fenced == {"a": 2}


def test_parse_content_invalid():
    assert parse_content("not json")[1] == "invalid_json"
    assert parse_content("")[1] == "empty_content"
    assert parse_content("[1,2]")[1] == "not_object"


def test_validate_valid_content():
    content, errors = validate_analysis(_valid_content(), "likely")
    assert errors == []
    assert content["disclaimer"].startswith("本结论基于现有证据")


def test_validate_missing_fields():
    data = _valid_content()
    del data["summary"]
    content, errors = validate_analysis(data)
    assert content is None
    assert "missing_summary" in errors


def test_validate_confidence_out_of_range():
    data = _valid_content()
    data["confidence"] = 1.5
    _, errors = validate_analysis(data)
    assert "invalid_confidence" in errors


def test_validate_insufficient_source():
    data = _valid_content()
    data["evidence_sufficiency"] = "sufficient"
    content, errors = validate_analysis(data, "insufficient")
    assert content is None
    assert "insufficient_source_cannot_be_sufficient" in errors


def test_validate_too_many_recommendations():
    data = _valid_content()
    data["recommendations"] = [
        {"action": f"a{i}", "priority": "P1"} for i in range(6)
    ]
    _, errors = validate_analysis(data)
    assert "too_many_recommendations" in errors


def test_validate_invalid_priority():
    data = _valid_content()
    data["recommendations"] = [{"action": "a", "priority": "P9"}]
    _, errors = validate_analysis(data)
    assert "invalid_priority" in errors
