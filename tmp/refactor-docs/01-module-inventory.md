# 01· 模块迁移清单与依赖

本文件是重构范围的**唯一清单**。任何新模块开工前必须在此登记。

## 1. 原版资产盘点（基线事实）

| 维度 | 原版 `current/main` | 重构基线 `refactor/dashboard-start` |
| :--- | :--- | :--- |
| 后端组织 | `api/` + 20 余个业务包 + `infrastructure/` + `collector/` + `scheduler/` | 严格 `controller/service/dao/db/models/schemas/core/i18n/dashboard_cli` |
| 数据库 | MySQL（`aiomysql`/`pymysql`）+ 启动自动建表 + 内联 ALTER | PostgreSQL + `init-db` 显式建表，无 Alembic |
| 认证 | JWT（access/refresh）+ localStorage + TokenBlacklist | HttpOnly Session Cookie + CSRF Header + `UserSession` 表 |
| 权限 | `role ∈ {user, admin, super_admin}` 硬编码判断 | `permissions.json` 声明式权限码 + 角色表达式 |
| 响应/错误 | 混用 `HTTPException`、裸 dict、Pydantic | 统一 `ApiResponse[T]` / `PageData[T]` / `AppError` |
| 前端 | Vite + react-router + React Query + antd5 + axios | Umi Max + AntD Pro 6 + AntD 6 + `@umijs/max request` |
| i18n | 中文硬编码 | `defineLocale` + `useT` 双语，`tsc` 校验 key 对齐 |
| 测试 | 127 个旧结构单测 | `backend/tests/` unittest + 前端 vitest |

> 结论：原版代码**不具备直接搬运条件**。迁移单位是“业务能力 + 数据口径 + 交互契约”，实现全部重写。新看板使用全新 PostgreSQL 库和独立用户账号，不迁移旧库历史数据。

## 2. 模块总览与批次

批次按下表执行。优先级：P0 平台 → P1 平台核心 → P1.5 共享能力 → P2 只读看板 → P3 配置与资源 → P3.5 自动化 → P4 AI/高复杂 → P5 清理。

