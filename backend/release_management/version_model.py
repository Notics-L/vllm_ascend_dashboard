"""版本引用模型。

将原始版本文本解析为可比较、可展示、可判定的结构化对象，重点解决
``2.13.0`` 与 ``2.13.0+cpu`` 被归一化抹平的问题。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from packaging.version import InvalidVersion, Version

_WHEEL_ARTIFACT_RE = re.compile(
    r"^v?(\d+(?:\.\d+)*)-(cp\d+|py\d|pp\d+|abi3).*$",
    re.IGNORECASE,
)

_FALLBACK_VERSION_RE = re.compile(
    r"^v?(\d+(?:\.\d+)*)(?:[-_.]?((?:rc|a|b|alpha|beta|post|dev)[0-9]*))?(?:\+([A-Za-z0-9._-]+))?$",
    re.IGNORECASE,
)

_VARIANT_PREFIXES: tuple[tuple[str, str], ...] = (
    ("cpu", "cpu"),
    ("npu", "npu"),
    ("ascend", "npu"),
    ("rocm", "rocm"),
    ("cuda", "cuda"),
    ("gpu", "cuda"),
)


@dataclass(frozen=True)
class VersionRef:
    """结构化版本引用。"""

    raw: str
    public_version: str
    local_version: str | None = None
    variant: str = "unknown"
    pre: str | None = None
    wheel_tags: dict[str, str] = field(default_factory=dict)
    is_pinned: bool = False
    constraint: str | None = None
    parse_ok: bool = True
    parse_note: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "raw_version": self.raw,
            "public_version": self.public_version,
            "local_version": self.local_version,
            "variant": self.variant,
            "pre": self.pre,
            "wheel_tags": self.wheel_tags,
            "is_pinned": self.is_pinned,
            "version_constraint": self.constraint,
            "parse_ok": self.parse_ok,
            "parse_note": self.parse_note,
        }


def detect_variant(local_version: str | None) -> str:
    """根据 local version 判断构建变体。"""
    if not local_version:
        return "unknown"
    lowered = local_version.lower()
    for prefix, variant in _VARIANT_PREFIXES:
        if lowered.startswith(prefix):
            return variant
    # cu121 / cu118 等
    if re.match(r"^cu\d", lowered):
        return "cuda"
    return "other"


def split_artifact_version(raw: str) -> tuple[str, str | None]:
    """将原始版本拆成 (主版本, 制品后缀)，保持与历史行为兼容。"""
    value = (raw or "").strip()
    if not value:
        return "", None
    match = _WHEEL_ARTIFACT_RE.match(value)
    if match:
        return match.group(1), value[len(match.group(1)) + 1:]
    return value, None


def _wheel_tags(suffix: str | None) -> dict[str, str]:
    if not suffix:
        return {}
    normalized = suffix.removesuffix(".whl")
    parts = normalized.split("-")
    tags: dict[str, str] = {}
    if parts:
        tags["python_abi"] = parts[0]
    if len(parts) > 1:
        tags["platform"] = "-".join(parts[1:])
    return tags


def parse_version(
    raw: str,
    *,
    constraint: str | None = None,
    is_pinned: bool | None = None,
) -> VersionRef:
    """解析版本字符串，解析失败时降级保留原始值。"""
    value = (raw or "").strip()
    pinned = is_pinned
    if pinned is None:
        pinned = bool(constraint and constraint.strip().startswith("=="))

    if not value:
        return VersionRef(
            raw="",
            public_version="",
            constraint=constraint,
            is_pinned=False,
            parse_ok=False,
            parse_note="empty",
        )

    # wheel 文件名：1.3.1-cp312-cp312-manylinux...whl
    match = _WHEEL_ARTIFACT_RE.match(value)
    if match:
        public = match.group(1)
        suffix = value[len(public) + 1:]
        return VersionRef(
            raw=value,
            public_version=public,
            local_version=None,
            variant="unknown",
            wheel_tags=_wheel_tags(suffix),
            is_pinned=True if pinned is None else pinned,
            constraint=constraint,
            parse_ok=True,
        )

    cleaned = re.sub(r"^v", "", value, flags=re.IGNORECASE)
    try:
        parsed = Version(cleaned)
        pre = None
        if parsed.pre:
            pre = "".join(str(part) for part in parsed.pre)
        return VersionRef(
            raw=value,
            public_version=parsed.public,
            local_version=parsed.local,
            variant=detect_variant(parsed.local),
            pre=pre,
            is_pinned=bool(pinned),
            constraint=constraint,
            parse_ok=True,
        )
    except InvalidVersion:
        pass

    fallback = _FALLBACK_VERSION_RE.match(cleaned)
    if fallback:
        public = fallback.group(1)
        pre = fallback.group(2)
        local = fallback.group(3)
        return VersionRef(
            raw=value,
            public_version=public,
            local_version=local,
            variant=detect_variant(local),
            pre=pre,
            is_pinned=bool(pinned),
            constraint=constraint,
            parse_ok=False,
            parse_note="fallback",
        )

    return VersionRef(
        raw=value,
        public_version=cleaned,
        local_version=None,
        variant="unknown",
        is_pinned=bool(pinned),
        constraint=constraint,
        parse_ok=False,
        parse_note="unparsed",
    )


def normalize_version(raw: str) -> str:
    """归一化版本号，保留 local 变体段，避免去重时抹平 ``+cpu``。"""
    ref = parse_version(raw)
    if ref.wheel_tags:
        return ref.public_version
    if ref.local_version:
        return f"{ref.public_version}+{ref.local_version}"
    # 预发布版本保留原始书写形式（如 1.0.0-rc1），与历史行为兼容
    main, _ = split_artifact_version(raw)
    return re.sub(r"^v", "", main or (raw or "").strip(), flags=re.IGNORECASE)


def normalize_public_version(raw: str) -> str:
    """仅返回公共版本，用于跨来源的版本族比较。"""
    return parse_version(raw).public_version


def version_key(raw: str) -> tuple[int, ...]:
    """提取数字版本序列，用于范围比较。"""
    return tuple(int(x) for x in re.findall(r"\d+", normalize_version(raw)))
