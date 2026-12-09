# 系统架构与工程设计

[English](../en/architecture.md) | **简体中文** · [返回首页](../../README.zh-CN.md)

---

## 1. 仓库目录结构

```text
vllm_ascend_dashboard/
├── AGENTS.md                        # 架构边界与 AI Agent 修改规范（英文权威版）
├── AGENTS.zh-CN.md                  # 架构边界与 AI Agent 修改规范（中文对照版）
├── LICENSE                          # Apache License 2.0 开源协议
├── README.md                        # 英文项目总览
├── README.zh-CN.md                  # 中文项目总览
├── docs/
│   ├── en/                          # 英文专题文档
│   └── zh-CN/                       # 中文专题文档
├── backend/
│   ├── main.py                      # FastAPI 应用入口、lifespan、中间件与路由装配
│   ├── routes.json                  # 路由前缀与 OpenAPI 分组统一注册表
│   ├── permissions.json             # 声明式角色与权限规则（唯一事实来源）
│   ├── pyproject.toml               # 包配置与 `vllm-dashboard` CLI 入口
│   ├── requirements.txt             # Python 依赖版本清单
│   ├── .env.example                 # 启动级环境变量模板
│   ├── controller/                  # HTTP 路由层、参数绑定与统一响应封装
│   ├── service/                     # 业务逻辑与跨步流程编排层
│   ├── dao/                         # 数据访问对象与工作单元（`uow.py`）
│   ├── db/                          # 引擎、连接池、会话上下文、咨询锁与 SQLSTATE 映射
│   ├── models/                      # 纯 SQLAlchemy 2.0 ORM 实体
│   ├── schemas/                     # 纯 Pydantic 请求/响应数据契约
│   ├── core/                        # 配置、上下文、日志、加解密、异常、中间件、依赖注入、权限解析
│   ├── i18n/                        # 后端双语提示词典（`zh-CN` / `en-US`）
│   ├── dashboard_cli/               # 运维 CLI（`init-db`、`create-admin`、`cleanup-auth`）
│   └── tests/                       # 后端测试套件
└── frontend/
    ├── config/
    │   ├── config.ts                # Umi Max 配置、主题与字体配置（关闭 Mock）
    │   ├── defaultSettings.ts       # 默认导航与布局配置
    │   ├── proxy.ts                 # 开发期代理（`/api` -> `http://127.0.0.1:8009`）
    │   └── routes.ts                # 路由树与权限码绑定
    └── src/
        ├── app.tsx                  # 运行时布局、初始化用户状态、403 无权限页
        ├── access.ts                # 基于 `/api/v1/auth/me` 动态展开的权限映射表
        ├── requestErrorConfig.ts    # 请求拦截器与统一异常处理
        ├── global.less              # 系统级中英文字体栈与全局样式
        ├── components/              # 公共组件（`Permission`、`Footer`、`AvatarDropdown` 等）
        ├── locales/                 # 成对中英文词典（`zh-CN/dashboard.ts`、`en-US/dashboard.ts`）
        ├── services/                # 类型安全 API 客户端（`auth.ts`、`users.ts`、`systemSettings.ts`）
        └── pages/                   # 页面视图（`home/`、`user/`、`system/`）
```

---

## 2. 后端有向无环分层（DAG）

后端各模块严格遵循有向无环依赖约束：

```mermaid
flowchart TD
    Controller["controller/<br/>HTTP 路由与响应"] --> Service["service/<br/>领域逻辑与编排"]
    Controller --> Schemas["schemas/<br/>Pydantic 数据契约"]
    Controller --> Core["core/<br/>配置、依赖、异常、日志"]
    Controller --> Models["models/<br/>ORM 实体"]

    Service --> DAO["dao/<br/>数据访问与 UoW"]
    Service --> Core
    Service --> Models

    DAO --> DB["db/<br/>连接池、会话、锁原语"]
    DAO --> Models

    DB --> Core
    DB --> I18n["i18n/<br/>双语消息库"]
    Schemas --> Core
    Schemas --> I18n
