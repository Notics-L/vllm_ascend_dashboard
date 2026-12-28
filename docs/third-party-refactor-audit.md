# 三方件模块改造审计与执行记录

> 审计时间：2026-12-25
> 代码基线：分支 `feat/optimize-modules`，最近提交 `55b7b14`
> 关联设计文档：[third-party-refactor-design.md](./third-party-refactor-design.md)
> 用途：记录本次现状分析的代码依据、判断过程、调整方案与实施进度，保证结论可追溯。

---

## 1. 审计范围与方法

逐项对照设计文档中的五个诉求，检查了以下实现链路：

- 预检与门禁：`preflight_service.py`、`compat_engine.py`、`gate_service.py`、`gate_apply.py`、`webhook_service.py`、`preflight_store.py`
- 依赖采集：`dependency_parser.py`、`dependency_resolver.py`、`dependency_tree_service.py`、`snapshot_builder.py`
- 指标与趋势：`release_metric_service.py`、`metric_parse.py`、`collector.py`
- 分支预检：`branch_preflight_service.py`
- 数据模型与迁移：`models/release_management.py`、`database/migrations/release_metric_fields.py`
- 前端：`ThirdPartyTab.tsx`、`BranchPreflightTab.tsx`、`services/releaseManagement.ts`

---

## 2. 代码证据与问题判断

### 2.1 提交维度与构建维度没有连成一条链

| 事实 | 位置 |
| --- | --- |
| 预检结论只来自三类 commit 快照与配套规则 | `preflight_service.py:112-193` |
| 门禁只消费预检结果里的 finding，且 block 需满足 `env_match=matched` 与置信度门槛 | `gate_service.py:114-127`、`decide_gate` |
| 镜像体积、构建时长挂在 `ReleaseBuildRun`，依赖树挂在 run_id | `models/release_management.py:47-67`、`140-167` |
| `metrics_trend` 仅由趋势接口调用，未产出 finding | `release_metric_service.py:129-210`、`api/v1/release_management.py:1059-1072` |
| 分支最新提交通常没有 run，预检依赖快照而非 run | `branch_preflight_service.py:89-191` |

判断：诉求五要求“提前”，诉求一、二要求“指标和依赖冲突进入门禁”，当前模型里两类数据的主键不同，指标异常和依赖冲突无法在分支 head 预检中出现。这是“做了很多功能仍觉得差距大”的主要原因。

### 2.2 锁文件里的约束在解析阶段丢失

| 事实 | 位置 |
| --- | --- |
| `parse_lockfile` 只提取 `name` 与 `version`，未读取 `dependencies` / `requires-dist` | `dependency_parser.py:432-461` |
| 依赖树由 `PypiMetadataResolver` 按约束取满足条件的最高版本重新生成，不读取 lock 的解析结果 | `dependency_resolver.py:146-161`、`276-366` |
| 依赖树按 path 展开，同一包可对应多行；趋势按 run 求和会重复计体积 | `dependency_resolver.py:330-365`、`release_metric_service.py:151-164` |
| 依赖树解析只在手动调用接口时触发，采集流程不调用 | `api/v1/release_management.py:1170-1205` |

判断：设计文档中“以 `uv.lock` 为真值做入边约束审计”缺少数据基础。同时，只在 lock 上检查“最终版本是否满足每条入边”几乎恒通过，高信号检查应改为：声明约束与 lock 解析版本是否一致、同一 commit 是否存在多个解析版本、多个声明来源的约束交集是否为空。

### 2.3 入口与展示计算各自为政

| 事实 | 位置 |
| --- | --- |
| 工作流选择器在“发布件体检”Tab 内，基线治理、健康趋势提示“请先在发布件体检中选择工作流” | `ThirdPartyTab.tsx:1814-1873`、`2681-2685`、`2802-2806` |
| 分支预检自己再选一次工作流和分支，需要点击按钮才执行 | `BranchPreflightTab.tsx:42-97` |
| 设计文档的 `GET branch-overview` 未实现，只有 `POST branch-preflight` | `api/v1/release_management.py:1027-1044` |
| `collect_commit_snapshots` 发现任意快照已存在就返回，`refresh=True` 实际失效 | `webhook_service.py:100-118`、`branch_preflight_service.py:140-143` |
| 构建时长趋势在前端再次计算中位数，与后端 `metrics_trend` 口径并存 | `ThirdPartyTab.tsx:2852-2877` |
| 版本历史未返回镜像体积与时长 | `third_party_service.py:465-508` |

