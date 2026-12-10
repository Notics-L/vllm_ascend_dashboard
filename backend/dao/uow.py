from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from dao.system_config_dao import SystemConfigRepository
from dao.system_setting_dao import SystemSettingDAO
from dao.user_dao import UserDAO
from dao.user_session_dao import UserSessionDAO
from dao.verification_code_dao import VerificationCodeDAO
from db.session import get_database_session, get_readonly_session


class RepositoryBundle:
    """DAO bundle sharing a single database session and transaction."""

    def __init__(self, session: Session):
        self._session = session
        self.users = UserDAO(session)
        self.sessions = UserSessionDAO(session)
        self.verification_codes = VerificationCodeDAO(session)
        self.system_settings = SystemSettingDAO(session)
        self.system_config = SystemConfigRepository(session)

    def detach(self, instance: object) -> None:
        """Detach an ORM instance so loaded attributes remain safe to read after the session closes."""
        self._session.expunge(instance)


class UnitOfWork:
    """Manages short-lived read-only and transactional DAO bundles without leaking SQLAlchemy to services."""

    def __init__(self, engine: Engine | None):
        self._engine = engine

    @contextmanager
    def transaction(self) -> Iterator[RepositoryBundle]:
        with get_database_session(self._engine) as session:
            yield RepositoryBundle(session)

    @contextmanager
    def readonly(self) -> Iterator[RepositoryBundle]:
        with get_readonly_session(self._engine) as session:
            yield RepositoryBundle(session)
