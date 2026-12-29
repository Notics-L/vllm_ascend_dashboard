"""User access and refresh tokens share one revocable, fixed-lifetime session."""
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import delete, literal, select

from iam.models import AuthSession
from infrastructure.core.config import settings
from infrastructure.core.security import create_access_token, create_refresh_token
from infrastructure.persistence.models import TokenBlacklist, User


def tokens(user: User, sid: str, authenticated_at: int) -> dict:
    identity = {"sub": user.username, "user_id": user.id, "sid": sid, "auth_time": authenticated_at}
    return {
        "access_token": create_access_token(identity),
        "refresh_token": create_refresh_token(identity),
        "token_type": "bearer",
        "expires_in": settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    }


async def begin_session(db, user: User, *, prune_expired: bool = True) -> dict:
    sid = str(uuid4())
    now = datetime.now(UTC).replace(tzinfo=None)
    db.add(AuthSession(
        sid=sid, user_id=user.id, expires_at=now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
    ))
    await db.commit()
    if prune_expired:
        # Prune expired rows AFTER committing the new session, deleting by PK only
        # to avoid MySQL InnoDB range gap-lock deadlocks on concurrent logins.
        try:
            expired_sids = (
                await db.execute(
                    select(AuthSession.sid)
                    .where(AuthSession.user_id == user.id, AuthSession.expires_at <= now)
                    .limit(100)
                )
            ).scalars().all()
            if expired_sids:
                await db.execute(delete(AuthSession).where(AuthSession.sid.in_(expired_sids)))
                await db.commit()
        except Exception:
            await db.rollback()
    return tokens(user, sid, int(now.replace(tzinfo=UTC).timestamp()))


async def session_user(db, payload: dict) -> User:
    if type(payload.get("user_id")) is not int or not payload.get("sid"):
        raise HTTPException(401, "会话已失效，请重新登录")
    stmt = select(User).join(AuthSession, AuthSession.user_id == User.id).where(
        User.id == payload["user_id"], User.is_active.is_(True), AuthSession.sid == payload["sid"],
        AuthSession.expires_at > datetime.now(UTC).replace(tzinfo=None),
    )
    user = (await db.execute(stmt)).scalar_one_or_none()
    if not user:
        raise HTTPException(401, "会话已失效，请重新登录")
    return user


async def session_user_checked(db, payload: dict) -> User:
    """Validate active session, active user, and token blacklist in one SQL round-trip."""
    jti = payload.get("jti")
    if type(payload.get("user_id")) is not int or not payload.get("sid"):
        if jti:
            revoked = (
                await db.execute(select(TokenBlacklist.id).where(TokenBlacklist.token_jti == jti))
            ).scalar_one_or_none()
            if revoked is not None:
                raise HTTPException(
                    status_code=401,
                    detail="Token 已被撤销",
                    headers={"WWW-Authenticate": "Bearer"},
                )
        raise HTTPException(401, "会话已失效，请重新登录")
    revoked_expr = (
        select(TokenBlacklist.id).where(TokenBlacklist.token_jti == jti).exists()
        if jti
        else literal(False)
    )
    stmt = (
        select(User, revoked_expr.label("is_revoked"))
        .join(AuthSession, AuthSession.user_id == User.id)
        .where(
            User.id == payload["user_id"],
            User.is_active.is_(True),
            AuthSession.sid == payload["sid"],
            AuthSession.expires_at > datetime.now(UTC).replace(tzinfo=None),
        )
    )
    row = (await db.execute(stmt)).first()
    if row is None:
        raise HTTPException(401, "会话已失效，请重新登录")
    user, is_revoked = row
    if is_revoked:
        raise HTTPException(
            status_code=401,
            detail="Token 已被撤销",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


async def revoke_sessions(db, user_id: int, sid: str | None = None):
    stmt = delete(AuthSession).where(AuthSession.user_id == user_id)
    if sid is not None:
        stmt = stmt.where(AuthSession.sid == sid)
    await db.execute(stmt)
