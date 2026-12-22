# Runner 监控管理设计手册 v1

## 1. 背景与目标

社区 CI 已扩展到 **21 个仓库、234 个 Karmada 联邦 runner**，分布在 14 个物理集群、1488 张 NPU 卡上。当前看板的「资源拓扑」只解决了静态资产展示：

- 能看：集群、机型、卡数、仓库→标签→目标集群。
- 不能看：具体有哪些 runner 实例、当前是否在线/忙碌、正在跑什么 job。
- 不能查：从 runner 跳到 GitHub Actions job、从 job 跳到看板详情、从异常跳到对应集群。
- 不能管：离线、长时间忙碌、队列积压、标签无可用 runner 等异常没有告警。

本手册定义一套可持续演进的 Runner 监控管理方案，目标是让团队可以「看到 runner、查到 job、跳到现场、收到异常」。

## 2. 现状与差距

| 能力 | 现状 | v1 目标 |
|---|---|---|
| 资产台账 | 仓库→标签→集群/芯片 | 补 runner 实例、scale set、资源池 |
| 实时状态 | 只有集群 NPU 水位 | runner 在线/空闲/忙碌/离线、当前 job |
| 队列与调度 | 无 | 排队数、等待时长、标签匹配 |
| 下钻跳转 | 基本无 | runner→Pod、job→GitHub、仓库→CI 看板 |
| 监控告警 | 无 | 离线、busy 超时、队列积压、无空闲 runner |
| 历史趋势 | 仅 NPU 利用率 | runner 数量、忙碌率、排队时长、失败率 |

## 3. 数据源

| 数据源 | 内容 | 现有基础 |
|---|---|---|
| K8s `EphemeralRunner` CRD | runner 实例、状态、jobWorkflowRef | `backend/infrastructure/clients/kubernetes_client.py:list_ephemeral_runners` |
| K8s `RunnerScaleSet` / `RunnerGroup` CRD | scale set、min/max、标签 | 待新增采集 |
| GitHub Actions API | workflow run/job、runner 状态、排队 | `GitHubAPIService`，`CIResult` / `CIJob` |
| `ci_npu_job_facts` | job_url、run_url、queued_at、runner_labels、pool | `CINpuJobFact` 模型 |
| 资源台账 | 仓库、标签、目标集群、芯片 | `backend/resource_dashboard/cluster_inventory.json` |
| 集群配置 | 资源池、台账集群映射 | `KubernetesClusterConfig.inventory_cluster_names` |

说明：

- 现有 `CIJob.runner_name` 与 `runner_labels` 可用于把历史 job 关联到 runner。
- 现有 `CINpuJobFact` 已包含 `queued_at`、`started_at`、`job_url`，可直接做排队时长和跳转。
- GitHub token 复用 `settings.GITHUB_TOKEN`；若需组织级 runner API，需要 `admin:org` 或 `actions:read` 权限，需单独确认。

## 4. 领域模型

### 4.1 RunnerPool（逻辑资源池 / Scale Set）

```jsonc
{
  "pool_id": "vllm-project/vllm-ascend:linux-aarch64-a3-800i",
  "repository": "vllm-project/vllm-ascend",
  "scale_set_name": "linux-aarch64-a3-800i-feds-{2,4,8,16}",
  "labels": ["linux-aarch64-a3-800i-2", "..."],
  "chip_family": "A3",
  "target_clusters": ["aiframework", "cn12-001", "mind-third-ci"],
  "min_runners": 0,
  "max_runners": 16,
  "desired_replicas": 4,
  "current_replicas": 3
}
```

### 4.2 RunnerInstance（实例）

```jsonc
{
  "runner_id": "aiframework/runner-abc12",
  "runner_name": "runner-abc12",
  "pool_id": "vllm-project/vllm-ascend:linux-aarch64-a3-800i",
  "cluster_name": "aiframework",
  "namespace": "arc-runners",
  "status": "busy",              // idle | busy | offline | unknown
  "pod_name": "runner-abc12",
  "node_name": "node-17",
  "current_job": {
    "job_id": 123456,
    "run_id": 987654,
    "repository": "vllm-project/vllm-ascend",
    "workflow_name": "Nightly",
    "job_name": "test-a3",
    "job_url": "https://github.com/.../actions/runs/987654/job/123456"
  },
  "last_seen_at": "2026-12-22T10:00:00+08:00"
}
```

