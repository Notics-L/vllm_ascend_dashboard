"""从构建日志中解析镜像体积。"""
from __future__ import annotations

import re
from collections.abc import Iterable

_UNIT = {
    "b": 1,
    "kb": 1000,
    "mb": 1000**2,
    "gb": 1000**3,
    "kib": 1024,
    "mib": 1024**2,
    "gib": 1024**3,
}

_SIZE_RE = re.compile(
    r"(?:image[\s_-]*size|\bsize\b)\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)\s*(b|kb|mb|gb|kib|mib|gib)\b",
    re.IGNORECASE,
)
_JSON_SIZE_RE = re.compile(r'"Size"\s*:\s*(\d{4,})')
_EXPLICIT_SIZE_RE = re.compile(
    r"image[_-]?size[_-]?bytes\s*=\s*(\d{5,})", re.IGNORECASE
)


def parse_image_size_bytes(logs: str | Iterable[str] | None) -> int | None:
    """扫描日志，返回识别到的最大镜像体积（字节）。无法识别返回 None。"""
    if logs is None:
        return None
    if isinstance(logs, str):
        text = logs
    else:
        text = "\n".join(logs)

    explicit = [
        int(match.group(1)) for match in _EXPLICIT_SIZE_RE.finditer(text)
    ]
    explicit = [value for value in explicit if value >= 1024 * 1024]
    if explicit:
        return max(explicit)

    candidates: list[int] = []
    for match in _JSON_SIZE_RE.finditer(text):
        try:
            candidates.append(int(match.group(1)))
        except ValueError:
            continue
    for match in _SIZE_RE.finditer(text):
        try:
            value = float(match.group(1))
        except ValueError:
            continue
        unit = match.group(2).lower()
        candidates.append(int(value * _UNIT[unit]))

    # 过滤明显不是镜像体积的极小值（如 size: 4 b）
    candidates = [c for c in candidates if c >= 1024 * 1024]
    return max(candidates) if candidates else None