| # | 模块 | 原版前端 | 原版后端 | 依赖 | 批次 | 处置 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 0-1 | 认证 | `Login.tsx` `Register.tsx` | `api/v1/auth.py` `infrastructure/core/security.py` | 无 | P0/P1 | 重构迁移 |
| 0-2 | 用户管理 | `UserManagement.tsx` `Admin.tsx` | `api/v1/users.py` | 认证 | P1 | 迁移 |
| 0-3 | 系统设置（基础） | `SystemConfig.tsx` `SmtpConfig.tsx` | `api/v1/system_config.py` | 认证、加密 | P1 | 重构迁移 |
| 0-4 | 系统设置（LLM/Skills/Prompt） | `SystemConfig.tsx` 后段 | `system_config.py` + `agent/` | LLM 网关 | P4 | 延后 |
| 0-5 | 共享能力管理面 | `SystemConfig.tsx` 相关段、`GitHubOperations.tsx` | `scheduler/` `infrastructure/clients/` `notifications/` | 认证、权限、审计 | P1.5 | 重构迁移 |
| 1-1 | 运营总览 | `Dashboard.tsx/.css` | `api/v1/stats.py` `daily_summary.py` 等聚合 | CI/项目/PR/质量聚合接口；资源数据可选 | P2 | 重构迁移 |
| 1-2 | 项目动态 | `ProjectBoard.tsx` `GitHubActivityDetail.tsx` `CommitAnalysisDetail.tsx` `ProjectBoardConfig.tsx` | `project_dashboard/` `api/v1/project_dashboard.py` `commit_analysis.py` | GitHub Client、缓存 | P2 | 迁移 |
| 1-3 | PR 流水线 | `PRPipelineBoard.tsx` `PRDetail.tsx` | `pr_pipeline/` `api/v1/pr_pipeline.py` | GitHub Client | P2 | 迁移 |
| 1-4 | CI 运行 | `CIBoard.tsx` `WorkflowDetail.tsx` `JobDetail.tsx` `JobRuns.tsx` `CIDailyReport.tsx` `CIBoardConfig.tsx` | `api/v1/ci.py` `collector/ci.py` `daily_report.py` | GitHub 数据服务、调度器 | P2 | 重构迁移 |
| 1-5 | 代码健康 | `CodeMetricsBoard.tsx` | `api/v1/code_metrics.py` `collector/code_metrics.py` `tooling/` | GitHub、代码扫描 | P2 | 迁移 |
| 1-6 | 测试质量 | `TestObservabilityDashboard.tsx` | `api/v1/test_board.py` `test_board/` | 测试数据采集 | P2 | 迁移 |
| 1-7 | 上游测试 | `UpstreamTest.tsx` `upstream-test/*` | `api/v1/upstream_test.py` `upstream_test/` | GitHub、缓存 | P2 | 迁移 |
| 1-8 | Issue 看板 | `IssueBoard.tsx` | `api/v1/issue_board.py` | GitHub Issues | P2 | 迁移 |
| 1-9 | 模型验证 | `Models.tsx` `ModelDetail.tsx` `ModelDailyReport.tsx` `ModelBoardConfig.tsx` | `api/v1/models.py` `model_sync/` `model_sync_configs.py` | 模型数据、LiteLLM、GitHub | P2/P3 | 重构迁移 |
| 2-1 | 算力资源 | `ResourceDashboard.tsx` `NpuOccupancyTrend.tsx` `NpuQueueDemand.tsx` `ResourceDashboardConfig.tsx` | `resource_dashboard/` `npu_queue/` `resource_metrics.py` `npu_occupancy.py` `collector/*` | K8s Client、采集器 | P3 | 重构迁移 |
| 2-2 | 告警规则 | `AlertRulesManagement.tsx` | `api/v1/alert_rules.py` `collector/alert_evaluator.py` | 指标数据、通知网关 | P3 | 迁移 |
| 2-3 | 通知服务 | `SmtpConfig.tsx` `NotificationCenter` 相关 | `notifications/` `api/v1/notifications.py` | SMTP、告警、Daily | P1.5/P3 | 重构迁移 |
| 2-4 | 用户统计 | `UserStats.tsx` | `api/v1/stats.py` | 认证、日志 | P3 | 迁移 |
| 2-5 | GitHub 操作记录 | `GitHubOperations.tsx` | `api/v1/github_operations.py` `infrastructure/core/github_audit.py` | 审计中间件 | P3 | 迁移 |
| 3-1 | Actions 命令触发 | `WorkflowActions.tsx` `WorkflowManagement.tsx` `workflow-actions/*` | `workflow_actions/` `api/v1/workflow_actions.py` `api/v1/workflows.py` `api/v1/action_functions.py` | GitHub Workflows、权限、审计 | P3.5 | 重构迁移 |
| 3-2 | 镜像构建 | `ImageBuild.tsx` `ImageBuildCollection.tsx` | `image_build/` `api/v1/image_build.py` | GitHub Workflows、调度器 | P3.5 | 迁移 |
| 3-3 | 镜像监控 | `ImageBuildMonitor.tsx` | `image_build_monitor/` `api/v1/image_build_monitor.py` | 镜像采集、告警 | P3.5 | 迁移 |
| 3-4 | Daily 流水线 | `daily-pipeline/*`（概览/配置/用例/采集/问题跟踪/处理进展） | `daily_pipeline/`（48 文件） `api/v1/daily_pipeline.py` `collector/nightly_data.py` | GitHub 数据服务、LLM 网关、调度器、通知网关、文件存储 | P3.5/P4 | 重构迁移 |
| 3-5 | 发布件管理 | `release-management` 组件 `BuildRunDetail.tsx` | `release_management/` `api/v1/release_management.py` | GitHub Release、依赖解析、PDF、LLM 网关 | P4 | 延后 |
| 4-1 | AI 问题定位 | `IssueDiagnosis.tsx` | `failure_analysis/` `api/v1/issue_diagnosis.py` | LLM 网关、GitHub、知识库 | P4 | 评估 |
| 4-2 | 失败分析 | Daily 处理进展内嵌 | `failure_analysis/` `daily_pipeline/failure_analysis/` | LLM 网关、Agent | P4 | 评估 |
| 4-3 | 贡献者分析 | `ContributorBoard.tsx`（4,482 行） | `contributor_board/`（20 文件） `api/v1/contributor_board.py` `contributor_scoring.py` | GitHub、LLM 网关、评分算法 | P4 | 评估 |
| 5-1 | 日志中心 | `LogCenter.tsx` | `log_center/` `api/v1/logs.py` | 无 | —（不迁移） | 废弃 |
| 5-2 | 公开分享页 | `ShareReport.tsx` `ShareContributorReport.tsx` | 分享 token 逻辑 | 报告模块 | P4/P5 | 评估 |
| 5-3 | 旧 Landing / 登录视觉 | `Landing.tsx` `LandingTransition.css` | — | 无 | P2 | 重构迁移 |

