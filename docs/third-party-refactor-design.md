# 三方件模块大改：体积/时长基线与依赖约束审计 设计文档

> 状态：实施中（2026-12-25 更新当前进度）
> 目标：把「三方件监控」从"版本台账 + 事后展示"升级为"提前预检 + 体积/时长异常 + 依赖约束风险"的发布件健康系统。

---

## 0. 现状与差距（代码证据）

| 能力 | 现状 | 位置 |
| --- | --- | --- |
| 依赖体积 / 下载量 | **无字段** | `ReleaseThirdPartyDependency` 模型 |
| 镜像体积 | **无字段/无采集** | `ReleaseBuildRun` 只有 `exec/wall/wait_duration` |
| 构建时长异常 | 构建分析里有 `avg*1.5` 粗判 | `analyzer.py:150` |
| 依赖约束冲突 | 逐包递归解析，**不做多父约束交集** | `dependency_resolver.py` |
| 版本变更历史 | 有表格/溯源弹窗，无时间轴 | `getVersionHistory`、`CompatAttributionTab` |
| 预检入口 | **必须先选构建执行**，天然滞后 | `ThirdPartyTab` 顶部选择器 |

---

## 1. 诉求一：体积 / 下载量 / 镜像体积 / 构建时长 作为健康指标

### 1.1 指标定义

| 指标 | 粒度 | 数据来源（建议） |
| --- | --- | --- |
| 依赖体积 `size_bytes` | 组件×版本 | PyPI release 文件大小（`info.urls` / `releases[ver]` 的 `size`） |
| 依赖下载量 `download_count` | 组件×版本 | pypistats recent API（或 BigQuery PyPI 数据集），定时聚合 |
| 镜像体积 `image_size_bytes` | 构建 | **需二选一**：① workflow 增加 `docker image inspect` 并输出到日志，由系统解析；② 从镜像仓库 manifest 拉取（skopeo/crane） |
| 构建时长 `duration` | 构建 | 已有 `exec_duration / wall_duration`，直接用 |

镜像体积输出约定：workflow 在构建镜像后打印一行 `IMAGE_SIZE_BYTES=<字节数>`，例如：

```bash
IMAGE_SIZE=$(docker image inspect <image> --format '{{.Size}}')
echo "IMAGE_SIZE_BYTES=${IMAGE_SIZE}"
```

解析器优先读取 `IMAGE_SIZE_BYTES` 标记，其次兼容明确的 `image size: 1.2 GB` 与 `docker inspect` JSON 中的 `"Size": <字节>`；普通日志里的裸 `size` 字段不再作为镜像体积来源。

### 1.2 异常检测（基线 + 波动）

- 基线：同工作流同分支最近 N=20 次的**中位数 `median` 与 MAD**（比均值更抗异常）。
- 触发：
  - 体积/下载量：`value > median * (1 + ratio)`，默认 `ratio=0.3`；
  - 镜像体积：`value > median * (1 + ratio)`，默认 `ratio=0.2`；
  - 构建时长：`value > median * 1.5`（对齐"平时 1h、这次 2h"）。
- 产出：`metric-anomaly` finding（warn），携带 `metric / baseline / actual / deviation`，进入预检、门禁、Check、通知。
- 冷启动：样本 < 5 不判定，仅记录。

### 1.3 数据模型（迁移）

- `release_third_party_dependencies` 增列：`size_bytes BIGINT NULL`、`download_count BIGINT NULL`、`download_count_at DATETIME NULL`。
- `release_build_runs` 增列：`image_size_bytes BIGINT NULL`。
- 新增迁移模块 `release_metric_fields.py`（幂等），在 `database/bootstrap.py` 注册。

> 遵守规范：仅通过迁移脚本改表，不直接改库。

### 1.4 展示

- 体检结论卡增加"体积/时长异常"计数；
- 新增趋势 Tab（见诉求三）。

---

## 2. 诉求二：间接依赖约束的成熟校验机制

### 2.1 问题本质

`numpy==2.3.5` 被 A 声明，但 B 要求 `numpy==1.26`；顺序安装会卸载重装，最终版本只满足最后安装者，可能破坏 A。手工"取交集"方向对，但**不应自己复刻求解器**。

### 2.2 推荐方案（工具为真值 + 系统做审计）

**基线真值 = `uv.lock`（resolved）**。uv/pip 已做 backtracking 求解，最终只有一个版本。系统不重复求解，而做三件事：

