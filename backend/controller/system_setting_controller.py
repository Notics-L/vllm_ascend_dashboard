from typing import Annotated

from fastapi import APIRouter, Depends

from core.deps import SystemSettingServiceDep, require_permissions, verify_csrf_header
from core.permissions import Permission
from models.user import User
from schemas.common import ApiResponse
from schemas.system_settings import (
    AuthSettingsResponse,
    EmailAuthSettingsResponse,
    GitHubOAuthSettingsResponse,
    SendTestEmailRequest,
    UpdateEmailAuthSettingsRequest,
    UpdateGitHubOAuthSettingsRequest,
)
from service.email_sender import EmailRuntimeConfig
from service.github_oauth_service import GitHubRuntimeConfig

router = APIRouter()

ManageAuthSettingsGuard = Annotated[
    User, Depends(require_permissions(Permission.SYSTEM_AUTH_MANAGE))
]


def _to_email_response(cfg: EmailRuntimeConfig) -> EmailAuthSettingsResponse:
    return EmailAuthSettingsResponse(
        enabled=cfg.enabled,
        sender_mode="console" if cfg.sender_mode == "console" else "smtp",
        smtp_host=cfg.smtp_host,
        smtp_port=cfg.smtp_port,
        smtp_username=cfg.smtp_username,
        has_smtp_password=bool(cfg.smtp_password),
        smtp_from=cfg.smtp_from,
        smtp_use_tls=cfg.smtp_use_tls,
    )


def _to_github_response(cfg: GitHubRuntimeConfig) -> GitHubOAuthSettingsResponse:
    return GitHubOAuthSettingsResponse(
        enabled=cfg.enabled,
        client_id=cfg.client_id,
        has_client_secret=bool(cfg.client_secret),
        redirect_uri=cfg.redirect_uri,
    )


@router.get("/auth-settings")
def get_auth_settings(
    _operator: ManageAuthSettingsGuard,
    service: SystemSettingServiceDep,
) -> ApiResponse[AuthSettingsResponse]:
    email_cfg, github_cfg = service.get_auth_settings()
    return ApiResponse[AuthSettingsResponse].ok(
        data=AuthSettingsResponse(
            email=_to_email_response(email_cfg),
            github=_to_github_response(github_cfg),
        ),
        message_key="settings.auth_loaded",
    )


@router.put("/auth-settings/email", dependencies=[Depends(verify_csrf_header)])
def update_email_auth_settings(
    body: UpdateEmailAuthSettingsRequest,
    operator: ManageAuthSettingsGuard,
    service: SystemSettingServiceDep,
) -> ApiResponse[EmailAuthSettingsResponse]:
    cfg = service.update_email_config(
        enabled=body.enabled,
        sender_mode=body.sender_mode,
        smtp_host=body.smtp_host,
        smtp_port=body.smtp_port,
        smtp_username=body.smtp_username,
        smtp_password=body.smtp_password.get_secret_value() if body.smtp_password else None,
        smtp_from=body.smtp_from,
        smtp_use_tls=body.smtp_use_tls,
        operator_id=operator.id,
    )
    return ApiResponse[EmailAuthSettingsResponse].ok(
        data=_to_email_response(cfg),
        message_key="settings.email_saved",
    )


@router.post("/auth-settings/email/test", dependencies=[Depends(verify_csrf_header)])
def send_test_email(
    body: SendTestEmailRequest,
    operator: ManageAuthSettingsGuard,
    service: SystemSettingServiceDep,
) -> ApiResponse[None]:
    service.send_test_email(to_email=body.to_email, operator_id=operator.id)
    return ApiResponse[None].ok(message_key="settings.email_test_sent")


@router.put("/auth-settings/github", dependencies=[Depends(verify_csrf_header)])
def update_github_auth_settings(
    body: UpdateGitHubOAuthSettingsRequest,
    operator: ManageAuthSettingsGuard,
    service: SystemSettingServiceDep,
) -> ApiResponse[GitHubOAuthSettingsResponse]:
    cfg = service.update_github_config(
        enabled=body.enabled,
        client_id=body.client_id,
        client_secret=body.client_secret.get_secret_value() if body.client_secret else None,
        redirect_uri=body.redirect_uri,
        operator_id=operator.id,
    )
    return ApiResponse[GitHubOAuthSettingsResponse].ok(
        data=_to_github_response(cfg),
        message_key="settings.github_saved",
    )
