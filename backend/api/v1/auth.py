"""
认证 API 路由
"""
import ipaddress
import logging

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from api.deps import CurrentUser, DbSession, get_current_user
from contracts.schemas import (
    GitHubOAuthAuthorizeRequest,
    GitHubOAuthAuthorizeResponse,
    GitHubOAuthCallbackRequest,
    GitHubOAuthCallbackResponse,
    GitHubOAuthStatusResponse,
    LoginRequest,
    Message,
    PasswordChange,
    RegisterRequest,
    Token,
    UpdateMyProfileRequest,
    UserAvatarResponse,
    UserResponse,
)
from iam.sessions import begin_session, revoke_sessions, session_user, tokens
from iam.store import effective_access, name_retired
from infrastructure.core.config import settings
from infrastructure.core.rate_limiter import check_rate_limit
from infrastructure.core.security import (
    anonymize_ip,
    decode_token,
    hash_ip,
    hash_password_async,
    verify_password_async,
)
from infrastructure.persistence.models import TokenBlacklist, User, UserLoginLog
from services.github_oauth import (
    bind_github_to_user,
    build_authorize_url,
    consume_oauth_state_token,
    create_oauth_state_token,
    enforce_allowed_orgs,
    exchange_code_for_access_token,
    fetch_github_identity,
    find_or_create_github_user,
    generate_pkce_pair,
    get_user_github_binding,
    load_github_oauth_config,
    resolve_redirect_uri,
    sanitize_next_path,
    unbind_github_from_user,
    user_has_local_password,
)
from services.user_avatar import (
    MAX_AVATAR_BYTES,
    cache_github_avatar,
    clear_custom_avatar,
    clear_github_avatar,
    load_resolved_avatar_bytes,
    resolve_user_avatar,
    safe_load_user_avatar_meta,
    set_custom_avatar,
)

router = APIRouter()
logger = logging.getLogger(__name__)


def _parse_trusted_proxy_networks(
    raw: str,
) -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for item in (raw or "").split(","):
        token = item.strip()
        if not token:
            continue
        try:
            networks.append(ipaddress.ip_network(token, strict=False))
        except ValueError:
            logger.warning("Ignoring invalid AUTH_TRUSTED_PROXY_IPS entry")
    return networks


def _is_trusted_proxy_ip(
    raw_ip: str,
    trusted_networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network],
) -> bool:
    try:
        addr = ipaddress.ip_address(raw_ip)
    except ValueError:
        return False
    return any(addr in net for net in trusted_networks)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        parts = [p.strip() for p in forwarded.split(",") if p.strip()]
        if parts:
            trusted_networks = _parse_trusted_proxy_networks(
                getattr(settings, "AUTH_TRUSTED_PROXY_IPS", "")
            )
            if trusted_networks:
                idx = len(parts) - 1
                while idx > 0 and _is_trusted_proxy_ip(parts[idx], trusted_networks):
                    idx -= 1
                return parts[idx]
            # Container nginx appends the upstream peer IP. When an edge proxy /
            # gateway sits in front of nginx, X-Forwarded-For is "<client>, <gateway>".
            # Peeling AUTH_TRUSTED_PROXY_HOPS from the right resolves the real client
            # IP without trusting a spoofed leading entry.
            hops = max(0, int(getattr(settings, "AUTH_TRUSTED_PROXY_HOPS", 1) or 0))
            return parts[max(0, len(parts) - 1 - hops)]
    return request.client.host if request.client else "unknown"


