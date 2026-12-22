"""特性覆盖视察：让大模型从全量上游用例里挑出与某个特性相关的用例，并总结问题。

这里放纯函数（构造 prompt、解析模型输出、拼装证据），服务层只负责取数和调用
大模型，因此口径与解析逻辑都可以直接用单测覆盖。
"""
from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping
from typing import Any

# 首页「热门特性」按钮，先只放一个；后续可以直接加
HOT_FEATURES: tuple[str, ...] = ("v1/messages",)

MAX_FEATURE_CHARS = 120
# 相关用例上限只作为"防止模型把半个仓库都列出来"的安全阀，不追求截断：
# 超限时会在结果里标记 truncated，前端明确提示，不会静默丢用例。
MAX_SELECTED = 200
# 送进模型的全量路径上限：vLLM 单版本约 2000 条，留足余量
MAX_PROMPT_PATHS = 6000

SEVERITIES = ("high", "medium", "low")


def normalize_feature(raw: str) -> str:
    """清理用户输入的特性名。"""
    feature = " ".join((raw or "").split())
    if not feature:
        raise ValueError("请输入要视察的特性")
    if len(feature) > MAX_FEATURE_CHARS:
        raise ValueError(f"特性名过长（最多 {MAX_FEATURE_CHARS} 个字符）")
    return feature


def build_selection_prompt(feature: str, version: str | None, paths: list[str]) -> tuple[str, str]:
    """第一阶段：让模型从全量用例路径中挑出相关用例。"""
    system_prompt = (
        "你是 vLLM 上游测试分析助手。用户会给出一个「特性」名称，以及该版本 vLLM 仓库 "
        "tests/ 目录下全部用例的文件路径。请判断哪些用例与该特性相关。\n\n"
        "判断规则：\n"
        "- 直接测试该特性的用例（如 v1/messages 对应 tests/entrypoints/anthropic/test_messages.py）；\n"
        "- 该特性的集成、端到端、协议转换、错误处理等用例也算相关；\n"
        "- 只依据路径与文件名判断，绝不能编造列表里不存在的路径；\n"
        "- 请挑出**全部**相关用例，不要因为数量多而省略；\n"
        f"- 如果相关用例超过 {MAX_SELECTED} 条，按相关度保留前 {MAX_SELECTED} 条；\n"
        "- 按相关度从高到低排序；确实没有相关用例时，matched_paths 返回空数组。\n\n"
        "严格输出 JSON（不要代码块、不要多余文字）：\n"
        '{"feature_interpretation": "用一句话解释这个特性在 vLLM 中是什么", '
        '"matched_paths": ["tests/..."], "confidence": "high|medium|low"}'
    )
    shown = paths[:MAX_PROMPT_PATHS]
    path_text = "\n".join(shown)
    user_prompt = (
        f"特性：{feature}\n"
        f"上游版本：{version or '未知'}\n"
        f"tests/ 下共有 {len(shown)} 个用例文件，路径如下：\n{path_text}\n\n"
        "请挑出与该特性相关的用例。"
    )
    return system_prompt, user_prompt


def _extract_json(text: str) -> dict[str, Any]:
    """从模型输出里取出 JSON 对象（兼容代码块包裹、前后有解释文字的情况）。"""
    raw = (text or "").strip()
    if not raw:
        return {}
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, re.DOTALL)
    if fenced:
        raw = fenced.group(1)
    else:
        start = raw.find("{")
        end = raw.rfind("}")
        if start == -1 or end <= start:
            return {}
        raw = raw[start : end + 1]
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return payload if isinstance(payload, dict) else {}


def parse_selection(content: str, valid_paths: Iterable[str]) -> dict[str, Any]:
    """解析第一阶段输出：只保留真实存在的路径，去重并按相关度顺序截断。

    ``reported_total`` 是模型给出且真实存在的路径总数；超过 ``MAX_SELECTED``
    时用 ``truncated`` 标记，前端会明确提示"只展示了前 N 条"，不静默丢数据。
    """
    valid = set(valid_paths)
    payload = _extract_json(content)
    collected: list[str] = []
    seen: set[str] = set()
    for item in payload.get("matched_paths") or []:
        if not isinstance(item, str):
            continue
        path = item.strip()
        if path in valid and path not in seen:
            seen.add(path)
            collected.append(path)
    matched = collected[:MAX_SELECTED]
    confidence = str(payload.get("confidence") or "").lower()
    if confidence not in SEVERITIES:
        confidence = "medium"
    interpretation = str(payload.get("feature_interpretation") or "").strip()
    return {
        "interpretation": interpretation,
        "paths": matched,
        "reported_total": len(collected),
        "truncated": len(collected) > len(matched),
        "confidence": confidence,
    }


