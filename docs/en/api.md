# API Reference

**English** | [简体中文](../zh-CN/api.md) · [Back to README](../../README.md)

---

## 1. Response Envelope & Pagination

Every JSON endpoint returns the unified `ApiResponse[T]` contract:

```json
{
  "code": 0,
  "message": "ok",
  "data": {},
  "request_id": "9f2a3c1b..."
}
```

Paginated list endpoints wrap records inside `PageData[T]`:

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

## 2. Authentication, CSRF & Localization Headers

| Header / Cookie | Requirement | Description |
| :--- | :--- | :--- |
| Session Cookie (`HttpOnly`) | Authenticated endpoints | Issued on login/register/OAuth callback; scoped to `DASHBOARD_COOKIE_PATH` (`/api`). |
| `X-Dashboard-Request: 1` | All `POST` / `PUT` / `PATCH` / `DELETE` | Mandatory CSRF protection header enforced by `verify_csrf_header`. |
| `Accept-Language` | Optional | Selects response message language (`zh-CN` or `en-US`). |
| `X-Request-ID` | Optional | Forwarded and echoed on responses for end-to-end log correlation. |

All `/api/v1/auth/*` responses include `Cache-Control: no-store`.

---

## 3. Error Handling

Business and infrastructure errors map to consistent HTTP status codes and localized messages (with raw validation inputs stripped):

| Exception Class | HTTP Status | Typical Causes |
| :--- | :--- | :--- |
| `BadRequestError` | `400` | Invalid parameters, business precondition failure |
| `AuthError` | `401` | Missing/expired session, invalid credentials |
| `ForbiddenError` | `403` | Insufficient role or permission code, disabled account |
| `NotFoundError` | `404` | Target resource does not exist |
| `ConflictError` | `409` | Duplicate username/email or unique constraint violation (`23505`) |
| `RequestValidationError` | `422` | Pydantic schema validation error (sanitized) |
| `ServiceUnavailableError` | `503` | Database uninitialized (`42P01`), outdated schema (`42703`), timeout (`55P03`/`57014`), upstream outage |

---

## 4. Endpoint Catalog

Route prefixes and OpenAPI groups are centralized in [`backend/routes.json`](../../backend/routes.json).
Interactive Swagger UI is served at `http://127.0.0.1:8009/docs` during local development.

### Authentication (`/api/v1/auth`)

| Method & Path | Access | CSRF | Description |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/auth/providers` | Public | - | List enabled auth providers (email registration, GitHub OAuth) |
| `POST /api/v1/auth/login` | Public | Required | Sign in with username/email and password |
| `POST /api/v1/auth/register/code` | Public | Required | Send 6-digit email verification code (when enabled) |
| `POST /api/v1/auth/register` | Public | Required | Register via email verification code and issue session |
| `GET /api/v1/auth/github/login` | Public | - | Redirect to GitHub OAuth authorization |
| `GET /api/v1/auth/github/callback` | Public | - | Complete GitHub OAuth callback and issue session |
| `GET /api/v1/auth/me` | Authenticated | - | Return current user profile and resolved `permissions` |
| `POST /api/v1/auth/password` | Authenticated | Required | Change current user password |
| `POST /api/v1/auth/logout` | Authenticated | Required | Revoke current session and clear cookie |

### User Management (`/api/v1/users`)

| Method & Path | Access / Permission | CSRF | Description |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/users/role-matrix` | Authenticated | - | Return resolved role and permission matrix from `permissions.json` |
| `GET /api/v1/users` | `system.users:manage` | - | Paginated user list with `keyword` and `role` filters |
| `POST /api/v1/users` | `system.users:manage` | Required | Create a new user account |
| `PATCH /api/v1/users/{user_id}` | `system.users:manage` | Required | Update role or active flag (disabling revokes all active sessions) |
| `POST /api/v1/users/{user_id}/reset-password` | `system.users:manage` | Required | Reset target user password and revoke existing sessions |

### System Settings (`/api/v1/system`)

| Method & Path | Access / Permission | CSRF | Description |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/system/auth-settings` | `system.auth:manage` | - | Read email registration & GitHub OAuth settings (secrets masked) |
| `PUT /api/v1/system/auth-settings/email` | `system.auth:manage` | Required | Update email registration & SMTP settings |
| `POST /api/v1/system/auth-settings/email/test` | `system.auth:manage` | Required | Send a test email using saved SMTP settings |
| `PUT /api/v1/system/auth-settings/github` | `system.auth:manage` | Required | Update GitHub OAuth settings |
