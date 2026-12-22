"""Models for CI Workflow Status watch rules and cached GitHub Actions run inputs."""

from datetime import UTC, datetime

from sqlalchemy import JSON, BigInteger, Boolean, DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from infrastructure.persistence.models import Base


def _utcnow() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


class CIWorkflowWatchConfig(Base):
    """Singleton configuration for CI Workflow Status watch rules."""

    __tablename__ = "ci_workflow_watch_config"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    default_repository: Mapped[str | None] = mapped_column(String(255), nullable=True, default=None)
    sync_interval_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    nightly_sync_interval_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    nightly_sync_branch_patterns: Mapped[str | None] = mapped_column(String(500), nullable=True, default=None)
    sync_days_back: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    sync_since_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    retention_days: Mapped[int | None] = mapped_column(Integer, nullable=True, default=1)
    failure_tracking_retention_days: Mapped[int | None] = mapped_column(Integer, nullable=True, default=1)
    filter_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    rules_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    updated_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow, onupdate=_utcnow
    )


class CIRunInputsCache(Base):
    """Cached workflow_dispatch / reusable-workflow inputs parsed from job setup logs."""

    __tablename__ = "ci_run_inputs_cache"

    run_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    repository: Mapped[str] = mapped_column(String(255), nullable=False)
    workflow_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    head_branch: Mapped[str | None] = mapped_column(String(255), nullable=True)
    event: Mapped[str | None] = mapped_column(String(64), nullable=True)
    inputs_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    fetched_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow)


class CIBranchCardArchive(Base):
    """Persisted snapshot of a Workflow Status branch-aggregation card."""

    __tablename__ = "ci_branch_card_archives"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    branch: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    is_custom_branch: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    title: Mapped[str | None] = mapped_column(String(255), nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    total_workflows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    success_workflows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failure_workflows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    running_workflows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    items_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    archived_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    archived_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow, index=True)
