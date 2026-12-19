"""P2-A 规则挖掘纯函数测试。"""
from release_management.rule_mining_service import candidate_hash, mine_candidates


def _row(commit: str, **components: str) -> dict:
    return {"commit_sha": commit, "generated_at": None, "components": components}


def test_mine_empty():
    assert mine_candidates([]) == []


def test_mine_min_support_filter():
    rows = [_row("a", torch="2.5.1", triton="3.1.0"), _row("b", torch="2.5.1", triton="3.1.0")]
    assert mine_candidates(rows, min_support=5) == []


def test_mine_tested_with_consistent():
    rows = [
        _row(f"both-{i}", torch="2.5.1", triton="3.1.0") for i in range(20)
    ] + [
        _row(f"torch-{i}", torch="2.5.1") for i in range(5)
    ] + [
        _row(f"triton-{i}", triton="3.1.0") for i in range(5)
    ]
    candidates = mine_candidates(rows, min_support=5)
    assert len(candidates) == 1
    candidate = candidates[0]
    assert candidate["relation"] == "tested_with"
    assert candidate["right_constraint"] == "==3.1.0"
    assert candidate["consistency"] == 1.0
    assert candidate["confidence"] == 0.95


def test_mine_requires_forward():
    rows = [
        _row(f"both-{i}", aaa="1.0", bbb="2.0") for i in range(20)
    ] + [
        _row(f"bbb-{i}", bbb="2.0") for i in range(5)
    ]
    candidates = mine_candidates(rows, min_support=5)
    candidate = candidates[0]
    assert candidate["relation"] == "requires"
    assert candidate["left_component"] == "aaa"
    assert candidate["right_component"] == "bbb"


def test_mine_requires_reverse():
    rows = [
        _row(f"both-{i}", aaa="1.0", bbb="2.0") for i in range(20)
    ] + [
        _row(f"aaa-{i}", aaa="1.0") for i in range(5)
    ]
    candidates = mine_candidates(rows, min_support=5)
    candidate = candidates[0]
    assert candidate["relation"] == "requires"
    assert candidate["left_component"] == "bbb"
    assert candidate["right_component"] == "aaa"


def test_mine_inconsistent_constraint_empty():
    rows = [
        _row(f"r1-{i}", aaa="1.0", bbb="2.0") for i in range(10)
    ] + [
        _row(f"r2-{i}", aaa="1.0", bbb="3.0") for i in range(10)
    ]
    candidates = mine_candidates(rows, min_support=5)
    candidate = candidates[0]
    assert candidate["consistency"] == 0.5
    assert candidate["right_constraint"] is None


def test_candidate_hash_stable_and_distinct():
    assert candidate_hash("a", "b", "requires", "==1.0") == candidate_hash(
        "a", "b", "requires", "==1.0"
    )
    assert candidate_hash("a", "b", "requires", "==1.0") != candidate_hash(
        "a", "b", "requires", "==2.0"
    )


def test_mine_max_candidates_limit():
    rows = [_row(f"r-{i}", aaa="1.0", bbb="2.0", ccc="3.0") for i in range(20)]
    candidates = mine_candidates(rows, min_support=5, max_candidates=1)
    assert len(candidates) == 1
