from typing import Any

from i18n import LocalizedError


class AppError(LocalizedError):
    """Base application exception mapped to a unified ApiResponse."""

    default_status: int = 400

    def __init__(
        self,
        key: str,
        *,
        status_code: int | None = None,
        details: Any = None,
        **params: object,
    ):
        super().__init__(key, **params)
        self.status_code = status_code if status_code is not None else self.default_status
        self.details = details


class BadRequestError(AppError):
    default_status = 400


class AuthError(AppError):
    default_status = 401


class ForbiddenError(AppError):
    default_status = 403


class NotFoundError(AppError):
    default_status = 404


class ConflictError(AppError):
    default_status = 409


class ServiceUnavailableError(AppError):
    default_status = 503
