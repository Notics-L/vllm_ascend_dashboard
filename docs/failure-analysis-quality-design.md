# CI 失败分析质量与可靠性改进设计

> 关联需求：提高看板 AI 分析（尤其《CI 运行》失败分析、每日综合报告）的输出质量、准确度、可观测性与可靠性。
> 涉及代码：`backend/failure_analysis/`、`backend/agent/`、`backend/collector/`、`backend/infrastructure/tasks/`、`backend/api/v1/ci.py`、`frontend/src/components/FailureAnalysisDetailModal.tsx`、`frontend/src/pages/CIBoard.tsx`。

---

## 1. 背景与现象

从三张真实截图归纳出三类问题：

| 现象 | 截图 | 本质 |
| --- | --- | --- |
| 正常报告 | 图 1 | investigation → verification → report 全链路成功，输出结构化报告（根因摘要/改进建议/调用链/因果链），耗时 549s |
| 思考内容被当成报告 | 图 2 | 详细报告区输出 agent 思考过程，结尾停在"现在开始撰写报告。最终结论："，根因摘要退化为"候选（证据不足）"，耗时 237s |
| 自动分析失败无反馈 | 图 3 | 列表只显示"分析失败/未定界"，无法查看是网络、超时、资源还是解析问题，也没有自动重试 |

三个问题分别对应：**输出质量门禁缺失**、**失败可观测性缺失**、**重试与错误分类缺失**，此外还有**分析链路过长导致速度慢**。

---

## 2. 根因定位（基于现有代码）

### 2.1 报告阶段没有"最终答案完整性"校验（图 2 直接原因）

`FailureAnalysisService._run_evidence_pipeline` 的 reporting 阶段：

- `failure_analysis/failure_analysis.py` 约 `1075` 行：`reporter = await run_agent_with_heartbeat(AgentTask(... tools_override=[], phase="reporting"))`
- 约 `1090` 行：`safe_report = enforce_validation_on_report(reporter.content, validation)`
- 只要 `reporter.exit_code == 0` 就直接采用 `reporter.content`。

问题：

1. smolagents 的中途 assistant 文本（"现在开始撰写报告。最终结论："）与最终报告在 `reporter.content` 中无法区分；
2. reporting 阶段停止时**没有校验**：是否包含必需章节、是否以冒号/未完句结尾、是否存在思考标记、是否包含最终 JSON 摘要；
3. `analyze_failed_job` 中只做了 `re.sub` 清理 ` thinking`/bash，但**没有拦截"像思考过程"的内容**（`failure_analysis.py:500-505`）；
4. 缺失摘要字段时虽然有 fallback（`failure_analysis.py:598-623`），但**不校验 `full_report` 正文是否完整**，于是把半截思考当 `full_report` 落库并标记 `completed`。

> 结论：报告质量门禁只作用在"摘要 JSON 字段"上，没有作用在"正文完整性"上，是图 2 的直接原因。

### 2.2 失败信息已落库，但未在列表暴露、未分类（图 3 直接原因）

- `JobFailureAnalysis.error_message`：`infrastructure/persistence/models/__init__.py:734`，长度仅 `String(500)`。
- 异常统一处理：`failure_analysis.py:683-691`，`analysis_status = "failed"`，`error_message = str(e)`。
- 详情弹窗有展示：`FailureAnalysisDetailModal.tsx:236`、`:309-317`。
- **列表页没有错误入口**：`CIBoard.tsx` 仅操作按钮显示"分析失败"。
- 没有 `error_category / error_phase / attempts`，无法判断"网络/超时/模型/解析/证据不足/配置"，也没有"下次重试时间"。

### 2.3 队列层重试实际不生效

