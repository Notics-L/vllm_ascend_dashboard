from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, SecretStr

from core.permissions import Role


class UserCreateRequest(BaseModel):
    username: Annotated[str, Field(min_length=1, max_length=64)]
    password: Annotated[SecretStr, Field(min_length=8, max_length=128)]
    role: Role = Role.USER
    email: Annotated[str | None, Field(default=None, max_length=128)] = None
    display_name: Annotated[str | None, Field(default=None, max_length=64)] = None


class UserUpdateRequest(BaseModel):
    role: Role | None = None
    is_active: bool | None = None


class UserResetPasswordRequest(BaseModel):
    new_password: Annotated[SecretStr, Field(min_length=8, max_length=128)]


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    email: str | None = None
    display_name: str | None = None
    avatar_url: str | None = None
    github_id: int | None = None
    role: str
    is_active: bool
    last_login_at: datetime | None = None
    created_at: datetime


class RoleMetaResponse(BaseModel):
    name: str
    label: str
    description: str
    permissions: list[str]


class PermissionItemResponse(BaseModel):
    code: str
    label: str
    group: str
    roles_expression: str
    allowed_roles: list[str]


class RoleMatrixResponse(BaseModel):
    roles: list[RoleMetaResponse]
    permissions: list[PermissionItemResponse]
