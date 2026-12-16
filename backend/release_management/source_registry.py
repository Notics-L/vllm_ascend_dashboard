"""快照来源登记与优先级定义。

集中管理来源类型、所属阶段、基础置信度与优先级，避免解析器、采集器和
快照构建各自维护一套隐含规则。
"""
from __future__ import annotations

from dataclasses import dataclass

PHASE_DECLARED = "declared"
PHASE_RESOLVED = "resolved"
PHASE_OBSERVED = "observed"

PHASES: tuple[str, ...] = (PHASE_DECLARED, PHASE_RESOLVED, PHASE_OBSERVED)

PHASE_RANK: dict[str, int] = {
    PHASE_DECLARED: 1,
    PHASE_RESOLVED: 2,
    PHASE_OBSERVED: 3,
}

PHASE_LABELS: dict[str, str] = {
    PHASE_DECLARED: "声明态",
    PHASE_RESOLVED: "解析态",
    PHASE_OBSERVED: "观测态",
}

SOURCE_MANUAL = "manual"
SOURCE_CONSTRAINT = "constraint"
SOURCE_LOCKFILE = "lockfile"
SOURCE_PACKAGE_METADATA = "package_metadata"
SOURCE_PYPROJECT = "pyproject"
SOURCE_REQUIREMENTS = "requirements"
SOURCE_DOCKERFILE = "dockerfile"
SOURCE_WORKFLOW = "workflow"
SOURCE_DEPENDENCY_TREE = "dependency_tree"
SOURCE_BUILD_LOG = "build_log"
SOURCE_IMAGE_MANIFEST = "image_manifest"


@dataclass(frozen=True)
class SourceDescriptor:
    """来源描述。priority 越大优先级越高。"""

    source_type: str
    phase: str
    priority: int
    confidence: float
    ttl_seconds: int | None = None


SOURCE_REGISTRY: dict[str, SourceDescriptor] = {
    SOURCE_MANUAL: SourceDescriptor(SOURCE_MANUAL, PHASE_DECLARED, 100, 1.0),
    SOURCE_CONSTRAINT: SourceDescriptor(SOURCE_CONSTRAINT, PHASE_DECLARED, 90, 0.98),
    SOURCE_LOCKFILE: SourceDescriptor(SOURCE_LOCKFILE, PHASE_DECLARED, 85, 0.98),
    SOURCE_PACKAGE_METADATA: SourceDescriptor(
        SOURCE_PACKAGE_METADATA, PHASE_DECLARED, 80, 0.9
    ),
    SOURCE_PYPROJECT: SourceDescriptor(SOURCE_PYPROJECT, PHASE_DECLARED, 70, 0.9),
    SOURCE_REQUIREMENTS: SourceDescriptor(SOURCE_REQUIREMENTS, PHASE_DECLARED, 70, 0.9),
    SOURCE_DOCKERFILE: SourceDescriptor(SOURCE_DOCKERFILE, PHASE_DECLARED, 60, 0.85),
    SOURCE_WORKFLOW: SourceDescriptor(SOURCE_WORKFLOW, PHASE_DECLARED, 50, 0.8),
    SOURCE_LOCKFILE + "_resolved": SourceDescriptor(
        SOURCE_LOCKFILE, PHASE_RESOLVED, 90, 0.98
    ),
    SOURCE_PACKAGE_METADATA + "_resolved": SourceDescriptor(
        SOURCE_PACKAGE_METADATA, PHASE_RESOLVED, 80, 0.9
    ),
    SOURCE_DEPENDENCY_TREE: SourceDescriptor(
        SOURCE_DEPENDENCY_TREE, PHASE_RESOLVED, 70, 0.85
    ),
    SOURCE_BUILD_LOG + "_resolved": SourceDescriptor(
        SOURCE_BUILD_LOG, PHASE_RESOLVED, 50, 0.75
    ),
    SOURCE_IMAGE_MANIFEST: SourceDescriptor(
        SOURCE_IMAGE_MANIFEST, PHASE_OBSERVED, 90, 0.98
    ),
    SOURCE_BUILD_LOG: SourceDescriptor(SOURCE_BUILD_LOG, PHASE_OBSERVED, 80, 0.85),
    SOURCE_DEPENDENCY_TREE + "_observed": SourceDescriptor(
        SOURCE_DEPENDENCY_TREE, PHASE_OBSERVED, 60, 0.8
    ),
}

DEFAULT_SOURCE = SourceDescriptor("unknown", PHASE_DECLARED, 0, 0.5)
MIN_TRUSTED_CONFIDENCE = 0.6


def get_source_descriptor(
    source_type: str, phase: str | None = None
) -> SourceDescriptor:
    """按来源与阶段取描述；未登记来源返回低优先级默认值。"""
    key = f"{source_type}_{phase}" if phase else source_type
    descriptor = SOURCE_REGISTRY.get(key)
    if descriptor:
        return descriptor
    descriptor = SOURCE_REGISTRY.get(source_type)
    if descriptor:
        return descriptor
    return DEFAULT_SOURCE


def source_priority(source_type: str, phase: str | None = None) -> int:
    return get_source_descriptor(source_type, phase).priority


def source_confidence(source_type: str, phase: str | None = None) -> float:
    return get_source_descriptor(source_type, phase).confidence


def phase_for_source(source_type: str) -> str:
    return get_source_descriptor(source_type).phase


def is_trusted(source_type: str, phase: str | None = None) -> bool:
    return source_confidence(source_type, phase) >= MIN_TRUSTED_CONFIDENCE


def is_phase_at_least(phase: str, expected: str) -> bool:
    return PHASE_RANK.get(phase, 0) >= PHASE_RANK.get(expected, 0)
