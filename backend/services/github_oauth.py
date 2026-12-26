"""GitHub OAuth2 登录与账号绑定服务

配置持久化于 MySQL `project_dashboard_config`（`config_key = "github_oauth_config"`），
其中 `client_secret` 使用应用统一 Fernet 密钥加密存储；绑定关系存储于
`user_oauth_accounts` 表（不修改既有 `users` 表结构）。
"""
from __future__ import annotations

import base64
import hashlib
import logging
import re
import secrets
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import urlencode, urlparse

import httpx
from fastapi import HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients.github_http import GITHUB_API_URL, GitHubAsyncClient
from infrastructure.core.config import settings
from infrastructure.core.github_credentials import oauth_github_credential
from infrastructure.core.security import (
    create_access_token,
    decode_token,
    decrypt_api_key,
    encrypt_api_key,
)
from infrastructure.persistence.models import (
    ProjectDashboardConfig,
    TokenBlacklist,
    User,
    UserOAuthAccount,
)

logger = logging.getLogger(__name__)

GITHUB_OAUTH_CONFIG_KEY = "github_oauth_config"
GITHUB_PROVIDER = "github"
GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token"
GITHUB_OAUTH_STATE_TOKEN_TYPE = "github_oauth_state"
OAUTH_STATE_EXPIRE_MINUTES = 10
OAUTH_ONLY_PASSWORD_PREFIX = "!oauth!"
GITHUB_CALLBACK_PATH = "/auth/github/callback"

_USERNAME_SAFE_RE = re.compile(r"[^a-zA-Z0-9_-]+")


@dataclass(slots=True)
class GitHubOAuthConfig:
    enabled: bool = False
    client_id: str = ""
    client_secret: str = ""
    redirect_uri: str = ""
    allowed_orgs: list[str] = field(default_factory=list)

    @property
    def is_ready(self) -> bool:
        return bool(self.enabled and self.client_id.strip() and self.client_secret.strip())


@dataclass(slots=True)
class GitHubIdentity:
    provider_user_id: str
    login: str
    email: str | None
    avatar_url: str | None
    orgs: list[str] = field(default_factory=list)


def make_oauth_only_password_hash() -> str:
    """生成仅限 OAuth 登录账号的占位密码哈希（非 bcrypt 格式，密码登录必然失败）。"""
    return f"{OAUTH_ONLY_PASSWORD_PREFIX}{secrets.token_hex(32)}"


def user_has_local_password(user: User) -> bool:
    """判断用户是否设置了可用于密码登录的本地密码。"""
    raw = getattr(user, "password_hash", "") or ""
    return bool(raw) and not raw.startswith(OAUTH_ONLY_PASSWORD_PREFIX)


def _as_mapping(value: object) -> dict[str, object]:
    return dict(value) if isinstance(value, Mapping) else {}


def _normalize_orgs(raw: object) -> list[str]:
    if isinstance(raw, str):
        items = re.split(r"[\s,;]+", raw)
    elif isinstance(raw, (list, tuple, set)):
        items = [str(item) for item in raw]
    else:
        return []
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        cleaned = item.strip()
        if not cleaned:
            continue
        key = cleaned.lower()
        if key not in seen:
            seen.add(key)
            result.append(cleaned)
    return result


def _decrypt_client_secret(value: object) -> str:
    if not isinstance(value, str) or not value:
        return ""
    decrypted = decrypt_api_key(value)
    if decrypted == value and value.startswith("gAAAAA"):
        logger.warning("Failed to decrypt stored GitHub OAuth client secret")
        return ""
    return decrypted


def _validate_http_url(url: str, *, field_name: str) -> str:
    cleaned = url.strip()
    if not cleaned:
        return ""
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} 必须是有效的 http:// 或 https:// 地址",
        )
    if parsed.query or parsed.fragment:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} 不应包含查询参数或锚点",
        )
    return cleaned.rstrip("/")