### 2.4 指标采集质量不足

| 事实 | 位置 |
| --- | --- |
| 基线只做窗口内中位数乘系数，未按同分支最近 20 次成功构建，也未使用 MAD | `release_metric_service.py:117-126` |
| 镜像体积从日志正则取最大值，任意 `size=` / `"Size"` 字段都可能命中 | `metric_parse.py:17-49` |
| 依赖体积取 release 文件最大值，不是实际安装的 wheel | `release_metric_service.py:26-32` |
| 下载量依赖 pypistats，仅手动补全时抓取 | `api/v1/release_management.py:1047-1056` |

---

## 3. 调整方案（确定执行）

### 3.1 先补数据基础

1. 新增 `release_dependency_edges` 表，以 `snapshot_id` 为键，记录 `parent_name`、`parent_version`、`child_name`、`child_specifier`、`marker`、`source_type`、`source_file`、`confidence`。表结构通过迁移模块创建，并在 `migrate.py` 注册。
2. 扩展锁文件解析：`uv.lock` 读取 `[[package]].metadata.requires-dist`（缺失时退回 `dependencies`），`poetry.lock` 读取 `[package.dependencies]`。解析结果写入边表。
3. 采集流程在写 resolved 快照时同步写入边；快照重建时先删旧边再插入。
4. 修正 `collect_commit_snapshots` 的刷新语义，支持 `refresh=True` 覆盖重建。
5. 依赖体积聚合改为按 `(name, version)` 去重后再求和。
6. 基线统一为同工作流同分支最近 20 次成功构建的中位数与 MAD，样本少于 5 不判定；后端产出阈值与异常标记，前端只渲染。
7. 镜像体积优先读取显式标记 `IMAGE_SIZE_BYTES=<字节>`；保留正则回退，保证旧日志兼容。

### 3.2 把三类结论接进同一出口

在 `PreflightService._run` 中合并：

- 原有快照兼容规则 finding；
- 基于边表与声明/解析快照产生的 `dependency-conflict` finding，挂在解析态，commit 级可用，分支预检也能拿到；
- 某次 run 存在时的 `metric-anomaly` finding，挂在观测层快照，属于观测结论。

门禁默认按 warn 处理这些新 finding，不参与阻断；如需阻断，后续单独扩展 `is_blockable`。

### 3.3 收敛入口与展示

1. 在工作流与分支维度实现 `GET /release-management/third-party/branch-overview`，返回分支 head、最近已观测 run、已有预检结论、快照数量，不触发采集。
2. 把工作流、分支选择提到 `ThirdPartyTab` 顶层供四个 Tab 共用；分支预检 Tab 改为受控组件，选定后自动加载概览，按钮负责强制采集与预检。
3. 健康趋势统一使用后端返回的 `anomaly` 标记；版本历史补充镜像体积与构建时长字段。

### 3.4 范围裁剪

下载量保留为信息展示，不进入基线与门禁判定，避免外网依赖影响核心结论。

---

## 4. 实施记录

