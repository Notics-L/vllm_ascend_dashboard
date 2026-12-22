# 集群资源台账与联邦路由设计手册

## 1. 背景与目标

导师提供的两个页面：

- `https://ascend-gha-runners.github.io/docs/Cluster/`：Cluster Map，展示「集群 → 机型 → 节点/卡数」以及「项目 → Karmada runner 标签 → 目标集群/芯片」。
- `https://ascend-gha-runners.github.io/docs/cluster-resources/`：Cluster Resources，展示「集群 × 芯片」资源矩阵（单元格为 `机器台数 / NPU 卡数`）、合计行列，以及按仓库查询联邦路由资源池。

本仓库已有 `资源看板`（`frontend/src/pages/ResourceDashboard.tsx`）是**实时 K8s 监控视角**：集群汇总、NPU 利用率趋势、节点/Pod 明细、机器利用率汇总，数据来自 `KubernetesClusterConfig` 的 kubeconfig 实时拉取与 `ResourceNpuMetrics` / `ResourceNodeMetrics` 快照。

两者是互补关系：

| 维度 | 现有资源看板 | 新增资源拓扑（本设计） |
| --- | --- | --- |
| 回答的问题 | 现在用了多少 | 总共有什么、在哪、归谁用 |
| 数据性质 | 动态、分钟级 | 静态台账 + 联邦路由 |
| 数据来源 | K8s API / 指标快照 | 盘点清单（YAML/JSON） |
| 更新频率 | 60s 轮询 | 按盘点周期同步 |

目标：在「资源看板」中新增「资源拓扑」Tab，提供统计卡、集群/机型明细、集群 × 芯片矩阵、仓库路由查询，并与现有集群配置保持可关联。

## 2. 非目标

- 不替换现有实时看板。
- 不在本期引入 Karmada API 实时查询，路由数据先以盘点清单为准。
- 不在本期做跨系统写操作，所有数据只读。
- 不直接修改生产数据库表结构（遵守 `AGENTS.md`）。

## 3. 总体方案

采用「版本化清单 + 后端聚合 + 前端只读展示」：

1. **数据源**：`backend/resource_dashboard/cluster_inventory.json`，由人工/脚本维护，内容对应 Cluster Map 与 Cluster Resources 的盘点结果。
2. **后端服务**：`backend/resource_dashboard/cluster_inventory.py` 读取清单，完成统计、矩阵聚合、仓库过滤与目标集群资源汇总。
3. **API**：在已有 `/api/v1/resource-dashboard` 路由下新增两个只读接口。
4. **前端**：新增 `ResourceInventoryTab` 组件，挂到 `ResourceDashboard` 的 Tabs 中。

选择 JSON 清单而非新建数据库表的原因：

- 本期数据是**低频变化的资产台账**，不需要事务和并发写。
- 避免新增迁移脚本带来的生产变更风险，符合「最小闭环先行」。
- 后续如需多人维护，可平滑迁移到 `resource_cluster_inventory` / `resource_runner_route` 两张表，API 契约不变。

## 4. 数据模型（清单格式）

```jsonc
{
  "generated_at": "2026-12-17T11:19:00+08:00",
  "physical_inventory_at": "2026-12-16",
  "clusters": [
    {
      "cluster_name": "cn12-001",
      "region": "华北三",
      "alias": "ascend-cn12-001-cluster",
      "models": [
        {
          "model": "Atlas 800I A3 (910C, 560T)",
          "architecture": "arm64",
          "chip_family": "A3",
          "chip_variant": "a3",
          "nodes": 12,
          "cards_per_node": 16,
          "cards": 192,
          "karmada_member": true
        }
      ]
    }
  ],
  "repositories": [
    {
      "repository": "vllm-project/vllm-ascend",
      "label": "linux-aarch64-a3-{2,4,8,16}",
      "scale_set_name": "linux-aarch64-a3-vllm-ascend-fed-{2,4,8,16}",
      "target_clusters": ["aiframework", "cn12-001", "mind-third-ci"],
      "chip_types": ["910C 800I"],
      "runner_count": 4
    }
  ]
}
```

