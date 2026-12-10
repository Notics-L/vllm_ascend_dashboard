from typing import Any

from sqlalchemy.orm import Session

from models.system_config import (
    SystemAppConfig,
    SystemGitHubConfig,
    SystemSmtpConfig,
    SystemSyncConfig,
)


class SystemConfigDAO:
    """Stateless persistence operations for the singleton config tables.

    Every method is ``staticmethod`` and receives the active ``Session``.
    Keeping the data layer free of session state makes it reusable and lets the
    service layer decide transaction boundaries.
    """

    @staticmethod
    def get_app(session: Session) -> SystemAppConfig | None:
        return session.get(SystemAppConfig, 1)

    @staticmethod
    def get_github(session: Session) -> SystemGitHubConfig | None:
        return session.get(SystemGitHubConfig, 1)

    @staticmethod
    def get_sync(session: Session) -> SystemSyncConfig | None:
        return session.get(SystemSyncConfig, 1)

    @staticmethod
    def get_smtp(session: Session) -> SystemSmtpConfig | None:
        return session.get(SystemSmtpConfig, 1)

    @staticmethod
    def _upsert(
        session: Session,
        model: type,
        values: dict[str, Any],
        *,
        updated_by: int | None,
    ):
        """Insert or update the singleton row, then reload DB-side defaults."""
        record = session.get(model, 1)
        if record is None:
            record = model(id=1)
            session.add(record)
        for key, value in values.items():
            setattr(record, key, value)
        record.updated_by = updated_by
        session.flush()
        session.refresh(record)
        return record

    @staticmethod
    def upsert_app(
        session: Session, values: dict[str, Any], *, updated_by: int | None
    ):
        return SystemConfigDAO._upsert(
            session, SystemAppConfig, values, updated_by=updated_by
        )

    @staticmethod
    def upsert_github(
        session: Session, values: dict[str, Any], *, updated_by: int | None
    ):
        return SystemConfigDAO._upsert(
            session, SystemGitHubConfig, values, updated_by=updated_by
        )

    @staticmethod
    def upsert_sync(
        session: Session, values: dict[str, Any], *, updated_by: int | None
    ):
        return SystemConfigDAO._upsert(
            session, SystemSyncConfig, values, updated_by=updated_by
        )

    @staticmethod
    def upsert_smtp(
        session: Session, values: dict[str, Any], *, updated_by: int | None
    ):
        return SystemConfigDAO._upsert(
            session, SystemSmtpConfig, values, updated_by=updated_by
        )


class SystemConfigRepository:
    """Session-bound facade wired into ``UnitOfWork``.

    It delegates to the static DAO so the service layer never imports
    SQLAlchemy while the pure data operations stay reusable.
    """

    def __init__(self, session: Session):
        self._session = session

    def get_app(self):
        return SystemConfigDAO.get_app(self._session)

    def get_github(self):
        return SystemConfigDAO.get_github(self._session)

    def get_sync(self):
        return SystemConfigDAO.get_sync(self._session)

    def get_smtp(self):
        return SystemConfigDAO.get_smtp(self._session)

    def upsert_app(self, values: dict[str, Any], *, updated_by: int | None):
        return SystemConfigDAO.upsert_app(
            self._session, values, updated_by=updated_by
        )

    def upsert_github(self, values: dict[str, Any], *, updated_by: int | None):
        return SystemConfigDAO.upsert_github(
            self._session, values, updated_by=updated_by
        )

    def upsert_sync(self, values: dict[str, Any], *, updated_by: int | None):
        return SystemConfigDAO.upsert_sync(
            self._session, values, updated_by=updated_by
        )

    def upsert_smtp(self, values: dict[str, Any], *, updated_by: int | None):
        return SystemConfigDAO.upsert_smtp(
            self._session, values, updated_by=updated_by
        )
