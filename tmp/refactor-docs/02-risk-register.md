# 02 · 设计缺陷与迁移隐患登记

> 本文件不是“原版批斗会”，而是迁移施工图：**每个已知缺陷都必须在新实现里被显式规避，并在 PR 中引用编号。**
>
> 状态：`待处理` / `规避中` / `已规避` / `接受风险`。每次 Phase 验收时更新。

## 0. 风险总览

| 类别 | 编号前缀 | 核心问题 | 最高危模块 |
| :--- | :--- | :--- | :--- |
| 架构耦合 | `R-ARCH` | 单体多角色混部、业务包互相穿透 | 全部 |
| 数据库 | `R-DB` | MySQL 方言、启动建表、无迁移版本 | 全部 |
| 事务与并发 | `R-TX` | 长事务、事务内网络 I/O、多进程重复调度 | CI/Daily/Actions/资源 |
| 认证与安全 | `R-AUTH` | JWT localStorage、黑名单吞异常、密钥复用 | 认证/系统设置 |
| 权限 | `R-PERM` | role 硬编码、前后端不一致 | 全部 |
| API 契约 | `R-API` | 响应形态不一、错误泄露、无分页规范 | 全部 |
| 前端 | `R-FE` | 巨型组件、硬编码文案、状态管理混乱 | 贡献者/系统配置/模型 |
| 数据口径 | `R-DATA` | 时区、去重、增量、版本解析 | CI/Daily/上游测试 |
| 外部依赖 | `R-EXT` | GitHub 限流、LLM 费用/超时、K8s | 全采集类 |
| 部署运维 | `R-OPS` | 多进程、本地文件、无健康检查 | 全部 |
| 测试 | `R-TEST` | 旧测试绑定旧结构、覆盖缺口 | 全部 |

```mermaid
flowchart LR
    A["原版缺陷"] --> B{"迁移时处理方式"}
    B -->|架构类| C["新骨架天然规避<br/>禁止回退"]
    B -->|业务类| D["重写实现<br/>保留口径"]
    B -->|数据类| E["迁移脚本 + 对账"]
    B -->|高风险功能| F["延后 / 下线"]
    C --> G["PR 引用编号 + 验收证据"]
    D --> G
    E --> G
    F --> G
```

---

## 1. 架构耦合（R-ARCH）

### R-ARCH-01 单体进程承担 API / Collector / Scheduler / Agent
- **原版证据**：`backend/api/main.py` 启动时执行建表、LLM 预热、僵尸分析清理；`backend/collector/`、`backend/scheduler/` 与 API 共用 `infrastructure/db/base.py` 的全局 engine。
- **影响**：任意角色扩容会放大数据库连接；API 重启可能中断采集；多副本下定时任务重复执行。
- **迁移对策**：目标架构把“查询面”和“任务面”分离。API 只处理请求；采集/调度以独立进程 + PostgreSQL advisory lock 运行；共享代码下沉到 `core`/`db`/适配层，不共享进程状态。
- **验收**：架构图与进程清单评审通过；API 启动不做任何业务副作用（除连接池初始化）。

### R-ARCH-02 业务包横向互相 import
- **原版证据**：`daily_pipeline/` 直接 import `failure_analysis/`、`infrastructure/`、`agent/`；`contributor_board/` 依赖 `tooling/` 与 LLM 客户端。
- **影响**：无法独立测试/替换；循环依赖；迁移时出现“搬一个模块带出十个”的雪球。
- **迁移对策**：严格 DAG；跨模块协作只能通过 `service` 暴露的接口或 `core` 公共能力；禁止 `service` 之间形成环（必要时抽 shared service 到 `core` 或独立模块）。
- **验收**：`grep` 检查 controller 不 import dao/db/sqlalchemy；service 不 import fastapi/sqlalchemy；CI 增加导入检查。

### R-ARCH-03 “基础设施”目录成为第二业务层
- **原版证据**：`infrastructure/persistence/` 同时放 repository、read model、业务查询；`infrastructure/clients/` 混入业务编排。
- **影响**：边界失真，迁移时误把业务逻辑当前提。
- **迁移对策**：`db/` 只做引擎/会话/锁/SQLSTATE；`dao/` 只做查询与锁；外部客户端放 `core/clients`（或 `infrastructure` 适配层）且**无业务状态**；业务编排全部在 `service`。
- **验收**：DAO 无多阶段流程；client 不含业务规则。