def sanitize_next_path(next_path: str | None) -> str:
    if (
        isinstance(next_path, str)
        and next_path.startswith("/")
        and not next_path.startswith("//")
        and "\\" not in next_path
    ):
        return next_path
    return "/"


async def load_github_oauth_config(db: AsyncSession) -> GitHubOAuthConfig:
    """从 MySQL 控制面读取 GitHub OAuth 配置。"""
    result = await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == GITHUB_OAUTH_CONFIG_KEY
        )
    )
    row = result.scalar_one_or_none()
    data = _as_mapping(row.config_value) if row else {}

    client_id = str(data.get("client_id") or "").strip()
    client_secret = _decrypt_client_secret(data.get("client_secret_encrypted"))
    redirect_uri = str(data.get("redirect_uri") or "").strip()
    allowed_orgs = _normalize_orgs(data.get("allowed_orgs"))
    enabled = bool(data.get("enabled", False))

    return GitHubOAuthConfig(
        enabled=enabled,
        client_id=client_id,
        client_secret=client_secret,
        redirect_uri=redirect_uri,
        allowed_orgs=allowed_orgs,
    )


async def get_github_oauth_admin_view(db: AsyncSession) -> dict[str, object]:
    """返回供超级管理员查看的脱敏配置（绝不返回 client_secret 明文）。"""
    cfg = await load_github_oauth_config(db)
    return {
        "enabled": cfg.enabled,
        "client_id": cfg.client_id,
        "client_secret_configured": bool(cfg.client_secret),
        "redirect_uri": cfg.redirect_uri,
        "allowed_orgs": cfg.allowed_orgs,
    }


async def save_github_oauth_config(
    db: AsyncSession,
    *,
    enabled: bool | None = None,
    client_id: str | None = None,
    client_secret: str | None = None,
    clear_client_secret: bool = False,
    redirect_uri: str | None = None,
    allowed_orgs: list[str] | None = None,
) -> dict[str, object]:
    """加密保存 GitHub OAuth 配置到 MySQL `project_dashboard_config`。"""
    result = await db.execute(
        select(ProjectDashboardConfig).where(
            ProjectDashboardConfig.config_key == GITHUB_OAUTH_CONFIG_KEY
        )
    )
    row = result.scalar_one_or_none()
    stored = _as_mapping(row.config_value) if row else {}

    next_enabled = bool(stored.get("enabled", False)) if enabled is None else bool(enabled)
    next_client_id = (
        str(stored.get("client_id") or "").strip()
        if client_id is None
        else client_id.strip()
    )
    next_redirect_uri = (
        str(stored.get("redirect_uri") or "").strip()
        if redirect_uri is None
        else _validate_http_url(redirect_uri, field_name="回调地址")
    )
    next_orgs = (
        _normalize_orgs(stored.get("allowed_orgs"))
        if allowed_orgs is None
        else _normalize_orgs(allowed_orgs)
    )

    next_secret_encrypted = stored.get("client_secret_encrypted")
    if clear_client_secret:
        next_secret_encrypted = ""
    elif client_secret is not None and client_secret.strip():
        next_secret_encrypted = encrypt_api_key(client_secret.strip())

    has_secret = bool(_decrypt_client_secret(next_secret_encrypted))

    if next_enabled and (not next_client_id or not has_secret):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="启用 GitHub 登录前请先填写完整的 Client ID 和 Client Secret",
        )

    payload: dict[str, object] = {
        "enabled": next_enabled,
        "client_id": next_client_id,
        "client_secret_encrypted": next_secret_encrypted if has_secret else "",
        "redirect_uri": next_redirect_uri,
        "allowed_orgs": next_orgs,
    }

    if row is None:
        db.add(
            ProjectDashboardConfig(
                config_key=GITHUB_OAUTH_CONFIG_KEY,
                config_value=payload,
                description="GitHub OAuth2 登录配置（Client Secret 加密存储）",
            )
        )
    else:
        row.config_value = payload

    await db.commit()
    return {
        "enabled": next_enabled,
        "client_id": next_client_id,
        "client_secret_configured": has_secret,
        "redirect_uri": next_redirect_uri,
        "allowed_orgs": next_orgs,
    }


