"""P1-B 运行期信号纯函数测试。"""
from release_management.runtime_signal_service import (
    line_hash,
    prepare_records,
    summarize,
)


def _signal(line: str = "No matching distribution found for torch", components=None):
    return {
        "type": "no_matching_distribution",
        "line": line,
        "components": components or [],
    }


def _finding(
    *,
    component: str = "torch",
    status: str = "violation",
    severity: str = "block",
    finding_id: int = 1,
):
    return {
        "id": finding_id,
        "left_component": component,
        "right_component": "triton",
        "status": status,
        "severity": severity,
    }


def test_line_hash_stable_and_distinct():
    assert line_hash("a", "x") == line_hash("a", "x")
    assert line_hash("a", "x") != line_hash("b", "x")


def test_prepare_records_without_component():
    records = prepare_records([_signal()], [_finding()], preflight_id=9)
    assert len(records) == 1
    assert records[0]["component_name"] is None
    assert records[0]["predicted"] is False
    assert records[0]["finding_id"] is None
    assert records[0]["preflight_id"] == 9


def test_prepare_records_predicted_on_block():
    records = prepare_records([_signal(components=["torch"])], [_finding()])
    assert records[0]["predicted"] is True
    assert records[0]["finding_id"] == 1


def test_prepare_records_predicted_on_warn():
    records = prepare_records(
        [_signal(components=["torch"])],
        [_finding(severity="warn")],
    )
    assert records[0]["predicted"] is True


def test_prepare_records_not_predicted_on_info():
    records = prepare_records(
        [_signal(components=["torch"])],
        [_finding(severity="info", status="unknown")],
    )
    assert records[0]["predicted"] is False
    assert records[0]["finding_id"] is None


def test_prepare_records_prefers_block_finding():
    findings = [
        _finding(finding_id=2, severity="warn"),
        _finding(finding_id=3, severity="block"),
    ]
    records = prepare_records([_signal(components=["torch"])], findings)
    assert records[0]["finding_id"] == 3


def test_prepare_records_dedup_same_line():
    signal = _signal(components=["torch"])
    records = prepare_records([signal, signal], [_finding()])
    assert len(records) == 1


def test_summarize_counts():
    records = [
        {"signal_type": "a", "component_name": "torch", "predicted": True},
        {"signal_type": "a", "component_name": "torch", "predicted": False},
        {"signal_type": "b", "component_name": None, "predicted": True},
    ]
    result = summarize(records)
    assert result["total"] == 3
    assert result["predicted"] == 2
    assert result["by_type"] == {"a": 2, "b": 1}
    assert result["by_component"] == {"torch": 2}