---

## 2. 数据库（R-DB）

### R-DB-01 MySQL 方言与类型耦合
- **原版证据**：`infrastructure/db/base.py` 为 MySQL 连接池与 `SET time_zone`；`infrastructure/persistence/models/__init__.py` import `sqlalchemy.dialects.mysql`；`mysql_lock.py`。
- **影响**：直接复制模型会编译失败或语义漂移（`JSON`、`Enum`、`TINYINT`、`ON UPDATE CURRENT_TIMESTAMP`）。
- **迁移对策**：模型全部重写为 SQLAlchemy 2.0 通用类型 + PostgreSQL 约束；MySQL 专属能力（`ON DUPLICATE KEY`、`GET_LOCK`）改为 `ON CONFLICT`、advisory lock。
- **验收**：`init-db` 在 PostgreSQL 空库成功；`grep -r "dialects.mysql" backend/` 为空。

### R-DB-02 启动时自动建表 + 内联 ALTER
- **原版证据**：`api/main.py` 的 `init_db()`、`_migrate_nightly_test_cases_columns()` 等大量 `ALTER TABLE`；`AUTO_MIGRATE` 默认开发环境开启。
- **影响**：生产不可控、不可审计；多副本并发 DDL；失败后状态不一致。
- **迁移对策**：遵循 AGENTS——无 Alembic，表定义只在 `models/*.py`，通过 `vllm-dashboard init-db` 显式执行；**禁止在应用启动路径执行 DDL**。
- **验收**：应用启动日志无 DDL；CLI 建表清单与 `models` 1:1；`--reset` 需人工确认。

### R-DB-03 冷启动初始化与后续 Schema 升级缺少版本治理
- **原版证据**：`database/migrations/` 与启动内联迁移并存，版本不可追踪；旧库为 MySQL。
- **影响**：新看板使用全新 PostgreSQL 和独立用户账号，**不迁移旧库历史数据**；风险集中在空库初始化是否可重复、后续表结构升级是否可审计、备份/恢复是否可演练。
- **迁移对策**：
  1. 空库只通过 `vllm-dashboard init-db` 初始化，建表清单与 `models/*.py` 1:1；
  2. 后续 schema 变更使用版本化 SQL 脚本 + `schema_version` 账本，由 CLI 显式执行，禁止启动期 DDL；不引入 Alembic；
  3. 每次变更提供前向脚本与回滚说明；上线前备份，定期做恢复演练；
  4. 不编写“旧表 → 新表”迁移，不做历史数据对账；用代表性业务用例验证新库行为。
- **验收**：
  - 空库执行 `init-db` 成功，重复执行幂等；
  - 在 N-1 版本库副本上执行升级脚本成功，`schema_version` 记录正确；
  - 从备份恢复后，代表性业务用例通过；
  - 应用启动日志无 DDL。

### R-DB-04 缺索引与全表扫描
- **原版证据**：多页面按 `report_date`、`workflow_name`、`created_at` 过滤，模型索引不完整；部分接口一次拉全量再前端过滤。
- **影响**：数据量增长后列表/聚合超时（`statement_timeout=30s`）。
- **迁移对策**：按查询模式设计复合索引；列表强制分页；聚合走受限时间窗；慢查询纳入验收。
- **验收**：核心列表在 10 万行级数据集下 P95 < 500ms（本地基线）。

---

## 3. 事务与并发（R-TX）

### R-TX-01 事务内执行外部 I/O
- **原版证据**：大量 `async with db` 内直接 `await github_client...`、`await llm...`、`await send_email...`（如 `system_config.py` 的 sync 触发、`daily_pipeline` 处理链）。
- **影响**：连接被网络等待占满；锁持有时间不可控；超时导致连锁失败。
- **迁移对策**：强制两段式——短读事务取数 → 释放连接 → 外部 I/O → 短写事务落库；或先落“任务记录”再异步执行。UoW 提供 `readonly()` 与显式 `detach()`。
- **验收**：代码走查无“事务内 await 外部 HTTP”；慢操作有超时与重试上限。

