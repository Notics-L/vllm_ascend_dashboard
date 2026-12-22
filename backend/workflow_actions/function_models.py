from datetime import datetime

from sqlalchemy import JSON, DateTime, String, Text, func, true
from sqlalchemy.orm import Mapped, mapped_column

from infrastructure.persistence.models import Base


class PythonFunction(Base):
    __tablename__ = "action_python_functions"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    source: Mapped[str] = mapped_column(Text)
    enabled: Mapped[bool] = mapped_column(default=True, server_default=true())
    cron: Mapped[str | None] = mapped_column(String(100))
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime, index=True)
    updated_by: Mapped[str] = mapped_column(String(50))
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class FunctionRun(Base):
    __tablename__ = "action_python_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(50))
    source: Mapped[str] = mapped_column(Text)
    event: Mapped[dict] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(16), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    started_at: Mapped[datetime | None] = mapped_column(DateTime)
    output: Mapped[str | None] = mapped_column(Text)