### 4.3 RunnerHealthSnapshot（健康快照，按分钟/小时聚合）

```jsonc
{
  "pool_id": "...",
  "captured_at": "2026-12-22T10:00:00+08:00",
  "idle": 2,
  "busy": 6,
  "offline": 1,
  "queued_jobs": 3,
  "avg_queue_seconds": 180,
  "utilization": 0.75
}
```

### 4.4 状态机

```text
unknown → idle → busy → idle
   │        │       │
   └────────┴───────┴→ offline（心跳超时 / CRD 删除 / Pod 终止）
```

判定规则：

- `busy`：CRD status 或 GitHub runner `busy=true`，且存在 jobWorkflowRef。
- `idle`：实例存在、无当前 job、最近心跳正常。
- `offline`：超过 `RUNNER_OFFLINE_THRESHOLD`（默认 5 分钟）无心跳或 Pod 已终止。
- `unknown`：采集失败或字段缺失。

## 5. API 设计

统一前缀：`/api/v1/runners`。

### 5.1 GET `/overview`

统计卡 + 状态分布 + Top 异常。

```jsonc
{
  "generated_at": "...",
  "totals": {"pools": 65, "runners": 234, "idle": 40, "busy": 150, "offline": 4, "queued_jobs": 12},
  "by_cluster": [{"cluster_name": "aiframework", "idle": 3, "busy": 9, "offline": 0}],
  "by_chip_family": [{"chip_family": "A3", "runners": 120, "busy": 90}],
  "top_busy_pools": [{"pool_id": "...", "utilization": 0.95}],
  "top_queue_pools": [{"pool_id": "...", "queued_jobs": 8, "avg_queue_seconds": 420}]
}
```

### 5.2 GET `/pools`

支持 `repository`、`chip_family`、`cluster`、`labels` 过滤。

### 5.3 GET `/pools/{pool_id}`

返回 pool 详情、实例列表、最近 job、24h 趋势。

### 5.4 GET `/instances`

支持 `status`、`repository`、`pool_id`、`cluster`、`label` 过滤与分页。

### 5.5 GET `/instances/{runner_id}`

返回实例详情、当前 job、最近 20 个 job、Pod/节点信息、事件时间线。

### 5.6 GET `/jobs?runner_id=&repository=&status=`

基于 `CIJob` / `CINpuJobFact` 查询历史 job，返回可直接跳转的 `job_url`。

### 5.7 POST `/sync`

管理员触发一次采集（K8s CRD + GitHub），返回采集结果与失败集群。

## 6. 前端信息架构

新增一级菜单：**Runner 管理**（位于 CI 看板与资源看板之间）。

```text
Runner 管理
├── 总览（Overview）
├── Runner 实例（Instances）
├── 资源池 / Scale Set（Pools）
├── 队列与任务（Jobs）
└── 告警（Alerts）
```

### 6.1 总览页

- 统计卡：Runner 总数、空闲、忙碌、离线、排队 Job。
- 状态分布图：按集群、芯片族、仓库。
- Top 列表：最忙资源池、排队最长资源池、离线实例。
- 每项可点击进入筛选后的实例/资源池列表。

### 6.2 Runner 实例页

表格列：

| 列 | 说明 | 跳转 |
|---|---|---|
| Runner | 名称 + 状态标签 | 详情页 |
| 资源池 | scale set | 资源池详情 |
| 仓库 | repository | CI 看板筛选 |
| 集群 | 物理集群 | 资源拓扑定位 |
| 当前 Job | job 名称 | GitHub Actions job |
| 状态 | idle/busy/offline | 状态筛选 |
| 最近心跳 | 时间 | - |

支持：状态、仓库、集群、标签、关键字筛选。

### 6.3 Runner 详情页

