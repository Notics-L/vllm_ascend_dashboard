# AGENTS.md — Architectural Boundaries & Modification Constraints

**English (Authoritative)** | [简体中文](./AGENTS.zh-CN.md)

> **Purpose**: This specification defines the architectural boundaries, protected foundations, UI standards, and verification gates of **vLLM Ascend Dashboard**. Every AI coding agent and contributor **MUST** read and follow these rules before modifying code so new features never erode the existing project structure, security invariants, or UX consistency.

---

## 1. Core Principles & Operational Guardrails

1. **Pragmatism Over Over-Engineering**
   - Keep implementations direct, transparent, and maintainable; do not introduce speculative abstractions, wrapper layers, or premature optimizations.
   - **Do NOT introduce unapproved infrastructure or heavyweight dependencies** (e.g. Docker, Redis, Celery, Alembic, dynamic database RBAC tables) without explicit design approval.
2. **Align Before Major Changes**
   - Present a concise design and trade-off summary for approval before implementing:
     - New business modules, database schema changes, or core auth/permission changes;
     - New Python (`backend/requirements.txt`) or npm (`frontend/package.json`) dependencies;
     - Large page interaction redesigns or global theme/layout changes.
   - Direct bug fixes, localized copy/style fixes, and already-approved changes may be implemented immediately.
3. **Destructive & High-Risk Operations Require Explicit Confirmation**
   - **NEVER** run `vllm-dashboard init-db --reset`, `git push --force`, `git reset --hard`, or drop/truncate database tables without explicit user confirmation.
   - **NEVER** edit, print, commit, or leak secrets from local `backend/.env`.

---

## 2. Protected Foundations (Integrate — Do Not Bypass or Rewrite)

New feature work must build **on top of** these established foundations rather than duplicating, weakening, or bypassing them:

| Subsystem | Source of Truth / Core Files | Invariant |
| :--- | :--- | :--- |
| **App & Routing** | `backend/main.py`, `backend/routes.json` | All route prefixes and OpenAPI tags must be registered in `routes.json`. |
| **RBAC Permissions** | `backend/permissions.json`, `backend/core/permissions.py`, `frontend/src/access.ts` | `permissions.json` is the sole authority; never hardcode page-level permission logic in `access.ts`. |
| **Auth, CSRF & Crypto** | `backend/core/deps.py`, `core/crypto.py`, `core/middleware.py` | Keep `HttpOnly` session cookies, `X-Dashboard-Request: 1` CSRF guard, `Cache-Control: no-store` on `/api/v1/auth/*`, and secret encryption intact. Zero test backdoors in production code. |
| **Errors & Envelope** | `backend/core/exceptions.py`, `core/error_handlers.py`, `schemas/common.py` | All JSON endpoints return `ApiResponse[T]`; pagination uses `PageData[T]`; errors raise `AppError` subclasses. |
| **DB & Transactions** | `backend/db/session.py`, `backend/db/locking.py`, `backend/dao/uow.py` | Preserve pool settings, PG `lock_timeout`/`statement_timeout`, SQLSTATE mapping, and UoW slow-I/O isolation. |
| **Frontend Client & Theme** | `frontend/src/requestErrorConfig.ts`, `config/config.ts`, `config/defaultSettings.ts`, `src/app.tsx` | Keep `mock: false`, `outlined` variant, system CJK/Latin font stack, and `SettingDrawer`-respecting layout config. |

---

## 3. Backend Layering & Transaction Rules

### 3.1 Strict Acyclic Dependency Graph (DAG — Non-Negotiable)

```text
controller  ──▶  core, fastapi, models, schemas, service
service     ──▶  core, dao, models
dao         ──▶  db, models, sqlalchemy
db          ──▶  core, i18n, sqlalchemy
models      ──▶  sqlalchemy
schemas     ──▶  core, i18n, pydantic
```

- `backend/controller/`: **MUST NOT** import `db`, `dao`, or `sqlalchemy`. Only bind parameters, inject dependencies, call `service`, and wrap `ApiResponse`.
- `backend/service/`: **MUST NOT** import `fastapi`, `starlette`, `sqlalchemy`, or `db.session`.
- `backend/dao/`: Persistence queries and locks only; no multi-stage workflow orchestration.
- `backend/db/`: Engine, pool, session managers, lock primitives, and SQLSTATE translation only; **MUST NOT** depend on business `dao` or `service`.
- `backend/models/`: Pure SQLAlchemy 2.0 ORM definitions; no business logic.
- `backend/schemas/`: Pure Pydantic contracts; **MUST NOT** construct FastAPI `JSONResponse` (owned by `core/error_handlers.py`).

