"""依赖约束审计（纯函数）。

输入为 commit 快照级别收集到的声明约束、解析版本与锁文件依赖边，输出
可直接并入预检的 finding 字典。审计不重复做求解，只做三类检查：

1. 同一包在同一 commit 是否出现多个解析版本；
2. 顶层声明约束是否与解析版本冲突，多个声明来源的约束交集是否为空；
3. 锁文件边记录的父子约束是否能被同一个解析版本同时满足。
"""
from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.utils import canonicalize_name
from packaging.version import InvalidVersion, Version

from release_management.dependency_resolver import to_pypi_name

RULE_NAME = "dependency-conflict"
PYTHON_VERSION_RULE_NAME = "python-version-mismatch"
BASELINE_RULE_NAME = "baseline-version"


def normalize_package_name(raw: str | None) -> str | None:
    """把展示名或包名统一为 PEP 503 形式；无法映射为 PyPI 包时返回 None。"""
    if not raw:
        return None
    mapped = to_pypi_name(str(raw).strip())
    if mapped is None:
        return None
    try:
        return canonicalize_name(mapped)
    except (TypeError, ValueError):
        return None


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _parse_spec(spec: str | None) -> SpecifierSet | None:
    if not spec:
        return SpecifierSet()
    try:
        return SpecifierSet(str(spec))
    except InvalidSpecifier:
        return None


def _satisfies(version: str | None, spec: SpecifierSet) -> bool:
    if not version:
        return False
    try:
        return Version(str(version)) in spec
    except InvalidVersion:
        return False


def _version_parts(specs: list[SpecifierSet]) -> tuple[Version | None, bool, Version | None, bool]:
    """返回 (下界, 下界是否包含, 上界, 上界是否包含)。"""
    lower: Version | None = None
    lower_inclusive = True
    upper: Version | None = None
    upper_inclusive = True
    for spec_set in specs:
        for item in spec_set:
            try:
                version = Version(item.version)
            except InvalidVersion:
                continue
            if item.operator in (">", ">="):
                inclusive = item.operator == ">="
                if lower is None or version > lower or (version == lower and not inclusive):
                    lower, lower_inclusive = version, inclusive
            elif item.operator in ("<", "<="):
                inclusive = item.operator == "<="
                if upper is None or version < upper or (version == upper and not inclusive):
                    upper, upper_inclusive = version, inclusive
    return lower, lower_inclusive, upper, upper_inclusive


def intersection_unsatisfiable(specs: list[str]) -> bool:
    """判断一组约束的交集是否为空。

    覆盖常见情况：多个不同精确 pin、上下界矛盾、pin 与范围矛盾。
    ``~=`` 与 ``!=`` 无法单独导致空交集，此处不参与判断。
    """
    spec_sets = [_parse_spec(spec) for spec in specs]
    parsed = [spec for spec in spec_sets if spec is not None]
    if not parsed:
        return False

    pins: set[Version] = set()
    for spec_set in parsed:
        for item in spec_set:
            if item.operator in ("==", "==="):
                try:
                    pins.add(Version(item.version))
                except InvalidVersion:
                    continue
    if len(pins) > 1:
        return True
    if len(pins) == 1:
        pin = next(iter(pins))
        return not all(pin in spec_set for spec_set in parsed)

    lower, lower_inclusive, upper, upper_inclusive = _version_parts(parsed)
    if lower is not None and upper is not None:
        if lower > upper:
            return True
        if lower == upper and not (lower_inclusive and upper_inclusive):
            return True
    return False


