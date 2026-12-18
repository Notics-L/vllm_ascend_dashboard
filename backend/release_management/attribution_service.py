"""失败溯源纯函数（P1-C 步骤 B）。"""
from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseCompatFinding,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseSnapshotItemSource,
)
from release_management import attribution_store

if TYPE_CHECKING:
    from infrastructure.clients.github_api import GitHubAPIService

SIGNAL_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("no_matching_distribution", re.compile(r"no matching distribution", re.IGNORECASE)),
    ("version_not_found", re.compile(r"could not find a version", re.IGNORECASE)),
    ("undefined_symbol", re.compile(r"undefined symbol", re.IGNORECASE)),
    ("abi_incompatible", re.compile(r"\babi\b[^\n]{0,40}incompat", re.IGNORECASE)),
    ("version_conflict", re.compile(r"version conflict|incompatible version", re.IGNORECASE)),
    ("incompatible", re.compile(r"\bincompatible\b", re.IGNORECASE)),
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

    scored: list[tuple[int, int, dict[str, Any]]] = []
    for index, commit in enumerate(commits):
        files = _normalize_files(_get(commit, "files"))
        overlap = len(files & component_set)
        scored.append((overlap, -index, commit))
    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    result = [commit for overlap, _, commit in scored if overlap > 0]
    return result or commits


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
            "candidate_prs": [],
            "authors": [],
            "reviewers": [],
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
                context["commits"] = list(compare.get("commits") or [])
        for commit in context["commits"][:3]:
            sha = commit.get("sha")
            if not sha:
                continue
            pulls = await github.get_commit_pulls(sha)
            for pr in pulls[:1]:
                context["candidate_prs"].append({
                    "number": pr.get("number"),
                    "title": pr.get("title"),
                    "url": pr.get("html_url"),
                })
                user = (pr.get("user") or {}).get("login")
                if user and user not in context["authors"]:
                    context["authors"].append(user)
                for reviewer in pr.get("requested_reviewers") or []:
                    login = reviewer.get("login")
                    if login and login not in context["reviewers"]:
                        context["reviewers"].append(login)
        return context

    async def recompute(
        self,
        run_id: int,
        *,
        include_github: bool = True,
        log_text: str | None = None,
        github: GitHubAPIService | None = None,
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
        if not snapshots:
            return []
        snapshot_ids = [snapshot.id for snapshot in snapshots]
        component_files = await self._component_files(snapshot_ids)
        findings = (await self.db.execute(
            select(ReleaseCompatFinding).where(
                ReleaseCompatFinding.snapshot_id.in_(snapshot_ids)
            )
        )).scalars().all()
        signals = extract_failure_signals(log_text, list(component_files))

        if include_github and github is None:
            from infrastructure.clients.github_api import GitHubAPIService

            github = GitHubAPIService()
        previous = await self._previous_success(run)
        context = await self._github_context(run, previous, github if include_github else None)
        changed_files = context["changed_files"]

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
            component_signals = [
                signal for signal in signals
                if not component or component.lower() in signal["line"].lower()
                or (right and right.lower() in signal["line"].lower())
            ] if component else signals
            env_match = (target.get("evidence") or {}).get("env_match")
            env_known = (
                str((env_match or {}).get("status")) == "matched" if env_match else False
            )
            finding_input = target if target.get("status") else None
            result = score_verdict(
                finding=finding_input,
                log_signals=component_signals,
                component_in_changed=component_in_changed,
                changed_known=context["changed_known"],
                pr_found=bool(context["candidate_prs"]),
                env_known=env_known,
            )
            candidate_commits = rank_candidate_commits(
                context["commits"], sorted(files), changed_files
            )
            records.append({
                "snapshot_id": target.get("snapshot_id"),
                "rule_id": target.get("rule_id"),
                "component_name": component,
                "verdict": result["verdict"],
                "confidence": result["confidence"],
                "candidate_commits": candidate_commits,
                "candidate_prs": context["candidate_prs"],
                "authors": context["authors"],
                "reviewers": context["reviewers"],
                "evidence": {
                    "score_evidence": result["evidence"],
                    "log_signals": component_signals,
                    "component_files": sorted(files),
                    "changed_files": changed_files,
                    "previous_success_commit": previous.commit_sha if previous else None,
                },
                "counter_evidence": result["counter_evidence"],
                "verdict_reason": result["reason"],
            })
        return await attribution_store.replace_for_run(self.db, run_id, records)