### 3.2 Transaction Boundaries & Slow I/O Isolation

- Use `DbSession` (`get_database_session`) for simple single-step CRUD.
- Use `UnitOfWork` (`backend/dao/uow.py`) for any multi-step flow or operation involving slow work (`scrypt` hashing, SMTP, GitHub/external HTTP calls):
  - **NEVER** perform external network I/O or heavy CPU computation while holding a DB connection or row lock.
  - Read-only auth/lookup paths must use `uow.readonly()` and explicitly `detach()`. Subsequent writes must reload managed entities by primary key inside a fresh write transaction — never mutate detached ORM instances.
  - **NEVER** open a second write transaction on a row currently locked by `SELECT ... FOR UPDATE` in an outer transaction (PostgreSQL self-deadlock).

### 3.3 API, Security, Schema & Logging Contracts

- **CSRF**: Every `POST` / `PUT` / `PATCH` / `DELETE` endpoint **MUST** attach `dependencies=[Depends(verify_csrf_header)]`.
- **Localized Errors**: Raise `AppError` subclasses (`BadRequestError`, `AuthError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `ServiceUnavailableError`) and maintain both `zh-CN` and `en-US` keys in `backend/i18n/messages.py`.
- **Logging**: Use `from core.logging import get_logger` with structured keyword arguments. **NEVER** log or return plaintext passwords, secrets, session tokens, or raw validation payloads.
- **Schema Evolution**: No Alembic at this stage. Edit `backend/models/*.py` directly and keep the table list in `backend/dashboard_cli/main.py` synchronized.
- **Configuration Split**: Put startup infrastructure settings in `backend/.env` (and `.env.example`); put runtime/third-party feature toggles in PostgreSQL `system_settings` (disabled by default, encrypted via `core/crypto.py`).

---

### 3.4 Service & DAO Conventions

- **Business exceptions first**: validate inside services and raise `AppError` subclasses (`BadRequestError`, `NotFoundError`, ...) with i18n message keys; never let a business rule fall through to the generic 500 handler.
- **Stateless data layer**: pure persistence methods on DAOs are `@staticmethod` and receive the active `Session`; services call them through the `UnitOfWork` repository facade and never open sessions themselves.
- **Service orchestration**: each public service entry point validates input and then delegates to small private helpers (normalise / validate / apply), keeping the flow high-cohesion and low-coupling.
- **Shared helpers**: reuse cross-service value logic through static utilities such as `core/value_utils.py` instead of duplicating it.
- **Comments**: document every service class and public method with a docstring describing the business intent, not just the mechanics.

---

## 4. Permissions Boundary

- Declare permission codes in `backend/permissions.json` using `<module>.<page>:<action>` (`:view` / `:write` / `:manage`) and role expressions (`*`, `|`, `!`).
- Enforce on backend routes via `Depends(require_permissions("..."))`; enforce in frontend routes via `access: '...'` (`frontend/config/routes.ts`) and in UI components via `<Permission code="..." mode="hide|disable" />`.

---

## 5. Frontend, UI & Template Isolation Rules

### 5.1 Minimalist UI Text (CRITICAL)

**Communicate through layout hierarchy and component state — eliminate unnecessary text.**

- **NEVER** append `（可选）` or `(optional)` to optional form labels (absence of the red `*` already indicates optional).
- **NEVER** add explanatory filler paragraphs, redundant banners, help essays, or titles duplicating the breadcrumb:
  - Always set `<PageContainer title={false}>`;
  - Omit `ProTable` `headerTitle` when it duplicates the page/breadcrumb title.
- **NEVER** write verbose instructional `placeholder` text; keep placeholders ultra-short or omit them.
- Keep buttons and tags concise (e.g. `New` / `新建`, role tags `Admin / Maintainer / User` without parenthetical codes).

### 5.2 Mandatory Bilingual Localization

- **NEVER** hardcode Chinese or English user-facing copy in TSX/TS files.
- Always read copy through `useIntl()` / `getIntl()` and maintain matched key pairs in:
  - `frontend/src/locales/{common,modules}/**.ts` (language pairs live in the same file)
  - `frontend/src/locales/catalog.ts` (explicitly imports and merges every locale file, including menu copy)
  - `frontend/src/locales/{zh-CN,en-US}.ts` (Umi merge adapters)

### 5.3 Layout Consistency & Module Isolation

- **Established Patterns**: Full-width `ProTable` for management/data lists; full-width `ProCard` Tabs + clean horizontal forms + left-aligned footer actions for settings; restrained `<Tag>` + `<Dropdown>` for inline status/role controls.
- **HTTP Client**: Encapsulate all API calls in `frontend/src/services/*.ts` using `@umijs/max` `request` (automatically injects `X-Dashboard-Request: 1`, `Accept-Language`, and 401 handling).
- **Theme & Settings**: Respect `initialState.settings` in `frontend/src/app.tsx`; do not hardcode overrides that break `SettingDrawer` toggles (such as `footerRender`).
- **Settings Forms**: Follow `docs/en/ui-style.md` — responsive `Row`/`Col` grid, section headers, 16px form-item gap, disable dependent fields when a master switch is off, and left-aligned primary actions. Never stack single-column full-width inputs.
- **Module Organization & No Mocks**: Create a dedicated domain directory under `frontend/src/pages/<module>/` for each new business module. **NEVER** re-introduce `mock/` directories or `_mock.ts` files.

---

## 6. Standard Path for Adding a New Business Module

Follow this exact sequence so structure stays consistent across modules:

1. **Backend**: `models/<module>.py` (update table list in `dashboard_cli/main.py`) → `dao/<module>_dao.py` (wire into `dao/uow.py` if multi-step/slow I/O) → `service/<module>_service.py` → `schemas/<module>.py` → `controller/<module>_controller.py` → register prefix/tags in `routes.json` & `main.py` → add permission codes in `permissions.json` → add bilingual keys in `i18n/messages.py` → add tests in `backend/tests/`.
2. **Frontend**: `src/services/<module>.ts` → locale file under `src/locales/modules/<module>/` via `defineLocale(prefix, {...})`, then import it in `src/locales/catalog.ts` → route & `access` in `config/routes.ts` → page components in `src/pages/<module>/` (using `useT(prefix)` and `<Permission />`).
3. **Documentation**: Sync the affected bilingual docs listed in Section 7.

---

## 7. Documentation Sync Rules

Keep documentation strictly accurate and **1:1 paired** between `docs/en/` and `docs/zh-CN/`:

- API endpoint or contract changes → update `docs/en/api.md` & `docs/zh-CN/api.md`.
- Architecture, module layering, or database table changes → update `docs/en/architecture.md` & `docs/zh-CN/architecture.md`.
- Environment variables, CLI commands, or runtime settings → update `backend/.env.example`, `docs/en/configuration.md`, & `docs/zh-CN/configuration.md`.
- Permission model or role changes → update `docs/en/permissions.md` & `docs/zh-CN/permissions.md`.
- Changes to engineering constraints → update both `AGENTS.md` and `AGENTS.zh-CN.md`.
- Never leave broken relative links or update only one language.

---

## 8. Pre-Delivery Verification & Git Hygiene

- **After backend edits**:
  1. Verify zero DAG layering violations (Section 3.1) and clean FastAPI OpenAPI assembly.
  2. Update/add tests in `backend/tests/` and run:
     ```powershell
     cd backend
     .\.venv\Scripts\python.exe -m unittest discover -s tests -v
     ```
- **After frontend edits**:
  1. Run `cd frontend && npm run tsc` with **0 errors**.
  2. Verify `npm run tsc` (compile-time key parity via `defineLocale`), zero hardcoded copy, and compliance with Minimalist UI Text.
- **After documentation edits**: Verify all relative markdown links resolve to existing files.
- **Git Hygiene**: Never commit `.env`, `*.log`, `.idea/`, `.vscode/`, `__pycache__/`, `.venv/`, `node_modules/`, or `dist/`. Inspect `git status` and `git diff --cached` before committing, and use Conventional Commits (`feat(...)`, `fix(...)`, `docs:`, `chore:`).
