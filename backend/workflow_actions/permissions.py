from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ActionsModulePermission, User


async def has_actions_permission(db: AsyncSession, user: User) -> bool:
    result = await db.execute(
        select(ActionsModulePermission.id).where(ActionsModulePermission.user_id == user.id)
    )
    return result.scalar_one_or_none() is not None


async def require_actions_permission(db: AsyncSession, user: User) -> None:
    if not await has_actions_permission(db, user):
        raise PermissionError("无 Actions 模块操作权限")
