from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from iam.guard import allows
from iam.store import load_grants
from infrastructure.persistence.models import ActionsModulePermission, User


async def has_actions_permission(db: AsyncSession, user: User) -> bool:
    result = await db.execute(
        select(ActionsModulePermission.id).where(ActionsModulePermission.user_id == user.id)
    )
    return result.scalar_one_or_none() is not None


async def require_actions_permission(db: AsyncSession, user: User) -> None:
    if not await has_actions_permission(db, user):
        raise PermissionError("无 Actions 模块操作权限")


async def require_execution_user(db: AsyncSession, user_id: int | None, *codes: str) -> User:
    """Reload the accountable user and both grant layers, never a username snapshot."""
    if not user_id:
        raise PermissionError("任务缺少稳定的用户归属，请由有权限的用户重新保存或触发")
    grants = (await load_grants(db, user_id)).get(user_id)
    if grants is None or not grants.user.is_active:
        raise PermissionError("任务所属账号不存在或已停用")
    if not grants.actions_permission:
        raise PermissionError("无 Actions 模块操作权限")
    permissions = grants.access()["permissions"]
    for code in codes:
        if not allows(permissions, code):
            raise PermissionError(f"缺少执行权限：{code}")
    return grants.user


async def require_function_user(
    db: AsyncSession, user_id: int | None, scheduled: bool, command_schedule_id: int | None = None,
) -> User:
    codes = ["actions.command.run"]
    if command_schedule_id is not None:
        codes.append("actions.schedule.toggle" if scheduled else "actions.schedule.trigger")
    elif scheduled:
        codes.append("actions.command.schedule")
    return await require_execution_user(db, user_id, *codes)
