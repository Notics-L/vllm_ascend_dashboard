"""GitHub Actions 用户操作入口。"""

import json
import re
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from api.deps import CurrentAdminUser, CurrentUser, DbSession
from infrastructure.persistence.models import (
    ActionsModulePermission,
    User,
    WorkflowActionLog,
    WorkflowActionSchedule,
)
from workflow_actions.credentials import (
    clear_github_token,
    get_credential_status,
    save_github_token,
)
from workflow_actions.function_models import FunctionRun
from workflow_actions.function_policy import get_github_policy, save_github_policy
from workflow_actions.permissions import has_actions_permission
from workflow_actions.schedule_schemas import (
    SCHEDULE_TIMEZONE,
    WorkflowScheduleCreate,
    WorkflowScheduleDelete,
    WorkflowScheduleEnabledUpdate,
    WorkflowScheduleUpdate,
    cron_preview,
    cron_trigger,
)
from workflow_actions.schedules import (
    ScheduleRunningError,
    create_schedule,
    delete_schedules,
    set_schedule_enabled,
    trigger_schedule,
    update_schedule,
)
from workflow_actions.schemas import (
    WorkflowActionCredentialUpdate,
    WorkflowActionGitHubPolicyUpdate,
    WorkflowActionPermissionCreate,
    WorkflowActionPermissionUpdate,
)
from workflow_actions.service import test_github_credential

router = APIRouter()


def _github_run_links(output: str | None) -> list[dict]:
    if not output:
        return []
    try:
        data = json.loads(output)
    except ValueError:
        return []
    runs = data.get("github_runs") if isinstance(data, dict) else None
    if not isinstance(runs, list):
        return []
    return [
        {key: run.get(key) for key in ("repository", "workflow", "run_id")}
        for run in runs if isinstance(run, dict)
        and isinstance(run.get("repository"), str) and isinstance(run.get("workflow"), str)
        and (run.get("run_id") is None or str(run["run_id"]).isdigit())
    ]


def _rerun_log_meta(raw: str | None) -> tuple[str | None, list[dict]]:
    if not raw or not raw.startswith("{"):
        return None, []
    try:
        data = json.loads(raw)
    except ValueError:
        return None, []
    if not isinstance(data, dict):
        return None, []
    status_val = data.get("status")
    func_status = status_val if status_val in {"succeeded", "failed", "running", "queued"} else None
    repo = data.get("repository")
    workflow = data.get("workflow")
    run_id = data.get("run_id")
    runs = (
        [{"repository": repo, "workflow": workflow, "run_id": str(run_id) if run_id is not None else None}]
        if isinstance(repo, str) and isinstance(workflow, str)
        else []
    )
    return func_status, runs


@router.get("/logs")
async def list_action_logs(
    db: DbSession,
    current_user: CurrentUser,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
):
    total = await db.scalar(select(func.count(WorkflowActionLog.id)))
    result = await db.execute(
        select(WorkflowActionLog)
        .order_by(WorkflowActionLog.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    items = result.scalars().all()
    # Both manual and Cron writers append the function invocation ID to the audit entry.
    run_ids = {}
    for item in items:
        if item.action in {"运行函数", "定时运行函数"}:
            match = re.search(r" \(#([0-9]{1,10})\)\Z", item.command_text)
            if match:
                run_ids[item.id] = int(match[1])
    runs = {}
    if run_ids:
        rows = await db.execute(
            select(FunctionRun.id, FunctionRun.username, FunctionRun.status, FunctionRun.output)
            .where(FunctionRun.id.in_(set(run_ids.values())))
        )
        runs = {(row.id, row.username): row for row in rows}
    entries = []
    for item in items:
        run = runs.get((run_ids.get(item.id), item.username))
        if item.action == "失败用例重跑":
            func_status, gh_runs = _rerun_log_meta(item.workflow_path)
        else:
            func_status = run.status if run else None
            gh_runs = _github_run_links(run.output) if run else []
        entries.append({
            "id": item.id,
            "username": item.username,
            "action": item.action,
            "command_text": item.command_text,
            "created_at": item.created_at,
            "function_status": func_status,
            "github_runs": gh_runs,
        })
    return {"total": total or 0, "page": page, "page_size": page_size, "items": entries}


def _schedule_dict(schedule: WorkflowActionSchedule) -> dict:
    preview_expression = None
    next_run_at = None
    try:
        trigger = cron_trigger(schedule.cron_expression, schedule.timezone or SCHEDULE_TIMEZONE)
        preview_expression = cron_preview(schedule.cron_expression)
        if schedule.enabled:
            next_run_at = trigger.get_next_fire_time(None, datetime.now(UTC))
    except ValueError:
        # Keep legacy tasks with invalid stored expressions visible for editing.
        pass
    return {
        "id": schedule.id,
        "name": schedule.name,
        "workflow_path": schedule.workflow_path,
        "ref": schedule.ref,
        "inputs_yaml": schedule.inputs_yaml,
        "cron_expression": schedule.cron_expression,
        "cron_preview_expression": preview_expression,
        "timezone": schedule.timezone,
        "enabled": schedule.enabled,
        "setter_username": schedule.setter_username,
        "created_at": schedule.created_at,
        "updated_at": schedule.updated_at,
        "last_run_at": schedule.last_run_at,
        "last_output": schedule.last_output,
        "last_submission_status": schedule.last_submission_status,
        "next_run_at": next_run_at,
    }


@router.get("/schedules")
async def list_schedules(db: DbSession, current_user: CurrentUser):
    result = await db.execute(
        select(WorkflowActionSchedule).order_by(WorkflowActionSchedule.id.desc())
    )
    return {"items": [_schedule_dict(item) for item in result.scalars().all()]}


@router.get("/schedules/cron-preview")
async def preview_schedule_cron(
    current_user: CurrentUser,
    expression: str = Query(min_length=5, max_length=100),
):
    try:
        cron_trigger(expression)
        return {"expression": cron_preview(expression)}
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post("/schedules", status_code=status.HTTP_201_CREATED)
async def create_schedule_endpoint(
    request: WorkflowScheduleCreate,
    db: DbSession,
    current_user: CurrentUser,
):
    try:
        schedule = await create_schedule(db, current_user, request)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return _schedule_dict(schedule)


@router.delete("/schedules")
async def delete_schedules_endpoint(request: WorkflowScheduleDelete, db: DbSession, current_user: CurrentUser):
    try:
        return {"deleted": await delete_schedules(db, current_user, request.ids)}
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ScheduleRunningError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.put("/schedules/{schedule_id}")
async def update_schedule_endpoint(
    schedule_id: int,
    request: WorkflowScheduleUpdate,
    db: DbSession,
    current_user: CurrentUser,
):
    try:
        schedule = await update_schedule(db, current_user, schedule_id, request)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    if schedule is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="函数不存在")
    return _schedule_dict(schedule)


@router.patch("/schedules/{schedule_id}/enabled")
async def set_schedule_enabled_endpoint(
    schedule_id: int,
    request: WorkflowScheduleEnabledUpdate,
    db: DbSession,
    current_user: CurrentUser,
):
    try:
        schedule = await set_schedule_enabled(db, current_user, schedule_id, request.enabled)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    if schedule is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="函数不存在")
    return _schedule_dict(schedule)


