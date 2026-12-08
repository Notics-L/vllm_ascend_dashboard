from typing import Annotated

from pydantic import BaseModel, Field, SecretStr


class LoginRequest(BaseModel):
    username: Annotated[str, Field(min_length=1, max_length=128)]
    password: Annotated[SecretStr, Field(min_length=1, max_length=128)]


class SendRegisterCodeRequest(BaseModel):
    email: Annotated[str, Field(min_length=3, max_length=128)]


class RegisterByEmailRequest(BaseModel):
    username: Annotated[str, Field(min_length=1, max_length=64)]
    email: Annotated[str, Field(min_length=3, max_length=128)]
    code: Annotated[str, Field(min_length=6, max_length=6)]
    password: Annotated[SecretStr, Field(min_length=8, max_length=128)]


class AuthProvidersResponse(BaseModel):
    email_register: bool = True
    github_oauth: bool = False


class CurrentUserResponse(BaseModel):
    id: int
    username: str
    email: str | None = None
    display_name: str | None = None
    avatar_url: str | None = None
    role: str
    has_password: bool = True
    permissions: list[str]


class ChangePasswordRequest(BaseModel):
    current_password: Annotated[SecretStr, Field(min_length=1, max_length=128)]
    new_password: Annotated[SecretStr, Field(min_length=8, max_length=128)]
