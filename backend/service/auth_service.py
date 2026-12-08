from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import token_urlsafe

from core.config import get_settings
from core.exceptions import AuthError, BadRequestError, ConflictError, ForbiddenError
from core.logging import get_logger
from core.permissions import Role
from dao.uow import UnitOfWork
from dao.user_dao import UserDAO
from dao.user_session_dao import UserSessionDAO
from models.user import User
from models.user_session import UserSession
from service.email_sender import EmailSender, create_email_sender
from service.github_oauth_service import GitHubOAuthService, GitHubProfile
from service.system_setting_service import SystemSettingService
from service.user_service import (
    _hash_password,
    _validate_password,
    _validate_username,
    verify_password,
)
from service.verification_service import (
    MAX_VERIFY_ATTEMPTS,
    PURPOSE_REGISTER,
    VerificationService,
    _FailedCodeAttempt,
)

logger = get_logger(__name__)

SESSION_TTL = timedelta(hours=8)
TOKEN_BYTES = 32
# Run the same scrypt check for unknown users and incorrect passwords.
_DUMMY_PASSWORD_HASH = f"scrypt$32768$8$1${'00' * 16}${'00' * 64}"


class AuthService:
    def __init__(
        self,
        users: UserDAO,
        sessions: UserSessionDAO,
        *,
        session_ttl: timedelta | None = None,
    ):
        self.users = users
        self.sessions = sessions
        self.session_ttl = session_ttl or get_settings().session_ttl

    def _issue_session(self, user: User, previous_token: str | None) -> str:
        self.logout(previous_token)
        token = token_urlsafe(TOKEN_BYTES)
        now = datetime.now(UTC)
        user.last_login_at = now
        self.sessions.add(
            UserSession(
                token_hash=sha256(token.encode()).hexdigest(),
                user_id=user.id,
                expires_at=now + self.session_ttl,
            )
        )
        return token

    def login(self, identifier: str, password: str, previous_token: str | None) -> str:
        cleaned = identifier.strip()
        user = (
            self.users.find_by_login_identifier(cleaned)
            if cleaned and "\x00" not in cleaned
            else None
        )
        target_hash = (
            user.password_hash
            if user is not None and user.password_hash is not None
            else _DUMMY_PASSWORD_HASH
        )
        password_matches = verify_password(password, target_hash)
        if not password_matches or user is None or user.password_hash is None:
            logger.warning(
                "auth.login.failed",
                identifier=cleaned,
                reason="invalid_credentials",
            )
            raise AuthError("auth.invalid_credentials")
        if not user.is_active:
            logger.warning(
                "auth.login.failed",
                user_id=user.id,
                username=user.username,
                reason="inactive_user",
            )
            raise AuthError("auth.invalid_credentials")

        token = self._issue_session(user, previous_token)
        logger.info(
            "auth.login.succeeded",
            user_id=user.id,
            username=user.username,
            role=user.role,
            method="password",
        )
        return token

    @classmethod
    def login_two_phase(
        cls,
        uow: UnitOfWork,
        identifier: str,
        password: str,
        previous_token: str | None,
    ) -> str:
        """Keep DB connections free during CPU-bound scrypt verification."""
        cleaned = identifier.strip()
        candidate_id: int | None = None
        candidate_username: str = cleaned
        candidate_is_active = False
        candidate_hash: str | None = None

        if cleaned and "\x00" not in cleaned:
            with uow.readonly() as repo:
                user = repo.users.find_by_login_identifier(cleaned)
                if user is not None:
                    candidate_id = user.id
                    candidate_username = user.username
                    candidate_is_active = user.is_active
                    candidate_hash = user.password_hash

        # Run CPU-intensive scrypt completely outside any DB connection/transaction.
        password_matches = verify_password(
            password,
            candidate_hash if candidate_hash is not None else _DUMMY_PASSWORD_HASH,
        )
        if not password_matches or candidate_id is None or candidate_hash is None:
            logger.warning(
                "auth.login.failed",
                identifier=cleaned,
                reason="invalid_credentials",
            )
            raise AuthError("auth.invalid_credentials")
        if not candidate_is_active:
            logger.warning(
                "auth.login.failed",
                user_id=candidate_id,
                username=candidate_username,
                reason="inactive_user",
            )
            raise AuthError("auth.invalid_credentials")

        with uow.transaction() as repo:
            user = repo.users.find_by_id(candidate_id)
            if user is None or not user.is_active:
                raise AuthError("auth.invalid_credentials")
            service = cls(repo.users, repo.sessions)
            token = service._issue_session(user, previous_token)
            logger.info(
                "auth.login.succeeded",
                user_id=user.id,
                username=user.username,
                role=user.role,
                method="password",
            )
            return token

    def register_by_email(
        self,
        *,
        username: str,
        email: str,
        password: str,
        code: str,
        verification_service: VerificationService,
        previous_token: str | None = None,
        defer_failure_persistence: bool = False,
    ) -> tuple[User, str]:
        cleaned_username = _validate_username(username)
        _validate_password(password)
        normalized_email = verification_service.verify_and_consume(
            email,
            PURPOSE_REGISTER,
            code,
            defer_failure_persistence=defer_failure_persistence,
        )

        if self.users.find_by_username(cleaned_username) is not None:
            raise ConflictError("auth.username_taken")
        if self.users.find_by_email(normalized_email) is not None:
            raise ConflictError("auth.email_taken")

        user = User(
            username=cleaned_username,
            email=normalized_email,
            password_hash=_hash_password(password),
            role=Role.USER.value,
            is_active=True,
        )
        self.users.add(user)
        self.users.flush()
        token = self._issue_session(user, previous_token)
        logger.info(
            "auth.register.succeeded",
            user_id=user.id,
            username=user.username,
            email=user.email,
            method="email",
        )
        return user, token

    def login_with_github(
        self,
        profile: GitHubProfile,
        *,
        previous_token: str | None = None,
    ) -> tuple[User, str]:
        user = self.users.find_by_github_id(profile.github_id)
        is_new = False

        if user is None and profile.verified_email:
            matched_by_email = self.users.find_by_email(profile.verified_email)
            if matched_by_email is not None:
                matched_by_email.github_id = profile.github_id
                user = matched_by_email
                logger.info(
                    "auth.github.linked_existing_email",
                    user_id=user.id,
                    github_id=profile.github_id,
                )

        if user is None:
            username = self._resolve_unique_github_username(profile.login, profile.github_id)
            user = User(
                username=username,
                email=profile.verified_email,
                password_hash=None,
                github_id=profile.github_id,
                display_name=profile.display_name,
                avatar_url=profile.avatar_url,
                role=Role.USER.value,
                is_active=True,
            )
            self.users.add(user)
            self.users.flush()
            is_new = True
        else:
            if not user.is_active:
                logger.warning(
                    "auth.github.login_failed",
                    user_id=user.id,
                    reason="inactive_user",
                )
                raise AuthError("auth.account_disabled")
            if profile.display_name:
                user.display_name = profile.display_name
            if profile.avatar_url:
                user.avatar_url = profile.avatar_url
            if not user.email and profile.verified_email:
                if self.users.find_by_email(profile.verified_email) is None:
                    user.email = profile.verified_email

        token = self._issue_session(user, previous_token)
        logger.info(
            "auth.login.succeeded",
            user_id=user.id,
            username=user.username,
            role=user.role,
            method="github",
            is_new_user=is_new,
        )
        return user, token

    def _resolve_unique_github_username(self, login: str, github_id: int) -> str:
        base = login.strip()[:64] or f"gh_{github_id}"
        if self.users.find_by_username(base) is None:
            return base
        suffix = f"_gh{github_id}"
        candidate = f"{base[: 64 - len(suffix)]}{suffix}"
        if self.users.find_by_username(candidate) is None:
            return candidate
        return f"gh_{github_id}"[:64]

    def current_user(self, token: str | None) -> User:
        token_hash = _token_hash(token)
        user = self.sessions.find_user(token_hash, datetime.now(UTC)) if token_hash else None
        if user is None or not user.is_active:
            logger.debug("auth.session.invalid", has_token=token is not None)
            raise AuthError("auth.login_required")
        return user

    def logout(self, token: str | None) -> None:
        token_hash = _token_hash(token)
        if token_hash is not None:
            self.sessions.delete(token_hash)
            logger.info("auth.logout.succeeded")