```

### 允许的包级依赖矩阵

| 层级 | 允许引入的内部/框架包 | 职责与禁止事项 |
| :--- | :--- | :--- |
| `controller/` | `core`, `fastapi`, `models`, `schemas`, `service` | 负责路由声明、依赖注入与 `ApiResponse` 包装。**禁止**直接 import `db`、`dao`、`sqlalchemy`。 |
| `service/` | `core`, `dao`, `models` | 负责业务校验、跨步流程编排与外部 I/O 协调。**禁止** import `fastapi`、`starlette`、`sqlalchemy`、`db.session`。 |
| `dao/` | `db`, `models`, `sqlalchemy` | 负责数据库 CRUD、查询与行锁/咨询锁操作。**禁止**编排多步业务流程。 |
| `db/` | `core`, `i18n`, `sqlalchemy` | 负责引擎初始化、连接池、会话上下文、锁原语及数据库异常翻译。**禁止**依赖业务 `dao` 或 `service`。 |
| `models/` | `sqlalchemy` | 纯 ORM 表结构定义（`User`、`UserSession`、`VerificationCode`、`SystemSetting`）。 |
| `schemas/` | `core`, `i18n`, `pydantic` | 纯 Pydantic 契约定义。**禁止**构造 FastAPI `JSONResponse`（统一归属 `core/error_handlers.py`）。 |

---

## 3. 事务边界与慢 I/O 隔离

系统按操作特征明确区分事务策略，避免长事务占用数据库连接池：

1. **常规单步 CRUD**：注入 `DbSession`（`get_database_session`），单请求单事务自动提交或回滚。
2. **多阶段与慢操作流程**：注入 `UnitOfWorkDep`（`dao/uow.py`）。所有 CPU 密集计算（如 `scrypt` 密码哈希）与外部网络 I/O（如 SMTP 发信、GitHub OAuth 接口请求）均在**数据库连接释放后**执行：
   - **两阶段密码登录**：短读事务查询用户 → 释放连接 → 计算 `scrypt` 校验 → 开启短写事务创建会话并更新 `last_login_at`。
   - **邮箱验证码注册**：行锁校验验证码（`SELECT ... FOR UPDATE`）；若校验失败，先通过回滚释放行锁，再在独立短事务中递增失败次数，彻底避免 PostgreSQL 自死锁。
3. **只读鉴权隔离**：会话读取（`GET /api/v1/auth/me` 与 `CurrentUser` 守卫）使用 `uow.readonly()` 并显式调用 `detach()` 脱离会话；涉及写入的场景（如修改自身密码）必须在新写事务中按主键重新加载受管 ORM 对象。

### 数据库稳健性与演进策略

- **连接池参数**：默认启用 `pool_pre_ping=True`、`pool_size=10`、`max_overflow=20`、`pool_timeout=10s`、`pool_recycle=1800s`。
- **PostgreSQL 保护**：单连接默认注入 `lock_timeout=5000ms` 与 `statement_timeout=30000ms`；关键 SQLSTATE（`42P01`、`42703`、`23505`、`55P03`、`57014`）自动映射为双语 `AppError`。
- **事务级咨询锁**：`db/locking.py` 提供 `try_advisory_xact_lock(session, lock_key)`，供后续定时同步与采集任务防并发使用。
- **表结构演进**：早期演进阶段暂不引入 Alembic，直接维护 `backend/models/*.py`，本地通过 `vllm-dashboard init-db --reset` 重建开发库。

---

## 4. 请求生命周期与中间件

所有 HTTP 请求均经过纯 ASGI 实现的 `RequestContextMiddleware`（`backend/core/middleware.py`）：

1. 读取或生成 `X-Request-ID`，写入 `ContextVar` 与 `structlog.contextvars`。
2. 解析 `Accept-Language`（`zh-CN` / `en-US`）以驱动后端错误与提示文案本地化。
3. 对 `/api/v1/auth/*` 响应自动追加 `Cache-Control: no-store`。
4. 记录结构化 `http.request.completed` 日志（含 `method`、`path`、`status_code`、`duration_ms`、`user_id`）。
5. 兜底捕获未处理异常，返回脱敏后的 `500` 统一响应结构，不泄露堆栈或敏感字段。

---

## 5. 前端架构

- **核心框架**：Ant Design Pro 6（`@umijs/max` 4.7 + React 19 + Ant Design 6 `outlined` 变体 + ProComponents 3）。
- **零 Mock 约束**：`frontend/config/config.ts` 强制关闭 `mock: false`，开发态统一通过 `frontend/config/proxy.ts` 联调真实后端 `/api/v1/*`。
- **统一请求层**：接口统一封装于 `frontend/src/services/`，`frontend/src/requestErrorConfig.ts` 自动在写请求注入 `X-Dashboard-Request: 1`、透传 `Accept-Language`、校验 `code === 0` 并在 `401` 时跳转登录页。
- **动态权限收敛**：`frontend/src/access.ts` 直接展开后端下发的 `currentUser.permissions`，新增页面与按钮权限无需改动 `access.ts`。
- **字体与布局**：采用系统级中英文字体栈（`frontend/src/global.less`、`frontend/config/config.ts`），默认布局集中在 `frontend/config/defaultSettings.ts`。
- **模块化国际化**：语言包按 `frontend/src/locales/{common,modules}` 目录组织，`src/locales/index.ts` 自动扫描聚合；每个文件用独立 `locale` 对象声明所有语言并传给 `defineLocale`，多语言 key 一致性由 TypeScript 在编译期校验；入口通过 `import.meta.glob` 直接扫描目录与文件名完成模块注册，无需生成或手写配置文件，模块内可使用短 key 且互不冲突。语言状态与切换完全复用 Umi 原生 `useIntl` / `setLocale`，`frontend/src/utils/i18n` 仅负责模块注册、隔离合并与编译期校验。详见 [国际化使用指南](./i18n.md)。
