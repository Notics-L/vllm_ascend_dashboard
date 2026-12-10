from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from models.base import Base


class _SingletonConfig(Base):
    __abstract__ = True

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    updated_by: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class SystemAppConfig(_SingletonConfig):
    __tablename__ = "system_app_config"

    environment: Mapped[str] = mapped_column(String(32), default="development")
    debug: Mapped[bool] = mapped_column(Boolean, default=False)
    log_level: Mapped[str] = mapped_column(String(16), default="INFO")
    timezone: Mapped[str] = mapped_column(String(64), default="UTC")


class SystemGitHubConfig(_SingletonConfig):
    __tablename__ = "system_github_config"

    owner: Mapped[str] = mapped_column(String(128), default="")
    repo: Mapped[str] = mapped_column(String(128), default="")
    token_encrypted: Mapped[str | None] = mapped_column(String(1024), nullable=True)


class SystemSyncConfig(_SingletonConfig):
    __tablename__ = "system_sync_config"

    ci_sync_interval_minutes: Mapped[int] = mapped_column(Integer, default=30)
    ci_sync_days_back: Mapped[int] = mapped_column(Integer, default=7)
    ci_sync_max_runs_per_workflow: Mapped[int] = mapped_column(Integer, default=20)
    ci_sync_force_full_refresh: Mapped[bool] = mapped_column(Boolean, default=False)
    ci_auto_failure_analysis_enabled: Mapped[bool] = mapped_column(
        Boolean, default=True
    )
    model_sync_interval_minutes: Mapped[int] = mapped_column(Integer, default=60)
    model_sync_days_back: Mapped[int] = mapped_column(Integer, default=7)
    model_sync_runs_limit: Mapped[int] = mapped_column(Integer, default=50)
    data_retention_days: Mapped[int] = mapped_column(Integer, default=180)
    project_dashboard_cache_interval_minutes: Mapped[int] = mapped_column(
        Integer, default=30
    )
    github_cache_dir: Mapped[str] = mapped_column(String(512), default="")


class SystemSmtpConfig(_SingletonConfig):
    __tablename__ = "system_smtp_config"

    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    host: Mapped[str] = mapped_column(String(256), default="")
    port: Mapped[int] = mapped_column(Integer, default=587)
    username: Mapped[str] = mapped_column(String(256), default="")
    password_encrypted: Mapped[str | None] = mapped_column(
        String(1024), nullable=True
    )
    from_address: Mapped[str] = mapped_column(String(256), default="")
    use_tls: Mapped[bool] = mapped_column(Boolean, default=True)