### R-TX-02 读写事务嵌套 / 自死锁
- **原版证据**：验证码、同步配置等路径在 `SELECT ... FOR UPDATE` 外层事务中再次开写事务；MySQL 与 PG 行为不同。
- **影响**：PostgreSQL 下直接自死锁或锁等待超时。
- **迁移对策**：锁内只做校验；失败先回滚释放锁，再开新事务记录失败；禁止在持锁事务内开启第二个写事务。
- **验收**：并发测试（同验证码并发提交）无死锁，失败路径可重试。

### R-TX-03 多副本重复调度
- **原版证据**：APScheduler 随 API/Collector 进程启动，任务无全局唯一锁；`scheduler_heartbeat` 仅记录未仲裁。
- **影响**：重复采集、重复通知、重复触发工作流。
- **迁移对策**：调度器单实例部署 + 数据库 advisory lock 双保险；任务表加幂等键（`task_key + scheduled_at` 唯一）。
- **验收**：启动两个调度实例，同一时刻仅一个执行；重复触发被唯一约束拒绝。

### R-TX-04 后台任务与请求生命周期绑定
- **原版证据**：FastAPI `BackgroundTasks`、进程内 `task_manager` 执行长任务。
- **影响**：请求结束/进程重启任务丢失；无进度恢复。
- **迁移对策**：任务持久化到表（状态机 `pending/running/succeeded/failed`），worker 轮询领取；记录心跳与超时回收。调度配置需记录版本与 `next_run_at`，执行历史记录本次使用的配置版本。
- **验收**：重启 worker 后任务可续跑或明确失败；前端能看到真实状态。
- **端到端验收示例**：管理员在管理页把 CI 同步间隔从 30 分钟改为 10 分钟；页面立即显示新的“下次运行时间”，任务表记录配置版本与生效时间；在调度执行历史中可查到变更后首次运行的时间与结果。配置变更、调度触发、执行历史三处时间线必须相互印证。

---

## 4. 认证与安全（R-AUTH）

### R-AUTH-01 JWT 存 localStorage
- **原版证据**：`frontend/src/App.tsx`、`services/api.ts` 使用 `localStorage.getItem('access_token')`；`api/deps.py` 用 `HTTPBearer`。
- **影响**：XSS 可直接窃取长期令牌；无法服务端即时失效。
- **迁移对策**：新架构使用 `HttpOnly` + `SameSite` Session Cookie；前端不再持有令牌；所有写请求带 `X-Dashboard-Request: 1`；`/api/v1/auth/*` 强制 `no-store`。
- **验收**：浏览器无法通过 JS 读取会话；CSRF 缺失时写请求 403。

### R-AUTH-02 Token 黑名单查询吞异常
- **原版证据**：`api/deps.py` 中黑名单检查 `except Exception: logger.warning(...跳过)`。
- **影响**：数据库抖动时被撤销令牌仍可用（fail-open）。
- **迁移对策**：会话校验失败一律拒绝（fail-closed）；数据库异常返回 503 而非放行。
- **验收**：模拟 DB 异常，受保护接口返回 503/401，不返回业务数据。

### R-AUTH-03 密钥复用与回退
- **原版证据**：`infrastructure/core/security.py` 中 `KUBECONFIG_ENCRYPTION_KEY or JWT_SECRET` 作为加密密钥。
- **影响**：一个密钥泄露影响多个安全域；轮换困难。
- **迁移对策**：使用 `core/crypto.py` 独立 `SECRET_ENCRYPTION_KEY`；缺失时启动失败而非回退；密钥不出现在日志/响应。
- **验收**：`.env` 缺失加密密钥时启动报错；日志扫描无明文密钥。

### R-AUTH-04 公开分享链接缺少约束
- **原版证据**：`/share/:token`、`/share/contributor/:token` 免登录。
- **影响**：token 泄露即全量数据泄露；无过期/撤销。
- **迁移对策**：分享 token 独立表：哈希存储、过期时间、可撤销、最小字段集、访问审计；默认关闭。
- **验收**：过期/撤销 token 返回 404；分享响应不含内部 ID/敏感字段。

