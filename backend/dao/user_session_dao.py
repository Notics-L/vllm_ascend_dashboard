from datetime import datetime

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from models.user import User
from models.user_session import UserSession


class UserSessionDAO:
    def __init__(self, session: Session):
        self.session = session

    def add(self, user_session: UserSession) -> None:
        self.session.add(user_session)

    def find_user(self, token_hash: str, now: datetime) -> User | None:
        return self.session.scalar(
            select(User)
            .join(UserSession, UserSession.user_id == User.id)
            .where(UserSession.token_hash == token_hash, UserSession.expires_at > now)
        )

    def delete(self, token_hash: str) -> None:
        self.session.execute(delete(UserSession).where(UserSession.token_hash == token_hash))

    def delete_by_user_id(
        self, user_id: int, *, exclude_token_hash: str | None = None
    ) -> None:
        stmt = delete(UserSession).where(UserSession.user_id == user_id)
        if exclude_token_hash is not None:
            stmt = stmt.where(UserSession.token_hash != exclude_token_hash)
        self.session.execute(stmt)

    def delete_expired(self, now: datetime) -> int:
        result = self.session.execute(
            delete(UserSession).where(UserSession.expires_at <= now)
        )
        return int(result.rowcount or 0)
