# 00 · 重构总览

## 1. 背景

原版 vLLM Ascend 社区看板是在快速迭代中长出来的单体系统：

- 后端 `backend/` 下同时存在 `api`、`collector`、`scheduler`、`agent`、`infrastructure` 以及 20+ 个业务包，接口层直接操作 ORM、内联 SQL、启动时建表与 ALTER，业务边界模糊。
- 前端是 Vite + React Router + React Query + Ant Design 5 的自组装应用，多个页面单文件达到 1,000–4,500 行，中文文案硬编码，权限靠 `role` 字符串判断。
- 数据面依赖 MySQL、GitHub API、Kubernetes、LLM、SMTP、本地文件存储，采集/调度/展示混在同一进程模型里。

重构基线 `refactor/dashboard-start` 已经搭好一套更克制、可验证的骨架：

- 后端严格 DAG：`controller → service → dao → db`，统一 `ApiResponse[T]`、`AppError`、`UnitOfWork`、PostgreSQL 连接治理。
- 前端 Umi Max + Ant Design Pro 6 + Ant Design 6，`mock: false`，统一 `request`、`defineLocale` 模块化 i18n、`permissions.json` 驱动的动态权限。
- 工程门禁：`npm run tsc`、后端 `unittest discover`、AGENTS 架构约束。

**重构不是“把旧代码搬过来”，而是“保留业务口径，用新骨架重写实现”。**

## 2. 目标与非目标

### 2.1 目标

1. **架构收敛**：所有新模块遵守 DAG 分层、UoW 事务边界、统一错误/响应、声明式权限、模块化 i18n。
2. **缺陷不继承**：原版已知设计缺陷（见 `02-risk-register.md`）在迁移中修正，不允许“先照搬后治理”。
3. **可交付**：每个 Phase 有独立可运行的增量，可随时演示、回归、回滚。

### 2.2 非目标

- 不在重构期引入 Alembic、Redis、Celery、消息队列等未批准基础设施。
- 不追求一次性重写全部模块；AI/Agent 类能力允许延后甚至下线。
- 不保证旧 API 路径、旧 JWT、旧 localStorage 数据兼容（切换策略在重构收尾阶段单独制定）。
- 不做与业务无关的视觉大改；UI 统一遵循现有设计系统与 Minimalist UI 规则。

## 3. 重构原则

| 原则 | 落地要求 |
| :--- | :--- |
| 业务优先 | 先确认“这个页面/接口解决什么问题”，再决定是否迁移，禁止按文件机械搬运 |
| 薄控制器 | controller 只做参数绑定、依赖注入、service 调用、`ApiResponse` 包装 |
| 事务短小 | 外部 I/O（GitHub/LLM/SMTP/K8s）绝不放在数据库事务或行锁内 |
| 可回滚 | 每个 Phase 独立可上线 |
| 一次做对 | 原版缺陷在对应模块迁移时一并修复，不登记“以后再说” |

## 5. 总体迁移流程

```mermaid
flowchart TD
    A["Phase 0 基线治理<br/>骨架/规范"] --> B["Phase 1 平台核心<br/>认证/用户/系统设置"]
    B --> C["Phase 2 只读看板<br/>总览/CI/项目/PR/质量"]
    C --> D["Phase 3 配置与管理<br/>Board Config/通知/告警"]
    D --> E["Phase 4 自动化<br/>Actions/镜像/Daily/发布件"]
    E --> F["Phase 5 AI 能力<br/>LLM/诊断/贡献者"]
    F --> G["Phase 6 清理与切换<br/>数据迁移/旧代码下线"]
    B -.-> H["横向能力<br/>GitHub Client / 调度器 / 文件存储"]
    C -.-> H
    D -.-> H
    E -.-> H
    F -.-> H
```

横向能力（GitHub Client、调度器、采集 Worker、文件存储、K8s Client、LLM Client）不是某个业务模块的私产，必须在 Phase 2 前以 `backend/core` + `infrastructure` 适配层的形式先行落地，供后续模块复用。

## 6. 目标架构一图流

```mermaid
flowchart TB
    subgraph FE["frontend (Umi Max / AntD Pro 6)"]
        P["pages/<module>"]
        S["services/<module>.ts"]
        L["locales/modules/<module>"]
        P --> S
        P --> L
    end

    subgraph BE["backend (FastAPI)"]
        C["controller/"]
        SV["service/"]
        D["dao/"]
        DB["db/"]
        M["models/"]
        SC["schemas/"]
        CO["core/"]
        C --> SV
        C --> SC
        C --> CO
        SV --> D
        SV --> M
        D --> DB
        D --> M
    end

    subgraph EXT["外部系统"]
        GH["GitHub API"]
        K8S["Kubernetes"]
        LLM["LLM Provider"]
        SMTP["SMTP"]
        PG[("PostgreSQL")]
    end

    FE -->|/api/v1/*| C
    SV -->|适配层 / 事务外| GH
    SV -->|适配层 / 事务外| K8S
    SV -->|适配层 / 事务外| LLM
    SV -->|适配层 / 事务外| SMTP
    D --> PG
```