### R-AUTH-05 明文/弱哈希与敏感日志
- **原版证据**：`passlib[bcrypt]` 与自定义加密并存；部分日志打印配置。
- **影响**：口令策略不一致；隐私泄露。
- **迁移对策**：统一 `core/crypto.py` 的 scrypt/加密；日志只记录 `*_configured` 布尔与掩码；禁止记录请求体中的密码/token。
- **验收**：日志审计通过；错误响应不含堆栈与数据库细节。

---

## 5. 权限（R-PERM）

### R-PERM-01 role 字符串硬编码
- **原版证据**：`api/deps.py` 的 `admin/super_admin` 判断；`App.tsx` 的 `AdminRoute`/`SuperAdminRoute`；`Layout.tsx` 按 role 改菜单。
- **影响**：新增角色/细粒度权限必须改多处；前后端易不一致。
- **迁移对策**：权限码写入 `permissions.json`；后端 `require_permissions()`；前端路由 `access` + `<Permission />`；`access.ts` 只做动态展开，不写页面逻辑。
- **验收**：同一权限码在后端、路由、组件三处一致；新增角色无需改 `access.ts`。

### R-PERM-02 页面可见 ≠ 接口可用
- **原版证据**：部分管理接口只校验登录，不校验管理员；部分页面隐藏但接口可直调。
- **影响**：越权访问。
- **迁移对策**：以后端为准，每个写接口必须显式权限依赖；前端隐藏仅用于体验。
- **验收**：用普通用户 token 直调管理接口返回 403；权限矩阵测试覆盖。

### R-PERM-03 开发模式后门
- **原版证据**：`App.tsx` 中 `import.meta.env.DEV` 才挂载日志中心；部分调试入口依赖环境变量。
- **影响**：构建配置错误时泄露内部能力。
- **迁移对策**：生产代码零测试后门；调试能力只存在于本地脚本/运维工具，不进入路由。
- **验收**：生产构建路由表不含调试入口。

---

## 6. API 契约（R-API）

### R-API-01 响应形态不统一
- **原版证据**：`HTTPException`、裸 `dict`、Pydantic model、文件流混用；前端 `api.ts` 需要多分支兼容。
- **影响**：前端错误处理碎片化；新增模块重复造轮子。
- **迁移对策**：全部 JSON 接口返回 `ApiResponse[T]`；分页统一 `PageData[T]`；文件下载单独定义并文档化。
- **验收**：OpenAPI 中所有 JSON 响应 envelope 一致；前端无 `if (res.success || res.code === 0)` 兼容分支。

### R-API-02 错误码与文案不可本地化
- **原版证据**：大量中文 `detail` 直接返回；前端直接展示后端字符串。
- **影响**：无法切换语言；文案散落。
- **迁移对策**：`AppError` 子类 + i18n key；响应返回稳定 `code`，前端按 key 本地化；中英文键必须成对。
- **验收**：切换 `Accept-Language` 返回对应语言；缺失 key 在测试中失败。

### R-API-03 分页/排序/筛选语义不一致
- **原版证据**：有的接口 `page/page_size`，有的 `limit/offset`，有的返回全量；排序字段大小写不一。
- **影响**：前端重复适配；大数据量性能问题。
- **迁移对策**：统一 `page`（1 起）、`page_size`（上限 100）、`sort_by`、`order`；返回 `PageData{items,total,page,page_size}`；筛选参数进 schema。
- **验收**：所有列表接口契约测试通过；超上限自动裁剪并返回元信息。

### R-API-04 接口无版本/无契约生成
- **原版证据**：前端 `types/` 手写，字段与后端漂移；无 OpenAPI 使用。
- **影响**：联调靠猜，回归靠人。
- **迁移对策**：所有接口标注 `response_model`；前端 service 类型与 schema 对齐；CI 导出 OpenAPI 做快照 diff。
- **验收**：OpenAPI 装配无 warning；契约变更在 PR 中可见。

---

## 7. 前端（R-FE）

