import asyncio
import time

import pytest

from infrastructure.clients import llm_client as llm_client_module
from infrastructure.clients.llm_client import (
    LLMClient,
    LLMError,
    LLMResult,
    LLMStreamChunk,
    OpenAIClient,
    _clamp_max_tokens,
    _is_llm_quota_exhausted,
    _looks_like_quota_exhaustion,
    _mark_llm_quota_exhausted,
    create_client,
)


@pytest.fixture(autouse=True)
def _reset_circuit_breaker():
    llm_client_module._LLM_QUOTA_EXHAUSTED_UNTIL = 0.0
    yield
    llm_client_module._LLM_QUOTA_EXHAUSTED_UNTIL = 0.0


def test_create_client_supports_deepseek_openai_compatible_api():
    client = create_client(
        provider="deepseek",
        api_key="test-key",
        api_base="https://api.deepseek.com/v1",
    )

    assert isinstance(client, OpenAIClient)
    assert client.api_key == "test-key"
    assert client.api_base == "https://api.deepseek.com/v1"


def test_clamp_max_tokens_caps_oversized_value():
    assert _clamp_max_tokens(16384) == 4096
    assert _clamp_max_tokens(8192) == 4096


def test_clamp_max_tokens_keeps_within_limit():
    assert _clamp_max_tokens(4096) == 4096
    assert _clamp_max_tokens(500) == 500


def test_clamp_max_tokens_non_positive_falls_back_to_default():
    assert _clamp_max_tokens(0) == 4096
    assert _clamp_max_tokens(-1) == 4096


def test_llm_client_generate_clamps_max_tokens(monkeypatch):
    captured = {}

    class FakeClient:
        async def generate(self, model, messages, temperature, max_tokens):
            captured["max_tokens"] = max_tokens
            return LLMResult(content="ok", prompt_tokens=1, completion_tokens=1, generation_time=0)

    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: FakeClient())

    client = LLMClient()
    asyncio.run(
        client.generate(
            provider="deepseek",
            model="glm-5.2",
            api_key="k",
            system_prompt="s",
            user_prompt="u",
            max_tokens=16384,
        )
    )
    assert captured["max_tokens"] == 4096


def test_llm_client_generate_stream_clamps_max_tokens(monkeypatch):
    captured = {}

    class FakeClient:
        async def generate_stream(self, model, messages, temperature, max_tokens):
            captured["max_tokens"] = max_tokens
            yield LLMStreamChunk(content="x", finish_reason="stop")

    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: FakeClient())

    async def run():
        client = LLMClient()
        async for _ in client.generate_stream(
            provider="deepseek",
            model="glm-5.2",
            api_key="k",
            system_prompt="s",
            user_prompt="u",
            max_tokens=8192,
        ):
            pass

    asyncio.run(run())
    assert captured["max_tokens"] == 4096


def test_looks_like_quota_exhaustion_matches_forbidden_signals():
    assert _looks_like_quota_exhaustion("Consumer is forbidden")
    assert _looks_like_quota_exhaustion("403 Forbidden")
    assert _looks_like_quota_exhaustion("rate limit exceeded")


def test_looks_like_quota_exhaustion_ignores_unrelated_errors():
    assert not _looks_like_quota_exhaustion("timeout of 30s")
    assert not _looks_like_quota_exhaustion("connection error")


def test_circuit_breaker_opens_and_recovers():
    assert not _is_llm_quota_exhausted()
    _mark_llm_quota_exhausted()
    assert _is_llm_quota_exhausted()
    llm_client_module._LLM_QUOTA_EXHAUSTED_UNTIL = time.monotonic() - 1
    assert not _is_llm_quota_exhausted()


def test_llm_client_generate_raises_when_circuit_open():
    llm_client_module._LLM_QUOTA_EXHAUSTED_UNTIL = time.monotonic() + 9999
    client = LLMClient()
    with pytest.raises(LLMError, match="circuit breaker"):
        asyncio.run(
            client.generate(provider="deepseek", model="glm-5.2", api_key="k", max_tokens=100)
        )


