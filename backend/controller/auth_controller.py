from secrets import token_urlsafe
from typing import Annotated
from urllib.parse import quote, unquote, urlencode

from fastapi import APIRouter, Cookie, Depends, Query, Request, Response
from fastapi.responses import RedirectResponse

from core.config import get_settings
from core.deps import (
    AuthFlowDep,
    CurrentUser,
    SessionToken,
    UserServiceDep,
    verify_csrf_header,
)
from core.exceptions import AppError
from core.permissions import get_role_permissions
from models.user import User
from schemas.auth import (
    AuthProvidersResponse,
    ChangePasswordRequest,
    CurrentUserResponse,
    LoginRequest,
    RegisterByEmailRequest,
    SendRegisterCodeRequest,
)
from schemas.common import ApiResponse

router = APIRouter()

_OAUTH_STATE_COOKIE = "dashboard_oauth_state"
_OAUTH_STATE_TTL_SECONDS = 300


def _set_session_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        settings.session_cookie_name,
        token,
        path=settings.cookie_path,
        max_age=int(settings.session_ttl.total_seconds()),
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )


def _to_current_user_response(user: User) -> CurrentUserResponse:
    return CurrentUserResponse(
        id=user.id,
        username=user.username,
        email=user.email,
        display_name=user.display_name,
        avatar_url=user.avatar_url,
        role=user.role,
        has_password=user.password_hash is not None,
        permissions=get_role_permissions(user.role),
    )


def _safe_redirect_path(candidate: str | None) -> str:
    if not candidate or not candidate.startswith("/") or candidate.startswith("//"):
        return "/home"
    return candidate


def _resolve_github_redirect_uri(request: Request) -> str:
    settings = get_settings()
    if settings.github_redirect_uri:
        return settings.github_redirect_uri
    return str(request.url_for("github_callback"))


@router.get("/providers")
def get_auth_providers(flow: AuthFlowDep) -> ApiResponse[AuthProvidersResponse]:
    email_register, github_oauth = flow.get_providers()
    return ApiResponse[AuthProvidersResponse].ok(
        data=AuthProvidersResponse(
            email_register=email_register,
            github_oauth=github_oauth,
        )
    )


@router.post("/login", dependencies=[Depends(verify_csrf_header)])
def login(
    body: LoginRequest,
    response: Response,
    flow: AuthFlowDep,
    token: SessionToken = None,
) -> ApiResponse[None]:
    new_token = flow.login(body.username, body.password.get_secret_value(), token)
    _set_session_cookie(response, new_token)
    return ApiResponse[None].ok(message_key="auth.login_success")


@router.post("/register/code", dependencies=[Depends(verify_csrf_header)])
def send_register_code(
    body: SendRegisterCodeRequest,
    flow: AuthFlowDep,
) -> ApiResponse[None]:
    flow.send_register_code(body.email)
    return ApiResponse[None].ok(message_key="auth.code_sent")


@router.post("/register", dependencies=[Depends(verify_csrf_header)])
def register_by_email(
    body: RegisterByEmailRequest,
    response: Response,
    flow: AuthFlowDep,
    token: SessionToken = None,
) -> ApiResponse[CurrentUserResponse]:
    user, new_token = flow.register_by_email(
        username=body.username,
        email=body.email,
        password=body.password.get_secret_value(),
        code=body.code,
        previous_token=token,
    )
    _set_session_cookie(response, new_token)
    return ApiResponse[CurrentUserResponse].ok(
        data=_to_current_user_response(user),
        message_key="auth.register_success",
    )


@router.get("/github/login")
def github_login(
    request: Request,
    flow: AuthFlowDep,
    redirect: str | None = Query(default=None),
) -> RedirectResponse:
    settings = get_settings()
    state = token_urlsafe(24)
    safe_next = _safe_redirect_path(redirect)
    authorize_url = flow.build_github_authorize_url(
        state=state,
        redirect_uri=_resolve_github_redirect_uri(request),
    )
    response = RedirectResponse(url=authorize_url, status_code=302)
    response.set_cookie(
        _OAUTH_STATE_COOKIE,
        f"{state}|{quote(safe_next, safe='')}",
        path=settings.cookie_path,
        max_age=_OAUTH_STATE_TTL_SECONDS,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )
    return response


@router.get("/github/callback", name="github_callback")
def github_callback(
    request: Request,
    flow: AuthFlowDep,
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    oauth_state_cookie: Annotated[str | None, Cookie(alias=_OAUTH_STATE_COOKIE)] = None,
    token: SessionToken = None,
) -> RedirectResponse:
    settings = get_settings()

    def _error_redirect(error_key: str) -> RedirectResponse:
        query = urlencode({"oauth_error": error_key})
        resp = RedirectResponse(url=f"/user/login?{query}", status_code=302)
        resp.delete_cookie(_OAUTH_STATE_COOKIE, path=settings.cookie_path)
        return resp

    if not code or not state or not oauth_state_cookie or "|" not in oauth_state_cookie:
        return _error_redirect("auth.github_state_invalid")

    expected_state, encoded_next = oauth_state_cookie.split("|", 1)
    if state != expected_state:
        return _error_redirect("auth.github_state_invalid")

    next_path = _safe_redirect_path(unquote(encoded_next))
    try:
        _user, new_token = flow.login_with_github_code(
            code,
            redirect_uri=_resolve_github_redirect_uri(request),
            previous_token=token,
        )
    except AppError as error:
        return _error_redirect(error.key)

    response = RedirectResponse(url=next_path, status_code=302)
    response.delete_cookie(_OAUTH_STATE_COOKIE, path=settings.cookie_path)
    _set_session_cookie(response, new_token)
    return response


@router.get("/me")
def current_user(user: CurrentUser) -> ApiResponse[CurrentUserResponse]:
    return ApiResponse[CurrentUserResponse].ok(
        data=_to_current_user_response(user),
        message_key="auth.current_user_loaded",
    )


@router.post("/password", dependencies=[Depends(verify_csrf_header)])
def change_password(
    body: ChangePasswordRequest,
    user: CurrentUser,
    user_service: UserServiceDep,
    token: SessionToken = None,
) -> ApiResponse[None]:
    user_service.change_own_password(
        user.id,
        current_password=body.current_password.get_secret_value(),
        new_password=body.new_password.get_secret_value(),
        current_token=token,
    )
    return ApiResponse[None].ok(message_key="auth.password_changed")


@router.post("/logout", dependencies=[Depends(verify_csrf_header)])
def logout(
    response: Response,
    flow: AuthFlowDep,
    token: SessionToken = None,
) -> ApiResponse[None]:
    settings = get_settings()
    flow.logout(token)
    response.delete_cookie(
        settings.session_cookie_name,
        path=settings.cookie_path,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )
    return ApiResponse[None].ok(message_key="auth.logout_success")
