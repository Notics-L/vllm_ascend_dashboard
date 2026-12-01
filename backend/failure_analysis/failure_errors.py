"""失败分析错误分类与可恢复性判定。

把底层异常（网络/超时/模型/解析/配置/证据不足）归类为稳定的分类码，
供持久化、前端展示与队列重试共同使用。
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class FailureCategory(StrEnum):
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


RECOVERABLE_CATEGORIES = frozenset({
    FailureCategory.NETWORK,
    FailureCategory.TIMEOUT,
    FailureCategory.RATE_LIMIT,
    FailureCategory.TOOL_ERROR,
    FailureCategory.REPORT_PARSE_FAILED,
})

_MESSAGES: dict[FailureCategory, tuple[str, str]] = {
    FailureCategory.NETWORK: (
        "网络连接异常，无法访问模型或代码仓",
        "稍后自动重试；若持续失败请检查网络与代理配置",
    ),
    FailureCategory.TIMEOUT: (
        "分析超时，模型或工具调用未在限定时间内完成",
        "稍后自动重试；可在配置中适当提高阶段超时时间",
    ),
    FailureCategory.RATE_LIMIT: (
        "模型接口触发限流",
        "稍后自动重试；请检查模型配额与并发",
    ),
    FailureCategory.MODEL_ERROR: (
        "模型返回错误或不可用",
        "检查模型名称、服务状态与网关日志后重试",
    ),
    FailureCategory.CONFIG_ERROR: (
        "模型/凭据/运行配置错误",
        "修正 API Key、模型名称或 Base URL 后再重试",
    ),
    FailureCategory.TOOL_ERROR: (
        "日志/代码仓工具调用失败",
        "稍后自动重试；若持续失败请检查日志下载与仓库缓存",
    ),
    FailureCategory.EVIDENCE_INSUFFICIENT: (
        "证据不足，未形成可审计的失败事实或根因链",
        "补充失败日志、关联变更等证据后重新分析",
    ),
    FailureCategory.REPORT_PARSE_FAILED: (
        "报告生成结果不完整或无法解析",
        "系统会重试生成；若仍失败将使用证据账本降级生成报告",
    ),
    FailureCategory.CANCELLED: (
        "分析已被手动取消",
        "如需结果请重新触发分析",
    ),
    FailureCategory.UNKNOWN: (
        "分析失败，原因未归类",
        "查看错误详情与各阶段耗时，必要时手动重试",
    ),
}


@dataclass
class ClassifiedFailure:
    category: FailureCategory
    phase: str
    recoverable: bool
    user_message: str
    detail: str
    suggested_action: str

    def to_dict(self) -> dict[str, str]:
        return {
            "category": self.category.value,
            "phase": self.phase,
            "recoverable": self.recoverable,
            "user_message": self.user_message,
            "detail": self.detail,
            "suggested_action": self.suggested_action,
        }


class FailureAnalysisError(RuntimeError):
    """Carries a classified failure from the service to the queue worker."""

    def __init__(self, classified: ClassifiedFailure):
        super().__init__(classified.user_message)
        self.classified = classified


def from_stored(
    category: str | None,
    phase: str | None,
    user_message: str | None,
    detail: str | None,
) -> ClassifiedFailure:
    """Rebuild a classified failure from persisted analysis columns."""
    try:
        cat = FailureCategory(category or FailureCategory.UNKNOWN.value)
    except ValueError:
        cat = FailureCategory.UNKNOWN
    user_message, action = _MESSAGES[cat]
    return ClassifiedFailure(
        category=cat,
        phase=phase or "unknown",
        recoverable=cat in RECOVERABLE_CATEGORIES,
        user_message=user_message,
        detail=(detail or user_message or "")[:4000],
        suggested_action=action,
    )


def _text(exc: BaseException | str) -> str:
    if isinstance(exc, BaseException):
        return f"{exc.__class__.__name__}: {exc}".strip()
    return str(exc or "").strip()


def classify_failure(
    exc: BaseException | str,
    phase: str = "",
    *,
    cancelled: bool = False,
) -> ClassifiedFailure:
    """Map an exception/message to a stable category and retry decision."""
    text = _text(exc)
    lower = text.lower()
    phase = phase or "unknown"

    if cancelled or "analysis cancelled" in lower or "用户手动取消" in text:
        category = FailureCategory.CANCELLED
    elif any(marker in lower for marker in (
        "invalid model", "incorrect api key", "authentication", "unauthorized",
        "invalid api key", "permission denied", "model_not_found", "invalid_request",
        "401", "403",
    )):
        category = FailureCategory.CONFIG_ERROR
    elif "rate limit" in lower or "ratelimit" in lower or "429" in lower:
        category = FailureCategory.RATE_LIMIT
    elif any(marker in lower for marker in (
        "timeout", "timed out", "timeouterror",
    )):
        category = FailureCategory.TIMEOUT
    elif any(marker in lower for marker in (
        "connection", "connectionerror", "network", "temporarily unavailable",
        "service unavailable", "502", "503", "504", "dns",
    )):
        category = FailureCategory.NETWORK
    elif (
        "incomplete evidence ledger" in lower
        or "evidence ledger" in lower
        or "证据不足" in text
        or phase == "investigation_failed"
    ):
        category = FailureCategory.EVIDENCE_INSUFFICIENT
    elif "report" in lower and any(marker in lower for marker in (
        "unstructured", "missing json", "empty report", "parse", "truncated",
    )):
        category = FailureCategory.REPORT_PARSE_FAILED
    elif phase in {"investigation", "organization", "verification", "revision", "reporting"}:
        # A phase agent that exited non-zero without a transport signature is
        # most likely a model/tool execution problem rather than a data issue.
        category = (
            FailureCategory.TOOL_ERROR
            if any(marker in lower for marker in ("tool", "log", "git ", "artifact"))
            else FailureCategory.MODEL_ERROR
        )
    else:
        category = FailureCategory.UNKNOWN

    user_message, action = _MESSAGES[category]
    return ClassifiedFailure(
        category=category,
        phase=phase,
        recoverable=category in RECOVERABLE_CATEGORIES,
        user_message=user_message,
        detail=text[:4000],
        suggested_action=action,
    )