def _allowed_origins(request: Request) -> set[str]:
    origins: set[str] = set()
    for raw in settings.CORS_ORIGINS:
        parsed = urlparse(raw)
        if parsed.scheme and parsed.netloc:
            origins.add(f"{parsed.scheme}://{parsed.netloc}".lower())
    if settings.DASHBOARD_PUBLIC_URL:
        parsed = urlparse(settings.DASHBOARD_PUBLIC_URL)
        if parsed.scheme and parsed.netloc:
            origins.add(f"{parsed.scheme}://{parsed.netloc}".lower())

    forwarded_proto = (request.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip()
    forwarded_host = (request.headers.get("X-Forwarded-Host") or "").split(",")[0].strip()
    host = forwarded_host or request.headers.get("Host") or request.url.netloc
    scheme = forwarded_proto or request.url.scheme or "http"
    if host:
        origins.add(f"{scheme}://{host}".lower())
        # Behind local Vite/nginx proxy, Host may be backend port while Origin is frontend.
        req_origin = (request.headers.get("Origin") or "").strip()
        if req_origin:
            parsed_origin = urlparse(req_origin)
            if parsed_origin.scheme in {"http", "https"} and parsed_origin.netloc:
                if parsed_origin.hostname in {"localhost", "127.0.0.1"} or (
                    parsed_origin.hostname == host.split(":")[0]
                ):
                    origins.add(f"{parsed_origin.scheme}://{parsed_origin.netloc}".lower())
    return origins


def resolve_redirect_uri(
    config: GitHubOAuthConfig,
    requested_redirect_uri: str | None,
    request: Request,
) -> str:
    """解析并校验 OAuth 回调地址，防开放重定向/回调劫持。"""
    if config.redirect_uri:
        return config.redirect_uri

    if requested_redirect_uri:
        candidate = _validate_http_url(requested_redirect_uri, field_name="回调地址")
        parsed = urlparse(candidate)
        if parsed.path != GITHUB_CALLBACK_PATH:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="非法的 OAuth 回调路径",
            )
        origin = f"{parsed.scheme}://{parsed.netloc}".lower()
        if origin not in _allowed_origins(request):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="回调地址域名未在允许范围内，请在系统配置中显式配置回调地址",
            )
        return candidate

    if settings.DASHBOARD_PUBLIC_URL:
        return f"{settings.DASHBOARD_PUBLIC_URL.rstrip('/')}{GITHUB_CALLBACK_PATH}"

    forwarded_proto = (request.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip()
    forwarded_host = (request.headers.get("X-Forwarded-Host") or "").split(",")[0].strip()
    scheme = forwarded_proto or request.url.scheme or "http"
    host = forwarded_host or request.headers.get("Host") or request.url.netloc
    return f"{scheme}://{host}{GITHUB_CALLBACK_PATH}"


def generate_pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def create_oauth_state_token(
    *,
    mode: Literal["login", "bind"],
    redirect_uri: str,
    next_path: str,
    code_verifier: str,
    bind_user_id: int | None = None,
) -> str:
    payload: dict[str, object] = {
        "mode": mode,
        "redirect_uri": redirect_uri,
        "next_path": sanitize_next_path(next_path),
        "pkce_enc": encrypt_api_key(code_verifier),
        "nonce": str(uuid.uuid4()),
    }
    if bind_user_id is not None:
        payload["bind_user_id"] = bind_user_id
    return create_access_token(
        payload,
        expires_delta=timedelta(minutes=OAUTH_STATE_EXPIRE_MINUTES),
        token_type=GITHUB_OAUTH_STATE_TOKEN_TYPE,
    )


async def consume_oauth_state_token(db: AsyncSession, state_token: str) -> dict[str, object]:
    """校验并一次性消费 OAuth state JWT（防止 CSRF 与重放攻击）。"""
    payload = decode_token(state_token)
    if not payload or payload.get("token_type") != GITHUB_OAUTH_STATE_TOKEN_TYPE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="GitHub 登录状态已失效或无效，请重新发起登录",
        )

    jti = payload.get("jti")
    if not isinstance(jti, str) or not jti:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="GitHub 登录状态缺少唯一标识",
        )

    existing = await db.execute(select(TokenBlacklist).where(TokenBlacklist.token_jti == jti))
    if existing.scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="该 GitHub 回调链接已被使用，请重新登录",
        )

    exp = payload.get("exp")
    expires_at = (
        datetime.fromtimestamp(exp, UTC)
        if isinstance(exp, (int, float))
        else datetime.now(UTC) + timedelta(minutes=OAUTH_STATE_EXPIRE_MINUTES)
    )
    db.add(TokenBlacklist(token_jti=jti, expires_at=expires_at))
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="该 GitHub 回调链接已被使用，请重新登录",
        ) from None

    pkce_enc = payload.get("pkce_enc")
    code_verifier = decrypt_api_key(pkce_enc) if isinstance(pkce_enc, str) and pkce_enc else ""
    payload["code_verifier"] = code_verifier
    return payload


