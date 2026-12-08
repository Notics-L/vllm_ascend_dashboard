from typing import Annotated, Literal

from pydantic import BaseModel, Field, SecretStr


class EmailAuthSettingsResponse(BaseModel):
    enabled: bool
    sender_mode: Literal["smtp", "console"]
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    has_smtp_password: bool = False
    smtp_from: str | None = None
    smtp_use_tls: bool = True


class GitHubOAuthSettingsResponse(BaseModel):
    enabled: bool
    client_id: str | None = None
    has_client_secret: bool = False
    redirect_uri: str | None = None


class AuthSettingsResponse(BaseModel):
    email: EmailAuthSettingsResponse
    github: GitHubOAuthSettingsResponse


class UpdateEmailAuthSettingsRequest(BaseModel):
    enabled: bool
    sender_mode: Literal["smtp", "console"] = "smtp"
    smtp_host: Annotated[str | None, Field(default=None, max_length=255)] = None
    smtp_port: Annotated[int, Field(default=587, ge=1, le=65535)] = 587
    smtp_username: Annotated[str | None, Field(default=None, max_length=255)] = None
    smtp_password: Annotated[SecretStr | None, Field(default=None, max_length=255)] = None
    smtp_from: Annotated[str | None, Field(default=None, max_length=255)] = None
    smtp_use_tls: bool = True


class UpdateGitHubOAuthSettingsRequest(BaseModel):
    enabled: bool
    client_id: Annotated[str | None, Field(default=None, max_length=255)] = None
    client_secret: Annotated[SecretStr | None, Field(default=None, max_length=255)] = None
    redirect_uri: Annotated[str | None, Field(default=None, max_length=512)] = None


class SendTestEmailRequest(BaseModel):
    to_email: Annotated[str, Field(min_length=3, max_length=128)]
