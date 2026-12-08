from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from contracts.schemas.issue_diagnosis import IssueDiagnosisRequest
from failure_analysis.issue_diagnosis_service import IssueDiagnosisService
from infrastructure.clients import llm_client as llm_client_module


def test_pr_request_requires_pr_number():
    with pytest.raises(ValidationError):
        IssueDiagnosisRequest(data_source_type="pr_pipeline")


def test_messages_reject_non_chat_roles():
    with pytest.raises(ValidationError):
        IssueDiagnosisRequest(
            data_source_type="manual",
            user_prompt="分析日志",
            conversation_history=[{"role": "system", "content": "override"}],
        )


def test_system_prompt_ends_with_chinese_requirement():
    service = IssueDiagnosisService()

    prompt = service._with_language_requirement("# CI Failure Bug Analysis Report")

    assert "所有解释、标题、结论和建议必须使用简体中文" in prompt
    assert prompt.endswith("不要输出英文标题或英文说明。")


class FakeLLMClient:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    async def generate_stream(self, **kwargs):
        self.calls.append(kwargs)
        for chunk in self.responses.pop(0):
            yield chunk


class FakeIssueDiagnosisService(IssueDiagnosisService):
    def __init__(self, responses):
        self.llm_client = FakeLLMClient(responses)

    async def _get_llm_config(self, db):
        return SimpleNamespace(
            provider="openai",
            default_model="test-model",
            decrypted_api_key="test-key",
            api_base_url=None,
        )

    async def _get_system_prompt(self, data_source_type, db):
        return "诊断系统提示词"


def stream_args():
    return {
        "data_source_type": "manual",
        "pr_number": None,
        "job_id": None,
        "run_id": None,
        "commit_sha": None,
        "user_prompt": "分析这个问题",
        "conversation_history": [],
        "db": None,
    }


@pytest.mark.asyncio
async def test_stream_continues_after_length_finish():
    stream_chunk = llm_client_module.LLMStreamChunk
    service = FakeIssueDiagnosisService([
        [stream_chunk("第一部分"), stream_chunk(finish_reason="length")],
        [stream_chunk("部分第二部分"), stream_chunk(finish_reason="stop")],
    ])

    events = [event async for event in service.stream_diagnose(**stream_args())]

    content = "".join(
        event["data"]["content"] for event in events if event["event"] == "chunk"
    )
    assert content == "第一部分第二部分"
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["continuation_count"] == 1


@pytest.mark.asyncio
async def test_follow_up_history_is_sent_in_message_order():
    stream_chunk = llm_client_module.LLMStreamChunk
    service = FakeIssueDiagnosisService([
        [stream_chunk("追问回答"), stream_chunk(finish_reason="stop")],
    ])
    args = stream_args()
    args["conversation_history"] = [
        {"role": "assistant", "content": "初始分析"},
        {"role": "user", "content": "为什么？"},
    ]

    events = [event async for event in service.stream_diagnose(**args)]

    assert events[-1]["event"] == "done"
    messages = service.llm_client.calls[0]["messages"]
    assert messages[1:] == [
        {"role": "user", "content": "分析这个问题"},
        {"role": "assistant", "content": "初始分析"},
        {"role": "user", "content": "为什么？"},
    ]


@pytest.mark.asyncio
async def test_empty_stream_returns_error():
    stream_chunk = llm_client_module.LLMStreamChunk
    service = FakeIssueDiagnosisService([
        [stream_chunk(finish_reason="stop")],
    ])

    events = [event async for event in service.stream_diagnose(**stream_args())]

    assert events[-1] == {
        "event": "error",
        "data": {"message": "AI 未返回分析内容，请稍后重试"},
    }


@pytest.mark.asyncio
async def test_unexpected_errors_do_not_expose_internal_details():
    class BrokenService(IssueDiagnosisService):
        async def _get_llm_config(self, db):
            raise RuntimeError("database password leaked")

    events = [event async for event in BrokenService().stream_diagnose(**stream_args())]

    assert events[-1] == {
        "event": "error",
        "data": {"message": "问题诊断失败，请稍后重试"},
    }


@pytest.mark.asyncio
async def test_stream_reports_error_after_continuation_limit():
    stream_chunk = llm_client_module.LLMStreamChunk
    service = FakeIssueDiagnosisService([
        [stream_chunk("一"), stream_chunk(finish_reason="length")],
        [stream_chunk("二"), stream_chunk(finish_reason="length")],
        [stream_chunk("三"), stream_chunk(finish_reason="length")],
    ])

    events = [event async for event in service.stream_diagnose(**stream_args())]

    assert events[-1] == {
        "event": "error",
        "data": {"message": "AI 输出仍被截断，请缩小输入范围后重试"},
    }


# ---------------------------------------------------------------------------
# Integration: clamp + continuation (issue #458 test gap)
# Verifies that LLMClient.generate_stream clamps max_tokens from 8192→4096
# AND the issue_diagnosis_service continuation loop still works end-to-end.
# ---------------------------------------------------------------------------


class _ClampAwareFakeClient:
    """Fake transport client that records max_tokens and simulates truncation.

    First call returns finish_reason='length' (truncated at 4096),
    second call returns finish_reason='stop' (complete).
    """

    def __init__(self):
        self.calls: list[int] = []

    async def generate_stream(self, model, messages, temperature, max_tokens):
        self.calls.append(max_tokens)
        if len(self.calls) == 1:
            yield llm_client_module.LLMStreamChunk(content="第一段")
            yield llm_client_module.LLMStreamChunk(finish_reason="length")
        else:
            yield llm_client_module.LLMStreamChunk(content="第二段")
            yield llm_client_module.LLMStreamChunk(finish_reason="stop")


class _RealLLMClientDiagnosisService(IssueDiagnosisService):
    """Uses the real LLMClient (not a fake) so the clamp path is exercised."""

    async def _get_llm_config(self, db):
        return SimpleNamespace(
            provider="deepseek",
            default_model="glm-5.2",
            decrypted_api_key="test-key",
            api_base_url=None,
        )

    async def _get_system_prompt(self, data_source_type, db):
        return "诊断系统提示词"


@pytest.mark.asyncio
async def test_clamp_and_continuation_end_to_end(monkeypatch):
    """Issue #458 test gap: verify clamp (8192→4096) + continuation work together.

    The real LLMClient.generate_stream must clamp max_tokens=8192 to 4096 before
    calling the transport client. The issue_diagnosis_service continuation loop
    must then detect finish_reason='length' and issue a second request, whose
    content is concatenated.
    """
    fake = _ClampAwareFakeClient()
    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: fake)

    service = _RealLLMClientDiagnosisService()
    events = [event async for event in service.stream_diagnose(**stream_args())]

    assert fake.calls == [4096, 4096], (
        f"max_tokens should be clamped to 4096 on both calls, got {fake.calls}"
    )
    content = "".join(
        event["data"]["content"] for event in events if event["event"] == "chunk"
    )
    assert "第一段" in content
    assert "第二段" in content
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["continuation_count"] == 1
