from collections.abc import Iterator
from contextlib import contextmanager
from os import getenv

from sqlalchemy import Engine, create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.exc import (
    ArgumentError,
    IntegrityError,
    OperationalError,
    SQLAlchemyError,
    TimeoutError,
)
from sqlalchemy.orm import Session

from core.config import get_settings
from core.exceptions import AppError, ConflictError
from i18n import LocalizedError


def create_database_engine(database_url: str | None = None) -> Engine:
    settings = get_settings()
    resolved_url = database_url if database_url is not None else getenv("DATABASE_URL")
    if not resolved_url:
        raise LocalizedError("db.url_required")

    try:
        url = make_url(resolved_url)
    except (ArgumentError, ValueError):
        raise LocalizedError("db.invalid_url") from None
    if url.port is not None and not 1 <= url.port <= 65535:
        raise LocalizedError("db.invalid_url")

    if url.drivername not in {"postgresql", "postgresql+psycopg"}:
        raise LocalizedError("db.invalid_driver")
    if not url.database:
        raise LocalizedError("db.name_required")

    pg_options = (
        f"-c lock_timeout={settings.db_lock_timeout_ms}ms "
        f"-c statement_timeout={settings.db_statement_timeout_ms}ms"
    )
    return create_engine(
        url.set(drivername="postgresql+psycopg"),
        pool_pre_ping=True,
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_timeout=settings.db_pool_timeout,
        pool_recycle=settings.db_pool_recycle,
        connect_args={"options": pg_options},
    )


class DatabaseError(AppError):
    def __init__(self, key: str, *, unavailable: bool):
        super().__init__(key, status_code=503 if unavailable else 500)
        self.unavailable = unavailable


def _translate_sqlalchemy_error(error: SQLAlchemyError) -> AppError:
    sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
    if sqlstate == "42P01":
        return DatabaseError("db.not_initialized", unavailable=True)
    if sqlstate == "42703":
        return DatabaseError("db.schema_outdated", unavailable=True)
    if isinstance(error, IntegrityError) and sqlstate == "23505":
        return ConflictError("db.unique_conflict")
    if sqlstate in {"55P03", "57014"}:
        return DatabaseError("db.timeout", unavailable=True)
    return DatabaseError(
        "db.operation_failed",
        unavailable=isinstance(error, (OperationalError, TimeoutError)),
    )


@contextmanager
def get_database_session(engine: Engine | None) -> Iterator[Session]:
    """Short-lived transactional session: auto-commits on success, rolls back on error."""
    if engine is None:
        raise DatabaseError("db.url_required", unavailable=True)
    try:
        with Session(engine) as session, session.begin():
            yield session
    except SQLAlchemyError as error:
        raise _translate_sqlalchemy_error(error) from error


@contextmanager
def get_readonly_session(engine: Engine | None) -> Iterator[Session]:
    """Read-only session without opening a write transaction."""
    if engine is None:
        raise DatabaseError("db.url_required", unavailable=True)
    try:
        with Session(engine, autoflush=False, expire_on_commit=False) as session:
            yield session
    except SQLAlchemyError as error:
        raise _translate_sqlalchemy_error(error) from error
