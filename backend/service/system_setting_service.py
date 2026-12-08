from typing import Any

from core.crypto import decrypt_secret, encrypt_secret
from core.exceptions import BadRequestError
from core.logging import get_logger
from dao.uow import UnitOfWork
from service.email_sender import EmailRuntimeConfig, create_email_sender
from service.github_oauth_service import GitHubRuntimeConfig
from service.verification_service import normalize_email

logger = get_logger(__name__)

EMAIL_AUTH_KEY = "auth.email"
GITHUB_OAUTH_KEY = "auth.github"


def _clean_str(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def _parse_email_config(raw: dict[str, Any] | None) -> EmailRuntimeConfig:
    if not raw:
        return EmailRuntimeConfig()
    mode = str(raw.get("sender_mode", "smtp")).strip().lower()
    if mode not in {"smtp", "console"}:
        mode = "smtp"
    return EmailRuntimeConfig(
        enabled=bool(raw.get("enabled", False)),
        sender_mode=mode,
        smtp_host=_clean_str(raw.get("smtp_host")),
        smtp_port=int(raw.get("smtp_port") or 587),
        smtp_username=_clean_str(raw.get("smtp_username")),
        smtp_password=decrypt_secret(raw.get("smtp_password")),
        smtp_from=_clean_str(raw.get("smtp_from")),
        smtp_use_tls=bool(raw.get("smtp_use_tls", True)),
    )


def _parse_github_config(raw: dict[str, Any] | None) -> GitHubRuntimeConfig:
    if not raw:
        return GitHubRuntimeConfig()
    return GitHubRuntimeConfig(
        enabled=bool(raw.get("enabled", False)),
        client_id=_clean_str(raw.get("client_id")),
        client_secret=decrypt_secret(raw.get("client_secret")),
        redirect_uri=_clean_str(raw.get("redirect_uri")),
    )


class SystemSettingService:
    """Manages runtime system configuration stored in `system_settings`."""

    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    def get_email_config(self) -> EmailRuntimeConfig:
        with self.uow.readonly() as repo:
            record = repo.system_settings.get(EMAIL_AUTH_KEY)
            raw = dict(record.value) if record is not None else None
        return _parse_email_config(raw)

    def get_github_config(self) -> GitHubRuntimeConfig:
        with self.uow.readonly() as repo:
            record = repo.system_settings.get(GITHUB_OAUTH_KEY)
            raw = dict(record.value) if record is not None else None
        return _parse_github_config(raw)

    def get_auth_settings(self) -> tuple[EmailRuntimeConfig, GitHubRuntimeConfig]:
        with self.uow.readonly() as repo:
            records = repo.system_settings.get_many((EMAIL_AUTH_KEY, GITHUB_OAUTH_KEY))
            email_raw = (
                dict(records[EMAIL_AUTH_KEY].value) if EMAIL_AUTH_KEY in records else None
            )
            github_raw = (
                dict(records[GITHUB_OAUTH_KEY].value) if GITHUB_OAUTH_KEY in records else None
            )
        return _parse_email_config(email_raw), _parse_github_config(github_raw)

    def get_auth_providers(self) -> tuple[bool, bool]:
        email_cfg, github_cfg = self.get_auth_settings()
        return email_cfg.is_ready, github_cfg.is_ready

    def update_email_config(
        self,
        *,
        enabled: bool,
        sender_mode: str,
        smtp_host: str | None,
        smtp_port: int,
        smtp_username: str | None,
        smtp_password: str | None,
        smtp_from: str | None,
        smtp_use_tls: bool,
        operator_id: int,
    ) -> EmailRuntimeConfig:
        cleaned_mode = sender_mode.strip().lower()
        if cleaned_mode not in {"smtp", "console"}:
            raise BadRequestError("settings.invalid_sender_mode")

        cleaned_host = _clean_str(smtp_host)
        cleaned_username = _clean_str(smtp_username)
        cleaned_from = _clean_str(smtp_from)
        new_password = _clean_str(smtp_password)

        with self.uow.transaction() as repo:
            existing_row = repo.system_settings.get(EMAIL_AUTH_KEY)
            existing_raw = dict(existing_row.value) if existing_row is not None else {}
            stored_password = (
                encrypt_secret(new_password)
                if new_password is not None
                else existing_raw.get("smtp_password")
            )

            if enabled and cleaned_mode == "smtp":
                if not cleaned_host or not (cleaned_from or cleaned_username):
                    raise BadRequestError("settings.smtp_incomplete")

            payload = {
                "enabled": enabled,
                "sender_mode": cleaned_mode,
                "smtp_host": cleaned_host,
                "smtp_port": smtp_port,
                "smtp_username": cleaned_username,
                "smtp_password": stored_password,
                "smtp_from": cleaned_from,
                "smtp_use_tls": smtp_use_tls,
            }
            repo.system_settings.upsert(EMAIL_AUTH_KEY, payload, updated_by=operator_id)

        logger.info(
            "settings.email_auth.updated",
            operator_id=operator_id,
            enabled=enabled,
            sender_mode=cleaned_mode,
        )
        return _parse_email_config(payload)

    def update_github_config(
        self,
        *,
        enabled: bool,
        client_id: str | None,
        client_secret: str | None,
        redirect_uri: str | None,
        operator_id: int,
    ) -> GitHubRuntimeConfig:
        cleaned_client_id = _clean_str(client_id)
        cleaned_redirect_uri = _clean_str(redirect_uri)
        new_secret = _clean_str(client_secret)

        with self.uow.transaction() as repo:
            existing_row = repo.system_settings.get(GITHUB_OAUTH_KEY)
            existing_raw = dict(existing_row.value) if existing_row is not None else {}
            stored_secret = (
                encrypt_secret(new_secret)
                if new_secret is not None
                else existing_raw.get("client_secret")
            )

            if enabled and (not cleaned_client_id or not decrypt_secret(stored_secret)):
                raise BadRequestError("settings.github_incomplete")

            payload = {
                "enabled": enabled,
                "client_id": cleaned_client_id,
                "client_secret": stored_secret,
                "redirect_uri": cleaned_redirect_uri,
            }
            repo.system_settings.upsert(GITHUB_OAUTH_KEY, payload, updated_by=operator_id)

        logger.info(
            "settings.github_oauth.updated",
            operator_id=operator_id,
            enabled=enabled,
        )
        return _parse_github_config(payload)

    def send_test_email(
        self,
        *,
        to_email: str,
        operator_id: int,
    ) -> None:
        normalized = normalize_email(to_email)
        # Load saved email config in a short read-only session, then send OUTSIDE any DB session.
        config = self.get_email_config()
        if config.sender_mode == "smtp" and (
            not config.smtp_host or not (config.smtp_from or config.smtp_username)
        ):
            raise BadRequestError("settings.smtp_incomplete")
        create_email_sender(config).send_test_email(normalized)
        logger.info(
            "settings.email_test.sent",
            operator_id=operator_id,
            to_email=normalized,
            sender_mode=config.sender_mode,
        )
