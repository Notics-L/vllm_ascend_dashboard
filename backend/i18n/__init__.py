from collections.abc import Callable
from locale import getlocale
from os import getenv

from .messages import MESSAGES

Translator = Callable[..., str]


class LocalizedError(ValueError):
    def __init__(self, key: str, **params: object):
        super().__init__(key)
        self.key = key
        self.params = params


def _resolve_language(preferred: str | None = None) -> str:
    language = preferred
    if not language:
        from core.context import get_request_language

        language = get_request_language()
    if not language:
        language = getenv("DASHBOARD_LANGUAGE")
    if not language:
        try:
            language = getlocale()[0] or ""
        except ValueError:
            language = ""
    language_code = language.strip().lower().split(".", 1)[0].replace("_", "-").split("-", 1)[0]
    return "en-US" if language_code in {"en", "english"} else "zh-CN"


def get_translator(language: str | None = None) -> Translator:
    messages = MESSAGES[_resolve_language(language)]

    def translate(key: str, **params: object) -> str:
        template = messages.get(key)
        if template is None:
            return key
        return template.format(**params)

    return translate
