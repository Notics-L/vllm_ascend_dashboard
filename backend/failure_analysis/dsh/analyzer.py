"""Concise, Daily-style structured failure analysis prompt and output schema for CI/Nightly DSH.

Completely standalone from ``daily_pipeline`` and free of legacy skill / artifact pre-download bloat.
"""

from __future__ import annotations

import json
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from failure_analysis.dsh.runtime import CIAnalysisContext

CICategory = Literal[
    "code",
    "version_compatibility",
    "environment",
    "test_case",
    "workflow_execution",
    "unclassified",
    "insufficient_evidence",
]

CATEGORY_ZH_MAP: dict[str, str] = {
    "code": "代码问题",
    "version_compatibility": "版本配套问题",
    "environment": "环境问题",
    "test_case": "用例问题",
    "workflow_execution": "workflow执行问题",
    "unclassified": "未能分类",
    "insufficient_evidence": "未能分类",
}

MARKDOWN_CODE_BLOCK_RE = re.compile(
    r"^[ \t]*```([^`\r\n]*)[\r\n]+(.*?)^[ \t]*```[ \t]*\r?$",
    re.MULTILINE | re.DOTALL,
)


class CIEvidenceItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    kind: Literal["log", "artifact", "run", "code", "pr", "document"] = "log"
    url: str = ""
    detail: str = ""


class CIComparisonItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    repository: str = ""
    successful_sha: str | None = None
    failed_sha: str = ""
    commit_count: int | None = None


class CICandidatePRItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    url: str = ""
    title: str = ""
    confidence: Literal["high", "medium", "low"] = "medium"
    reason: str = ""
    caveat: str = ""
    detail: str = ""
    evidence: list[CIEvidenceItem] = Field(default_factory=list)


class CIStructuredAnalysis(BaseModel):
    model_config = ConfigDict(extra="ignore")

    category: CICategory = "unclassified"
    secondary_categories: list[CICategory] = Field(default_factory=list)
    reached_test_step: bool | None = None
    is_ci_issue: bool | None = None
    ci_issue_reason: str = ""
    headline: str = ""
    pr_verdict: Literal["confirmed", "suspected", "inconclusive", "not_applicable"] = "inconclusive"
    culprit_pr_url: str = ""
    direct_cause: str = ""
    failed_step: str = ""
    error_signal: str = ""
    key_findings: list[str] = Field(default_factory=list)
    summary: str = ""
    evidence: list[CIEvidenceItem] = Field(default_factory=list)
    comparisons: list[CIComparisonItem] = Field(default_factory=list)
    candidate_prs: list[CICandidatePRItem] = Field(default_factory=list)
    missing_information: list[str] = Field(default_factory=list)
    suggestions: list[str] = Field(default_factory=list)
    suggestion: str = ""


