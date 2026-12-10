from typing import Any

from core.config import get_settings
from core.crypto import encrypt_secret
from core.exceptions import BadRequestError
from core.logging import get_logger
from core.value_utils import ValueUtils
from dao.uow import UnitOfWork

logger = get_logger(__name__)

DEFAULT_SYNC: dict[str, Any] = {
    "ci_sync_interval_minutes": 30,
    "ci_sync_days_back": 7,
    "ci_sync_max_runs_per_workflow": 20,
    "ci_sync_force_full_refresh": False,
    "ci_auto_failure_analysis_enabled": True,
    "model_sync_interval_minutes": 60,
    "model_sync_days_back": 7,
    "model_sync_runs_limit": 50,
    "data_retention_days": 180,
    "project_dashboard_cache_interval_minutes": 30,
    "github_cache_dir": "",
}

DEFAULT_SMTP: dict[str, Any] = {
    "enabled": False,
    "host": "",
    "port": 587,
    "username": "",
    "from_address": "",
    "use_tls": True,
}

ALLOWED_LOG_LEVELS: tuple[str, ...] = (
    "DEBUG",
    "INFO",
    "WARNING",
    "ERROR",
    "CRITICAL",
)


class SystemConfigService:
    """Business service for the core system configuration.

    Each public entry point is a thin orchestrator: it validates the request,
    normalises input, delegates persistence to ``repo.system_config`` and maps
    the stored record back to a response payload. Pure value handling lives in
    ``ValueUtils`` so the same rules are shared across services.
    """

    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    # ------------------------------------------------------------------ #
    # Defaults and record -> payload mapping
    # ------------------------------------------------------------------ #

    @staticmethod
    def _default_app() -> dict[str, Any]:
        """Derive initial application config from bootstrap settings."""
        settings = get_settings()
        return {
            "environment": settings.env,
            "debug": settings.env != "production",
            "log_level": settings.log_level,
            "timezone": "UTC",
        }

    @classmethod
    def _app_from_record(cls, record) -> dict[str, Any]:
        if record is None:
            return cls._default_app()
        defaults = cls._default_app()
        return {
            "environment": ValueUtils.text(
                record.environment, defaults["environment"]
            ),
            "debug": ValueUtils.flag(record.debug),
            "log_level": ValueUtils.text(record.log_level, defaults["log_level"]),
            "timezone": ValueUtils.text(record.timezone, defaults["timezone"]),
        }

    @staticmethod
    def _github_from_record(record) -> dict[str, Any]:
        if record is None:
            return {"owner": "", "repo": "", "token_configured": False}
        return {
            "owner": ValueUtils.text(record.owner),
            "repo": ValueUtils.text(record.repo),
            "token_configured": bool(record.token_encrypted),
        }

    @staticmethod
    def _sync_from_record(record) -> dict[str, Any]:
        if record is None:
            return dict(DEFAULT_SYNC)
        return {
            key: (
                DEFAULT_SYNC[key]
                if getattr(record, key) is None
                else getattr(record, key)
            )
            for key in DEFAULT_SYNC
        }

    @staticmethod
    def _smtp_from_record(record) -> dict[str, Any]:
        if record is None:
            return {**DEFAULT_SMTP, "has_password": False}
        return {
            "enabled": ValueUtils.flag(record.enabled),
            "host": ValueUtils.text(record.host),
            "port": ValueUtils.integer(record.port, DEFAULT_SMTP["port"]),
            "username": ValueUtils.text(record.username),
            "has_password": bool(record.password_encrypted),
            "from_address": ValueUtils.text(record.from_address),
            "use_tls": ValueUtils.flag(record.use_tls, True),
        }

    # ------------------------------------------------------------------ #
    # Input validation (business exceptions, never bare 500s)
    # ------------------------------------------------------------------ #

    @staticmethod
    def _validate_app(values: dict[str, Any]) -> None:
        """Validate application config before persisting.

        ``log_level`` is constrained to the levels understood by the logging
        stack; an unsupported value must surface as a 400 business error.
        """
        if "log_level" not in values:
            return
        level = ValueUtils.text(values["log_level"]).upper()
        if level not in ALLOWED_LOG_LEVELS:
            raise BadRequestError(
                "system_config.invalid_log_level",
                log_level=level or "-",
                allowed=", ".join(ALLOWED_LOG_LEVELS),
            )

    @staticmethod
    def _validate_smtp(effective: dict[str, Any]) -> None:
        """Ensure SMTP has enough data before it can be enabled."""
        if not effective.get("enabled"):
            return
        host = ValueUtils.text(effective.get("host"))
        sender = ValueUtils.text(
            effective.get("from_address")
        ) or ValueUtils.text(effective.get("username"))
        if not host or not sender:
            raise BadRequestError("system_config.smtp_incomplete")

    @staticmethod
    def _validate_github(token: str | None, clear_token: bool) -> None:
        """Reject contradictory token operations with a clear business error."""
        if token and clear_token:
            raise BadRequestError("system_config.github_token_conflict")

    # ------------------------------------------------------------------ #
    # Input normalisation
    # ------------------------------------------------------------------ #

    @staticmethod
    def _normalize_app(values: dict[str, Any]) -> dict[str, Any]:
        normalized = dict(values)
        if "environment" in normalized:
            normalized["environment"] = ValueUtils.text(normalized["environment"])
        if "log_level" in normalized:
            normalized["log_level"] = ValueUtils.text(
                normalized["log_level"]
            ).upper()
        if "timezone" in normalized:
            normalized["timezone"] = ValueUtils.text(normalized["timezone"])
        if "debug" in normalized:
            normalized["debug"] = ValueUtils.flag(normalized["debug"])
        return normalized

    @staticmethod
    def _normalize_sync(values: dict[str, Any]) -> dict[str, Any]:
        normalized: dict[str, Any] = {}
        for key in DEFAULT_SYNC:
            if key not in values:
                continue
            default = DEFAULT_SYNC[key]
            if isinstance(default, bool):
                normalized[key] = ValueUtils.flag(values[key], default)
            elif isinstance(default, int):
                normalized[key] = ValueUtils.integer(values[key], default)
            else:
                normalized[key] = ValueUtils.text(values[key], default)
        return normalized

    @staticmethod
    def _normalize_smtp(values: dict[str, Any]) -> dict[str, Any]:
        normalized: dict[str, Any] = {}
        for key in DEFAULT_SMTP:
            if key not in values:
                continue
            default = DEFAULT_SMTP[key]
            if isinstance(default, bool):
                normalized[key] = ValueUtils.flag(values[key], default)
            elif isinstance(default, int):
                normalized[key] = ValueUtils.integer(values[key], default)
            else:
                normalized[key] = ValueUtils.text(values[key], default)
        return normalized

    # ------------------------------------------------------------------ #
    # Read entry points
    # ------------------------------------------------------------------ #

    def get_config(self) -> dict[str, Any]:
        """Load all core config domains in a single read-only transaction."""
        with self.uow.readonly() as repo:
            return {
                "app": self._app_from_record(repo.system_config.get_app()),
                "github": self._github_from_record(
                    repo.system_config.get_github()
                ),
                "sync": self._sync_from_record(repo.system_config.get_sync()),
                "smtp": self._smtp_from_record(repo.system_config.get_smtp()),
            }

    def get_status(self) -> dict[str, Any]:
        """Return a compact health/status summary for the overview tab."""
        with self.uow.readonly() as repo:
            github = self._github_from_record(repo.system_config.get_github())
            sync = self._sync_from_record(repo.system_config.get_sync())
        settings = get_settings()
        return {
            "environment": settings.env,
            "database_connected": True,
            "github_configured": github["token_configured"]
            and bool(github["owner"]),
            "ci_sync_interval_minutes": sync["ci_sync_interval_minutes"],
        }

    # ------------------------------------------------------------------ #
    # Update entry points
    # ------------------------------------------------------------------ #

    def update_app(self, values: dict[str, Any], *, operator_id: int) -> dict[str, Any]:
        """Validate and persist application configuration."""
        self._validate_app(values)
        normalized = self._normalize_app(values)
        with self.uow.transaction() as repo:
            record = repo.system_config.upsert_app(
                normalized, updated_by=operator_id
            )
            result = self._app_from_record(record)
        logger.info("system_config.app.updated", operator_id=operator_id)
        return result

    def update_github(
        self,
        *,
        owner: str | None,
        repo_name: str | None,
        token: str | None,
        clear_token: bool,
        operator_id: int,
    ) -> dict[str, Any]:
        """Update GitHub repository metadata and optionally rotate the token."""
        self._validate_github(token, clear_token)
        values: dict[str, Any] = {}
        if owner is not None:
            values["owner"] = ValueUtils.text(owner)
        if repo_name is not None:
            values["repo"] = ValueUtils.text(repo_name)
        if clear_token:
            values["token_encrypted"] = None
        elif token:
            values["token_encrypted"] = encrypt_secret(token.strip())
        with self.uow.transaction() as repo:
            record = repo.system_config.upsert_github(
                values, updated_by=operator_id
            )
            result = self._github_from_record(record)
        logger.info("system_config.github.updated", operator_id=operator_id)
        return result

    def update_sync(self, values: dict[str, Any], *, operator_id: int) -> dict[str, Any]:
        """Normalise and persist scheduler/sync configuration."""
        normalized = self._normalize_sync(values)
        with self.uow.transaction() as repo:
            record = repo.system_config.upsert_sync(
                normalized, updated_by=operator_id
            )
            result = self._sync_from_record(record)
        logger.info("system_config.sync.updated", operator_id=operator_id)
        return result

    def update_smtp(
        self,
        values: dict[str, Any],
        *,
        password: str | None,
        operator_id: int,
    ) -> dict[str, Any]:
        """Merge, validate and persist SMTP configuration.

        The effective view combines the stored row with the incoming update so
        that enabling SMTP against previously saved credentials still validates
        correctly.
        """
        normalized = self._normalize_smtp(values)
        with self.uow.transaction() as repo:
            current = self._smtp_from_record(repo.system_config.get_smtp())
            effective = {**current, **normalized}
            self._validate_smtp(effective)
            if password:
                normalized["password_encrypted"] = encrypt_secret(password)
            record = repo.system_config.upsert_smtp(
                normalized, updated_by=operator_id
            )
            result = self._smtp_from_record(record)
        logger.info("system_config.smtp.updated", operator_id=operator_id)
        return result