处置含义：

- **迁移**：业务与技术实现均可保留口径，按新分层重写。
- **重构迁移**：保留业务价值，但数据模型、接口或交互需要重新设计。
- **延后**：有价值但依赖多、成本高，放到指定批次。
- **评估**：需产品/负责人确认是否保留。
- **废弃**：不进入新系统；P5 只负责删除旧代码，不再安排迁移任务。

### 2.1 共享能力管理面（P1.5）

P1.5 不只交付客户端，还必须交付管理员可见的配置与监控页面，否则共享能力不可运营：

| 能力 | 管理面最低要求 |
| :--- | :--- |
| 调度器 / 任务 | 开关、间隔/ Cron、下次运行时间、执行历史、失败重试/取消 |
| GitHub 集成 | 凭据配置、配额与限流状态、失败请求、重试记录、按任务追踪 |
| LLM 网关 | Provider/模型、预算/并发、用量/费用、预算拒绝、按任务追踪 |
| 通知网关 | 渠道配置、投递队列、回执、失败重试、去重记录 |
| 文件存储 | 容量/对象、生命周期、清理状态 |

**分界**：LLM 网关（P1.5）只做调用治理与用量统计；AI 诊断、失败分析、Prompt/Skills 管理属于 P4 业务功能。网关不依赖 AI 功能，关闭 AI 功能时网关仍可独立管理或停用。

## 3. 模块依赖关系

```mermaid
flowchart TD
    AUTH["认证 / 用户 / 权限"] --> SYS["系统设置"]
    SYS --> GH["GitHub 集成 / Client"]
    SYS --> SCHED["调度器 / 任务"]
    SYS --> LLMGW["LLM 网关"]
    SYS --> NOTIFY["通知网关"]
    SYS --> STORE["文件存储"]
    SYS --> K8S["K8s Client"]

    SCHED -->|触发| COLL["Collector / 采集 Worker"]
    GH --> COLL
    COLL --> GDATA["GitHub 数据服务<br/>run / attempt / job 唯一写入方"]

    GDATA --> PROJ["项目动态"]
    GDATA --> PR["PR 流水线"]
    GDATA --> CI["CI 运行"]
    GDATA --> UP["上游测试"]
    GDATA --> ISSUE["Issue 看板"]
    GDATA --> METRIC["代码健康"]
    GDATA --> IMG["镜像构建/监控"]
    GDATA --> DAILY["Daily 流水线"]

    GH --> ACTION["Actions"]
    SCHED --> IMG

    K8S --> RES["算力资源"]
    SCHED --> RES
    RES --> ALERT["告警规则<br/>决定何时通知"]
    CI --> ALERT
    ALERT -->|通知事件| NOTIFY
    DAILY -->|通知事件| NOTIFY

    LLMGW --> DAILY
    LLMGW --> DIAG["AI 问题定位 / 失败分析"]
    LLMGW --> CONTR["贡献者分析"]

    CI --> OVERVIEW["运营总览"]
    PROJ --> OVERVIEW
    PR --> OVERVIEW
    METRIC --> OVERVIEW
    RES -.->|可选：P3 后启用| OVERVIEW
```

