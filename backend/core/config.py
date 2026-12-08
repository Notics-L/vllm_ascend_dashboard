from dataclasses import dataclass
from datetime import timedelta
from functools import lru_cache
from os import getenv
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parent.parent


def load_env(*, override: bool = False) -> None:
    load_dotenv(BACKEND_ROOT / ".env", override=override)


def _parse_bool(value: str | None, *, default: bool) -> bool:
    if value is None:
        return default
    return value.strip().lower() not in {"0", "false", "no", "off"}


def _parse_positive_int(value: str | None, *, default: int) -> int:
    if value is None:
        return default
    try:
        parsed = int(value.strip())
    except ValueError:
        return default
    return parsed if parsed > 0 else default


@dataclass(frozen=True, slots=True)
class Settings:
    app_title: str
    env: str
    secret_key: str | None
    database_url: str | None
    db_pool_size: int
    db_max_overflow: int
    db_pool_timeout: int
    db_pool_recycle: int
    db_lock_timeout_ms: int
    db_statement_timeout_ms: int
    cookie_secure: bool
    cookie_path: str
    session_cookie_name: str
    session_ttl_hours: int
    language: str | None
    log_level: str
    log_module: str | None
    log_file: str | None
    log_max_bytes: int
    log_backup_count: int
    # Email verification settings
    email_sender: str
    smtp_host: str | None
    smtp_port: int
    smtp_username: str | None
    smtp_password: str | None
    smtp_from: str | None
    smtp_use_tls: bool
    # GitHub OAuth settings
    github_client_id: str | None
    github_client_secret: str | None
    github_redirect_uri: str | None

    @property
    def session_ttl(self) -> timedelta:
        return timedelta(hours=self.session_ttl_hours)

    @property
    def github_oauth_enabled(self) -> bool:
        return bool(self.github_client_id and self.github_client_secret)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings(
        app_title=getenv("DASHBOARD_APP_TITLE", "vLLM Ascend Dashboard"),
        env=getenv("DASHBOARD_ENV", "development").strip().lower(),
        secret_key=getenv("DASHBOARD_SECRET_KEY") or None,
        database_url=getenv("DATABASE_URL") or None,
        db_pool_size=_parse_positive_int(getenv("DB_POOL_SIZE"), default=10),
        db_max_overflow=_parse_positive_int(getenv("DB_MAX_OVERFLOW"), default=20),
        db_pool_timeout=_parse_positive_int(getenv("DB_POOL_TIMEOUT"), default=10),
        db_pool_recycle=_parse_positive_int(getenv("DB_POOL_RECYCLE"), default=1800),
        db_lock_timeout_ms=_parse_positive_int(getenv("DB_LOCK_TIMEOUT_MS"), default=5000),
        db_statement_timeout_ms=_parse_positive_int(
            getenv("DB_STATEMENT_TIMEOUT_MS"), default=30000
        ),
        cookie_secure=_parse_bool(getenv("DASHBOARD_COOKIE_SECURE"), default=True),
        cookie_path=getenv("DASHBOARD_COOKIE_PATH", "/api").strip() or "/api",
        session_cookie_name=getenv("DASHBOARD_SESSION_COOKIE", "dashboard_session").strip()
        or "dashboard_session",
        session_ttl_hours=_parse_positive_int(getenv("DASHBOARD_SESSION_TTL_HOURS"), default=8),
        language=getenv("DASHBOARD_LANGUAGE") or None,
        log_level=getenv("DASHBOARD_LOG_LEVEL", "INFO").strip().upper() or "INFO",
        log_module=getenv("DASHBOARD_LOG_MODULE") or None,
        log_file=getenv("DASHBOARD_LOG_FILE") or None,
        log_max_bytes=_parse_positive_int(
            getenv("DASHBOARD_LOG_MAX_BYTES"), default=10 * 1024 * 1024
        ),
        log_backup_count=_parse_positive_int(getenv("DASHBOARD_LOG_BACKUP_COUNT"), default=5),
        email_sender=getenv("DASHBOARD_EMAIL_SENDER", "console").strip().lower() or "console",
        smtp_host=getenv("SMTP_HOST") or None,
        smtp_port=_parse_positive_int(getenv("SMTP_PORT"), default=587),
        smtp_username=getenv("SMTP_USERNAME") or None,
        smtp_password=getenv("SMTP_PASSWORD") or None,
        smtp_from=getenv("SMTP_FROM") or getenv("SMTP_USERNAME") or None,
        smtp_use_tls=_parse_bool(getenv("SMTP_USE_TLS"), default=True),
        github_client_id=getenv("GITHUB_CLIENT_ID") or None,
        github_client_secret=getenv("GITHUB_CLIENT_SECRET") or None,
        github_redirect_uri=getenv("GITHUB_REDIRECT_URI") or None,
    )


def reset_settings_cache() -> None:
    get_settings.cache_clear()