def build_authorize_url(
    config: GitHubOAuthConfig,
    *,
    redirect_uri: str,
    state: str,
    code_challenge: str,
) -> str:
    scopes = ["read:user", "user:email"]
    if config.allowed_orgs:
        scopes.append("read:org")
    params = {
        "client_id": config.client_id,
        "redirect_uri": redirect_uri,
        "scope": " ".join(scopes),
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
    }
    return f"{GITHUB_AUTHORIZE_URL}?{urlencode(params)}"


async def exchange_code_for_access_token(
    config: GitHubOAuthConfig,
    *,
    code: str,
    redirect_uri: str,
    code_verifier: str,
) -> str:
    """使用授权码换取 GitHub OAuth access_token。"""
    form_data = {
        "client_id": config.client_id,
        "client_secret": config.client_secret,
        "code": code,
        "redirect_uri": redirect_uri,
    }
    if code_verifier:
        form_data["code_verifier"] = code_verifier

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=8.0), verify=True) as client:
            response = await client.post(
                GITHUB_TOKEN_URL,
                data=form_data,
                headers={"Accept": "application/json"},
            )
    except httpx.RequestError as exc:
        logger.warning("GitHub OAuth token exchange network error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="连接 GitHub 授权服务失败，请稍后重试",
        ) from None

    if response.status_code != 200:
        logger.warning("GitHub OAuth token exchange returned HTTP %s", response.status_code)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="GitHub 授权码校验失败，请重试",
        )

    data = response.json()
    if data.get("error"):
        err_desc = data.get("error_description") or data.get("error")
        logger.warning("GitHub OAuth token exchange error: %s", err_desc)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="GitHub 授权已失效或被拒绝，请重新发起登录",
        )

    access_token = str(data.get("access_token") or "").strip()
    if not access_token:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="GitHub 未返回有效的访问令牌",
        )
    return access_token


