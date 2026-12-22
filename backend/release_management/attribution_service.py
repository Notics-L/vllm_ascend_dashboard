"""失败溯源纯函数（P1-C 步骤 B）。"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    JobLogSummary,
    ReleaseBuildGroup,
    ReleaseBuildRun,
    ReleaseCompatFinding,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseSnapshotItemSource,
)
from release_management import attribution_store

if TYPE_CHECKING:
    from infrastructure.clients.github_api import GitHubAPIService
    from infrastructure.clients.github_client import GitHubClient

logger = logging.getLogger("release_attribution")

MAX_CANDIDATE_COMMITS = 10
MAX_CANDIDATE_PRS = 5
MAX_COMMIT_LOOKUP = 20
MAX_FAILED_JOBS = 6
MAX_LOG_CHARS = 24000
MAX_SIGNAL_ITEMS = 40
MAX_EXCERPT_ITEMS = 60

FAILED_CONCLUSIONS = {
    "failure",
    "timed_out",
    "cancelled",
    "startup_failure",
    "action_required",
}

ERROR_LINE_PATTERNS: list[re.Pattern[str]] = [
    re.compile(p, re.IGNORECASE)
    for p in (
        r"\berror\b",
        r"\bfailed\b",
        r"\bfatal\b",
        r"traceback \(most recent call last\)",
        r"undefined (?:reference|symbol)",
        r"compilation terminated",
        r"cmake error",
        r"no such file or directory",
        r"modulenotfounderror",
        r"importerror",
        r"assertionerror",
        r"\bexception\b",
        r"npm err!",
        r"make(?:\[\d+\])?: \*\*\*",
        r"exit code [1-9]",
        r"eaddrinuse",
        r"out of memory",
        r"killed",
    )
]

FILE_PATH_PATTERN = re.compile(
    r"(?<![\w/.-])([\w./-]+\.(?:py|pybind|cc|cpp|cxx|c|h|hpp|cmake|txt|ya?ml|toml|json|sh|md|ini|cfg))"
)

SIGNAL_PATTERNS = [
    ("no_matching_distribution", re.compile(r"no matching distribution", re.IGNORECASE)),
    ("version_not_found", re.compile(r"could not find a version", re.IGNORECASE)),
    ("undefined_symbol", re.compile(r"undefined symbol", re.IGNORECASE)),
    ("undefined_reference", re.compile(r"undefined reference", re.IGNORECASE)),
    ("abi_incompatible", re.compile(r"\babi\b[^\n]{0,40}incompat", re.IGNORECASE)),
    ("version_conflict", re.compile(r"version conflict|incompatible version", re.IGNORECASE)),
    ("incompatible", re.compile(r"\bincompatible\b", re.IGNORECASE)),
    ("module_not_found", re.compile(r"modulenotfounderror|importerror", re.IGNORECASE)),
    ("build_error", re.compile(r"cmake error|compilation (?:error|terminated|failed)|make(?:\[\d+\])?: \*\*\*", re.IGNORECASE)),
    ("test_failure", re.compile(r"assertionerror|failed:|tests? failed|pytest.*failed", re.IGNORECASE)),
    ("runtime_error", re.compile(r"\b(?:error|exception|fatal)\b", re.IGNORECASE)),
]

VERDICT_THRESHOLDS = (
    (0.80, "confirmed"),
    (0.60, "likely"),
    (0.35, "candidate"),
)


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def extract_failure_signals(
    log_text: str | None,
    component_names: list[str] | None = None,
) -> list[dict[str, Any]]:
    """从日志中提取配套失败特征，并标注出现的组件。"""
    if not log_text:
        return []
    components = [name for name in (component_names or []) if name]
    signals: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for line in log_text.splitlines():
        for signal_type, pattern in SIGNAL_PATTERNS:
            if not pattern.search(line):
                continue
            found = [name for name in components if name.lower() in line.lower()]
            key = (signal_type, line.strip()[:200])
            if key in seen:
                continue
            seen.add(key)
            signals.append({
                "type": signal_type,
                "line": line.strip()[:500],
                "components": found,
            })
    return signals


def _normalize_files(files: Any) -> set[str]:
    if not files:
        return set()
    return {str(name).strip() for name in files if str(name).strip()}


def extract_error_lines(log_text: str | None, limit: int = MAX_EXCERPT_ITEMS) -> list[str]:
    """提取日志中的关键错误行（去重且保留上下文顺序）。"""
    if not log_text:
        return []
    lines: list[str] = []
    seen: set[str] = set()
    for raw in log_text.splitlines():
        line = raw.strip()
        if not line or len(line) > 1000:
            continue
        if not any(pattern.search(line) for pattern in ERROR_LINE_PATTERNS):
            continue
        key = line[:300]
        if key in seen:
            continue
        seen.add(key)
        lines.append(line[:500])
        if len(lines) >= limit:
            break
    return lines


def extract_mentioned_files(log_text: str | None) -> set[str]:
    """从日志中提取被提及的文件路径。"""
    if not log_text:
        return set()
    return {match.group(1).lstrip("./") for match in FILE_PATH_PATTERN.finditer(log_text)}


def _job_is_failed(job: dict[str, Any]) -> bool:
    conclusion = str(job.get("conclusion") or "").lower()
    status = str(job.get("status") or "").lower()
    return conclusion in FAILED_CONCLUSIONS or status == "failure"


def _failed_steps(job: dict[str, Any]) -> list[str]:
    steps: list[str] = []
    for step in job.get("steps") or []:
        conclusion = str(step.get("conclusion") or "").lower()
        if conclusion in FAILED_CONCLUSIONS or conclusion == "failure":
            name = step.get("name")
            if name:
                steps.append(str(name))
    return steps


def _summarize_job(job: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": job.get("name"),
        "conclusion": job.get("conclusion") or job.get("status"),
        "html_url": job.get("html_url"),
        "target": job.get("target"),
        "failed_steps": _failed_steps(job),
    }


def _local_steps(raw: str | None) -> list[dict[str, Any]]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return []
    return data if isinstance(data, list) else []


def _clip_log(text: str, limit: int = MAX_LOG_CHARS) -> str:
    if len(text) <= limit:
        return text
    # 优先保留尾部：构建失败通常以错误栈结束
    head = text[: limit // 4]
    tail = text[-(limit - len(head)):]
    return f"{head}\n... (日志过长，已截断) ...\n{tail}"



def rank_candidate_commits(
    commits: list[dict[str, Any]] | None,
    component_files: list[str] | None,
    changed_files: list[str] | None,
) -> list[dict[str, Any]]:
    """按与组件来源文件的重叠度排序候选提交；无文件信息时保留原顺序。"""
    commits = list(commits or [])
    if not commits:
        return []
    component_set = _normalize_files(component_files)
    changed_set = _normalize_files(changed_files)
    if component_set and changed_set and not (component_set & changed_set):
        return []

    has_file_info = any(_get(commit, "files") for commit in commits)
    if not has_file_info:
        return commits
    if not component_set:
        return commits

    scored: list[tuple[int, int, dict[str, Any]]] = []
    for index, commit in enumerate(commits):
        files = _normalize_files(_get(commit, "files"))
        overlap = len(files & component_set)
        scored.append((overlap, -index, commit))
    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return [commit for overlap, _, commit in scored if overlap > 0]


def _finding_hit(finding: dict[str, Any] | None) -> bool:
    if not finding:
        return False
    status = str(_get(finding, "status") or "")
    severity = str(_get(finding, "severity") or "")
    return status in {"violation", "warning"} and severity in {"block", "warn"}


def _log_hit(signals: list[dict[str, Any]] | None) -> bool:
    return bool(signals)


def _map_verdict(confidence: float) -> str:
    for threshold, verdict in VERDICT_THRESHOLDS:
        if confidence >= threshold:
            return verdict
    return "insufficient"


def score_verdict(
    *,
    finding: dict[str, Any] | None = None,
    log_signals: list[dict[str, Any]] | None = None,
    component_in_changed: bool = False,
    changed_known: bool = False,
    last_success_had_combo: bool | None = None,
    pr_found: bool = False,
    env_known: bool = True,
    failed_job: bool = False,
    log_file_hit: bool = False,
) -> dict[str, Any]:
    """按证据打分并映射 verdict。"""
    score = 0.0
    evidence: list[str] = []
    counter: list[str] = []

    finding_hit = _finding_hit(finding)
    if finding_hit:
        score += 0.40
        evidence.append("preflight_finding")
    log_hit = _log_hit(log_signals)
    if log_hit:
        score += 0.25
        evidence.append("log_signal")
    if log_hit and failed_job:
        score += 0.15
        evidence.append("failed_job_log")
    if log_file_hit:
        score += 0.15
        evidence.append("log_mentions_changed_file")
    if component_in_changed:
        score += 0.20
        evidence.append("component_in_changed_files")
    elif changed_known:
        score -= 0.15
        counter.append("component_not_in_changed_files")
    if last_success_had_combo is False:
        score += 0.10
        evidence.append("combo_absent_in_last_success")
    elif last_success_had_combo is True:
        score -= 0.15
        counter.append("combo_present_in_last_success")
    if pr_found:
        score += 0.05
        evidence.append("pr_located")
    if not env_known:
        score -= 0.15
        counter.append("environment_unknown")

    confidence = max(0.0, min(1.0, round(score, 3)))
    strong = finding_hit or log_hit
    verdict = _map_verdict(confidence)

    if verdict == "confirmed" and not strong:
        verdict = "candidate"
        counter.append("confirmed_requires_strong_signal")

    if verdict == "confirmed" and counter:
        verdict = "likely"
        counter.append("confirmed_downgraded_by_counter_evidence")

    if verdict == "insufficient":
        if evidence:
            reason = f"证据不足：置信度 {confidence} 低于 0.35"
            if counter:
                reason += f"；反证：{'、'.join(counter)}"
        else:
            reason = "证据不足：未命中预检或日志特征，或缺少变更信息"
    else:
        reason = "；".join(evidence) or "存在弱关联证据"
        if counter:
            reason += f"；反证：{'、'.join(counter)}"

    return {
        "verdict": verdict,
        "confidence": confidence,
        "strong": strong,
        "evidence": evidence,
        "counter_evidence": counter,
        "reason": reason[:1000],
        "score": confidence,
    }


class AttributionService:
    """失败溯源编排：读取快照/预检/变更，评分并落库。"""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_by_run(self, run_id: int) -> list[dict[str, Any]]:
        return await attribution_store.list_by_run(self.db, run_id)

    async def get(self, attribution_id: int) -> dict[str, Any] | None:
        return await attribution_store.get_attribution(self.db, attribution_id)

    async def _component_files(self, snapshot_ids: list[int]) -> dict[str, set[str]]:
        items = (await self.db.execute(
            select(ReleaseSnapshotItem).where(
                ReleaseSnapshotItem.snapshot_id.in_(snapshot_ids)
            )
        )).scalars().all()
        if not items:
            return {}
        item_component = {item.id: item.component_name for item in items}
        sources = (await self.db.execute(
            select(ReleaseSnapshotItemSource).where(
                ReleaseSnapshotItemSource.item_id.in_(list(item_component))
            )
        )).scalars().all()
        result: dict[str, set[str]] = {}
        for source in sources:
            component = item_component.get(source.item_id)
            if component and source.source_file:
                result.setdefault(component, set()).add(source.source_file)
        return result

    async def _previous_success(self, run: ReleaseBuildRun) -> ReleaseBuildRun | None:
        if not run.created_at_remote:
            return None
        return (await self.db.execute(
            select(ReleaseBuildRun)
            .where(
                ReleaseBuildRun.workflow_id == run.workflow_id,
                ReleaseBuildRun.status == "success",
                ReleaseBuildRun.created_at_remote < run.created_at_remote,
            )
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(1)
        )).scalars().first()

    async def _github_context(
        self,
        run: ReleaseBuildRun,
        previous: ReleaseBuildRun | None,
        github: GitHubAPIService | None,
    ) -> dict[str, Any]:
        context: dict[str, Any] = {
            "commits": [],
            "changed_files": [],
            "changed_known": False,
        }
        if github is None or not run.commit_sha:
            return context
        if previous and previous.commit_sha and previous.commit_sha != run.commit_sha:
            compare = await github.compare_commits(previous.commit_sha, run.commit_sha)
            if compare:
                context["changed_files"] = [
                    item.get("filename")
                    for item in (compare.get("files") or [])
                    if item.get("filename")
                ]
                context["changed_known"] = True
                raw_commits = list(compare.get("commits") or [])
                # compare 接口不返回每个 commit 的文件列表；只补全最近的一批，避免遍历数百条提交。
                recent = list(reversed(raw_commits[-MAX_COMMIT_LOOKUP:]))

                async def enrich(commit: dict[str, Any]) -> dict[str, Any]:
                    files = _get(commit, "files") or []
                    sha = commit.get("sha")
                    if not files and sha and hasattr(github, "get_commit"):
                        try:
                            detail = await github.get_commit(sha)
                        except Exception:
                            detail = None
                        files = [
                            item.get("filename")
                            for item in ((detail or {}).get("files") or [])
                            if item.get("filename")
                        ]
                    return {**commit, "files": list(files)}

                context["commits"] = await asyncio.gather(*(enrich(c) for c in recent))
        return context

    async def _prs_for_commits(
        self,
        commits: list[dict[str, Any]],
        github: GitHubAPIService | None,
        cache: dict[str, list[dict[str, Any]]],
    ) -> tuple[list[dict[str, Any]], list[str], list[str]]:
        prs: list[dict[str, Any]] = []
        authors: list[str] = []
        reviewers: list[str] = []
        if github is None:
            return prs, authors, reviewers
        for commit in commits[:MAX_CANDIDATE_COMMITS]:
            sha = commit.get("sha")
            if not sha:
                continue
            if sha not in cache:
                try:
                    cache[sha] = await github.get_commit_pulls(sha)
                except Exception:
                    cache[sha] = []
            for pr in cache[sha][:1]:
                number = pr.get("number")
                if number is not None and any(item.get("number") == number for item in prs):
                    continue
                if len(prs) >= MAX_CANDIDATE_PRS:
                    break
                prs.append({
                    "number": number,
                    "title": pr.get("title"),
                    "url": pr.get("html_url"),
                })
                user = (pr.get("user") or {}).get("login")
                if user and user not in authors:
                    authors.append(user)
                for reviewer in pr.get("requested_reviewers") or []:
                    login = reviewer.get("login")
                    if login and login not in reviewers:
                        reviewers.append(login)
            if len(prs) >= MAX_CANDIDATE_PRS:
                break
        return prs, authors, reviewers

    async def _execution_failure(
        self,
        run: ReleaseBuildRun,
        github_client: GitHubClient | None,
        component_names: list[str],
        fallback_log: str | None,
    ) -> dict[str, Any]:
        """自动拉取失败执行的日志，提取真实错误信号。"""
        failed_jobs: list[dict[str, Any]] = []
        job_logs: list[dict[str, Any]] = []
        parts: list[str] = []
        github_error: str | None = None
        if github_client is not None and run.github_run_id:
            try:
                jobs = await github_client.get_job_list(run.github_run_id)
            except Exception as exc:
                github_error = str(exc)[:300]
                logger.warning("Failed to fetch jobs for run %s: %s", run.github_run_id, exc)
                jobs = []
            failed = [job for job in jobs if _job_is_failed(job)]
            if not failed:
                # 有些 workflow 结论为 failure 但 job 没有明确 conclusion，退回全部 job 中取错误日志
                failed = [job for job in jobs if job.get("id")][:2]
            for job in failed[:MAX_FAILED_JOBS]:
                failed_jobs.append(_summarize_job(job))
                try:
                    text = await github_client.get_job_logs(int(job["id"]))
                except Exception as exc:
                    logger.warning("Failed to fetch logs for job %s: %s", job.get("id"), exc)
                    text = ""
                if not text:
                    continue
                clipped = _clip_log(text)
                parts.append(f"===== Job: {job.get('name')} ({job.get('conclusion')}) =====\n{clipped}")
                job_logs.append({"job": job.get("name"), "excerpt": _clip_log(text, 6000)})

        # GitHub 不可达或日志已过期时，回退到本地已采集的失败 Job/步骤，保证页面有可分析数据。
        local_parts: list[str] = []
        groups = (await self.db.execute(
            select(ReleaseBuildGroup).where(
                ReleaseBuildGroup.run_id == run.id,
                ReleaseBuildGroup.status == "failure",
            )
        )).scalars().all()
        known = {(job.get("name"), job.get("target")) for job in failed_jobs}
        for group in groups:
            key = (group.group_name, group.target)
            if key in known:
                continue
            steps = _local_steps(group.steps_json)
            failed_steps = [
                str(step.get("name"))
                for step in steps
                if str(step.get("status") or "").lower() == "failure" and step.get("name")
            ]
            failed_jobs.append({
                "name": group.group_name,
                "conclusion": "failure",
                "html_url": None,
                "target": group.target,
                "failed_steps": failed_steps,
            })
            local_parts.append(
                f"Job {group.group_name} (target={group.target or 'unknown'}) failed at steps: "
                + ("; ".join(failed_steps) if failed_steps else "unknown")
            )
        summaries = (await self.db.execute(
            select(JobLogSummary).where(
                JobLogSummary.run_id == run.id,
                JobLogSummary.status == "success",
            )
        )).scalars().all()
        for summary in summaries:
            text = summary.log_excerpt or summary.summary
            if text:
                local_parts.append(f"===== Job {summary.job_id} =====\n{_clip_log(text, 6000)}")

        if fallback_log:
            parts.insert(0, fallback_log)
        combined = "\n".join(parts + local_parts)
        signals = extract_failure_signals(combined, component_names)
        error_lines = extract_error_lines(combined)
        source = "github_logs" if parts else ("local_jobs" if local_parts else "none")
        return {
            "failed_jobs": failed_jobs,
            "job_logs": job_logs,
            "combined_log": combined,
            "signals": signals,
            "error_lines": error_lines,
            "mentioned_files": extract_mentioned_files(combined),
            "has_log": bool(parts),
            "source": source,
            "github_error": github_error,
        }

    async def recompute(
        self,
        run_id: int,
        *,
        include_github: bool = True,
        log_text: str | None = None,
        github: GitHubAPIService | None = None,
        github_client: GitHubClient | None = None,
    ) -> list[dict[str, Any]] | None:
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run:
            return None
        snapshots = (await self.db.execute(
            select(ReleaseSnapshot).where(
                ReleaseSnapshot.workflow_id == run.workflow_id,
                ReleaseSnapshot.commit_sha == run.commit_sha,
            )
        )).scalars().all()
        snapshot_ids = [snapshot.id for snapshot in snapshots]
        component_files = await self._component_files(snapshot_ids) if snapshot_ids else {}
        findings = (await self.db.execute(
            select(ReleaseCompatFinding).where(
                ReleaseCompatFinding.snapshot_id.in_(snapshot_ids)
            )
        )).scalars().all() if snapshot_ids else []

        if include_github and github is None:
            from infrastructure.clients.github_api import GitHubAPIService

            github = GitHubAPIService()
        owns_client = False
        if include_github and github_client is None:
            from infrastructure.clients.github_client import GitHubClient

            github_client = GitHubClient()
            owns_client = True

        try:
            failure = await self._execution_failure(
                run, github_client, list(component_files), log_text
            )
            signals = failure["signals"]
            previous = await self._previous_success(run)
            context = await self._github_context(
                run, previous, github if include_github else None
            )
            changed_files = context["changed_files"]
            pr_cache: dict[str, list[dict[str, Any]]] = {}

            targets: list[dict[str, Any]] = []
            for finding in findings:
                targets.append({
                    "snapshot_id": finding.snapshot_id,
                    "rule_id": finding.rule_id,
                    "component": finding.left_component,
                    "right_component": finding.right_component,
                    "status": finding.status,
                    "severity": finding.severity,
                    "evidence": finding.evidence or {},
                })
            if not targets:
                components = sorted({name for signal in signals for name in signal["components"]})
                if components:
                    targets = [{"component": name} for name in components]
                elif failure["failed_jobs"]:
                    grouped: dict[str | None, list[dict[str, Any]]] = {}
                    for job in failure["failed_jobs"]:
                        grouped.setdefault(job.get("target"), []).append(job)
                    targets = [
                        {"component": None, "target": target, "failed_jobs": jobs}
                        for target, jobs in grouped.items()
                    ]
                else:
                    targets = [{"component": None}]

            records: list[dict[str, Any]] = []
            for target in targets:
                component = target.get("component")
                right = target.get("right_component")
                files: set[str] = set()
                if component:
                    files |= component_files.get(component, set())
                if right:
                    files |= component_files.get(right, set())
                component_in_changed = bool(files & set(changed_files)) if context["changed_known"] else False
                log_file_hit = bool(files & failure["mentioned_files"])
                component_signals = [
                    signal for signal in signals
                    if not component or component.lower() in signal["line"].lower()
                    or (right and right.lower() in signal["line"].lower())
                ] if component else signals
                # 组件未知时，把真实错误行也作为日志信号，供后续 LLM 分析
                if not component_signals:
                    target_jobs = target.get("failed_jobs") or failure["failed_jobs"]
                    local_lines = [
                        f"{job.get('name')} target={job.get('target')} failed steps: "
                        + (", ".join(job.get("failed_steps") or []) or "unknown")
                        for job in target_jobs
                    ]
                    fallback_lines = failure["error_lines"] or local_lines
                    component_signals = [
                        {"type": "build_error", "line": line, "components": []}
                        for line in fallback_lines[:20]
                    ]
                env_match = (target.get("evidence") or {}).get("env_match")
                env_known = bool(failure["has_log"])
                if env_match:
                    env_known = str((env_match or {}).get("status")) == "matched"

                candidate_commits = rank_candidate_commits(
                    context["commits"], sorted(files), changed_files
                )
                if not files:
                    candidate_commits = context["commits"][:8]
                candidate_commits = candidate_commits[:MAX_CANDIDATE_COMMITS]
                pr_source = candidate_commits or (
                    context["commits"][:5] if not files else []
                )
                candidate_prs, authors, reviewers = await self._prs_for_commits(
                    pr_source, github if include_github else None, pr_cache
                )
                target_jobs = target.get("failed_jobs") or failure["failed_jobs"]

                finding_input = target if target.get("status") else None
                result = score_verdict(
                    finding=finding_input,
                    log_signals=component_signals,
                    component_in_changed=component_in_changed,
                    changed_known=context["changed_known"],
                    pr_found=bool(candidate_prs),
                    env_known=env_known,
                    failed_job=bool(failure["failed_jobs"]),
                    log_file_hit=log_file_hit,
                )
                reason = result["reason"]
                if failure["source"] != "github_logs":
                    reason = (
                        "未读取到 GitHub 执行日志"
                        f"（{failure.get('github_error') or '网络不可达或日志已过期'}）；"
                        f"已回退使用本地采集的 {len(failure['failed_jobs'])} 个失败 Job/步骤信息。"
                        "请恢复 GitHub 访问后重新计算以完成根因定位。"
                    )
                records.append({
                    "snapshot_id": target.get("snapshot_id"),
                    "rule_id": target.get("rule_id"),
                    "component_name": component,
                    "verdict": result["verdict"],
                    "confidence": result["confidence"],
                    "candidate_commits": candidate_commits,
                    "candidate_prs": candidate_prs,
                    "authors": authors,
                    "reviewers": reviewers,
                    "evidence": {
                        "score_evidence": result["evidence"],
                        "failure_source": failure["source"],
                        "github_error": failure.get("github_error"),
                        "failed_jobs": target_jobs,
                        "log_signals": component_signals[:MAX_SIGNAL_ITEMS],
                        "error_lines": failure["error_lines"][:30],
                        "failure_logs": failure["job_logs"][:MAX_FAILED_JOBS],
                        "log_mentioned_files": sorted(failure["mentioned_files"])[:80],
                        "component_files": sorted(files),
                        "changed_file_count": len(changed_files),
                        "changed_files": changed_files,
                        "previous_success_commit": previous.commit_sha if previous else None,
                    },
                    "counter_evidence": result["counter_evidence"],
                    "verdict_reason": reason,
                })
            return await attribution_store.replace_for_run(self.db, run_id, records)
        finally:
            if owns_client and github_client is not None:
                try:
                    await github_client.close()
                except Exception:
                    pass
