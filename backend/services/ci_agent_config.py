"""Standalone DSH (DeepSeek Harness) Agent configuration for CI failure analysis."""

from __future__ import annotations

import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from failure_analysis.dsh import run_ci_dsh_session
from infrastructure.clients.llm_connectivity import probe_llm_connectivity
from infrastructure.core.security import decrypt_api_key, encrypt_api_key
from infrastructure.persistence.models import ProjectDashboardConfig

CI_AGENT_CONFIG_KEY = "ci_agent_config"

ApiProtocol = Literal["openai-completions", "anthropic-messages"]

DEFAULT_CI_AGENT_CONFIG: dict[str, Any] = {
    "provider": "ci-model",
    "api": "openai-completions",
    "baseURL": "",
    "model": "",
    "maxTokens": 16384,
    "automatic": False,
    "automaticEnabledAt": None,
}


class CIAgentConfigResponse(BaseModel):
    provider: str = "ci-model"
    api: ApiProtocol = "openai-completions"
    baseURL: str = ""
    model: str = ""
    maxTokens: int = Field(default=16384, ge=1, le=1048576)
    automatic: bool = False
    automaticEnabledAt: str | None = None
    keyConfigured: bool = False


class CIAgentConfigUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    provider: str = Field(default="ci-model", pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
    api: ApiProtocol = "openai-completions"
    baseURL: str = Field(default="", max_length=500)
    model: str = Field(default="", max_length=200)
    maxTokens: int = Field(default=16384, ge=1, le=1048576)
    automatic: bool = False
    apiKey: SecretStr | None = Field(default=None, max_length=4096)

    @field_validator("baseURL")
    @classmethod
    def check_endpoint(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            return ""
        parsed = urlparse(cleaned)
        if (
            parsed.scheme != "https"
            or not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("模型地址须为 HTTPS，且不包含账号、密码或查询参数")
        return cleaned.rstrip("/")


async def _load_raw_ci_agent_config(db: AsyncSession) -> dict[str, Any]:
    stmt = select(ProjectDashboardConfig).where(
        ProjectDashboardConfig.config_key == CI_AGENT_CONFIG_KEY
    )
    row = (await db.execute(stmt)).scalar_one_or_none()
    if row and isinstance(row.config_value, dict):
        return dict(row.config_value)
    return {}


def _parse_utc_naive(raw: Any) -> datetime | None:
    if isinstance(raw, datetime):
        if raw.tzinfo is not None:
            return raw.astimezone(UTC).replace(tzinfo=None)
        return raw
    if isinstance(raw, str):
        cleaned = raw.strip()
        if not cleaned:
            return None
        try:
            parsed = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is not None:
            return parsed.astimezone(UTC).replace(tzinfo=None)
        return parsed
    return None


def _to_public_response(stored: dict[str, Any]) -> CIAgentConfigResponse:
    merged = {**DEFAULT_CI_AGENT_CONFIG, **stored}
    api = merged.get("api")
    if api not in {"openai-completions", "anthropic-messages"}:
        api = "openai-completions"
    provider = str(merged.get("provider") or "ci-model").strip() or "ci-model"
    raw_enabled_at = merged.get("automaticEnabledAt")
    enabled_at_str = raw_enabled_at.strip() if isinstance(raw_enabled_at, str) and raw_enabled_at.strip() else None
    return CIAgentConfigResponse(
        provider=provider,
        api=api,
        baseURL=str(merged.get("baseURL") or ""),
        model=str(merged.get("model") or ""),
        maxTokens=max(1, min(1048576, int(merged.get("maxTokens") or 16384))),
        automatic=bool(merged.get("automatic", False)),
        automaticEnabledAt=enabled_at_str if bool(merged.get("automatic", False)) else None,
        keyConfigured=bool(str(merged.get("key") or "").strip()),
    )


async def get_ci_agent_config(db: AsyncSession) -> CIAgentConfigResponse:
    stored = await _load_raw_ci_agent_config(db)
    return _to_public_response(stored)


async def save_ci_agent_config(
    db: AsyncSession,
    payload: CIAgentConfigUpdateRequest,
) -> CIAgentConfigResponse:
    stmt = select(ProjectDashboardConfig).where(
        ProjectDashboardConfig.config_key == CI_AGENT_CONFIG_KEY
    )
    row = (await db.execute(stmt)).scalar_one_or_none()
    previous = dict(row.config_value) if row and isinstance(row.config_value, dict) else {}

    values: dict[str, Any] = payload.model_dump(mode="json", exclude={"apiKey"})
    secret = payload.apiKey.get_secret_value().strip() if payload.apiKey else ""

    if secret:
        values["key"] = encrypt_api_key(secret)
    elif values["baseURL"]:
        if previous.get("key") and previous.get("baseURL") == values["baseURL"]:
            values["key"] = previous["key"]
        else:
            raise ValueError("首次配置或变更模型地址时，请填写 API Key")
    else:
        values["key"] = ""

    was_automatic = bool(previous.get("automatic", False))
    if values.get("automatic"):
        prev_enabled_at = previous.get("automaticEnabledAt")
        if was_automatic and isinstance(prev_enabled_at, str) and prev_enabled_at.strip():
            values["automaticEnabledAt"] = prev_enabled_at.strip()
        else:
            values["automaticEnabledAt"] = datetime.now(UTC).replace(microsecond=0).isoformat()
    else:
        values["automaticEnabledAt"] = None

    if row is not None:
        row.config_value = values
    else:
        db.add(
            ProjectDashboardConfig(
                config_key=CI_AGENT_CONFIG_KEY,
                config_value=values,
            )
        )
    await db.commit()
    return _to_public_response(values)


async def test_ci_agent_connectivity(
    db: AsyncSession,
    payload: CIAgentConfigUpdateRequest,
) -> dict[str, object]:
    """Test connectivity for CI's standalone analysis model without saving changes."""
    if not payload.baseURL or not payload.model:
        raise ValueError("请填写 API 地址和模型 ID")

    secret = payload.apiKey.get_secret_value().strip() if payload.apiKey else ""
    if not secret:
        stored = await _load_raw_ci_agent_config(db)
        stored_url = str(stored.get("baseURL") or "").strip().rstrip("/")
        encrypted_key = str(stored.get("key") or "").strip()
        if encrypted_key and stored_url == payload.baseURL:
            secret = decrypt_api_key(encrypted_key)
        else:
            raise ValueError("首次测试或变更模型地址时，请填写 API Key")

    result = await probe_llm_connectivity(
        api=payload.api,
        base_url=payload.baseURL,
        model=payload.model,
        api_key=secret,
    )
    return result.to_dict()


async def resolve_ci_agent_runtime_config(db: AsyncSession) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return ``(provider_config, dsh_config)`` strictly from CI's standalone DSH Agent config."""
    stored = await _load_raw_ci_agent_config(db)
    public = _to_public_response(stored)
    encrypted_key = str(stored.get("key") or "").strip()
    api_key = decrypt_api_key(encrypted_key) if encrypted_key else ""

    if not public.baseURL or not public.model or not api_key:
        raise ValueError("请先在「CI 运行 → 配置 → 分析模型」中配置 API 地址、模型 ID 和 API Key")

    provider_kind = "anthropic" if public.api == "anthropic-messages" else "openai"
    provider_config = {
        "provider": provider_kind,
        "api_key": api_key,
        "api_base_url": public.baseURL,
        "default_model": public.model,
    }
    dsh_config = {
        "provider": public.provider,
        "api": public.api,
        "baseURL": public.baseURL,
        "model": public.model,
        "maxTokens": public.maxTokens,
        "automatic": public.automatic,
        "key": encrypted_key,
    }
    return provider_config, dsh_config


async def get_ci_auto_analysis_state(db: AsyncSession) -> tuple[bool, datetime | None]:
    """Return ``(ready, enabled_at_utc_naive)`` for automatic CI failure analysis.

    ``enabled_at_utc_naive`` marks when automatic analysis was turned on so the
    scheduler never retroactively analyzes historical failures that completed
    before the switch was enabled.
    """
    stmt = select(ProjectDashboardConfig).where(
        ProjectDashboardConfig.config_key == CI_AGENT_CONFIG_KEY
    )
    row = (await db.execute(stmt)).scalar_one_or_none()
    stored = dict(row.config_value) if row and isinstance(row.config_value, dict) else {}
    public = _to_public_response(stored)
    ready = bool(
        public.automatic
        and public.baseURL
        and public.model
        and public.keyConfigured
    )
    if not ready:
        return False, None

    enabled_at = _parse_utc_naive(stored.get("automaticEnabledAt"))
    if enabled_at is None and row is not None:
        enabled_at = _parse_utc_naive(getattr(row, "updated_at", None))
    return True, enabled_at


async def is_ci_auto_analysis_ready(db: AsyncSession) -> bool:
    """Return True only when CI DSH auto-analysis is enabled and credentials are configured."""
    ready, _ = await get_ci_auto_analysis_state(db)
    return ready


async def run_ci_dsh_analysis(
    dsh_config: dict[str, Any],
    *,
    prompt: str,
    system_prompt: str = "",
    context: Any | None = None,
    workspace: Path | None = None,
    on_event: Callable[[dict[str, Any]], None] | None = None,
    cancel_event: threading.Event | None = None,
    patch_file: Path | None = None,
) -> tuple[str, int]:
    """Execute one CI/Nightly failure analysis prompt via CI's standalone DSH runtime."""
    return await run_ci_dsh_session(
        dsh_config,
        prompt=prompt,
        system_prompt=system_prompt,
        context=context,
        workspace=workspace,
        on_event=on_event,
        cancel_event=cancel_event,
        patch_file=patch_file,
    )