def build_ci_dsh_prompt(context: CIAnalysisContext, *, workflow_name: str, job_name: str) -> str:
    """Build a crisp, on-demand task prompt that lets DSH investigate strictly via MCP tools."""
    task_data = {
        "repository": context.repository,
        "workflow_name": workflow_name,
        "job_name": job_name,
        "case_name": context.case_name or None,
        "branch": context.branch or None,
        "hardware": context.hardware or None,
        "failure_url": context.failure_url,
        "failure_run_id": context.failure_run_id,
        "failure_job_id": context.failure_job_id,
        "success_url": context.success_url or None,
        "success_run_id": context.success_run_id,
        "success_job_id": context.success_job_id,
    }
    schema = CIStructuredAnalysis.model_json_schema()
    return (
        "请对下面这个 CI / Nightly 失败 Job 做根因分析，并用简体中文输出**高度精炼、结构化**的结论与证据。\n\n"
        "调查步骤要求：\n"
        "1. 先调用 `get_ci_job_context(target=\"failure\")` 查看 Job 步骤执行序列、失败步骤与 `head_sha`，"
        "重点确认 workflow 步骤**是否真正走到了用例测试执行步骤**（如 `Run Pytest` / AISBench / 测试命令）。\n"
        "2. 调用 `search_ci_job_log(target=\"failure\", from_end=true, limit=80)` 查看日志尾部报错，"
        "再按需使用关键词（如 `Traceback`、`Error`、`FAILED`、`AssertionError`、`RuntimeError`）检索关键报错上下文。\n"
        "3. **按需查看 Artifact 日志**：当控制台日志只有外层包装报错（如 `some aisbench cases failed`、服务启动异常、精度下降或缺少详细堆栈/NPU日志）时，"
        "调用 `list_ci_run_artifacts(target=\"failure\", name_filter=...)` 查找与本用例相关的 Artifact（如 `aisbench-outputs-*`、`*-ascend-logs`），"
        "再用 `read_ci_artifact(artifact_id, file_path=\"\")` 查看压缩包内文件列表（支持自动递归展开嵌套的 `.tar.gz`/`.tgz`/`.zip`，如 `ascend-logs.tar.gz` 内的 `rank-0.log`、`vllm*_logs.txt`、`plog`）并按需读取关键日志文件；必要时也可对比 `target=\"success\"` 的基线 Artifact。"
        "不要盲目下载与本用例无关的 Artifact。\n"
        "4. **按需查看同轮次其他 Job**：当怀疑是环境故障、镜像/依赖问题或 workflow 整体异常时，"
        "调用 `list_ci_run_jobs(target=\"failure\")` 判断同轮次其他用例是否大面积在相同步骤失败，还是仅当前用例单独失败。\n"
        "5. 若需了解用例配置，可调用 `get_nightly_case_config()`。\n"
        "6. **定位引入 PR**：只要问题可能与代码、用例或 workflow/脚本改动有关（包括 `code`、`test_case`、`version_compatibility`，"
        "以及由 PR 改动引发的 `workflow_execution`），且存在成功基线（`success_job_id`），"
        "请调用 `get_ci_job_context(target=\"success\")` 获取基线 `head_sha`，"
        "并通过 `read_ci_repository`（`compare` / `associated_prs` / `pr_files` / `file`）定位疑似引入问题的 PR 与代码变更。\n"
        "7. 所有结论必须以工具查到的真实日志/Artifact/代码为依据，严禁编造 URL、行号、文件名或 PR 编号；证据不足时归类为 `unclassified`。\n\n"
        "问题分类定义（必须从以下 6 类中选择主分类 `category`）：\n"
        "1. `code`（代码问题）：业务代码（vllm / vllm-ascend 等）逻辑缺陷、算子/模型/精度/性能回归或运行崩溃。\n"
        "2. `version_compatibility`（版本配套问题）：vllm / vllm-ascend / CANN / torch / torch_npu / 第三方依赖版本不配套或接口变更导致的失败。\n"
        "3. `environment`（环境问题）：Runner 节点/容器、NPU 硬件/驱动/卡异常、磁盘/内存不足、网络/镜像拉取/下载超时或基础设施故障。\n"
        "4. `test_case`（用例问题）：测试用例脚本、YAML 配置、断言/精度阈值或测试数据本身缺陷导致的失败。\n"
        "5. `workflow_execution`（workflow执行问题）：GitHub Actions workflow 编排、步骤脚本、权限/参数/矩阵配置或前置准备步骤本身执行失败。\n"
        "6. `unclassified`（未能分类）：日志过期不可得、信息残缺或现有证据不足以归入上述 5 类。\n"
        "- **交叉归类（`secondary_categories`）**：若问题同时具备关联原因，可补充次分类数组。例如：某个 PR 修改了 `.github/workflows/` 或启动脚本导致 workflow 执行失败，"
        "主分类填 `workflow_execution`，`secondary_categories` 填 `[\"code\"]`，并继续追查引入该问题的 PR；无交叉时填 `[]`。\n\n"
        "是否为 CI 问题导致失败（与问题分类正交，务必准确填写）：\n"
        "- `reached_test_step`（布尔或 null）：根据 Job 的 steps 执行情况，判断是否真正走到了用例测试执行步骤（如 `Run Pytest`/模型评测）。"
        "在拉代码、镜像/环境准备、workflow 前置步骤即失败的填 `false`；已进入用例测试执行的填 `true`；步骤信息缺失填 `null`。\n"
        "- `is_ci_issue`（布尔或 null）：是否判定为 CI 问题导致失败。\n"
        "  - 若**未走到用例测试**（`reached_test_step = false`），通常为 `true`（常见于 `workflow_execution`、`environment`，包括 PR 改坏 workflow 执行逻辑）。\n"
        "  - 若**已走到用例测试**（`reached_test_step = true`），业务代码回归、版本配套、用例自身问题填 `false`；"
        "仅当测试中途发生 Runner 掉线、NPU 环境/硬件故障、网络/基础设施中断或 workflow 调度异常强杀时填 `true`。\n"
        "  - 若信息不足无法判断，填 `null`。\n"
        "- `ci_issue_reason`：≤ 40 字的一句话说明判定依据（如 `未走到用例测试步骤，在环境准备阶段失败` 或 `已进入 Run Pytest，属模型精度回归，非 CI 问题`）。\n\n"
        "表达与结构化约束（非常重要，严禁输出长段文字墙，必须说人话、简短直白）：\n"
        "- **通俗易懂原则**：`headline`、`direct_cause`、`summary`、`candidate_prs[].reason` 和 `suggestions` 必须用日常研发一看就懂的简短中文说清「哪里坏了、为什么坏、怎么处理」；**不要**把内部函数调用链（如 `foo→bar(flag=True)`）、未翻译解释的大段英文报错或晦涩 Git 术语简写塞进结论，也不要在不同字段里车轱辘话重复同一意思；具体异常名、调用栈和文件行号统一放到 `error_signal` 或 `evidence` 中。\n"
        "- `headline`：超精炼的 **1 句短结论**（≤ 30 字），直接给出定性结论（如 `节点缺少本地模型缓存导致离线启动失败`、`由 PR #12345 引入的精度回归`、`Runner 磁盘空间不足导致启动失败`）；**严禁**写入 40 位 SHA、相差提交数或“失败步骤为 xxx”等细节（这些单独放在下方字段）。\n"
        "- `comparisons`：每个代码仓的对比项中尽量填写 `commit_count`（相差提交数整数），前端会展示在「代码对比」行旁边。\n"
        "- `pr_verdict`：引入 PR 定位结论：`confirmed`（有直接证据锁定引入 PR）/ `suspected`（有首要怀疑 PR 但需复跑或 bisect 验证）/ `inconclusive`（存在提交区间差异但无法锁定单个 PR）/ `not_applicable`（非代码改动引起）。\n"
        "- `culprit_pr_url`：当 `pr_verdict` 为 `confirmed` 或 `suspected` 时，填写最核心的那个 PR 的完整 GitHub URL；否则留空。\n"
        "- `direct_cause`：1 句话**失败直接原因**（≤ 70 字），写清直接触发失败的报错或指标异常（例如：`AISBench gsm8k-lite 精度 90.62 低于下限 93，较基线 96.88 下降 6.25%`）。\n"
        "- `failed_step`：失败的 CI 步骤名称（简短原文，如 `Run Pytest (YAML-driven)`）。\n"
        "- `error_signal`：最关键的 1 条报错信息或异常（≤ 80 字）。\n"
        "- `summary`：与 `headline` 一致或略作补充的 1~2 句简短摘要（≤ 100 字）；`key_findings` 留空数组即可，无需重复展开。\n"
        "- `candidate_prs`：仅列最相关的 1~3 个 PR，拆出 `title`、`confidence`（high/medium/low）、`reason`（≤ 70 字）、`caveat`（存疑点，≤ 70 字）。\n"
        "- `suggestions`：1~3 条**真正可执行的具体处理建议**数组（每条 ≤ 85 字，宁缺毋滥，不要凑条数）：\n"
        "  - **严禁套话/空话**：禁止输出「建议进一步排查」「建议开发关注」「建议复跑观察」「建议检查环境/网络」「建议加强监控或补充测试」等放之四海而皆准的废话。\n"
        "  - **必须带出本次失败的具体抓手**：例如明确指出「临时 revert PR #xxx 并重跑 `<用例名>`」「在 `<repo>` 的 `<base_sha>..<head_sha>`（N 个提交）上对 `<pytest/用例>` 执行 git bisect」「核查 `<文件路径>` 中 `<函数/配置/门控条件>`」「核对 `<组件A 版本>` 与 `<组件B 版本>` 配套并升级/回退 `<具体包>`」「修复 `.github/workflows/<文件>` 的 `<步骤/参数>` 或联系 CI 运维处理 `<Runner/环境具体异常>`」。\n"
        "  - 若确实证据不足，仅给 1 条具体的补齐证据动作（如开启何种日志/重跑保留何种 Artifact），严禁编造或凑数。\n"
        "- `evidence`：精选 3~6 条最核心证据即可，每条 `detail` ≤ 80 字；来自 Artifact 的证据将 `kind` 设为 `artifact`。\n\n"
        "最终请**只返回一个符合下方 JSON Schema 的 JSON 对象**（可用 ```json 代码块包裹）：\n"
        f"任务数据：\n```json\n{json.dumps(task_data, ensure_ascii=False, indent=2)}\n```\n\n"
        f"输出 Schema：\n```json\n{json.dumps(schema, ensure_ascii=False)}\n```"
    )