def test_llm_client_generate_trips_circuit_on_403(monkeypatch):
    class FakeClient:
        async def generate(self, model, messages, temperature, max_tokens):
            raise LLMError("LLM API 调用失败（APIError: Consumer is forbidden）")

    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: FakeClient())
    client = LLMClient()
    with pytest.raises(LLMError):
        asyncio.run(
            client.generate(provider="deepseek", model="glm-5.2", api_key="k", max_tokens=100)
        )
    assert _is_llm_quota_exhausted()


def test_llm_client_generate_does_not_trip_on_unrelated_error(monkeypatch):
    class FakeClient:
        async def generate(self, model, messages, temperature, max_tokens):
            raise LLMError("LLM API 调用失败（Timeout）")

    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: FakeClient())
    client = LLMClient()
    with pytest.raises(LLMError):
        asyncio.run(
            client.generate(provider="deepseek", model="glm-5.2", api_key="k", max_tokens=100)
        )
    assert not _is_llm_quota_exhausted()


def test_llm_client_generate_stream_trips_circuit_on_403(monkeypatch):
    class FakeClient:
        async def generate_stream(self, model, messages, temperature, max_tokens):
            raise LLMError("LLM API 调用失败（APIError: 403 Forbidden）")
            yield  # marker so the function is an async generator

    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: FakeClient())
    client = LLMClient()

    async def run():
        async for _ in client.generate_stream(
            provider="deepseek", model="glm-5.2", api_key="k", max_tokens=100
        ):
            pass

    with pytest.raises(LLMError):
        asyncio.run(run())
    assert _is_llm_quota_exhausted()


def test_llm_client_generate_stream_raises_when_circuit_open():
    llm_client_module._LLM_QUOTA_EXHAUSTED_UNTIL = time.monotonic() + 9999
    client = LLMClient()

    async def run():
        async for _ in client.generate_stream(
            provider="deepseek", model="glm-5.2", api_key="k", max_tokens=100
        ):
            pass

    with pytest.raises(LLMError, match="circuit breaker"):
        asyncio.run(run())


def test_llm_client_generate_returns_result_when_circuit_closed(monkeypatch):
    class FakeClient:
        async def generate(self, model, messages, temperature, max_tokens):
            return LLMResult(content="ok", prompt_tokens=1, completion_tokens=1, generation_time=0)

    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: FakeClient())
    client = LLMClient()
    result = asyncio.run(
        client.generate(provider="deepseek", model="glm-5.2", api_key="k", max_tokens=100)
    )
    assert result.content == "ok"


def test_llm_result_finish_reason_defaults_to_none():
    r = LLMResult(content="x", prompt_tokens=1, completion_tokens=1, generation_time=0)
    assert r.finish_reason is None


def test_llm_result_finish_reason_preserved():
    r = LLMResult(
        content="x", prompt_tokens=1, completion_tokens=1, generation_time=0,
        finish_reason="length",
    )
    assert r.finish_reason == "length"


def test_llm_client_generate_passes_messages_when_provided(monkeypatch):
    captured = {}

    class FakeClient:
        async def generate(self, model, messages, temperature, max_tokens):
            captured["messages"] = messages
            return LLMResult(content="ok", prompt_tokens=1, completion_tokens=1, generation_time=0)

    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: FakeClient())
    client = LLMClient()
    custom_messages = [
        {"role": "system", "content": "sys"},
        {"role": "user", "content": "first"},
        {"role": "assistant", "content": "partial"},
        {"role": "user", "content": "continue"},
    ]
    asyncio.run(
        client.generate(
            provider="deepseek",
            model="glm-5.2",
            api_key="k",
            messages=custom_messages,
        )
    )
    assert captured["messages"] is custom_messages


def test_llm_client_generate_propagates_finish_reason(monkeypatch):
    class FakeClient:
        async def generate(self, model, messages, temperature, max_tokens):
            return LLMResult(
                content="truncated",
                prompt_tokens=1,
                completion_tokens=4096,
                generation_time=0,
                finish_reason="length",
            )

    monkeypatch.setattr(llm_client_module, "create_client", lambda *a, **k: FakeClient())
    client = LLMClient()
    result = asyncio.run(
        client.generate(provider="deepseek", model="glm-5.2", api_key="k", max_tokens=100)
    )
    assert result.finish_reason == "length"
