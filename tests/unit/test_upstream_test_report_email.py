"""上游测试周报邮件：上下文口径与 HTML 渲染测试。"""
from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from upstream_test import service as upstream_service
from upstream_test.report_email import render_report_email
from upstream_test.service import UpstreamTestService


class _FakeResult:
    def __init__(self, value=None, rows=None):
        self._value = value
        self._rows = rows or []

    def scalar_one(self):
        return self._value

    def scalar_one_or_none(self):
        return self._value

    def scalars(self):
        return self

    def all(self):
        return self._rows


class _FakeSession:
    def __init__(self, issue_count: int = 0, history: list[dict] | None = None):
        self.issue_count = issue_count
        self.history = history or []

    async def execute(self, _statement):
        return _FakeResult(self.issue_count, self.history)


def _snapshot():
    return SimpleNamespace(
        id=1,
        source_repo="vllm-ascend/upstream-test",
        fetched_at=datetime(2026, 12, 29, 2, 0, tzinfo=UTC),
        status="success",
        weekly_file="upstream_cases_20261221082117.csv",
        weekly_summary={"total": 10, "passed": 6, "failed": 2, "skipped": 1, "unknown": 1},
        weekly_failure_reasons=[{"reason": "无法执行-后端", "count": 4}],
        version_name="v0.35.0",
        version_file="v0.35.0.csv",
        previous_version_name="v0.34.0",
        version_summary={"total": 4, "passed": 1, "failed": 1, "skipped": 2, "unknown": 0},
        version_failure_reasons=[],
        issue_summary={"open": 3, "resolved": 2, "other": 1},
        issue_added_count=1,
        upstream_tests={"available": True, "version": "v0.35.0", "count": 100},
        local_case_summary={
            "files": [
                {
                    "file": "v0.34.0.csv",
                    "version": "v0.34.0",
                    "total": 8,
                    "passed": 4,
                    "failed": 2,
                    "skipped": 1,
                    "unknown": 1,
                },
                {
                    "file": "local.csv",
                    "version": "local",
                    "total": 5,
                    "passed": 2,
                    "failed": 1,
                    "skipped": 1,
                    "unknown": 1,
                },
            ]
        },
        ci_summary={
            "available": True,
            "workflow_name": "E2E-upstream",
            "latest": {
                "run_number": 208,
                "conclusion": "failure",
                "created_at": "2026-12-06T16:46:24Z",
                "html_url": "https://example.test/run/208",
            },
        },
        weekly_cases=[{"test_path": "tests/a.py"}, {"test_path": "tests/b.py"}],
        version_cases=[
            {"test_path": "tests/a.py", "status": "passed"},
            {"test_path": "tests/b.py", "status": "passed"},
            {"test_path": "tests/c.py", "status": "passed"},
            {"test_path": "tests/d.py", "status": "failed"},
        ],
        issues=[
            {
                "state": "open",
                "issue_number": 101,
                "issue_url": "https://github.com/example/repo/issues/101",
                "test_path": "tests/c.py",
                "impact_level": "高",
                "impact": "影响说明",
                "issue_title": "标题",
            },
            {
                "state": "resolved",
                "issue_number": 102,
                "test_path": "tests/d.py",
            },
        ],
    )


def _context(**overrides) -> dict:
    context = {
        "version": "v0.35.0",
        "previous_version": "v0.34.0",
        "report_date": "2026-12-29",
        "fetched_at_text": "2026-12-29 10:00",
        "source_repo": "vllm-ascend/upstream-test",
        "dashboard_link": "http://123.57.0.174/upstream-test",
        "conclusion": "一句话结论：需迁移率 12.0%。",
        "migration": {
            "weekly": 10,
            "pending": 2,
            "numerator": 12,
            "denominator": 100,
            "rate_text": "12.0%",
        },
        "upstream": {"available": True, "count": 100, "reason": None},
        "upstream_delta_text": "+10",
        "weekly": {
            "file": "upstream_cases_20261221082117.csv",
            "summary": {"total": 10, "passed": 6, "failed": 2, "skipped": 1, "unknown": 1},
            "failure_reasons": [{"reason": "无法执行-后端", "count": 4}],
            "issue_count": 2,
        },
        "version_info": {
            "name": "v0.35.0",
            "previous_name": "v0.34.0",
            "summary": {"total": 4, "passed": 1, "failed": 1, "skipped": 2, "unknown": 0},
            "failure_reasons": [],
        },
        "issues": {
            "summary": {"open": 3, "resolved": 2, "other": 1},
            "added_count": 1,
            "version_issues": [
                {
                    "issue_number": 101,
                    "issue_url": "https://github.com/example/repo/issues/101",
                    "test_path": "tests/c.py",
                    "impact_level": "高",
                    "impact": "影响说明",
                }
            ],
        },
        "ci": {
            "available": True,
            "workflow_name": "E2E-upstream",
            "latest": {
                "run_number": 208,
                "conclusion": "failure",
                "created_at": "2026-12-06T16:46:24Z",
                "html_url": "https://example.test/run/208",
            },
        },
        "version_trend": [],
        "upstream_history": [],
    }
    context.update(overrides)
    return context


