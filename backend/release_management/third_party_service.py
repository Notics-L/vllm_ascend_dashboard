"""
三方件版本管理 - 检测、基线管理、合规检查
"""
import json
import logging
import re
from typing import Any

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from infrastructure.persistence.models import (
    ReleaseBuildRun,
    ReleaseThirdPartyBaseline,
    ReleaseThirdPartyVersion,
)

logger = logging.getLogger(__name__)


# 版本号通用后缀：B020, RC1, rc1, master 等
_VER = r"(\d+(?:\.\d+)*[A-Za-z0-9._-]*?)(?=[\s,;)\]]|$)"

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

_WHEEL_ARTIFACT_RE = re.compile(
    r"^v?(\d+(?:\.\d+)*)-(cp\d+|py\d|pp\d+|abi3).*$",
    re.IGNORECASE,
)


def split_artifact_version(raw: str) -> tuple[str, str | None]:
    """将原始版本拆成 (主版本, 制品后缀)。

    例如 "1.3.1-cp312-cp312-manylinux_2_26_x86_64.whl"
    -> ("1.3.1", "cp312-cp312-manylinux_2_26_x86_64.whl")
    普通预发布版本（如 1.0.0-rc1）保持完整。
    """
    value = (raw or "").strip()
    if not value:
        return "", None
    # 只把 wheel 制品标签（cp312/py3/abi3...）当作后缀，避免误拆 rc/alpha 等版本
    match = _WHEEL_ARTIFACT_RE.match(value)
    if match:
        return match.group(1), value[len(match.group(1)) + 1:]
    return value, None


def normalize_version(raw: str) -> str:
    """归一化版本号，用于去重、基线比对和差异判断。"""
    main, _ = split_artifact_version(raw)
    return re.sub(r"^v", "", main or (raw or "").strip(), flags=re.IGNORECASE)


def version_key(raw: str) -> tuple[int, ...]:
    """提取数字版本序列，用于范围比较。"""
    return tuple(int(x) for x in re.findall(r"\d+", normalize_version(raw)))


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
        self, component_name: str, limit: int = 50
    ) -> list[dict[str, Any]]:
        """获取指定组件的版本变迁历史"""
        stmt = (
            select(
                ReleaseThirdPartyVersion.component_version,
                ReleaseBuildRun.created_at_remote,
                ReleaseBuildRun.github_run_id,
                ReleaseBuildRun.branch,
                ReleaseBuildRun.commit_sha,
                ReleaseBuildRun.status,
            )
            .join(ReleaseBuildRun, ReleaseBuildRun.id == ReleaseThirdPartyVersion.run_id)
            .where(
                ReleaseThirdPartyVersion.component_name == component_name
            )
            .order_by(ReleaseBuildRun.created_at_remote.desc())
            .limit(limit)
        )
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
                "version": normalized or r.component_version,
                "raw_version": r.component_version,
                "run_id": r.github_run_id,
                "branch": r.branch,
                "commit_sha": (r.commit_sha or "")[:8],
                "status": r.status,
                "used_at": r.created_at_remote.isoformat() if r.created_at_remote else "",
            })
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

    async def list_baselines(self) -> list[dict[str, Any]]:
        result = await self.db.execute(
            select(ReleaseThirdPartyBaseline).order_by(
                ReleaseThirdPartyBaseline.component_name
            )
        )
        items = result.scalars().all()
        return [self._baseline_to_dict(b) for b in items]

    async def create_or_update_baseline(
        self, data: dict[str, Any]
    ) -> dict[str, Any]:
        existing = (await self.db.execute(
            select(ReleaseThirdPartyBaseline).where(
                ReleaseThirdPartyBaseline.component_name == data["component_name"]
            )
        )).scalar_one_or_none()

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
        return self._baseline_to_dict(existing)

    async def delete_baseline(self, baseline_id: int) -> bool:
        bl = await self.db.get(ReleaseThirdPartyBaseline, baseline_id)
        if bl:
            await self.db.delete(bl)
            await self.db.commit()
            return True
        return False

    @staticmethod
    def _check_compliance(version: str, baseline) -> bool:
        approved = [
            normalize_version(v)
            for v in json.loads(baseline.approved_versions or "[]")
        ]
        normalized = normalize_version(version)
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

    # ─── 版本快照 & 差异对比 ───

    async def list_runs_with_third_party(
        self,
        workflow_id: int | None = None,
        limit: int = 50,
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
            }
            for r in runs
        ]

    async def get_run_snapshot(self, run_id: int) -> dict[str, Any] | None:
        """获取单次执行的三方件版本快照"""
        run = await self.db.get(ReleaseBuildRun, run_id)
        if not run:
            return None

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

            baseline = baseline_map.get(name)
            baseline_status = "no_baseline"
            approved_versions: list[str] = []
            if baseline:
                approved_versions = json.loads(baseline.approved_versions or "[]")
                baseline_status = (
                    "compliant"
                    if self._check_compliance(display_version, baseline)
                    else "violation"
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

        # 构建对比：使用归一化版本判断变化，避免制品后缀造成假变更
        prev_versions: dict[str, str] = {}
        if prev_snapshot:
            for c in prev_snapshot["components"]:
                prev_versions[c["component_name"]] = c["component_version"]

        cur_versions: dict[str, str] = {}
        for c in current["components"]:
            cur_versions[c["component_name"]] = c["component_version"]

        all_components = sorted(set(prev_versions) | set(cur_versions))

        diffs: list[dict[str, Any]] = []
        for comp in all_components:
            prev_raw = prev_versions.get(comp)
            cur_raw = cur_versions.get(comp)
            prev_norm = normalize_version(prev_raw) if prev_raw else None
            cur_norm = normalize_version(cur_raw) if cur_raw else None
            if prev_norm == cur_norm:
                change_type = "unchanged"
            elif prev_norm is None:
                change_type = "added"
            elif cur_norm is None:
                change_type = "removed"
            else:
                change_type = "changed"
            diffs.append({
                "component_name": comp,
                "previous_version": prev_norm,
                "current_version": cur_norm,
                "raw_previous_version": prev_raw,
                "raw_current_version": cur_raw,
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
