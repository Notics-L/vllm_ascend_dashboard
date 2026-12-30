"""Shared GitHub runtime configuration for all service processes.

GitHub Token 池由系统配置维护并存入 MySQL。每个 Token 单独使用应用现有
加解密工具加密存储，页面只展示脱敏后的片段；重复检测使用不可逆向的
SHA-256 指纹。环境变量仅保留单 Token 启动回退，不承载 Token 池。
"""
from __future__ import annotations

import hashlib
import logging
import tempfile
import uuid
from collections.abc import Mapping
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import func, select, update
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients import delivery_pat
from infrastructure.core.config import settings
from infrastructure.core.github_credentials import set_global_github_token_pool
from infrastructure.core.security import decrypt_api_key, encrypt_api_key
from infrastructure.db.base import SessionLocal
from infrastructure.persistence.models import ProjectDashboardConfig

logger = logging.getLogger(__name__)

GITHUB_RUNTIME_CONFIG_KEY = "github_runtime_config"
TOKEN_POOL_FIELD = "token_pool"
TOKEN_POOL_INITIALIZED_FIELD = "token_pool_initialized"

# A separate row, never passed to the runtime pool or its legacy plaintext fallback.
BUGFIX_TOKEN_KEY = "main2main_bugfix_delivery"
_BUGFIX_ROW = ProjectDashboardConfig.config_key == BUGFIX_TOKEN_KEY
_BUGFIX_VALUE = ProjectDashboardConfig.config_value


async def bugfix_token_status(db: AsyncSession) -> str | None:
    return await db.scalar(select(_BUGFIX_VALUE["status"].as_string()).where(_BUGFIX_ROW))


async def store_bugfix_token(db: AsyncSession, token: str | None) -> None:
    """Keep the last verified ciphertext until Collector validates its replacement."""
    if token is None:
        await db.execute(update(ProjectDashboardConfig).where(_BUGFIX_ROW).values(config_value={}))
        return
    pending = encrypt_api_key(delivery_pat.validate(token.strip().encode()).decode())
    stmt = insert(ProjectDashboardConfig).values(
        config_key=BUGFIX_TOKEN_KEY, config_value={"pending": pending, "status": "pending"}
    )
    value = func.json_merge_patch(_BUGFIX_VALUE, stmt.inserted.config_value)
    await db.execute(stmt.on_duplicate_key_update(config_value=value))


@asynccontextmanager
async def bugfix_token_file(factory):
    """Read once. A queued job may outlive the credential."""
    async with factory() as db:
        value = await db.scalar(select(_BUGFIX_VALUE).where(_BUGFIX_ROW))
    if not value:
        yield None
        return
    pending = value.get("pending")
    encrypted = pending or value["token_encrypted"]
    result = None
    try:
        token = decrypt_api_key(encrypted)
        if not token or token == encrypted:
            raise ValueError("Bugfix Token 无法解密")
        directory = "/dev/shm" if Path("/dev/shm").is_dir() else None
        with tempfile.NamedTemporaryFile(dir=directory) as stream:
            stream.write(delivery_pat.validate(token.encode()))
            stream.flush()
            yield stream.name
        result = {"token_encrypted": pending, "status": "verified"}
    except Exception:
        if "token_encrypted" in value:
            result = {"token_encrypted": value["token_encrypted"], "status": "retained"}
        else:
            result = {"pending": pending, "status": "failed"}
        raise
    finally:
        # Cancellation leaves no result. The next worker must retry the same candidate.
        if pending and result is not None:
            # Do not restore a credential removed while Git was running.
            stmt = update(ProjectDashboardConfig).where(
                _BUGFIX_ROW, _BUGFIX_VALUE["pending"].as_string() == pending
            )
            async with factory.begin() as db:
                await db.execute(stmt.values(config_value=result))


def _as_mapping(value: object) -> dict[str, object]:
    return dict(value) if isinstance(value, Mapping) else {}


