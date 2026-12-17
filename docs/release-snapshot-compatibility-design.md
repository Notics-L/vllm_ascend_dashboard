# 《发布件管理》版本快照：配套关系预检与失败溯源设计

> 状态：设计评审稿  
> 适用范围：`发布件管理` 模块的 `版本快照` 能力升级  
> 关联文档：[release-management-design.md](./release-management-design.md)

---

## 1. 背景与现状

### 1.1 现有能力

当前 `版本快照` 已经具备较完整的信息收集能力：

| 维度 | 现状实现 |
| --- | --- |
| 数据来源 | GitHub Actions Job 日志、仓库 `requirements*.txt` / `pyproject.toml` / `Dockerfile*`、PyPI 依赖树解析、人工维护的基线 |
| 采集入口 | `backend/release_management/collector.py` → `_detect_third_party` / `_collect_repository_files` |
| 解析归一 | `backend/release_management/dependency_parser.py`、`third_party_service.py` 的 `normalize_version` / `split_artifact_version` |
| 快照与差异 | `ThirdPartyService.get_run_snapshot` / `get_run_diff` |
| 合规检查 | 单个组件对 `ReleaseThirdPartyBaseline` 的纵向版本范围校验 |
| 展示 | `frontend/src/components/release/ThirdPartyTab.tsx`：版本快照、组件概览、基线管理 |
| 接口 | `backend/api/v1/release_management.py` 中 `third-party/run-snapshot`、`run-diff`、`compliance` 等 |

### 1.2 评审暴露出的核心缺口

1. **只能“事后看见”，不能“事前预防”**
   - 仓库文件、依赖约束属于执行前即可感知的信息，但目前只在 run 同步后随日志一起采集。
   - 没有在 PR / push 阶段做配套关系预检，问题只能等构建失败后暴露。

2. **只有“单组件基线”，没有“组件间配套关系”**
   - 现有 `baseline_status` 只判断某个组件版本是否落在批准范围内（纵向合规）。
   - 无法表达 `torch ↔ triton`、`torch ↔ torch-npu`、`vllm-ascend ↔ CANN/Python/PTA` 这类横向配套约束。
   - 对 `+cpu`、`+npu`、ABI、wheel tag、Python 版本、架构等**变体维度**没有建模。

3. **采集来源有，但缺少来源治理**
   - 日志、仓库文件、依赖树、基线之间没有统一的优先级、置信度、时效和冲突消解策略。
   - 同一组件多来源版本冲突时，当前仅按“最高版本”取主版本，可能掩盖真实不配套问题。
   - 缺少快照的完整性、覆盖率、新鲜度指标。

4. **失败后无法自动溯源到 PR / 提交人**
   - 现有 `failure_analysis` 模块具备 commit/PR 调查能力，但与 `版本快照` 未打通。
   - 配套失败发生后，需要人工在日志、仓库、commit 区间之间来回排查，无法直接回答“和哪个 PR 有关、和谁有关”。

### 1.3 典型问题：torch 与 triton 不配套

以 GitHub Actions run `49507441362` 为例：构建失败原因是 torch 与 triton 不配套；在配套仓库中通过提交 `d027b4b0` 将 `torch==2.13.0` 改为 `torch==2.13.0+cpu` 后恢复。

该案例说明三个关键事实：

1. **版本号相等不等于配套匹配**：`2.13.0` 与 `2.13.0+cpu` 在归一化版本上相同，但构建变体不同，配套结论可能相反。
2. **问题可以在执行前发现**：依赖声明文件在 PR 阶段就存在，只要规则库能表达“变体/ABI/平台约束”，就能提前拦截。
3. **责任可追溯**：版本的引入必然对应某次文件改动，可通过“失败症状 → 快照差异 → 变更文件 → commit → PR → 作者”形成证据链。

---

## 2. 目标与非目标

### 2.1 目标

1. **提前感知**：在 PR / push / 手动触发阶段生成“声明态快照”并完成配套关系预检，输出通过 / 警告 / 阻断结论。
2. **可判定**：建立可维护的配套关系知识库，支持版本、变体、环境多维约束，能给出结构化、可解释的判定结果。
3. **可溯源**：配套失败或被拦截时，自动定位到相关组件、规则、变更文件、commit、PR 和提交人，并给出置信度与证据链。
4. **更可信**：统一多源采集的来源登记、优先级、置信度、时效、冲突消解与数据质量监控，快照可复现、可审计。
5. **可联动**：与现有 `版本快照`、`基线管理`、`failure_analysis`、通知中心、CI 看板打通，不重复建设。

### 2.2 非目标

