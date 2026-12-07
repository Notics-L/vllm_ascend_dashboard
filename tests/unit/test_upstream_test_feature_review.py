"""特性覆盖视察：prompt 构造、模型输出解析与证据拼装测试。"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

import upstream_test.service as upstream_service
from upstream_test.feature_review import (
    MAX_PROMPT_PATHS,
    MAX_SELECTED,
    build_evidence,
    build_report_prompt,
    build_selection_prompt,
    normalize_feature,
    parse_report,
    parse_selection,
)
from upstream_test.landscape import LANDSCAPE_SCHEMA
from upstream_test.service import UpstreamTestService

# ---------------------------------------------------------------------------
# 纯函数
# ---------------------------------------------------------------------------

def test_normalize_feature_strips_and_rejects_bad_input() -> None:
    assert normalize_feature("  v1/messages  ") == "v1/messages"
    assert normalize_feature("v1  messages") == "v1 messages"
    with pytest.raises(ValueError):
        normalize_feature("   ")
    with pytest.raises(ValueError):
        normalize_feature("x" * 121)


def test_selection_prompt_contains_feature_and_all_paths() -> None:
    paths = [f"tests/v1/test_{i}.py" for i in range(5)]
    system_prompt, user_prompt = build_selection_prompt("v1/messages", "v0.34.0", paths)

    assert "v1/messages" in user_prompt
    assert "v0.34.0" in user_prompt
    assert all(path in user_prompt for path in paths)
    assert "matched_paths" in system_prompt


def test_selection_prompt_caps_the_path_list() -> None:
    paths = [f"tests/x/test_{i}.py" for i in range(MAX_PROMPT_PATHS + 10)]
    _, user_prompt = build_selection_prompt("feature", None, paths)

    assert paths[0] in user_prompt
    assert paths[MAX_PROMPT_PATHS] not in user_prompt


def test_parse_selection_keeps_only_real_paths() -> None:
    valid = ["tests/a.py", "tests/b.py"]
    content = json.dumps(
        {
            "feature_interpretation": "Anthropic Messages API",
            "matched_paths": ["tests/a.py", "tests/ghost.py", "tests/a.py", "tests/b.py"],
            "confidence": "HIGH",
        }
    )

    result = parse_selection(content, valid)

    assert result["paths"] == ["tests/a.py", "tests/b.py"]
    assert result["interpretation"] == "Anthropic Messages API"
    assert result["confidence"] == "high"


def test_parse_selection_handles_fenced_json_and_bad_confidence() -> None:
    content = '```json\n{"matched_paths": ["tests/a.py"], "confidence": "sure"}\n```'

    result = parse_selection(content, ["tests/a.py"])

    assert result["paths"] == ["tests/a.py"]
    assert result["confidence"] == "medium"


def test_parse_selection_keeps_more_than_thirty_cases() -> None:
    """大特性可能涉及几十条用例，不能像早期实现那样截到 30 条。"""
    valid = [f"tests/v1/test_{i}.py" for i in range(50)]
    result = parse_selection(json.dumps({"matched_paths": valid}), valid)

    assert len(result["paths"]) == 50
    assert result["reported_total"] == 50
    assert result["truncated"] is False


def test_parse_selection_truncates_and_tolerates_garbage() -> None:
    valid = [f"tests/{i}.py" for i in range(MAX_SELECTED + 5)]
    content = json.dumps({"matched_paths": valid})

    result = parse_selection(content, valid)

    assert len(result["paths"]) == MAX_SELECTED
    assert result["reported_total"] == MAX_SELECTED + 5
    assert result["truncated"] is True
    assert parse_selection("not json", valid)["paths"] == []
    assert parse_selection("", valid)["paths"] == []


def test_build_evidence_merges_status_and_issues() -> None:
    case_rows = [
        SimpleNamespace(
            scope="weekly",
            test_path="tests/a.py",
            status="failed",
            category="后端未适配",
            analysis="昇腾不支持",
            snippet=None,
        ),
        SimpleNamespace(
            scope="version",
            test_path="tests/a.py",
            status="passed",
            category=None,
            analysis=None,
            snippet=None,
        ),
    ]
    issue_rows = [
        SimpleNamespace(
            test_path="tests/a.py",
            issue_number=12,
            issue_title="case failed",
            state="open",
            issue_url="https://example/12",
        ),
        # 同一个 issue 重复出现只保留一次
        SimpleNamespace(
            test_path="tests/a.py",
            issue_number=12,
            issue_title="case failed",
            state="open",
            issue_url="https://example/12",
        ),
    ]

    evidence = build_evidence(["tests/a.py", "tests/b.py"], case_rows, issue_rows)

    assert [item["path"] for item in evidence] == ["tests/a.py", "tests/b.py"]
    assert evidence[0]["weekly"]["status"] == "failed"
    assert evidence[0]["version"]["status"] == "passed"
    assert len(evidence[0]["issues"]) == 1
    # 没有执行记录/issue 的用例也要保留，页面才能显示"未纳入"
    assert evidence[1]["weekly"] is None
    assert evidence[1]["issues"] == []


def test_report_prompt_includes_evidence() -> None:
    evidence = [
        {
            "path": "tests/a.py",
            "weekly": {"status": "failed", "category": "后端未适配", "analysis": "不支持"},
            "version": None,
            "issues": [
                {"number": 12, "title": "bug", "state": "open", "url": "u"}
            ],
        }
    ]
    system_prompt, user_prompt = build_report_prompt("v1/messages", "Messages API", "v0.34.0", evidence)

    assert "v1/messages" in user_prompt
    assert "Messages API" in user_prompt
    assert "tests/a.py" in user_prompt
    assert "后端未适配" in user_prompt
    assert "#12" in user_prompt
    assert "coverage_gaps" in system_prompt


def test_parse_report_normalizes_and_filters() -> None:
    valid = ["tests/a.py"]
    content = json.dumps(
        {
            "summary": "总体还行",
            "cases": [
                {"path": "tests/a.py", "involvement": "测协议转换"},
                {"path": "tests/ghost.py", "involvement": "不该出现"},
            ],
            "problems": [
                {"title": "未纳入 CI", "detail": "没有任务", "severity": "critical"},
                {"title": ""},
            ],
            "coverage_gaps": ["流式路径缺失", ""],
            "conclusion": "有缺口",
        }
    )

    report = parse_report(content, valid)

    assert report["summary"] == "总体还行"
    assert report["involvements"] == {"tests/a.py": "测协议转换"}
    assert report["problems"] == [
        {"title": "未纳入 CI", "detail": "没有任务", "severity": "medium"}
    ]
    assert report["gaps"] == ["流式路径缺失"]
    assert report["conclusion"] == "有缺口"


# ---------------------------------------------------------------------------
# 服务编排
# ---------------------------------------------------------------------------

def _scalar(value):
    return SimpleNamespace(scalar_one_or_none=lambda: value)


def _rows(rows):
    return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: rows))


class _QueueSession:
    """按顺序返回预设查询结果，模拟快照/缓存/提供商/明细查询。"""

    def __init__(self, results):
        self._results = list(results)
        self.added: list[object] = []

    async def execute(self, _statement):
        return self._results.pop(0)

    def add(self, obj) -> None:
        self.added.append(obj)

    async def commit(self) -> None:
        return None


def _snapshot():
    return SimpleNamespace(
        id=7,
        version_name="v0.34.0",
        upstream_tests={"version": "v0.34.0", "commit_sha": "sha-34"},
    )


def _cache(paths):
    return SimpleNamespace(
        version="v0.34.0",
        payload={"schema": LANDSCAPE_SCHEMA, "paths": paths},
    )


class _FakeLLM:
    def __init__(self):
        self.calls: list[dict] = []

    async def generate(self, **kwargs):
        self.calls.append(kwargs)
        if len(self.calls) == 1:
            content = json.dumps(
                {
                    "feature_interpretation": "Anthropic Messages API",
                    "matched_paths": ["tests/entrypoints/anthropic/test_messages.py"],
                    "confidence": "high",
                }
            )
        else:
            content = json.dumps(
                {
                    "summary": "覆盖一般",
                    "cases": [
                        {
                            "path": "tests/entrypoints/anthropic/test_messages.py",
                            "involvement": "验证 /v1/messages 协议转换",
                        }
                    ],
                    "problems": [
                        {"title": "用例失败", "detail": "后端未适配", "severity": "high"}
                    ],
                    "coverage_gaps": ["流式未覆盖"],
                    "conclusion": "存在缺口",
                }
            )
        return SimpleNamespace(content=content)


@pytest.mark.asyncio
async def test_feature_review_runs_two_stage_llm_and_merges_evidence(monkeypatch) -> None:
    path = "tests/entrypoints/anthropic/test_messages.py"
    case_row = SimpleNamespace(
        scope="weekly",
        test_path=path,
        status="failed",
        category="后端未适配",
        analysis="昇腾缺少实现",
        snippet=None,
    )
    issue_row = SimpleNamespace(
        test_path=path,
        issue_number=88,
        issue_title="[Bug] messages failed",
        state="open",
        issue_url="https://example/88",
    )
    provider = SimpleNamespace(
        provider="openai",
        default_model="gpt-test",
        api_base_url=None,
        decrypted_api_key="k",
        enabled=True,
        is_active=True,
    )
    session = _QueueSession(
        [
            _scalar(_snapshot()),
            _scalar(_cache([path])),
            _scalar(provider),
            _rows([case_row]),
            _rows([issue_row]),
        ]
    )
    llm = _FakeLLM()
    monkeypatch.setattr(upstream_service, "LLMClient", lambda: llm)

    result = await UpstreamTestService(session).get_feature_review("v1/messages")

    assert result["available"] is True
    assert result["feature"] == "v1/messages"
    assert result["model"] == "gpt-test"
    assert result["summary"] == "覆盖一般"
    assert result["reported_total"] == 1
    assert result["truncated"] is False
    assert result["problems"][0]["severity"] == "high"
    assert result["gaps"] == ["流式未覆盖"]
    assert len(result["cases"]) == 1
    case = result["cases"][0]
    # 执行状态来自数据库，涉及情况来自大模型
    assert case["weekly"]["status"] == "failed"
    assert case["involvement"] == "验证 /v1/messages 协议转换"
    assert case["issues"][0]["number"] == 88
    # 两次调用：先挑用例、再写报告
    assert len(llm.calls) == 2
    assert path in llm.calls[0]["user_prompt"]
    assert "#88" in llm.calls[1]["user_prompt"]


@pytest.mark.asyncio
async def test_feature_review_requires_an_active_llm_provider(monkeypatch) -> None:
    session = _QueueSession(
        [
            _scalar(_snapshot()),
            _scalar(_cache(["tests/a.py"])),
            _scalar(None),
        ]
    )
    monkeypatch.setattr(upstream_service, "LLMClient", lambda: _FakeLLM())

    result = await UpstreamTestService(session).get_feature_review("v1/messages")

    assert result["available"] is False
    assert "未配置可用的大模型" in result["reason"]


@pytest.mark.asyncio
async def test_feature_review_rejects_empty_feature() -> None:
    result = await UpstreamTestService(_QueueSession([])).get_feature_review("   ")

    assert result["available"] is False
    assert "请输入" in result["reason"]
