# 《发布件管理》信息架构重构 · 基线自动化 · 业务挂钩 设计文档

> 状态：设计评审稿
> 适用范围：`发布件管理` 模块整体（一级 5 个 Tab 的信息架构，以及「三方件监控」下的全部能力）
> 关联文档：
> - [release-management-design.md](./release-management-design.md)
> - [release-snapshot-compatibility-design.md](./release-snapshot-compatibility-design.md)

---

## 1. 背景与问题定义

### 1.1 触发点

团队评审后达成共识：

1. 「三方件监控」下做了 6 个小 Tab（版本快照 / 组件概览 / 配套关系 / 门禁 / 失败溯源 / 基线管理），但本质只是**数据汇总展示**，没有和业务流程挂钩。
2. 基线管理是**人工逐组件维护的定死规则**，包管理器、依赖管理器、lock 文件等成熟机制没有被自动利用。上游仓库 `vllm-ascend`（如 `uv.lock`）本身已有成熟的版本约束体系。
3. 设计应回答「收集这些版本/依赖信息是为了做什么、能驱动什么动作」，而不是「页面越多越好」。

### 1.2 现状根因（代码证据）

| 现象 | 根因 | 代码位置 |
| --- | --- | --- |
| 数据只能事后看见 | 三方件检测在「run 同步完成之后」后台补采 | `backend/release_management/collector.py:224`、`:566` |
| 预检不进入流程 | `preflight` 只有手动 POST 接口，未挂 PR/push 事件 | `backend/api/v1/release_management.py:1598` |
| 门禁不阻断 | `decide_gate` 只算结论，未接入 CI Check | `backend/release_management/gate_service.py:130` |
| 基线必然漂移 | `ReleaseThirdPartyBaseline` 人工维护 min/max/approved | `backend/infrastructure/persistence/models/release_management.py` (Baseline 表) |
| 规则写死 | 种子规则硬编码 | `backend/release_management/compat_rule_seed.py` |
| lock 已采集但未提级 | `uv.lock` 仅作为普通来源之一 | `backend/release_management/collector.py:547` |
| 六个 Tab 是同一份数据的六种切面 | IA 按「数据表」而非「业务任务」组织 | `frontend/src/components/release/ThirdPartyTab.tsx:1975-2030` |

### 1.3 核心结论

当前模块是「版本台账」，而不是「发布件准入与归因系统」。要解决的不是删几个 Tab，而是把**信息 → 判定 → 动作**这条链路打通。

---

## 2. 价值定位（先回答"为了什么"）

本模块唯一不可替代的价值，是回答发布件出厂前的三个问题，并对每个问题给出一个可执行动作：

| # | 业务问题 | 系统能力 | 触发的动作 |
| --- | --- | --- | --- |
| Q1 | 这套版本组合能不能跑？ | 配套判定（规则 + 环境 + 置信度） | 放行 / 告警 / 阻断 |
| Q2 | 和上次成功的相比变了什么？ | 快照 diff（版本 + 变体 + 来源） | 定位风险变更、要求复测 |
| Q3 | 炸了该找谁？ | 证据链溯源（快照差异 → 文件行 → commit → PR → 人） | 通知、回滚、加规则 |

**设计判据**：任何一个新页面 / 新 Tab / 新图表，必须能映射到 Q1/Q2/Q3 之一，并说明它驱动哪个动作；否则不做。

### 2.1 非目标

- 不替代 `pip` / `uv` 等依赖求解器；版本一致性交给工具，本系统只做**跨组件语义**（变体、CANN/驱动、ABI、torch↔triton）。
- 不做「追责工具」，溯源输出为「关联变更与责任人候选」，人工确认。
- 不追求采集维度最大化；采集以「能驱动判定」为准。

---

## 3. 设计原则

1. **任务导向，而非数据源导向**：IA 以「一次发布件 / 一次构建」为主线，不以数据库表分 Tab。
2. **机器优先，人只做例外**：能由 lock、依赖求解器、历史绿色构建推导的，绝不让人手工维护。
3. **判定必须能驱动动作**：预检 / 门禁 / 溯源都要落到 CI 和通知，而不是停留在页面。
4. **证据优先**：每条结论带来源、置信度、证据缺口；缺证据就标"候选"，不静默下结论。
5. **默认少、可下钻**：默认页只给风险与结论，明细按需下钻。