**关键结论**：`GitHub 数据服务`、`调度/采集基础设施`、`LLM 网关`、`通知网关`、`文件存储` 是阻塞项，必须在 P1.5 落地并带管理面，先于业务模块。资源数据对运营总览是**可选依赖**，不阻塞 P2。

### 3.1 数据所有权与依赖方向

| 数据 / 职责 | 唯一所有者 | 使用方 | 规则 |
| :--- | :--- | :--- | :--- |
| GitHub run / attempt / job | Collector 的 GitHub 数据服务 | CI、Daily、项目动态、PR、上游测试、镜像 | 只由 Collector 写入；其他模块只读 |
| CI 业务口径（通过率、日报） | CI 模块 | 运营总览 | 只存业务结果，不重复存原始 run |
| Daily 业务决策 | Daily 模块 | 通知网关 | 只消费 GitHub 数据服务与 LLM 网关 |
| 通知时机（是否发） | 告警规则 / Daily | 通知网关 | 业务模块提交“通知意图”，不直接发邮件 |
| 通知投递与回执（怎么发） | 通知网关 | 告警规则 / Daily 的管理页 | 统一去重、重试、回执；业务模块不读投递内部状态 |
| 任务调度与下次运行时间 | 调度器 | 各模块管理页 | 只管触发与执行历史，不持有业务数据 |

该表用于消除 `01` 中的循环依赖：**Daily/告警只决定“何时通知”，通知网关只负责“投递与回执”**，两者不反向依赖。

## 4. 迁移批次与依赖

```mermaid
flowchart LR
    P0["P0 基线<br/>已完成"] --> P1["P1 平台核心<br/>auth/user/settings"]
    P1 --> P1B["P1.5 共享能力<br/>GitHub/调度/LLM 网关/通知/存储/管理面"]
    P1B --> P2["P2 只读看板<br/>CI/项目/PR/质量/上游"]
    P2 --> P3["P3 配置与资源<br/>Board Config/资源/告警"]
    P3 --> P3B["P3.5 自动化<br/>Actions/镜像/Daily"]
    P3B --> P4["P4 AI 与高复杂模块<br/>诊断/贡献者/发布件"]
    P4 --> P5["P5 清理与切换<br/>全新初始化/旧代码下线"]
```

说明：

- P2 运营总览先聚合 CI/项目/PR/质量；资源区块是**可选依赖**，P3 上线后自动出现，不阻塞 P2 验收。
- P3.5 的 Actions、镜像、Daily 复用 P1.5 的调度器、通知网关、GitHub 数据服务，不重复实现。
- P5 不迁移旧库数据，只做空库初始化校验、旧代码删除、备份/恢复演练。

## 5. 明确不迁移的内容

| 内容 | 原因 | 处理 |
| :--- | :--- | :--- |
| `backend/.agents/skills/*` 旧技能目录 | 与新的仓库级 skill 机制重复 | 评估后迁移有价值技能，原目录不搬 |
| `backend/debug_email_preview.html` `nightly_report_preview.html` `real_daily_report_preview.html` `debug_email_screenshot.png` | 调试产物 | 不迁移 |
| `frontend/src/pages/LogCenter.tsx` + `log_center/` | 仅开发模式使用的日志查看器 | **废弃**；与 §2 的 5-1 一致，唯一处置为不迁移，P5 只删除旧代码 |
| 旧 `documents/archive`、临时脚本、一次性迁移脚本 | 历史包袱 | 不迁移 |
| MySQL 方言相关 `mysql_lock.py`、`sqlalchemy.dialects.mysql` 类型 | 目标库为 PostgreSQL | 用 `db/locking.py`、通用类型替换 |
| 旧 JWT + localStorage 认证 | 安全缺陷 | 由 HttpOnly Session 取代 |
| 旧 `role` 硬编码权限 | 不可扩展 | 由 `permissions.json` 取代 |
| 旧库历史业务数据 | 新看板全新初始化、独立账号 | 不迁移；只做备份与恢复演练 |