def _token_fingerprint(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _mask_token(token: str) -> str:
    if len(token) <= 8:
        return "****"
    return f"{token[:4]}…{token[-4:]}"


def _new_pool_entry(token: str, source: str) -> dict[str, str]:
    return {
        "id": uuid.uuid4().hex,
        "token_encrypted": encrypt_api_key(token),
        "fingerprint": _token_fingerprint(token),
        "source": source,
        "created_at": datetime.now(UTC).isoformat(),
    }


def _decrypt_runtime_token(value: object) -> str:
    if not isinstance(value, str) or not value:
        return ""

    token = decrypt_api_key(value)
    # Accept a legacy plain token if one was written by an older development
    # build, but never write a new token in plain text.
    if token == value and not value.startswith(("ghp_", "github_pat_")):
        logger.warning("Ignoring an invalid encrypted GitHub runtime token")
        return ""
    return token


def _decrypt_pool_entry(entry: object) -> str:
    if not isinstance(entry, Mapping):
        return ""
    return _decrypt_runtime_token(entry.get("token_encrypted"))


def _apply_runtime_config(config: Mapping[str, object]) -> bool:
    """Apply a decoded config document to this process's settings object."""
    owner = config.get("owner")
    repo = config.get("repo")
    if isinstance(owner, str) and owner.strip():
        settings.GITHUB_OWNER = owner.strip()
    if isinstance(repo, str) and repo.strip():
        settings.GITHUB_REPO = repo.strip()

    if config.get(TOKEN_POOL_INITIALIZED_FIELD):
        pool = config.get(TOKEN_POOL_FIELD) or []
        tokens = [
            token for token in (
                _decrypt_pool_entry(entry)
                for entry in (pool if isinstance(pool, list) else [])
            )
            if token
        ]
        set_global_github_token_pool(tokens, initialized=True)
        settings.GITHUB_TOKEN = tokens[0] if tokens else ""
        return bool(tokens)

    token = _decrypt_runtime_token(config.get("token_encrypted"))
    if token:
        settings.GITHUB_TOKEN = token
    return bool(token)


@asynccontextmanager
async def _session(db: AsyncSession | None = None):
    if db is not None:
        yield db
        return
    async with SessionLocal() as session:
        yield session


async def _ensure_config(db: AsyncSession) -> tuple[ProjectDashboardConfig, dict[str, object]]:
    """读取运行时配置，并在首次加载时把当前 Token 加入 Token 池。"""
    result = await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == GITHUB_RUNTIME_CONFIG_KEY
        )
    )
    row = result.scalar_one_or_none()
    config = _as_mapping(row.config_value) if row else {}
    changed = False

    if not config.get(TOKEN_POOL_INITIALIZED_FIELD):
        entries = [
            dict(entry) for entry in (config.get(TOKEN_POOL_FIELD) or [])
            if isinstance(entry, Mapping)
        ]
        fingerprints = {
            str(entry.get("fingerprint") or "")
            for entry in entries
            if entry.get("fingerprint")
        }
        legacy_token = _decrypt_runtime_token(config.get("token_encrypted"))
        candidates = [legacy_token] if legacy_token else []
        # 只有当前进程确实持有启动 Token 时才迁移，避免随后从环境变量
        # 反复把已删除的 Token 加回池中。
        if settings.GITHUB_TOKEN and settings.GITHUB_TOKEN not in candidates:
            candidates.append(settings.GITHUB_TOKEN)
        for token in candidates:
            fingerprint = _token_fingerprint(token)
            if fingerprint in fingerprints:
                continue
            fingerprints.add(fingerprint)
            entries.append(_new_pool_entry(token, "existing"))
        config[TOKEN_POOL_FIELD] = entries
        config[TOKEN_POOL_INITIALIZED_FIELD] = True
        config.pop("token_encrypted", None)
        changed = True

    config.setdefault("owner", settings.GITHUB_OWNER)
    config.setdefault("repo", settings.GITHUB_REPO)

    if row is None:
        row = ProjectDashboardConfig(
            config_key=GITHUB_RUNTIME_CONFIG_KEY,
            config_value=config,
            description="Shared GitHub runtime configuration and encrypted token pool",
        )
        db.add(row)
        changed = True
    elif changed:
        row.config_value = config

    if changed:
        await db.commit()
        await db.refresh(row)
    return row, config


async def load_github_runtime_config(db: AsyncSession | None = None) -> bool:
    """Load shared GitHub settings and token pool from the control plane."""
    async with _session(db) as session:
        _, config = await _ensure_config(session)
        return _apply_runtime_config(config)


