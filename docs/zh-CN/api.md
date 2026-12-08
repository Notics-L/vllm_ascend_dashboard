# API 接口参考

[English](../en/api.md) | **简体中文** · [返回首页](../../README.zh-CN.md)

---

## 1. 统一响应与分页契约

所有 JSON 接口均返回统一响应包装 `ApiResponse[T]`：

```json
{
  "code": 0,
  "message": "ok",
  "data": {},
  "request_id": "9f2a3c1b..."
}
```

分页查询接口通过 `PageData[T]` 返回列表与总数：

```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "items": [],
    "total": 0,
    "page": 1,
    "page_size": 20
  },
  "request_id": "9f2a3c1b..."
}
```

---

## 2. 认证、CSRF 与语言请求头

| 请求头 / Cookie | 适用范围 | 说明 |
| :--- | :--- | :--- |
| Session Cookie（`HttpOnly`） | 需登录接口 | 登录、注册或 OAuth 回调后签发，默认路径由 `DASHBOARD_COOKIE_PATH`（`/api`）控制 |
| `X-Dashboard-Request: 1` | 所有 `POST` / `PUT` / `PATCH` / `DELETE` | 强制 CSRF 防护头，由后端 `verify_csrf_header` 校验 |
| `Accept-Language` | 可选 | 控制接口提示语言（`zh-CN` 或 `en-US`） |
| `X-Request-ID` | 可选 | 透传并在响应头回显，用于全链路日志排查 |

所有 `/api/v1/auth/*` 接口响应均附带 `Cache-Control: no-store`。

---

## 3. 错误码与状态映射

业务与基础设施异常均统一翻译为规范 HTTP 状态码与双语提示（校验错误默认剥离原始 `input`，避免敏感字段回显）：

| 异常类型 | HTTP 状态码 | 常见触发场景 |
| :--- | :--- | :--- |
| `BadRequestError` | `400` | 参数非法或业务前置条件不满足 |
| `AuthError` | `401` | 未登录、会话过期或账号密码错误 |
| `ForbiddenError` | `403` | 权限码不足或账号已被禁用 |
| `NotFoundError` | `404` | 目标资源不存在 |
| `ConflictError` | `409` | 用户名/邮箱重复或唯一约束冲突（`23505`） |
| `RequestValidationError` | `422` | Pydantic 请求体/查询参数校验失败（脱敏输出） |
| `ServiceUnavailableError` | `503` | 数据库未初始化（`42P01`）、表结构过期（`42703`）、超时（`55P03`/`57014`）或外部服务不可用 |

---

## 4. 接口清单

路由前缀与 OpenAPI 分组统一维护于 [`backend/routes.json`](../../backend/routes.json)。
本地启动后端后可访问 `http://127.0.0.1:8009/docs` 查看交互式 OpenAPI 文档。

### 身份认证（`/api/v1/auth`）

| 方法与路径 | 访问级别 | CSRF | 说明 |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/auth/providers` | 公开 | - | 查询已开启的认证方式（邮箱注册、GitHub OAuth） |
| `POST /api/v1/auth/login` | 公开 | 必须 | 用户名/邮箱 + 密码登录 |
| `POST /api/v1/auth/register/code` | 公开 | 必须 | 发送 6 位邮箱注册验证码（开启后可用） |
| `POST /api/v1/auth/register` | 公开 | 必须 | 使用邮箱验证码注册并自动登录 |
| `GET /api/v1/auth/github/login` | 公开 | - | 发起 GitHub OAuth 授权跳转 |
| `GET /api/v1/auth/github/callback` | 公开 | - | 处理 GitHub OAuth 回调并签发会话 |
| `GET /api/v1/auth/me` | 已登录 | - | 获取当前用户信息与生效权限码列表 `permissions` |
| `POST /api/v1/auth/password` | 已登录 | 必须 | 修改当前账号密码 |
| `POST /api/v1/auth/logout` | 已登录 | 必须 | 注销当前会话并清理 Cookie |

### 用户管理（`/api/v1/users`）

| 方法与路径 | 权限要求 | CSRF | 说明 |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/users/role-matrix` | 已登录 | - | 返回由 `permissions.json` 实时解析的角色权限矩阵 |
| `GET /api/v1/users` | `system.users:manage` | - | 分页查询用户列表（支持 `keyword` 与 `role` 筛选） |
| `POST /api/v1/users` | `system.users:manage` | 必须 | 管理员新建用户 |
| `PATCH /api/v1/users/{user_id}` | `system.users:manage` | 必须 | 修改角色或启停状态（禁用时立即注销该用户全部会话） |
| `POST /api/v1/users/{user_id}/reset-password` | `system.users:manage` | 必须 | 管理员重置密码并注销目标用户现有会话 |

### 系统设置（`/api/v1/system`）

| 方法与路径 | 权限要求 | CSRF | 说明 |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/system/auth-settings` | `system.auth:manage` | - | 获取邮箱注册与 GitHub OAuth 配置（敏感凭据脱敏） |
| `PUT /api/v1/system/auth-settings/email` | `system.auth:manage` | 必须 | 保存邮箱注册与 SMTP 配置 |
| `POST /api/v1/system/auth-settings/email/test` | `system.auth:manage` | 必须 | 使用已保存 SMTP 配置发送测试邮件 |
| `PUT /api/v1/system/auth-settings/github` | `system.auth:manage` | 必须 | 保存 GitHub OAuth 配置 |