### R-FE-01 巨型单文件组件
- **原版证据**：`ContributorBoard.tsx` 4,482 行、`SystemConfig.tsx` 3,098 行、`ModelBoardConfig.tsx` 2,544 行、`ImageBuildMonitor.tsx` 1,815 行。
- **影响**：无法测试、无法并行开发、迁移时容易漏逻辑。
- **迁移对策**：按“页面容器 + 业务区块 + 纯展示组件 + hooks + 类型”拆分；单文件建议 ≤ 300 行，超 500 行必须说明理由。
- **验收**：新模块无 >500 行文件；核心区块有组件测试。

### R-FE-02 中文硬编码
- **原版证据**：`App.tsx`、`Layout.tsx`、各页面大量中文字面量。
- **影响**：无法国际化；文案改动需改代码。
- **迁移对策**：所有用户可见文案走 `useT(prefix)`；`defineLocale` 同文件维护双语；`npm run tsc` 校验 key 对齐。
- **验收**：`grep` 页面无中文字面量（注释除外）；切换语言完整生效。

### R-FE-03 状态管理混用
- **原版证据**：React Query + axios + 手写 `useState` + localStorage 并存；同一数据多处缓存不同步。
- **影响**：重复请求、脏数据、刷新不一致。
- **迁移对策**：服务端状态统一由 Umi `request` + 页面级数据流管理；写后显式刷新；禁止在组件里直接拼 URL/带 token。
- **验收**：无组件直接调用 `fetch/axios`；请求均经 `services/*.ts`。

### R-FE-04 前端权限硬编码
- **原版证据**：`SuperAdminRoute`、`AdminRoute`、菜单按 role 拼接。
- **影响**：与后端权限模型脱节。
- **迁移对策**：路由 `access: '<permission>'`；按钮/区块用 `<Permission code mode>`；菜单由路由表 + 权限自动生成。
- **验收**：删除/新增权限只改 `permissions.json` 与路由声明。

### R-FE-05 样式体系失控
- **原版证据**：`Dashboard.css` 920 行、`LandingTransition.css` 849 行，页面各自覆盖 antd。
- **影响**：主题切换失效；视觉不一致。
- **迁移对策**：使用设计 token 与 `global.less` 原语；页面样式优先布局，不覆盖 antd 内部类；尊重 `SettingDrawer`。
- **验收**：无 `!important` 覆盖主题；暗色/紧凑模式可用。

### R-FE-06 图表库重复
- **原版证据**：`recharts` 与 `echarts` 同时存在，部分页面各用一套。
- **影响**：包体大、交互不一致。
- **迁移对策**：默认统一一种（建议 ECharts，复杂看板能力更全）；确需另一种时在 ADR 记录。
- **验收**：依赖清单只保留批准项；同类图表实现一致。

---

## 8. 数据口径（R-DATA）

### R-DATA-01 时区混用
- **原版证据**：MySQL 连接设 UTC，但部分报表按本地日期聚合；前端展示未统一。
- **影响**：跨日数据错位、日报日期偏差。
- **迁移对策**：数据库存 UTC；API 明确返回 ISO8601 带时区；业务日期（`report_date`）单独定义为 `DATE` 并按配置时区换算；文档写清。
- **验收**：跨时区测试用例通过；日报边界与 CI 调度时区一致。

### R-DATA-02 采集去重/增量不可靠
- **原版证据**：`collector/ci.py`、`daily_pipeline` 多处理链依赖 `updated_at`、run id 去重；重跑可能重复插入。
- **影响**：统计虚高、重复通知。
- **迁移对策**：为每个数据源定义稳定业务键 + 唯一约束；写入用 upsert；采集批次记录 `cursor/etag/last_run_at`。
- **验收**：同一批次重复采集两次，行数不变；乱序/缺失数据有告警。

### R-DATA-03 版本/分支解析分散
- **原版证据**：`daily_pipeline/version_resolution.py`、`code_resolution.py`、`upstream_test` 各自解析版本与 commit。
- **影响**：同一版本在不同页面口径不同。
- **迁移对策**：抽公共 `core/versioning`（或独立 service）统一解析规则与缓存；页面只消费标准化结果。
- **验收**：同一输入在各模块得到一致版本映射。

### R-DATA-04 大字段/报告文件存本地
- **原版证据**：`infrastructure/storage/*` 写入本地文件系统；报告 HTML/PDF 存盘。
- **影响**：多副本不一致；容器重建丢失；备份遗漏。
- **迁移对策**：小数据入库；大文件用明确的存储适配层（本地目录需挂载持久卷，或对象存储，需 ADR）；记录元数据与生命周期。
- **验收**：重启/换副本后文件可访问；保留策略生效。

