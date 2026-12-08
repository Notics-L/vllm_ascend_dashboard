from datetime import datetime

from sqlalchemy import delete, or_, select, update
from sqlalchemy.orm import Session

from models.verification_code import VerificationCode


class VerificationCodeDAO:
    def __init__(self, session: Session):
        self.session = session

    def add(self, record: VerificationCode) -> None:
        self.session.add(record)

    def find_latest(
        self,
        email: str,
        purpose: str,
        *,
        for_update: bool = False,
    ) -> VerificationCode | None:
        stmt = (
            select(VerificationCode)
            .where(
                VerificationCode.email == email,
                VerificationCode.purpose == purpose,
            )
            .order_by(VerificationCode.created_at.desc(), VerificationCode.id.desc())
            .limit(1)
        )
        if for_update:
            stmt = stmt.with_for_update()
        return self.session.scalar(stmt)

    def invalidate_active(self, email: str, purpose: str, now: datetime) -> None:
        self.session.execute(
            update(VerificationCode)
            .where(
                VerificationCode.email == email,
                VerificationCode.purpose == purpose,
                VerificationCode.consumed_at.is_(None),
            )
            .values(consumed_at=now)
        )

    def record_failed_attempt(
        self,
        record_id: int,
        *,
        max_attempts: int,
        now: datetime,
    ) -> None:
        record = self.session.scalar(
            select(VerificationCode)
            .where(VerificationCode.id == record_id)
            .with_for_update()
        )
        if record is None or record.consumed_at is not None:
            return
        record.attempts += 1
        if record.attempts >= max_attempts:
            record.consumed_at = now

    def delete_expired(self, now: datetime) -> int:
        result = self.session.execute(
            delete(VerificationCode).where(
                or_(
                    VerificationCode.expires_at <= now,
                    VerificationCode.consumed_at.is_not(None),
                )
            )
        )
        return int(result.rowcount or 0)
