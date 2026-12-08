from typing import Self

from pydantic import BaseModel

from core.context import get_request_id
from i18n import get_translator


class ApiResponse[T](BaseModel):
    code: str
    message: str
    data: T | None = None
    request_id: str | None = None

    @classmethod
    def build(
        cls,
        code: str,
        *,
        message_key: str | None = None,
        data: T | None = None,
        **params: object,
    ) -> Self:
        message = get_translator()(message_key or code, **params)
        return cls(
            code=code,
            message=message,
            data=data,
            request_id=get_request_id(),
        )

    @classmethod
    def ok(
        cls,
        data: T | None = None,
        *,
        message_key: str = "common.ok",
        **params: object,
    ) -> Self:
        return cls.build("ok", message_key=message_key, data=data, **params)

    @classmethod
    def error(
        cls,
        code: str,
        *,
        message_key: str | None = None,
        data: T | None = None,
        **params: object,
    ) -> Self:
        return cls.build(code, message_key=message_key, data=data, **params)


class PageData[T](BaseModel):
    items: list[T]
    total: int
    page: int
    page_size: int