@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def register(request: Request, db: DbSession, data: RegisterRequest):
    ip = _client_ip(request)
    try:
        check_rate_limit(ip, "register")
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(e))

    if await name_retired(db, data.username):
        raise HTTPException(400, "注册信息已被使用，请更换用户名或邮箱")
    if hasattr(db, "rollback"):
        await db.rollback()
    password_hash = await hash_password_async(data.password)
    user = User(username=data.username, email=data.email, password_hash=password_hash, role="user", is_active=True)
    db.add(user)
    try:
        await db.commit()
        await db.refresh(user)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="注册信息已被使用，请更换用户名或邮箱")
    except Exception as e:
        await db.rollback()
        logger.error(f"Registration failed: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="注册失败，请稍后重试")
    logger.info(f"New user registered: {user.username} from IP {anonymize_ip(ip)}")
    return user


@router.post("/login", response_model=Token)
async def login(request: Request, db: DbSession, data: LoginRequest):
    ip = _client_ip(request)
    try:
        check_rate_limit(ip, "login")
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(e))

    result = await db.execute(select(User).where(User.username == data.username))
    user = result.scalar_one_or_none()
    password_hash = user.password_hash if user is not None else None
    # Detach and end the read transaction so bcrypt work never holds a DB pool connection.
    if user is not None and hasattr(db, "expunge"):
        db.expunge(user)
        await db.rollback()
    elif user is None:
        await db.rollback()

    if not user or not password_hash or not await verify_password_async(data.password, password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户名或密码错误", headers={"WWW-Authenticate": "Bearer"})
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="用户账号已被禁用")

    ip = _client_ip(request)
    try:
        db.add(UserLoginLog(user_id=user.id, ip_address=anonymize_ip(ip), ip_address_hashed=hash_ip(ip), user_agent=request.headers.get("User-Agent", "")[:500], login_method="password"))
        return await begin_session(db, user)
    except Exception as e:
        logger.warning(f"Failed to log login event: {e}")
        await db.rollback()
        return await begin_session(db, user)


@router.post("/logout", response_model=Message)
async def logout(request: Request, db: DbSession, current_user: User = Depends(get_current_user)):
    payload = decode_token(request.headers["Authorization"].split()[1])
    if not payload or not payload.get("sid"):
        raise HTTPException(401, "无效会话")
    await revoke_sessions(db, current_user.id, payload["sid"])
    await db.commit()
    return {"message": "已成功登出"}


async def _build_me_response(db: DbSession, user: User) -> UserResponse:
    binding = None
    try:
        binding = await get_user_github_binding(db, user.id)
    except Exception as e:
        logger.debug("Skipped GitHub binding lookup on /auth/me: %s", e)
    avatar_meta = await safe_load_user_avatar_meta(db, user.id)
    gh_avatar_url = binding.avatar_url if binding else None
    resolved_avatar = resolve_user_avatar(user.id, avatar_meta, gh_avatar_url)
    access = await effective_access(db, user)
    return UserResponse(
        **access,
        id=user.id,
        username=user.username,
        email=user.email,
        phone=user.phone,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        has_password=user_has_local_password(user),
        github_login=binding.provider_login if binding else None,
        github_avatar_url=gh_avatar_url,
        avatar_url=resolved_avatar.avatar_url,
        avatar_source=resolved_avatar.avatar_source,
    )


@router.get("/me", response_model=UserResponse)
async def get_me(db: DbSession, current_user: User = Depends(get_current_user)):
    return await _build_me_response(db, current_user)


@router.put("/me/profile", response_model=UserResponse)
async def update_my_profile(
    db: DbSession,
    data: UpdateMyProfileRequest,
    current_user: CurrentUser,
):
    """更新当前登录用户的个人资料（仅允许修改邮箱与手机号）。"""
    user = (await db.execute(select(User).where(User.id == current_user.id))).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户不存在")

    update_data = data.model_dump(exclude_unset=True)
    if "email" in update_data:
        new_email = update_data["email"]
        if new_email is not None:
            duplicate = (
                await db.execute(
                    select(User.id).where(
                        func.lower(User.email) == new_email.lower(),
                        User.id != user.id,
                    )
                )
            ).scalar_one_or_none()
            if duplicate is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="该邮箱已被其他账号使用",
                )
        user.email = new_email

    if "phone" in update_data:
        user.phone = update_data["phone"]

    if update_data:
        try:
            await db.commit()
        except IntegrityError:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="该邮箱已被其他账号使用",
            ) from None
        await db.refresh(user)

    return await _build_me_response(db, user)


