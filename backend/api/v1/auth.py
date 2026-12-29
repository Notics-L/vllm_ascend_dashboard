"""
认证 API 路由
"""
import ipaddress
import logging

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from api.deps import DbSession, get_current_user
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


@router.get("/me", response_model=UserResponse)
async def get_me(db: DbSession, current_user: User = Depends(get_current_user)):
    binding = None
    try:
        binding = await get_user_github_binding(db, current_user.id)
    except Exception as e:
        logger.debug("Skipped GitHub binding lookup on /auth/me: %s", e)
    access = await effective_access(db, current_user)
    return UserResponse(
        **access,
        id=current_user.id,
        username=current_user.username,
        email=current_user.email,
        phone=current_user.phone,
        role=current_user.role,
        is_active=current_user.is_active,
        created_at=current_user.created_at,
        has_password=user_has_local_password(current_user),
        github_login=binding.provider_login if binding else None,
        github_avatar_url=binding.avatar_url if binding else None,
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
        logger.info("User %s bound GitHub account @%s", reloaded_bind_user.username, binding.provider_login)
        return GitHubOAuthCallbackResponse(
            mode="bind",
            next_path=next_path,
            github_login=binding.provider_login,
            github_avatar_url=binding.avatar_url,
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

    return GitHubOAuthCallbackResponse(
        mode="login",
        **session_tokens,
        next_path=next_path,
        created=created,
        github_login=identity.login,
        github_avatar_url=identity.avatar_url,
    )


@router.delete("/github/bind", response_model=Message)
async def github_oauth_unbind(
    db: DbSession,
    current_user: User = Depends(get_current_user),
):
    """解绑当前用户的 GitHub 账号。"""
    await unbind_github_from_user(db, current_user)
    logger.info("User %s unbound GitHub account", current_user.username)
    return {"message": "已成功解绑 GitHub 账号"}
