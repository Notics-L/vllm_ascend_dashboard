"""Generic HTTPS connectivity probe for OpenAI-compatible and Anthropic Messages endpoints."""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Literal

import httpx

ApiProtocol = Literal["openai-completions", "anthropic-messages"]

PROBE_TIMEOUT_SECONDS = 20.0


@dataclass(frozen=True)
class LLMConnectivityResult:
    ok: bool
    latency_ms: int
    status_code: int | None
    model: str
    message: str

    def to_dict(self) -> dict[str, object]:
        return {
            "ok": self.ok,
            "latencyMs": self.latency_ms,
            "statusCode": self.status_code,
            "model": self.model,
            "message": self.message,
        }


def _build_endpoint(api: ApiProtocol, base_url: str) -> str:
    cleaned = base_url.strip().rstrip("/")
    if api == "anthropic-messages":
        if cleaned.endswith("/messages"):
            return cleaned
        if cleaned.endswith("/v1"):
            return f"{cleaned}/messages"
        return f"{cleaned}/v1/messages"
    if cleaned.endswith("/chat/completions"):
        return cleaned
    return f"{cleaned}/chat/completions"


def _extract_error_detail(response: httpx.Response, secret: str) -> str:
    detail = ""
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict):
                detail = str(err.get("message") or err.get("type") or "").strip()
            elif isinstance(err, str):
                detail = err.strip()
            if not detail:
                detail = str(payload.get("message") or payload.get("detail") or "").strip()
    except ValueError:
        detail = response.text.strip()
    if secret and detail:
        detail = detail.replace(secret, "***")
    return detail[:240]


def _status_summary(status_code: int, detail: str) -> str:
    prefix_map = {
        400: "请求参数被上游拒绝",
        401: "鉴权失败，请检查 API Key",
        403: "无权限访问该模型或接口",
        404: "接口地址或模型不存在",
        429: "触发限流或额度不足",
    }
    prefix = prefix_map.get(status_code) or (
        "上游服务内部错误" if status_code >= 500 else "模型接口返回异常"
    )
    return f"{prefix} (HTTP {status_code}){f'：{detail}' if detail else ''}"


async def probe_llm_connectivity(
    *,
    api: ApiProtocol,
    base_url: str,
    model: str,
    api_key: str,
    timeout_seconds: float = PROBE_TIMEOUT_SECONDS,
) -> LLMConnectivityResult:
    """Send a minimal inference request to verify endpoint reachability, auth, and model ID."""
    endpoint = _build_endpoint(api, base_url)
    started = time.monotonic()

    if api == "anthropic-messages":
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
        }
        body: dict[str, object] = {
            "model": model,
            "max_tokens": 16,
            "messages": [{"role": "user", "content": "Reply with OK"}],
        }
    else:
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        body = {
            "model": model,
            "max_tokens": 16,
            "temperature": 0,
            "messages": [{"role": "user", "content": "Reply with OK"}],
        }

    try:
        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            response = await client.post(endpoint, headers=headers, json=body)
            # Some newer OpenAI-compatible models require ``max_completion_tokens`` instead of ``max_tokens``.
            if (
                api == "openai-completions"
                and response.status_code == 400
                and "max_completion_tokens" in response.text
            ):
                fallback_body = {
                    "model": model,
                    "max_completion_tokens": 16,
                    "messages": [{"role": "user", "content": "Reply with OK"}],
                }
                response = await client.post(endpoint, headers=headers, json=fallback_body)
    except httpx.TimeoutException:
        elapsed = int((time.monotonic() - started) * 1000)
        return LLMConnectivityResult(
            ok=False,
            latency_ms=elapsed,
            status_code=None,
            model=model,
            message=f"连接超时（超过 {int(timeout_seconds)} 秒），请检查网络或 API 地址",
        )
    except httpx.ConnectError as exc:
        elapsed = int((time.monotonic() - started) * 1000)
        reason = str(exc).replace(api_key, "***")[:180] if api_key else str(exc)[:180]
        return LLMConnectivityResult(
            ok=False,
            latency_ms=elapsed,
            status_code=None,
            model=model,
            message=f"无法连接到模型服务：{reason}",
        )
    except httpx.HTTPError as exc:
        elapsed = int((time.monotonic() - started) * 1000)
        reason = str(exc).replace(api_key, "***")[:180] if api_key else str(exc)[:180]
        return LLMConnectivityResult(
            ok=False,
            latency_ms=elapsed,
            status_code=None,
            model=model,
            message=f"请求异常：{reason}",
        )

    elapsed = int((time.monotonic() - started) * 1000)
    if 200 <= response.status_code < 300:
        return LLMConnectivityResult(
            ok=True,
            latency_ms=elapsed,
            status_code=response.status_code,
            model=model,
            message=f"连通测试成功（耗时 {elapsed} ms）",
        )

    detail = _extract_error_detail(response, api_key)
    return LLMConnectivityResult(
        ok=False,
        latency_ms=elapsed,
        status_code=response.status_code,
        model=model,
        message=_status_summary(response.status_code, detail),
    )
