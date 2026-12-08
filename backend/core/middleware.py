import re
import time
from uuid import uuid4

import structlog
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from core.context import (
    reset_request_id,
    reset_request_language,
    set_request_id,
    set_request_language,
)
from core.error_handlers import api_json_response
from core.logging import get_logger
from schemas.common import ApiResponse

logger = get_logger(__name__)

_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def _extract_request_id(headers: Headers) -> str:
    candidate = headers.get("x-request-id", "").strip()
    if candidate and _REQUEST_ID_PATTERN.match(candidate):
        return candidate
    return uuid4().hex


def _extract_language(headers: Headers) -> str | None:
    accept_language = headers.get("accept-language", "").strip()
    if not accept_language:
        return None
    primary = accept_language.split(",", 1)[0].split(";", 1)[0].strip()
    return primary or None


class RequestContextMiddleware:
    """Pure ASGI middleware for request ID propagation, i18n, audit timing, and cache policy."""

    def __init__(self, app: ASGIApp, *, no_store_prefixes: tuple[str, ...] = ()) -> None:
        self.app = app
        self.no_store_prefixes = no_store_prefixes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        request_id = _extract_request_id(headers)
        language = _extract_language(headers)
        method = scope.get("method", "")
        path = scope.get("path", "")
        start = time.perf_counter()

        request_id_token = set_request_id(request_id)
        language_token = set_request_language(language)
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(
            request_id=request_id,
            method=method,
            path=path,
        )

        status_code = 500
        response_started = False
        apply_no_store = any(path.startswith(prefix) for prefix in self.no_store_prefixes)

        async def send_wrapper(message: Message) -> None:
            nonlocal status_code, response_started
            if message["type"] == "http.response.start":
                response_started = True
                status_code = message["status"]
                mutable_headers = MutableHeaders(scope=message)
                mutable_headers["X-Request-ID"] = request_id
                if apply_no_store:
                    mutable_headers["Cache-Control"] = "no-store"
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception:
            logger.exception("http.unhandled_exception")
            if not response_started:
                response = api_json_response(
                    ApiResponse[None].error("common.internal_error"),
                    500,
                )
                await response(scope, receive, send_wrapper)
            else:
                raise
        finally:
            duration_ms = round((time.perf_counter() - start) * 1000, 2)
            state = scope.get("state")
            user_id = state.get("user_id") if isinstance(state, dict) else None
            log_fields: dict[str, object] = {
                "status_code": status_code,
                "duration_ms": duration_ms,
            }
            if user_id is not None:
                log_fields["user_id"] = user_id
            logger.info("http.request.completed", **log_fields)
            structlog.contextvars.clear_contextvars()
            reset_request_language(language_token)
            reset_request_id(request_id_token)
