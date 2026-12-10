from typing import Annotated

from fastapi import APIRouter, Depends

from core.deps import (
    SystemConfigServiceDep,
    require_permissions,
    verify_csrf_header,
)
from core.permissions import Permission
from models.user import User
from schemas.common import ApiResponse
from schemas.system_config import (
    AppConfigData,
    AppConfigUpdate,
    GitHubConfigData,
    GitHubConfigUpdate,
    SmtpConfigData,
    SmtpConfigUpdate,
    SyncConfigData,
    SyncConfigUpdate,
    SystemConfigData,
    SystemStatusData,
)

router = APIRouter()

ViewGuard = Annotated[
    User, Depends(require_permissions(Permission.SYSTEM_CONFIG_VIEW))
]
ManageGuard = Annotated[
    User, Depends(require_permissions(Permission.SYSTEM_CONFIG_MANAGE))
]


@router.get("/config")
def get_system_config(
    _operator: ViewGuard,
    service: SystemConfigServiceDep,
) -> ApiResponse[SystemConfigData]:
    """Return all core configuration domains for the settings page."""
    return ApiResponse[SystemConfigData].ok(
        data=SystemConfigData.model_validate(service.get_config()),
        message_key="system_config.loaded",
    )


@router.get("/config/status")
def get_system_status(
    _operator: ViewGuard,
    service: SystemConfigServiceDep,
) -> ApiResponse[SystemStatusData]:
    """Return a compact status summary for the overview tab."""
    return ApiResponse[SystemStatusData].ok(
        data=SystemStatusData.model_validate(service.get_status()),
        message_key="system_config.status_loaded",
    )


@router.put("/config/app", dependencies=[Depends(verify_csrf_header)])
def update_app_config(
    body: AppConfigUpdate,
    operator: ManageGuard,
    service: SystemConfigServiceDep,
) -> ApiResponse[AppConfigData]:
    """Persist application-level configuration after service validation."""
    data = service.update_app(
        body.model_dump(exclude_none=True), operator_id=operator.id
    )
    return ApiResponse[AppConfigData].ok(
        data=AppConfigData.model_validate(data),
        message_key="system_config.app_saved",
    )


@router.put("/config/github", dependencies=[Depends(verify_csrf_header)])
def update_github_config(
    body: GitHubConfigUpdate,
    operator: ManageGuard,
    service: SystemConfigServiceDep,
) -> ApiResponse[GitHubConfigData]:
    """Update repository metadata and optionally rotate the access token."""
    data = service.update_github(
        owner=body.owner,
        repo_name=body.repo,
        token=body.token.get_secret_value() if body.token else None,
        clear_token=body.clear_token,
        operator_id=operator.id,
    )
    return ApiResponse[GitHubConfigData].ok(
        data=GitHubConfigData.model_validate(data),
        message_key="system_config.github_saved",
    )


@router.put("/config/sync", dependencies=[Depends(verify_csrf_header)])
def update_sync_config(
    body: SyncConfigUpdate,
    operator: ManageGuard,
    service: SystemConfigServiceDep,
) -> ApiResponse[SyncConfigData]:
    """Persist scheduler and data-sync configuration."""
    data = service.update_sync(
        body.model_dump(exclude_none=True), operator_id=operator.id
    )
    return ApiResponse[SyncConfigData].ok(
        data=SyncConfigData.model_validate(data),
        message_key="system_config.sync_saved",
    )


@router.put("/config/smtp", dependencies=[Depends(verify_csrf_header)])
def update_smtp_config(
    body: SmtpConfigUpdate,
    operator: ManageGuard,
    service: SystemConfigServiceDep,
) -> ApiResponse[SmtpConfigData]:
    """Persist SMTP delivery settings; secret fields are encrypted."""
    values = body.model_dump(exclude_none=True, exclude={"password"})
    data = service.update_smtp(
        values,
        password=body.password.get_secret_value() if body.password else None,
        operator_id=operator.id,
    )
    return ApiResponse[SmtpConfigData].ok(
        data=SmtpConfigData.model_validate(data),
        message_key="system_config.smtp_saved",
    )