### R-DATA-05 数据保留与清理
- **原版证据**：`infrastructure/storage/data_retention.py` 零散清理，无统一策略。
- **影响**：表膨胀、查询变慢。
- **迁移对策**：每张高频表定义保留窗口与归档方式；清理任务纳入调度并审计。
- **验收**：超过保留期的数据按策略处理；清理可观测。

---

## 9. 外部依赖（R-EXT）

### R-EXT-01 GitHub API 限流与缓存失效
- **原版证据**：`infrastructure/clients/github_cache.py`、`github_http.py`、`rate_limiter.py` 多套缓存；不同模块各自请求。
- **影响**：配额耗尽导致整站数据停更。
- **迁移对策**：统一 GitHub Client：统一 token 池、ETag/条件请求、分级 TTL、限流退避、审计；业务模块只调用 client。
- **验收**：模拟 403 限流时返回降级数据与明确状态；无模块绕过 client。
- **端到端验收示例**：管理员在 GitHub 集成页看到剩余配额、限流/失败次数与重置时间；从失败记录可下钻到触发该请求的任务（`task_id`/`request_id`）及重试结果。

### R-EXT-02 LLM 调用费用/超时/失败不可控
- **原版证据**：`infrastructure/clients/llm_client.py`、`litellm`、`anthropic`、`openai` 并存；`smolagents` Agent 链。
- **影响**：费用不可预测；长任务阻塞；失败无降级。
- **迁移对策**：LLM 能力统一网关：超时、重试、最大 token、预算上限、并发闸门、结果缓存；AI 功能默认关闭，由 `system_settings` 开关控制。网关与 AI 业务功能分离，网关配置/用量属于 P1.5。
- **验收**：超预算/超时快速失败并记录；关闭开关后相关入口不可用。
- **端到端验收示例**：管理员在 LLM 网关页查看用量/费用、预算上限与拒绝记录；任一失败调用可通过 `request_id`/`task_id` 追踪到发起任务、使用的模型与最终状态。

### R-EXT-03 SMTP 阻塞与通知风暴
- **原版证据**：`aiosmtplib` 在请求/任务链中直接发送；无去重。
- **影响**：请求超时；重复邮件。
- **迁移对策**：邮件入队（任务表）+ 去重键 + 退避；调用在事务外；提供测试连接但限频。
- **验收**：SMTP 不可达时请求不超时；同一事件只发一次。

### R-EXT-04 K8s/NPU 采集权限与超时
- **原版证据**：`kubernetes_client.py`、`npu_queue/`、`collector/npu_job_facts.py`。
- **影响**：集群不可达拖垮采集；权限过大。
- **迁移对策**：只读 ServiceAccount；短超时；采集失败保留上次快照并标记 stale；资源指标与业务库隔离。
- **验收**：集群断连时页面显示“数据过期”而非 500。

### R-EXT-05 Webhook / 触发类操作无幂等
- **原版证据**：`workflow_actions`、`image_build/trigger.py` 触发 GitHub workflow。
- **影响**：重试导致重复构建/发布。
- **迁移对策**：客户端生成幂等键，服务端唯一约束 + 触发记录；超时后先查询再重试。
- **验收**：重复点击只产生一次外部触发。

### R-EXT-06 共享能力缺少管理面
- **原版证据**：调度器、GitHub、LLM、通知的配置散落在 `system_settings` 与代码默认值中，运行状态只能看日志。
- **影响**：管理员无法确认配置是否生效、下次何时运行、配额还剩多少、失败发生在哪个任务。
- **迁移对策**：P1.5 的每个共享能力同时交付管理页（配置、状态、历史、回执），见 `00-overview.md` §5.1 与 `01-module-inventory.md` §2.1；配置变更写审计，运行记录带 `task_id`。
- **验收**：调度、GitHub、LLM、通知四条链路均能完成 R-TX-04 / R-EXT-01 / R-EXT-02 的端到端演示。

---

## 10. 部署运维（R-OPS）