- `failure_analysis.py:683` 的 `except` **吞掉了异常**，`analyze_failed_job` 正常返回一个 `status=failed` 的对象。
- `collector/executor.py:403 _run_failure_analysis` 因此视为执行成功；`collector/worker.py:155` 调用 `_complete_task`，队列任务被标记 `completed`。
- `collector/worker.py:403 _fail_task` 在 `failure_count < max_failures` 时置 `pending` 并 `NOW() + INTERVAL 1 MINUTE`，但因为上面的吞异常，**自动分析几乎不会进入这条重试路径**。
- `TaskManager.create_task` 对相同 `dedupe_key` 使用 `INSERT IGNORE`，失败后再次入队会被去重跳过，进一步导致"失败即结束"。

### 2.4 分析慢的结构性原因

- 固定串行阶段：investigation → organization（可选）→ verification → revision（可能）→ verification（二次）→ reporting。
- `agent_runtime.py:107-108`：`generation_retries` 上限被钳制为 1；`action_timeout=120s`、`final_timeout=240s`，长任务大量串行等待。
- `failure_analysis.py:786-792`：`investigator_timeout = 0.60 * timeout`，verifier 固定 `600~900s`，在最坏路径上叠加。
- 每次重试/重跑会重新拉取日志、last-good、commit diff，无中间证据复用。

### 2.5 每日综合报告会消费低质量结果

`reporting/ci_daily_report_builder.py:568 _query_analyses` 按 `job_id` 取 `JobFailureAnalysis`，只判断 `completed/reused`，**不判断报告质量与证据充分性**。图 2 这种"思考截断但状态 completed"的结果会污染日报。

---

## 3. 目标与非目标

### 目标
1. **质量门禁**：任何落库为 `completed` 的报告必须通过"正文完整性 + 结构化摘要 + 证据一致性"校验；不通过则重试或降级为明确的失败，绝不把思考过程当报告。
2. **可观测**：失败按类别（网络/超时/模型/解析/证据不足/配置/未知）与阶段记录，列表和详情均可见原因、次数、下次重试时间。
3. **分级重试**：只对可恢复错误自动重试，带次数上限、指数退避、抖动；不可恢复错误直接终止并提示人工处理。
4. **提速**：降低最坏路径耗时，复用证据，减少无效阶段。
5. **日报隔离**：日报只消费通过质量门禁的分析。

### 非目标
- 不重写 investigation/verifier 的证据推理逻辑（现有 `programmatic_validate` 已较完善）。
- 不更换 LLM 供应商。
- 不改变人工分析入口的交互模型（仍为"重新分析"）。

---

## 4. 总体设计

```
                   ┌───────────────────────────────┐
 手动/自动触发 ──▶ │ analyze_failed_job            │
                   │  ├─ investigation             │
                   │  ├─ verification / revision   │
                   │  └─ reporting ──┐             │
                   └─────────────────┼─────────────┘
                                     ▼
                          ┌─────────────────────┐
                          │ ReportQualityGate   │
                          │ 完整性/结构/思考泄漏 │
                          └──────┬──────┬───────┘
                          pass   │      │ fail
                                 ▼      ▼
                           completed  重试 reporting（N 次）
                                        │ 仍失败
                                        ▼
                              降级：由 ledger 确定性生成报告
                                        │ 证据不足
                                        ▼
                              status=failed + error_category=evidence_insufficient
                                     │
                          ┌──────────▼───────────┐
                          │ FailureErrorClassifier│
                          │ recoverable?          │
                          └──────┬────────┬───────┘
                             yes │        │ no
                                 ▼        ▼
                     队列 pending+退避    dead/需人工
```

核心新增三个组件：

1. `report_quality.py`：报告质量门禁与确定性降级。
2. `failure_errors.py`：错误分类与可恢复性判定。
3. `retry_policy.py`：重试次数、退避、抖动、终态判定。

---

## 5. 详细设计

### 5.1 报告质量门禁 `backend/failure_analysis/report_quality.py`

新增纯函数，输入 `(report_text, ledger, validation, phase_trace)`，输出：