- 不替代完整依赖求解器（如 pip / uv resolver），只做发布件配套关系的**规则判定与风险提示**。
- 不自动修改代码或依赖版本（可在 P2 提供修复建议，但不自动提交）。
- 不把“追责”做成惩罚工具，输出定位为“关联变更与责任人”，最终以人工确认为准。

---

## 3. 核心设计理念

### 3.1 从“版本清单”升级为“分阶段可判定快照”

一个发布件快照不再只是一组 `name → version`，而是分三个阶段、带来源与置信度的结构化对象：

| 阶段 | 名称 | 数据来源 | 用途 |
| --- | --- | --- | --- |
| `declared` | 声明态 | 仓库 `requirements` / `pyproject` / `Dockerfile` / workflow / 约束文件 | PR 阶段预检、提前预防 |
| `resolved` | 解析态 | lock 文件、`pip freeze`、依赖树解析、wheel 元数据 | 校验声明是否可落地 |
| `observed` | 观测态 | 构建日志、安装日志、镜像/环境清单 | 失败复盘、真实环境确认 |

判定优先级：`observed > resolved > declared`；预检阶段使用 `declared`，能将 `resolved` 纳入时优先使用 `resolved`。

### 3.2 配套关系不是布尔值，而是“规则 + 环境 + 置信度”

一条配套关系至少包含：

```
(组件A, 版本/变体约束) --relation--> (组件B, 版本/变体约束)
+ 环境约束（python / arch / os / cann / device / build variant）
+ 结论（requires / conflicts / tested_with / resolves_to）
+ 严重级别（block / warn / info）
+ 规则来源 + 置信度 + 有效期
```

只有 `环境命中 + 规则有效 + 置信度达标` 时才允许阻断。

### 3.3 证据优先的溯源

溯源必须形成闭环证据链，禁止仅凭版本差异直接点名 PR：

```
失败症状/日志特征
  → 命中的配套规则
  → 观测态与上一次成功快照的差异组件
  → 组件对应的声明文件与行号
  → git blame / diff 定位 commit
  → commit 关联 PR、作者、评审人
  → 反向核验（环境是否命中、是否被后续修复、是否有反证）
```

证据链不闭合时，只输出“候选 / 待人工确认”，并标注证据缺口。

---

## 4. 总体架构

```
┌─────────────────────────────────────────────────────────────────────┐
│                         数据源（多源、多阶段）                        │
│  GitHub Repo Tree │ PR/Commit │ Actions Log │ 镜像/环境清单           │
│  上游支持矩阵 │ PyPI 元数据 │ 人工基线 │ 历史失败签名                  │
└───────────────┬─────────────────────────────────────────────────────┘
                │ Source Adapter（来源登记 / 优先级 / 置信度 / TTL）
                ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Normalizer：组件规范化 / PEP440 / 变体(+cpu,+npu) / wheel tag / 环境 │
└───────────────┬─────────────────────────────────────────────────────┘
                ▼
┌──────────────────────────┐      ┌───────────────────────────────────┐
│ Snapshot Builder          │      │ Compatibility Rule Store          │
│ declared / resolved /     │◄────►│ 规则 CRUD / 导入 / 挖掘 / 生命周期 │
│ observed + provenance     │      └───────────────────────────────────┘
└───────────────┬──────────┘                      │
                ▼                                 ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Compatibility Engine：规则匹配 → 环境求值 → 冲突消解 → findings       │
└───────────────┬─────────────────────────────────────────────────────┘
                ▼
┌───────────────────────┐   ┌───────────────────────┐   ┌─────────────┐
│ Preflight Gate        │   │ In-flight / Post-run  │   │ Attribution │
│ PR 预检 / 阻断策略     │   │ 日志观测 / 失败关联     │   │ 证据链/责任 │
└───────────┬───────────┘   └───────────┬───────────┘   └──────┬──────┘
            └───────────────┬───────────┴──────────────────────┘
                            ▼
              API / 前端（版本快照、配套关系、溯源）/ 通知
```

### 4.1 模块划分（后端新增/改造）

| 模块 | 职责 | 说明 |
| --- | --- | --- |
| `release_management/source_registry.py` | 来源登记、优先级、置信度、TTL | 新增 |
| `release_management/compat_engine.py` | 规则模型、匹配、环境求值、冲突消解 | 新增 |
| `release_management/preflight_service.py` | 预检编排、结论生成、阻断策略 | 新增 |
| `release_management/attribution_service.py` | 失败溯源证据链、PR/作者定位 | 新增，复用 failure_analysis 能力 |
| `release_management/snapshot_builder.py` | 三阶段快照构建与合并 | 新增 |
| `release_management/dependency_parser.py` | 增加变体、wheel tag、环境约束解析 | 改造 |
| `release_management/collector.py` | 增加执行前采集、阶段标记、来源登记 | 改造 |
| `release_management/third_party_service.py` | 快照输出增加配套结论与来源明细 | 改造 |
| `release_management/rule_mining.py` | 历史成功/失败样本挖掘候选规则 | 新增（P1/P2） |
| `infrastructure/persistence/models/release_management.py` | 新增表模型 | 改造 |
| `api/v1/release_management.py` | 新增规则、预检、溯源、数据质量接口 | 改造 |
| `frontend/src/components/release/ThirdPartyTab.tsx` | 增加配套关系、预检、溯源视图 | 改造 |