1. **多版本共存检测**：同一包在依赖树出现多个不同解析版本 → 判定风险（说明求解退化为覆盖安装）。
2. **约束满足性审计**：对每个包收集**所有入边约束** `(parent, specifier)`，检查最终解析版本是否满足**每一条**约束：
   - 满足全部 → OK；
   - 存在不满足的父约束 → `dependency-conflict` finding，列出"谁要求什么、最终是什么"。
3. **交集可满足性**：对入边约束用 `packaging.SpecifierSet` 求交集；若交集为空 → 明确"不可同时满足"，比单看最终版本更早暴露。

### 2.3 为什么不全量自研交集求解

- 传递依赖、extras、marker、平台变体复杂，手写求解必然漏；
- `uv.lock` 已是成熟结果，直接审计成本低、误报少；
- 无 lock 时才退化为"基于 PyPI metadata 的约束审计"，并标注 `confidence` 较低。

### 2.4 实现要点

- 解析时保留**入边**：`dependency_edges[package] = [(parent, specifier, resolved_version)]`（现有 resolver 已拿到 `requires_dist`，补记录即可）。
- 纯函数 `audit_constraints(edges, resolved_versions)` → findings，可单测。
- finding：`rule_name="dependency-conflict"`，`left_component=包名`，`right_component=父包`，`evidence={parents:[{parent,specifier}], resolved, intersection}`。
- 进入预检/门禁（默认 warn，可配置为 block）。

---

## 3. 诉求三：新增直观可视化 Tab

### 3.1 新增二级 Tab：「健康趋势」

在「发布件体检 / 基线治理」之外新增第三个二级 Tab「健康趋势」，仅做可视化，不重复明细表。

图表（recharts，项目已用）：
1. **镜像体积趋势**（折线 + 异常点标注）；
2. **构建时长趋势**（折线，标注 1.5x 阈值）；
3. **Top 依赖体积**（横向条图，取当前快照体积前 10）；
4. **依赖下载量 Top**（可选）；
5. **最近异常列表**（体积/时长/依赖冲突）。

### 3.2 接口

`GET /release-management/third-party/metrics-trend?workflow_id=&branch=&days=30`
返回：
```json
{ "image_size": [{"date","value","anomaly"}], "duration": [...], "top_dependencies": [...], "anomalies": [...] }
```

---

## 4. 诉求四：版本变更时间轴

- 在组件行「历史」入口增加**时间轴视图**（与现有表格切换）：
  - 每个节点：时间、版本变化（`2.12.0 → 2.13.0`）、关联 commit/PR、镜像体积/时长、是否异常；
  - 点击节点可下钻到该次构建体检。
- 数据复用 `getVersionHistory` + 新增 volume/duration 字段；前端用 antd `Timeline`。
- 与现有溯源弹窗并存：时间轴看"演变"，弹窗看"这次为什么"。

---

## 5. 诉求五：入口改为「工作流 + 分支」提前预检（核心）

### 5.1 问题

现在必须先选一次"已完成的执行"，预检对象天然是历史，无法提前拦截。

### 5.2 新入口模型

顶部选择器改为两个：**工作流** + **分支**（可选"最近构建/最新提交"），进入即展示该分支健康状态；"选择执行"降级为可选下钻。

数据来源（分两层）：
1. **已观测层**：该工作流+分支最近一次构建的快照/体检（一定可得）。
2. **待检层（提前）**：该分支最新 commit 的 `declared/resolved` 快照：
   - 优先用 GitHub 分支 head（`GET /repos/{owner}/{repo}/branches/{branch}`）；
   - 或复用 webhook 已采集的该分支 commit 快照；
   - 无法获取时明确提示"仅展示已观测层"，不阻塞。

### 5.3 接口

- `GET /release-management/third-party/branch-overview?workflow_id=&branch=`：返回最近构建 + 分支 head commit + 是否已有快照 + 体检摘要。
- 复用 `PreflightService` 对 head commit 预检（若快照缺失则触发按 commit 采集）。

### 5.4 UI 变化

- 顶部：`工作流` + `分支`（自动选最近活跃分支）；
- 体检卡标注 **「已观测（最近构建）」** 与 **「待检（分支最新提交）」** 两个状态；
- 「选择构建执行」保留在详情区，作为历史回看。

---

## 6. 数据模型变更汇总（迁移）

| 表 | 字段 | 说明 |
| --- | --- | --- |
| `release_third_party_dependencies` | `size_bytes` / `download_count` / `download_count_at` | 依赖体积与下载量 |
| `release_build_runs` | `image_size_bytes` | 镜像体积 |
| （可选）新表 `release_metric_anomalies` | — | 若需要持久化异常结论 |

