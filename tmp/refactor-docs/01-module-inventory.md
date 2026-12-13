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

> 结论：原版代码**不具备直接搬运条件**。迁移单位是“业务能力 + 数据口径 + 交互契约”，实现全部重写。

## 2. 模块总览与批次

批次按下表执行。优先级：P0 平台 → P1 只读 → P2 配置 → P3 自动化 → P4 AI → P5 清理。

| # | 模块 | 原版前端 | 原版后端 | 依赖 | 批次 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 0-1 | 认证 | `Login.tsx` `Register.tsx` | `api/v1/auth.py` `infrastructure/core/security.py` | 无 | P0/P1 |
| 0-2 | 用户管理 | `UserManagement.tsx` `Admin.tsx` | `api/v1/users.py` | 认证 | P1 |
| 0-3 | 系统设置（基础） | `SystemConfig.tsx` `SmtpConfig.tsx` | `api/v1/system_config.py` | 认证、加密 | P1 |
| 0-4 | 系统设置（LLM/Skills/Prompt） | `SystemConfig.tsx` 后段 | `system_config.py` + `agent/` | LLM 基础设施 | P4 |
| 1-1 | 运营总览 | `Dashboard.tsx/.css` | `api/v1/stats.py` `daily_summary.py` 等聚合 | CI/项目/PR/质量聚合接口 | P2 |
| 1-2 | 项目动态 | `ProjectBoard.tsx` `GitHubActivityDetail.tsx` `CommitAnalysisDetail.tsx` `ProjectBoardConfig.tsx` | `project_dashboard/` `api/v1/project_dashboard.py` `commit_analysis.py` | GitHub Client、缓存 | P2 |
| 1-3 | PR 流水线 | `PRPipelineBoard.tsx` `PRDetail.tsx` | `pr_pipeline/` `api/v1/pr_pipeline.py` | GitHub Client | P2 |
| 1-4 | CI 运行 | `CIBoard.tsx` `WorkflowDetail.tsx` `JobDetail.tsx` `JobRuns.tsx` `CIDailyReport.tsx` `CIBoardConfig.tsx` | `api/v1/ci.py` `collector/ci.py` `daily_report.py` | GitHub Actions、调度器 | P2 |
| 1-5 | 代码健康 | `CodeMetricsBoard.tsx` | `api/v1/code_metrics.py` `collector/code_metrics.py` `tooling/` | GitHub、代码扫描 | P2 |
| 1-6 | 测试质量 | `TestObservabilityDashboard.tsx` | `api/v1/test_board.py` `test_board/` | 测试数据采集 | P2 |
| 1-7 | 上游测试 | `UpstreamTest.tsx` `upstream-test/*` | `api/v1/upstream_test.py` `upstream_test/` | GitHub、缓存 | P2 |
| 1-8 | Issue 看板 | `IssueBoard.tsx` | `api/v1/issue_board.py` | GitHub Issues | P2 |
| 1-9 | 模型验证 | `Models.tsx` `ModelDetail.tsx` `ModelDailyReport.tsx` `ModelBoardConfig.tsx` | `api/v1/models.py` `model_sync/` `model_sync_configs.py` | 模型数据、LiteLLM、GitHub | P2/P3 |
| 2-1 | 算力资源 | `ResourceDashboard.tsx` `NpuOccupancyTrend.tsx` `NpuQueueDemand.tsx` `ResourceDashboardConfig.tsx` | `resource_dashboard/` `npu_queue/` `resource_metrics.py` `npu_occupancy.py` `collector/*` | K8s Client、采集器 | P3 |
| 2-2 | 告警规则 | `AlertRulesManagement.tsx` | `api/v1/alert_rules.py` `collector/alert_evaluator.py` | 指标数据、通知 | P3 |
| 2-3 | 通知服务 | `SmtpConfig.tsx` `NotificationCenter` 相关 | `notifications/` `api/v1/notifications.py` | SMTP、告警、Daily | P3 |
| 2-4 | 用户统计 | `UserStats.tsx` | `api/v1/stats.py` | 认证、日志 | P3 |
| 2-5 | GitHub 操作记录 | `GitHubOperations.tsx` | `api/v1/github_operations.py` `infrastructure/core/github_audit.py` | 审计中间件 | P3 |
| 3-1 | Actions 命令触发 | `WorkflowActions.tsx` `WorkflowManagement.tsx` `workflow-actions/*` | `workflow_actions/` `api/v1/workflow_actions.py` `api/v1/workflows.py` `api/v1/action_functions.py` | GitHub Workflows、权限、审计 | P3 |
| 3-2 | 镜像构建 | `ImageBuild.tsx` `ImageBuildCollection.tsx` | `image_build/` `api/v1/image_build.py` | GitHub Workflows、调度器 | P3 |
| 3-3 | 镜像监控 | `ImageBuildMonitor.tsx` | `image_build_monitor/` `api/v1/image_build_monitor.py` | 镜像采集、告警 | P3 |
| 3-4 | Daily 流水线 | `daily-pipeline/*`（概览/配置/用例/采集/问题跟踪/处理进展） | `daily_pipeline/`（48 文件） `api/v1/daily_pipeline.py` `collector/nightly_data.py` | GitHub、LLM、调度器、通知、文件存储 | P3/P4 |
| 3-5 | 发布件管理 | `release-management` 组件 `BuildRunDetail.tsx` | `release_management/` `api/v1/release_management.py` | GitHub Release、依赖解析、PDF、AI | P4 |
| 4-1 | AI 问题定位 | `IssueDiagnosis.tsx` | `failure_analysis/` `api/v1/issue_diagnosis.py` | LLM、GitHub、知识库 | P4 |
| 4-2 | 失败分析 | Daily 处理进展内嵌 | `failure_analysis/` `daily_pipeline/failure_analysis/` | LLM、Agent | P4 |
| 4-3 | 贡献者分析 | `ContributorBoard.tsx`（4,482 行） | `contributor_board/`（20 文件） `api/v1/contributor_board.py` `contributor_scoring.py` | GitHub、LLM、评分算法 | P4 |
| 5-1 | 日志中心 | `LogCenter.tsx` | `log_center/` `api/v1/logs.py` | 无 | P5 |
| 5-2 | 公开分享页 | `ShareReport.tsx` `ShareContributorReport.tsx` | 分享 token 逻辑 | 报告模块 | P4/P5 |
| 5-3 | 旧 Landing / 登录视觉 | `Landing.tsx` `LandingTransition.css` | — | 无 | P2 |