字段约定：

- `chip_family`：`A2` / `A3` / `A5` / `310P`，用于矩阵分组表头。
- `chip_variant`：`a2b1` / `a2b2` / `a2b3` / `a2b4` / `a3` / `a5-950pr` / `a5-950dt` / `310p3`，矩阵列唯一键。
- `karmada_member`：是否参与 Karmada 联邦；`false` 在矩阵中置灰。
- `target_clusters`：路由可达的物理集群名。
- `chip_types`：路由接受的芯片标签，用于匹配目标集群的 `models`。

## 5. API 设计

统一前缀：`/api/v1/resource-dashboard`（沿用现有路由与鉴权 `CurrentUser`）。

### 5.1 GET `/inventory`

返回统计卡、集群明细、矩阵与仓库列表。

响应要点：

```jsonc
{
  "generated_at": "...",
  "physical_inventory_at": "2026-12-16",
  "stats": {"clusters": 14, "nodes": 132, "cards": 1488, "models": 13, "projects": 21, "runners": 234},
  "clusters": [{"cluster_name": "...", "region": "...", "alias": "...", "models": [...]}],
  "matrix": {
    "columns": [{"key": "a2b1", "family": "A2", "label": "910B1"}],
    "rows": [{"cluster_name": "...", "region": "...", "cells": {"a2b1": {"nodes": 4, "cards": 32, "karmada_member": true}}, "total_nodes": 11, "total_cards": 88}],
    "totals": {"cells": {...}, "total_nodes": 132, "total_cards": 1488}
  },
  "repositories": ["Ascend/pytorch"]
}
```

集群配置新增 `inventory_cluster_names`（逗号分隔的台账集群名/别名），用于显式把资源池实时快照映射到物理集群；未配置时退回名称/别名与芯片族启发式匹配。

`/inventory` 默认 `include_live=true`，会读取 `resource_npu_metrics` 每个集群最新快照，按集群名或别名匹配后写入 `clusters[].live` 与 `matrix.rows[].live`；匹配不到时 `live=null`，不影响静态台账。字段包含 `npu_total / npu_used / npu_available / utilization / executing_pods_count / collected_at / matched_by`。

### 5.2 GET `/inventory/routes?repository=`

按仓库子串过滤（忽略大小写），返回每条路由及其在目标集群内的可用资源汇总（按 `chip_types` 匹配）。

```jsonc
{
  "repository": "vllm",
  "total": 16,
  "routes": [
    {
      "repository": "vllm-project/vllm-ascend",
      "label": "linux-aarch64-a3-{2,4,8,16}",
      "scale_set_name": "...",
      "target_clusters": ["aiframework", "cn12-001", "mind-third-ci"],
      "chip_types": ["910C 800I"],
      "runner_count": 4,
      "available_nodes": 28,
      "available_cards": 448
    }
  ]
}
```

匹配规则：

- `910B1/2/3/4/4-1` → `a2b1..a2b4`
- `910C` / `800I` / `800T` → `a3`
- `950PR` → `a5-950pr`
- `950DT` → `a5-950dt`
- `310P3` → `310p3`
- 只汇总 `target_clusters` 内且在清单中存在的机型卡片。

### 5.3 POST `/inventory/refresh`（管理员）

从上游快照（默认 `ascend-gha-runners/docs` 的 `docs/assets/cluster-resources.json`，可用环境变量 `CLUSTER_INVENTORY_SOURCE_URL` 覆盖）重新拉取并转换台账：

- 转换时保留本地已维护的地域、名称别名、机型名与架构。
- 以原子写方式覆盖 `backend/resource_dashboard/cluster_inventory.json`，并清空进程内缓存。
- 失败返回 `502`，本地旧台账继续可用。

也可通过脚本离线刷新：

```bash
python scripts/sync_cluster_inventory.py
```

