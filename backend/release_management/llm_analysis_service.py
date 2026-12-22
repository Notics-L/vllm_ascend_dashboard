"""LLM 辅助失败解释（P2-B）。"""
from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.clients.llm_client import LLMClient, LLMError
from infrastructure.persistence.models import ReleaseAttributionFinding, ReleaseLLMAnalysis
from infrastructure.persistence.models.daily_summary import LLMProviderConfig

logger = logging.getLogger("release_llm_analysis")

EVIDENCE_MAX_TEXT = 500
MAX_COMMITS = 5
MAX_PRS = 3
MAX_RECOMMENDATIONS = 5
SUFFICIENCY_LEVELS = {"sufficient", "partial", "insufficient"}
PRIORITIES = {"P0", "P1", "P2"}
LOG_EVIDENCE_KEYS = {"failure_logs", "log_signals", "error_lines"}

SYSTEM_PROMPT = (
    "你是发布构建配套失败的诊断助手。用户已经选定了一次具体的构建执行，系统会自动读取该执行的完整 GitHub Actions 日志。必须严格遵守：\n"
    "1. 优先分析 evidence 中的 failed_jobs、log_signals、error_lines、failure_logs，引用日志里的具体报错（文件、行、错误码、依赖名）。\n"
    "2. 只能引用用户提供的证据，不得臆造组件版本、PR、提交或作者。\n"
    "3. 日志已经提供时，不得声称“日志缺失”或“log_signals 为空”。只有当证据确实无法定位错误时，才说明证据不足。\n"
    "4. 候选 PR/提交必须与日志中的报错或失败组件存在可解释关联；无关 PR 不要列入支持证据。\n"
    "5. 不进行责任判定，不使用“某人导致”等表述，只描述与代码/配置的关联。\n"
    "6. 只输出 JSON，不要输出 Markdown 或额外说明。\n"
    "JSON 字段：summary, root_cause, confidence(0~1), "
    "evidence_sufficiency(sufficient|partial|insufficient), "
    "supporting_evidence[], counter_evidence[], "
    "recommendations[{action, priority(P0|P1|P2), rationale}], "
    "missing_evidence[], disclaimer。"
)


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _number(value: Any) -> Any:
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return value


def _text(value: Any, limit: int = EVIDENCE_MAX_TEXT) -> str:
    text = str(value or "")
    return text if len(text) <= limit else text[:limit] + "…"


def _slim_commits(commits: Any) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for commit in (commits or [])[:MAX_COMMITS]:
        items.append({
            "sha": _get(commit, "sha"),
            "title": _text(_get(commit, "title") or _get(commit, "message"), 200),
        })
    return items


def _slim_prs(prs: Any) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for pr in (prs or [])[:MAX_PRS]:
        items.append({
            "number": _get(pr, "number"),
            "title": _text(_get(pr, "title"), 200),
        })
    return items


def _slim_evidence(evidence: Any) -> dict[str, Any]:
    if not isinstance(evidence, dict):
        return {}
    result: dict[str, Any] = {}
    for key, value in evidence.items():
        if key in LOG_EVIDENCE_KEYS:
            if isinstance(value, list):
                result[key] = [
                    _slim_log_item(item) for item in value[:20]
                ]
            else:
                result[key] = _text(value, 8000)
        elif key == "changed_files":
            # 完整文件列表用于前端树展示，不塞进 LLM 上下文，避免噪声淹没真实错误。
            result["changed_file_count"] = len(value) if isinstance(value, list) else 0
        elif isinstance(value, str):
            result[key] = _text(value)
        elif isinstance(value, (int, float, bool)) or value is None:
            result[key] = value
        elif isinstance(value, list):
            result[key] = [
                _text(item, 200) if not isinstance(item, (int, float, bool)) else item
                for item in value[:20]
            ]
        else:
            result[key] = _text(json.dumps(value, ensure_ascii=False), EVIDENCE_MAX_TEXT)
    return result


def _slim_log_item(item: Any) -> Any:
    if isinstance(item, str):
        return _text(item, 1000)
    if not isinstance(item, dict):
        return _text(item, 500)
    slim: dict[str, Any] = {}
    for key, value in item.items():
        if key in {"line", "excerpt", "message"}:
            slim[key] = _text(value, 6000)
        elif isinstance(value, (int, float, bool)) or value is None:
            slim[key] = value
        elif isinstance(value, list):
            slim[key] = [_text(entry, 200) for entry in value[:10]]
        else:
            slim[key] = _text(value, 500)
    return slim


