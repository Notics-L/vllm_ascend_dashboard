from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from core.exceptions import AppError
from core.logging import get_logger
from schemas.common import ApiResponse

logger = get_logger(__name__)

_HTTP_STATUS_ERROR_KEYS = {
    400: "common.bad_request",
    401: "auth.login_required",
    403: "auth.forbidden",
    404: "common.not_found",
    405: "common.method_not_allowed",
}


def api_json_response(payload: ApiResponse[Any], status_code: int) -> JSONResponse:
    return JSONResponse(payload.model_dump(mode="json"), status_code=status_code)


def _sanitize_validation_errors(error: RequestValidationError) -> list[dict[str, Any]]:
    sanitized: list[dict[str, Any]] = []
    for item in error.errors():
        loc = [str(part) for part in item.get("loc", ())]
        sanitized.append(
            {
                "field": ".".join(loc),
                "type": str(item.get("type", "validation_error")),
                "reason": str(item.get("msg", "Invalid value")),
            }
        )
    return sanitized


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def handle_app_error(_request: Request, error: AppError) -> JSONResponse:
        if error.status_code >= 500:
            logger.error(
                "app.error",
                error_code=error.key,
                status_code=error.status_code,
            )
        else:
            logger.warning(
                "app.error",
                error_code=error.key,
                status_code=error.status_code,
            )
        return api_json_response(
            ApiResponse[Any].error(error.key, data=error.details, **error.params),
            error.status_code,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        _request: Request, error: RequestValidationError
    ) -> JSONResponse:
        details = _sanitize_validation_errors(error)
        logger.warning(
            "http.validation_failed",
            error_count=len(details),
            fields=[entry["field"] for entry in details],
        )
        return api_json_response(
            ApiResponse[list[dict[str, Any]]].error("common.validation_error", data=details),
            422,
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(
        _request: Request, error: StarletteHTTPException
    ) -> JSONResponse:
        key = _HTTP_STATUS_ERROR_KEYS.get(error.status_code, "common.http_error")
        logger.warning(
            "http.exception",
            error_code=key,
            status_code=error.status_code,
        )
        return api_json_response(
            ApiResponse[None].error(key, status_code=error.status_code),
            error.status_code,
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(_request: Request, _error: Exception) -> JSONResponse:
        logger.exception("http.unhandled_exception")
        return api_json_response(
            ApiResponse[None].error("common.internal_error"),
            500,
        )
