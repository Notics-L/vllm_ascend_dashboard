from collections.abc import Iterable
from dataclasses import dataclass
from enum import StrEnum
from functools import lru_cache
import json
from pathlib import Path
from sysconfig import get_path


class Role(StrEnum):
    ADMIN = "admin"
    MAINTAINER = "maintainer"
    USER = "user"


class Permission(StrEnum):
    SYSTEM_USERS_MANAGE = "system.users:manage"
    SYSTEM_AUTH_MANAGE = "system.auth:manage"
    SYSTEM_CONFIG_VIEW = "system.config:view"
    SYSTEM_CONFIG_MANAGE = "system.config:manage"


@dataclass(frozen=True, slots=True)
class RoleDefinition:
    name: str
    label: str
    description: str


@dataclass(frozen=True, slots=True)
class PermissionDefinition:
    code: str
    label: str
    group: str
    roles_expression: str
    allowed_roles: frozenset[str]


@dataclass(frozen=True, slots=True)
class PermissionRegistry:
    roles: dict[str, RoleDefinition]
    permissions: dict[str, PermissionDefinition]
    role_permissions: dict[str, tuple[str, ...]]


def parse_role_expression(expression: str, all_roles: frozenset[str]) -> frozenset[str]:
    """Parse expressions like '*', 'admin | maintainer', 'admin | !user | maintainer', or '!user'."""
    raw_tokens = [token.strip() for token in expression.split("|") if token.strip()]
    if not raw_tokens:
        raise ValueError("Role expression cannot be empty.")

    allowed: set[str] = set()
    denied: set[str] = set()
    for token in raw_tokens:
        if token == "*":
            allowed.update(all_roles)
        elif token.startswith("!"):
            role_name = token[1:].strip()
            if role_name not in all_roles:
                raise ValueError(f"Unknown role in exclusion expression: {role_name!r}")
            denied.add(role_name)
        else:
            if token not in all_roles:
                raise ValueError(f"Unknown role in expression: {token!r}")
            allowed.add(token)

    base = allowed if allowed else set(all_roles)
    return frozenset(base - denied)


def _permissions_file_path() -> Path:
    local_path = Path(__file__).resolve().parent.parent / "permissions.json"
    if local_path.is_file():
        return local_path
    return Path(get_path("data")) / "share" / "vllm-ascend-dashboard" / "permissions.json"


@lru_cache(maxsize=1)
def get_permission_registry() -> PermissionRegistry:
    raw = json.loads(_permissions_file_path().read_text(encoding="utf-8"))
    raw_roles: dict[str, dict[str, str]] = raw["roles"]
    raw_permissions: dict[str, dict[str, str]] = raw["permissions"]

    all_role_names = frozenset(raw_roles.keys())
    roles = {
        name: RoleDefinition(
            name=name,
            label=meta.get("label", name),
            description=meta.get("description", ""),
        )
        for name, meta in raw_roles.items()
    }

    permissions: dict[str, PermissionDefinition] = {}
    role_map: dict[str, list[str]] = {name: [] for name in roles}

    for code, meta in raw_permissions.items():
        expr = str(meta["roles"])
        allowed_roles = parse_role_expression(expr, all_role_names)
        permissions[code] = PermissionDefinition(
            code=code,
            label=meta.get("label", code),
            group=meta.get("group", ""),
            roles_expression=expr,
            allowed_roles=allowed_roles,
        )
        for role_name in allowed_roles:
            role_map[role_name].append(code)

    role_permissions = {
        role_name: tuple(sorted(codes)) for role_name, codes in role_map.items()
    }
    return PermissionRegistry(
        roles=roles,
        permissions=permissions,
        role_permissions=role_permissions,
    )


def get_role_permissions(role: str) -> list[str]:
    registry = get_permission_registry()
    return list(registry.role_permissions.get(role, ()))


def has_permissions(role: str, required: Iterable[str]) -> bool:
    granted = set(get_role_permissions(role))
    return all(permission in granted for permission in required)
