from typing import Annotated

from fastapi import APIRouter, Depends, Query

from core.deps import UserServiceDep, require_permissions, verify_csrf_header
from core.permissions import Permission, Role, get_permission_registry
from models.user import User
from schemas.common import ApiResponse, PageData
from schemas.user import (
    PermissionItemResponse,
    RoleMatrixResponse,
    RoleMetaResponse,
    UserCreateRequest,
    UserResetPasswordRequest,
    UserResponse,
    UserUpdateRequest,
)

router = APIRouter()

ManageUsersGuard = Annotated[User, Depends(require_permissions(Permission.SYSTEM_USERS_MANAGE))]


@router.get("/role-matrix")
def get_role_matrix(_operator: ManageUsersGuard) -> ApiResponse[RoleMatrixResponse]:
    registry = get_permission_registry()
    roles = [
        RoleMetaResponse(
            name=role.name,
            label=role.label,
            description=role.description,
            permissions=list(registry.role_permissions.get(role.name, ())),
        )
        for role in registry.roles.values()
    ]
    permissions = [
        PermissionItemResponse(
            code=item.code,
            label=item.label,
            group=item.group,
            roles_expression=item.roles_expression,
            allowed_roles=sorted(item.allowed_roles),
        )
        for item in registry.permissions.values()
    ]
    return ApiResponse[RoleMatrixResponse].ok(
        data=RoleMatrixResponse(roles=roles, permissions=permissions),
        message_key="user.role_matrix_loaded",
    )


@router.get("")
def list_users(
    _operator: ManageUsersGuard,
    service: UserServiceDep,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    keyword: str | None = Query(None, max_length=64),
    role: Role | None = Query(None),
) -> ApiResponse[PageData[UserResponse]]:
    users, total = service.list_users(
        page=page,
        page_size=page_size,
        keyword=keyword,
        role=role,
    )
    return ApiResponse[PageData[UserResponse]].ok(
        data=PageData(
            items=[UserResponse.model_validate(user) for user in users],
            total=total,
            page=page,
            page_size=page_size,
        ),
        message_key="user.list_loaded",
    )


@router.post("", dependencies=[Depends(verify_csrf_header)])
def create_user(
    body: UserCreateRequest,
    operator: ManageUsersGuard,
    service: UserServiceDep,
) -> ApiResponse[UserResponse]:
    user = service.create_user(
        username=body.username,
        password=body.password.get_secret_value(),
        role=body.role,
        operator_id=operator.id,
        email=body.email,
        display_name=body.display_name,
    )
    return ApiResponse[UserResponse].ok(
        data=UserResponse.model_validate(user),
        message_key="user.created",
    )


@router.patch("/{user_id}", dependencies=[Depends(verify_csrf_header)])
def update_user(
    user_id: int,
    body: UserUpdateRequest,
    operator: ManageUsersGuard,
    service: UserServiceDep,
) -> ApiResponse[UserResponse]:
    user = service.update_user(
        user_id,
        role=body.role,
        is_active=body.is_active,
        operator_id=operator.id,
    )
    return ApiResponse[UserResponse].ok(
        data=UserResponse.model_validate(user),
        message_key="user.updated",
    )


@router.post("/{user_id}/reset-password", dependencies=[Depends(verify_csrf_header)])
def reset_password(
    user_id: int,
    body: UserResetPasswordRequest,
    operator: ManageUsersGuard,
    service: UserServiceDep,
) -> ApiResponse[None]:
    service.reset_password(
        user_id,
        new_password=body.new_password.get_secret_value(),
        operator_id=operator.id,
    )
    return ApiResponse[None].ok(message_key="user.password_reset")