## 3. 模块依赖关系

```mermaid
flowchart TD
    AUTH["认证 / 用户 / 权限"] --> SYS["系统设置"]
    SYS --> GH["GitHub Client / 审计"]
    SYS --> SMTP["SMTP / 通知"]
    SYS --> LLM["LLM Provider"]

    GH --> PROJ["项目动态"]
    GH --> PR["PR 流水线"]
    GH --> CI["CI 运行"]
    GH --> UP["上游测试"]
    GH --> ISSUE["Issue 看板"]
    GH --> METRIC["代码健康"]
    GH --> IMG["镜像构建/监控"]
    GH --> ACTION["Actions"]
    GH --> DAILY["Daily 流水线"]

    SCHED["调度器 / Collector"] --> CI
    SCHED --> METRIC
    SCHED --> RES["算力资源"]
    SCHED --> IMG
    SCHED --> DAILY

    K8S["K8s Client"] --> RES
    RES --> ALERT["告警规则"]
    CI --> ALERT

    CI --> OVERVIEW["运营总览"]
    PROJ --> OVERVIEW
    PR --> OVERVIEW
    METRIC --> OVERVIEW
    RES --> OVERVIEW

    LLM --> DAILY
    LLM --> DIAG["AI 问题定位 / 失败分析"]
    LLM --> CONTR["贡献者分析"]
    SMTP --> ALERT
    SMTP --> DAILY
```

**关键结论**：`GitHub Client`、`调度/采集基础设施`、`LLM Client`、`SMTP`、`文件存储` 是阻塞项，必须先于业务模块落地。

## 4. 迁移批次与依赖

```mermaid
flowchart LR
    P0["P0 基线<br/>已完成"] --> P1["P1 平台核心<br/>auth/user/settings"]
    P1 --> P1B["P1.5 横向能力<br/>GitHub/调度/存储/SMTP"]
    P1B --> P2["P2 只读看板<br/>CI/项目/PR/质量/上游"]
    P2 --> P3["P3 配置与资源<br/>Board Config/资源/告警/通知"]
    P3 --> P3B["P3.5 自动化<br/>Actions/镜像/Daily"]
    P3B --> P4["P4 AI 与高复杂模块<br/>LLM/诊断/贡献者/发布件"]
    P4 --> P5["P5 清理与切换"]
```

## 5. 明确不迁移的内容

| 内容 | 原因 | 处理 |
| :--- | :--- | :--- |
| `backend/.agents/skills/*` 旧技能目录 | 与新的仓库级 skill 机制重复 | 评估后迁移有价值技能，原目录不搬 |
| `backend/debug_email_preview.html` `nightly_report_preview.html` `real_daily_report_preview.html` `debug_email_screenshot.png` | 调试产物 | 不迁移 |
| `frontend/src/pages/LogCenter.tsx` + `log_center/` | 仅开发模式使用的日志查看器 | 废弃，运维用标准日志平台 |
| 旧 `documents/archive`、临时脚本、一次性迁移脚本 | 历史包袱 | 不迁移 |
| MySQL 方言相关 `mysql_lock.py`、`sqlalchemy.dialects.mysql` 类型 | 目标库为 PostgreSQL | 用 `db/locking.py`、通用类型替换 |
| 旧 JWT + localStorage 认证 | 安全缺陷 | 由 HttpOnly Session 取代 |
| 旧 `role` 硬编码权限 | 不可扩展 | 由 `permissions.json` 取代 |