所有变更通过新的幂等迁移模块 `release_metric_fields.py`，并在 `database/bootstrap.py` 注册。

---

## 7. 分阶段实施

### P0：入口重构 + 可视化 + 时间轴（纯前端为主，无迁移）
- 工作流 + 分支入口，已观测层先落地；
- 新增「健康趋势」Tab（先用现有 duration 数据）；
- 组件版本时间轴。

### P1：体积/时长指标（需迁移 + 数据源确认）
- 依赖 size（PyPI metadata 已有字段可直接取）；
- 镜像体积（**待确认来源**）；
- 下载量（**待确认 API/网络**）；
- 基线异常检测与 finding。

### P2：依赖约束审计
- resolver 记录入边；
- `audit_constraints` 纯函数 + finding + 单测；
- 多版本共存检测。

---

## 8. 风险与待确认

1. **镜像体积来源**：workflow 日志解析 vs 镜像仓库 manifest，需选型（影响采集实现）。
2. **下载量数据源**：pypistats/BigQuery 需要外网与可能的凭证；当前环境 SSL 受限。
3. **分支 head 获取**：依赖 GitHub API，同样受网络影响；需保留"仅已观测层"降级。
4. **约束审计误报**：marker/extras/平台差异可能导致"看似冲突"，需按环境过滤并标注置信度。
5. 迁移需严格走 `operations/production/migrate.sh`，先备份。

---

## 9. 验收标准

- 体积/时长异常能在体检与趋势中标注，并进入门禁；
- 同一包被多父要求不同版本时能明确报出冲突与最终版本；
- 工作流+分支进入即可看到健康结论，无需先选执行；
- 版本变更可时间轴查看并下钻；
- 新增 Tab 能直观看到体积/时长/依赖 Top 与异常。

---

## 10. 当前实现进度与差距（滚动更新）

> 对应分支 `feat/optimize-modules`；最近提交 `55b7b14`。详细审计与执行记录见 [third-party-refactor-audit.md](./third-party-refactor-audit.md)。

| # | 诉求 | 完成度 | 已实现 | 仍未覆盖 |
| --- | --- | --- | --- | --- |
| 1 | 体积/下载量/镜像体积/时长异常 | ~90% | 基线改为同分支最近 20 次成功构建的中位数与 MAD；指标异常作为 `metric-anomaly` finding 并入预检；镜像体积优先读取 `IMAGE_SIZE_BYTES` 标记；下载量与依赖体积已接入定时刷新；构建结束后自动用 lock 生成依赖树 | 下载量只作信息展示，不参与门禁 |
| 2 | 间接依赖约束校验 | ~100% | 新增 commit 级依赖边表，解析 `uv.lock` / `poetry.lock` 约束；新增多版本、声明与解析不一致、跨声明源交集、锁文件边约束审计，并入预检；无 lock 时基于 PyPI metadata 的回退出 info 结论；门禁可按类型配置是否阻断 | 无 |
| 3 | 直观可视化 | ~100% | 健康趋势 Tab 支持 7/30/90 天周期、构建成功率与预检风险摘要、构建结果趋势、预检风险趋势、风险 Top、失败归因摘要、Top 依赖体积/下载量与最近异常；趋势点与异常列表支持跳转体检；组件表增加体积/下载量列；组件历史弹窗增加月度/年度下载量与体积变化趋势图 | 无 |
| 4 | 版本变更时间轴 | ~100% | 时间轴与表格补充镜像体积、构建时长字段，并标注指标异常 | 无 |
| 5 | 工作流+分支提前预检 | ~100% | 顶层共享工作流/分支选择；新增 `GET branch-overview` 自动展示概览；强制重新采集修复；新增以当前分支为 base 的待合入 PR 风险筛查、可选通知与 Check、定时巡检及 PR 证据展开 | 无 |

**计划内整改项已全部实现，待线上验证。**

### 下一步（按优先级）

1. **线上验证**：按部署规范备份后执行 `operations/production/migrate.sh`，验证分支概览、约束冲突、无 lock 回退、回退缓存、依赖树来源标记、指标异常 finding、构建完成后自动预检与门禁可配置阻断的实际效果。
2. **调度任务与自动预检观测**：上线后确认下载量刷新任务与自动预检按预期执行，观察外网与 GitHub 回写的失败率。
3. **后续优化**：按使用反馈调整指标基线阈值、告警级别与依赖树展示细节。