def audit_python_version_consistency(items: list[Any]) -> list[dict[str, Any]]:
    """检查 pyproject 声明与 build.sh 的 Python 版本校验是否冲突。"""
    pyprojects = [
        item for item in items
        if str(_get(item, "source_type") or "") == "pyproject"
    ]
    builds = [
        item for item in items
        if str(_get(item, "source_type") or "") == "build_sh"
    ]
    findings: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str, str]] = set()
    for py in pyprojects:
        py_spec = _parse_spec(_get(py, "constraint"))
        if py_spec is None:
            continue
        py_file = str(_get(py, "source_file") or "")
        for build in builds:
            build_spec = _parse_spec(_get(build, "constraint"))
            if build_spec is None:
                continue
            build_file = str(_get(build, "source_file") or "")
            conflict = False
            reason = ""
            pins = [
                Version(item.version)
                for item in build_spec
                if item.operator in ("==", "===")
            ]
            for pin in pins:
                if pin not in py_spec:
                    conflict = True
                    reason = (
                        f"build.sh 固定/校验 Python {pin}，"
                        f"但 pyproject 声明为 {py_spec}"
                    )
                    break
            if not conflict:
                for item in build_spec:
                    if item.operator != "!=":
                        continue
                    try:
                        excluded = Version(item.version)
                    except InvalidVersion:
                        continue
                    if excluded in py_spec:
                        conflict = True
                        reason = (
                            f"build.sh 排除 Python {excluded}，"
                            f"但 pyproject 声明 {py_spec} 仍允许该版本"
                        )
                        break
            if (
                not conflict
                and intersection_unsatisfiable([str(py_spec), str(build_spec)])
            ):
                conflict = True
                reason = (
                    f"pyproject 声明 {py_spec} 与 build.sh 范围 "
                    f"{build_spec} 无交集"
                )
            if not conflict:
                continue
            key = (py_file, build_file, str(build_spec), reason)
            if key in seen:
                continue
            seen.add(key)
            findings.append(_finding(
                package="python",
                right="build.sh",
                message=reason,
                evidence={
                    "kind": "python_version_mismatch",
                    "pyproject_file": py_file,
                    "pyproject_constraint": str(py_spec),
                    "build_file": build_file,
                    "build_constraint": str(build_spec),
                },
                confidence=0.85,
                rule_name=PYTHON_VERSION_RULE_NAME,
            ))
    return findings


def _baseline_allowed(
    version: str,
    *,
    approved: list[str],
    min_version: str | None,
    max_version: str | None,
) -> tuple[bool, str | None]:
    if not approved and not min_version and not max_version:
        return True, None
    if approved and version in approved:
        return True, None
    try:
        parsed = Version(version)
    except InvalidVersion:
        return True, None
    if min_version:
        try:
            if parsed < Version(min_version):
                return False, f"低于基线最低版本 {min_version}"
        except InvalidVersion:
            pass
    if max_version:
        try:
            if parsed > Version(max_version):
                return False, f"高于基线最高版本 {max_version}"
        except InvalidVersion:
            pass
    if approved:
        return False, "当前版本不在 approved_versions 列表内"
    return True, None


def audit_baseline_versions(
    baselines: list[Any],
    versions: dict[str, str],
) -> list[dict[str, Any]]:
    """检查实际组件版本是否超出启用状态的组件基线。"""
    findings: list[dict[str, Any]] = []
    for baseline in baselines:
        if not _get(baseline, "is_active", True):
            continue
        component = _get(baseline, "component_name")
        if not component:
            continue
        actual = versions.get(str(component))
        if not actual:
            continue
        raw_approved = str(_get(baseline, "approved_versions") or "")
        approved = [
            part for part in re.split(r"[,;，；\s]+", raw_approved.strip())
            if part
        ]
        min_version = _get(baseline, "min_version")
        max_version = _get(baseline, "max_version")
        allowed, reason = _baseline_allowed(
            str(actual),
            approved=approved,
            min_version=min_version,
            max_version=max_version,
        )
        if allowed:
            continue
        findings.append(_finding(
            package=str(component),
            right="baseline",
            message=(
                f"{component} 当前版本 {actual} 超出基线范围："
                f"{reason or '未匹配允许版本'}"
            ),
            evidence={
                "kind": "baseline_version",
                "component": component,
                "actual_version": actual,
                "approved_versions": approved,
                "min_version": min_version,
                "max_version": max_version,
                "reason": reason,
            },
            confidence=0.9,
            rule_name=BASELINE_RULE_NAME,
        ))
    return findings