## 6. 前端设计

### 6.1 入口

`ResourceDashboard` 新增 Tab：

```text
实时看板 | NPU 趋势 | NPU 卡占用趋势 | NPU 排队与需求 | 资源拓扑
```

### 6.2 布局

1. **统计卡**：集群、NPU 节点、NPU 卡、机型、项目、Runners，共 6 张 `Statistic`。
2. **集群 × 芯片矩阵**：
   - 采用 antd `Table`，首列固定（集群 + 地域）。
   - 列按 `A2 / A3 / A5 / 310P` 分组，通过列 `title` 与 `children` 实现两级表头。
   - 单元格展示 `台数 / 卡数`；`karmada_member=false` 或全 0 使用灰色 `–`。
   - 集群名下方叠加实时快照：利用率标签 + 空闲卡数，悬停显示已用/总量、执行中 Pod 与采集时间。
   - `summary` 渲染底部合计行。
3. **集群/机型明细**：可展开 `Table`，列 `Model / Arch / Nodes / Cards per node / Cards / 联邦`。
4. **仓库路由查询**：`Select`（showSearch）+ 结果表，展示仓库、runner 标签、scale set、目标集群、芯片、可用机器/卡数。

### 6.3 交互与降级

- 首次进入懒加载（`useQuery`，`staleTime` 5 分钟），避免实时 Dashboard 首屏变慢。
- 接口失败展示 `Alert` + 重试按钮，不影响其它 Tab。
- 矩阵列宽固定，移动端横向滚动。

## 7. 目录与文件变更

| 文件 | 变更 |
| --- | --- |
| `backend/resource_dashboard/cluster_inventory.json` | 新增盘点清单 |
| `backend/resource_dashboard/cluster_inventory.py` | 新增读取与聚合服务 |
| `backend/contracts/schemas/resource_dashboard.py` | 新增 Pydantic 响应模型 |
| `backend/contracts/schemas/__init__.py` | 导出新模型 |
| `backend/api/v1/resource_dashboard.py` | 新增两个只读接口 |
| `database/migrations/resource_dashboard_inventory_alias.py` | 集群配置新增台账别名列 |
| `frontend/src/services/resourceDashboard.ts` | 新增类型与请求方法 |
| `frontend/src/pages/resource-inventory/ResourceInventoryTab.tsx` | 新增页面组件 |
| `frontend/src/pages/ResourceDashboard.tsx` | 新增 Tab 挂载 |

## 8. 实施步骤

1. 设计手册评审（本文档）。
2. 落盘点清单与服务，先保证后端单测可直接验证矩阵与路由聚合。
3. 增加 schema 与 API，确认 OpenAPI 输出与鉴权一致。
4. 前端服务层与组件，接入 Tab。
5. 验证：后端 `uv run pytest` + `uv run ruff check .`；前端 `pnpm build` / `pnpm lint`。
6. 后续阶段：将矩阵单元格叠加实时 NPU 利用率；迁移到数据库表并做管理端编辑；把 `scripts/sync_cluster_inventory.py` 接入定时任务。

## 9. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 台账与真实资源漂移 | 清单标注盘点时间；后续加自动同步任务 |
| 集群名与现有 `KubernetesClusterConfig` 不一致 | 本期不做强关联，矩阵独立展示；后续用别名映射 |
| 仓库/标签格式变化 | 后端按子串与芯片标签解析，不硬编码单个仓库 |
| 清单文件误改 | 纳入代码评审；JSON 加载失败时接口返回空数据并记录日志 |

## 10. 验收标准

- `/api/v1/resource-dashboard/inventory` 返回 14 集群、132 节点、1488 卡、13 机型、21 项目、234 runners。
- 矩阵行列合计与清单一致（132 / 1488）。
- 查询 `vllm` 能返回 `vllm-project/vllm-ascend` 等路由，并给出目标集群可用机器/卡数。
- 新 Tab 不影响现有四个 Tab 的加载与错误处理。
