"""Manage Action function quick-run configs (description + params) and validate run inputs."""

from __future__ import annotations

import ast
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import ProjectDashboardConfig

QUICK_FUNCTIONS_CONFIG_KEY = "workflow_actions_quick_functions"
PARAM_TYPES = ("string", "text", "integer", "number", "boolean", "select")
MAX_PARAMS = 20
_TEXT_FIELDS = ("label", "placeholder", "help")


def _clean_option(raw: Any) -> dict:
    if isinstance(raw, dict):
        if "value" not in raw:
            raise ValueError("select 选项必须包含 value")
        value, label = raw["value"], raw.get("label", raw["value"])
    else:
        value, label = raw, raw
    if not isinstance(value, str | int | float | bool):
        raise ValueError("select 选项值只能是字符串、数字或布尔值")
    return {"value": value, "label": str(label)}


def _coerce(param: dict, value: Any) -> Any:
    kind, label = param["type"], param["label"]
    if kind in ("string", "text"):
        if not isinstance(value, str | int | float) or isinstance(value, bool):
            raise ValueError(f"参数「{label}」必须是文本")
        return str(value)
    if kind == "integer":
        if isinstance(value, int) and not isinstance(value, bool):
            return value
        if isinstance(value, float) and value.is_integer():
            return int(value)
        if isinstance(value, str):
            try:
                return int(value.strip())
            except ValueError:
                pass
        raise ValueError(f"参数「{label}」必须是整数")
    if kind == "number":
        if isinstance(value, int | float | str) and not isinstance(value, bool):
            try:
                return float(value)
            except ValueError:
                pass
        raise ValueError(f"参数「{label}」必须是数字")
    if kind == "boolean":
        if isinstance(value, bool):
            return value
        if isinstance(value, str) and value.lower() in ("true", "false"):
            return value.lower() == "true"
        raise ValueError(f"参数「{label}」必须是布尔值")
    for option in param["options"]:
        if option["value"] == value or str(option["value"]) == str(value):
            return option["value"]
    raise ValueError(f"参数「{label}」的取值不在可选范围内")


def normalize_params(raw_params: Any) -> list[dict]:
    if raw_params is None:
        return []
    if not isinstance(raw_params, list | tuple):
        raise ValueError("参数配置必须是列表")
    if len(raw_params) > MAX_PARAMS:
        raise ValueError(f"最多配置 {MAX_PARAMS} 个参数")
    params: list[dict] = []
    names: set[str] = set()
    for index, raw in enumerate(raw_params, start=1):
        if not isinstance(raw, dict):
            raise ValueError(f"第 {index} 个参数配置必须是对象")
        name = raw.get("name")
        if not isinstance(name, str) or not name.strip().isidentifier():
            raise ValueError(f"第 {index} 个参数名必须是合法的标识符（如 RUN_ID、pr_number）")
        name = name.strip()
        if name in names:
            raise ValueError(f"参数名 {name} 重复")
        names.add(name)
        kind = raw.get("type", "string")
        if kind not in PARAM_TYPES:
            raise ValueError(f"参数 {name} 的类型只能是 {', '.join(PARAM_TYPES)}")
        param: dict[str, Any] = {"name": name, "type": kind, "required": bool(raw.get("required", False))}
        for field in _TEXT_FIELDS:
            value = raw.get(field)
            if value is not None and not isinstance(value, str):
                raise ValueError(f"参数 {name} 的 {field} 必须是字符串")
            if value and value.strip():
                param[field] = value.strip()
        param.setdefault("label", name)
        if kind == "select":
            options = raw.get("options")
            if not isinstance(options, list | tuple) or not options:
                raise ValueError(f"参数 {name} 为下拉选择类型时必须提供选项")
            param["options"] = [_clean_option(option) for option in options]
        default = raw.get("default")
        if default is not None and not (isinstance(default, str) and not default.strip() and kind != "text"):
            param["default"] = _coerce(param, default)
        params.append(param)
    return params


def parse_function_meta(source: str) -> dict:
    """Fallback parser: extract module docstring and optional literal ``PARAMS`` from source."""
    try:
        module = ast.parse(source)
    except SyntaxError:
        return {"description": None, "params": []}
    description = ast.get_docstring(module)
    params: list[dict] = []
    for node in module.body:
        targets = node.targets if isinstance(node, ast.Assign) else (
            [node.target] if isinstance(node, ast.AnnAssign) and node.value is not None else [])
        if any(isinstance(target, ast.Name) and target.id == "PARAMS" for target in targets):
            try:
                raw = ast.literal_eval(node.value)  # type: ignore[arg-type]
            except (ValueError, TypeError, SyntaxError) as exc:
                raise ValueError("PARAMS 只能使用字面量（列表、字典、字符串、数字、布尔值）声明") from exc
            params = normalize_params(raw)
    return {"description": description.strip() if description else None, "params": params}


