# Architecture & Engineering Design

**English** | [简体中文](../zh-CN/architecture.md) · [Back to README](../../README.md)

---

## 1. Repository Layout

```text
vllm_ascend_dashboard/
├── AGENTS.md                        # Architectural boundaries & AI-agent constraints (English, authoritative)
├── AGENTS.zh-CN.md                  # Architectural boundaries & AI-agent constraints (Chinese)
├── LICENSE                          # Apache License 2.0
├── README.md                        # English overview
├── README.zh-CN.md                  # Chinese overview
├── docs/
│   ├── en/                          # English technical documentation
│   └── zh-CN/                       # Chinese technical documentation
├── backend/
│   ├── main.py                      # FastAPI app factory, lifespan, middleware & router assembly
│   ├── routes.json                  # Centralized route prefixes & OpenAPI tags
│   ├── permissions.json             # Declarative roles & permission rules (single source of truth)
│   ├── pyproject.toml               # Package metadata & `vllm-dashboard` CLI entrypoint
│   ├── requirements.txt             # Pinned Python dependencies
│   ├── .env.example                 # Startup environment variable template
│   ├── controller/                  # HTTP endpoints, request binding & response wrapping
│   ├── service/                     # Domain logic & multi-step flow orchestration
│   ├── dao/                         # Repository classes & UnitOfWork (`uow.py`)
│   ├── db/                          # Engine, pool, session managers, advisory locks, SQLSTATE mapping
│   ├── models/                      # Pure SQLAlchemy 2.0 ORM entities
│   ├── schemas/                     # Pure Pydantic request/response contracts
│   ├── core/                        # Config, context, logging, crypto, exceptions, middleware, deps, permissions
│   ├── i18n/                        # Bilingual backend message catalog (`zh-CN` / `en-US`)
│   ├── dashboard_cli/               # Administrative CLI (`init-db`, `create-admin`, `cleanup-auth`)
│   └── tests/                       # Backend test suite
└── frontend/
    ├── config/
    │   ├── config.ts                # Umi Max configuration, theme tokens, disabled mock
    │   ├── defaultSettings.ts       # Default navigation & visual layout
    │   ├── proxy.ts                 # Dev proxy (`/api` -> `http://127.0.0.1:8009`)
    │   └── routes.ts                # Route tree & access codes
    └── src/
        ├── app.tsx                  # Runtime layout, initial user state, 403 handler
        ├── access.ts                # Dynamic permission map expanded from `/api/v1/auth/me`
        ├── requestErrorConfig.ts    # Request interceptors & centralized error handling
        ├── global.less              # System CJK/Latin typography & global style overrides
        ├── components/              # Shared UI components (`Permission`, `Footer`, `AvatarDropdown`, etc.)
        ├── locales/                 # Paired bilingual dictionaries (`catalog.ts`, `zh-CN.ts`, `en-US.ts`)
        ├── services/                # Typed API clients (`auth.ts`, `users.ts`, `systemSettings.ts`)
        └── pages/                   # Application views (`home/`, `user/`, `system/`)
```

---

## 2. Backend Acyclic Layering

The backend enforces a strict directed acyclic dependency graph (DAG) across packages:

```mermaid
flowchart TD
    Controller["controller/<br/>HTTP & FastAPI Routers"] --> Service["service/<br/>Domain Logic"]
    Controller --> Schemas["schemas/<br/>Pydantic Contracts"]
    Controller --> Core["core/<br/>Config, Deps, Errors, Logging"]
    Controller --> Models["models/<br/>ORM Entities"]

    Service --> DAO["dao/<br/>Repositories & UoW"]
    Service --> Core
    Service --> Models

    DAO --> DB["db/<br/>Engine, Sessions, Locks"]
    DAO --> Models

    DB --> Core
    DB --> I18n["i18n/<br/>Message Catalog"]
    Schemas --> Core
    Schemas --> I18n
