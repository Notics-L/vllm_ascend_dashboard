# vLLM Ascend Dashboard

<p align="left">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="left">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.12+-3776AB?logo=python&logoColor=white" />
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.162-009688?logo=fastapi&logoColor=white" />
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22+-339933?logo=nodedotjs&logoColor=white" />
  <img alt="Ant Design Pro" src="https://img.shields.io/badge/Ant%20Design%20Pro-6-1677FF?logo=antdesign&logoColor=white" />
  <img alt="License" src="https://img.shields.io/badge/License-Apache%202.0-blue.svg" />
</p>

**vLLM Ascend Dashboard** is an engineering web platform for the [vLLM Ascend](https://github.com/vllm-project/vllm-ascend) ecosystem. It provides a unified backend service and management console built on a strict layered architecture, declarative role-based access control, and full bilingual internationalization (`zh-CN` / `en-US`).

---

## Key Capabilities

- **Layered Backend & Transaction Safety**: Acyclic FastAPI + SQLAlchemy 2.0 + Psycopg 3 service architecture with Unit of Work (`UnitOfWork`) isolation that keeps slow I/O and CPU-intensive tasks out of PostgreSQL transactions.
- **Session & Identity Management**: Local password authentication (`scrypt`), database-backed `HttpOnly` session cookies with mandatory CSRF header enforcement (`X-Dashboard-Request: 1`), plus runtime-configurable **GitHub OAuth** and **Email Verification Registration**.
- **Declarative RBAC**: Single-source permission definitions in [`backend/permissions.json`](./backend/permissions.json) using composable role expressions (`*`, `|`, `!`), synchronized end-to-end across FastAPI guards, Umi routes, and `<Permission />` components.
- **Administration Console**: Built-in user lifecycle management (create, search, role assignment, status toggle with immediate session revocation, password reset) and runtime authentication provider configuration with secret encryption.
- **Observability & Internationalization**: Consistent `{ code, message, data, request_id }` API envelope, `X-Request-ID` tracing, `structlog` JSONL rotation, PostgreSQL timeout & SQLSTATE error translation, and paired `zh-CN` / `en-US` localization.

---

## Architecture Overview

```mermaid
flowchart LR
    Browser["Web Browser"] --> Frontend["Frontend<br/>Ant Design Pro 6 / React 19"]
    Frontend -->|"/api/v1/* (Cookie + X-Dashboard-Request)"| Controller["Controller Layer<br/>FastAPI Routers"]
    Controller --> Service["Service Layer<br/>Business Flows & UoW"]
    Service --> DAO["DAO Layer<br/>Repositories & Locks"]
    DAO --> DB["PostgreSQL 18<br/>Pooled Sessions & Timeouts"]
    Service -. "Outside DB TX" .-> External["External Services<br/>GitHub OAuth / SMTP"]
```

Detailed layering rules, transaction boundaries, and directory structure are documented in [Architecture & Engineering Design](./docs/en/architecture.md).

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Backend** | Python 3.12+, FastAPI, SQLAlchemy 2.0, Psycopg 3, Pydantic 2, Structlog, Uvicorn |
| **Database** | PostgreSQL 18 |
| **Frontend** | Node.js 22+, Ant Design Pro 6 (`@umijs/max`), React 19, Ant Design 6, ProComponents 3, TypeScript |
| **CLI** | `vllm-dashboard` (`init-db`, `create-admin`, `cleanup-auth`) |

---

## Quick Start

### Prerequisites

- PostgreSQL 18 with a prepared database (for example, `vllm_dashboard_dev`)
- Python 3.12+
- Node.js 22+ and `npm`

### 1. Configure Environment & Initialize Database

Copy [`backend/.env.example`](./backend/.env.example) to `backend/.env` and configure `DATABASE_URL` (set `DASHBOARD_COOKIE_SECURE=false` only for local HTTP development):

```env
DATABASE_URL=postgresql+psycopg://dashboard:replace-me@127.0.0.1:5432/vllm_dashboard_dev
DASHBOARD_COOKIE_SECURE=false
```

Install the backend package, create tables, and provision the initial administrator:

```powershell
# Windows (PowerShell)
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
.\.venv\Scripts\vllm-dashboard.exe init-db
.\.venv\Scripts\vllm-dashboard.exe create-admin
```

```bash
# Linux / macOS
cd backend
python3.12 -m venv .venv
./.venv/bin/python -m pip install -e .
./.venv/bin/vllm-dashboard init-db
./.venv/bin/vllm-dashboard create-admin
```

### 2. Start Backend & Frontend Services

Start the API server on port `8009`:

```powershell
# Windows (PowerShell)
cd backend
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --port 8009
```

Start the frontend development server on port `8000` (proxies `/api/*` to `http://127.0.0.1:8009`):

```bash
cd frontend
npm install
npm run dev
```

Visit `http://localhost:8000` to sign in, or `http://127.0.0.1:8009/docs` for the OpenAPI specification.

---

## Documentation

| Document | Description |
| :--- | :--- |
| [Architecture & Design](./docs/en/architecture.md) | Repository layout, backend DAG layering, Unit of Work, frontend architecture |
| [Configuration & Operations](./docs/en/configuration.md) | Environment variables, runtime auth settings, CLI commands, logging, production hardening |
| [API Reference](./docs/en/api.md) | Response contract, authentication & CSRF rules, error format, endpoint catalog |
| [Roles & Permissions](./docs/en/permissions.md) | `permissions.json` schema, role expression grammar, 2-step permission integration |
| [Page & Form Style Guide](./docs/en/ui-style.md) | Grid layout, section headers, spacing and control rules for management pages |
| [Internationalization Guide](./docs/en/i18n.md) | Locale file layout, `defineLocale` prefixing, `useT` / `getT`, compile-time key parity |
| [Engineering Guidelines (`AGENTS.md`)](./AGENTS.md) | Mandatory architectural, UI minimalism, i18n, and verification rules for contributors & coding agents |

---

## Verification

```bash
# Frontend type check
cd frontend && npm run tsc
```

```powershell
# Backend test suite
cd backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

---

## License

This project is licensed under the [Apache License 2.0](./LICENSE).