async def ensure_github_token_pool(db: AsyncSession | None = None) -> dict[str, object]:
    """返回已初始化的配置文档，首次调用会把现有 Token 纳入池中。"""
    async with _session(db) as session:
        _, config = await _ensure_config(session)
        return config


async def list_github_tokens(db: AsyncSession | None = None) -> list[dict[str, object]]:
    """返回脱敏 Token 列表，不暴露密文、指纹或明文。"""
    config = await ensure_github_token_pool(db)
    entries = config.get(TOKEN_POOL_FIELD) or []
    tokens: list[dict[str, object]] = []
    for entry in entries:
        if not isinstance(entry, Mapping):
            continue
        token = _decrypt_pool_entry(entry)
        if not token:
            continue
        tokens.append({
            "id": str(entry.get("id") or ""),
            "masked": _mask_token(token),
            "source": str(entry.get("source") or "manual"),
            "created_at": entry.get("created_at"),
        })
    return tokens


async def add_github_token(
    token: str,
    *,
    source: str = "manual",
    db: AsyncSession | None = None,
) -> list[dict[str, object]]:
    """新增 Token。重复 Token 会抛出 ValueError，由调用方转成提示。"""
    cleaned = (token or "").strip()
    if not cleaned:
        raise ValueError("GitHub Token 不能为空")
    async with _session(db) as session:
        row, config = await _ensure_config(session)
        entries = [
            dict(entry) for entry in (config.get(TOKEN_POOL_FIELD) or [])
            if isinstance(entry, Mapping)
        ]
        fingerprint = _token_fingerprint(cleaned)
        for entry in entries:
            existing_fp = str(entry.get("fingerprint") or "")
            if not existing_fp:
                existing_token = _decrypt_pool_entry(entry)
                existing_fp = _token_fingerprint(existing_token) if existing_token else ""
            if existing_fp == fingerprint:
                raise ValueError("该 GitHub Token 已存在，不能重复添加")
        entries.append(_new_pool_entry(cleaned, source))
        config[TOKEN_POOL_FIELD] = entries
        config[TOKEN_POOL_INITIALIZED_FIELD] = True
        row.config_value = config
        await session.commit()
        await session.refresh(row)
        _apply_runtime_config(config)
    return await list_github_tokens(db)


async def delete_github_token(token_id: str, db: AsyncSession | None = None) -> bool:
    """按配置 ID 删除 Token，不允许编辑 Token 内容。"""
    async with _session(db) as session:
        row, config = await _ensure_config(session)
        entries = [
            dict(entry) for entry in (config.get(TOKEN_POOL_FIELD) or [])
            if isinstance(entry, Mapping)
        ]
        kept = [entry for entry in entries if str(entry.get("id")) != token_id]
        if len(kept) == len(entries):
            return False
        config[TOKEN_POOL_FIELD] = kept
        config[TOKEN_POOL_INITIALIZED_FIELD] = True
        row.config_value = config
        await session.commit()
        await session.refresh(row)
        _apply_runtime_config(config)
    return True


async def clear_github_runtime_token() -> bool:
    """清除所有运行时 Token。保留显式删除能力，不触碰环境变量配置。"""
    async with SessionLocal() as db:
        row, config = await _ensure_config(db)
        entries = list(config.get(TOKEN_POOL_FIELD) or [])
        if not entries and not config.get("token_encrypted"):
            return False
        config[TOKEN_POOL_FIELD] = []
        config[TOKEN_POOL_INITIALIZED_FIELD] = True
        config.pop("token_encrypted", None)
        row.config_value = config
        await db.commit()
        await db.refresh(row)
        _apply_runtime_config(config)
        logger.info("Cleared GitHub runtime token pool from control plane")
        return True


async def persist_github_runtime_config(
    *,
    token: str | None = None,
    owner: str | None = None,
    repo: str | None = None,
) -> None:
    """兼容旧的单 Token 保存入口。

    传递 Token 时按 Token 池新增处理，不再覆盖原有 Token；只更新 owner/repo
    时保留现有 Token 池。
    """
    if token:
        await add_github_token(token, source="manual")
    async with SessionLocal() as db:
        row, config = await _ensure_config(db)
        config["owner"] = (owner or settings.GITHUB_OWNER).strip()
        config["repo"] = (repo or settings.GITHUB_REPO).strip()
        row.config_value = config
        await db.commit()
        await db.refresh(row)
        _apply_runtime_config(config)