@router.put("/me/avatar", response_model=UserAvatarResponse)
async def upload_my_avatar(
    db: DbSession,
    current_user: CurrentUser,
    file: UploadFile = File(...),
):
    """上传并设置当前用户的自定义头像（优先于 GitHub 头像展示）。"""
    raw = await file.read(MAX_AVATAR_BYTES + 1)
    avatar_meta = await set_custom_avatar(db, current_user.id, raw)
    binding = None
    try:
        binding = await get_user_github_binding(db, current_user.id)
    except Exception as e:
        logger.debug("Skipped GitHub binding lookup on PUT /auth/me/avatar: %s", e)
    gh_avatar_url = binding.avatar_url if binding else None
    resolved = resolve_user_avatar(current_user.id, avatar_meta, gh_avatar_url)
    return UserAvatarResponse(
        avatar_url=resolved.avatar_url,
        avatar_source=resolved.avatar_source,
        github_avatar_url=gh_avatar_url,
    )


@router.delete("/me/avatar", response_model=UserAvatarResponse)
async def delete_my_avatar(
    db: DbSession,
    current_user: CurrentUser,
):
    """清除当前用户的自定义头像（若已绑定 GitHub 则自动回退为 GitHub 头像）。"""
    avatar_meta = await clear_custom_avatar(db, current_user.id)
    binding = None
    try:
        binding = await get_user_github_binding(db, current_user.id)
    except Exception as e:
        logger.debug("Skipped GitHub binding lookup on DELETE /auth/me/avatar: %s", e)
    gh_avatar_url = binding.avatar_url if binding else None
    resolved = resolve_user_avatar(current_user.id, avatar_meta, gh_avatar_url)
    return UserAvatarResponse(
        avatar_url=resolved.avatar_url,
        avatar_source=resolved.avatar_source,
        github_avatar_url=gh_avatar_url,
    )


@router.get("/avatars/{user_id}")
async def get_user_avatar(
    user_id: int,
    db: DbSession,
    _current_user: CurrentUser,
):
    """读取数据库存储的用户头像二进制内容（自定义头像优先于 GitHub 缓存头像）。"""
    payload = await load_resolved_avatar_bytes(db, user_id)
    if payload is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="头像不存在")
    raw, content_type, etag_ts = payload
    return Response(
        content=raw,
        media_type=content_type,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=3600",
            "ETag": f'"{user_id}-{etag_ts}"',
        },
    )


@router.post("/refresh", response_model=Token)
async def refresh_token(request: Request, db: DbSession):
    auth_header = request.headers.get("Authorization")
    if not auth_header or not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="缺少刷新Token")
    payload = decode_token(auth_header.split(" ")[1])
    if not payload:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="刷新Token无效或已过期")
    if payload.get("token_type") != "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="必须使用刷新Token")

    jti = payload.get("jti")
    if jti:
        try:
            blacklist_result = await db.execute(select(TokenBlacklist).where(TokenBlacklist.token_jti == jti))
            if blacklist_result.scalar_one_or_none():
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token已被撤销")
        except HTTPException:
            raise
        except Exception as e:
            logger.error("Token blacklist check failed during refresh (fail-closed): %s", e)
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="认证状态校验服务暂时不可用，请稍后重试",
            ) from e

    user = await session_user(db, payload)
    # Refresh must not extend the window for sensitive administrative changes.
    return tokens(user, payload["sid"], payload.get("auth_time", 0))


@router.post("/change-password", response_model=Message)
async def change_password(db: DbSession, data: PasswordChange, current_user: User = Depends(get_current_user)):
    if user_has_local_password(current_user):
        if not data.old_password or not await verify_password_async(data.old_password, current_user.password_hash):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="当前密码不正确")
    current_user.password_hash = await hash_password_async(data.new_password)
    await revoke_sessions(db, current_user.id)
    await db.commit()
    return {"message": "密码已成功修改"}