```python
@dataclass
class ReportQualityResult:
    ok: bool
    issues: list[str]          # 结构化问题码
    severity: str              # "ok" | "degradable" | "unusable"
    cleaned_report: str
```

校验规则（按优先级）：

| 规则码 | 检测 |
| --- | --- |
| `empty_report` | 去空白后为空或 < 80 字符 |
| `thinking_leak` | 出现 `让我来整理`、`现在开始撰写`、`最终结论：`（结尾无下文）、`I will now`、`Let me`、`最终答案只能` 等思考/规划标记 |
| `truncated_tail` | 末行以 `：`、`:`、`，`、`,`、`（`、`(` 结尾，或最后一个非空行 < 10 字且无标点结束 |
| `missing_sections` | 缺少必需章节（"观察到的失败"/"根因"/"改进"）中的至少 2 个 |
| `missing_summary_json` | 无 `problem_category/root_cause_summary/improvement_measures_summary` |
| `summary_ledger_mismatch` | 摘要出现 ledger 中不存在的 PR/SHA/文件路径（可审计事实漂移） |
| `placeholder_summary` | 命中 `REPORT_SUMMARY_PLACEHOLDERS` |

处置策略：

- `severity=ok`：正常落库。
- `severity=degradable`（如仅摘要缺失/尾部轻微截断）：清理思考行后，用 ledger **确定性拼装**"观察到的失败/证据链/根因候选/改进建议/证据缺口"，作为正文；摘要字段从 `ledger` + `validation` 生成，禁止调用 LLM 猜。
- `severity=unusable`（思考泄漏且无内容、报告为空）：触发 reporting 重试；重试耗尽仍不可用 → 抛 `ReportQualityError`，`error_category=report_parse_failed`。

确定性降级模板（不依赖 LLM）：

```
## 观察到的失败
{failure_facts}
## 证据链（来自 evidence ledger）
{hypotheses.supporting_evidence + runtime_path_evidence}
## 主要嫌疑 / 候选（按 validation.verdict 决定措辞）
{hypotheses.claim}
## 已排除假设
{rejected hypotheses}
## 证据缺口
{evidence_gaps}
## 后续验证
{verification_actions}
```

> 关键约束：**deterministic fallback 只能转录 ledger 已存在事实**，不做新增推理，避免"为了出报告而编造"。

### 5.2 reporting 阶段改造

位置：`_run_evidence_pipeline` reporting 段（`failure_analysis.py` 约 1060-1100）。

1. 将 reporter 改为**强制 final_answer**：`tools_override=[]` 已满足，但需在 prompt 首尾明确"必须调用 final_answer 一次性输出完整报告，禁止输出计划/思考"。
2. 增加 `report_validation_retries`（默认 1，即最多尝试 2 次）。第一次失败时，用 `reporter.content` 作为反例 + `ReportQualityResult.issues` 构造"修复型 prompt"再生成一次，且缩短上下文。
3. 重试后仍 `unusable`：走 5.1 确定性降级；降级也失败（ledger 无事实）→ `ReportQualityError`。
4. 成功/降级后都写入新字段：
   - `quality_status`: `ok | degraded | failed`
   - `quality_issues`: JSON
   - `report_source`: `llm | deterministic | retried_llm`

保留现有 `enforce_validation_on_report`，但改为在质量门禁**之后**执行，确保措辞与证据等级一致。

### 5.3 错误分类 `backend/failure_analysis/failure_errors.py`

```python
class FailureCategory(str, Enum):
    NETWORK = "network"
    TIMEOUT = "timeout"
    RATE_LIMIT = "rate_limit"
    MODEL_ERROR = "model_error"
    CONFIG_ERROR = "config_error"
    TOOL_ERROR = "tool_error"
    EVIDENCE_INSUFFICIENT = "evidence_insufficient"
    REPORT_PARSE_FAILED = "report_parse_failed"
    CANCELLED = "cancelled"
    UNKNOWN = "unknown"

RECOVERABLE = {NETWORK, TIMEOUT, RATE_LIMIT, TOOL_ERROR, REPORT_PARSE_FAILED}

@dataclass
class ClassifiedFailure:
    category: FailureCategory
    phase: str
    recoverable: bool
    user_message: str   # 中文可读
    detail: str         # 原始异常/堆栈关键行
    suggested_action: str
```