def _extract_json_candidate(raw: str) -> str | None:
    text = raw.strip()
    if text.startswith("{") and text.endswith("}"):
        return text
    blocks = [
        body.strip()
        for lang, body in MARKDOWN_CODE_BLOCK_RE.findall(text)
        if lang.strip().lower() in {"", "json"} and body.strip().startswith("{")
    ]
    if blocks:
        return blocks[-1]
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        return text[start : end + 1]
    return None


def _normalize_structured_result(parsed: CIStructuredAnalysis) -> CIStructuredAnalysis:
    if parsed.category == "insufficient_evidence":
        parsed.category = "unclassified"
    dedup_secondary: list[CICategory] = []
    for item in parsed.secondary_categories:
        normalized_item: CICategory = "unclassified" if item == "insufficient_evidence" else item
        if normalized_item != parsed.category and normalized_item not in dedup_secondary:
            dedup_secondary.append(normalized_item)
    parsed.secondary_categories = dedup_secondary

    if parsed.is_ci_issue is None:
        if parsed.reached_test_step is False or parsed.category in {"workflow_execution", "environment"}:
            parsed.is_ci_issue = True
        elif parsed.reached_test_step is True and parsed.category in {
            "code",
            "version_compatibility",
            "test_case",
        }:
            parsed.is_ci_issue = False

    if not parsed.headline.strip() and parsed.summary.strip():
        first_sentence = re.split(r"[。\n]", parsed.summary.strip(), maxsplit=1)[0].strip()
        parsed.headline = first_sentence[:120]
    if not parsed.summary.strip() and parsed.headline.strip():
        parsed.summary = parsed.headline.strip()
    if not parsed.suggestions and parsed.suggestion.strip():
        parts = [
            item.strip()
            for item in re.split(r"(?:^|\s+)(?:\d+[)）.、]\s*)", parsed.suggestion.strip())
            if item.strip()
        ]
        parsed.suggestions = parts or [parsed.suggestion.strip()]
    if not parsed.suggestion.strip() and parsed.suggestions:
        parsed.suggestion = "\n".join(f"{idx}. {item}" for idx, item in enumerate(parsed.suggestions, 1))
    return parsed


