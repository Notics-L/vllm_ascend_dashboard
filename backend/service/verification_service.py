from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from hmac import compare_digest
import re
from secrets import randbelow

from core.exceptions import AppError, BadRequestError, ConflictError
from core.logging import get_logger
from dao.user_dao import UserDAO
from dao.verification_code_dao import VerificationCodeDAO
from models.verification_code import VerificationCode
from service.email_sender import EmailSender

logger = get_logger(__name__)

CODE_TTL = timedelta(minutes=5)
SEND_COOLDOWN = timedelta(seconds=60)
MAX_VERIFY_ATTEMPTS = 5
PURPOSE_REGISTER = "register"

_EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def normalize_email(email: str) -> str:
    cleaned = email.strip().lower()
    if not cleaned or len(cleaned) > 128 or not _EMAIL_PATTERN.match(cleaned):
        raise BadRequestError("auth.invalid_email")
    return cleaned


def _hash_code(code: str) -> str:
    return sha256(code.encode("utf-8")).hexdigest()


class _FailedCodeAttempt(Exception):
    def __init__(self, record_id: int, now: datetime):
        self.record_id = record_id
        self.now = now


class VerificationService:
    def __init__(
        self,
        codes: VerificationCodeDAO,
        users: UserDAO,
        email_sender: EmailSender | None = None,
    ):
        self.codes = codes
        self.users = users
        self.email_sender = email_sender

    def issue_register_code(self, email: str) -> tuple[str, str, int]:
        """Persist a new verification code inside a short DB transaction (no network I/O)."""
        normalized = normalize_email(email)
        if self.users.find_by_email(normalized) is not None:
            raise ConflictError("auth.email_taken")

        now = datetime.now(UTC)
        latest = self.codes.find_latest(normalized, PURPOSE_REGISTER, for_update=True)
        if latest is not None:
            elapsed = now - latest.created_at
            if elapsed < SEND_COOLDOWN:
                remaining = max(1, int((SEND_COOLDOWN - elapsed).total_seconds()))
                raise AppError(
                    "auth.code_cooldown",
                    status_code=429,
                    seconds=remaining,
                )

        code = f"{randbelow(1_000_000):06d}"
        self.codes.invalidate_active(normalized, PURPOSE_REGISTER, now)
        self.codes.add(
            VerificationCode(
                email=normalized,
                purpose=PURPOSE_REGISTER,
                code_hash=_hash_code(code),
                expires_at=now + CODE_TTL,
                attempts=0,
            )
        )
        ttl_minutes = int(CODE_TTL.total_seconds() // 60)
        logger.info("auth.register_code.issued", email=normalized)
        return normalized, code, ttl_minutes

    def send_register_code(self, email: str) -> None:
        normalized, code, ttl_minutes = self.issue_register_code(email)
        if self.email_sender is not None:
            self.email_sender.send_verification_code(
                normalized,
                code,
                ttl_minutes=ttl_minutes,
            )

    def verify_and_consume(
        self,
        email: str,
        purpose: str,
        code: str,
        *,
        defer_failure_persistence: bool = False,
    ) -> str:
        normalized = normalize_email(email)
        cleaned_code = code.strip()
        now = datetime.now(UTC)
        # Row-level lock prevents concurrent replay of the same verification code.
        record = self.codes.find_latest(normalized, purpose, for_update=True)

        if (
            record is None
            or record.consumed_at is not None
            or record.expires_at <= now
            or record.attempts >= MAX_VERIFY_ATTEMPTS
        ):
            raise BadRequestError("auth.code_invalid")

        if not compare_digest(_hash_code(cleaned_code), record.code_hash):
            if defer_failure_persistence and record.id is not None:
                raise _FailedCodeAttempt(record.id, now)
            record.attempts += 1
            if record.attempts >= MAX_VERIFY_ATTEMPTS:
                record.consumed_at = now
            raise BadRequestError("auth.code_invalid")

        record.consumed_at = now
        return normalized