def _finding(
    *,
    package: str,
    right: str | None,
    message: str,
    evidence: dict[str, Any],
    confidence: float,
    rule_name: str = RULE_NAME,
) -> dict[str, Any]:
    return {
        "rule_id": None,
        "rule_name": rule_name,
        "left_component": package,
        "right_component": right,
        "status": "warning",
        "severity": "warn",
        "confidence": confidence,
        "message": message,
        "evidence": evidence,
    }


@dataclass
class DeclaredConstraint:
    package: str
    specifier: str
    source_file: str | None = None


@dataclass
class ResolvedVersion:
    package: str
    version: str
    source_file: str | None = None
    markers: list[str] = field(default_factory=list)


def collect_declared_constraints(items: list[Any]) -> list[DeclaredConstraint]:
    result: list[DeclaredConstraint] = []
    for item in items:
        name = normalize_package_name(
            _get(item, "component_name") or _get(item, "component")
        )
        if not name:
            continue
        spec = (_get(item, "version_constraint") or "").strip()
        if not spec:
            if _get(item, "is_pinned"):
                version = _get(item, "public_version") or _get(item, "raw_version")
                if version:
                    spec = f"=={version}"
            if not spec:
                continue
        result.append(DeclaredConstraint(
            package=name,
            specifier=spec,
            source_file=_get(item, "source_file"),
        ))
    return result


def collect_resolved_versions(items: list[Any]) -> dict[str, list[ResolvedVersion]]:
    result: dict[str, list[ResolvedVersion]] = defaultdict(list)
    for item in items:
        name = normalize_package_name(
            _get(item, "component_name") or _get(item, "component")
        )
        if not name:
            continue
        version = (
            _get(item, "public_version")
            or _get(item, "raw_version")
            or _get(item, "version")
        )
        if not version:
            continue
        result[name].append(ResolvedVersion(
            package=name,
            version=str(version),
            source_file=_get(item, "source_file"),
        ))
    return dict(result)


def build_declared_roots(items: list[Any]) -> list[dict[str, Any]]:
    """从声明快照条目构造 PyPI 解析根节点；无约束或非 PyPI 组件会被跳过。"""
    roots: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in items:
        category = str(_get(item, "component_category") or "")
        if category in {"core", "image"}:
            continue
        name = normalize_package_name(
            _get(item, "component_name") or _get(item, "component")
        )
        if not name or name in seen:
            continue
        spec = str(_get(item, "version_constraint") or "").strip()
        version = _get(item, "public_version") or _get(item, "raw_version") or ""
        if not spec and _get(item, "is_pinned") and version:
            spec = f"=={version}"
        if not spec:
            continue
        seen.add(name)
        roots.append({
            "name": name,
            "version": str(version),
            "constraint": spec,
        })
    return roots


