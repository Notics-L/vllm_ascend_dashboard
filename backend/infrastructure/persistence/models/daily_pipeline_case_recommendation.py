"""Persistent recommendation batches and scheduled Daily dispatches."""

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Column,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects import mysql

from . import Base


class DailyCaseRecommendationBatch(Base):
    __tablename__ = "daily_pipeline_case_recommendation_batches"
    __table_args__ = (
        Index("ix_daily_case_recommendation_scope", "repository", "branch", "id"),
        {"mysql_engine": "InnoDB", "mysql_charset": "utf8mb4"},
    )

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    repository = Column(String(255), nullable=False)
    branch = Column(String(255), nullable=False)
    catalog_path = Column(String(512), nullable=False)
    source_sha = Column(String(40), nullable=False)
    window_start = Column(mysql.DATETIME(fsp=6), nullable=False)
    scanned_at = Column(mysql.DATETIME(fsp=6), nullable=False)
    checked_at = Column(mysql.DATETIME(fsp=6), nullable=False)
    planned_for = Column(mysql.DATETIME(fsp=6))
    pulls = Column(JSON, nullable=False)
    requested_manually = Column(Boolean, nullable=False, server_default="0")
    status = Column(String(16), nullable=False)
    candidates = Column(JSON)
    events = Column(JSON)
    error = Column(Text)
    claim = Column(String(32))
    lease_until = Column(mysql.DATETIME(fsp=6))
    retry_at = Column(mysql.DATETIME(fsp=6))
    attempts = Column(Integer, nullable=False, server_default="0")


class DailyScheduledDispatch(Base):
    __tablename__ = "daily_pipeline_scheduled_dispatches"
    __table_args__ = (
        UniqueConstraint("repository", "branch", "scheduled_at", name="uq_daily_scheduled_dispatch"),
        Index("ix_daily_scheduled_dispatch_status", "status", "scheduled_at"),
        {"mysql_engine": "InnoDB", "mysql_charset": "utf8mb4"},
    )

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    repository = Column(String(255), nullable=False)
    branch = Column(String(255), nullable=False)
    cron = Column(String(120), nullable=False)
    scheduled_at = Column(mysql.DATETIME(fsp=6), nullable=False)
    claimed_at = Column(mysql.DATETIME(fsp=6))
    status = Column(String(16), nullable=False)
    batch_id = Column(BigInteger, ForeignKey(DailyCaseRecommendationBatch.id))
    history_id = Column(BigInteger, ForeignKey("daily_pipeline_trigger_history.id"))
    error = Column(Text)