分类规则（基于异常类型 + 文本 + phase，可测试）：

- `asyncio.TimeoutError / TimeoutError / "timed out"` → `TIMEOUT`
- `ConnectionError / httpx.*Error / "connection reset" / "temporarily unavailable"` → `NETWORK`
- `"429" / "rate limit"` → `RATE_LIMIT`
- `"Invalid model" / "401" / "403" / "api key"` → `CONFIG_ERROR`（不可恢复）
- `RuntimeError("...incomplete evidence ledger...")` → `EVIDENCE_INSUFFICIENT`（不可恢复，需人工/补证据）
- `ReportQualityError` → `REPORT_PARSE_FAILED`（可恢复）
- `analysis_status == cancelled` → `CANCELLED`
- 其他 → `UNKNOWN`（默认**不自动重试**，避免放大成本）

阶段来源：`analysis.analysis_phase`（investigation/organization/verification/revision/reporting）在抛错前已持久化，分类器直接读取。

### 5.4 重试策略 `backend/failure_analysis/retry_policy.py`

```python
@dataclass
class RetryDecision:
    should_retry: bool
    retry_after_seconds: int | None
    next_attempt: int
    reason: str

# 配置（默认，可在 failure_analysis_agent_config 覆盖）
DEFAULT_RETRY = {
    "max_attempts": 3,          # 含首次
    "base_seconds": 60,
    "factor": 3,                # 1m -> 3m -> 9m
    "max_seconds": 1800,
    "jitter_ratio": 0.2,
    "per_category_max": {
        "timeout": 2,
        "network": 4,
        "rate_limit": 4,
        "report_parse_failed": 2,
    },
}
```

退避：`delay = min(max_seconds, base * factor**(attempt-1)) * (1 ± jitter)`。

双层重试的职责划分：

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| 进程内 | reporting 输出重试（5.2）、LLM 传输重试（现有 `agent_runtime`） | 整条分析重跑 |
| 队列层 | 可恢复错误的整条分析重试、退避、次数与阈值 | 单次 LLM 调用细节 |

### 5.5 队列层重试打通（关键修复）

当前问题：`analyze_failed_job` 吞异常导致 worker 认为成功。改造：

1. `analyze_failed_job` 保持"始终持久化终态"的能力，但**返回结构化结果**（或抛分类异常）：
   - 建议新增 `AnalysisOutcome` dataclass，或直接抛 `FailureAnalysisError(classified)`。
   - 需要在 API 手动触发路径不改变对外语义：API 仍返回 `failed` 对象；仅 collector 路径感知异常。
2. `collector/executor.py:_run_failure_analysis`：
   ```python
   outcome = await service.analyze_failed_job(...)
   if outcome.status == "failed":
       raise FailureAnalysisError(outcome.classified)   # 交给 worker
   ```
3. `collector/worker.py:_run_task_with_lease` 的 `except` 分支改为：
   - 读取异常中的 `ClassifiedFailure`；
   - `retry = classified.recoverable and policy.should_retry(task.failure_count+1).should_retry`；
   - 将 `category/phase/next_retry_at` 写入 `collection_tasks`（新增列）；
   - 不可恢复或次数耗尽 → `dead`，并确保 `JobFailureAnalysis.analysis_status` 保持 `failed` 且 `error_category` 已写。