| 日期 | 项 | 状态 | 说明 |
| --- | --- | --- | --- |
| 2026-12-25 | 审计分析 | 完成 | 本文档第 1-3 节 |
| 2026-12-25 | 依赖边表与解析 | 完成 | 新增 `ReleaseDependencyEdge`、迁移 `release_dependency_edges`；`uv.lock` 读 `metadata.requires-dist`，`poetry.lock` 读 `[package.dependencies]`；快照重建时同步重写边 |
| 2026-12-25 | 约束审计与 finding | 完成 | 新增 `dependency_audit.py`，覆盖多版本、声明与 lock 不一致、跨声明源交集、锁文件边约束；并入预检 finding |
| 2026-12-25 | 基线、刷新、去重修复 | 完成 | 基线改为同分支最近 20 次成功构建的中位数与 MAD；依赖体积按 `(name, version)` 去重；`collect_commit_snapshots` 支持 `refresh=True`；镜像体积优先读 `IMAGE_SIZE_BYTES` 标记 |
| 2026-12-25 | finding 合并与分支概览 | 完成 | 指标异常与依赖冲突并入 `PreflightService._run`；新增 `GET branch-overview`，不触发采集 |
| 2026-12-25 | 前端入口与趋势统一 | 完成 | 工作流/分支选择提升到顶层共享；分支预检改为受控并自动加载概览；趋势异常改用后端标记；补充 Top 依赖、最近异常与版本历史体积/时长 |
| 2026-12-25 | 顶部选择器与体检页收敛 | 完成 | 顶部工作流选项改为两行展示（名称 + yaml 路径）；发布件体检去掉重复的工作流选择；执行列表按当前分支查询与筛选 |
| 2026-12-25 | 版本时间轴压缩展示 | 完成 | 同一次构建的多个版本合并为一个节点；默认仅显示版本变更（保留最新一次）；超过 20 次构建时分批加载 |
| 2026-12-25 | 无 lock 回退审计 | 完成 | 无 lockfile 时用 PyPI metadata 推断依赖边，结论统一降级为 info 并标注 fallback；与现有约束 finding 去重合并 |
| 2026-12-25 | 时间轴异常标注 | 完成 | 版本历史接口计算每个 run 的指标异常，时间轴节点与表格展示异常指标标签 |
| 2026-12-25 | 下载量定时聚合 | 完成 | 新增 `refresh_download_counts`，按包级最近刷新时间选取过期包，调度任务默认每 6 小时执行；下载量仍只作信息展示 |
| 2026-12-25 | 回退结果持久化 | 完成 | 新增 `ReleaseDependencyFallback` 表与迁移，按声明快照 id 和快照哈希缓存 PyPI metadata 推断结果，声明内容变化后自动重算 |
| 2026-12-25 | 依赖树对齐 lock 真值 | 完成 | 解析依赖树时优先使用 commit 的 resolved 快照条目与依赖边构树；无 lock 快照时回退 PyPI metadata；解析结果保留已有的体积/下载量缓存，并返回来源标记 |
| 2026-12-25 | 构建完成后自动预检 | 完成 | 三方件后台检测结束后，对已完成的 run 自动执行预检；计算门禁决策并保存，按配置回写 `release-build-preflight` Check Run，产生 warn/block 时投递通知事件；重新检测接口返回预检状态 |
| 2026-12-25 | 分支预检降级容错 | 完成 | GitHub 未配置或读取分支失败时，自动降级到该分支最近一次已采集依赖快照的构建并继续预检；结果返回数据来源与降级提示 |
| 2026-12-25 | 门禁可配置阻断 | 完成 | 门禁配置新增 `block_finding_types`；默认保持 warn，配置后依赖冲突、指标异常等环境无关 finding 可在 block 模式下阻断，并参与豁免与降级判定 |
| 2026-12-25 | 依赖树自动解析与体积补全 | 完成 | 构建结束后自动用 lock 快照生成依赖树（无 lock 时保持手动解析）；定时任务在刷新下载量时同步补全依赖树中缺失的体积字段 |
| 2026-12-25 | 组件表体积/下载量与趋势图 | 完成 | 组件快照表补充体积、下载量列；新增日级下载量历史表与采集任务；组件历史弹窗新增趋势图，支持月度/年度下载量与体积变化折线图 |
| 2026-12-25 | 趋势数据与自动预检隐患修复 | 完成 | 下载量历史刷新改为按日期合并更新，不再删除更早的历史数据；自动预检在构建完成前已有预检记录时会重新执行；分支快照采集失败时保留已有快照继续预检 |
| 2026-12-25 | 无 lock 自动依赖树与 Top 下载量 | 完成 | 自动依赖树复用预检持久化的 PyPI 回退图，无 lock 仓库无需手动解析即可展示回退树；健康趋势新增最近构建的 Top 依赖下载量，Top 依赖改为取最近有依赖数据的构建 |
| 2026-12-25 | 历史构建依赖树回填 | 完成 | 新增定时任务扫描近期已完成但缺少依赖树的构建，依次尝试 lock 快照、持久化回退图与 PyPI 解析补做依赖树，配合定时体积补全补齐历史趋势数据 |
| 2026-12-25 | 预检与溯源展示优化 | 完成 | 分支预检的提交信息改为 Markdown 渲染并支持滚动，提交 SHA 增加 GitHub 跳转链接；失败溯源证据优化 error_lines、failed_jobs、failure_logs 的排版；证据链按置信度降序展示 |
| 2026-12-25 | 指标口径配置化与体积解析收紧 | 完成 | 基线窗口、冷启动样本数与镜像/时长/依赖体积比例改为配置项；镜像体积兜底正则只识别明确的 image size，不再匹配普通日志裸 size 字段；补充 workflow 输出约定 |
| 2026-12-25 | 预检 finding 详情展示 | 完成 | 预检结果组件列改为主组件加关联/类型说明，不再直接展示 lockfile、resolved 等内部标记；支持展开查看依赖冲突与指标异常的 evidence 详情 |
| 2026-12-25 | 时间轴体检跳转与详情增强 | 完成 | 版本历史返回内部 run id 并按工作流过滤，修复“查看该次体检”使用 GitHub run id 导致的跳转失败；预检 finding 按严重级别排序；溯源评分证据改为带权重的结构化项展示 |
| 2026-12-25 | 组件时间轴筛选 | 完成 | 时间轴新增状态筛选、指标异常筛选与版本关键词搜索，筛选后与“仅看变更”联动并重置分批加载 |
| 2026-12-25 | 分支关联 PR 风险筛查 | 完成 | 分支概览默认返回以当前分支为 base 的待合入 PR；已合入 PR 改为可选，窗口默认近 1 天并支持 1-7 天参数；新增 PR 筛查接口并对 PR 提交采集快照执行预检；页面按 block/warn/info 风险排序展示 |
| 2026-12-25 | 健康趋势扩展 | 完成 | 新增 7/30/90 天统计周期切换、构建成功率与预检风险摘要、按日构建结果趋势与预检 finding 风险趋势 |
| 2026-12-25 | PR 筛查闭环与巡检 | 完成 | PR 筛查可选生成门禁决策、Check Run 与通知事件；新增按活跃分支的定时 PR 风险巡检；PR 列表支持展开查看 finding 与证据详情 |
| 2026-12-25 | 健康趋势下钻与风险归因 | 完成 | 趋势点与异常列表支持下钻到对应构建；新增预检风险 Top（按规则/组件）与失败归因摘要 |
| 2026-12-25 | 构建耗时口径修复 | 完成 | 采集改用 GitHub 的 `completed_at` 计算构建时长，历史数据可通过 `/release-management/repair-durations` 重算；趋势时间标签与按日聚合改用北京时间 |
| 2026-12-25 | 健康趋势联动完善 | 完成 | 风险 Top 组件可打开组件历史；预检风险趋势支持按规则/组件筛选；失败归因摘要点击 verdict/组件可跳转到对应构建证据链 |
| 2026-12-25 | 构建分析耗时一致性修复 | 完成 | 构建分析统一按 `created/started/completed` 时间戳重算排队、执行、总耗时；缺失时间戳时保证总时长等于排队加执行；健康趋势同样使用归一化后的耗时 |
| 2026-12-25 | 耗时修复收敛与趋势筛选 | 完成 | 新增每日耗时不一致收敛任务；健康趋势支持按构建状态与事件类型过滤；修复接口支持只处理不一致记录 |
| 2026-12-25 | 耗时校验视图与趋势图表扩展 | 完成 | 健康趋势显示历史耗时不一致记录数并提供修复入口；新增排队与执行耗时趋势、预检结论分布图 |
| 2026-12-25 | 趋势图表继续扩展 | 完成 | 新增失败归因趋势、组件版本变更 Top 图；健康趋势支持复制 Markdown 摘要 |
| 2026-12-25 | 事件对比与体积变化 Top | 完成 | 新增事件类型对比图与表格、依赖体积变化 Top 图；失败归因趋势柱支持点击下钻到对应构建 |
| 2026-12-25 | 健康趋势交互与导出 | 完成 | 事件类型对比点击联动事件筛选；版本变更/体积变化 Top 组件可打开组件历史；支持导出健康趋势 CSV |
| 2026-12-26 | 发布件模块入口顺序调整 | 完成 | 顶层 Tab 调整为三方件监控优先，其次构建分析、多工作流对比、AI 评估、同步管理；默认进入三方件监控 |
| 2026-12-26 | 健康趋势分支对比与环比 | 完成 | 支持选择对比分支按天叠加同一指标；新增近一期环比摘要；新增指标异常且预检阻断构建列表与下钻 |
| 2026-12-26 | 对比窗口与摘要收尾 | 完成 | 分支对比支持独立统计周期；复制趋势摘要包含环比数据；补齐合并 main 后的前端依赖安装，全量 tsc 通过 |
| 2026-12-26 | 修复可观测与数据质量标记 | 完成 | 持久化最近一次耗时修复结果并在健康趋势展示；构建分析耗时记录标记待修复；健康趋势 CSV 增加摘要、事件对比与风险 Top 段 |
| 2026-12-26 | 依赖治理页面与 Python 校验 | 完成 | 新增依赖治理 Tab 展示版本矩阵、声明基线、升级候选与豁免清单，支持 CSV 导出；依赖审计新增 pyproject/build.sh Python 版本一致性 finding |
| 2026-12-26 | 依赖治理闭环补齐 | 完成 | 依赖治理关联最新预检 finding 与升级候选；增加前往基线治理入口；新增历史快照 Python 约束回填与预检重算任务 |
| 2026-12-26 | 基线审计与治理报告 | 完成 | 新增 baseline-version finding 并接入预检与门禁可阻断类型；依赖治理支持页面内新建/编辑基线；支持导出完整治理报告 CSV |
| 2026-12-26 | 基线变更记录与 finding 展开 | 完成 | 记录基线新建/修改的变更历史与操作人；依赖治理矩阵支持展开查看关联 finding 与证据详情 |
| 2026-12-26 | 治理报告 Excel/PDF 与变更通知 | 完成 | 依赖治理报告支持 Excel/PDF 导出；基线自动晋级纳入变更历史；基线变更可选推送通知事件 |
| 2026-12-26 | 基线回滚订阅与报告归档 | 完成 | 基线变更历史支持回滚；基线变更通知支持按组件/工作流订阅邮箱过滤；新增治理报告定时归档任务 |
| 2026-12-26 | 治理报告清理与订阅总览 | 完成 | 治理报告归档目录支持按保留天数与最大文件数清理；依赖治理页展示组件/工作流订阅总览 |
| 2026-12-26 | 基线变更审批流 | 完成 | 基线编辑支持提交审批；新增待审批列表、通过与驳回；审批通过后写入基线、变更历史与通知 |
| 2026-12-26 | 审批意见通知与权限 | 完成 | 审批支持填写意见并写入历史链路；待审批/审批结果通知发布；审批接口限制管理员角色 |
| 2026-12-28 | 表格分页与 AI 评估完善 | 完成 | 发布件模块表格统一增加分页；AI 评估补充历史筛选、工作流/周期/生成人展示、合规性按预检计算、仅算法评分标识与口径说明 |
| 2026-12-28 | 三方件治理总览 | 完成 | 新增治理总览 Tab，汇总分支预检、构建健康、依赖治理、基线/豁免、AI 评估与数据更新时间，并提供跨 Tab 跳转 |
| 2026-12-28 | 待办汇总与总览导出 | 完成 | 治理总览增加待处理事项、时间范围切换、同步任务与快照完整度、总览 CSV 导出；待办支持跳转到对应 Tab/构建 |

