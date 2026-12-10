# AGENTS.zh-CN.md — 项目架构边界与 Agent 修改约束规范

[English (Authoritative)](./AGENTS.md) | **简体中文**

> **目的**：本规范用于向参与开发的 AI Coding Agent 与贡献者提前明确 **vLLM Ascend Dashboard** 的架构边界、受保护底座、UI 原则与交付门槛。在修改任何代码前**必须**先阅读并遵守本规范，避免新需求破坏既有项目结构、基础架构、安全机制与界面一致性。

---

## 1. 核心原则与高危操作红线

1. **务实与克制**
   - 保持实现直接、透明、可维护；禁止引入缺乏明确工程收益的抽象层、过度封装或过早优化。
   - **禁止未经明确讨论引入重量级基础设施或组件**（如 Docker、Redis、Celery、Alembic、动态数据库 RBAC 表等）。
2. **重大变更先对齐方案**
   - 涉及以下范围时，必须先给出简明方案与取舍说明，确认后再编码：
     - 新增业务模块、数据库表结构变更、核心认证与权限机制调整；
     - 新增 Python（`backend/requirements.txt`）或 npm（`frontend/package.json`）第三方依赖；
     - 大范围页面交互重构或全局主题/布局变更。
   - 明确的缺陷修复、局部文案/样式修正及已确认的细节可直接实施。
3. **破坏性与高危操作须经明确确认**
   - **严禁**未经用户明确同意执行 `vllm-dashboard init-db --reset`、`git push --force`、`git reset --hard` 或删表/清库操作。
   - **严禁**修改、打印、提交或泄露本地 `backend/.env` 中的密钥与连接信息。

---

## 2. 受保护的基础底座（在其上集成，禁止绕过或重写）

新业务模块必须在以下既有底座上扩展，不得另起炉灶、弱化或绕过：

| 子系统 | 唯一事实来源 / 核心文件 | 不可破坏的不变量 |
| :--- | :--- | :--- |
| **应用与路由装配** | `backend/main.py`、`backend/routes.json` | 所有路由分组前缀与 OpenAPI tag 必须注册在 `routes.json`。 |
| **RBAC 权限体系** | `backend/permissions.json`、`backend/core/permissions.py`、`frontend/src/access.ts` | `permissions.json` 为全站唯一权限来源；禁止在 `access.ts` 硬编码单页面权限判断。 |
| **认证、CSRF 与加密** | `backend/core/deps.py`、`core/crypto.py`、`core/middleware.py` | 保持 `HttpOnly` Session Cookie、`X-Dashboard-Request: 1` 校验、`/api/v1/auth/*` 的 `Cache-Control: no-store` 与密钥加密；生产代码禁止混入测试后门。 |
| **错误与响应契约** | `backend/core/exceptions.py`、`core/error_handlers.py`、`schemas/common.py` | 所有 JSON 接口统一返回 `ApiResponse[T]`，分页返回 `PageData[T]`，业务异常抛 `AppError` 子类。 |
| **数据库与事务层** | `backend/db/session.py`、`backend/db/locking.py`、`backend/dao/uow.py` | 保持连接池配置、PostgreSQL `lock_timeout`/`statement_timeout`、SQLSTATE 翻译及 UoW 慢 I/O 隔离机制。 |
| **前端请求与主题** | `frontend/src/requestErrorConfig.ts`、`config/config.ts`、`config/defaultSettings.ts`、`src/app.tsx` | 保持 `mock: false`、`outlined` 控件风格、系统级中英文字体栈，以及尊重 `SettingDrawer` 开关的布局逻辑。 |

---

## 3. 后端分层与事务红线

### 3.1 严格有向无环分层（DAG — 不可违反）

```text
controller  ──▶  core, fastapi, models, schemas, service
service     ──▶  core, dao, models
dao         ──▶  db, models, sqlalchemy
db          ──▶  core, i18n, sqlalchemy
models      ──▶  sqlalchemy
schemas     ──▶  core, i18n, pydantic
```

- `backend/controller/`：**禁止**直接 import `db`、`dao`、`sqlalchemy`；仅负责参数绑定、依赖注入、调用 `service` 与封装 `ApiResponse`。
- `backend/service/`：**禁止** import `fastapi`、`starlette`、`sqlalchemy`、`db.session`。
- `backend/dao/`：仅负责持久化查询与锁操作，不编排多阶段业务流程。
- `backend/db/`：仅提供引擎、连接池、会话上下文、锁原语与 SQLSTATE 映射；**禁止**依赖业务 `dao` 或 `service`。
- `backend/models/`：纯 SQLAlchemy 2.0 ORM 表定义，不含业务逻辑。
- `backend/schemas/`：纯 Pydantic 数据契约；**禁止**构造 FastAPI `JSONResponse`（统一归属 `core/error_handlers.py`）。