def test_render_report_email_contains_all_sections_and_escapes_risks() -> None:
    subject, html = render_report_email(
        _context(),
        [
            {
                "risk": "<script>alert(1)</script>",
                "owner": "张三",
                "due_date": "2027-01-15",
            }
        ],
    )

    assert "v0.35.0" in subject
    assert "1 项风险" in subject
    for title in (
        "风险",
        "本版新增用例情况",
        "本周 CI 执行情况",
        "当前全量 issue 情况",
        "历史版本趋势",
    ):
        assert title in html
    assert "vLLM 上游用例昇腾执行情况 · v0.35.0" in html
    assert "vLLM Ascend · 上游测试周报" not in html
    assert "总览</h3>" not in html
    assert "上游用例规模与增减" not in html
    assert "text-align:right" not in html.split("一句话结论")[-1]
    # 整体左对齐、贴左上角，不再居中
    assert "margin:0 auto" not in html
    assert "max-width:920px;margin:0;" in html
    assert "需迁移率" in html and "12.0%" in html
    # 「请勿直接回复」移到页头标题下方，只出现一次
    assert html.count("请勿直接回复") == 1
    assert html.index("请勿直接回复") < html.index("数据时间")
    # 数据时间行右侧展示看板详情链接
    assert "详情见" in html
    assert 'href="http://123.57.0.174/upstream-test"' in html
    assert ">123.57.0.174/upstream-test</a>" in html
    # 标题区的数据时间与详情链接必须显式白色，避免邮件客户端表格单元格回退成黑色
    assert 'color:#ffffff;opacity:.85;">数据时间' in html
    assert 'color:#ffffff;text-decoration:underline;">123.57.0.174/upstream-test</a>' in html
    assert "#101" in html and "影响说明" in html
    assert "<script>alert(1)</script>" not in html
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html
    assert "张三" in html and "2027-01-15" in html


def test_render_report_email_omits_risk_section_without_risks() -> None:
    subject, html = render_report_email(_context(), [])

    assert "项风险" not in subject
    assert "<h3" in html
    assert "风险" not in html.split("本版新增用例情况")[0].replace("需迁移率", "")


def test_render_report_email_lists_top_ten_reasons_with_note() -> None:
    reasons = [
        {"reason": f"很长的原因分类-{index}-" + "长" * 60, "count": index + 1}
        for index in range(12)
    ]
    context = _context()
    context["weekly"] = {**context["weekly"], "failure_reasons": reasons}

    _, html = render_report_email(context, [])

    for item in reasons[:10]:
        assert item["reason"] in html
    assert reasons[-1]["reason"] not in html
    assert "仅显示前 10 类（共 12 类）" in html


@pytest.mark.asyncio
async def test_report_context_computes_migration_rate_and_issues() -> None:
    service = UpstreamTestService(_FakeSession(issue_count=2))
    history = [
        {"version": "v0.34.0", "count": 90, "delta": None},
        {"version": "v0.35.0", "count": 100, "delta": 10},
    ]

    context = await service._report_context(_snapshot(), history)

    # 只统计「本版通过、且不在本周 CI 集合里」的用例：c 通过待迁入；d 未通过不计
    assert context["migration"] == {
        "weekly": 10,
        "pending": 1,
        "numerator": 11,
        "denominator": 100,
        "rate_text": "11.0%",
    }
    assert context["upstream_delta_text"] == "+10"
    assert context["weekly"]["issue_count"] == 2
    # 只把与最新版本用例关联的未关闭 issue 纳入「本版新增 issue」
    assert [item["issue_number"] for item in context["issues"]["version_issues"]] == [101]
    assert context["issues"]["added_count"] == 1
    # 历史版本按语义排序，local 排最前
    assert [row["version"] for row in context["version_trend"]] == ["local", "v0.34.0"]
    assert "需迁移率 11.0%" in context["conclusion"]
    assert "VLLM" not in context["conclusion"]