def parse_ci_dsh_output(raw: str) -> tuple[CIStructuredAnalysis, bool]:
    """Parse DSH output into ``CIStructuredAnalysis``. Returns ``(result, structured_ok)``."""
    cleaned = re.sub(r"<think>.*?</think>", "", raw or "", flags=re.DOTALL).strip()
    candidate = _extract_json_candidate(cleaned)
    if candidate:
        try:
            parsed = _normalize_structured_result(CIStructuredAnalysis.model_validate_json(candidate))
            if parsed.headline.strip() or parsed.summary.strip():
                return parsed, True
        except ValidationError:
            try:
                obj = json.loads(candidate)
                if isinstance(obj, dict):
                    parsed = _normalize_structured_result(CIStructuredAnalysis.model_validate(obj))
                    if parsed.headline.strip() or parsed.summary.strip():
                        return parsed, True
            except Exception:  # noqa: BLE001
                pass

    # Graceful fallback if model returned readable Chinese Markdown without JSON wrapper.
    fallback_summary = cleaned[:2000] if cleaned else "模型未返回有效分析内容"
    return (
        _normalize_structured_result(
            CIStructuredAnalysis(
                category="unclassified",
                summary=fallback_summary,
                missing_information=["模型未按结构化 JSON 输出，已保留原始分析结论供参考"],
            )
        ),
        False,
    )


def build_storage_payload(result: CIStructuredAnalysis, *, context: CIAnalysisContext) -> dict[str, Any]:
    """Build JSON payload persisted into ``JobFailureAnalysis.evidence_ledger``."""
    return {
        "schema_version": "ci-dsh-v2",
        "failure_url": context.failure_url,
        "success_url": context.success_url or None,
        "case_name": context.case_name or None,
        "branch": context.branch or None,
        "hardware": context.hardware or None,
        "classification": {
            "category": result.category,
            "secondary_categories": list(result.secondary_categories),
            "reached_test_step": result.reached_test_step,
            "is_ci_issue": result.is_ci_issue,
            "ci_issue_reason": result.ci_issue_reason,
            "headline": result.headline,
            "pr_verdict": result.pr_verdict,
            "culprit_pr_url": result.culprit_pr_url,
            "direct_cause": result.direct_cause,
            "failed_step": result.failed_step,
            "error_signal": result.error_signal,
            "key_findings": list(result.key_findings),
            "summary": result.summary,
            "evidence": [item.model_dump() for item in result.evidence],
            "missing_information": list(result.missing_information),
        },
        "localization": {
            "comparisons": [item.model_dump() for item in result.comparisons],
            "candidate_prs": [item.model_dump() for item in result.candidate_prs],
        }
        if (result.comparisons or result.candidate_prs)
        else None,
        "suggestions": list(result.suggestions),
        "suggestion": result.suggestion,
    }


def category_to_zh(category: str) -> str:
    return CATEGORY_ZH_MAP.get(category, "未能分类")
