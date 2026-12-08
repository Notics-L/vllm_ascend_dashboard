from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from models.system_setting import SystemSetting


class SystemSettingDAO:
    def __init__(self, session: Session):
        self.session = session

    def get(self, key: str) -> SystemSetting | None:
        return self.session.scalar(select(SystemSetting).where(SystemSetting.key == key))

    def get_many(self, keys: tuple[str, ...]) -> dict[str, SystemSetting]:
        rows = self.session.scalars(
            select(SystemSetting).where(SystemSetting.key.in_(keys))
        )
        return {row.key: row for row in rows}

    def upsert(
        self,
        key: str,
        value: dict[str, Any],
        *,
        updated_by: int | None = None,
    ) -> SystemSetting:
        existing = self.get(key)
        if existing is not None:
            existing.value = value
            existing.updated_by = updated_by
            return existing
        record = SystemSetting(key=key, value=value, updated_by=updated_by)
        self.session.add(record)
        return record
