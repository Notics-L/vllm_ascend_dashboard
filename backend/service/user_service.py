from hashlib import scrypt, sha256
from hmac import compare_digest
from secrets import token_bytes

from core.exceptions import AuthError, BadRequestError, ConflictError, NotFoundError
from core.logging import get_logger
from core.permissions import Role
from dao.user_dao import UserDAO
from dao.user_session_dao import UserSessionDAO
from models.user import User

logger = get_logger(__name__)

ADMIN_ROLE = Role.ADMIN.value
MIN_USERNAME_LENGTH = 1
MAX_USERNAME_LENGTH = 64
MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 128
# OWASP-recommended scrypt baseline for new passwords; keep p=3 accepted for legacy hashes.
_SCRYPT_PARAMETERS = (2**15, 8, 1)
_ACCEPTED_SCRYPT_PARAMETERS = frozenset({(2**15, 8, 1), (2**15, 8, 3)})


def _validate_username(username: str) -> str:
    cleaned = username.strip()
    if not MIN_USERNAME_LENGTH <= len(cleaned) <= MAX_USERNAME_LENGTH or "\x00" in cleaned:
        raise BadRequestError(
            "auth.username_length",
            min_length=MIN_USERNAME_LENGTH,
            max_length=MAX_USERNAME_LENGTH,
        )
    return cleaned


def _validate_password(password: str) -> None:
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        raise BadRequestError(
            "auth.password_length",
            min_length=MIN_PASSWORD_LENGTH,
            max_length=MAX_PASSWORD_LENGTH,
        )


def _token_hash(token: str | None) -> str | None:
    if token is None or len(token) != 43:
        return None
    return sha256(token.encode()).hexdigest()


class UserService:
    def __init__(self, dao: UserDAO, sessions: UserSessionDAO | None = None):
        self.dao = dao
        self.sessions = sessions

    def admin_exists(self) -> bool:
        return self.dao.exists_by_role(ADMIN_ROLE)

    def create_initial_admin(self, username: str, password: str) -> bool:
        cleaned_username = _validate_username(username)
        _validate_password(password)

        user = User(
            username=cleaned_username,
            password_hash=_hash_password(password),
            role=ADMIN_ROLE,
        )
        return self.dao.add_if_role_absent(user)

    def list_users(
        self,
        *,
        page: int = 1,
        page_size: int = 20,
        keyword: str | None = None,
        role: Role | None = None,
    ) -> tuple[list[User], int]:
        cleaned_keyword = keyword.strip() if keyword else None
        offset = (page - 1) * page_size
        return self.dao.list_paginated(
            offset=offset,
            limit=page_size,
            keyword=cleaned_keyword or None,
            role=role.value if role else None,
        )

    def create_user(
        self,
        *,
        username: str,
        password: str,
        role: Role,
        operator_id: int,
        email: str | None = None,
        display_name: str | None = None,
    ) -> User:
        cleaned_username = _validate_username(username)
        _validate_password(password)
        cleaned_email = email.strip().lower() if email and email.strip() else None
        cleaned_display_name = (
            display_name.strip() if display_name and display_name.strip() else None
        )

        if self.dao.find_by_username(cleaned_username) is not None:
            raise ConflictError("auth.username_taken")
        if cleaned_email is not None and self.dao.find_by_email(cleaned_email) is not None:
            raise ConflictError("auth.email_taken")

        user = User(
            username=cleaned_username,
            email=cleaned_email,
            display_name=cleaned_display_name,
            password_hash=_hash_password(password),
            role=role.value,
            is_active=True,
        )
        self.dao.add(user)
        self.dao.flush()
        logger.info(
            "user.created",
            operator_id=operator_id,
            target_user_id=user.id,
            target_username=user.username,
            role=user.role,
        )
        return user

    def update_user(
        self,
        user_id: int,
        *,
        role: Role | None = None,
        is_active: bool | None = None,
        operator_id: int,
    ) -> User:
        user = self.dao.find_by_id(user_id)
        if user is None:
            raise NotFoundError("user.not_found")

        if user.id == operator_id:
            if is_active is False or (role is not None and role.value != user.role):
                raise BadRequestError("user.cannot_modify_self")

        if role is not None:
            user.role = role.value
        if is_active is not None:
            user.is_active = is_active
            if not is_active and self.sessions is not None:
                self.sessions.delete_by_user_id(user.id)

        self.dao.flush()
        logger.info(
            "user.updated",
            operator_id=operator_id,
            target_user_id=user.id,
            role=user.role,
            is_active=user.is_active,
        )
        return user

    def reset_password(
        self,
        user_id: int,
        *,
        new_password: str,
        operator_id: int,
    ) -> None:
        _validate_password(new_password)
        user = self.dao.find_by_id(user_id)
        if user is None:
            raise NotFoundError("user.not_found")

        user.password_hash = _hash_password(new_password)
        if self.sessions is not None:
            self.sessions.delete_by_user_id(user.id)
        self.dao.flush()
        logger.info(
            "user.password_reset",
            operator_id=operator_id,
            target_user_id=user.id,
        )

    def change_own_password(
        self,
        user_id: int,
        *,
        current_password: str,
        new_password: str,
        current_token: str | None = None,
    ) -> None:
        _validate_password(new_password)
        user = self.dao.find_by_id(user_id)
        if user is None:
            raise AuthError("auth.login_required")
        if user.password_hash is None:
            raise BadRequestError("auth.password_not_set")
        if not verify_password(current_password, user.password_hash):
            logger.warning("auth.password_change.failed", user_id=user.id, reason="wrong_current")
            raise AuthError("auth.invalid_current_password")

        user.password_hash = _hash_password(new_password)
        if self.sessions is not None:
            self.sessions.delete_by_user_id(
                user.id, exclude_token_hash=_token_hash(current_token)
            )
        self.dao.flush()
        logger.info("auth.password.changed", user_id=user.id)


def _hash_password(password: str) -> str:
    salt = token_bytes(16)
    n, r, p = _SCRYPT_PARAMETERS
    key = _derive_password_key(password, salt)
    return f"scrypt${n}${r}${p}${salt.hex()}${key.hex()}"


def verify_password(password: str, password_hash: str) -> bool:
    try:
        algorithm, n, r, p, encoded_salt, encoded_key = password_hash.split("$")
        params = (int(n), int(r), int(p))
        if algorithm != "scrypt" or params not in _ACCEPTED_SCRYPT_PARAMETERS:
            return False
        salt = bytes.fromhex(encoded_salt)
        expected_key = bytes.fromhex(encoded_key)
        if len(salt) != 16 or len(expected_key) != 64:
            return False
        return compare_digest(_derive_password_key(password, salt, params), expected_key)
    except ValueError:
        return False


def _derive_password_key(
    password: str,
    salt: bytes,
    params: tuple[int, int, int] = _SCRYPT_PARAMETERS,
) -> bytes:
    n, r, p = params
    return scrypt(password.encode(), salt=salt, n=n, r=r, p=p, maxmem=64 * 1024**2)