---

## 5. 数据来源与准确性治理（对应建议 3）

### 5.1 来源清单与优先级

| 来源 | 阶段 | 可信度 | 采集方式 | 说明 |
| --- | --- | --- | --- | --- |
| 人工基线 / 已审核规则 | 全阶段 | 最高 | 人工维护、Excel 导入 | 覆盖优先 |
| 上游官方支持矩阵 | declared | 高 | 定时同步上游文档/CI | vllm-ascend、torch-npu、CANN 等 |
| 包元数据（Requires-Dist / Requires-Python / wheel tag） | declared/resolved | 高 | PyPI / 本地 wheel | 提供依赖与平台约束 |
| 约束文件 / lock 文件 | resolved | 高 | 仓库文件 | `constraints.txt`、`uv.lock`、`poetry.lock` |
| 仓库声明文件 | declared | 中高 | 仓库 tree + 文件内容 | requirements / pyproject / Dockerfile |
| 构建日志实际安装版本 | observed | 中高 | Actions Job 日志 | 以实际安装为准，但受日志截断影响 |
| 镜像 / 环境清单 | observed | 高 | `pip freeze`、镜像检查 | 需要构建产物或专门步骤 |
| 历史失败签名 | 全阶段 | 中 | 失败样本挖掘 | 用于告警与候选规则 |
| 人工临时输入 | 全阶段 | 低 | 页面录入 | 必须标注来源与操作人 |

### 5.2 来源登记与快照可追溯

每个快照条目保留完整 provenance：

```json
{
  "component": "torch",
  "version": "2.13.0",
  "normalized_version": "2.13.0",
  "variant": "cpu",
  "phase": "declared",
  "confidence": 0.95,
  "sources": [
    {
      "source_type": "requirements",
      "source_file": "requirements.txt",
      "source_line": "torch==2.13.0+cpu",
      "commit_sha": "d027b4b0...",
      "collected_at": "2026-12-16T10:00:00Z",
      "confidence": 0.95
    }
  ]
}
```

### 5.3 冲突消解规则

当同一组件在同一阶段出现多个版本/变体时：

1. **精确来源优先**：人工审核 > lock/约束文件 > 声明文件 > 日志推断。
2. **阶段优先**：`observed > resolved > declared`，但跨阶段差异不直接判定违规，而是标记 `phase_mismatch`。
3. **变体保留**：`2.13.0`、`2.13.0+cpu`、`2.13.0+npu` 视为**同版本不同变体**，不得按最高版本简单覆盖；分别保留并标记 `variant_conflict`。
4. **无法消解时输出冲突项**：`version_conflict=true` + 全部候选来源，交由预检/人工判断，不静默选一个。
5. **可信度门槛**：低于阈值（建议 0.6）的来源只作为线索，不进入阻断判定。

### 5.4 数据质量指标

新增数据质量面板与接口，至少包含：

- 快照完整率：关键组件（torch / torch-npu / triton / CANN / Python / vllm-ascend）覆盖率。
- 来源覆盖率：声明 / 解析 / 观测三阶段是否齐全。
- 冲突率：同组件多版本、多变体比例。
- 新鲜度：上游规则、基线、矩阵最近更新时间。
- 规则有效率：过期、未审核、冲突规则数量。
- 预检准确率：预检阻断后实际失败的比例、预检通过后失败的反例。

---

## 6. 配套关系知识库（对应建议 1）

### 6.1 规则模型

新增 `release_compat_rules` 表（详见第 10 节 DDL）。

关键字段说明：

| 字段 | 说明 |
| --- | --- |
| `left_component` / `left_constraint` | 左组件及版本/变体约束，如 `torch` / `==2.13.0` |
| `right_component` / `right_constraint` | 右组件及约束，如 `triton` / `>=3.2,<3.3` |
| `relation` | `requires` / `conflicts` / `tested_with` / `resolves_to` |
| `env_constraints` | JSON：`python`、`arch`、`os`、`cann`、`device`、`build_variant` |
| `severity` | `block` / `warn` / `info` |
| `source` | `manual` / `upstream_matrix` / `package_metadata` / `ci_known_good` / `failure_mining` |
| `source_ref` | 上游文档 URL、PR、commit、样本 run |
| `confidence` | 0~1 |
| `effective_from` / `effective_to` | 生效区间 |
| `enabled` | 是否启用 |