def build_evidence(attribution: Any) -> dict[str, Any]:
    """只保留白名单证据并截断长文本。"""
    evidence = _slim_evidence(_get(attribution, "evidence"))
    return {
        "verdict": _get(attribution, "verdict"),
        "confidence": _number(_get(attribution, "confidence")),
        "verdict_reason": _text(_get(attribution, "verdict_reason")),
        "component_name": _get(attribution, "component_name"),
        "rule_id": _get(attribution, "rule_id"),
        "candidate_commits": _slim_commits(_get(attribution, "candidate_commits")),
        "candidate_prs": _slim_prs(_get(attribution, "candidate_prs")),
        "authors": list(_get(attribution, "authors") or []),
        "reviewers": list(_get(attribution, "reviewers") or []),
        "failed_jobs": evidence.get("failed_jobs", []),
        "log_signals": evidence.get("log_signals", []),
        "error_lines": evidence.get("error_lines", []),
        "failure_logs": evidence.get("failure_logs", []),
        "component_files": evidence.get("component_files", []),
        "log_mentioned_files": evidence.get("log_mentioned_files", []),
        "changed_file_count": evidence.get("changed_file_count", 0),
        "previous_success_commit": evidence.get("previous_success_commit"),
        "evidence": evidence,
        "counter_evidence": list(_get(attribution, "counter_evidence") or []),
    }


def build_user_prompt(evidence: dict[str, Any]) -> str:
    return (
        "以下是一次已选定构建执行的溯源证据。"
        "failure_logs 是系统自动从该执行读取的 GitHub Actions 日志片段，"
        "请优先根据这些真实报错定位失败原因，并结合候选 PR/提交的文件变更做关联分析。"
        "如果代码变更确实无法解释日志中的错误，或证据仍不足，请明确指出证据不足。\n\n"
        + json.dumps(evidence, ensure_ascii=False, sort_keys=True)
    )


def prompt_hash(evidence: dict[str, Any], model: str | None = None) -> str:
    payload = json.dumps(
        {"model": model or "", "evidence": evidence},
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.md5(payload.encode("utf-8")).hexdigest()


def parse_content(raw: str | None) -> tuple[dict[str, Any] | None, str | None]:
    if not raw:
        return None, "empty_content"
    text = raw.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:]
        text = text.strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return None, "invalid_json"
    if not isinstance(data, dict):
        return None, "not_object"
    return data, None


def validate_analysis(
    data: dict[str, Any] | None,
    source_verdict: str | None = None,
) -> tuple[dict[str, Any] | None, list[str]]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return None, ["not_object"]

    for field in ("summary", "root_cause", "evidence_sufficiency"):
        if not str(data.get(field) or "").strip():
            errors.append(f"missing_{field}")

    sufficiency = str(data.get("evidence_sufficiency") or "")
    if sufficiency and sufficiency not in SUFFICIENCY_LEVELS:
        errors.append("invalid_evidence_sufficiency")
    if source_verdict == "insufficient" and sufficiency == "sufficient":
        errors.append("insufficient_source_cannot_be_sufficient")

    try:
        confidence = float(data.get("confidence"))
    except (TypeError, ValueError):
        confidence = -1.0
    if not 0 <= confidence <= 1:
        errors.append("invalid_confidence")

    recommendations = data.get("recommendations")
    if not isinstance(recommendations, list):
        errors.append("invalid_recommendations")
        recommendations = []
    if len(recommendations) > MAX_RECOMMENDATIONS:
        errors.append("too_many_recommendations")
    normalized_recs: list[dict[str, Any]] = []
    for item in recommendations:
        if not isinstance(item, dict):
            errors.append("invalid_recommendation_item")
            continue
        priority = str(item.get("priority") or "")
        if priority not in PRIORITIES:
            errors.append("invalid_priority")
        if not str(item.get("action") or "").strip():
            errors.append("missing_recommendation_action")
        normalized_recs.append({
            "action": _text(item.get("action"), 500),
            "priority": priority,
            "rationale": _text(item.get("rationale"), 500),
        })

    for field in ("supporting_evidence", "counter_evidence", "missing_evidence"):
        if field in data and not isinstance(data[field], list):
            errors.append(f"invalid_{field}")

    if errors:
        return None, errors

    return {
        "summary": _text(data.get("summary"), 500),
        "root_cause": _text(data.get("root_cause"), 1000),
        "confidence": round(confidence, 3),
        "evidence_sufficiency": sufficiency,
        "supporting_evidence": [_text(item, 500) for item in data.get("supporting_evidence", [])],
        "counter_evidence": [_text(item, 500) for item in data.get("counter_evidence", [])],
        "recommendations": normalized_recs,
        "missing_evidence": [_text(item, 500) for item in data.get("missing_evidence", [])],
        "disclaimer": _text(
            data.get("disclaimer") or "本结论基于现有证据，需人工确认", 300
        ),
    }, []


