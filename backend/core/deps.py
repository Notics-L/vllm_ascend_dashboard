from collections.abc import Callable, Iterator
from typing import Annotated

import structlog
from fastapi import Cookie, Depends, Header, Request
from sqlalchemy.orm import Session

from core.config import get_settings
from core.exceptions import ForbiddenError
from core.logging import get_logger
from core.permissions import has_permissions
from dao.uow import UnitOfWork
from dao.user_dao import UserDAO
from dao.user_session_dao import UserSessionDAO
from db.session import get_database_session
from models.user import User
from service.auth_service import AuthFlowService
from service.github_oauth_service import GitHubOAuthService
from service.system_config_service import SystemConfigService
from service.system_setting_service import SystemSettingService
from service.user_service import UserService

logger = get_logger(__name__)

_STATE_CHANGING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
SESSION_COOKIE = get_settings().session_cookie_name
SessionToken = Annotated[str | None, Cookie(alias=SESSION_COOKIE)]


def get_db_session(request: Request) -> Iterator[Session]:
    with get_database_session(request.app.state.database_engine) as session:
        yield session


DbSession = Annotated[Session, Depends(get_db_session, scope="function")]


def get_unit_of_work(request: Request) -> UnitOfWork:
    return UnitOfWork(request.app.state.database_engine)


UnitOfWorkDep = Annotated[UnitOfWork, Depends(get_unit_of_work)]


def get_user_service(session: DbSession) -> UserService:
    return UserService(UserDAO(session), UserSessionDAO(session))


UserServiceDep = Annotated[UserService, Depends(get_user_service)]


def get_github_oauth_service() -> GitHubOAuthService:
    return GitHubOAuthService()


GitHubOAuthServiceDep = Annotated[GitHubOAuthService, Depends(get_github_oauth_service)]


def get_system_setting_service(uow: UnitOfWorkDep) -> SystemSettingService:
    return SystemSettingService(uow)


SystemSettingServiceDep = Annotated[
    SystemSettingService, Depends(get_system_setting_service)
]


def get_system_config_service(uow: UnitOfWorkDep) -> SystemConfigService:
    return SystemConfigService(uow)


SystemConfigServiceDep = Annotated[
    SystemConfigService, Depends(get_system_config_service)
]


def get_auth_flow_service(
    uow: UnitOfWorkDep,
    settings_service: SystemSettingServiceDep,
    github_service: GitHubOAuthServiceDep,
) -> AuthFlowService:
    return AuthFlowService(
        uow,
        settings_service=settings_service,
        github_service=github_service,
    )


AuthFlowDep = Annotated[AuthFlowService, Depends(get_auth_flow_service)]


def verify_csrf_header(
    request: Request,
    x_dashboard_request: Annotated[str | None, Header()] = None,
) -> None:
    if request.method in _STATE_CHANGING_METHODS and x_dashboard_request != "1":
        logger.warning("auth.csrf_check.failed")
        raise ForbiddenError("auth.csrf_check_failed")


def get_current_user(
    request: Request,
    flow: AuthFlowDep,
    token: SessionToken = None,
) -> User:
    user = flow.current_user(token)
    request.state.user_id = user.id
    structlog.contextvars.bind_contextvars(user_id=user.id, username=user.username)
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


def require_roles(*allowed_roles: str) -> Callable[[CurrentUser], User]:
    allowed = frozenset(allowed_roles)

    def _check_role(user: CurrentUser) -> User:
        if user.role not in allowed:
            logger.warning(
                "auth.role_check.failed",
                user_role=user.role,
                required_roles=sorted(allowed),
            )
            raise ForbiddenError("auth.forbidden")
        return user

    return _check_role


def require_permissions(*required_permissions: str) -> Callable[[CurrentUser], User]:
    required = tuple(required_permissions)

    def _check_permissions(user: CurrentUser) -> User:
        if not has_permissions(user.role, required):
            logger.warning(
                "auth.permission_check.failed",
                user_role=user.role,
                required_permissions=list(required),
            )
            raise ForbiddenError("auth.forbidden")
        return user

    return _check_permissions