### 6.2 规则表达示例

```text
# 变体必须匹配运行环境
torch ==2.13.0  requires  build_variant == env.build_variant

# torch 与 triton 的配套
torch ==2.13.0  requires  triton >=3.2,<3.3   env: python>=3.10, arch=aarch64

# torch-npu 与 CANN / Python
torch-npu ==2.13.0  requires  CANN ==8.1.RC1  env: python>=3.10,<3.12
torch-npu ==2.13.0  requires  python >=3.10,<3.12

# vllm-ascend 版本组合
vllm-ascend ==0.11.0  requires  vllm ==0.11.0
vllm-ascend ==0.11.0  requires  torch-npu ==2.13.0
```

> 说明：`+cpu` 属于 `build_variant` 维度，不作为独立组件或独立版本；规则判定时同时比较基础版本与变体。这样既能识别 `2.13.0 → 2.13.0+cpu` 的修复，也不会把二者误判为版本升级。

### 6.3 规则来源与获取

1. **上游支持矩阵同步（P0）**：定时抓取 vllm-ascend / torch-npu / CANN 官方兼容矩阵，转换为标准规则。
2. **包元数据（P0）**：从 `Requires-Dist`、`Requires-Python`、wheel tag 自动生成依赖与平台约束。
3. **人工基线扩展（P0）**：复用现有基线导入能力，新增“规则导入”模板与预览/冲突校验。
4. **CI known-good（P1）**：从历史成功构建中提取稳定版本组合，生成 `tested_with` 规则。
5. **失败样本挖掘（P1/P2）**：从配套类失败样本中提取“坏组合”，生成 `conflicts` 候选规则，需人工审核后生效。
6. **LLM 提案（P2）**：从上游 release note / issue 中提出候选规则，必须人工审核并保留出处。

### 6.4 规则生命周期与冲突

- 状态：`draft → active → deprecated`。
- 优先级：人工审核 > 上游矩阵 > 包元数据 > mined；环境更具体 > 通用；置信度高 > 低；新规则 > 旧规则。
- 冲突检测：同一左组件 + 环境范围出现互斥结论时，标记 `rule_conflict`，禁止自动阻断并提示维护者。
- 过期策略：上游规则设 TTL；过期规则降级为 `info`，并进入数据质量告警。

---

## 7. 预执行配套预检（对应建议 1）

### 7.1 触发方式

| 触发 | 说明 |
| --- | --- |
| PR opened / synchronize | 核心场景，基于 PR head commit 生成声明态快照 |
| push to main/release | 合入前二次校验 |
| workflow_dispatch / 手动 | 页面选择分支/commit 触发 |
| 定时巡检 | 对关键分支做漂移检测 |

### 7.2 预检流程

1. 解析 commit tree，定位依赖声明文件（复用 `_collect_repository_files` 并扩展）。
2. 构建 `declared` 快照，必要时读取 lock/constraints 生成 `resolved` 快照。
3. 规范化版本、变体、Python/架构环境。
4. 加载并匹配规则，逐条求值，生成 findings。
5. 与目标基线分支 / 上次成功快照做差异对比，识别新增或变更的配套项。
6. 输出结论：`pass` / `warn` / `block`，附结构化报告与证据。
7. 写入预检结果，回写 GitHub Check Run / PR Comment（P1），并推送看板与通知。

### 7.3 阻断策略

默认策略建议：

| 条件 | 结论 |
| --- | --- |
| 无 `block` 级 finding | `pass` |
| 仅 `warn` / `info` | `warn` |
| 存在 `block` 且规则 `confidence >= 0.8` 且环境命中 | `block` |
| 规则冲突 / 引擎异常 / 数据不足 | `warn`（fail-open，不阻断） |
| 人工豁免（label / 审批） | 降级为 `warn`，记录豁免人 |

原则：**先告警、后阻断**；P0 阶段只产出报告，P1 再开启可配置阻断，避免误伤。

### 7.4 性能与可用性

- 目标：单次预检 P95 < 2 分钟。
- 规则与上游矩阵缓存；仓库文件按 commit 缓存；支持 ETag。
- 引擎异常时 fail-open，并产生自身告警，不影响正常 CI。

---

## 8. 执行中与失败后联动（对应建议 1、2）

### 8.1 执行中

- 在日志采集链路增加“配套失败特征”识别：`No matching distribution`、`Could not find a version`、`undefined symbol`、`incompatible`、`ABI`、`version conflict`、`torch`/`triton` 关键字组合等。
- 命中特征后：
  1. 关联当前 run 的 `declared` 快照与预检 findings；
  2. 生成 `observed` 快照候选；
  3. 若与既有规则/预检结论一致，标记 `predicted=true`，直接推送“预检已预警但仍执行”的通知。