### R-OPS-01 多角色部署边界不清
- **原版证据**：Dockerfile 位于 `api/`，collector/scheduler 复用同一镜像不同入口。
- **影响**：资源配额、扩缩容、故障隔离困难。
- **迁移对策**：明确三个入口：`api`、`worker`（采集/任务）、`scheduler`；共享镜像不同 command；文档写清依赖与健康检查。
- **验收**：部署清单可独立启停；单角色故障不影响其他角色。

### R-OPS-02 无健康检查/就绪探针
- **原版证据**：缺少统一 `/healthz`、`/readyz` 契约。
- **影响**：滚动发布把流量打到未就绪实例。
- **迁移对策**：`/healthz`（进程存活）与 `/readyz`（DB/必要依赖）分离；不泄露内部细节。
- **验收**：DB 断开时 readyz 失败、healthz 正常。

### R-OPS-03 配置来源混乱
- **原版证据**：`.env`、DB `system_settings`、硬编码默认值、环境变量混用。
- **影响**：同一配置多处覆盖，排障困难。
- **迁移对策**：启动基础设施配置只放 `.env`；运行时开关/第三方配置放 `system_settings`（默认关闭、加密）；优先级文档化。
- **验收**：配置项在文档有唯一归属；修改无需重启的项明确标注。

### R-OPS-04 日志不可检索/敏感信息
- **原版证据**：`logging.basicConfig` + 文件日志 + DB 日志混用；部分日志含请求细节。
- **影响**：排障靠 grep 容器；合规风险。
- **迁移对策**：统一 `core/logging` 结构化日志 + `request_id`；敏感字段脱敏；日志输出到 stdout 由平台收集。
- **验收**：一次请求可凭 `request_id` 串联；日志样本无敏感值。

---

## 11. 测试（R-TEST）

### R-TEST-01 旧测试绑定旧结构
- **原版证据**：`tests/unit/` 127 个测试直接 import `infrastructure.*`、`api.*`，大量 mock 全局 engine。
- **影响**：不能直接复用；删除会丢失业务断言。
- **迁移对策**：按模块提取“业务断言清单”，在新分层下重写；旧测试仅作行为参考，不进入新仓库。
- **验收**：每个迁移模块至少覆盖：正常、边界、权限、错误码、幂等。

### R-TEST-02 前端测试覆盖集中在工具函数
- **原版证据**：`*.test.ts` 多为纯函数（如 `dailyCaseFilters`、`collectionResultRows`），页面交互测试少。
- **影响**：重构页面回归依赖手工。
- **迁移对策**：纯逻辑抽 hooks/utils 并单测；关键页面加组件测试（表单校验、权限禁用、空态/错误态）。
- **验收**：核心页面至少 1 个交互测试；`vitest` 在 CI 执行。

### R-TEST-03 无契约/架构回归测试
- **原版证据**：无 DAG、OpenAPI、权限矩阵自动检查。
- **影响**：重构后逐渐腐化。
- **迁移对策**：增加：导入方向检查、OpenAPI 装配测试、权限矩阵测试、i18n key 对齐（`tsc` 已覆盖）。
- **验收**：门禁失败即阻断合并。

---

## 12. 风险处理优先级（Top 10）

| 排名 | 编号 | 理由 | 必须完成时点 |
| :--- | :--- | :--- | :--- |
| 1 | R-TX-01 | 直接决定系统稳定性 | 任何业务模块迁移前 |
| 2 | R-AUTH-01/02 | 安全底线 | P1 收尾 |
| 3 | R-DB-01/02 | 决定能否启动 | P1 收尾 |
| 4 | R-PERM-01/02 | 越权风险 | 每个模块 PR |
| 5 | R-TX-03 | 数据重复/风暴 | P3 自动化前 |
| 6 | R-API-01/03 | 前端返工根源 | P2 前 |
| 7 | R-EXT-01 | GitHub 配额是硬约束 | P2 前 |
| 8 | R-FE-01/02 | 决定前端可维护性 | 每个页面 PR |
| 9 | R-DATA-01/02 | 口径错误比崩溃更隐蔽 | P2 起持续 |
| 10 | R-OPS-01/02 | 上线与回滚保障 | Phase 5 前 |
