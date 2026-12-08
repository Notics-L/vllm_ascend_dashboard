# Configuration, Operations & Security Baseline

**English** | [简体中文](../zh-CN/configuration.md) · [Back to README](../../README.md)

---

## 1. Configuration Model

Configuration is intentionally split into two tiers:

1. **Startup Infrastructure (`backend/.env`)**: Database connection, master encryption key, cookie transport flags, connection pool, and logging parameters. Never commit `.env` to version control.
2. **Runtime Feature Settings (`system_settings` table)**: Optional authentication channels (**Email Registration / SMTP** and **GitHub OAuth**). Both default to **disabled** and are managed at runtime via **System Management -> Auth Settings (`/system/auth`)**.

---

## 2. Environment Variables (`backend/.env`)

Reference template: [`backend/.env.example`](../../backend/.env.example)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | *(required)* | SQLAlchemy PostgreSQL DSN (`postgresql+psycopg://user:pass@host:5432/dbname`) |
| `DASHBOARD_SECRET_KEY` | *(empty)* | Master key for authenticated encryption (`enc:v1:...`) of secrets in `system_settings`. Strongly recommended in production. |
| `DASHBOARD_ENV` | `development` | Environment name (`development`, `staging`, `production`) |
| `DASHBOARD_COOKIE_SECURE` | `true` | Marks session cookie `Secure`. Set to `false` **only** for local HTTP development. |
| `DASHBOARD_COOKIE_PATH` | `/api` | Cookie path scope |
| `DASHBOARD_SESSION_TTL_HOURS` | `8` | Session expiration lifetime in hours |
| `DASHBOARD_LANGUAGE` | *(auto)* | Default backend/CLI locale (`zh-CN` or `en-US`) |
| `DB_POOL_SIZE` | `10` | Base SQLAlchemy pool size |
| `DB_MAX_OVERFLOW` | `20` | Maximum overflow connections beyond `DB_POOL_SIZE` |
| `DB_POOL_TIMEOUT` | `10` | Seconds to wait for a pooled connection |
| `DB_POOL_RECYCLE` | `1800` | Seconds before recycling an idle connection |
| `DB_LOCK_TIMEOUT_MS` | `5000` | PostgreSQL `lock_timeout` in milliseconds |
| `DB_STATEMENT_TIMEOUT_MS` | `30000` | PostgreSQL `statement_timeout` in milliseconds |
| `DASHBOARD_LOG_LEVEL` | `INFO` | Application log level (`DEBUG`, `INFO`, `WARNING`, `ERROR`) |
| `DASHBOARD_LOG_MODULE` | *(empty)* | Optional module prefix filter (for example, `service.auth_service`) |
| `DASHBOARD_LOG_FILE` | *(empty)* | Optional UTF-8 JSONL log file path (enables rotating file handler) |
| `DASHBOARD_LOG_MAX_BYTES` | `10485760` | Rotation threshold per log file in bytes (default 10 MB) |
| `DASHBOARD_LOG_BACKUP_COUNT` | `5` | Number of rotated archive files to retain |

---

## 3. Runtime Authentication Settings (`/system/auth`)

### GitHub OAuth

1. Create a GitHub OAuth App with Authorization callback URL pointing to `<your-origin>/api/v1/auth/github/callback`.
2. In **System Management -> Auth Settings -> GitHub**, enter `Client ID` and `Client Secret`, enable the switch, and save.
3. **Local Development Note**: Because the Umi dev proxy (`frontend/config/proxy.ts`) rewrites `Host` to `127.0.0.1:8009`, set the custom callback URL field to `http://localhost:8000/api/v1/auth/github/callback` when developing locally.

### Email Verification Registration

Supports two delivery modes under **System Management -> Auth Settings -> Email Registration**:
- **SMTP**: Sends 6-digit verification codes via `smtplib.SMTP` (with optional `STARTTLS`), including a built-in **Send Test Email** action.
- **Console Debug**: Prints verification codes to backend logs for local testing without an SMTP server.

---

## 4. Administrative CLI (`vllm-dashboard`)

Installed via `pip install -e .` inside `backend/`:

```powershell
# Create any missing database tables
.\.venv\Scripts\vllm-dashboard.exe init-db

# Drop and recreate all tables (local development only)
.\.venv\Scripts\vllm-dashboard.exe init-db --reset

# Provision the initial administrator (no-op if an admin already exists)
.\.venv\Scripts\vllm-dashboard.exe create-admin

# Purge expired sessions and verification codes
.\.venv\Scripts\vllm-dashboard.exe cleanup-auth
```

---

## 5. Structured Logging

All backend modules log through `from core.logging import get_logger` using structured keyword fields under the `dashboard` logger namespace. Sensitive values (passwords, secrets, tokens, raw validation inputs) are excluded from logs and error responses.

Example scoped debug session in PowerShell:

```powershell
$env:DASHBOARD_LOG_LEVEL = "DEBUG"
$env:DASHBOARD_LOG_MODULE = "service.auth_service"
$env:DASHBOARD_LOG_FILE = "logs/dashboard.jsonl"
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --port 8009
```

---

## 6. Production Security Baseline

Before deploying to a shared or production environment:

- Serve the frontend and `/api/*` behind an HTTPS reverse proxy (Nginx / Caddy / Ingress) on the **same origin** so `SameSite=Lax` session cookies work cleanly.
- Keep `DASHBOARD_COOKIE_SECURE=true` and `DASHBOARD_ENV=production`.
- Set a strong random `DASHBOARD_SECRET_KEY` before saving SMTP passwords or GitHub OAuth client secrets.
- Schedule `vllm-dashboard cleanup-auth` periodically (for example, hourly via cron or systemd timer) to prune expired sessions and verification codes.
- Configure `DASHBOARD_LOG_FILE` to a writable persistent path with appropriate file permissions.