### 8.2 执行后

- run 完成后重建三阶段快照，并重跑配套判定。
- 将预检结果与最终结果关联，统计预检命中率、漏报率、误报率。
- 配套失败自动创建溯源任务，进入第 9 节流程。

---

## 9. 失败溯源与责任定位（对应建议 2）

### 9.1 溯源证据链

```text
失败 run
  ├─ 失败 Job / Step / 日志片段（结构化摘要）
  ├─ 命中的配套规则（rule_id / 结论 / 置信度）
  ├─ observed vs last-good 快照差异（组件、版本、变体）
  ├─ 差异组件来源文件与行号（requirements / Dockerfile / pyproject / workflow）
  ├─ git blame / diff → 引入 commit
  ├─ commit → 关联 PR、作者、评审人、合并时间
  └─ 反证核验（环境是否命中、是否已被后续提交修复、是否存在其他更强解释）
```

### 9.2 定位算法

1. **症状归纳**：从日志提取失败组件、期望版本、实际版本、错误类型。
2. **规则命中**：在规则库中寻找与症状一致的 `conflicts` / `requires` 规则。
3. **差异定位**：对比当前 run 与同 workflow、同分支上一次成功 run 的快照，得到变更组件集合。
4. **文件定位**：将变更组件映射到声明文件与行号（依赖 parser 已有的 `source_file` / `source_line`）。
5. **提交定位**：优先使用 GitHub commit diff / `git blame`，定位最后一次修改该行的 commit；同时参考 `bad..last-good` 区间。
6. **PR 与责任人**：通过 GitHub API 由 commit 查关联 PR，取作者、评审人、合并人；无法关联 PR 时退化为 commit 作者。
7. **置信度计算**：
   - 高：日志症状 + 规则命中 + 该 commit 恰好修改了对应依赖行 + 环境命中。
   - 中：规则命中 + 快照差异，但文件/commit 关联不唯一。
   - 低：仅版本差异或仅关键词匹配。
8. **反证与降级**：若失败环境与规则环境不匹配、或差异组件并未参与失败 Job、或已有更强直接原因，则降级为“已审查候选/无关”。

### 9.3 输出与措辞

- 输出字段：`run_id`、`rule_id`、`component`、`severity`、`confidence`、`candidate_commits[]`、`candidate_prs[]`、`authors[]`、`reviewers[]`、`evidence[]`、`counter_evidence[]`、`verdict`。
- 结论分级：`confirmed`（证据闭环）、`likely`（高置信候选）、`candidate`（候选）、`insufficient`（证据不足）。
- 页面文案统一为“关联变更 / 关联责任人”，避免直接定性为“某人导致”。

### 9.4 与 failure_analysis 的关系

- 复用其 commit/PR 调查与证据账本能力，不重复建设通用根因分析。
- 配套类失败优先走**规则化、可解释**的溯源；复杂代码回归仍交给 `failure_analysis` agent。
- 通过 `run_id` / `snapshot_id` 双向关联，溯源结果可作为 failure_analysis 的输入上下文。

---

## 10. 数据模型设计

### 10.1 快照主表

```sql
CREATE TABLE release_snapshots (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  run_id BIGINT NULL,
  workflow_id BIGINT NOT NULL,
  github_run_id BIGINT NULL,
  commit_sha VARCHAR(40) NOT NULL,
  branch VARCHAR(255),
  phase VARCHAR(20) NOT NULL,            -- declared / resolved / observed
  snapshot_hash VARCHAR(64) NOT NULL,    -- 内容指纹，保证可复现
  completeness DECIMAL(4,3) DEFAULT 0,   -- 关键组件完整率
  source_coverage JSON,
  generated_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uk_snapshot (commit_sha, phase, workflow_id),
  KEY idx_run (run_id)
);
```

### 10.2 快照条目与来源

```sql
CREATE TABLE release_snapshot_items (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  snapshot_id BIGINT NOT NULL,
  component_name VARCHAR(255) NOT NULL,
  raw_version VARCHAR(150) NOT NULL,
  normalized_version VARCHAR(100),
  variant VARCHAR(50),                   -- cpu / npu / cuda / rocm
  component_category VARCHAR(50),
  source_type VARCHAR(100),
  source_file VARCHAR(500),
  source_line TEXT,
  version_constraint VARCHAR(255),
  repository_url VARCHAR(500),
  confidence DECIMAL(4,3) DEFAULT 1.000,
  extra JSON,
  KEY idx_snapshot (snapshot_id),
  KEY idx_component (component_name)
);

CREATE TABLE release_snapshot_item_sources (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  item_id BIGINT NOT NULL,
  source_type VARCHAR(100) NOT NULL,
  source_file VARCHAR(500),
  source_line TEXT,
  source_ref VARCHAR(500),
  confidence DECIMAL(4,3) DEFAULT 1.000,
  collected_at DATETIME NOT NULL,
  KEY idx_item (item_id)
);
```