### 3.2 事务边界与慢 I/O 隔离

- 简单单步 CRUD 注入 `DbSession`（`get_database_session`）。
- 涉及多阶段事务或慢操作（`scrypt` 密码哈希、SMTP 发信、GitHub/外部 HTTP 请求）的流程必须使用 `UnitOfWork`（`backend/dao/uow.py`）：
  - **严禁**在持有数据库连接或行锁期间执行外部网络 I/O 或重 CPU 计算。
  - 只读鉴权与查询路径须使用 `uow.readonly()` 并显式 `detach()`；后续写操作须在新事务中按主键重新加载受管实体，禁止修改已脱离（detached）的 ORM 实例。
  - **严禁**在持有 `SELECT ... FOR UPDATE` 行锁的事务内部开启第二个写事务修改同一行（会导致 PostgreSQL 自死锁）。

### 3.3 API、安全、表结构与日志契约

- **CSRF 防护**：所有 `POST` / `PUT` / `PATCH` / `DELETE` 接口**必须**挂载 `dependencies=[Depends(verify_csrf_header)]`。
- **双语异常提示**：抛出 `AppError` 子类（`BadRequestError`、`AuthError`、`ForbiddenError`、`NotFoundError`、`ConflictError`、`ServiceUnavailableError`），并在 `backend/i18n/messages.py` **同时维护 `zh-CN` 与 `en-US` 文案**。
- **结构化日志**：统一通过 `from core.logging import get_logger` 输出关键字结构化字段；**严禁**在日志或错误响应中泄露明文密码、密钥、Session Token 或原始输入载荷。
- **表结构演进**：当前阶段不使用 Alembic；直接编辑 `backend/models/*.py`，并同步更新 `backend/dashboard_cli/main.py` 中的建表列表。
- **配置分层**：启动级基础设施配置放 `backend/.env`（并同步 `.env.example`）；业务与第三方运行时开关存 PostgreSQL `system_settings` 表（默认关闭，敏感字段走 `core/crypto.py` 加解密）。

---

### 3.4 业务层与数据层规范

- **业务异常优先**：在 Service 内校验并抛出 `AppError` 子类（`BadRequestError`、`NotFoundError` 等），使用 i18n 消息键；业务规则不能落到通用 500 兜底。
- **数据层无状态**：DAO 的纯数据操作方法使用 `@staticmethod` 并接收当前 `Session`；业务层通过 `UnitOfWork` 仓库门面调用，禁止自行开启会话。
- **业务编排拆分**：每个对外 Service 入口先校验，再拆分为小的私有方法（归一化 / 校验 / 落库），保持高内聚、低耦合。
- **通用逻辑复用**：跨业务的取值/默认值处理抽到静态工具类（如 `core/value_utils.py`），禁止重复实现。
- **注释规范**：每个 Service 类与公开方法必须有 docstring，说明业务意图，而不仅是代码动作。

---

## 4. 权限边界

- 在 `backend/permissions.json` 中以 `<模块>.<页面>:<动作>`（`:view` / `:write` / `:manage`）与角色表达式（`*`、`|`、`!`）声明权限码。
- 后端接口通过 `Depends(require_permissions("..."))` 拦截；前端路由在 `frontend/config/routes.ts` 配置 `access: '...'`，页面局部按钮/区域通过 `<Permission code="..." mode="hide|disable" />` 控制。

---

## 5. 前端、UI 与模板遗留隔离约束

### 5.1 极简文字原则（CRITICAL）

**界面应依靠布局层级与组件状态表达信息，文字能省则省。**

- **禁止**在非必填表单项标签后附加 `（可选）` / `(optional)` —— 缺少红色必填 `*` 本身即代表可选。
- **禁止**添加多余的说明性段落、横幅、帮助长句或与面包屑重复的标题：
  - 页面统一使用 `<PageContainer title={false}>`；
  - `ProTable` 不写与页面或面包屑重复的 `headerTitle`。
- **禁止**使用冗长的解释型 `placeholder`，保持极短词组或直接留空。
- 保持按钮与标签文案克制精炼（如「新建」而非「新建用户」，角色标签直接写「管理员 / 维护者 / 普通用户」而不附带括号英文码）。

### 5.2 强制中英文双语国际化