---

## 4. 信息架构重构（减法）

### 4.1 一级 Tab 保持 5 个（职责重定义）

保留：`同步管理 / 构建分析 / 多工作流对比 / 三方件监控 / AI 评估`。一级不变，降低迁移成本，但重定义职责：

| 一级 Tab | 重新定位 |
| --- | --- |
| 同步管理 | 数据供给侧（手动/定时/范围同步），是运维入口，不是主视图 |
| 构建分析 | 耗时与失败分析（原有价值） |
| 多工作流对比 | 横向对比 |
| **三方件监控** | **发布件准入与归因中心**（本次重构重点） |
| AI 评估 | 可信度与建议（作为结论视图，不做独立信息源） |

### 4.2 「三方件监控」二级 Tab：6 → 2 + 下钻

**现状（6 个并列切面）**

```
三方件监控
├── 版本快照
├── 组件概览
├── 配套关系
├── 门禁
├── 失败溯源
└── 基线管理（Badge: 20）
```

**目标（2 个主视图 + 2 个下钻态）**

```
三方件监控
├── 发布件体检            ← 默认落地页：Q1 + Q2，面向每次构建/发布件
│     ├─ 结论横幅：pass / warn / block（含可放行性）
│     ├─ 变更区：与上次成功快照的 diff（版本变化 / 变体变化）
│     ├─ 配套区：findings（组件、规则、环境、严重级、置信度）
│     ├─ 来源区：每条版本声明的来源（文件/行/阶段/置信度）
│     └─ 责任区：关联变更 commit / PR / 作者（证据链，缺证据标候选）
├── 基线治理              ← 低频运维页：Q1 的规则与基线来源管理
│     ├─ 基线来源与自动生成状态（lock / 绿色构建 / 人工）
│     ├─ 待晋级项（最近 N 次绿色构建产生的新组合）
│     ├─ 人工语义规则（torch↔triton 等）与信度/有效期
│     └─ 例外与豁免（带审批与到期）
├── （下钻）构建运行详情   ← 从体检/构建分析进入，不单独占 Tab
└── （下钻）失败溯源详情   ← 失败 run 下的证据链，不单独占 Tab
```

要点：
- `版本快照 / 组件概览 / 配套关系` 合并为「发布件体检」内的分区，因为它们本来就是同一快照数据的不同切面。
- `门禁` 从 Tab 降为「体检结论 + CI 联动」，用户不需要单独打开一个页面看判定。
- `失败溯源` 从 Tab 降为「失败 run 详情」里的证据链视图。
- `基线管理` 升级为「基线治理」，且默认只展示**自动生成状态**，人工维护退居次位。

### 4.3 默认落地页的改变

现状默认是「版本快照」列表 + 顶部「选择构建执行」下拉，用户先选构建再看数据——以数据为中心。
目标默认是「发布件体检」，自动选中**最近一次构建**并直接给出 pass/warn/block 与风险摘要——以结论为中心。构建选择器保留在顶部作为上下文切换。

---

## 5. 基线自动化设计

### 5.1 基线来源分层（机器优先）

基线不再是一张手工表，而是由多层来源合成，按优先级消解冲突：

| 优先级 | 来源 | 阶段 | 生成方式 | 说明 |
| --- | --- | --- | --- | --- |
| L1 | `uv.lock` / `poetry.lock` / lock 文件 | resolved | 解析锁文件（已有 `collector.py:547` 采集） | 工具求解决定的**真值**，最高优先 |
| L2 | `pyproject.toml` / `requirements*.txt` / `constraints*.txt` | declared | 解析声明与约束 | 锁文件缺失时使用 |
| L3 | 最近 N 次绿色构建的 `observed` 快照 | observed | 自动统计稳定组合 | 「实际跑通的组合」 |
| L4 | 上游支持矩阵（如 vllm-ascend 官方矩阵） | 外部 | 定时同步 | 跨组件语义 |
| L5 | 人工语义规则 | 人工 | 人工录入 | 仅限工具无法推导的语义约束 |