> 兼容策略：保留现有 `release_third_party_versions`，新增快照表并通过 `run_id` / `commit_sha` 关联；P0 可从现有表回填，避免一次性迁移风险。

### 10.3 规则与判定结果

```sql
CREATE TABLE release_compat_rules (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  rule_name VARCHAR(255) NOT NULL,
  left_component VARCHAR(255) NOT NULL,
  left_constraint VARCHAR(255),
  right_component VARCHAR(255) NOT NULL,
  right_constraint VARCHAR(255),
  relation VARCHAR(30) NOT NULL,         -- requires / conflicts / tested_with / resolves_to
  env_constraints JSON,
  severity VARCHAR(20) NOT NULL DEFAULT 'warn',
  source VARCHAR(50) NOT NULL,
  source_ref VARCHAR(500),
  confidence DECIMAL(4,3) DEFAULT 1.000,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  effective_from DATETIME,
  effective_to DATETIME,
  notes TEXT,
  created_by VARCHAR(255),
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE release_compat_findings (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  snapshot_id BIGINT NOT NULL,
  rule_id BIGINT,
  left_component VARCHAR(255),
  right_component VARCHAR(255),
  status VARCHAR(20) NOT NULL,           -- pass / violate / unknown / conflict
  severity VARCHAR(20) NOT NULL,
  confidence DECIMAL(4,3),
  message TEXT,
  evidence JSON,
  created_at DATETIME NOT NULL,
  KEY idx_snapshot (snapshot_id)
);
```

### 10.4 预检与溯源

```sql
CREATE TABLE release_preflight_results (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  workflow_id BIGINT NOT NULL,
  commit_sha VARCHAR(40) NOT NULL,
  branch VARCHAR(255),
  pr_number INT,
  declared_snapshot_id BIGINT,
  resolved_snapshot_id BIGINT,
  status VARCHAR(20) NOT NULL,           -- pass / warn / block / error
  block_count INT DEFAULT 0,
  warn_count INT DEFAULT 0,
  report_md MEDIUMTEXT,
  created_at DATETIME NOT NULL,
  KEY idx_commit (commit_sha),
  KEY idx_pr (pr_number)
);

CREATE TABLE release_attribution_findings (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  run_id BIGINT NOT NULL,
  snapshot_id BIGINT,
  rule_id BIGINT,
  component_name VARCHAR(255),
  verdict VARCHAR(20) NOT NULL,          -- confirmed / likely / candidate / insufficient
  confidence DECIMAL(4,3),
  candidate_commits JSON,
  candidate_prs JSON,
  authors JSON,
  reviewers JSON,
  evidence JSON,
  counter_evidence JSON,
  created_at DATETIME NOT NULL,
  KEY idx_run (run_id)
);
```

---

## 11. API 设计

### 11.1 规则管理

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/release-management/compat/rules` | 规则列表，支持组件、状态、来源筛选 |
| POST | `/release-management/compat/rules` | 新建规则 |
| PUT | `/release-management/compat/rules/{id}` | 更新规则 |
| DELETE | `/release-management/compat/rules/{id}` | 停用规则 |
| POST | `/release-management/compat/rules/import/preview` | 导入预览与冲突校验 |
| POST | `/release-management/compat/rules/import/commit` | 导入提交 |
| GET | `/release-management/compat/matrix` | 配套关系矩阵（组件 × 组件） |

### 11.2 预检与快照

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/release-management/preflight` | 按 workflow + commit / PR 触发预检 |
| GET | `/release-management/preflight/{id}` | 预检结果详情 |
| GET | `/release-management/preflight?commit_sha=` | 查询某 commit 的预检结果 |
| GET | `/release-management/snapshots/{id}` | 快照详情（含来源明细） |
| GET | `/release-management/snapshots/{id}/compat` | 快照配套判定结果 |
| GET | `/release-management/runs/{run_id}/snapshots` | 某 run 的三阶段快照 |
| GET | `/release-management/data-quality` | 数据质量指标 |

