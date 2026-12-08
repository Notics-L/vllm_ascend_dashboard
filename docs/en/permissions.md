# Roles & Permissions Model

**English** | [简体中文](../zh-CN/permissions.md) · [Back to README](../../README.md)

---

## 1. Single Source of Truth

[`backend/permissions.json`](../../backend/permissions.json) is the sole authoritative definition of all roles and permission rules. It is loaded and validated at startup by [`backend/core/permissions.py`](../../backend/core/permissions.py).

- `GET /api/v1/auth/me` returns the resolved `permissions: list[str]` for the signed-in user.
- `GET /api/v1/users/role-matrix` exposes the parsed role-to-permission matrix.
- [`frontend/src/access.ts`](../../frontend/src/access.ts) dynamically expands `currentUser.permissions` so adding new pages or actions never requires editing `access.ts`.

### Built-in Roles

| Role | Description |
| :--- | :--- |
| `admin` | Full access to dashboard views, operational writes, user management, and system settings |
| `maintainer` | Access to dashboard views and operational write actions |
| `user` | Read-only access to dashboard views |

---

## 2. Role Expression Grammar

Each permission entry in `backend/permissions.json` declares allowed roles via the `roles` field supporting `|` (union), `!` (exclusion), and `*` (all roles):

| Expression Example | Effective Roles | Meaning |
| :--- | :--- | :--- |
| `"*"` | `admin`, `maintainer`, `user` | All authenticated roles |
| `"admin \| maintainer"` | `admin`, `maintainer` | Explicitly listed roles |
| `"admin \| !user \| maintainer"` | `admin`, `maintainer` | Equivalent to `"admin \| maintainer"` |
| `"!user"` or `"* \| !user"` | `admin`, `maintainer` | All roles except `user` |
| `"admin"` | `admin` | Administrators only |

---

## 3. Naming Convention

Permission codes follow `<module>.<page>:<action>`:

- `:view` — Menu visibility, route entry, read-only queries
- `:write` — Operational mutations (annotations, edits, manual triggers)
- `:manage` — Administrative or high-impact actions (deletion, system configuration, user management)

---

## 4. Two-Step Integration Guide

### Step 1: Declare in Backend

Add the permission code to [`backend/permissions.json`](../../backend/permissions.json):

```json
"benchmark.perf:view":  { "label": "Performance Dashboard View", "group": "Benchmark", "roles": "*" },
"benchmark.perf:write": { "label": "Performance Dashboard Actions", "group": "Benchmark", "roles": "admin | maintainer" }
```

Attach `Depends(require_permissions("benchmark.perf:view"))` or `Depends(require_permissions("benchmark.perf:write"))` to the corresponding FastAPI route.

### Step 2: Reference in Frontend

No changes to `frontend/src/access.ts` are needed:

- **Routes & Menus** (`frontend/config/routes.ts`):
  ```ts
  access: 'benchmark.perf:view',
  ```
- **Buttons & UI Regions** (`<Permission />` from `@/components`):
  ```tsx
  import { Permission } from '@/components';

  // Hide when unauthorized
  <Permission code="benchmark.perf:write">
    <Button type="primary">Run</Button>
  </Permission>

  // Disable with tooltip when unauthorized
  <Permission code="benchmark.perf:write" mode="disable">
    <Button type="primary">Run</Button>
  </Permission>
  ```