规则：
- L1 能提供的版本一致性，不再进入人工基线，避免双份维护。
- L2/L1 冲突时以 L1 为准，并记录冲突（声明与实际解析不一致本身就是一个 finding）。
- L3 用于「验证 L1/L2 是否真的跑通」，两者一致 → 高置信度基线。
- L5 只承载**求解器做不了**的跨组件约束：`torch↔triton`、`torch↔torch-npu`、`vllm-ascend↔CANN/Python`、变体 `+cpu/+npu`、ABI、wheel tag、架构。

### 5.2 基线自动生成流程

```
同步构建/PR 文件
  → 解析 lock/约束（L1/L2）→ 得到 declared/resolved 快照
  → 关联最近 N 次绿色构建（L3）
  → 计算稳定组合 & 与上游矩阵比对（L4）
  → 生成「基线候选」
  → 系统自动生效为"软基线"（warn 级），标记来源与置信度
  → 人工仅在「晋级为硬基线 / 添加例外」时介入
```

- **软基线**：自动生成，可直接用于预检告警，无需人工确认。
- **硬基线**：用于 CI 阻断，需在「基线治理」页一键晋级，或满足「连续 N 次绿色 + 与 L1/L4 一致」自动晋级。
- **例外/豁免**：显式记录、带审批人、带到期时间，过期自动失效。

### 5.3 基线对象模型改造

现有 `ReleaseThirdPartyBaseline`（按组件名 + min/max/approved）保留为「人工硬约束」，新增基线「来源/置信度/阶段」维度：

```
基线单元 = {
  component, version, variant,
  stage: declared | resolved | observed,
  source: lockfile | constraints | green_build | upstream_matrix | manual,
  confidence: 0..1,
  effective_from, expires_at,
  level: soft | hard,
  evidence_ref
}
```

判定时按 5.1 优先级选取有效基线；`observed` 与 `resolved` 不一致即产出 finding。

### 5.4 与 `uv.lock`（vllm-ascend12）对齐

- 复用 `dependency_parser.py` / `dependency_resolver.py`，优先读取 `uv.lock` 作为 resolved 真值。
- 对 `uv.lock` 中已锁定的传递依赖，本系统只做**校验与对照**，不重复求解。
- 变体信息（`+cpu`/`+npu`、wheel tag、平台）从 lock 与 pyproject 的 marker 中解析，修复"`2.13.0` 与 `2.13.0+cpu` 判为相同"的问题。

---

## 6. 业务挂钩设计（从"展示"到"流程")

### 6.1 PR / push 预检（事前）

- 触发：GitHub webhook `pull_request`(opened/synchronize) / `push`。
- 输入：head commit 的 `declared`（必要时结合 `resolved`）快照。
- 处理：调用现有 `PreflightService.preflight_by_commit`（`preflight_service`），匹配基线 + 配套规则。
- 输出：GitHub Check Run / PR Comment，结论 `pass / warn / block`，展开为具体组件、规则、证据行。
- 默认 P0 只 `warn`，可配置为 `block`；人工可豁免（label / 审批），留痕。

### 6.2 CI 门禁（事中/准入）

- `gate_service.decide_gate` 的结论接入 CI Check，作为可阻断步骤。
- 阻断条件：`severity ∈ {block}` 且 `env_matched` 且 `confidence ≥ 阈值` 且无有效豁免。
- 引擎异常 fail-open，不误伤正常发布。

### 6.3 构建后自动判定（事后）

- run 完成后生成 `observed` 快照 → 与上次成功快照 diff → 与基线比对。
- 产出 findings 并写入体检单；`predicted=true` 标记与预检一致的项（衡量预检准确率）。

### 6.4 失败自动溯源 + 通知（闭环）

- 失败事件触发溯源：日志特征 → 命中规则 → 快照差异 → 声明文件行 → git blame → commit → PR → 作者。
- 结论推送通知中心 / 关联 PR 作者；证据不足时输出「候选 + 缺口」。
- 人工确认/驳回结果回填，用于规则质量与基线迭代。

### 6.5 基线晋级闭环

- 「基线治理」页展示「最近 N 次绿色构建 → 候选新组合」。
- 一键晋级为软/硬基线；晋级动作即"把跑通的组合固化为下一次的准入标准"，形成正反馈。

---

## 7. 后端改造映射