def build_evidence(
    selected_paths: Iterable[str],
    case_rows: Iterable[Any],
    issue_rows: Iterable[Any],
) -> list[dict[str, Any]]:
    """把库里的用例结果和 issue 合并成按用例聚合的证据结构。

    ``case_rows`` / ``issue_rows`` 是带有 ORM 属性的对象（测试里可用
    SimpleNamespace 代替），只读取需要的字段。
    """
    entries: dict[str, dict[str, Any]] = {
        path: {"path": path, "weekly": None, "version": None, "issues": []}
        for path in selected_paths
    }
    for row in case_rows:
        entry = entries.get(getattr(row, "test_path", ""))
        if entry is None:
            continue
        scope = getattr(row, "scope", "")
        if scope not in ("weekly", "version"):
            continue
        entry[scope] = {
            "status": getattr(row, "status", None),
            "category": getattr(row, "category", None),
            "analysis": getattr(row, "analysis", None),
            "snippet": getattr(row, "snippet", None),
        }
    for issue in issue_rows:
        entry = entries.get(getattr(issue, "test_path", "") or "")
        if entry is None:
            continue
        number = getattr(issue, "issue_number", None)
        if number is not None and any(item["number"] == number for item in entry["issues"]):
            continue
        entry["issues"].append(
            {
                "number": number,
                "title": getattr(issue, "issue_title", None),
                "state": getattr(issue, "state", None),
                "url": getattr(issue, "issue_url", None),
            }
        )
    ordered = []
    for path in entries:
        item = entries[path]
        item["issues"].sort(key=lambda row: (row.get("state") != "open", row.get("number") or 0))
        ordered.append(item)
    return ordered


def _evidence_text(evidence: Iterable[Mapping[str, Any]]) -> str:
    lines: list[str] = []
    for item in evidence:
        lines.append(f"- {item['path']}")
        weekly = item.get("weekly")
        if weekly:
            category = weekly.get("category") or "未分类"
            analysis = (weekly.get("analysis") or "").strip()
            detail = f"原因：{category}" + (f"；分析：{analysis}" if analysis else "")
            lines.append(f"  本周 CI：{weekly.get('status')}（{detail}）")
        else:
            lines.append("  本周 CI：未纳入本周执行")
        versioned = item.get("version")
        if versioned:
            lines.append(f"  新增用例集：{versioned.get('status')}")
        local = item.get("local")
        if local:
            category = local.get("category")
            suffix = f"（原因：{category}）" if category else ""
            lines.append(
                f"  上游测试情况：{local.get('status') or 'unknown'}"
                f"（{local.get('version') or '历史'}）{suffix}"
            )
        else:
            lines.append("  上游测试情况：无历史执行记录")
        issues = item.get("issues") or []
        if issues:
            issue_text = "；".join(
                f"#{row.get('number')} [{row.get('state')}] {row.get('title') or ''}".strip()
                for row in issues
            )
            lines.append(f"  关联 issue：{issue_text}")
        else:
            lines.append("  关联 issue：无")
    return "\n".join(lines)


def build_report_prompt(
    feature: str,
    interpretation: str,
    version: str | None,
    evidence: list[dict[str, Any]],
) -> tuple[str, str]:
    """第二阶段：基于证据让模型写覆盖情况与问题总结。"""
    system_prompt = (
        "你是 vLLM Ascend 测试质量分析专家。基于给定数据，分析某个特性在上游用例中的覆盖情况，"
        "以及这些用例在 vllm-ascend 上的执行情况。\n\n"
        "要求：\n"
        "- 只能引用提供的数据，不得编造用例路径、执行状态或 issue 编号；\n"
        "- 对每条用例给出「涉及情况」：这条用例测什么、为什么与该特性相关，每条不超过 50 字；\n"
        "- 相关用例可能多达上百条，逐条给出即可，不要合并省略；\n"
        "- 重点找出：失败/跳过/未纳入本周 CI 的用例、关联的未关闭 issue、明显的覆盖缺口；\n"
        "- 结论要具体，不要空话。\n\n"
        "严格输出 JSON（不要代码块、不要多余文字）：\n"
        '{"summary": "200 字以内的总体结论", '
        '"cases": [{"path": "tests/...", "involvement": "这条用例的涉及情况"}], '
        '"problems": [{"title": "...", "detail": "...", "severity": "high|medium|low"}], '
        '"coverage_gaps": ["..."], "conclusion": "一句话结论"}'
    )
    user_prompt = (
        f"特性：{feature}\n"
        f"特性解释：{interpretation or '（未提供）'}\n"
        f"上游版本：{version or '未知'}\n\n"
        "相关用例及其执行情况（本周 CI = 在 vllm-ascend 上运行的 E2E-upstream 用例）：\n"
        f"{_evidence_text(evidence)}\n\n"
        "请输出分析报告。"
    )
    return system_prompt, user_prompt


def parse_report(content: str, valid_paths: Iterable[str]) -> dict[str, Any]:
    """解析第二阶段输出，并把模型可能写错的结构收敛到固定形状。"""
    valid = set(valid_paths)
    payload = _extract_json(content)
    summary = str(payload.get("summary") or "").strip()
    conclusion = str(payload.get("conclusion") or "").strip()

    involvements: dict[str, str] = {}
    for item in payload.get("cases") or []:
        if not isinstance(item, Mapping):
            continue
        path = str(item.get("path") or "").strip()
        if path in valid:
            involvements[path] = str(item.get("involvement") or "").strip()

    problems: list[dict[str, str]] = []
    for item in payload.get("problems") or []:
        if not isinstance(item, Mapping):
            continue
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        severity = str(item.get("severity") or "").lower()
        problems.append(
            {
                "title": title,
                "detail": str(item.get("detail") or "").strip(),
                "severity": severity if severity in SEVERITIES else "medium",
            }
        )

    gaps = [str(item).strip() for item in payload.get("coverage_gaps") or [] if str(item).strip()]
    return {
        "summary": summary,
        "conclusion": conclusion,
        "involvements": involvements,
        "problems": problems,
        "gaps": gaps,
    }
