"""
三方件版本管理 - 检测、基线管理、合规检查
"""
import csv
import io
import json
import logging
import re
from typing import Any

from openpyxl import Workbook, load_workbook
from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseSnapshot,
    ReleaseSnapshotItem,
    ReleaseSnapshotItemSource,
    ReleaseThirdPartyBaseline,
    ReleaseThirdPartyDependency,
    ReleaseThirdPartyVersion,
)
from release_management.dependency_audit import normalize_package_name
from release_management.source_registry import PHASE_LABELS, PHASE_RANK, PHASES

logger = logging.getLogger(__name__)


# 版本号通用后缀：B020, RC1, rc1, master 等
_VER = r"(\d+(?:\.\d+)*[A-Za-z0-9._-]*?)(?=[\s,;)\]]|$)"

# 自动软基线：最近 N 次绿色构建中，组件版本出现比例达阈值即视为稳定组合
AUTO_BASELINE_WINDOW = 5
AUTO_BASELINE_RATIO = 0.8
AUTO_PROMOTE_WINDOW = 10
AUTO_PROMOTE_MIN_SAMPLES = 5


def derive_auto_baseline(
    version_counts: dict[str, dict[str, int]],
    total_runs: int,
    ratio: float = AUTO_BASELINE_RATIO,
) -> dict[str, dict[str, Any]]:
    """由历史绿色构建的版本分布推导软基线。

    version_counts: {组件名: {归一化版本: 出现该版本的 run 数}}
    返回: {组件名: {version, ratio, runs}}，仅保留覆盖率 >= ratio 的组件。
    """
    if total_runs <= 0:
        return {}
    result: dict[str, dict[str, Any]] = {}
    for component, counts in version_counts.items():
        best_version: str | None = None
        best_count = 0
        for version, count in counts.items():
            if count > best_count:
                best_version, best_count = version, count
        if best_version is None:
            continue
        coverage = best_count / total_runs
        if coverage >= ratio:
            result[component] = {
                "version": best_version,
                "ratio": round(coverage, 4),
                "runs": best_count,
            }
    return result


def select_promotable_baselines(
    version_counts: dict[str, dict[str, int]],
    total_runs: int,
    *,
    min_samples: int = AUTO_PROMOTE_MIN_SAMPLES,
    ratio: float = AUTO_BASELINE_RATIO,
) -> dict[str, dict[str, Any]]:
    """在更大窗口内持续稳定的组件版本，才允许自动晋级为硬基线。"""
    if total_runs < min_samples:
        return {}
    stable = derive_auto_baseline(version_counts, total_runs, ratio)
    return {
        name: info
        for name, info in stable.items()
        if int(info.get("runs") or 0) >= min_samples
    }


def detect_stage_conflict(
    declared_version: str | None,
    resolved_version: str | None,
) -> bool:
    """声明态（pyproject/requirements）与解析态（uv.lock）版本是否不一致。"""
    if not declared_version or not resolved_version:
        return False
    return normalize_version(declared_version) != normalize_version(resolved_version)


DETECTION_PATTERNS: dict[str, dict[str, str]] = {
    # ── vLLM ──
    "vLLM": {
        "pattern": r"(?:^|[\s=:/])vLLM[\s=:_v]+(" + _VER + ")",
        "category": "vllm",
        "repo": "https://github.com/vllm-project/vllm",
    },
    "vLLM Ascend": {
        "pattern": r"vLLM[\s_-]?Ascend[\s=:_]+(?:releases/)?(?:v?)(" + _VER + r")(?:\s+[0-9a-f]{40})?",
        "category": "vllm",
        "repo": "https://github.com/vllm-project/vllm-ascend",
    },
    "torch": {
        "pattern": r"(?:^|[\s=:/])torch[\s=]+(" + _VER + ")",
        "category": "vllm",
        "repo": "https://github.com/pytorch/pytorch",
    },
    "torch-npu": {
        "pattern": r"torch-npu[\s=]+(" + _VER + ")",
        "category": "vllm",
        "repo": "https://github.com/Ascend/pytorch",
    },

    # ── 核心框架（按卡型） ──
    "CANN": {
        "pattern": r"CANN[\s_-]*(" + _VER + ")",
        "category": "core",
        "repo": "https://www.hiascend.com/software/cann",
    },
    "FrameworkPTAdapter": {
        "pattern": r"(?:Framework[\s_-]?PT[\s_-]?Adapter|PT[\s_-]?Adapter)[\s_-]*(" + _VER + ")",
        "category": "core",
        "repo": "",
    },
    "Triton Performance Optimization": {
        "pattern": r"Triton[\s_-]*Performance[\s_-]*Optimization[\s_-]*(" + _VER + ")",
        "category": "core",
        "repo": "",
    },

    # ── 工具 ──
    "Mooncake": {
        "pattern": r"Mooncake[\s_-]*v?(\d+(?:\.\d+)*(?:-rc\d+)?)",
        "category": "tool",
        "repo": "https://github.com/kvcache-ai/Mooncake",
    },
    "memcache": {
        "pattern": r"memcache[\s_-]*(" + _VER + ")",
        "category": "tool",
        "repo": "",
    },
    "memfabric_hybrid": {
        "pattern": r"memfabric[_\s-]*hybrid[\s_-]*(" + _VER + ")",
        "category": "tool",
        "repo": "",
    },
    "AISBench": {
        "pattern": r"AISBench[\s_-]*v?(" + _VER + ")",
        "category": "tool",
        "repo": "https://github.com/AISBench/benchmark",
    },

    # ── 生态仓 ──
    "生态仓": {
        "pattern": r"(?:生态仓|flash[_\s-]*linear[_\s-]*attention[_\s-]*npu[_\s-]*a3)[\s_-]*v?(" + _VER + ")",
        "category": "ecosystem",
        "repo": "https://mirrors.huaweicloud.com/ascend/repos/pypi/flash_linear_attention_npu_a3/",
    },

    # ── 镜像 ──
    "镜像归档": {
        "pattern": r"镜像归档[\s_-]*(\S+)?",
        "category": "image",
        "repo": "",
    },

    # ── 通用依赖（保留） ──
    "numpy": {
        "pattern": r"numpy[\s=]+(" + _VER + ")",
        "category": "library",
    },
    "protobuf": {
        "pattern": r"protobuf[\s=]+(" + _VER + ")",
        "category": "library",
    },
    "grpcio": {
        "pattern": r"grpcio[\s=]+(" + _VER + ")",
        "category": "library",
    },
    "transformers": {
        "pattern": r"transformers[\s=]+(" + _VER + ")",
        "category": "library",
    },
    "accelerate": {
        "pattern": r"accelerate[\s=]+(" + _VER + ")",
        "category": "library",
    },
    "huggingface": {
        "pattern": r"huggingface[\s=]+(" + _VER + ")",
        "category": "library",
    },
    "ascendc": {
        "pattern": r"ascend[-_]?c[\s_-]*(" + _VER + ")",
        "category": "core",
    },
    "docker-image": {
        "pattern": r"(?:docker[\s_-]*image|image[\s_-]*tag)[\s_:]+([\w./:@-]+)",
        "category": "image",
    },
}

CATEGORY_ORDER = ["vllm", "core", "tool", "ecosystem", "image", "library"]
CATEGORY_LABELS = {
    "vllm": "vLLM 框架",
    "core": "核心框架",
    "tool": "工具",
    "ecosystem": "生态仓",
    "image": "镜像",
    "library": "通用依赖",
}

from release_management.version_model import (
    normalize_public_version,
    normalize_version,
    split_artifact_version,
    version_key,
)