def resolve_function_meta(source: str, stored: dict | None = None) -> dict:
    """Merge DB-stored quick config with source docstring / legacy PARAMS fallback."""
    try:
        parsed = parse_function_meta(source)
    except ValueError:
        parsed = {"description": None, "params": []}
    if not stored:
        return {"quick": False, "description": parsed["description"], "params": parsed["params"]}
    stored_desc = stored.get("description")
    description = stored_desc.strip() if isinstance(stored_desc, str) and stored_desc.strip() else parsed["description"]
    stored_params = stored.get("params")
    if isinstance(stored_params, list) and stored_params:
        params = stored_params
    else:
        params = parsed["params"]
    return {
        "quick": bool(stored.get("quick", False)),
        "description": description,
        "params": params,
    }


def build_event(params: list[dict], event: dict) -> dict:
    """Apply defaults, coerce declared params and reject missing required values."""
    result = dict(event)
    for param in params:
        name = param["name"]
        value = result.get(name)
        if value is None or (isinstance(value, str) and not value.strip() and param["type"] != "text"):
            if "default" in param:
                result[name] = param["default"]
                continue
            if param["required"]:
                raise ValueError(f"请填写参数「{param['label']}」")
            result.pop(name, None)
            continue
        result[name] = _coerce(param, value.strip() if isinstance(value, str) and param["type"] != "text" else value)
    return result


async def _quick_row(db: AsyncSession, *, lock: bool = False) -> ProjectDashboardConfig | None:
    query = select(ProjectDashboardConfig).where(ProjectDashboardConfig.config_key == QUICK_FUNCTIONS_CONFIG_KEY)
    if lock:
        query = query.with_for_update()
    return (await db.execute(query)).scalar_one_or_none()


def _extract_configs(row: ProjectDashboardConfig | None) -> dict[int, dict]:
    if not row or not isinstance(row.config_value, dict):
        return {}
    configs: dict[int, dict] = {}
    raw_configs = row.config_value.get("configs")
    if isinstance(raw_configs, dict):
        for key, value in raw_configs.items():
            try:
                fid = int(key)
            except (TypeError, ValueError):
                continue
            if isinstance(value, dict):
                configs[fid] = {
                    "quick": bool(value.get("quick", False)),
                    "description": value.get("description") if isinstance(value.get("description"), str) else None,
                    "params": value.get("params") if isinstance(value.get("params"), list) else [],
                }
    # Legacy ids list compatibility
    legacy_ids = row.config_value.get("ids")
    if isinstance(legacy_ids, list):
        for value in legacy_ids:
            if type(value) is int and value not in configs:
                configs[value] = {"quick": True, "description": None, "params": []}
    return configs


async def get_all_quick_configs(db: AsyncSession) -> dict[int, dict]:
    return _extract_configs(await _quick_row(db))


async def get_quick_config(db: AsyncSession, function_id: int) -> dict | None:
    return (await get_all_quick_configs(db)).get(function_id)


async def save_quick_config(
    db: AsyncSession,
    function_id: int,
    *,
    quick: bool,
    description: str | None,
    params: list[dict],
    username: str,
) -> None:
    """Persist quick-run toggle, description and param definitions for a function; caller commits."""
    clean_params = normalize_params(params)
    clean_desc = description.strip() if isinstance(description, str) and description.strip() else None
    row = await _quick_row(db, lock=True)
    configs = _extract_configs(row)
    if quick or clean_desc or clean_params:
        configs[function_id] = {
            "quick": bool(quick),
            "description": clean_desc,
            "params": clean_params,
        }
    else:
        configs.pop(function_id, None)
    payload = {
        "configs": {str(fid): cfg for fid, cfg in sorted(configs.items())},
        "updated_at": datetime.now(UTC).isoformat(),
        "updated_by": username,
    }
    if row is None:
        db.add(ProjectDashboardConfig(
            config_key=QUICK_FUNCTIONS_CONFIG_KEY,
            config_value=payload,
            description="Actions 命令触发快捷执行与参数配置",
        ))
    else:
        row.config_value = payload  # type: ignore[assignment]


async def delete_quick_configs(db: AsyncSession, function_ids: set[int], username: str) -> None:
    """Remove deleted functions from the quick-run config; caller commits."""
    row = await _quick_row(db, lock=True)
    if row is None:
        return
    configs = _extract_configs(row)
    changed = False
    for fid in function_ids:
        if configs.pop(fid, None) is not None:
            changed = True
    if not changed:
        return
    row.config_value = {  # type: ignore[assignment]
        "configs": {str(fid): cfg for fid, cfg in sorted(configs.items())},
        "updated_at": datetime.now(UTC).isoformat(),
        "updated_by": username,
    }
