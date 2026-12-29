from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, String, Text, false, func, true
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
    # Nullable for historical rows. Usernames are display snapshots, never authority.
    setter_user_id: Mapped[int | None] = mapped_column()
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class FunctionRun(Base):
    __tablename__ = "action_python_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(50))
    user_id: Mapped[int | None] = mapped_column()
    is_scheduled: Mapped[bool] = mapped_column(default=False, server_default=false())
    # Snapshot, not a foreign key: deleting a schedule must not change the
    # permission checked for its queued or running invocations.
    command_schedule_id: Mapped[int | None] = mapped_column()
    source: Mapped[str] = mapped_column(Text)
    event: Mapped[dict] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(16), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    started_at: Mapped[datetime | None] = mapped_column(DateTime)
    output: Mapped[str | None] = mapped_column(Text)


class ActionFunctionSchedule(Base):
    """定时执行某个命令（函数）时保存的参数与时间。"""

    __tablename__ = "action_python_schedules"

    id: Mapped[int] = mapped_column(primary_key=True)
    function_id: Mapped[int] = mapped_column(
        ForeignKey("action_python_functions.id", ondelete="CASCADE"), index=True
    )
    event: Mapped[dict] = mapped_column(JSON)
    kind: Mapped[str] = mapped_column(String(16))  # once | daily | weekly
    # 一次性任务的执行时刻（UTC，naive）
    run_at: Mapped[datetime | None] = mapped_column(DateTime)
    # 每天 / 每周任务的北京时间，格式 HH:mm
    time_hhmm: Mapped[str | None] = mapped_column(String(5))
    # 每周任务的星期，0=周一 … 6=周日
    weekdays: Mapped[list] = mapped_column(JSON)
    enabled: Mapped[bool] = mapped_column(default=True, server_default=true())
    # 用户名只是展示快照，执行时始终按 setter_user_id 重新校验权限
    setter_user_id: Mapped[int | None] = mapped_column()
    setter_username: Mapped[str] = mapped_column(String(50))
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime, index=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime)
    # True=已触发，False=失败，None=错过
    last_ok: Mapped[bool | None] = mapped_column(Boolean)
    last_msg: Mapped[str | None] = mapped_column(Text)
    # 手动指定的分组；为空时按参数里的 BRANCH 自动归组
    group_name: Mapped[str | None] = mapped_column(String(100), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class ActionFunctionScheduleGroup(Base):
    """用户创建的定时任务分支组（拖动归组的落点）。"""

    __tablename__ = "action_python_schedule_groups"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
