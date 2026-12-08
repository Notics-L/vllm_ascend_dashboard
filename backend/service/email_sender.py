from dataclasses import dataclass
from email.message import EmailMessage
import smtplib
from typing import Protocol

from core.config import get_settings
from core.exceptions import ServiceUnavailableError
from core.logging import get_logger

logger = get_logger(__name__)


@dataclass(frozen=True, slots=True)
class EmailRuntimeConfig:
    enabled: bool = False
    sender_mode: str = "smtp"  # "smtp" | "console"
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    smtp_from: str | None = None
    smtp_use_tls: bool = True

    @property
    def is_ready(self) -> bool:
        if not self.enabled:
            return False
        if self.sender_mode == "console":
            return True
        return bool(self.smtp_host and (self.smtp_from or self.smtp_username))


class EmailSender(Protocol):
    def send_verification_code(self, to_email: str, code: str, *, ttl_minutes: int) -> None: ...
    def send_test_email(self, to_email: str) -> None: ...


class ConsoleEmailSender:
    """Development email sender that logs verification codes to the backend console."""

    def send_verification_code(self, to_email: str, code: str, *, ttl_minutes: int) -> None:
        logger.info(
            "email.verification_code.console",
            to_email=to_email,
            code=code,
            ttl_minutes=ttl_minutes,
        )

    def send_test_email(self, to_email: str) -> None:
        logger.info("email.test.console", to_email=to_email)


class SmtpEmailSender:
    def __init__(self, config: EmailRuntimeConfig):
        self.config = config

    def _deliver(self, to_email: str, *, subject: str, body: str) -> None:
        from_addr = self.config.smtp_from or self.config.smtp_username
        if not self.config.smtp_host or not from_addr:
            logger.error("email.smtp.not_configured")
            raise ServiceUnavailableError("auth.email_delivery_failed")

        message = EmailMessage()
        message["Subject"] = subject
        message["From"] = from_addr
        message["To"] = to_email
        message.set_content(body)

        try:
            with smtplib.SMTP(self.config.smtp_host, self.config.smtp_port, timeout=10) as smtp:
                if self.config.smtp_use_tls:
                    smtp.starttls()
                if self.config.smtp_username and self.config.smtp_password:
                    smtp.login(self.config.smtp_username, self.config.smtp_password)
                smtp.send_message(message)
        except OSError as error:
            logger.error("email.smtp.send_failed", to_email=to_email, reason=str(error))
            raise ServiceUnavailableError("auth.email_delivery_failed") from error

    def send_verification_code(self, to_email: str, code: str, *, ttl_minutes: int) -> None:
        app_title = get_settings().app_title
        self._deliver(
            to_email,
            subject=f"[{app_title}] 邮箱验证码",
            body=f"您的验证码是：{code}\n\n验证码 {ttl_minutes} 分钟内有效，请勿泄露给他人。",
        )
        logger.info("email.verification_code.sent", to_email=to_email)

    def send_test_email(self, to_email: str) -> None:
        app_title = get_settings().app_title
        self._deliver(
            to_email,
            subject=f"[{app_title}] SMTP 测试邮件",
            body="这是一封测试邮件，说明您的 SMTP 邮件服务配置已正常工作。",
        )
        logger.info("email.test.sent", to_email=to_email)


def create_email_sender(config: EmailRuntimeConfig | None = None) -> EmailSender:
    if config is not None:
        if config.sender_mode == "console":
            return ConsoleEmailSender()
        return SmtpEmailSender(config)
    settings = get_settings()
    if settings.email_sender == "smtp":
        return SmtpEmailSender(
            EmailRuntimeConfig(
                enabled=True,
                sender_mode="smtp",
                smtp_host=settings.smtp_host,
                smtp_port=settings.smtp_port,
                smtp_username=settings.smtp_username,
                smtp_password=settings.smtp_password,
                smtp_from=settings.smtp_from,
                smtp_use_tls=settings.smtp_use_tls,
            )
        )
    return ConsoleEmailSender()
