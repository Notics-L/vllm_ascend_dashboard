"""Structured logging for the dashboard API and management commands."""

from functools import lru_cache
import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path

import structlog
from structlog.stdlib import BoundLogger, ProcessorFormatter

from core.config import get_settings

_NAMESPACE = "dashboard"


def get_logger(module: str) -> BoundLogger:
    return structlog.stdlib.get_logger(f"{_NAMESPACE}.{module}")


@lru_cache(maxsize=1)
def configure_logging() -> None:
    """Configure dashboard output once per process at application startup."""
    settings = get_settings()
    logger = logging.getLogger(_NAMESPACE)
    logger.setLevel(settings.log_level)
    logger.propagate = False

    shared_processors = [
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
        structlog.processors.format_exc_info,
    ]
    structlog.configure(
        processors=[
            structlog.stdlib.filter_by_level,
            structlog.contextvars.merge_contextvars,
            *shared_processors,
            ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=BoundLogger,
    )

    def add_output(handler: logging.Handler, renderer) -> None:
        if settings.log_module:
            handler.addFilter(logging.Filter(f"{_NAMESPACE}.{settings.log_module}"))
        handler.setFormatter(
            ProcessorFormatter(
                foreign_pre_chain=shared_processors,
                processors=[ProcessorFormatter.remove_processors_meta, renderer],
            )
        )
        logger.addHandler(handler)

    if settings.log_file:
        path = Path(settings.log_file)
        path.parent.mkdir(parents=True, exist_ok=True)
        add_output(
            RotatingFileHandler(
                path,
                maxBytes=settings.log_max_bytes,
                backupCount=settings.log_backup_count,
                encoding="utf-8",
            ),
            structlog.processors.JSONRenderer(ensure_ascii=False),
        )

    add_output(logging.StreamHandler(), structlog.dev.ConsoleRenderer(colors=False))
