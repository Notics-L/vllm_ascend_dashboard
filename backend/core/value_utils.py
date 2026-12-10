class ValueUtils:
    """Stateless helpers for normalising persisted configuration values.

    These helpers are shared by services so that "empty string vs. None vs.
    default" handling stays consistent across modules.
    """

    @staticmethod
    def text(value: object, default: str = "") -> str:
        """Return a trimmed string, falling back to ``default`` when blank."""
        if value is None:
            return default
        cleaned = str(value).strip()
        return cleaned or default

    @staticmethod
    def integer(value: object, default: int) -> int:
        """Return an int, falling back to ``default`` when value is missing."""
        if value is None:
            return default
        return int(value)

    @staticmethod
    def flag(value: object, default: bool = False) -> bool:
        """Return a bool, falling back to ``default`` when value is missing."""
        if value is None:
            return default
        return bool(value)