# ============ GitHub OAuth2 登录与账号绑定 ============


@router.get("/github/status", response_model=GitHubOAuthStatusResponse)
async def github_oauth_status(db: DbSession):
    """查询 GitHub OAuth 登录是否已启用（公开接口）。"""
    cfg = await load_github_oauth_config(db)
    return GitHubOAuthStatusResponse(enabled=cfg.is_ready)


@router.post("/github/authorize", response_model=GitHubOAuthAuthorizeResponse)
async def github_oauth_authorize(
    request: Request,
    db: DbSession,
    data: GitHubOAuthAuthorizeRequest | None = None,
):
    """生成 GitHub OAuth 登录授权跳转链接（含 PKCE S256 与一次性签名 state）。"""
    ip = _client_ip(request)
    try:
        check_rate_limit(ip, "oauth_authorize")
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(e))

    cfg = await load_github_oauth_config(db)
    if not cfg.is_ready:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="管理员尚未启用 GitHub 登录",
        )

    redirect_uri = resolve_redirect_uri(cfg, data.redirect_uri if data else None, request)
    next_path = sanitize_next_path(data.next_path if data else None)
    verifier, challenge = generate_pkce_pair()
    state = create_oauth_state_token(
        mode="login",
        redirect_uri=redirect_uri,
        next_path=next_path,
        code_verifier=verifier,
    )
    return GitHubOAuthAuthorizeResponse(
        authorize_url=build_authorize_url(
            cfg,
            redirect_uri=redirect_uri,
            state=state,
            code_challenge=challenge,
        )
    )


@router.post("/github/bind/authorize", response_model=GitHubOAuthAuthorizeResponse)
async def github_oauth_bind_authorize(
    request: Request,
    db: DbSession,
    data: GitHubOAuthAuthorizeRequest | None = None,
    current_user: User = Depends(get_current_user),
):
    """为当前已登录用户生成手动绑定 GitHub 的授权跳转链接。"""
    cfg = await load_github_oauth_config(db)
    if not cfg.is_ready:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="管理员尚未启用 GitHub 登录",
        )

    redirect_uri = resolve_redirect_uri(cfg, data.redirect_uri if data else None, request)
    next_path = sanitize_next_path(data.next_path if data else None)
    verifier, challenge = generate_pkce_pair()
    state = create_oauth_state_token(
        mode="bind",
        redirect_uri=redirect_uri,
        next_path=next_path,
        code_verifier=verifier,
        bind_user_id=current_user.id,
    )
    return GitHubOAuthAuthorizeResponse(
        authorize_url=build_authorize_url(
            cfg,
            redirect_uri=redirect_uri,
            state=state,
            code_challenge=challenge,
        )
    )


