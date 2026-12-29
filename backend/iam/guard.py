"""One policy per registered method and route template, never per raw URL."""
import logging
import time

from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from api.deps import DbSession, get_current_user, security
from iam.catalog import PERMISSIONS, REQUIRED, ROUTE_PERMISSIONS
from iam.store import effective_access
from infrastructure.persistence.models import User

logger = logging.getLogger(__name__)
RECENT_LOGIN_SECONDS = 15 * 60

# These endpoints perform their own credential / state / signature checks.
# An unknown policy is never interpreted as a public route.
SPECIAL = {
    "entry.register", "entry.login", "entry.oauth", "entry.refresh",
    "share.ci.read", "share.ci.download", "share.contributor.read",
    "share.contributor.download", "hook.github", "hook.voice", "probe.health",
    "consumer.claim", "consumer.ack",
}


def allows(permissions, code: str) -> bool:
    return code in REQUIRED and REQUIRED[code].issubset(permissions)


def require(request: Request, code: str) -> None:
    if not allows(getattr(request.state, "grants", ()), code):
        actor = getattr(request.state, "authenticated_user", None)
        logger.warning("Authorization denied: actor_id=%s permission=%s", getattr(actor, "id", None), code)
        raise HTTPException(403, "没有执行此操作的权限")


async def can_execute(db: AsyncSession, user: User | None, code: str) -> bool:
    """Workers must reload the initiator; never accept a persisted permission list."""
    if user is None or not user.is_active:
        return False
    access = await effective_access(db, user)
    return allows(access["permissions"], code)


async def authorize_request(request: Request, db: DbSession) -> None:
    # FastAPI 0.139 keeps the included router's unprefixed APIRoute on the
    # request. The effective template includes all ancestor prefixes.
    route = request.scope.get("fastapi", {}).get("effective_route_context") or request.scope["route"]
    key = f"{request.method} {route.path_format}"
    code = ROUTE_PERMISSIONS.get(key)
    if not code:
        raise HTTPException(403, "接口尚未登记权限")
    if code in SPECIAL:
        return

    credentials = await security(request)
    if credentials is None:
        raise HTTPException(401, "请先登录", headers={"WWW-Authenticate": "Bearer"})
    user = await get_current_user(credentials, db, request=request)
    request.state.authenticated_user = user
    if code.startswith("self.") or code == "session.authenticated":
        return
    if PERMISSIONS[code]["level"] == "N":
        raise HTTPException(403, "身份类型不匹配")
    access = await effective_access(db, user)
    request.state.grants = frozenset(access["permissions"])
    require(request, code)
    if request.method not in {"GET", "HEAD"} and PERMISSIONS[code]["level"] == "S":
        auth_time = getattr(request.state, "auth_time", 0)
        if type(auth_time) is not int or not 0 <= int(time.time()) - auth_time <= RECENT_LOGIN_SECONDS:
            logger.warning("Reauthentication required: actor_id=%s permission=%s", user.id, code)
            raise HTTPException(428, "此操作需在重新登录后 15 分钟内确认，未执行变更")
    # Existing admin-only dependencies continue to reject unclassified calls.
    # Delegation is allowed only for explicitly delegable operations.
    request.state.delegated = PERMISSIONS[code]["level"] in {"O", "D"}
    request.state.authorization_version = access["authorization_version"]
