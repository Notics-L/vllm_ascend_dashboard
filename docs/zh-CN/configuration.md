# 配置、运维与安全基线

[English](../en/configuration.md) | **简体中文** · [返回首页](../../README.zh-CN.md)

---

## 1. 配置分层模型

系统将配置明确划分为两个层级：

1. **启动期基础设施配置（`backend/.env`）**：数据库连接、主加密密钥、Cookie 安全开关、连接池与日志参数。严禁将 `.env` 提交到代码仓库。
2. **运行时业务配置（PostgreSQL `system_settings` 表）**：可选认证方式（**邮箱注册 / SMTP** 与 **GitHub OAuth**），默认均为**关闭**状态，由管理员通过后台「系统管理 → 认证设置（`/system/auth`）」动态配置。

---

## 2. 环境变量参考（`backend/.env`）

模板文件：[`backend/.env.example`](../../backend/.env.example)

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DATABASE_URL` | *(必填)* | SQLAlchemy PostgreSQL 连接串（`postgresql+psycopg://user:pass@host:5432/dbname`） |
| `DASHBOARD_SECRET_KEY` | *(空)* | 主密钥，用于加密 `system_settings` 中的敏感凭据（`enc:v1:...`），生产环境强烈建议配置 |
| `DASHBOARD_ENV` | `development` | 运行环境标识（`development`、`staging`、`production`） |
| `DASHBOARD_COOKIE_SECURE` | `true` | 为 Session Cookie 标记 `Secure`，**仅**允许在本地 HTTP 开发时设为 `false` |
| `DASHBOARD_COOKIE_PATH` | `/api` | Session Cookie 作用路径 |
| `DASHBOARD_SESSION_TTL_HOURS` | `8` | Session 有效期（小时） |
| `DASHBOARD_LANGUAGE` | *(自动识别)* | 覆盖后端/CLI 默认语言（`zh-CN` 或 `en-US`） |
| `DB_POOL_SIZE` | `10` | 连接池常驻连接数 |
| `DB_MAX_OVERFLOW` | `20` | 超出常驻数后允许的最大溢出连接数 |
| `DB_POOL_TIMEOUT` | `10` | 等待空闲连接超时时间（秒） |
| `DB_POOL_RECYCLE` | `1800` | 空闲连接回收周期（秒） |
| `DB_LOCK_TIMEOUT_MS` | `5000` | PostgreSQL 锁等待超时（毫秒） |
| `DB_STATEMENT_TIMEOUT_MS` | `30000` | PostgreSQL 单语句执行超时（毫秒） |
| `DASHBOARD_LOG_LEVEL` | `INFO` | 业务日志级别（`DEBUG`、`INFO`、`WARNING`、`ERROR`） |
| `DASHBOARD_LOG_MODULE` | *(空)* | 可选模块前缀过滤（如 `service.auth_service`） |
| `DASHBOARD_LOG_FILE` | *(空)* | 可选 UTF-8 JSONL 日志输出路径（配置后启用轮转文件处理器） |
| `DASHBOARD_LOG_MAX_BYTES` | `10485760` | 单文件轮转上限（字节，默认 10 MB） |
| `DASHBOARD_LOG_BACKUP_COUNT` | `5` | 历史轮转文件保留份数 |

---

## 3. 运行时认证配置（`/system/auth`）

### GitHub OAuth

1. 在 GitHub 创建 OAuth App，将 Authorization callback URL 配置为 `<站点域名>/api/v1/auth/github/callback`。
2. 在后台「系统管理 → 认证设置 → GitHub」填写 `Client ID`、`Client Secret`，开启开关并保存。
3. **本地开发提示**：由于 Umi 开发代理（`frontend/config/proxy.ts`）会将 `Host` 改写为 `127.0.0.1:8009`，本地联调时请将**自定义回调地址**填写为 `http://localhost:8000/api/v1/auth/github/callback`。

### 邮箱验证码注册

在「系统管理 → 认证设置 → 邮箱注册」中支持两种发送模式：
- **SMTP 邮件**：通过 `smtplib.SMTP`（支持 `STARTTLS`）发送 6 位数字验证码，内置**发送测试邮件**功能。
- **控制台调试**：将验证码直接打印到后端终端日志，便于无 SMTP 环境快速联调。

---

## 4. 运维命令行工具（`vllm-dashboard`）

在 `backend/` 目录下执行 `pip install -e .` 后可用：

```powershell
# 初始化缺失的数据表
.\.venv\Scripts\vllm-dashboard.exe init-db

# 删除并重建全部数据表（仅限本地开发重置）
.\.venv\Scripts\vllm-dashboard.exe init-db --reset

# 创建初始管理员账号（已存在管理员时自动跳过）
.\.venv\Scripts\vllm-dashboard.exe create-admin

# 清理过期的 Session 与邮箱验证码记录
.\.venv\Scripts\vllm-dashboard.exe cleanup-auth
```

---

## 5. 结构化日志调试

所有后端模块统一通过 `from core.logging import get_logger` 输出结构化关键字字段（归属 `dashboard` 命名空间），严禁在日志或异常响应中记录明文密码、密钥、Session Token 或原始输入。

PowerShell 按模块开启调试日志示例：

```powershell
$env:DASHBOARD_LOG_LEVEL = "DEBUG"
$env:DASHBOARD_LOG_MODULE = "service.auth_service"
$env:DASHBOARD_LOG_FILE = "logs/dashboard.jsonl"
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --port 8009
```

---

## 6. 生产部署安全基线

上线至共享或生产环境前，请确认完成以下基线项：

- 使用 HTTPS 反向代理（Nginx / Caddy / Ingress）在**同源域名**下托管前端静态资源与 `/api/*`，确保 `SameSite=Lax` Session Cookie 正常传递。
- 保持 `DASHBOARD_COOKIE_SECURE=true` 与 `DASHBOARD_ENV=production`。
- 在保存 SMTP 密码或 GitHub Client Secret 前，先配置高强度随机 `DASHBOARD_SECRET_KEY`。
- 通过 cron 或 systemd timer 定期执行 `vllm-dashboard cleanup-auth`（建议每小时一次）清理过期会话与验证码。
- 为 `DASHBOARD_LOG_FILE` 配置具备合理权限的持久化日志路径。