```

### Allowed Internal Dependencies

| Layer | Allowed Imports | Responsibilities & Prohibitions |
| :--- | :--- | :--- |
| `controller/` | `core`, `fastapi`, `models`, `schemas`, `service` | HTTP route binding, dependency injection, `ApiResponse` wrapping. Must **not** import `db`, `dao`, or `sqlalchemy`. |
| `service/` | `core`, `dao`, `models` | Business rules, multi-step flow orchestration, external I/O coordination. Must **not** import `fastapi`, `starlette`, `sqlalchemy`, or `db.session`. |
| `dao/` | `db`, `models`, `sqlalchemy` | CRUD queries and row/advisory lock helpers. Must **not** orchestrate multi-step workflows. |
| `db/` | `core`, `i18n`, `sqlalchemy` | Engine creation, connection pooling, session lifecycle, advisory lock primitives, SQLSTATE translation. Must **not** depend on business `dao` or `service`. |
| `models/` | `sqlalchemy` | Pure ORM table definitions (`User`, `UserSession`, `VerificationCode`, `SystemSetting`). |
| `schemas/` | `core`, `i18n`, `pydantic` | Pure Pydantic data contracts. Must **not** construct FastAPI `JSONResponse` objects (owned by `core/error_handlers.py`). |

---

## 3. Transaction Boundaries & Slow I/O Isolation

Database transactions are kept short by design:

1. **Simple Single-Step CRUD**: Inject `DbSession` (`get_database_session`), which opens one transaction per request and commits or rolls back automatically.
2. **Multi-Step & Slow Operations**: Inject `UnitOfWorkDep` (`dao/uow.py`). Any operation involving CPU-intensive work (`scrypt` password hashing) or external network I/O (SMTP mail delivery, GitHub OAuth API calls) executes **outside** active database transactions:
   - *Two-phase password login*: fetch user in a short read transaction -> release connection -> verify `scrypt` hash -> open short write transaction to issue session and update `last_login_at`.
   - *Email registration*: validate and lock verification code row (`FOR UPDATE`), and if validation fails, roll back first to release the row lock before recording the failed attempt in a separate short transaction (preventing PostgreSQL self-deadlocks).
3. **Read-Only Auth Paths**: Session lookup (`GET /api/v1/auth/me` and `CurrentUser` guard) uses `uow.readonly()` and returns explicitly detached entities (`detach()`). Subsequent write operations (such as changing one's own password) reload the managed entity by primary key inside a fresh write transaction.

### Database Resilience & Schema Strategy

- **Connection Pool**: `pool_pre_ping=True`, `pool_size=10`, `max_overflow=20`, `pool_timeout=10s`, `pool_recycle=1800s`.
- **PostgreSQL Guardrails**: Per-connection `lock_timeout=5000ms` and `statement_timeout=30000ms`. Key SQLSTATE errors (`42P01`, `42703`, `23505`, `55P03`, `57014`) are translated into localized `AppError` responses.
- **Advisory Locks**: `db/locking.py` provides `try_advisory_xact_lock(session, lock_key)` for future background sync or collector jobs.
- **Schema Evolution**: During early development, table definitions live directly in `backend/models/*.py` without Alembic migrations. Local schemas are recreated via `vllm-dashboard init-db --reset`.

---

## 4. Request Lifecycle & Middleware

Every HTTP request passes through the pure ASGI `RequestContextMiddleware` (`backend/core/middleware.py`):

1. Extracts or generates `X-Request-ID` and binds it to `ContextVar` and `structlog.contextvars`.
2. Resolves `Accept-Language` (`zh-CN` / `en-US`) for localized API messages.
3. Appends `Cache-Control: no-store` on `/api/v1/auth/*` responses.
4. Logs structured `http.request.completed` events including `method`, `path`, `status_code`, `duration_ms`, and authenticated `user_id`.
5. Catches unhandled exceptions into a sanitized `500` `ApiResponse` envelope without leaking internal tracebacks or secrets.

---

## 5. Frontend Architecture

- **Framework**: Ant Design Pro 6 built on `@umijs/max` 4.7, React 19, Ant Design 6 (`variant: 'outlined'`), and ProComponents 3.
- **Zero Mock Policy**: Umi mock is explicitly disabled (`mock: false` in `frontend/config/config.ts`); all views communicate with real `/api/v1/*` endpoints via `frontend/config/proxy.ts` in development.
- **Unified HTTP Client**: All API modules in `frontend/src/services/` call Umi `request`. `frontend/src/requestErrorConfig.ts` automatically attaches `X-Dashboard-Request: 1` on mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`), forwards `Accept-Language`, validates `code === 0`, and redirects to `/user/login` on `401`.
- **Dynamic Access Control**: `frontend/src/access.ts` expands `currentUser.permissions` from `/api/v1/auth/me` dynamically; individual pages never require hardcoded role checks in `access.ts`.
- **Typography & Layout**: A system CJK/Latin font stack lives in `frontend/src/global.less` and `frontend/config/config.ts`; default layout settings live in `frontend/config/defaultSettings.ts`.
- **Modular i18n**: Locale files live under `frontend/src/locales/{common,modules}` and are merged explicitly in `src/locales/{zh-CN,en-US}.ts`. Each file calls `defineLocale(prefix, { 'zh-CN': {...}, 'en-US': {...} })` with an inline object literal, so the prefix keeps keys collision-free and TypeScript rejects missing or extra keys. Pages call `useT(prefix)`, a thin wrapper over Umi `useIntl`, and use short keys; locale state and switching remain fully Umi-native (`useIntl` / `setLocale`). See the [i18n guide](./i18n.md).