- 基本信息：名称、资源池、集群、命名空间、Pod、节点、创建时间。
- 当前任务：仓库、workflow、job、开始时间、已运行时长、GitHub 链接。
- 最近任务：最近 20 条，含结论、耗时。
- 事件时间线：创建、绑定 job、完成、离线。
- 快捷跳转：GitHub job、CI Job 详情、集群资源拓扑、Pod 日志（后续）。

### 6.4 队列与任务页

- 按仓库/标签/资源池查看排队中 job。
- 展示排队时长、目标标签、匹配到的资源池。
- 点击跳到 GitHub run/job 或看板 `ci/jobs/:jobId`。

### 6.5 告警页

规则建议：

| 规则 | 条件 |
|---|---|
| Runner 离线 | offline 持续 > 5 分钟 |
| 长时间忙碌 | busy 持续 > 阈值（按仓库配置） |
| 队列积压 | queued_jobs > 阈值持续 > 10 分钟 |
| 无空闲 runner | pool idle=0 且 queued_jobs>0 |
| 资源池异常 | desired_replicas 与 current_replicas 偏差过大 |

## 7. 跳转规则（必须落地）

| 来源 | 目标 | URL |
|---|---|---|
| Runner 当前 Job | GitHub Actions | `job_url` |
| Runner 当前 Job | 看板 Job 详情 | `/ci/jobs/{jobId}` |
| 仓库 | CI 看板 | `/ci?repository={repo}` |
| 集群 | 资源拓扑 | `/resources?tab=inventory&cluster={name}` |
| 资源池 | 过滤实例列表 | `/runners/instances?pool_id={id}` |
| 告警 | 对应实例/资源池 | 告警记录内直接跳转 |

## 8. 分阶段实施

### P0 设计（本手册）

- 确认数据源、权限、字段口径。
- 确认页面信息架构与跳转规则。

### P1 Runner 实例可见（优先）

- 后端新增 `/runners/instances`、`/runners/instances/{id}`。
- 采集 K8s `EphemeralRunner`，关联 `CIJob` 当前/最近 job。
- 前端新增 Runner 实例页 + 详情页 + GitHub/CI 跳转。
- 验收：能看到每个实例状态、当前 job，并能一键跳转。

### P2 总览与资源池

- 新增 `/runners/overview`、`/runners/pools`。
- Runner 健康快照落库，支持 24h/7d 趋势。
- 验收：能看到空闲/忙碌/离线分布和 Top 排队。

### P3 告警

- 接入现有告警规则体系，新增 Runner 规则类型。
- 验收：离线、busy 超时、队列积压能产生告警。

### P4 容量与优化

- 标签匹配分析、资源池容量建议、闲置识别。
- 验收：能输出“某标签长期排队但空闲 runner 多”等结论。

## 9. 数据库设计（P2 起）

```sql
runner_pools(
  id, repository, scale_set_name, labels_json, chip_family,
  target_clusters_json, current_replicas, desired_replicas, updated_at
)

runner_instances(
  id, runner_name, pool_id, cluster_name, namespace,
  status, pod_name, node_name, current_job_id,
  last_seen_at, created_at, updated_at
)

runner_health_snapshots(
  id, pool_id, captured_at, idle, busy, offline,
  queued_jobs, avg_queue_seconds, utilization
)

runner_alert_events(
  id, rule_type, pool_id, runner_name, message,
  status, fired_at, resolved_at
)
```

## 10. 权限与风险

| 风险 | 对策 |
|---|---|
| GitHub token 权限不足 | 先只读 `actions:read`；组织 runner 需单独授权 |
| K8s CRD 字段不稳定 | 采集层做字段兼容，缺失置 unknown |
| 多集群采集慢 | 并发采集 + 超时 + 失败集群单独标记 |
| 状态抖动 | 引入连续采样窗口，避免瞬时误报 |
| 数据量增长 | 快照按小时聚合，明细按保留期清理 |

## 11. 验收标准（v1）

- 可以看到全部 runner 实例，状态、资源池、集群、当前 job 完整。
- 任意 runner 可跳到 GitHub job 与看板 CI Job。
- 可按仓库、标签、集群、状态筛选。
- 总览能看到空闲/忙碌/离线/排队数量。
- 离线与队列积压能产生告警。
- 原有资源看板、CI 看板功能不受影响。