@router.post("/github/callback", response_model=GitHubOAuthCallbackResponse)
async def github_oauth_callback(
    request: Request,
    db: DbSession,
    data: GitHubOAuthCallbackRequest,
):
    """校验 state、用 code 换取 GitHub 身份，完成登录（首次自动注册）或手动绑定。"""
    ip = _client_ip(request)
    try:
        check_rate_limit(ip, "oauth_callback")
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(e))

    cfg = await load_github_oauth_config(db)
    if not cfg.is_ready:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="管理员尚未启用 GitHub 登录",
        )

    state_payload = await consume_oauth_state_token(db, data.state)
    mode = str(state_payload.get("mode") or "login")
    redirect_uri = str(state_payload.get("redirect_uri") or "")
    next_path = sanitize_next_path(state_payload.get("next_path"))  # type: ignore[arg-type]
    code_verifier = str(state_payload.get("code_verifier") or "")

    bind_user_id: int | None = None
    if mode == "bind":
        auth_header = request.headers.get("Authorization") or ""
        if not auth_header.startswith("Bearer "):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="绑定 GitHub 需要登录状态，请先登录后重试",
            )
        creds = HTTPAuthorizationCredentials(
            scheme="Bearer",
            credentials=auth_header.split(" ", 1)[1].strip(),
        )
        bind_user = await get_current_user(creds, db)
        expected_user_id = state_payload.get("bind_user_id")
        if bind_user.id != expected_user_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="绑定请求与当前登录账号不一致，请重新发起绑定",
            )
        bind_user_id = int(bind_user.id)
        # End the read transaction so external GitHub HTTP calls never hold a DB pool connection.
        await db.rollback()

    gh_token = await exchange_code_for_access_token(
        cfg,
        code=data.code.strip(),
        redirect_uri=redirect_uri,
        code_verifier=code_verifier,
    )
    identity = await fetch_github_identity(
        gh_token,
        fetch_orgs=bool(cfg.allowed_orgs),
    )

    if mode == "bind":
        assert bind_user_id is not None
        reloaded_bind_user = (await db.execute(select(User).where(User.id == bind_user_id))).scalar_one_or_none()
        if reloaded_bind_user is None or not reloaded_bind_user.is_active:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="当前账号状态异常，请重新登录后再绑定",
            )
        binding = await bind_github_to_user(db, reloaded_bind_user, identity)
        target_user_id = int(reloaded_bind_user.id)
        binding_login = binding.provider_login
        binding_avatar_url = binding.avatar_url
        logger.info("User %s bound GitHub account @%s", reloaded_bind_user.username, binding_login)
        # End any post-commit read transaction (from db.refresh) before external HTTP fetch.
        if hasattr(db, "rollback"):
            await db.rollback()
        avatar_meta = await cache_github_avatar(db, target_user_id, binding_avatar_url)
        if avatar_meta is None:
            avatar_meta = await safe_load_user_avatar_meta(db, target_user_id)
        resolved = resolve_user_avatar(target_user_id, avatar_meta, binding_avatar_url)
        return GitHubOAuthCallbackResponse(
            mode="bind",
            next_path=next_path,
            github_login=binding_login,
            github_avatar_url=binding_avatar_url,
            avatar_url=resolved.avatar_url,
            avatar_source=resolved.avatar_source,
        )

    enforce_allowed_orgs(cfg, identity)
    user, created = await find_or_create_github_user(db, identity, commit=False)
    try:
        db.add(
            UserLoginLog(
                user_id=user.id,
                ip_address=anonymize_ip(ip),
                ip_address_hashed=hash_ip(ip),
                user_agent=request.headers.get("User-Agent", "")[:500],
                login_method="github",
            )
        )
        session_tokens = await begin_session(db, user, prune_expired=not created)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="创建 GitHub 关联账号发生并发冲突，请重试登录",
        ) from None
    except Exception as e:
        logger.warning("Failed to log GitHub login event: %s", e)
        await db.rollback()
        user, created = await find_or_create_github_user(db, identity, commit=False)
        session_tokens = await begin_session(db, user, prune_expired=not created)

    target_user_id = int(user.id)
    # End any post-commit read transaction (from expired-session check) before external HTTP fetch.
    if hasattr(db, "rollback"):
        await db.rollback()
    avatar_meta = await cache_github_avatar(db, target_user_id, identity.avatar_url)
    if avatar_meta is None:
        avatar_meta = await safe_load_user_avatar_meta(db, target_user_id)
    resolved = resolve_user_avatar(target_user_id, avatar_meta, identity.avatar_url)

    return GitHubOAuthCallbackResponse(
        mode="login",
        **session_tokens,
        next_path=next_path,
        created=created,
        github_login=identity.login,
        github_avatar_url=identity.avatar_url,
        avatar_url=resolved.avatar_url,
        avatar_source=resolved.avatar_source,
    )


@router.delete("/github/bind", response_model=Message)
async def github_oauth_unbind(
    db: DbSession,
    current_user: User = Depends(get_current_user),
):
    """解绑当前用户的 GitHub 账号。"""
    await unbind_github_from_user(db, current_user)
    await clear_github_avatar(db, current_user.id)
    logger.info("User %s unbound GitHub account", current_user.username)
    return {"message": "已成功解绑 GitHub 账号"}