def _token_hash(token: str | None) -> str | None:
    if token is None or len(token) != 43:  # token_urlsafe(32) produces 43 characters.
        return None
    return sha256(token.encode()).hexdigest()


class AuthFlowService:
    """Orchestrates multi-step auth flows via UnitOfWork without touching SQLAlchemy directly."""

    def __init__(
        self,
        uow: UnitOfWork,
        *,
        settings_service: SystemSettingService | None = None,
        github_service: GitHubOAuthService | None = None,
        email_sender: EmailSender | None = None,
    ):
        self.uow = uow
        self.settings_service = settings_service or SystemSettingService(uow)
        self.github_service = github_service or GitHubOAuthService()
        self._email_sender_override = email_sender

    def get_providers(self) -> tuple[bool, bool]:
        return self.settings_service.get_auth_providers()

    def current_user(self, token: str | None) -> User:
        with self.uow.readonly() as repo:
            user = AuthService(repo.users, repo.sessions).current_user(token)
            repo.detach(user)
            return user

    def login(self, identifier: str, password: str, previous_token: str | None) -> str:
        return AuthService.login_two_phase(self.uow, identifier, password, previous_token)

    def logout(self, token: str | None) -> None:
        if _token_hash(token) is None:
            return
        with self.uow.transaction() as repo:
            AuthService(repo.users, repo.sessions).logout(token)

    def send_register_code(self, email: str) -> None:
        email_cfg = self.settings_service.get_email_config()
        if not email_cfg.is_ready:
            raise ForbiddenError("auth.email_register_disabled")

        with self.uow.transaction() as repo:
            v_service = VerificationService(repo.verification_codes, repo.users)
            normalized_email, code, ttl_minutes = v_service.issue_register_code(email)

        sender = self._email_sender_override or create_email_sender(email_cfg)
        sender.send_verification_code(
            normalized_email,
            code,
            ttl_minutes=ttl_minutes,
        )

    def register_by_email(
        self,
        *,
        username: str,
        email: str,
        password: str,
        code: str,
        previous_token: str | None = None,
    ) -> tuple[User, str]:
        email_cfg = self.settings_service.get_email_config()
        if not email_cfg.is_ready:
            raise ForbiddenError("auth.email_register_disabled")

        try:
            with self.uow.transaction() as repo:
                auth_service = AuthService(repo.users, repo.sessions)
                v_service = VerificationService(repo.verification_codes, repo.users)
                user, new_token = auth_service.register_by_email(
                    username=username,
                    email=email,
                    password=password,
                    code=code,
                    verification_service=v_service,
                    previous_token=previous_token,
                    defer_failure_persistence=True,
                )
                repo.detach(user)
                return user, new_token
        except _FailedCodeAttempt as failed:
            with self.uow.transaction() as repo:
                repo.verification_codes.record_failed_attempt(
                    failed.record_id,
                    max_attempts=MAX_VERIFY_ATTEMPTS,
                    now=failed.now,
                )
            raise BadRequestError("auth.code_invalid") from None

    def build_github_authorize_url(self, *, state: str, redirect_uri: str) -> str:
        github_cfg = self.settings_service.get_github_config()
        return self.github_service.build_authorize_url(
            github_cfg, state=state, redirect_uri=redirect_uri
        )

    def login_with_github_code(
        self,
        code: str,
        *,
        redirect_uri: str,
        previous_token: str | None = None,
    ) -> tuple[User, str]:
        github_cfg = self.settings_service.get_github_config()
        profile = self.github_service.fetch_profile_by_code(
            github_cfg, code, redirect_uri=redirect_uri
        )
        with self.uow.transaction() as repo:
            auth_service = AuthService(repo.users, repo.sessions)
            user, new_token = auth_service.login_with_github(
                profile, previous_token=previous_token
            )
            repo.detach(user)
            return user, new_token