def audit_dependency_constraints(
    *,
    declared_items: list[Any],
    resolved_items: list[Any],
    edges: list[Any],
    python_constraints: list[Any] | None = None,
) -> list[dict[str, Any]]:
    """对同一 commit 的声明、解析版本与锁文件边做约束审计。"""
    declared = collect_declared_constraints(declared_items)
    resolved = collect_resolved_versions(resolved_items)
    findings: list[dict[str, Any]] = []

    # 1. 同一包多个解析版本
    for package, entries in resolved.items():
        versions = sorted({entry.version for entry in entries})
        if len(versions) > 1:
            findings.append(_finding(
                package=package,
                right="resolved",
                message=f"{package} 在同一提交解析出多个版本：{', '.join(versions)}",
                evidence={
                    "kind": "multi_version",
                    "versions": versions,
                    "source_files": sorted({
                        entry.source_file for entry in entries if entry.source_file
                    }),
                    "note": "未区分平台或 marker，存在由多平台依赖导致误报的可能",
                },
                confidence=0.7,
            ))

    # 2. 顶层声明约束与解析版本
    declared_by_package: dict[str, list[DeclaredConstraint]] = defaultdict(list)
    for constraint in declared:
        declared_by_package[constraint.package].append(constraint)

    for package, constraints in declared_by_package.items():
        specs = [constraint.specifier for constraint in constraints]
        if len(specs) > 1 and intersection_unsatisfiable(specs):
            findings.append(_finding(
                package=package,
                right="declared",
                message=f"{package} 的多个声明来源约束不可同时满足：{', '.join(sorted(set(specs)))}",
                evidence={
                    "kind": "declared_unsatisfiable",
                    "constraints": [
                        {"specifier": item.specifier, "source_file": item.source_file}
                        for item in constraints
                    ],
                },
                confidence=0.9,
            ))

        entries = resolved.get(package)
        if not entries:
            continue
        versions = sorted({entry.version for entry in entries})
        unsatisfied = []
        for constraint in constraints:
            spec = _parse_spec(constraint.specifier)
            if spec is None:
                continue
            if not any(_satisfies(version, spec) for version in versions):
                unsatisfied.append(constraint)
        if unsatisfied:
            findings.append(_finding(
                package=package,
                right="lockfile",
                message=(
                    f"{package} 声明约束与锁文件解析版本不一致："
                    f"声明 {sorted({c.specifier for c in unsatisfied})}，解析 {', '.join(versions)}"
                ),
                evidence={
                    "kind": "declared_vs_resolved",
                    "resolved_versions": versions,
                    "constraints": [
                        {
                            "specifier": item.specifier,
                            "source_file": item.source_file,
                        }
                        for item in unsatisfied
                    ],
                },
                confidence=0.95,
            ))

    # 4. 锁文件边约束
    edge_list = [edge for edge in edges if _get(edge, "child_name")]
    edges_by_child: dict[str, list[Any]] = defaultdict(list)
    for edge in edge_list:
        child = normalize_package_name(_get(edge, "child_name"))
        if not child:
            continue
        edges_by_child[child].append(edge)

    for child, child_edges in edges_by_child.items():
        entries = resolved.get(child)
        if not entries:
            continue
        versions = sorted({entry.version for entry in entries})

        # 单条边没有任何解析版本满足
        for edge in child_edges:
            spec = _parse_spec(_get(edge, "child_specifier"))
            if spec is None:
                continue
            if any(_satisfies(version, spec) for version in versions):
                continue
            parent = normalize_package_name(_get(edge, "parent_name")) or _get(edge, "parent_name")
            findings.append(_finding(
                package=child,
                right=str(parent),
                message=(
                    f"{parent} 要求 {child} {_get(edge, 'child_specifier') or '任意版本'}，"
                    f"解析版本为 {', '.join(versions)}"
                ),
                evidence={
                    "kind": "edge_vs_resolved",
                    "parent": parent,
                    "parent_version": _get(edge, "parent_version"),
                    "specifier": _get(edge, "child_specifier"),
                    "resolved_versions": versions,
                    "source_file": _get(edge, "source_file"),
                },
                confidence=float(_get(edge, "confidence") or 0.9),
            ))

        # 所有边约束能否被同一个解析版本同时满足
        specs = [_get(edge, "child_specifier") for edge in child_edges]
        specs = [spec for spec in specs if spec]
        if len(specs) > 1:
            spec_sets = [_parse_spec(spec) for spec in specs]
            parsed = [spec for spec in spec_sets if spec is not None]
            if parsed and not any(
                all(_satisfies(version, spec) for spec in parsed)
                for version in versions
            ):
                findings.append(_finding(
                    package=child,
                    right="lockfile-constraints",
                    message=(
                        f"{child} 的锁文件入边约束无法由同一个解析版本满足："
                        f"{', '.join(sorted(set(specs)))}"
                    ),
                    evidence={
                        "kind": "edge_unsatisfiable",
                        "constraints": [
                            {
                                "parent": normalize_package_name(_get(edge, "parent_name"))
                                or _get(edge, "parent_name"),
                                "specifier": _get(edge, "child_specifier"),
                                "source_file": _get(edge, "source_file"),
                            }
                            for edge in child_edges
                        ],
                        "resolved_versions": versions,
                    },
                    confidence=0.9,
                ))

    findings.extend(audit_python_version_consistency(python_constraints or []))
    return findings
