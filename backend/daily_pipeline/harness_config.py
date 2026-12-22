"""Provide database-backed model options to Daily dashboard agents."""

import json
import os
import stat
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, SecretStr, field_validator

from daily_pipeline.harness_runtime import AnalysisError, HarnessOptions
from infrastructure.core.config import settings
from infrastructure.core.security import decrypt_api_key
from infrastructure.persistence.daily_pipeline_settings import read_settings

MODEL_SETTING = "failure_analysis_model"


class ModelSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    provider: str = Field(default="daily-model", pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
    api: Literal["openai-completions", "anthropic-messages"] = "openai-completions"
    baseURL: HttpUrl
    model: str = Field(min_length=1, max_length=200)
    maxTokens: int = Field(ge=1, le=1048576)
    automatic: bool = False
    apiKey: SecretStr | None = Field(default=None, max_length=4096)

    @field_validator("baseURL")
    @classmethod
    def check_endpoint(cls, url):
        if url.scheme != "https" or url.username or url.password or url.query or url.fragment:
            raise ValueError("模型地址须为 HTTPS，且不包含账号、密码或查询参数")
        return url


async def model_config(db):
    raw = (await read_settings(db, MODEL_SETTING)).get(MODEL_SETTING)
    return json.loads(raw) if raw else {}


def _private_harness_home(directory_name: str) -> Path:
    home = Path(settings.DATA_DIR).resolve() / "daily_pipeline" / directory_name
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == "posix":
        # Repair existing volumes from releases that recursively applied 0755.
        # Work as the application user; never read credentials or follow a file symlink.
        directory = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if stat.S_IMODE(os.fstat(directory).st_mode) != 0o700:
                os.fchmod(directory, 0o700)
            try:
                fd = os.open(
                    ".credentials.yaml",
                    os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                    dir_fd=directory,
                )
            except FileNotFoundError:
                pass  # Fresh volume: Harness creates its own credential file.
            else:
                try:
                    info = os.fstat(fd)
                    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
                        raise AnalysisError("Harness 凭据不是当前用户拥有的普通文件")
                    if stat.S_IMODE(info.st_mode) != 0o600:
                        os.fchmod(fd, 0o600)
                finally:
                    os.close(fd)
        finally:
            os.close(directory)
    return home


@contextmanager
def configured_harness(config, tool_patch: Path, directory_name: str, event, *, api_key: str | None = None):
    if not (api_key or config.get("key")):
        raise AnalysisError("请先配置分析模型和 API Key")
    with TemporaryDirectory(prefix="daily-agent-") as tmp:
        patch = Path(tmp, "daily-model.yml")
        adapter = {
            "api": config["api"],
            "baseURL": config["baseURL"],
            "apiKeyEnv": "DAILY_MODEL_API_KEY",
            "models": [{"id": config["model"], "maxTokens": config["maxTokens"]}],
        }
        patch.write_text(
            json.dumps(
                [{"id": "llm-pi-ai", "config": {"providers": {config["provider"]: adapter}}}]
            ),
            encoding="utf-8",
        )
        options = HarnessOptions(
            harness_home=_private_harness_home(directory_name),
            provider=config["provider"],
            model=config["model"],
            patches=(tool_patch, patch),
            # The dashboard MCP obtains its own audited credential from the database.
            github_token="",
            runtime_env={
                "DAILY_MODEL_API_KEY": api_key or decrypt_api_key(config["key"]),
                "DATABASE_URL": settings.DATABASE_URL,
                "JWT_SECRET": settings.JWT_SECRET,
                "KUBECONFIG_ENCRYPTION_KEY": settings.KUBECONFIG_ENCRYPTION_KEY or "",
            },
            event_trace=event,
            stage_trace=lambda text: event({"kind": "stage", "detail": text}),
        )
        yield options