### 11.3 溯源

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/release-management/runs/{run_id}/attribution` | 获取溯源结果 |
| POST | `/release-management/runs/{run_id}/attribution/recompute` | 重新计算溯源 |
| GET | `/release-management/attribution/{id}` | 溯源详情 |

### 11.4 响应示例

```json
{
  "run_id": 1024,
  "rule_id": 88,
  "component_name": "torch",
  "verdict": "likely",
  "confidence": 0.86,
  "candidate_commits": ["d027b4b0"],
  "candidate_prs": [{"number": 1234, "title": "Bump torch version", "author": "alice", "merged_at": "2026-12-15T08:00:00Z"}],
  "authors": ["alice"],
  "reviewers": ["bob"],
  "evidence": [
    {"type": "log", "summary": "triton 与 torch 版本不兼容"},
    {"type": "rule", "summary": "torch==2.13.0 要求 triton 3.2.x"},
    {"type": "diff", "summary": "requirements.txt: torch 2.12.0 → 2.13.0"},
    {"type": "blame", "summary": "该行由 d027b4b0 引入"}
  ],
  "counter_evidence": [],
  "verdict_reason": "日志症状、规则命中与变更行一致"
}
```

---

## 12. 前端设计

### 12.1 版本快照页增强

- 组件行增加：
  - `阶段` 标签：声明 / 解析 / 观测；
  - `变体` 标签：`+cpu`、`+npu` 等；
  - `配套状态` 列：通过 / 违规 / 未知 / 冲突；
  - `来源` 悬浮卡片：文件、行号、commit、置信度。
- 顶部增加预检横幅：`pass` / `warn` / `block`，可展开查看 findings 与证据。
- 差异视图区分“版本变化”与“变体变化”，避免 `2.13.0 → 2.13.0+cpu` 被误显示为未变化。

### 12.2 新增“配套关系”页签

- 配套矩阵：行/列为关键组件，单元格显示规则结论与严重级别。
- 规则列表：按组件、来源、状态筛选，支持新增/导入/停用。
- 规则详情抽屉：约束、环境、来源、置信度、有效期、关联样本。

### 12.3 新增“失败溯源”视图

- 失败 run 详情页增加“关联变更”卡片：PR、作者、评审人、commit、置信度。
- 证据链时间线：日志症状 → 规则 → 快照差异 → 文件行 → commit → PR。
- 明确展示反证与证据缺口，支持“确认 / 驳回”人工反馈，用于规则与算法迭代。

---

## 13. 任务与调度

| 任务 | 频率 | 说明 |
| --- | --- | --- |
| 上游支持矩阵同步 | 每日 | 生成/更新 `upstream_matrix` 规则 |
| 包元数据刷新 | 每日/按需 | 依赖与平台约束 |
| PR 预检 | 事件触发 | PR opened/synchronize |
| 定时漂移巡检 | 每日 | 关键分支快照与规则复核 |
| run 完成后判定 | 事件触发 | 生成 observed 快照与 findings |
| 失败溯源 | 失败事件触发 | 证据链计算 |
| 失败样本规则挖掘 | 每周 | 产出 draft 规则，人工审核 |
| 数据质量统计 | 每小时 | 完整率、冲突率、规则有效性 |

复用现有 `ReleaseAnalysisTask` 异步任务与进度机制；新增任务类型需在任务列表与页面中可见、可取消。

---

## 14. 分阶段实施

### P0：可判定与可提前感知（优先）

1. 快照三阶段模型与来源登记（declared / resolved / observed）。
2. 变体与 wheel tag 解析，修复 `2.13.0` 与 `2.13.0+cpu` 的判定问题。
3. 配套规则表与最小规则集：torch / triton / torch-npu / CANN / Python / vllm-ascend。
4. 规则导入（人工 + 上游矩阵）与冲突校验。
5. 预检报告（只告警、不阻断），版本快照页展示配套结论与来源。
6. 数据质量指标基础版。

### P1：可阻断与可溯源

1. GitHub Check Run / PR Comment 回写，可配置阻断策略与人工豁免。
2. 执行中配套失败特征识别与预检关联。
3. 失败溯源证据链 v1（PR / 作者 / commit / 文件行 / 规则）。
4. 前端“配套关系”页签与“失败溯源”视图。
5. 与 `failure_analysis` 双向关联。

### P2：自增强

1. 历史成功/失败样本规则挖掘，draft 规则审核流。
2. LLM 辅助规则提案与修复建议（不自动提交）。
3. 多仓库、多产品线规则继承与覆盖。
4. 预检准确率闭环与规则质量评分。

---

## 15. 验收标准

1. **提前感知**：对包含已知不配套组合的 PR，预检能在执行前给出 `warn/block`，并指出组件、规则与环境。
2. **变体正确性**：`torch==2.13.0` → `torch==2.13.0+cpu` 能被识别为变体变更，并按规则给出正确结论。
3. **可解释**：每条 finding 都能展示规则来源、命中条件、证据与置信度。
4. **可溯源**：对样本 run `49507441362`，系统能关联到修复 commit `d027b4b0` 对应 PR、作者与变更行（或在证据不足时明确标注候选与缺口）。
5. **数据质量**：关键组件快照完整率 ≥ 95%，来源覆盖率可观测，冲突项不静默丢失。
6. **不误伤**：P0/P1 阻断策略可配置，引擎异常 fail-open，人工可豁免并留痕。
7. **可回归**：新增规则、解析器、判定引擎具备单元测试与历史样本回放测试。

---

## 16. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 规则误报导致误阻断 | 阻塞正常发布 | 先告警后阻断；置信度门槛；人工豁免；小范围灰度 |
| 规则过期/上游变化 | 判定失真 | TTL、来源追踪、数据质量告警、定时同步 |
| 多变体/平台组合爆炸 | 规则维护成本高 | 环境维度建模、规则模板、按产品线继承 |
| 来源冲突 | 快照不可信 | 保留 provenance、冲突显式化、优先级与人工复核 |
| 溯源误点名 | 责任争议 | 置信度分级、反证核验、人工确认、措辞中性 |
| GitHub API 限流 | 采集失败 | 缓存、ETag、增量同步、失败降级 |
| 日志截断/缺失 | observed 不完整 | 以 resolved/declared 补位，标记完整率与证据缺口 |

---

## 17. 与现有代码的落地映射

| 现有位置 | 改造内容 |
| --- | --- |
| `backend/release_management/collector.py::_detect_third_party` | 增加执行前采集、阶段标记、来源登记；失败特征识别 |
| `backend/release_management/collector.py::_collect_repository_files` | 扩展约束/lock/workflow 文件；按 commit 缓存 |
| `backend/release_management/dependency_parser.py` | 增加变体、wheel tag、环境约束解析；保留原始行与置信度 |
| `backend/release_management/third_party_service.py::get_run_snapshot` | 输出阶段、变体、来源明细、配套 findings |
| `backend/release_management/third_party_service.py::get_run_diff` | 区分版本变更与变体变更；关联规则结论 |
| `backend/infrastructure/persistence/models/release_management.py` | 新增快照、规则、findings、预检、溯源表 |
| `backend/api/v1/release_management.py` | 新增规则、预检、溯源、数据质量接口 |
| `backend/failure_analysis/*` | 提供 commit/PR 调查能力复用；通过 run/snapshot 关联 |
| `frontend/src/components/release/ThirdPartyTab.tsx` | 阶段/变体/配套状态列、预检横幅、来源悬浮、配套关系页签、溯源视图 |

### 17.1 建议新增测试

- 解析器：`torch==2.13.0`、`torch==2.13.0+cpu`、`triton>=3.2,<3.3`、Dockerfile ARG、pyproject extras。
- 规则引擎：环境命中/不命中、变体冲突、规则冲突、过期规则、置信度门槛。
- 快照构建：多来源合并、冲突保留、来源优先级、内容指纹稳定。
- 预检：pass/warn/block 分支、fail-open、人工豁免。
- 溯源：高/中/低置信度样本、反证降级、无 PR 时退化到 commit 作者。
- 回放：以 `49507441362` 与 `d027b4b0` 为样本做端到端回归。

---

## 18. 示例走查：torch / triton 不配套

1. **PR 阶段**：解析 head commit 的 `requirements.txt`，得到 `declared` 快照：`torch=2.13.0`（variant 为空/cpu），`triton=...`。
2. **规则匹配**：命中 `torch==2.13.0 requires triton 3.2.x` 及 `build_variant` 约束；发现声明未指定 `+cpu` 或 triton 版本不在区间内。
3. **预检输出**：`warn`（P0）或 `block`（P1 配置后），报告指出具体组件、规则、环境与证据行。
4. **执行失败**：日志出现 triton/torch 不兼容特征，系统将其关联到预检 finding，标记 `predicted=true`。
5. **溯源**：对比上次成功快照，发现 `torch` 由 `2.12.0` 变为 `2.13.0`；`git blame` 定位到引入行，关联 PR 与作者；修复提交 `d027b4b0` 将 `torch==2.13.0` 改为 `torch==2.13.0+cpu`，系统记录为“变体修复”，并回填规则与样本。
6. **闭环**：该样本进入历史库，用于后续规则校验、预检准确率统计与回归测试。

---

## 19. 待确认事项

1. 阻断策略的默认级别与豁免流程（label / 审批人 / 时效）。
2. 首批纳入规则库的组件范围与上游矩阵来源。
3. 溯源结果的保留周期与可见范围（是否对提交人公开展示）。
4. 现有 `release_third_party_versions` 的回填与双写周期。
5. 与 `failure_analysis` 的任务编排边界：哪些失败走规则溯源，哪些进入 agent 分析。
