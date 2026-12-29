"""
API 依赖注入
"""
import logging
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from iam.sessions import session_user_checked
from infrastructure.core.github_audit import github_actor, github_feature
from infrastructure.core.security import decode_token
from infrastructure.db.base import get_db
from infrastructure.persistence.models import User

logger = logging.getLogger(__name__)

security = HTTPBearer()


async def identify_github_feature(request: Request) -> None:
    module = getattr(request.scope.get("endpoint"), "__module__", None)
    if module:
        github_feature.set(module.rsplit(".", 1)[-1][:40])


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(security)],
    db: Annotated[AsyncSession, Depends(get_db)],
    request: Request = None,
) -> User:
    """获取当前登录用户"""
    if request is not None and hasattr(request.state, "authenticated_user"):
        return request.state.authenticated_user
    token = credentials.credentials
    payload = decode_token(token)

    if payload is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token 无效或已过期",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if payload.get("token_type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="必须使用访问Token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        user = await session_user_checked(db, payload)
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Token/session check failed (fail-closed): %s", e)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="认证状态校验服务暂时不可用，请稍后重试",
        ) from e
    if request is not None:
        request.state.auth_time = payload.get("auth_time", 0)
    github_actor.set(user.username)
    return user


async def get_current_active_admin_user(
    current_user: Annotated[User, Depends(get_current_user)],
    request: Request = None,
) -> User:
    """获取当前登录的管理员用户"""
    if request is not None and getattr(request.state, "delegated", False):
        return current_user
    if current_user.role not in ["admin", "super_admin"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="权限不足",
        )
    return current_user


async def get_current_active_super_admin_user(
    current_user: Annotated[User, Depends(get_current_user)]
) -> User:
    """获取当前登录的超级管理员用户"""
    if current_user.role != "super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="权限不足",
        )
    return current_user


CurrentUser = Annotated[User, Depends(get_current_user)]
CurrentAdminUser = Annotated[User, Depends(get_current_active_admin_user)]
CurrentSuperAdminUser = Annotated[User, Depends(get_current_active_super_admin_user)]
DbSession = Annotated[AsyncSession, Depends(get_db)]