4. `_fail_task` 的固定 1 分钟改为使用 `retry_policy` 计算的 `next_retry_at`；`max_failures` 可按任务类型/分类动态传入。
5. 重试任务再次入队时，`dedupe_key` 需允许"上一次为 dead/pending 重试"场景：`TaskManager.requeue` 新方法，显式把 `status='dead'` 且 `failure_count < max` 的任务重置并更新 `next_retry_at`，避免 `INSERT IGNORE` 静默跳过。
6. `analyze_failed_job` 重试时保留 `attempts += 1`，并**复用证据**：将上次 `agent_trace`/日志缓存路径放入 `checkpoint_data`，重试优先复用（见 5.6）。

### 5.6 提速设计

1. **阶段预算可配置**：`investigator/verifier/revision/reporter` 的超时与步数改为配置项，默认收紧：`investigation 60% → 55%`，verifier 上限 `900 → 600`，report 不再固定预留过大。
2. **减少无效 revision**：当 `programmatic_validate` 无 error 且 auditor verdict=`pass/likely` 时不进入 revision（现状已如此，但需确保 `weak_graph` 不误触发）。
3. **证据复用**：
   - 把 job context 构建产物（日志下载路径、last-good 摘要、commit diff）落到临时工作区 key；
   - 同 job 重试时若失败时间/commit 未变，直接复用，跳过 GitHub 重复拉取；
   - `_build_job_context` 内部对 last-good、commit diff、日志下载做 `asyncio.gather` 并发（当前串行）。
4. **reporting 轻量化**：报告阶段不带工具、上下文只喂 `ledger + validation + graph_summary`（现状已如此），但限制 `ledger` 大小（hypotheses 最多 N 条、evidence 截断），降低生成耗时。
5. **阶段耗时持久化**：新增 `phase_durations` JSON（`{"investigation":..., "verification":..., "reporting":...}`），用于定位慢点并展示。
6. **快速失败**：不可恢复错误（配置错误/证据不足）立即终止，不浪费后续阶段。

预期：正常路径减少一次不必要的 revision，可明显降低 P50；最坏路径增加次数上限，避免无限拖长。

### 5.7 准确性增强

1. **报告事实一致性校验**：摘要中出现的 PR/SHA/文件路径必须能在 `ledger`/`trace` 检索到，否则标记 `summary_ledger_mismatch`，降级为"候选"措辞。
2. **日报隔离**：`_query_analyses` 只接收 `analysis_status in (completed, reused) AND quality_status in (ok, degraded)`，且 `degraded` 在日报中标注"降级报告"。
3. **摘要与正文一致**：`root_cause_summary` 必须与报告"主要嫌疑/根因"章节使用同一 verdict 措辞（复用 `enforce_validation_on_report`）。
4. **思考泄漏兜底**：在持久化前统一调用 `strip_reasoning_artifacts(raw)`（集中现有正则），并断言结果不是"计划句"。

---

## 6. 数据模型变更

新增迁移 `database/migrations/failure_analysis_quality.py`（遵循现有迁移风格，仅加列，不破坏数据）：

`job_failure_analysis` 增加：

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `attempts` | INT default 1 | 第几次分析尝试 |
| `error_category` | VARCHAR(30) | 见 5.3 |
| `error_phase` | VARCHAR(30) | investigation/verification/reporting... |
| `error_detail` | TEXT | 原始异常（替代 500 字符限制，保留 `error_message` 作短摘要） |
| `next_retry_at` | TIMESTAMP null | 下次自动重试时间 |
| `quality_status` | VARCHAR(20) default 'unknown' | ok/degraded/failed/unknown |
| `quality_issues` | JSON | 质量门禁问题码列表 |
| `report_source` | VARCHAR(20) | llm/deterministic/retried_llm |
| `phase_durations` | JSON | 各阶段耗时 |

`collection_tasks` 增加（若尚无）：

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `error_category` | VARCHAR(30) | 队列失败分类 |
| `last_phase` | VARCHAR(30) | 最后执行阶段 |

> 兼容：现有 `error_message` 继续保留为面向用户的一句话摘要（≤500），`error_detail` 存完整信息。

---

## 7. API 变更（`backend/api/v1/ci.py`）

