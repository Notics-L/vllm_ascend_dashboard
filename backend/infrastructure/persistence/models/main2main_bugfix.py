"""Selected-data identities are stable within one verified source lineage."""

from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import JSON, BigInteger, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.dialects.mysql import DATETIME
from sqlalchemy.orm import Mapped, mapped_column

if TYPE_CHECKING:
    from sqlalchemy.orm import DeclarativeBase as Base
else:
    from . import Base

# MySQL DATETIME(0) rounds .999 into the next second, possibly the next reporting day.
SOURCE_TIME = DateTime().with_variant(DATETIME(fsp=6), "mysql")


class Batch(Base):
    __tablename__ = "main2main_bugfix_batches"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    imported_at: Mapped[datetime] = mapped_column(SOURCE_TIME)
    counts: Mapped[dict] = mapped_column(JSON)
    filename: Mapped[str] = mapped_column(Text)


class Item(Base):
    __tablename__ = "main2main_bugfix_items"
    __table_args__ = (Index("ix_bugfix_merge_id", "merge_time", "id"),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    business_key: Mapped[str] = mapped_column(String(512), unique=True)
    latest_batch_id: Mapped[int] = mapped_column(ForeignKey(Batch.id))
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    pr_number: Mapped[str | None] = mapped_column(String(32), index=True)
    upstream_pr_url: Mapped[str | None] = mapped_column(Text)
    pr_title: Mapped[str | None] = mapped_column(Text)
    merge_time: Mapped[datetime | None] = mapped_column(SOURCE_TIME)
    merge_sha: Mapped[str | None] = mapped_column(String(64))
    first_seen_at: Mapped[datetime] = mapped_column(SOURCE_TIME, index=True)
    bugfix_summary: Mapped[str | None] = mapped_column(Text)
    impact_scenario: Mapped[str | None] = mapped_column(Text)
    ascend_conclusion: Mapped[str | None] = mapped_column(String(64), index=True)
    status: Mapped[str | None] = mapped_column(String(32), index=True)
    status_changed_at: Mapped[datetime | None] = mapped_column(SOURCE_TIME)
    owner: Mapped[str | None] = mapped_column(String(500))
    special_owner: Mapped[str | None] = mapped_column(String(500))
    responsibility_area: Mapped[str | None] = mapped_column(Text)
    closure_pr: Mapped[str | None] = mapped_column(Text)
    archive_scenario: Mapped[str | None] = mapped_column(Text)
    closed_at: Mapped[datetime | None] = mapped_column(SOURCE_TIME)
    analysis: Mapped[dict] = mapped_column(JSON)
    # An explicit clear is just as significant as a non-empty manual value.
    protected: Mapped[list] = mapped_column(JSON, default=list)


class Snapshot(Base):
    __tablename__ = "main2main_bugfix_snapshots"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    item_id: Mapped[int] = mapped_column(ForeignKey(Item.id), index=True)
    batch_id: Mapped[int] = mapped_column(ForeignKey(Batch.id))
    observed_at: Mapped[datetime] = mapped_column(SOURCE_TIME)
    change_type: Mapped[str] = mapped_column(String(64))
    data: Mapped[dict] = mapped_column(JSON)


class Audit(Base):
    __tablename__ = "main2main_bugfix_audit"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    item_id: Mapped[int] = mapped_column(ForeignKey(Item.id), index=True)
    actor: Mapped[str] = mapped_column(String(100))
    changed_at: Mapped[datetime]
    changes: Mapped[dict] = mapped_column(JSON)


class Applied(Base):
    __tablename__ = "main2main_bugfix_applied"

    # Sequence zero pins the selected-data inventory.
    sequence: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    digest: Mapped[str] = mapped_column(String(64))
    report_day: Mapped[str | None] = mapped_column(String(10))


class SyncState(Base):
    __tablename__ = "main2main_bugfix_sync_state"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    last_success_at: Mapped[datetime | None]
    last_failure_at: Mapped[datetime | None]


class ClosureCheck(Base):
    __tablename__ = "main2main_bugfix_closure_checks"

    item_id: Mapped[int] = mapped_column(ForeignKey(Item.id), primary_key=True)
    reference: Mapped[str] = mapped_column(String(500))
    retry_at: Mapped[datetime | None] = mapped_column(index=True)
    # A fresh token also disambiguates edit sequences A -> B -> A.
    generation: Mapped[str] = mapped_column(String(32))
