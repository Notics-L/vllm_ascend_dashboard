"""镜像构建监控模型。"""
from datetime import UTC, datetime

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)

from infrastructure.persistence.models import Base


class ImageBuildMonitorTarget(Base):
    """被监控的镜像构建 workflow 及其告警配置。"""

    __tablename__ = "image_build_monitor_targets"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    release_workflow_id = Column(
        BigInteger,
        ForeignKey("release_workflows.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
        index=True,
    )
    enabled = Column(Boolean, default=True, nullable=False, index=True)
    target_kind = Column(String(20), default="build", nullable=False, index=True)
    parent_target_id = Column(
        BigInteger,
        ForeignKey("image_build_monitor_targets.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    image_target = Column(String(20), nullable=True)
    required_for_archive = Column(Boolean, default=True, nullable=False)
    schedule_cron = Column(String(100), nullable=True)
    timezone = Column(String(64), default="Asia/Shanghai", nullable=False)
    grace_minutes = Column(Integer, default=30, nullable=False)
    lookback_days = Column(Integer, default=2, nullable=False)
    notify_emails = Column(JSON, nullable=True)
    notify_on_failure = Column(Boolean, default=True, nullable=False)
    notify_on_missing = Column(Boolean, default=True, nullable=False)
    notify_on_stuck = Column(Boolean, default=True, nullable=False)
    notify_window_enabled = Column(Boolean, default=True, nullable=False)
    notify_window_start = Column(String(5), default="20:00", nullable=False)
    notify_window_end = Column(String(5), default="08:00", nullable=False)
    stuck_threshold_minutes = Column(Integer, default=180, nullable=False)
    cooldown_minutes = Column(Integer, default=60, nullable=False)
    auto_retry_enabled = Column(Boolean, default=False, nullable=False)
    auto_retry_max_attempts = Column(Integer, default=2, nullable=False)
    auto_retry_delay_minutes = Column(Integer, default=5, nullable=False)
    last_checked_at = Column(DateTime, nullable=True)
    last_check_success_at = Column(DateTime, nullable=True)
    last_check_error = Column(Text, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )


class ImageBuildAlert(Base):
    """镜像构建异常告警事件。"""

    __tablename__ = "image_build_alerts"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    target_id = Column(
        BigInteger,
        ForeignKey("image_build_monitor_targets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    release_workflow_id = Column(BigInteger, nullable=False, index=True)
    github_run_id = Column(BigInteger, nullable=True, index=True)
    alert_type = Column(String(20), nullable=False, index=True)
    severity = Column(String(20), default="warning", nullable=False)
    status = Column(String(20), default="open", nullable=False, index=True)
    title = Column(String(500), nullable=False)
    message = Column(Text, nullable=True)
    run_url = Column(String(500), nullable=True)
    branch = Column(String(255), nullable=True)
    event = Column(String(50), nullable=True)
    dedupe_key = Column(String(255), nullable=False)
    first_detected_at = Column(DateTime, default=lambda: datetime.now(UTC), nullable=False, index=True)
    last_detected_at = Column(DateTime, default=lambda: datetime.now(UTC), nullable=False)
    resolved_at = Column(DateTime, nullable=True)
    resolved_by = Column(String(100), nullable=True)
    notified_at = Column(DateTime, nullable=True)
    last_notified_at = Column(DateTime, nullable=True)
    notification_success = Column(Boolean, nullable=True)
    notification_error = Column(Text, nullable=True)
    details = Column(JSON, nullable=True)

    __table_args__ = (
        UniqueConstraint("dedupe_key", name="uq_image_build_alert_dedupe"),
        Index("ix_image_build_alert_status_type", "status", "alert_type"),
    )


class ImageBuildRunAnalysis(Base):
    """镜像构建单次尝试的异步 AI 分析记录。"""

    __tablename__ = "image_build_run_analyses"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    target_id = Column(
        BigInteger,
        ForeignKey("image_build_monitor_targets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    release_workflow_id = Column(BigInteger, nullable=False, index=True)
    github_run_id = Column(BigInteger, nullable=False, index=True)
    run_attempt = Column(Integer, nullable=False, default=1)
    status = Column(String(20), nullable=False, default="pending", index=True)
    result = Column(JSON, nullable=True)
    raw_output = Column(Text, nullable=True)
    error = Column(Text, nullable=True)
    provider = Column(String(100), nullable=True)
    model = Column(String(200), nullable=True)
    triggered_by = Column(String(100), nullable=True)
    run_token = Column(String(36), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "target_id",
            "github_run_id",
            "run_attempt",
            name="uq_image_build_run_analysis_attempt",
        ),
        Index("ix_image_build_run_analysis_run", "github_run_id", "run_attempt"),
    )


class ImageBuildMonitorPublication(Base):
    """镜像构建运行对应的 build-info 发布信息缓存。"""

    __tablename__ = "image_build_monitor_publications"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    target_id = Column(
        BigInteger,
        ForeignKey("image_build_monitor_targets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    github_run_id = Column(BigInteger, nullable=False, index=True)
    run_attempt = Column(Integer, nullable=False, default=1)
    status = Column(String(20), nullable=False, default="pending")
    is_presmoke = Column(Boolean, nullable=False, default=False)
    source_branch = Column(String(255), nullable=True)
    report_url = Column(String(500), nullable=True)
    images = Column(JSON, nullable=True)
    error = Column(Text, nullable=True)
    fetched_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "target_id",
            "github_run_id",
            "run_attempt",
            name="uq_image_build_monitor_publication_attempt",
        ),
    )


class ImageBuildMonitorArchive(Base):
    """镜像构建与 Nightly 冒烟全绿后的每日归档记录。"""

    __tablename__ = "image_build_monitor_archives"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    archive_date = Column(Date, nullable=False, index=True)
    branch = Column(String(255), nullable=False, default="main")
    build_target_id = Column(
        BigInteger,
        ForeignKey("image_build_monitor_targets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    build_release_workflow_id = Column(BigInteger, nullable=False, index=True)
    build_run_id = Column(BigInteger, nullable=False, index=True)
    build_run_attempt = Column(Integer, nullable=False, default=1)
    build_commit_sha = Column(String(40), nullable=True)
    build_run_url = Column(String(500), nullable=True)
    image_tag = Column(String(255), nullable=True)
    report_url = Column(String(500), nullable=True)
    images = Column(JSON, nullable=True)
    smoke_summary = Column(JSON, nullable=True)
    archived_at = Column(DateTime, default=lambda: datetime.now(UTC), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "build_target_id",
            "build_run_id",
            name="uq_image_build_monitor_archive_run",
        ),
        Index("ix_image_build_monitor_archive_date_branch", "archive_date", "branch"),
    )


class ImageBuildMonitorRetryEvent(Base):
    """镜像构建自动/手动重试事件记录。"""

    __tablename__ = "image_build_monitor_retry_events"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    target_id = Column(
        BigInteger,
        ForeignKey("image_build_monitor_targets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    release_workflow_id = Column(BigInteger, nullable=False, index=True)
    github_run_id = Column(BigInteger, nullable=False, index=True)
    from_attempt = Column(Integer, nullable=False)
    to_attempt = Column(Integer, nullable=True)
    trigger_type = Column(String(20), nullable=False, default="auto")
    status = Column(String(20), nullable=False, default="submitted")
    requested_by = Column(String(100), nullable=True)
    error = Column(Text, nullable=True)
    details = Column(JSON, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(UTC), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint(
            "target_id",
            "github_run_id",
            "from_attempt",
            "trigger_type",
            name="uq_image_build_monitor_retry_event",
        ),
        Index(
            "ix_image_build_monitor_retry_run",
            "target_id",
            "github_run_id",
        ),
    )