| 现有位置 | 改造内容 |
| --- | --- |
| `collector.py:224` / `_detect_third_party_bg` | 增加"执行前/PR 阶段"采集入口，阶段标记（declared/resolved/observed） |
| `collector.py:547` `_collect_repository_files` | 将 `uv.lock` 等 lock 提级为 resolved 基线来源 |
| `dependency_parser.py` / `dependency_resolver.py` | 变体、wheel tag、marker、环境约束解析；保留原始行 |
| `third_party_service.py` `get_run_snapshot/get_run_diff` | 输出阶段/变体/来源/置信度；diff 区分版本变化与变体变化 |
| `compat_rule_seed.py` | 由硬编码种子改为「机器推导 + 人工语义」分层，规则带 source/confidence/ttl |
| 新增 `baseline_service.py`（或扩展 `third_party_service`） | 基线来源合成、软/硬分级、自动生成与晋级 |
| `preflight_service.py` | 支持 PR/commit 触发、结果回写 Check Run |
| `gate_service.decide_gate` | 接入 CI gate、豁免校验、fail-open |
| `attribution_service.py` | 失败事件自动触发、证据链、通知 |
| `api/v1/release_management.py` | 新增/调整：体检单聚合接口、基线治理接口、webhook 入口 |
| `infrastructure/persistence/models/release_management.py` | 新增基线来源/分级字段、体检单聚合视图所需字段、豁免表 |

### 7.1 关键接口（新增/调整）

```
GET  /release-management/third-party/inspection?run_id=      # 体检单聚合（结论+diff+findings+来源+责任）
GET  /release-management/baselines/governance                # 基线来源与自动生成状态
GET  /release-management/baselines/candidates                # 待晋级候选
POST /release-management/baselines/promote                   # 晋级软/硬基线
POST /release-management/webhooks/github                     # PR/push 预检入口
GET  /release-management/preflight/{id}/check-run            # 回写状态
```

---

## 8. 前端改造映射

| 现有位置 | 改造内容 |
| --- | --- |
| `ThirdPartyTab.tsx:1975-2030` 二级 Tabs | 6 → 2（发布件体检 / 基线治理），其余转为下钻 |
| `ThirdPartyTab.tsx` 版本快照/组件概览/配套关系 | 合并为「体检单」分区组件 |
| `CompatRulesTab.tsx` | 并入「基线治理」，区分自动/人工来源 |
| `CompatGateTab.tsx` | 删除独立 Tab，结论并入体检横幅 + CI 状态 |
| `CompatAttributionTab.tsx` / 失败溯源 | 转为「失败 run 详情」下钻视图 |
| `CompatPreflightCard.tsx` | 作为体检单顶部结论横幅 |
| `ReleaseManagement.tsx:889` | 三方件 Tab 默认进入「发布件体检」，自动选中最近构建 |

---

## 9. 分阶段实施

### P0：信息架构减法 + 体检单（可看即可判定）
1. 二级 Tab 合并为「发布件体检 / 基线治理」，其余转下钻。
2. 体检单聚合接口 + 前端聚合视图（结论横幅、diff、findings、来源、责任）。
3. diff 区分版本变化与变体变化。
4. 默认落地页改为最近一次构建的体检结论。

### P1：基线自动化（机器优先）
1. `uv.lock`/约束提级为 resolved 基线来源，接入基线合成。
2. 软/硬基线分级 + 自动生成 + 晋级接口与页面。
3. 绿色构建稳定组合（L3）自动产出候选。
4. 规则来源分层（机器推导 + 人工语义），带置信度/有效期。

### P2：业务挂钩（可阻断、可闭环）
1. GitHub webhook：PR/push 预检 → Check Run / PR Comment 回写。
2. 门禁接入 CI 可阻断 + 豁免（审批/到期/fail-open）。
3. 失败自动溯源 + 通知中心推送 + 人工确认回填。
4. 预检准确率与基线质量指标。

### P3：自增强（可选）
1. 历史样本规则挖掘 → draft 规则审核。
2. LLM 辅助修复建议（不自动提交）。
3. 多仓库/多产品线基线继承与覆盖。

---

## 10. 验收标准

