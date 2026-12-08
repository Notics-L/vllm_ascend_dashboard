from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from db.locking import lock_table_for_write
from models.user import User


class UserDAO:
    def __init__(self, session: Session):
        self.session = session

    def find_by_id(self, user_id: int) -> User | None:
        return self.session.scalar(select(User).where(User.id == user_id))

    def find_by_username(self, username: str) -> User | None:
        return self.session.scalar(select(User).where(User.username == username))

    def find_by_email(self, email: str) -> User | None:
        return self.session.scalar(select(User).where(func.lower(User.email) == email.lower()))

    def find_by_github_id(self, github_id: int) -> User | None:
        return self.session.scalar(select(User).where(User.github_id == github_id))

    def find_by_login_identifier(self, identifier: str) -> User | None:
        return self.session.scalar(
            select(User).where(
                or_(
                    User.username == identifier,
                    func.lower(User.email) == identifier.lower(),
                )
            )
        )

    def exists_by_role(self, role: str) -> bool:
        user_id = self.session.scalar(select(User.id).where(User.role == role).limit(1))
        return user_id is not None

    def list_paginated(
        self,
        *,
        offset: int,
        limit: int,
        keyword: str | None = None,
        role: str | None = None,
    ) -> tuple[list[User], int]:
        filters = []
        if keyword:
            pattern = f"%{keyword}%"
            filters.append(
                or_(
                    User.username.ilike(pattern),
                    User.email.ilike(pattern),
                    User.display_name.ilike(pattern),
                )
            )
        if role:
            filters.append(User.role == role)

        total_stmt = select(func.count(User.id))
        items_stmt = select(User).order_by(User.id.asc()).offset(offset).limit(limit)
        if filters:
            total_stmt = total_stmt.where(*filters)
            items_stmt = items_stmt.where(*filters)

        total = self.session.scalar(total_stmt) or 0
        items = list(self.session.scalars(items_stmt))
        return items, total

    def add(self, user: User) -> None:
        self.session.add(user)

    def flush(self) -> None:
        self.session.flush()

    def add_if_role_absent(self, user: User) -> bool:
        lock_table_for_write(self.session, User.__table__)
        if self.exists_by_role(user.role):
            return False
        self.add(user)
        return True