1. 列表 `GET /ci/failure-analyses`（约 3477 行）序列化增加：
   `error_category, error_phase, attempts, next_retry_at, quality_status, report_source`。
2. 详情 `GET /ci/failure-analyses/{id}` 增加 `error_detail`、`quality_issues`、`phase_durations`。
3. 新增诊断接口 `GET /ci/failure-analyses/{id}/diagnostics`：返回错误分类、可读说明、建议动作、各阶段耗时、最近 trace（脱敏、截断）。
4. 手动重试接口复用现有分析触发，但需**重置重试上下文**：`attempts` 归零/上限校验、清空 `next_retry_at`、允许 dead 任务重新入队。
5. 批量分析返回结构增强：`{queued, skipped, failed_categories}`，让前端展示"哪些因不可恢复原因未入队"。
6. 配置接口 `failure_analysis_agent_config` 增加：`retry_max_attempts`、`retry_base_seconds`、`retry_factor`、`report_validation_retries`、各阶段 timeout/步数、`auto_retry_enabled`。

## 8. 前端变更

### 8.1 列表页（图 3 修复）
- "分析状态"列：
  - `failed` 时显示**错误分类徽标**（如"超时"/"网络"/"证据不足"/"配置错误"）+ hover 显示 `user_message`。
  - 显示 `attempts`（如"第 2/3 次"）与 `next_retry_at` 倒计时（自动重试开启时）。
  - 点击"分析失败"不再只触发重试，而是打开**失败详情 Popover/Modal**：分类、阶段、可读原因、建议动作、"查看诊断"、复制错误详情、手动重试。
- 提交重试前若 `error_category` 不可恢复，提示"该错误需先处理配置/补充证据"，仍允许强制重试。
- 批量分析完成后展示 `queued/skipped/failed_categories` 摘要。

### 8.2 详情弹窗（`FailureAnalysisDetailModal.tsx`）
- `status=failed`：显示结构化"失败诊断卡片"（分类图标、阶段、`user_message`、`suggested_action`、`error_detail` 折叠）。
- `status=completed`：若 `quality_status=degraded`，顶部提示"该报告由证据账本确定性降级生成，结论为候选"；`quality_issues` 以标签展示。
- 新增"查看诊断"入口，展示 `phase_durations` 与错误分类。

### 8.3 配置页
- 在失败分析 Agent 配置中增加"自动重试"分组：开关、最大次数、退避基数/倍数、报告重试次数、各阶段超时。
- 保存后展示当前生效值。

---

## 9. 关键改造清单（按文件）

| 文件 | 改动 |
| --- | --- |
| `backend/failure_analysis/report_quality.py`（新增） | 质量门禁、思考泄漏/截断检测、确定性降级 |
| `backend/failure_analysis/failure_errors.py`（新增） | 错误分类、可恢复性、中文说明 |
| `backend/failure_analysis/retry_policy.py`（新增） | 退避/次数/抖动/决策 |
| `backend/failure_analysis/failure_analysis.py` | reporting 重试与门禁接线；异常写分类字段；返回结果/抛分类异常；阶段耗时 |
| `backend/failure_analysis/failure_analysis_pipeline.py` | report prompt 强化 final_answer；报告上下文裁剪 |
| `backend/collector/executor.py` | `_run_failure_analysis` 感知失败并抛出分类异常；证据复用 |
| `backend/collector/worker.py` | `_fail_task` 使用策略退避、写分类；不可恢复→dead |
| `backend/infrastructure/tasks/task_manager.py` | 新增 `requeue`、动态 `max_failures` |
| `backend/reporting/ci_daily_report_builder.py` | `_query_analyses` 质量过滤 |
| `backend/api/v1/ci.py` | 列表/详情字段、诊断接口、重试重置、批量摘要、配置项 |
| `database/migrations/failure_analysis_quality.py`（新增） | 加列 |
| `frontend/src/components/FailureAnalysisDetailModal.tsx` | 失败诊断卡片、降级提示 |
| `frontend/src/pages/CIBoard.tsx` | 列表错误分类/重试/失败详情 |
| `frontend/src/services/failureAnalysis.ts` | 类型与接口 |
| `frontend/src/pages/SystemConfig.tsx` | 重试配置项 |