- **严禁**在前端 TSX/TS 中硬编码中文或英文业务文案。
- 所有可见文案必须通过 `useIntl()` / `getIntl()` 读取，并在以下文件中**成对维护**：
  - `frontend/src/locales/{common,modules}/**.ts`（中英文同文件维护）
  - `frontend/src/locales/catalog.ts`（显式 import 并合并所有语言文件，含菜单文案）
  - `frontend/src/locales/{zh-CN,en-US}.ts`（Umi 合并适配层）

### 5.3 布局一致性与模块组织规范

- **既有布局模式**：管理/数据列表页统一采用全宽 `ProTable`；配置页采用全宽 `ProCard` Tabs + 简洁水平表单 + 左对齐底部操作栏；行内状态/角色切换保持 `<Tag>` + `<Dropdown>` 克制风格。
- **统一请求层**：所有接口封装在 `frontend/src/services/*.ts`，通过 `@umijs/max` 的 `request` 发起（自动注入 `X-Dashboard-Request: 1`、`Accept-Language` 并处理 401 跳转）。
- **主题与设置**：`frontend/src/app.tsx` 必须尊重 `initialState.settings`，不得硬编码覆盖 `SettingDrawer` 开关（如 `footerRender`）。
- **设置类表单**：遵循 `docs/zh-CN/ui-style.md`——响应式 `Row`/`Col` 栅格、区块标题、表单项 16px 间距、总开关关闭时禁用依赖字段、主按钮左对齐；禁止单列全宽堆叠输入。
- **模块独立目录与零 Mock**：每个新业务模块一律在 `frontend/src/pages/<模块名>/` 下独立建目录，**严禁**重新引入 `mock/` 目录或 `_mock.ts` 假数据文件。

---

## 6. 新增业务模块的标准落地路径

新增任何业务模块请按以下固定顺序落地，确保结构一致、不漏环节：

1. **后端**：`models/<module>.py`（同步更新 `dashboard_cli/main.py` 建表列表）→ `dao/<module>_dao.py`（若需多步/慢 I/O 则接入 `dao/uow.py`）→ `service/<module>_service.py` → `schemas/<module>.py` → `controller/<module>_controller.py` → 在 `routes.json` 与 `main.py` 注册路由 → 在 `permissions.json` 声明权限码 → 在 `i18n/messages.py` 补充双语消息 → 在 `backend/tests/` 补充测试。
2. **前端**：`src/services/<module>.ts` → 在 `src/locales/modules/<module>/` 下用 `defineLocale(prefix, {...})` 声明文案，并在 `src/locales/catalog.ts` 中 import 注册 → 在 `config/routes.ts` 配置路由与 `access` → 在 `src/pages/<module>/` 编写页面（使用 `useT(prefix)` 与 `<Permission />`）。
3. **文档**：按第 7 节同步更新中英文专题文档。

---

## 7. 文档双语同步红线

保持文档与代码完全一致，且 `docs/en/` 与 `docs/zh-CN/` **严格 1:1 成对维护**：

- API 接口或响应契约变更 → 同步更新 `docs/en/api.md` 与 `docs/zh-CN/api.md`。
- 架构、模块分层或表结构变更 → 同步更新 `docs/en/architecture.md` 与 `docs/zh-CN/architecture.md`。
- 环境变量、CLI 命令或运行时配置变更 → 同步更新 `backend/.env.example`、`docs/en/configuration.md` 与 `docs/zh-CN/configuration.md`。
- 权限模型或角色变更 → 同步更新 `docs/en/permissions.md` 与 `docs/zh-CN/permissions.md`。
- 本约束文档变更 → 同步更新 `AGENTS.md` 与 `AGENTS.zh-CN.md`。
- 禁止只改单语文档，禁止出现失效相对链接。

---

## 8. 交付前必检清单与 Git 规范

- **修改后端后**：
  1. 确认无违反 3.1 节分层依赖（DAG 零违规）且 FastAPI OpenAPI 路由装配正常；
  2. 补充或更新 `backend/tests/` 测试并运行验证：
     ```powershell
     cd backend
     .\.venv\Scripts\python.exe -m unittest discover -s tests -v
     ```
- **修改前端后**：
  1. 执行 `cd frontend && npm run tsc`，确保 **0 报错**；
  2. 运行 `npm run tsc`（由 `defineLocale` 在编译期校验 key 一致），确认无硬编码文案，符合极简文字原则。
- **修改文档后**：校验所有 Markdown 相对路径链接均指向有效文件。
- **Git 规范**：严禁提交 `.env`、`*.log`、`.idea/`、`.vscode/`、`__pycache__/`、`.venv/`、`node_modules/`、`dist/`；提交前检查 `git status` 与 `git diff --cached`，遵循 Conventional Commits（`feat(...)`、`fix(...)`、`docs:`、`chore:`）。
