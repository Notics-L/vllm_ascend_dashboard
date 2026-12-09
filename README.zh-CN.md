# vLLM Ascend Dashboard

<p align="left">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

<p align="left">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.12+-3776AB?logo=python&logoColor=white" />
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.162-009688?logo=fastapi&logoColor=white" />
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22+-339933?logo=nodedotjs&logoColor=white" />
  <img alt="Ant Design Pro" src="https://img.shields.io/badge/Ant%20Design%20Pro-6-1677FF?logo=antdesign&logoColor=white" />
  <img alt="License" src="https://img.shields.io/badge/License-Apache%202.0-blue.svg" />
</p>

**vLLM Ascend Dashboard** 是面向 [vLLM Ascend](https://github.com/vllm-project/vllm-ascend) 生态的工程看板平台，提供统一的后端服务与 Web 管理台，基于严格分层架构、声明式角色权限控制及完整的中英文双语国际化（`zh-CN` / `en-US`）构建。

---

## 核心特性

- **严格分层与事务安全**：基于 FastAPI + SQLAlchemy 2.0 + Psycopg 3 的有向无环分层架构，通过工作单元（`UnitOfWork`）将慢 I/O 与重计算隔离在 PostgreSQL 事务之外。
- **身份认证与会话保护**：支持本地密码登录（`scrypt`）、持久化 `HttpOnly` Session Cookie、全写接口强制 CSRF 请求头校验（`X-Dashboard-Request: 1`），并内置可在后台动态配置的 **GitHub OAuth** 与 **邮箱验证码注册**。
- **声明式权限模型（RBAC）**：以 [`backend/permissions.json`](./backend/permissions.json) 作为全站唯一权限事实来源，支持可组合角色表达式（`*`、`|`、`!`），统一联动 FastAPI 接口守卫、Umi 路由与 `<Permission />` 组件。
- **系统管理控制台**：内置用户全生命周期管理（新建、检索筛选、角色调整、启停与即时踢下线、密码重置）及运行时认证渠道配置（敏感密钥支持加密落库）。
- **可观测性与双语支持**：统一的 `{ code, message, data, request_id }` 响应结构、`X-Request-ID` 链路透传、`structlog` 结构化轮转日志、PostgreSQL 超时与 SQLSTATE 友好错误映射，以及前后端成对的 `zh-CN` / `en-US` 国际化体系。

---

## 系统架构

```mermaid
flowchart LR
    Browser["浏览器"] --> Frontend["前端应用<br/>Ant Design Pro 6 / React 19"]
    Frontend -->|"/api/v1/* (Cookie + X-Dashboard-Request)"| Controller["Controller 层<br/>FastAPI 路由"]
    Controller --> Service["Service 层<br/>业务编排与 UoW"]
    Service --> DAO["DAO 层<br/>数据访问与锁原语"]
    DAO --> DB["PostgreSQL 18<br/>连接池与超时保护"]
    Service -. "数据库事务外执行" .-> External["外部服务<br/>GitHub OAuth / SMTP"]
```

完整分层约束、事务边界与目录结构详见 [系统架构与工程设计](./docs/zh-CN/architecture.md)。

---

## 技术栈

| 层级 | 技术选型 |
| :--- | :--- |
| **后端** | Python 3.12+、FastAPI、SQLAlchemy 2.0、Psycopg 3、Pydantic 2、Structlog、Uvicorn |
| **数据库** | PostgreSQL 18 |
| **前端** | Node.js 22+、Ant Design Pro 6（`@umijs/max`）、React 19、Ant Design 6、ProComponents 3、TypeScript |
| **运维 CLI** | `vllm-dashboard`（`init-db`、`create-admin`、`cleanup-auth`） |

---

## 快速开始

### 环境依赖

- PostgreSQL 18（已创建开发数据库，如 `vllm_dashboard_dev`）
- Python 3.12+
- Node.js 22+ 与 `npm`

### 1. 配置环境变量并初始化数据库

将 [`backend/.env.example`](./backend/.env.example) 复制为 `backend/.env`，配置 `DATABASE_URL`（仅本地 HTTP 开发时设置 `DASHBOARD_COOKIE_SECURE=false`）：

```env
DATABASE_URL=postgresql+psycopg://dashboard:replace-me@127.0.0.1:5432/vllm_dashboard_dev
DASHBOARD_COOKIE_SECURE=false
```

安装后端依赖、初始化表结构并创建初始管理员账号：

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

### 2. 启动后端与前端服务

启动后端 API 服务（端口 `8009`）：

```powershell
# Windows (PowerShell)
cd backend
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --port 8009
```

启动前端开发服务（端口 `8000`，`/api/*` 自动代理至 `http://127.0.0.1:8009`）：

```bash
cd frontend
npm install
npm run dev
```

访问 `http://localhost:8000` 登录控制台，或访问 `http://127.0.0.1:8009/docs` 查看交互式 OpenAPI 文档。

---

## 文档导航

| 文档 | 说明 |
| :--- | :--- |
| [系统架构与工程设计](./docs/zh-CN/architecture.md) | 仓库目录、后端 DAG 分层规范、Unit of Work 事务边界、前端结构 |
| [配置、运维与安全基线](./docs/zh-CN/configuration.md) | 环境变量全表、运行时认证设置、CLI 命令、日志调试与生产部署基线 |
| [API 接口参考](./docs/zh-CN/api.md) | 响应契约、认证与 CSRF 规则、错误格式及完整接口清单 |
| [角色与权限模型](./docs/zh-CN/permissions.md) | `permissions.json` 结构、角色表达式语法、新增权限 2 步接入指南 |
| [页面与表单样式规范](./docs/zh-CN/ui-style.md) | 管理页栅格布局、分组标题、间距与控件规范 |
| [国际化使用指南](./docs/zh-CN/i18n.md) | 语言文件组织、`defineLocale` 前缀展开、`useT` / `getT` 用法、编译期 key 校验 |
| [工程与 Agent 修改规范（`AGENTS.md`）](./AGENTS.zh-CN.md) | 开发者与 AI Coding Agent 必须遵守的架构边界、极简 UI、文档同步与验证红线（[English](./AGENTS.md)） |

---

## 质量校验

```bash
# 前端 TypeScript 类型检查
cd frontend && npm run tsc
```

```powershell
# 后端单元测试与接口测试
cd backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

---

## 开源协议

本项目基于 [Apache License 2.0](./LICENSE) 协议开源。