async def fetch_github_identity(
    access_token: str,
    *,
    fetch_orgs: bool = False,
) -> GitHubIdentity:
    """通过受审计的 GitHubAsyncClient 获取当前授权用户的 GitHub 身份信息。"""
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "vllm-ascend-dashboard",
    }
    credential = oauth_github_credential(access_token)
    try:
        async with GitHubAsyncClient(
            audit_source="github_oauth",
            credential=credential,
            base_url=GITHUB_API_URL,
            headers=headers,
            timeout=httpx.Timeout(15.0, connect=8.0),
        ) as client:
            user_resp = await client.get("/user")
            if user_resp.status_code != 200:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="获取 GitHub 用户信息失败，请重试",
                )
            user_data = user_resp.json()
            gh_id = user_data.get("id")
            gh_login = str(user_data.get("login") or "").strip()
            if not gh_id or not gh_login:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="GitHub 返回的用户资料不完整",
                )

            verified_email: str | None = None
            emails_resp = await client.get("/user/emails")
            if emails_resp.status_code == 200 and isinstance(emails_resp.json(), list):
                emails = emails_resp.json()
                primary_verified = next(
                    (
                        str(e.get("email")).strip()
                        for e in emails
                        if e.get("primary") and e.get("verified") and e.get("email")
                    ),
                    None,
                )
                any_verified = next(
                    (
                        str(e.get("email")).strip()
                        for e in emails
                        if e.get("verified") and e.get("email")
                    ),
                    None,
                )
                verified_email = primary_verified or any_verified

            orgs: list[str] = []
            if fetch_orgs:
                orgs_resp = await client.get("/user/orgs", params={"per_page": 100})
                if orgs_resp.status_code == 200 and isinstance(orgs_resp.json(), list):
                    orgs = [
                        str(item.get("login")).strip()
                        for item in orgs_resp.json()
                        if isinstance(item, dict) and item.get("login")
                    ]
    except HTTPException:
        raise
    except httpx.RequestError as exc:
        logger.warning("GitHub OAuth profile request error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="获取 GitHub 账号资料超时，请稍后重试",
        ) from None

    avatar_url = str(user_data.get("avatar_url") or "").strip() or None
    return GitHubIdentity(
        provider_user_id=str(gh_id),
        login=gh_login,
        email=verified_email,
        avatar_url=avatar_url,
        orgs=orgs,
    )


def enforce_allowed_orgs(config: GitHubOAuthConfig, identity: GitHubIdentity) -> None:
    if not config.allowed_orgs:
        return
    allowed = {org.lower() for org in config.allowed_orgs}
    user_orgs = {org.lower() for org in identity.orgs}
    if not (allowed & user_orgs):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"当前仅允许以下 GitHub 组织成员登录：{', '.join(config.allowed_orgs)}",
        )


def _sanitize_github_username(gh_login: str, gh_id: str) -> str:
    cleaned = _USERNAME_SAFE_RE.sub("_", gh_login.strip()).strip("_-")
    if len(cleaned) < 3:
        cleaned = f"gh_{gh_id}"
    return cleaned[:42]


async def _allocate_unique_username(db: AsyncSession, gh_login: str, gh_id: str) -> str:
    base = _sanitize_github_username(gh_login, gh_id)
    candidates = [base] + [f"{base}_{idx}"[:50] for idx in range(2, 20)] + [f"gh_{gh_id}"[:50]]
    for candidate in candidates:
        exists = (
            await db.execute(select(User.id).where(User.username == candidate))
        ).scalar_one_or_none()
        if exists is None:
            return candidate
    return f"gh_{gh_id}_{secrets.token_hex(3)}"[:50]