class LLMUnavailable(Exception):
    pass


class LLMOutputError(Exception):
    pass


def _analysis_dict(row: ReleaseLLMAnalysis) -> dict[str, Any]:
    return {
        "id": row.id,
        "attribution_id": row.attribution_id,
        "run_id": row.run_id,
        "kind": row.kind,
        "provider": row.provider,
        "model": row.model,
        "content": row.content or {},
        "prompt_hash": row.prompt_hash,
        "status": row.status,
        "error": row.error,
        "created_by": row.created_by,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


class LLMAnalysisService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_latest(self, attribution_id: int) -> dict[str, Any] | None:
        row = (await self.db.execute(
            select(ReleaseLLMAnalysis)
            .where(
                ReleaseLLMAnalysis.attribution_id == attribution_id,
                ReleaseLLMAnalysis.status == "success",
            )
            .order_by(ReleaseLLMAnalysis.id.desc())
            .limit(1)
        )).scalars().first()
        return _analysis_dict(row) if row else None

    async def _active_provider(self) -> LLMProviderConfig | None:
        return (await self.db.execute(
            select(LLMProviderConfig)
            .where(LLMProviderConfig.enabled, LLMProviderConfig.is_active)
            .limit(1)
        )).scalars().first()

    async def analyze(
        self,
        attribution_id: int,
        *,
        user: str | None = None,
        model: str | None = None,
        llm: LLMClient | None = None,
    ) -> dict[str, Any] | None:
        attribution = await self.db.get(ReleaseAttributionFinding, attribution_id)
        if not attribution:
            return None
        evidence = build_evidence(attribution)
        model_name = model
        provider = await self._active_provider()
        if not provider:
            raise LLMUnavailable("未配置可用的 LLM Provider")
        model_name = model_name or provider.default_model
        digest = prompt_hash(evidence, model_name)

        existing = (await self.db.execute(
            select(ReleaseLLMAnalysis)
            .where(
                ReleaseLLMAnalysis.attribution_id == attribution_id,
                ReleaseLLMAnalysis.prompt_hash == digest,
                ReleaseLLMAnalysis.status == "success",
            )
            .order_by(ReleaseLLMAnalysis.id.desc())
            .limit(1)
        )).scalars().first()
        if existing:
            return _analysis_dict(existing)

        client = llm or LLMClient()
        raw = ""
        try:
            result = await client.generate(
                provider=provider.provider,
                model=model_name,
                api_key=provider.decrypted_api_key,
                api_base=provider.api_base_url,
                system_prompt=SYSTEM_PROMPT,
                user_prompt=build_user_prompt(evidence),
                temperature=0.2,
                max_tokens=2000,
            )
            raw = result.content or ""
        except LLMError as exc:
            await self._save_error(attribution, provider, model_name, digest, raw, str(exc), user)
            raise LLMOutputError("LLM 调用失败") from exc

        data, parse_error = parse_content(raw)
        if parse_error:
            await self._save_error(attribution, provider, model_name, digest, raw, parse_error, user)
            raise LLMOutputError("LLM 返回不是合法 JSON")
        content, errors = validate_analysis(
            data,
            None if evidence.get("failure_logs") else attribution.verdict,
        )
        if errors:
            await self._save_error(
                attribution, provider, model_name, digest, raw, ",".join(errors), user
            )
            raise LLMOutputError("LLM 返回未通过校验：" + ",".join(errors))

        row = ReleaseLLMAnalysis(
            attribution_id=attribution.id,
            run_id=attribution.run_id,
            kind="attribution_explain",
            provider=provider.provider,
            model=model_name,
            content=content,
            raw_content=raw,
            prompt_hash=digest,
            status="success",
            created_by=user,
        )
        self.db.add(row)
        await self.db.commit()
        await self.db.refresh(row)
        return _analysis_dict(row)

    async def _save_error(
        self,
        attribution: ReleaseAttributionFinding,
        provider: LLMProviderConfig,
        model_name: str,
        digest: str,
        raw: str,
        error: str,
        user: str | None,
    ) -> None:
        row = ReleaseLLMAnalysis(
            attribution_id=attribution.id,
            run_id=attribution.run_id,
            kind="attribution_explain",
            provider=provider.provider,
            model=model_name,
            raw_content=raw or None,
            prompt_hash=digest,
            status="error",
            error=error[:500],
            created_by=user,
        )
        self.db.add(row)
        await self.db.commit()