---

## 10. 实施阶段

1. **P0 质量门禁（止血图 2）**：新增 `report_quality.py` + reporting 重试 + 确定性降级 + 持久化 `quality_status/quality_issues/report_source`。此阶段即可阻止"思考内容当报告"。
2. **P1 失败可观测**：新增错误分类与字段，列表/详情展示错误原因与阶段。修复图 3。
3. **P2 分级重试**：打通队列层重试（修复吞异常）、退避策略、dead-letter、配置项、手动重试重置。
4. **P3 提速与准确性**：证据复用、并发拉取、阶段预算配置、阶段耗时、日报质量过滤、摘要事实一致性校验。
5. **P4 前端完善**：批量摘要、倒计时、诊断入口。

---

## 11. 测试计划

### 单元测试
- `report_quality`：
  - 输入图 2 原文（"现在开始撰写报告。最终结论："）→ `thinking_leak` + `truncated_tail` + `missing_summary_json`，`severity=unusable`。
  - 正常图 1 文本 → `ok`。
  - 仅有摘要 JSON 无正文 → `missing_sections`。
  - ledger 无对应 SHA → `summary_ledger_mismatch`。
- `failure_errors`：各类异常/文本/phase 映射，可恢复性判定。
- `retry_policy`：退避序列、分类上限、抖动范围、耗尽判定。
- `analyze_failed_job`：模拟 reporter 返回思考段 → 触发重试 → 降级；模拟超时 → `error_category=timeout, recoverable=True`。
- 队列：模拟 `analyze_failed_job` 抛 `TimeoutError` → worker 置 `pending` 且 `next_retry_at` 递增；第 N 次 → `dead`；`GitHubAuthenticationError`/`CONFIG_ERROR` → 立即 `dead`。

### 集成测试
- 端到端：失败 Job → 自动分析 → 报告质量通过 → 日报包含；质量不通过 → 重试 → 降级 → 日报标注。
- 手动重试：失败后点击重试，`attempts` 重置、dead 任务可重新入队。

### 回归
- 现有 `backend/tests` 中 failure_analysis 相关测试全绿。
- `uv run ruff check .`、`uv run mypy .`（按 AGENTS.md）。

---

## 12. 风险与取舍

| 风险 | 应对 |
| --- | --- |
| 质量门禁误杀正常报告 | 规则仅拦截明确信号（思考标记/尾部冒号/空/缺摘要），并提供 `degraded` 而非直接 failed；保留原文到 trace 供审计 |
| 自动重试放大 LLM 成本 | 仅可恢复分类重试、分类级上限、指数退避、全局开关 |
| 降级报告被误读为确认根因 | `validation.verdict` 决定措辞，降级报告强制"候选/待复现"，日报标注"降级" |
| 迁移影响生产 | 仅加列、可空、有默认值；遵循 `operations/production/migrate.sh`，不触碰用户数据 |
| 队列层改造改变现有语义 | API 手动路径保持返回 `failed` 对象；仅 collector 路径利用分类异常重试 |

---

## 13. 验收标准

1. 图 2 类型输出（思考截断）**不再**以 `completed` 落库；要么重新生成完整报告，要么 `quality_status=degraded` 且正文为结构化账本内容。
2. 图 3 列表可看到失败分类、阶段、次数、下次重试时间，并可打开诊断详情。
3. 网络/超时/报告解析失败会自动重试，退避递增，超过阈值转 dead 并保留最终原因；配置错误/证据不足不自动重试。
4. 日报只消费质量合格的报告，降级报告有明确标注。
5. 正常分析的最坏耗时下降，阶段耗时可在诊断中查看。