1. **IA 精简**：「三方件监控」二级 Tab ≤ 2，且体检单能在一屏内回答 Q1/Q2/Q3。
2. **判定可动作**：一次构建的体检结论明确给出 pass/warn/block 及对应动作（放行/复测/阻断）。
3. **基线自动**：`uv.lock` 存在时，基线以 resolved 为准自动生成，无需人工逐组件维护；人工仅处理例外。
4. **变体正确**：`2.13.0 → 2.13.0+cpu` 被识别为变体变更并给出正确结论。
5. **流程挂钩**：含已知不配套组合的 PR 在执行前收到 Check 结论；可配置阻断。
6. **可溯源**：失败 run 能给出证据链，证据不足时明确标注候选与缺口。
7. **不误伤**：阻断可配置、可豁免、引擎异常 fail-open、留痕。
8. **可回归**：解析器/基线合成/预检/门禁/溯源具备单测与历史样本回放。

---

## 11. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 合并 Tab 后信息密度过高 | 默认给结论，明细下钻；分区折叠 |
| lock 解析覆盖不全 | 以 declared 兜底，标记完整率与证据缺口 |
| 自动基线误纳错误组合 | 软基线只告警；硬基线需晋级或连续绿色 + 上游矩阵一致 |
| 阻断误伤 | 先 warn 后 block；置信度门槛；豁免；灰度 |
| 与 `failure_analysis` 职责重叠 | 明确边界：规则可判定走本模块，开放式分析走 agent |
| 历史数据回填成本 | 新模型双写过渡，旧数据只读展示 |

---

## 12. 关键决策（已定稿）

以下是原「待确认事项」的最优方案定稿，作为实现依据，不再阻塞开发。所有阈值均落库可配置，先按此默认值上线。

### 12.1 阻断级别与豁免流程

| 项 | 决策 |
| --- | --- |
| P0 默认 | 一律 `warn`，不阻断 |
| P2 默认 | 仅 `main` / `release/*` 分支对 `severity=block + env 命中 + confidence ≥ 0.85` 阻断，其余分支 `warn` |
| 豁免方式 | PR 打 `compat-exempt` label + 至少 1 名 reviewer 审批 |
| 豁免时效 | 默认 7 天，到期自动失效；可配置，全量留痕（谁批、何时、原因） |
| 异常策略 | 判定引擎异常 fail-open，绝不误伤正常发布 |
| 人工反馈 | 溯源/预检结论支持「确认 / 驳回」，回填用于规则与基线质量迭代 |

理由：默认 warn 保证不阻塞存量流程；只在最需要保护的主干/发布分支且证据充分时才阻断，兼顾安全与可用。

### 12.2 「最近 N 次绿色构建」口径

| 项 | 决策 |
| --- | --- |
| N | 5 |
| 时间窗 | 30 天，不足 5 次时用实际数量并下调基线置信度 |
| 绿色判定 | `conclusion=success` 且非 `cancelled/timed_out/startup_failure`，且非 flaky 重跑失败；同一 commit 多次取最新一次 |
| 稳定组合 | 组件版本出现在 ≥ 80% 的绿色构建中，才纳入 L3 基线候选 |
| 晋级 | 连续 2 次自动生成结果与 L1/L4 一致 → 可自动晋级硬基线；否则人工一键晋级 |

理由：N=5 在统计稳定性与新鲜度之间平衡；flaky 排除避免把偶发失败当作"不兼容"证据。

### 12.3 首批跨组件语义规则集与上游来源

| 项 | 决策 |
| --- | --- |
| 组件集 | `torch`、`torch-npu`、`triton`、`CANN`、`Python`、`vllm`、`vllm-ascend`、`numpy`、`protobuf`（沿用 `DETECTION_PATTERNS`） |
| 上游矩阵 | vllm-ascend 官方 README/支持矩阵 + PyPI `requires_dist` + `uv.lock`，每日同步 |
| 规则来源标记 | `upstream_matrix` / `pypi_metadata` / `lockfile` / `green_build` / `manual`，均带 `confidence` 与 `expires_at` |
| 人工规则 | 只补充求解器无法表达的语义（变体、ABI、CANN↔torch-npu），需填来源与置信度 |

理由：首批聚焦 vllm-ascend 发布件的核心组件，避免规则库铺得过宽导致维护成本与误报。

### 12.4 体检单默认范围