### 变更清单

- 后端：`dependency_audit.py`、`dependency_parser.py`、`dependency_resolver.py`（未改）、`snapshot_builder.py`、`release_metric_service.py`、`metric_parse.py`、`preflight_service.py`、`branch_preflight_service.py`、`collector.py`、`webhook_service.py`、`third_party_service.py`、`models/release_management.py`、`api/v1/release_management.py`
- 迁移：`database/migrations/release_dependency_edges.py`、`database/migrations/release_dependency_fallbacks.py`、`database/migrations/release_gate_block_types.py`、`database/migrations/release_package_download_history.py`、`database/migrations/migrate.py`
- 前端：`ThirdPartyTab.tsx`、`BranchPreflightTab.tsx`、`services/releaseManagement.ts`
- 测试：`tests/unit/test_dependency_audit.py`、`tests/unit/test_dependency_tree_lock.py`、`tests/unit/test_run_preflight_ready.py`、`tests/unit/test_package_trend.py`、`tests/unit/test_health_trend_series.py`

### 验证结果

- `tests/unit/test_dependency_audit.py` 20 passed，`tests/unit/test_dependency_tree_lock.py` 4 passed，`tests/unit/test_run_preflight_ready.py` 2 passed；
- 发布件相关单测合计 163 passed；
- 前端 `tsc --noEmit` 通过，变更文件 eslint 通过；
- 未在真实 MySQL 与 GitHub 环境执行迁移和端到端采集，上线前需按部署规范备份后执行 `operations/production/migrate.sh` 并验证。

---

## 5. 验收口径

- 分支 head 预检能找到约束冲突，不依赖已完成的 run；
- 依赖冲突与指标异常出现在预检 finding、Check 与通知事件中；
- 强制重新采集确实重建快照与边表；
- 依赖总体积不再重复计数；
- 工作流与分支切换后，四个 Tab 使用同一上下文，趋势异常标记只来自后端；
- 新增与修改的后端逻辑有单测覆盖。