@pytest.mark.asyncio
async def test_report_context_keeps_full_failure_reasons() -> None:
    snapshot = _snapshot()
    long_analysis = "超长分析文本" * 20
    snapshot.version_cases = [
        {"test_path": "tests/a.py", "status": "passed"},
        {"test_path": "tests/d.py", "status": "failed", "category": "C" * 80},
        {"test_path": "tests/e.py", "status": "failed", "category": None, "analysis": long_analysis},
        {"test_path": "tests/f.py", "status": "failed", "category": "无法执行-后端"},
        {"test_path": "tests/g.py", "status": "failed", "category": "无法执行-后端"},
        {"test_path": "tests/h.py", "status": "failed", "category": "无法执行-权限"},
    ] + [
        {"test_path": f"tests/r{index}.py", "status": "failed", "category": f"原因{index}"}
        for index in range(10)
    ]
    service = UpstreamTestService(_FakeSession(issue_count=0))

    context = await service._report_context(snapshot, [])

    reasons = {item["reason"]: item["count"] for item in context["version_info"]["failure_reasons"]}
    assert "C" * 80 in reasons
    assert long_analysis in reasons
    assert sum(reasons.values()) == 15
    assert len(reasons) == 14
    # 「无法执行」开头的原因排在最前面，同类按数量从多到少
    ordered = context["version_info"]["failure_reasons"]
    assert [item["reason"] for item in ordered[:2]] == ["无法执行-后端", "无法执行-权限"]
    assert ordered[0]["count"] == 2


@pytest.mark.asyncio
async def test_send_report_email_uses_configured_smtp(monkeypatch) -> None:
    snapshot = _snapshot()
    service = UpstreamTestService(_FakeSession(issue_count=2))
    captured: dict = {}

    async def latest_snapshot():
        return snapshot

    async def upstream_history(_current):
        return [{"version": "v0.35.0", "count": 100, "delta": None}]

    async def fake_smtp_config(_db):
        return {
            "smtp_host": "smtp.example.test",
            "smtp_port": 465,
            "smtp_username": "user",
            "smtp_password": "secret",
            "smtp_use_tls": True,
            "from_email": "from@example.test",
        }

    async def fake_send_email(**kwargs):
        captured.update(kwargs)
        return {"success": True, "error": None}

    monkeypatch.setattr(service, "_latest_snapshot", latest_snapshot)
    monkeypatch.setattr(service, "_upstream_history", upstream_history)
    monkeypatch.setattr(upstream_service, "get_smtp_config", fake_smtp_config)
    monkeypatch.setattr(upstream_service, "send_email", fake_send_email)

    result = await service.send_report_email(
        recipients=["to@example.test"],
        risks=[{"risk": "风险A", "owner": "张三", "due_date": "2027-01-15"}],
    )

    assert result["success"] is True
    assert result["recipients"] == ["to@example.test"]
    assert "v0.35.0" in result["subject"]
    assert captured["html_content"].count("风险A") == 1
    assert captured["smtp_host"] == "smtp.example.test"
    assert captured["smtp_port"] == 465
    assert captured["recipients"] == ["to@example.test"]


@pytest.mark.asyncio
async def test_send_report_email_reports_missing_smtp(monkeypatch) -> None:
    snapshot = _snapshot()
    service = UpstreamTestService(_FakeSession(issue_count=2))

    async def latest_snapshot():
        return snapshot

    async def upstream_history(_current):
        return []

    async def fake_smtp_config(_db):
        return {"smtp_host": ""}

    monkeypatch.setattr(service, "_latest_snapshot", latest_snapshot)
    monkeypatch.setattr(service, "_upstream_history", upstream_history)
    monkeypatch.setattr(upstream_service, "get_smtp_config", fake_smtp_config)

    result = await service.send_report_email(recipients=["to@example.test"], risks=[])

    assert result["success"] is False
    assert "SMTP 未配置" in result["error"]