| 项 | 决策 |
| --- | --- |
| 默认对象 | **最近一次构建**（无论成功/失败，体检都需要看） |
| 上下文切换 | `最近一次` / `最近一个 release 分支` / `自定义 run`（保留现有 RunPicker） |
| 时间窗口 | 不以时间窗为主，以 run 为单位；历史趋势在「构建分析」里看 |
| 对比基线 | 默认对比"上一次成功构建"，无则标记首次 |

理由：体检是"这一次发布件能不能放行"，应以单次构建为主体，而不是拉一个时间窗堆数据。

### 12.5 与通知中心、failure_analysis 边界

| 场景 | 归属 |
| --- | --- |
| 命中基线/配套规则、可结构化判定 | 本模块（preflight / gate / attribution） |
| 开放式根因（非配套类、需日志推理） | `failure_analysis` agent |
| 通知 | 本模块只产出结构化事件（finding / attribution）投递通知中心，由通知中心决定渠道与订阅，本模块不直接发消息 |
| 双向关联 | 同一 run 的 finding 与 failure_analysis 结论互相引用，避免重复分析 |

---

## 13. 溯源展示强化设计（减法后更好）

现状「失败溯源」的详情抽屉内容扎实（结论原因、置信度、作者、评审人、候选 PR、候选提交、证据、反证），但为**平铺分区**，因果关系不直观。减法后不再作为独立 Tab，而是收敛为「证据链」视图，嵌入两个位置，并对展示做增强：

### 13.1 新的承载位置

1. **发布件体检 → 失败证据链分区**：一次构建失败时，直接在该次体检单内展示证据链，无需跳页。
2. **构建运行详情 → 溯源抽屉**：从构建分析/体检下钻，保留现有 Drawer 宽度与全部字段。

两处复用同一个 `EvidenceChain` 组件，避免两套实现。

### 13.2 展示结构（在现有基础上增强）

```
┌ 结论卡 ─────────────────────────────────────────────┐
│ [已确认] torch-npu  置信度 0.86   predicted=true      │
│ 一句话结论：torch 2.13.0 未带 +cpu 变体，与 triton 不配套 │
│ 建议动作：回滚至 2.12.0 / 改用 2.13.0+cpu / 申请豁免     │
└──────────────────────────────────────────────────────┘
┌ 因果时间线（可点击定位）────────────────────────────┐
│ ① 日志症状  → ② 命中规则 → ③ 快照差异 → ④ 声明文件行 │
│ → ⑤ commit → ⑥ PR → ⑦ 作者                            │
└──────────────────────────────────────────────────────┘
┌ 证据 / 反证（左右对照）───────────┐ ┌ 责任人 ────────┐
│ 证据：...                         │ │ 作者 / 评审人   │
│ 反证：...                         │ │ 候选 PR / 提交  │
│ 证据缺口：...                     │ │                │
└───────────────────────────────────┘ └────────────────┘
[ 确认结论 ]  [ 驳回并说明 ]
```

### 13.3 相对现状的增强点

| 增强 | 说明 |
| --- | --- |
| 因果时间线 | 把 7 个证据节点按因果顺序串联，替代平铺分区，点击节点定位原始日志/文件行/commit |
| 结论卡可执行 | 在结论原因旁直接给「建议动作」，从"看结论"升级为"知道怎么做" |
| 证据/反证对照 | 证据与反证并排，缺口显式列出，避免只看支持证据 |
| 预测命中标记 | 与预检一致的项标 `predicted=true`，用于衡量预检准确率 |
| 人工确认闭环 | 「确认 / 驳回」回填规则与基线质量，形成正反馈 |
| 全部字段保留 | authors / reviewers / candidate_prs / candidate_commits / evidence / counter_evidence / verdict_reason / confidence 一个不丢 |

### 13.4 前端改造要求

- 抽取 `EvidenceChain.tsx`（结论卡 + Timeline + 证据/反证对照 + 责任人 + 确认/驳回），供体检单和 run 详情复用。
- 现有 `CompatAttributionTab.tsx` 的 Drawer 内容迁移进 `EvidenceChain`，原文件保留表格作为「风险变更清单」，点击进入证据链。
- 原独立 Tab 从二级导航移除，入口改为：体检单失败分区 + run 详情下钻。
