# 角色与权限模型

[English](../en/permissions.md) | **简体中文** · [返回首页](../../README.zh-CN.md)

---

## 1. 唯一事实来源

[`backend/permissions.json`](../../backend/permissions.json) 是全站角色与权限规则的**唯一事实来源**，由 [`backend/core/permissions.py`](../../backend/core/permissions.py) 在启动阶段加载并校验。

- `GET /api/v1/auth/me` 下发当前登录用户生效的权限码列表 `permissions: list[str]`。
- `GET /api/v1/users/role-matrix` 返回实时解析后的角色与权限矩阵。
- [`frontend/src/access.ts`](../../frontend/src/access.ts) 动态展开 `currentUser.permissions`，新增页面或按钮权限时无需修改 `access.ts`。

### 内置角色

| 角色码 | 说明 |
| :--- | :--- |
| `admin` | 拥有全部页面查看、业务操作、用户管理及系统配置权限 |
| `maintainer` | 拥有业务页面查看与业务写操作权限 |
| `user` | 拥有业务页面只读查看权限 |

---

## 2. 角色表达式语法

在 `backend/permissions.json` 中，每个权限码通过 `roles` 字段声明允许访问的角色，支持 `|`（组合）、`!`（排除）、`*`（全部角色）：

| 表达式示例 | 生效角色 | 说明 |
| :--- | :--- | :--- |
| `"*"` | `admin`, `maintainer`, `user` | 所有已登录角色 |
| `"admin \| maintainer"` | `admin`, `maintainer` | 仅指定角色 |
| `"admin \| !user \| maintainer"` | `admin`, `maintainer` | 与 `"admin \| maintainer"` 等价 |
| `"!user"` 或 `"* \| !user"` | `admin`, `maintainer` | 除 `user` 外的所有角色 |
| `"admin"` | `admin` | 仅管理员 |

---

## 3. 命名规范

权限码统一采用 `<模块>.<页面>:<动作>`：

- `:view` — 菜单可见、页面可访问、数据只读查询
- `:write` — 页面内业务写操作（标注、编辑、触发同步等）
- `:manage` — 管理级或高影响操作（删除、系统配置、用户管理）

---

## 4. 新增权限的 2 步接入流程

### 第一步：在后端声明与挂守卫

在 [`backend/permissions.json`](../../backend/permissions.json) 增加权限项：

```json
"benchmark.perf:view":  { "label": "性能看板查看", "group": "Benchmark", "roles": "*" },
"benchmark.perf:write": { "label": "性能看板操作", "group": "Benchmark", "roles": "admin | maintainer" }
```

在对应 FastAPI 接口挂载 `Depends(require_permissions("benchmark.perf:view"))` 或 `Depends(require_permissions("benchmark.perf:write"))`。

### 第二步：在前端直接使用同名权限码

无需改动 `frontend/src/access.ts`：

- **路由与菜单**（`frontend/config/routes.ts`）：
  ```ts
  access: 'benchmark.perf:view',
  ```
- **按钮与局部区域**（使用 `@/components` 中的 `<Permission />`）：
  ```tsx
  import { Permission } from '@/components';

  // 无权限时隐藏
  <Permission code="benchmark.perf:write">
    <Button type="primary">触发测试</Button>
  </Permission>

  // 无权限时置灰禁用并提示
  <Permission code="benchmark.perf:write" mode="disable">
    <Button type="primary">触发测试</Button>
  </Permission>
  ```