@router.post("/schedules/{schedule_id}/trigger")
async def trigger_schedule_endpoint(
    schedule_id: int,
    db: DbSession,
    current_user: CurrentUser,
):
    try:
        result = await trigger_schedule(db, current_user, schedule_id)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ScheduleRunningError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="函数不存在")
    return result


@router.get("/operation-permission")
async def get_my_actions_permission(db: DbSession, current_user: CurrentUser):
    return {"allowed": await has_actions_permission(db, current_user)}


@router.get("/admin/credential")
async def get_actions_credential(db: DbSession, current_user: CurrentAdminUser):
    return await get_credential_status(db)


@router.put("/admin/credential")
async def save_actions_credential(
    request: WorkflowActionCredentialUpdate,
    db: DbSession,
    current_user: CurrentAdminUser,
):
    try:
        await save_github_token(db, request.token, str(current_user.username))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return await get_credential_status(db)


@router.delete("/admin/credential")
async def delete_actions_credential(db: DbSession, current_user: CurrentAdminUser):
    await clear_github_token(db, str(current_user.username))
    return await get_credential_status(db)


@router.post("/admin/credential/test")
async def test_actions_credential(db: DbSession, current_user: CurrentAdminUser):
    return await test_github_credential(db)


@router.get("/admin/github-policy")
async def get_actions_github_policy(db: DbSession, current_user: CurrentAdminUser):
    return await get_github_policy(db)


@router.put("/admin/github-policy")
async def update_actions_github_policy(
    request: WorkflowActionGitHubPolicyUpdate,
    db: DbSession,
    current_user: CurrentAdminUser,
):
    try:
        return await save_github_policy(
            db,
            request.blocked_methods,
            request.blocked_paths,
            str(current_user.username),
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get("/admin/permissions")
async def list_permissions(db: DbSession, current_user: CurrentAdminUser):
    result = await db.execute(
        select(User.username, ActionsModulePermission.granted_by, ActionsModulePermission.created_at)
        .join(ActionsModulePermission, ActionsModulePermission.user_id == User.id)
        .order_by(User.username)
    )
    return {
        "items": [
            dict(row, actions_permission=True) for row in result.mappings()
        ]
    }


@router.post("/admin/permissions")
async def create_permission(
    request: WorkflowActionPermissionCreate,
    db: DbSession,
    current_user: CurrentAdminUser,
):
    result = await db.execute(
        select(User).where(User.username.in_(request.usernames)).order_by(User.id).with_for_update()
    )
    users = result.scalars().all()
    if len(users) != len(request.usernames):
        found_usernames = {user.username for user in users}
        missing = sorted(set(request.usernames) - found_usernames)
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"用户不存在：{', '.join(missing)}",
        )

    existing = set(await db.scalars(
        select(ActionsModulePermission.user_id).where(
            ActionsModulePermission.user_id.in_([user.id for user in users])
        )
    ))
    for user in users:
        if user.id not in existing:
            db.add(ActionsModulePermission(user_id=user.id, granted_by=current_user.username))
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="部分授权已存在，请刷新后重试"
        ) from exc
    return {
        "user_count": len(users),
        "created_count": len(users) - len(existing),
        "skipped_count": len(existing),
        "message": f"已为 {len(users)} 个用户添加授权",
    }


@router.put("/admin/permissions/users/{username}")
async def update_user_permissions(
    username: str,
    request: WorkflowActionPermissionUpdate,
    db: DbSession,
    current_user: CurrentAdminUser,
):
    user = await db.scalar(select(User).where(User.username == username).with_for_update())
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="用户不存在")

    permission = await db.scalar(
        select(ActionsModulePermission).where(ActionsModulePermission.user_id == user.id)
    )
    if request.actions_permission and permission is None:
        db.add(ActionsModulePermission(user_id=user.id, granted_by=current_user.username))
    elif not request.actions_permission and permission is not None:
        await db.delete(permission)

    await db.commit()
    return {"message": "用户授权已更新"}