async def find_or_create_github_user(
    db: AsyncSession,
    identity: GitHubIdentity,
) -> tuple[User, bool]:
    """按 provider_user_id 查找绑定账号；未绑定则自动创建新用户（绝不按邮箱自动关联老账号）。"""
    binding_result = await db.execute(
        select(UserOAuthAccount).where(
            UserOAuthAccount.provider == GITHUB_PROVIDER,
            UserOAuthAccount.provider_user_id == identity.provider_user_id,
        )
    )
    binding = binding_result.scalar_one_or_none()
    if binding is not None:
        user_result = await db.execute(select(User).where(User.id == binding.user_id))
        user = user_result.scalar_one_or_none()
        if user is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="关联的本地账号不存在，请联系管理员",
            )
        if not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="用户账号已被禁用",
            )
        binding.provider_login = identity.login
        binding.provider_email = identity.email
        binding.avatar_url = identity.avatar_url
        await db.commit()
        await db.refresh(user)
        return user, False

    # 首次登录：按产品策略自动注册新账号，不按邮箱自动关联已有账号
    username = await _allocate_unique_username(db, identity.login, identity.provider_user_id)
    safe_email: str | None = None
    if identity.email and len(identity.email) <= 100:
        email_taken = (
            await db.execute(select(User.id).where(User.email == identity.email))
        ).scalar_one_or_none()
        if email_taken is None:
            safe_email = identity.email

    new_user = User(
        username=username,
        email=safe_email,
        password_hash=make_oauth_only_password_hash(),
        role="user",
        is_active=True,
    )
    db.add(new_user)
    await db.flush()

    db.add(
        UserOAuthAccount(
            user_id=new_user.id,
            provider=GITHUB_PROVIDER,
            provider_user_id=identity.provider_user_id,
            provider_login=identity.login,
            provider_email=identity.email,
            avatar_url=identity.avatar_url,
        )
    )
    try:
        await db.commit()
        await db.refresh(new_user)
    except IntegrityError as exc:
        await db.rollback()
        logger.warning("GitHub auto-registration race/conflict for %s: %s", identity.login, exc)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="创建 GitHub 关联账号发生并发冲突，请重试登录",
        ) from None
    return new_user, True


async def bind_github_to_user(
    db: AsyncSession,
    user: User,
    identity: GitHubIdentity,
) -> UserOAuthAccount:
    """将 GitHub 身份手动绑定到当前已登录用户。"""
    existing_by_gh = (
        await db.execute(
            select(UserOAuthAccount).where(
                UserOAuthAccount.provider == GITHUB_PROVIDER,
                UserOAuthAccount.provider_user_id == identity.provider_user_id,
            )
        )
    ).scalar_one_or_none()
    if existing_by_gh is not None and existing_by_gh.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该 GitHub 账号已绑定到其他本地用户",
        )

    existing_by_user = (
        await db.execute(
            select(UserOAuthAccount).where(
                UserOAuthAccount.provider == GITHUB_PROVIDER,
                UserOAuthAccount.user_id == user.id,
            )
        )
    ).scalar_one_or_none()

    if existing_by_user is not None:
        if existing_by_user.provider_user_id != identity.provider_user_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="当前账号已绑定其他 GitHub 账号，请先解绑后再更换",
            )
        existing_by_user.provider_login = identity.login
        existing_by_user.provider_email = identity.email
        existing_by_user.avatar_url = identity.avatar_url
        await db.commit()
        await db.refresh(existing_by_user)
        return existing_by_user

    binding = UserOAuthAccount(
        user_id=user.id,
        provider=GITHUB_PROVIDER,
        provider_user_id=identity.provider_user_id,
        provider_login=identity.login,
        provider_email=identity.email,
        avatar_url=identity.avatar_url,
    )
    db.add(binding)
    await db.commit()
    await db.refresh(binding)
    return binding


async def unbind_github_from_user(db: AsyncSession, user: User) -> None:
    """解绑当前用户的 GitHub 账号（若尚未设置本地密码则拦截防自锁）。"""
    if not user_has_local_password(user):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="当前账号尚未设置本地密码，请先设置密码后再解绑 GitHub",
        )

    binding = (
        await db.execute(
            select(UserOAuthAccount).where(
                UserOAuthAccount.provider == GITHUB_PROVIDER,
                UserOAuthAccount.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if binding is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="当前账号尚未绑定 GitHub",
        )

    await db.delete(binding)
    await db.commit()


async def get_user_github_binding(
    db: AsyncSession,
    user_id: int,
) -> UserOAuthAccount | None:
    return (
        await db.execute(
            select(UserOAuthAccount).where(
                UserOAuthAccount.provider == GITHUB_PROVIDER,
                UserOAuthAccount.user_id == user_id,
            )
        )
    ).scalar_one_or_none()
