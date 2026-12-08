from contextvars import ContextVar, Token

_request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)
_request_language_var: ContextVar[str | None] = ContextVar("request_language", default=None)


def get_request_id() -> str | None:
    return _request_id_var.get()


def set_request_id(request_id: str | None) -> Token[str | None]:
    return _request_id_var.set(request_id)


def reset_request_id(token: Token[str | None]) -> None:
    _request_id_var.reset(token)


def get_request_language() -> str | None:
    return _request_language_var.get()


def set_request_language(language: str | None) -> Token[str | None]:
    return _request_language_var.set(language)


def reset_request_language(token: Token[str | None]) -> None:
    _request_language_var.reset(token)