class ThirdPartyService:
    """三方件版本管理服务"""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def detect_from_logs(
        self, run_id: int, log_content: str
    ) -> list[dict[str, Any]]:
        """从单个构建日志中检测三方件版本"""
        return await self.detect_from_logs_batch(run_id, [log_content])

    async def detect_from_logs_batch(
        self, run_id: int, log_contents: list[str]
    ) -> list[dict[str, Any]]:
        """合并多个构建 Job 日志进行三方件检测，统一去重后入库。"""
        from sqlalchemy import delete as sa_delete

        # Remove old detections for this run (same job may be re-synced)
        await self.db.execute(
            sa_delete(ReleaseThirdPartyVersion).where(
                ReleaseThirdPartyVersion.run_id == run_id
            )
        )
        await self.db.flush()

        seen: set[tuple[str, str]] = set()
        detected: list[dict[str, Any]] = []

        for log_content in log_contents:
            if not log_content:
                continue
            detected.extend(self._extract_from_log(log_content, seen))

        for item in detected:
            record = ReleaseThirdPartyVersion(
                run_id=run_id,
                component_name=item["component"],
                component_version=item["version"],
                component_category=item["category"],
                source_type="build_log",
                source_line=item["source"],
                source_file=item.get("source_file"),
                version_constraint=item.get("constraint"),
                repository_url=item["repository_url"] or None,
            )
            self.db.add(record)

        await self.db.commit()
        return detected

    async def detect_from_repository(
        self, run_id: int, repo_files: dict[str, str]
    ) -> list[dict[str, Any]]:
        """从 requirements/pyproject/Dockerfile 等仓库文件补采三方件。

        不删除已有日志检测结果，而是按归一化版本合并来源信息。
        """
        from release_management.dependency_parser import parse_repository_files

        items = parse_repository_files(repo_files)
        if not items:
            return []

        existing_rows = (await self.db.execute(
            select(ReleaseThirdPartyVersion).where(
                ReleaseThirdPartyVersion.run_id == run_id
            )
        )).scalars().all()
        existing_map: dict[tuple[str, str], ReleaseThirdPartyVersion] = {
            (row.component_name, normalize_version(row.component_version)): row
            for row in existing_rows
        }
        by_component: dict[str, list[ReleaseThirdPartyVersion]] = {}
        for row in existing_rows:
            by_component.setdefault(row.component_name, []).append(row)

        def _enrich(row: ReleaseThirdPartyVersion, item: dict[str, Any]) -> None:
            row.source_type = self._merge_text(
                row.source_type, item.get("source_type"), limit=100
            ) or row.source_type
            row.source_file = self._merge_text(row.source_file, item.get("source_file"))
            row.version_constraint = row.version_constraint or item.get("constraint")
            if not row.repository_url and item.get("repository_url"):
                row.repository_url = item["repository_url"]

        merged: list[dict[str, Any]] = []
        for item in items:
            version = item["version"] or ""
            is_pinned = bool(version) and version[0].isdigit()
            key = (item["component"], normalize_version(version))
            row = existing_map.get(key)
            # 非精确版本（范围/未固定）优先合并到同组件已存在的版本上，避免制造假冲突
            if row is None and not is_pinned:
                candidates = by_component.get(item["component"])
                if candidates:
                    row = next(
                        (r for r in candidates if (r.component_version or "")[:1].isdigit()),
                        candidates[0],
                    )
            if row is not None:
                _enrich(row, item)
                merged.append(item)
                continue

            row = ReleaseThirdPartyVersion(
                run_id=run_id,
                component_name=item["component"],
                component_version=item["version"],
                component_category=item["category"],
                source_type=item.get("source_type") or "repository",
                source_line=item.get("source"),
                source_file=item.get("source_file"),
                version_constraint=item.get("constraint"),
                repository_url=item.get("repository_url") or None,
            )
            self.db.add(row)
            existing_map[key] = row
            by_component.setdefault(item["component"], []).append(row)
            merged.append(item)

        await self.db.commit()
        return merged

    @staticmethod
    def _merge_text(
        existing: str | None, new: str | None, limit: int = 500
    ) -> str | None:
        if not new:
            return existing
        if not existing:
            return new[:limit]
        parts = [p.strip() for p in existing.split(",") if p.strip()]
        for candidate in new.split(","):
            candidate = candidate.strip()
            if candidate and candidate not in parts:
                parts.append(candidate)
        return ",".join(parts)[:limit]

    def _extract_from_log(
        self, log_content: str, seen: set[tuple[str, str]]
    ) -> list[dict[str, Any]]:
        detected: list[dict[str, Any]] = []
        for component, config in DETECTION_PATTERNS.items():
            pattern = config["pattern"]
            category = config.get("category", self._guess_category(component))
            repo_url = config.get("repo", "")
            matches = re.finditer(pattern, log_content, re.IGNORECASE)
            for match in matches:
                raw_version = match.group(1).strip()
                if not raw_version or raw_version.lower() == "none":
                    continue
                version, artifact = split_artifact_version(raw_version)
                if not version:
                    continue
                # 用归一化版本去重，避免 1.3.1 与 1.3.1-cp312...whl 重复入库
                key = (component, normalize_version(version))
                if key in seen:
                    continue
                seen.add(key)

                detected.append({
                    "component": component,
                    "version": version,
                    "artifact": artifact,
                    "category": category,
                    "repository_url": repo_url,
                    "source": match.group(0),
                })

        return detected

    async def get_compliance_check(
        self, run_id: int
    ) -> dict[str, Any]:
        """检查某次运行的三方件是否符合基线"""
        versions = (await self.db.execute(
            select(ReleaseThirdPartyVersion).where(
                ReleaseThirdPartyVersion.run_id == run_id
            )
        )).scalars().all()

        baselines = (await self.db.execute(
            select(ReleaseThirdPartyBaseline).where(
                ReleaseThirdPartyBaseline.is_active
            )
        )).scalars().all()

        violations = []
        compliant = []
        unknown = []
        seen: set[str] = set()

        for v in versions:
            if v.component_name in seen:
                continue
            seen.add(v.component_name)
            baseline = next(
                (b for b in baselines if b.component_name == v.component_name),
                None,
            )
            if baseline:
                if self._check_compliance(v.component_version, baseline):
                    compliant.append({
                        "component": v.component_name,
                        "version": v.component_version,
                        "normalized_version": normalize_version(v.component_version),
                        "status": "compliant",
                    })
                else:
                    violations.append({
                        "component": v.component_name,
                        "version": v.component_version,
                        "normalized_version": normalize_version(v.component_version),
                        "expected": json.loads(baseline.approved_versions or "[]")
                            if baseline.approved_versions else None,
                        "min_version": baseline.min_version,
                        "max_version": baseline.max_version,
                    })
            else:
                # 无基线不等同于合规，单独归类，避免合规率虚高
                unknown.append({
                    "component": v.component_name,
                    "version": v.component_version,
                    "normalized_version": normalize_version(v.component_version),
                    "status": "no_baseline",
                })

        checked = len(compliant) + len(violations)
        total = checked + len(unknown)
        return {
            "run_id": run_id,
            "compliant": compliant,
            "violations": violations,
            "unknown": unknown,
            "compliance_rate": round(len(compliant) / checked * 100, 1) if checked else 0.0,
            "baseline_coverage": round(checked / total * 100, 1) if total else 0.0,
        }

    async def get_version_history(
        self,
        component_name: str,
        limit: int = 50,
        branch: str | None = None,
        workflow_id: int | None = None,
    ) -> list[dict[str, Any]]:
        """获取指定组件的版本变迁历史（可按分支过滤）"""
        stmt = (
            select(
                ReleaseThirdPartyVersion.component_version,
                ReleaseBuildRun.id.label("run_pk"),
                ReleaseBuildRun.workflow_id,
                ReleaseBuildRun.created_at_remote,
                ReleaseBuildRun.github_run_id,
                ReleaseBuildRun.branch,
                ReleaseBuildRun.commit_sha,
                ReleaseBuildRun.status,
                ReleaseBuildRun.image_size_bytes,
                ReleaseBuildRun.wall_duration,
                ReleaseBuildRun.exec_duration,
            )
            .join(ReleaseBuildRun, ReleaseBuildRun.id == ReleaseThirdPartyVersion.run_id)
            .where(
                ReleaseThirdPartyVersion.component_name == component_name
            )
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(limit)
        )
        if branch:
            stmt = stmt.where(ReleaseBuildRun.branch == branch)
        if workflow_id is not None:
            stmt = stmt.where(ReleaseBuildRun.workflow_id == workflow_id)
        result = await self.db.execute(stmt)
        rows = result.all()

        # 同一 run 内归一化后相同的版本只保留一条，避免制品后缀造成重复
        deduped: list[dict[str, Any]] = []
        seen: set[tuple[int, str]] = set()
        for r in rows:
            normalized = normalize_version(r.component_version)
            key = (r.github_run_id, normalized)
            if key in seen:
                continue
            seen.add(key)
            deduped.append({
                "_run_pk": r.run_pk,
                "_workflow_id": r.workflow_id,
                "version": normalized or r.component_version,
                "raw_version": r.component_version,
                "run_id": r.github_run_id,
                "branch": r.branch,
                "commit_sha": (r.commit_sha or "")[:8],
                "status": r.status,
                "used_at": r.created_at_remote.isoformat() if r.created_at_remote else "",
                "image_size_bytes": r.image_size_bytes,
                "wall_duration": r.wall_duration,
                "exec_duration": r.exec_duration,
            })
        if deduped:
            from release_management.release_metric_service import metric_anomaly_map

            anomaly_by_run: dict[int, list[str]] = {}
            combos = {
                (entry["_workflow_id"], entry["branch"]) for entry in deduped
            }
            for workflow_id, branch_name in combos:
                anomaly_by_run.update(await metric_anomaly_map(
                    self.db, workflow_id=workflow_id, branch=branch_name
                ))
            for entry in deduped:
                entry["internal_run_id"] = entry.pop("_run_pk")
                metrics = anomaly_by_run.get(entry["internal_run_id"], [])
                entry.pop("_workflow_id", None)
                entry["anomaly"] = bool(metrics)
                entry["anomaly_metrics"] = metrics
        return deduped

    async def get_components_overview(
        self, workflow_ids: list[int] | None = None, run_id: int | None = None
    ) -> list[dict[str, Any]]:
        """获取组件版本总览。

        指定 run_id 时精确到该次运行；否则按工作流聚合。
        """
        if run_id is not None:
            conditions = [ReleaseThirdPartyVersion.run_id == run_id]
        elif workflow_ids:
            conditions = [ReleaseThirdPartyVersion.run_id.in_(
                select(ReleaseBuildRun.id).where(ReleaseBuildRun.workflow_id.in_(workflow_ids))
            )]
        else:
            conditions = []

        stmt = (
            select(
                ReleaseThirdPartyVersion.component_name,
                ReleaseThirdPartyVersion.component_version,
                ReleaseThirdPartyVersion.component_category,
                func.count(ReleaseThirdPartyVersion.id).label("usage_count"),
                func.max(ReleaseBuildRun.created_at_remote).label("last_used_at"),
            )
            .join(ReleaseBuildRun, ReleaseBuildRun.id == ReleaseThirdPartyVersion.run_id)
            .where(*conditions)
            .group_by(
                ReleaseThirdPartyVersion.component_name,
                ReleaseThirdPartyVersion.component_version,
                ReleaseThirdPartyVersion.component_category,
            )
            # 按最近使用时间倒序，保证每个组件第一次出现的就是最新版本
            .order_by(func.max(ReleaseBuildRun.created_at_remote).desc())
        )
        result = await self.db.execute(stmt)
        rows = result.all()

        # Load active baselines for status check
        baselines_result = await self.db.execute(
            select(ReleaseThirdPartyBaseline).where(ReleaseThirdPartyBaseline.is_active)
        )
        baseline_map = {b.component_name: b for b in baselines_result.scalars().all()}

        component_map: dict[str, dict] = {}
        version_seen: dict[str, set[str]] = {}
        for r in rows:
            name = r.component_name
            normalized = normalize_version(r.component_version)
            if name not in component_map:
                baseline = baseline_map.get(name)
                status = "no_baseline"
                if baseline:
                    # 基于最新版本判断基线状态
                    status = "compliant" if self._check_compliance(normalized, baseline) else "violation"

                component_map[name] = {
                    "component_name": name,
                    "component_category": r.component_category,
                    "versions": [],
                    "latest_version": normalized or r.component_version,
                    "latest_used_at": r.last_used_at.isoformat() if r.last_used_at else None,
                    "baseline_status": status,
                }
                version_seen[name] = set()

            if normalized in version_seen[name]:
                # 同一归一化版本合并使用次数
                for item in component_map[name]["versions"]:
                    if item["version"] == normalized:
                        item["usage_count"] += r.usage_count
                        break
            else:
                version_seen[name].add(normalized)
                component_map[name]["versions"].append({
                    "version": normalized,
                    "usage_count": r.usage_count,
                })

        return sorted(component_map.values(), key=lambda c: c["component_name"])

    async def list_auto_baselines(self, workflow_id: int) -> list[dict[str, Any]]:
        """列出某工作流由绿色构建自动推导的软基线候选。"""
        history_ids = (await self.db.execute(
            select(ReleaseBuildRun.id)
            .where(
                ReleaseBuildRun.workflow_id == workflow_id,
                ReleaseBuildRun.status == "success",
                exists().where(ReleaseThirdPartyVersion.run_id == ReleaseBuildRun.id),
            )
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(AUTO_BASELINE_WINDOW)
        )).scalars().all()
        if not history_ids:
            return []

        rows = (await self.db.execute(
            select(
                ReleaseThirdPartyVersion.component_name,
                ReleaseThirdPartyVersion.component_version,
                ReleaseThirdPartyVersion.run_id,
                ReleaseThirdPartyVersion.component_category,
            ).where(ReleaseThirdPartyVersion.run_id.in_(history_ids))
        )).all()

        per_run: dict[tuple[str, str], set[int]] = {}
        category: dict[str, str | None] = {}
        for name, version, run_id, cat in rows:
            if not name or not version:
                continue
            normalized = normalize_version(version)
            if not normalized:
                continue
            per_run.setdefault((name, normalized), set()).add(run_id)
            category.setdefault(name, cat)

        counts: dict[str, dict[str, int]] = {}
        for (name, normalized), run_ids in per_run.items():
            counts.setdefault(name, {})[normalized] = len(run_ids)

        auto = derive_auto_baseline(counts, len(history_ids))
        manual_names = set((await self.db.execute(
            select(ReleaseThirdPartyBaseline.component_name)
        )).scalars().all())

        return [
            {
                "component_name": name,
                "component_category": category.get(name),
                "version": info["version"],
                "ratio": info["ratio"],
                "runs": info["runs"],
                "total_runs": len(history_ids),
                "promoted": name in manual_names,
            }
            for name, info in sorted(auto.items())
        ]

    async def list_baselines(self) -> list[dict[str, Any]]:
        result = await self.db.execute(
            select(ReleaseThirdPartyBaseline).order_by(
                ReleaseThirdPartyBaseline.component_name
            )
        )
        items = result.scalars().all()
        return [self._baseline_to_dict(b) for b in items]

    async def auto_promote_stable_baselines(self, workflow_id: int) -> list[str]:
        """把最近窗口内持续稳定的软基线自动晋级为硬基线。

        仅当样本数 >= 5 且版本覆盖率 >= 80% 时晋级，避免偶发组合固化。
        """
        history_ids = (await self.db.execute(
            select(ReleaseBuildRun.id)
            .where(
                ReleaseBuildRun.workflow_id == workflow_id,
                ReleaseBuildRun.status == "success",
                exists().where(ReleaseThirdPartyVersion.run_id == ReleaseBuildRun.id),
            )
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(AUTO_PROMOTE_WINDOW)
        )).scalars().all()
        if len(history_ids) < AUTO_PROMOTE_MIN_SAMPLES:
            return []

        rows = (await self.db.execute(
            select(
                ReleaseThirdPartyVersion.component_name,
                ReleaseThirdPartyVersion.component_version,
                ReleaseThirdPartyVersion.run_id,
            ).where(ReleaseThirdPartyVersion.run_id.in_(history_ids))
        )).all()

        per_run: dict[tuple[str, str], set[int]] = {}
        for name, version, run_id in rows:
            if not name or not version:
                continue
            normalized = normalize_version(version)
            if not normalized:
                continue
            per_run.setdefault((name, normalized), set()).add(run_id)

        counts: dict[str, dict[str, int]] = {}
        for (name, normalized), run_ids in per_run.items():
            counts.setdefault(name, {})[normalized] = len(run_ids)

        promotable = select_promotable_baselines(counts, len(history_ids))
        existing = set((await self.db.execute(
            select(ReleaseThirdPartyBaseline.component_name)
        )).scalars().all())

        promoted: list[str] = []
        promoted_changes: list[tuple[str, dict[str, Any]]] = []
        for name, info in sorted(promotable.items()):
            if name in existing:
                continue
            notes = f"由最近 {info['runs']}/{len(history_ids)} 次绿色构建自动晋级"
            self.db.add(ReleaseThirdPartyBaseline(
                component_name=name,
                approved_versions=json.dumps([info["version"]]),
                notes=notes,
                is_active=True,
            ))
            promoted.append(name)
            promoted_changes.append((name, {
                "component_name": name,
                "component_category": None,
                "approved_versions": [info["version"]],
                "min_version": None,
                "max_version": None,
                "notes": notes,
                "is_active": True,
            }))
        if promoted:
            await self.db.commit()
            try:
                from release_management.baseline_history_store import (
                    record_baseline_change,
                )

                for name, after in promoted_changes:
                    await record_baseline_change(
                        self.db,
                        component_name=name,
                        before=None,
                        after=after,
                        changed_by="auto-promote",
                        workflow_id=workflow_id,
                    )
            except Exception as exc:  # noqa: BLE001
                logger.warning("Record auto-promote baseline history failed: %s", exc)
        return promoted

    async def create_or_update_baseline(
        self,
        data: dict[str, Any],
        changed_by: str | None = None,
        approval: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        existing = (await self.db.execute(
            select(ReleaseThirdPartyBaseline).where(
                ReleaseThirdPartyBaseline.component_name == data["component_name"]
            )
        )).scalar_one_or_none()
        before = self._baseline_to_dict(existing) if existing else None

        if existing:
            existing.component_category = data.get("component_category") or existing.component_category
            existing.approved_versions = json.dumps(data.get("approved_versions", []))
            existing.min_version = data.get("min_version")
            existing.max_version = data.get("max_version")
            existing.notes = data.get("notes")
            existing.is_active = data.get("is_active", True)
        else:
            existing = ReleaseThirdPartyBaseline(
                component_name=data["component_name"],
                component_category=data.get("component_category"),
                approved_versions=json.dumps(data.get("approved_versions", [])),
                min_version=data.get("min_version"),
                max_version=data.get("max_version"),
                notes=data.get("notes"),
                is_active=data.get("is_active", True),
            )
            self.db.add(existing)

        await self.db.commit()
        after = self._baseline_to_dict(existing)
        try:
            from release_management.baseline_history_store import (
                record_baseline_change,
            )

            await record_baseline_change(
                self.db,
                component_name=str(data["component_name"]),
                before=before,
                after=after,
                changed_by=changed_by,
                workflow_id=data.get("workflow_id"),
                approval=approval,
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("Record baseline history failed: %s", exc)
        return after

    async def delete_baseline(self, baseline_id: int) -> bool:
        bl = await self.db.get(ReleaseThirdPartyBaseline, baseline_id)
        if bl:
            await self.db.delete(bl)
            await self.db.commit()
            return True
        return False

    @staticmethod
    def _check_compliance(version: str, baseline) -> bool:
        # 基线关注版本族，变体（+cpu/+npu）由快照 variant 单独表达
        approved = [
            normalize_public_version(v)
            for v in json.loads(baseline.approved_versions or "[]")
        ]
        normalized = normalize_public_version(version)
        if approved and normalized not in approved:
            return False

        key = version_key(normalized)
        if baseline.min_version:
            if key < version_key(baseline.min_version):
                return False
        if baseline.max_version:
            if key > version_key(baseline.max_version):
                return False
        return True

    @staticmethod
    def _guess_category(component: str) -> str:
        framework = ["torch", "torch-npu", "transformers", "accelerate"]
        runtime = ["CANN", "ascendc"]
        library = ["numpy", "protobuf", "grpcio", "huggingface"]

        comp_lower = component.lower()
        if comp_lower in framework:
            return "framework"
        if comp_lower in runtime:
            return "runtime"
        if comp_lower in library:
            return "library"
        return "tool"

    @staticmethod
    def _baseline_to_dict(b) -> dict[str, Any]:
        return {
            "id": b.id,
            "component_name": b.component_name,
            "component_category": b.component_category,
            "approved_versions": json.loads(b.approved_versions or "[]"),
            "min_version": b.min_version,
            "max_version": b.max_version,
            "notes": b.notes,
            "is_active": b.is_active,
            "updated_at": b.updated_at.isoformat() if b.updated_at else None,
        }

    # ─── 基线导入导出 ───

    BASELINE_HEADERS = ["组件名称", "分类", "批准版本", "最小版本", "最大版本", "备注", "是否启用"]
    _HEADER_ALIASES = {
        "component_name": {"组件名称", "组件", "组件名", "component", "component_name", "name"},
        "component_category": {"分类", "类别", "component_category", "category"},
        "approved_versions": {"批准版本", "允许版本", "approved_versions", "approved"},
        "min_version": {"最小版本", "最低版本", "min_version", "min"},
        "max_version": {"最大版本", "最高版本", "max_version", "max"},
        "notes": {"备注", "说明", "notes", "remark"},
        "is_active": {"是否启用", "启用", "状态", "is_active", "active", "enabled"},
    }

    @staticmethod
    def _split_versions(value: Any) -> list[str]:
        if value is None:
            return []
        if isinstance(value, (list, tuple, set)):
            raw = [str(v) for v in value]
        else:
            raw = re.split(r"[,，;；\n\r、]", str(value))
        result: list[str] = []
        for item in raw:
            version = str(item).strip().strip("\"'")
            if version and version not in result:
                result.append(version)
        return result

    @staticmethod
    def _parse_active(value: Any, default: bool = True) -> bool:
        if value is None or value == "":
            return default
        if isinstance(value, bool):
            return value
        return str(value).strip().lower() not in (
            "0", "false", "no", "off", "否", "停用", "禁用", "inactive",
        )

    @classmethod
    def _resolve_header(cls, header: Any) -> str | None:
        key = str(header or "").strip().replace("\ufeff", "")
        for field, aliases in cls._HEADER_ALIASES.items():
            if key in aliases:
                return field
        return None

    @classmethod
    def _read_baseline_rows(
        cls, content: bytes, filename: str
    ) -> list[dict[str, Any]]:
        """读取 xlsx/csv 为 {字段: 值} 行列表。"""
        lower = (filename or "").lower()
        if lower.endswith((".csv", ".txt")):
            text = content.decode("utf-8-sig", errors="replace")
            reader = csv.reader(io.StringIO(text))
            raw_rows = [list(row) for row in reader]
        else:
            wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
            ws = wb.worksheets[0]
            raw_rows = [list(row) for row in ws.iter_rows(values_only=True)]
            wb.close()

        if not raw_rows:
            return []
        header_map: dict[int, str] = {}
        for idx, header in enumerate(raw_rows[0]):
            field = cls._resolve_header(header)
            if field:
                header_map[idx] = field
        if "component_name" not in header_map.values():
            raise ValueError("未找到「组件名称」列，请使用导出的模板填写")

        rows: list[dict[str, Any]] = []
        for raw in raw_rows[1:]:
            if not any(cell not in (None, "") for cell in raw):
                continue
            item = {field: raw[idx] if idx < len(raw) else None for idx, field in header_map.items()}
            item["approved_versions"] = cls._split_versions(item.get("approved_versions"))
            rows.append(item)
        return rows

    def _export_baseline_workbook(
        self, baselines: list[ReleaseThirdPartyBaseline], template: bool = False
    ) -> bytes:
        from openpyxl.styles import Alignment, Font, PatternFill

        wb = Workbook()
        ws = wb.active
        ws.title = "基线数据"
        ws.append(self.BASELINE_HEADERS)
        header_fill = PatternFill("solid", fgColor="1F4E78")
        for cell in ws[1]:
            cell.font = Font(color="FFFFFF", bold=True)
            cell.fill = header_fill
            cell.alignment = Alignment(horizontal="center", vertical="center")

        if template and not baselines:
            ws.append(["torch", "vllm", "2.10.0, 2.10.1", "2.10.0", "2.10.9", "示例行，可删除", "是"])
        else:
            for b in baselines:
                ws.append([
                    b.component_name,
                    b.component_category or "",
                    ", ".join(json.loads(b.approved_versions or "[]")),
                    b.min_version or "",
                    b.max_version or "",
                    b.notes or "",
                    "是" if b.is_active else "否",
                ])

        widths = [24, 14, 34, 14, 14, 32, 10]
        for idx, width in enumerate(widths, start=1):
            ws.column_dimensions[chr(64 + idx)].width = width

        guide = wb.create_sheet("填写说明")
        for line in [
            ["字段", "说明"],
            ["组件名称", "必填，唯一。已存在时将按导入策略处理"],
            ["分类", "可选，如 vllm / core / tool / library"],
            ["批准版本", "多个版本用英文逗号、中文逗号或换行分隔"],
            ["最小版本", "可选，版本范围下限"],
            ["最大版本", "可选，版本范围上限"],
            ["备注", "可选"],
            ["是否启用", "填 是/否，留空默认启用"],
            ["导入策略", "skip=跳过已存在；update=覆盖；merge=合并版本与范围"],
        ]:
            guide.append(line)
        guide.column_dimensions["A"].width = 20
        guide.column_dimensions["B"].width = 60

        buffer = io.BytesIO()
        wb.save(buffer)
        wb.close()
        return buffer.getvalue()

    async def export_baselines(self, template: bool = False) -> bytes:
        baselines: list[ReleaseThirdPartyBaseline] = []
        if not template:
            result = await self.db.execute(
                select(ReleaseThirdPartyBaseline).order_by(
                    ReleaseThirdPartyBaseline.component_name
                )
            )
            baselines = list(result.scalars().all())
        return self._export_baseline_workbook(baselines, template=template)

    async def preview_baseline_import(
        self, content: bytes, filename: str
    ) -> dict[str, Any]:
        raw_rows = self._read_baseline_rows(content, filename)
        names = [
            str(row.get("component_name") or "").strip()
            for row in raw_rows
            if str(row.get("component_name") or "").strip()
        ]
        existing_map: dict[str, ReleaseThirdPartyBaseline] = {}
        if names:
            result = await self.db.execute(
                select(ReleaseThirdPartyBaseline).where(
                    ReleaseThirdPartyBaseline.component_name.in_(set(names))
                )
            )
            existing_map = {b.component_name: b for b in result.scalars().all()}

        seen: set[str] = set()
        preview: list[dict[str, Any]] = []
        for idx, row in enumerate(raw_rows):
            name = str(row.get("component_name") or "").strip()
            errors: list[str] = []
            if not name:
                errors.append("组件名称不能为空")
            elif name in seen:
                errors.append("文件内组件名称重复")
            else:
                seen.add(name)

            min_version = str(row.get("min_version") or "").strip() or None
            max_version = str(row.get("max_version") or "").strip() or None
            if min_version and max_version:
                try:
                    if version_key(min_version) > version_key(max_version):
                        errors.append("最小版本大于最大版本")
                except Exception:  # noqa: BLE001
                    errors.append("版本号格式无法比较")

            existing = existing_map.get(name) if name else None
            preview.append({
                "row": idx + 2,
                "component_name": name,
                "component_category": str(row.get("component_category") or "").strip() or None,
                "approved_versions": row.get("approved_versions") or [],
                "min_version": min_version,
                "max_version": max_version,
                "notes": str(row.get("notes") or "").strip() or None,
                "is_active": self._parse_active(row.get("is_active")),
                "exists": existing is not None,
                "existing": self._baseline_to_dict(existing) if existing else None,
                "errors": errors,
            })

        return {
            "rows": preview,
            "total": len(preview),
            "new_count": sum(1 for r in preview if not r["exists"] and not r["errors"]),
            "existing_count": sum(1 for r in preview if r["exists"]),
            "error_count": sum(1 for r in preview if r["errors"]),
        }

    @staticmethod
    def _merge_bounds(a: str | None, b: str | None, *, is_min: bool) -> str | None:
        values = [v for v in (a, b) if v]
        if not values:
            return None
        return min(values, key=version_key) if is_min else max(values, key=version_key)

    async def commit_baseline_import(
        self, rows: list[dict[str, Any]], default_action: str = "merge"
    ) -> dict[str, int]:
        names = [
            str(row.get("component_name") or "").strip()
            for row in rows
            if str(row.get("component_name") or "").strip()
        ]
        existing_map: dict[str, ReleaseThirdPartyBaseline] = {}
        if names:
            result = await self.db.execute(
                select(ReleaseThirdPartyBaseline).where(
                    ReleaseThirdPartyBaseline.component_name.in_(set(names))
                )
            )
            existing_map = {b.component_name: b for b in result.scalars().all()}

        counts = {"created": 0, "updated": 0, "merged": 0, "skipped": 0, "failed": 0}
        seen: set[str] = set()
        for row in rows:
            name = str(row.get("component_name") or "").strip()
            errors: list[str] = list(row.get("errors") or [])
            if not name:
                errors.append("组件名称不能为空")
            elif name in seen:
                errors.append("文件内组件名称重复")
            else:
                seen.add(name)

            min_version = str(row.get("min_version") or "").strip() or None
            max_version = str(row.get("max_version") or "").strip() or None
            if min_version and max_version:
                try:
                    if version_key(min_version) > version_key(max_version):
                        errors.append("最小版本大于最大版本")
                except Exception:  # noqa: BLE001
                    errors.append("版本号格式无法比较")
            if errors:
                counts["failed"] += 1
                continue

            action = str(row.get("action") or default_action or "merge").lower()
            if action not in ("skip", "update", "merge"):
                action = "merge"

            approved = self._split_versions(row.get("approved_versions"))
            category = str(row.get("component_category") or "").strip() or None
            notes = str(row.get("notes") or "").strip() or None
            is_active = self._parse_active(row.get("is_active"))

            existing = existing_map.get(name)
            if existing is not None:
                if action == "skip":
                    counts["skipped"] += 1
                    continue
                if action == "update":
                    existing.component_category = category
                    existing.approved_versions = json.dumps(approved)
                    existing.min_version = min_version
                    existing.max_version = max_version
                    existing.notes = notes
                    existing.is_active = is_active
                    counts["updated"] += 1
                else:
                    old_approved = json.loads(existing.approved_versions or "[]")
                    merged_approved = list(dict.fromkeys([*old_approved, *approved]))
                    existing.approved_versions = json.dumps(merged_approved)
                    existing.min_version = self._merge_bounds(
                        existing.min_version, min_version, is_min=True
                    )
                    existing.max_version = self._merge_bounds(
                        existing.max_version, max_version, is_min=False
                    )
                    existing.component_category = category or existing.component_category
                    existing.notes = notes or existing.notes
                    existing.is_active = is_active
                    counts["merged"] += 1
            else:
                self.db.add(ReleaseThirdPartyBaseline(
                    component_name=name,
                    component_category=category,
                    approved_versions=json.dumps(approved),
                    min_version=min_version,
                    max_version=max_version,
                    notes=notes,
                    is_active=is_active,
                ))
                counts["created"] += 1

        await self.db.commit()
        return counts

    # ─── 版本快照 & 差异对比 ───

    async def list_runs_with_third_party(
        self,
        workflow_id: int | None = None,
        limit: int = 50,
        branch: str | None = None,
    ) -> list[dict[str, Any]]:
        """列出已同步三方件数据的构建执行列表"""
        from sqlalchemy import exists

        stmt = (
            select(ReleaseBuildRun)
            .where(
                exists().where(
                    ReleaseThirdPartyVersion.run_id == ReleaseBuildRun.id
                )
            )
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(limit)
        )
        if workflow_id:
            stmt = stmt.where(ReleaseBuildRun.workflow_id == workflow_id)
        if branch:
            stmt = stmt.where(ReleaseBuildRun.branch == branch)

        result = await self.db.execute(stmt)
        runs = result.scalars().all()

        # 获取 workflow 名称映射
        wf_ids = list({r.workflow_id for r in runs})
        wf_names: dict[int, str] = {}
        if wf_ids:
            from sqlalchemy import select as _sel

            from infrastructure.persistence.models import ReleaseWorkflow
            wf_result = await self.db.execute(
                _sel(ReleaseWorkflow).where(ReleaseWorkflow.id.in_(wf_ids))
            )
            wf_names = {w.id: w.workflow_name for w in wf_result.scalars().all()}

        # 获取每个 run 的组件数量
        run_ids = [r.id for r in runs]
        comp_counts: dict[int, int] = {}
        if run_ids:
            count_result = await self.db.execute(
                select(
                    ReleaseThirdPartyVersion.run_id,
                    func.count(ReleaseThirdPartyVersion.id),
                ).where(ReleaseThirdPartyVersion.run_id.in_(run_ids)).group_by(
                    ReleaseThirdPartyVersion.run_id
                )
            )
            comp_counts = {row[0]: row[1] for row in count_result.all()}

        return [
            {
                "id": r.id,
                "workflow_id": r.workflow_id,
                "workflow_name": wf_names.get(r.workflow_id, f"WF-{r.workflow_id}"),
                "github_run_id": r.github_run_id,
                "status": r.status,
                "branch": r.branch,
                "commit_sha": (r.commit_sha or "")[:8],
                "created_at": r.created_at_remote.isoformat() if r.created_at_remote else None,
                "component_count": comp_counts.get(r.id, 0),
                "exec_duration": r.exec_duration,
                "wall_duration": r.wall_duration,
            }
            for r in runs
        ]

    async def _load_snapshot_bundle(
        self, workflow_id: int, commit_sha: str
    ) -> list[tuple[ReleaseSnapshot, list[ReleaseSnapshotItem], dict[int, list[ReleaseSnapshotItemSource]]]]:
        snapshots = (await self.db.execute(
            select(ReleaseSnapshot)
            .where(
                ReleaseSnapshot.workflow_id == workflow_id,
                ReleaseSnapshot.commit_sha == commit_sha,
            )
            .order_by(ReleaseSnapshot.phase)
        )).scalars().all()
        if not snapshots:
            return []

        bundle = []
        for snapshot in snapshots:
            items = (await self.db.execute(
                select(ReleaseSnapshotItem).where(
                    ReleaseSnapshotItem.snapshot_id == snapshot.id
                )
            )).scalars().all()
            item_ids = [item.id for item in items]
            sources_by_item: dict[int, list[ReleaseSnapshotItemSource]] = {}
            if item_ids:
                sources = (await self.db.execute(
                    select(ReleaseSnapshotItemSource).where(
                        ReleaseSnapshotItemSource.item_id.in_(item_ids)
                    )
                )).scalars().all()
                for source in sources:
                    sources_by_item.setdefault(source.item_id, []).append(source)
            bundle.append((snapshot, list(items), sources_by_item))
        return bundle

    @staticmethod
    def _sources_payload(
        sources: list[ReleaseSnapshotItemSource],
    ) -> list[dict[str, Any]]:
        return [
            {
                "source_type": source.source_type,
                "source_file": source.source_file,
                "source_line": source.source_line,
                "source_ref": source.source_ref,
                "commit_sha": source.commit_sha,
                "confidence": float(source.confidence) if source.confidence is not None else None,
                "collected_at": source.collected_at.isoformat() if source.collected_at else None,
            }
            for source in sources
        ]

    async def _load_auto_baseline_map(self, run: ReleaseBuildRun) -> dict[str, dict[str, Any]]:
        """基于最近 N 次绿色构建推导软基线（L3）。"""
        history_ids = (await self.db.execute(
            select(ReleaseBuildRun.id)
            .where(
                ReleaseBuildRun.workflow_id == run.workflow_id,
                ReleaseBuildRun.id != run.id,
                ReleaseBuildRun.status == "success",
                exists().where(ReleaseThirdPartyVersion.run_id == ReleaseBuildRun.id),
            )
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(AUTO_BASELINE_WINDOW)
        )).scalars().all()
        if not history_ids:
            return {}

        rows = (await self.db.execute(
            select(
                ReleaseThirdPartyVersion.component_name,
                ReleaseThirdPartyVersion.component_version,
                ReleaseThirdPartyVersion.run_id,
            ).where(ReleaseThirdPartyVersion.run_id.in_(history_ids))
        )).all()

        per_run: dict[tuple[str, str], set[int]] = {}
        for name, version, run_id in rows:
            if not name or not version:
                continue
            normalized = normalize_version(version)
            if not normalized:
                continue
            per_run.setdefault((name, normalized), set()).add(run_id)

        counts: dict[str, dict[str, int]] = {}
        for (name, normalized), run_ids in per_run.items():
            counts.setdefault(name, {})[normalized] = len(run_ids)

        return derive_auto_baseline(counts, len(history_ids))

    def _baseline_payload(
        self,
        name: str,
        version: str,
        baseline_map: dict[str, ReleaseThirdPartyBaseline],
        auto_baseline_map: dict[str, dict[str, Any]] | None = None,
    ) -> tuple[str, list[str], str | None, str | None, float | None]:
        baseline = baseline_map.get(name)
        if baseline:
            approved_versions = json.loads(baseline.approved_versions or "[]")
            status = (
                "compliant"
                if self._check_compliance(version, baseline)
                else "violation"
            )
            return status, approved_versions, "manual", "hard", 1.0

        auto = (auto_baseline_map or {}).get(name)
        if auto:
            status = (
                "compliant"
                if normalize_version(version) == auto["version"]
                else "violation"
            )
            return status, [auto["version"]], "auto_green", "soft", auto["ratio"]

        return "no_baseline", [], None, None, None

    async def _get_snapshot_payload(
        self, run: ReleaseBuildRun
    ) -> dict[str, Any] | None:
        if not run.commit_sha:
            return None
        bundle = await self._load_snapshot_bundle(run.workflow_id, run.commit_sha)
        if not bundle:
            return None

        baseline_map = {
            b.component_name: b
            for b in (await self.db.execute(
                select(ReleaseThirdPartyBaseline).where(ReleaseThirdPartyBaseline.is_active)
            )).scalars().all()
        }
        auto_baseline_map = await self._load_auto_baseline_map(run)

        metric_rows = (await self.db.execute(
            select(
                ReleaseThirdPartyDependency.name,
                ReleaseThirdPartyDependency.version,
                func.max(ReleaseThirdPartyDependency.size_bytes),
                func.max(ReleaseThirdPartyDependency.download_count),
                func.max(ReleaseThirdPartyDependency.download_count_at),
            )
            .where(ReleaseThirdPartyDependency.run_id == run.id)
            .group_by(
                ReleaseThirdPartyDependency.name,
                ReleaseThirdPartyDependency.version,
            )
        )).all()
        metrics_exact: dict[tuple[str, str], dict[str, Any]] = {}
        metrics_by_name: dict[str, list[dict[str, Any]]] = {}
        for dep_name, dep_version, size_bytes, download_count, download_at in metric_rows:
            normalized_name = normalize_package_name(dep_name) or (dep_name or "").lower()
            payload = {
                "size_bytes": int(size_bytes) if size_bytes is not None else None,
                "download_count": int(download_count) if download_count is not None else None,
                "download_count_at": download_at.isoformat() if download_at else None,
            }
            metrics_exact[(normalized_name, dep_version or "")] = payload
            metrics_by_name.setdefault(normalized_name, []).append(payload)

        states: dict[tuple[str, str | None], dict[str, Any]] = {}
        phases: list[dict[str, Any]] = []
        phase_summary: dict[str, dict[str, Any]] = {}
        conflicts: dict[tuple[str, str], dict[str, Any]] = {}

        for snapshot, items, sources_by_item in bundle:
            phase = snapshot.phase
            phase_conflicts = [i for i in items if i.conflict_status != "ok"]
            phase_summary[phase] = {
                "total": len(items),
                "conflicts": len(phase_conflicts),
                "completeness": float(snapshot.completeness or 0),
                "revision": snapshot.revision,
                "generated_at": snapshot.generated_at.isoformat() if snapshot.generated_at else None,
            }
            phases.append({
                "phase": phase,
                "label": PHASE_LABELS.get(phase, phase),
                "revision": snapshot.revision,
                "completeness": float(snapshot.completeness or 0),
                "generated_at": snapshot.generated_at.isoformat() if snapshot.generated_at else None,
            })

            for item in items:
                sources = sources_by_item.get(item.id, [])
                score = (
                    PHASE_RANK.get(phase, 0),
                    1 if item.primary_item else 0,
                    float(item.confidence or 0),
                )
                extra = item.extra if isinstance(item.extra, dict) else {}
                device_model = extra.get("device_model") or None
                state_key = (item.component_name, device_model)
                state = states.get(state_key)
                if state is None:
                    state = {
                        "score": score,
                        "item": item,
                        "component_name": item.component_name,
                        "device_model": device_model,
                        "phase": phase,
                        "phases": [],
                        "phase_details": {},
                        "sources": [],
                        "versions": set(),
                        "variant_set": set(),
                    }
                    states[state_key] = state
                state["phases"].append(phase)
                state["versions"].add(item.public_version or item.raw_version)
                if item.variant and item.variant != "unknown":
                    state["variant_set"].add(item.variant)
                state["phase_details"][phase] = {
                    "raw_version": item.raw_version,
                    "public_version": item.public_version,
                    "local_version": item.local_version,
                    "variant": item.variant,
                    "conflict_status": item.conflict_status,
                }
                if score > state["score"]:
                    state.update(
                        {"score": score, "item": item, "phase": phase, "sources": []}
                    )
                if score == state["score"]:
                    state["sources"].extend(sources)
                if item.conflict_status != "ok":
                    key = (item.component_name, item.conflict_status)
                    entry = conflicts.setdefault(key, {
                        "component": item.component_name,
                        "status": item.conflict_status,
                        "phases": [],
                        "versions": set(),
                        "variants": set(),
                    })
                    if phase not in entry["phases"]:
                        entry["phases"].append(phase)
                    entry["versions"].add(item.public_version or item.raw_version)
                    entry["variants"].add(item.variant)

        components: list[dict[str, Any]] = []
        for _state_key, state in states.items():
            name = state.get("component_name") or _state_key[0]
            item: ReleaseSnapshotItem = state["item"]
            version = item.public_version or item.raw_version
            declared_detail = state["phase_details"].get("declared") or {}
            resolved_detail = state["phase_details"].get("resolved") or {}
            declared_version = declared_detail.get("public_version") or declared_detail.get("raw_version")
            resolved_version = resolved_detail.get("public_version") or resolved_detail.get("raw_version")
            stage_conflict = detect_stage_conflict(declared_version, resolved_version)
            (
                baseline_status,
                approved_versions,
                baseline_source,
                baseline_level,
                baseline_confidence,
            ) = self._baseline_payload(name, version, baseline_map, auto_baseline_map)
            sources = self._sources_payload(state["sources"])
            normalized_name = normalize_package_name(name) or (name or "").lower()
            metric = metrics_exact.get((normalized_name, version or ""))
            if metric is None:
                candidates = metrics_by_name.get(normalized_name) or []
                if len(candidates) == 1:
                    metric = candidates[0]
            components.append({
                "component_name": name,
                "component_version": version,
                "raw_version": item.raw_version,
                "artifact": item.local_version,
                "normalized_version": item.public_version,
                "public_version": item.public_version,
                "local_version": item.local_version,
                "variant": item.variant,
                "variants": sorted(state["variant_set"]),
                "device_model": state.get("device_model"),
                "phase": state["phase"],
                "phases": sorted(set(state["phases"]), key=lambda p: PHASE_RANK.get(p, 0)),
                "phase_details": state["phase_details"],
                "version_conflict": len(state["versions"]) > 1,
                "stage_conflict": stage_conflict,
                "declared_version": declared_version,
                "resolved_version": resolved_version,
                "detected_versions": sorted(state["versions"], key=version_key),
                "component_category": item.component_category,
                "source_line": item.raw_version,
                "source_type": ",".join(sorted({
                    s["source_type"] for s in sources if s.get("source_type")
                })) or None,
                "source_file": ",".join(sorted({
                    s["source_file"] for s in sources if s.get("source_file")
                })) or None,
                "version_constraint": item.version_constraint,
                "repository_url": item.repository_url,
                "primary_reason": item.primary_reason,
                "confidence": float(item.confidence) if item.confidence is not None else None,
                "parse_ok": item.parse_ok,
                "parse_note": item.parse_note,
                "baseline_status": baseline_status,
                "approved_versions": approved_versions,
                "baseline_source": baseline_source,
                "baseline_level": baseline_level,
                "baseline_confidence": baseline_confidence,
                "sources": sources,
                "size_bytes": (metric or {}).get("size_bytes"),
                "download_count": (metric or {}).get("download_count"),
                "download_count_at": (metric or {}).get("download_count_at"),
            })

        components.sort(key=lambda c: c["component_name"])
        by_category: dict[str, list[dict[str, Any]]] = {}
        for component in components:
            category = component["component_category"] or "other"
            by_category.setdefault(category, []).append(component)

        conflict_list = []
        for entry in conflicts.values():
            entry["versions"] = sorted(entry["versions"], key=version_key)
            entry["variants"] = sorted(entry["variants"])
            conflict_list.append(entry)

        return {
            "run_id": run.id,
            "github_run_id": run.github_run_id,
            "workflow_id": run.workflow_id,
            "status": run.status,
            "branch": run.branch,
            "commit_sha": run.commit_sha,
            "created_at": run.created_at_remote.isoformat() if run.created_at_remote else None,
            "data_source": "snapshot",
            "phases": phases,
            "phase_summary": phase_summary,
            "conflicts": conflict_list,
            "components": components,
            "components_by_category": by_category,
            "source_files": sorted({
                f for c in components for f in (c.get("source_file") or "").split(",") if f
            }),
            "source_types": sorted({
                t for c in components for t in (c.get("source_type") or "").split(",") if t
            }),
            "category_order": CATEGORY_ORDER,
            "category_labels": CATEGORY_LABELS,
            "total_components": len(components),
        }

    async def get_snapshot_by_phase(
        self, run_id: int, phase: str
    ) -> dict[str, Any] | None:
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run or not run.commit_sha:
            return None
        if phase not in PHASES:
            return None
        bundle = await self._load_snapshot_bundle(run.workflow_id, run.commit_sha)
        for snapshot, items, sources_by_item in bundle:
            if snapshot.phase != phase:
                continue
            return {
                "run_id": run.id,
                "commit_sha": run.commit_sha,
                "phase": phase,
                "label": PHASE_LABELS.get(phase, phase),
                "snapshot": {
                    "id": snapshot.id,
                    "revision": snapshot.revision,
                    "snapshot_hash": snapshot.snapshot_hash,
                    "completeness": float(snapshot.completeness or 0),
                    "source_coverage": snapshot.source_coverage,
                    "generated_at": snapshot.generated_at.isoformat() if snapshot.generated_at else None,
                },
                "items": [
                    {
                        "component_name": item.component_name,
                        "raw_version": item.raw_version,
                        "public_version": item.public_version,
                        "local_version": item.local_version,
                        "variant": item.variant,
                        "is_pinned": item.is_pinned,
                        "version_constraint": item.version_constraint,
                        "component_category": item.component_category,
                        "primary_item": item.primary_item,
                        "primary_reason": item.primary_reason,
                        "conflict_status": item.conflict_status,
                        "confidence": float(item.confidence) if item.confidence is not None else None,
                        "parse_ok": item.parse_ok,
                        "parse_note": item.parse_note,
                        "sources": self._sources_payload(sources_by_item.get(item.id, [])),
                    }
                    for item in items
                ],
            }
        return None

    async def list_snapshots_by_commit(
        self, commit_sha: str, workflow_id: int | None = None
    ) -> list[dict[str, Any]]:
        stmt = select(ReleaseSnapshot).where(ReleaseSnapshot.commit_sha == commit_sha)
        if workflow_id is not None:
            stmt = stmt.where(ReleaseSnapshot.workflow_id == workflow_id)
        snapshots = (await self.db.execute(
            stmt.order_by(ReleaseSnapshot.workflow_id, ReleaseSnapshot.phase)
        )).scalars().all()
        return [
            {
                "workflow_id": snapshot.workflow_id,
                "run_id": snapshot.run_id,
                "commit_sha": snapshot.commit_sha,
                "phase": snapshot.phase,
                "label": PHASE_LABELS.get(snapshot.phase, snapshot.phase),
                "revision": snapshot.revision,
                "completeness": float(snapshot.completeness or 0),
                "source_coverage": snapshot.source_coverage,
                "generated_at": snapshot.generated_at.isoformat() if snapshot.generated_at else None,
            }
            for snapshot in snapshots
        ]

    async def get_run_snapshot(self, run_id: int) -> dict[str, Any] | None:
        """获取单次执行的三方件版本快照"""
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run:
            return None

        snapshot_payload = await self._get_snapshot_payload(run)
        if snapshot_payload:
            return snapshot_payload

        versions = (await self.db.execute(
            select(ReleaseThirdPartyVersion).where(
                ReleaseThirdPartyVersion.run_id == run_id
            ).order_by(ReleaseThirdPartyVersion.component_name)
        )).scalars().all()

        # 加载基线
        baselines_result = await self.db.execute(
            select(ReleaseThirdPartyBaseline).where(ReleaseThirdPartyBaseline.is_active)
        )
        baseline_map = {b.component_name: b for b in baselines_result.scalars().all()}
        auto_baseline_map = await self._load_auto_baseline_map(run)

        grouped: dict[str, list[ReleaseThirdPartyVersion]] = {}
        for v in versions:
            grouped.setdefault(v.component_name, []).append(v)

        components: list[dict[str, Any]] = []
        for name, rows in grouped.items():
            # 同一组件按归一化版本聚合，优先使用不带制品后缀的简洁版本展示
            by_normalized: dict[str, ReleaseThirdPartyVersion] = {}
            for row in rows:
                normalized = normalize_version(row.component_version)
                existing = by_normalized.get(normalized)
                if existing is None or len(row.component_version) < len(existing.component_version):
                    by_normalized[normalized] = row

            detected_versions = sorted(by_normalized, key=version_key)
            conflict = len(detected_versions) > 1
            # 冲突时取版本号最高的一条作为主版本，并显式标记
            chosen_key = max(detected_versions, key=version_key) if conflict else detected_versions[0]
            chosen = by_normalized[chosen_key]
            display_version = chosen_key or chosen.component_version
            _, artifact = split_artifact_version(chosen.component_version)

            (
                baseline_status,
                approved_versions,
                baseline_source,
                baseline_level,
                baseline_confidence,
            ) = self._baseline_payload(
                name, display_version, baseline_map, auto_baseline_map
            )

            components.append({
                "component_name": name,
                "component_version": display_version,
                "artifact": artifact,
                "normalized_version": chosen_key,
                "version_conflict": conflict,
                "detected_versions": detected_versions if conflict else [],
                "component_category": chosen.component_category,
                "source_line": chosen.source_line,
                "source_type": chosen.source_type,
                "source_file": chosen.source_file,
                "version_constraint": chosen.version_constraint,
                "repository_url": chosen.repository_url,
                "baseline_status": baseline_status,
                "approved_versions": approved_versions,
                "baseline_source": baseline_source,
                "baseline_level": baseline_level,
                "baseline_confidence": baseline_confidence,
            })

        components.sort(key=lambda c: c["component_name"])

        # 按分类分组
        by_category: dict[str, list[dict[str, Any]]] = {}
        for c in components:
            cat = c["component_category"] or "other"
            if cat not in by_category:
                by_category[cat] = []
            by_category[cat].append(c)

        return {
            "run_id": run.id,
            "github_run_id": run.github_run_id,
            "workflow_id": run.workflow_id,
            "status": run.status,
            "branch": run.branch,
            "commit_sha": run.commit_sha,
            "created_at": run.created_at_remote.isoformat() if run.created_at_remote else None,
            "components": components,
            "components_by_category": by_category,
            "source_files": sorted({
                f.strip()
                for c in components
                for f in (c.get("source_file") or "").split(",")
                if f.strip()
            }),
            "source_types": sorted({
                t.strip()
                for c in components
                for t in (c.get("source_type") or "").split(",")
                if t.strip()
            }),
            "category_order": CATEGORY_ORDER,
            "category_labels": CATEGORY_LABELS,
            "total_components": len(grouped),
        }

    async def get_run_diff(self, run_id: int) -> dict[str, Any] | None:
        """对比当前执行与上一次执行的三方件版本差异 + 基线合规"""
        current = await self.get_run_snapshot(run_id)
        if not current:
            return None

        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run:
            return None

        # 查找上一次同 workflow、同分支、成功的执行（排除当前），避免跨分支假差异
        prev_conditions = [
            ReleaseBuildRun.workflow_id == run.workflow_id,
            ReleaseBuildRun.id != run_id,
            ReleaseBuildRun.status == "success",
            exists().where(
                ReleaseThirdPartyVersion.run_id == ReleaseBuildRun.id
            ),
        ]
        if run.branch:
            prev_conditions.append(ReleaseBuildRun.branch == run.branch)

        prev_result = await self.db.execute(
            select(ReleaseBuildRun)
            .where(*prev_conditions)
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(1)
        )
        prev_run = prev_result.scalars().first()
        prev_snapshot = await self.get_run_snapshot(prev_run.id) if prev_run else None

        # 构建对比：优先使用 raw_version，保留 +cpu/+npu 等变体差异；
        # CANN 按 device_model 拆分为独立行（如 A2/A3/A5/310P）
        def _comp_key(c: dict[str, Any]) -> tuple[str, str | None]:
            return (c["component_name"], c.get("device_model"))

        prev_versions: dict[tuple[str, str | None], str] = {}
        prev_variants: dict[tuple[str, str | None], set[str]] = {}
        if prev_snapshot:
            for c in prev_snapshot["components"]:
                k = _comp_key(c)
                prev_versions[k] = c.get("raw_version") or c["component_version"]
                prev_variants[k] = {
                    v for v in (c.get("variants") or []) if v and v != "unknown"
                }

        cur_versions: dict[tuple[str, str | None], str] = {}
        cur_variants: dict[tuple[str, str | None], set[str]] = {}
        for c in current["components"]:
            k = _comp_key(c)
            cur_versions[k] = c.get("raw_version") or c["component_version"]
            cur_variants[k] = {
                v for v in (c.get("variants") or []) if v and v != "unknown"
            }

        all_components = sorted(
            set(prev_versions) | set(cur_versions),
            key=lambda k: (k[0], k[1] or ""),
        )

        diffs: list[dict[str, Any]] = []
        for comp, device_model in all_components:
            k = (comp, device_model)
            prev_raw = prev_versions.get(k)
            cur_raw = cur_versions.get(k)
            prev_norm = normalize_version(prev_raw) if prev_raw else None
            cur_norm = normalize_version(cur_raw) if cur_raw else None
            prev_variant = prev_variants.get(k) or set()
            cur_variant = cur_variants.get(k) or set()
            if prev_norm is None and cur_norm is None:
                change_type = "unchanged"
            elif prev_norm is None:
                change_type = "added"
            elif cur_norm is None:
                change_type = "removed"
            elif prev_norm == cur_norm and prev_variant == cur_variant:
                change_type = "unchanged"
            elif prev_norm == cur_norm:
                change_type = "variant_changed"
            else:
                change_type = "changed"
            diffs.append({
                "component_name": comp,
                "device_model": device_model,
                "previous_version": prev_norm,
                "current_version": cur_norm,
                "raw_previous_version": prev_raw,
                "raw_current_version": cur_raw,
                "previous_variant": ",".join(sorted(prev_variant)) or None,
                "current_variant": ",".join(sorted(cur_variant)) or None,
                "change_type": change_type,
            })

        changed = [d for d in diffs if d["change_type"] != "unchanged"]

        return {
            "current_run": {
                "run_id": current["run_id"],
                "github_run_id": current["github_run_id"],
                "branch": current["branch"],
                "commit_sha": current["commit_sha"],
                "created_at": current["created_at"],
            },
            "previous_run": {
                "run_id": prev_run.id,
                "github_run_id": prev_run.github_run_id,
                "branch": prev_run.branch,
                "commit_sha": prev_run.commit_sha,
                "created_at": prev_run.created_at_remote.isoformat() if prev_run and prev_run.created_at_remote else None,
            } if prev_run else None,
            "components": current["components"],
            "diffs": diffs,
            "changed_count": len(changed),
            "unchanged_count": len(diffs) - len(changed),
        }
