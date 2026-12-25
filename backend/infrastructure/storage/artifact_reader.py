"""Safe in-memory reader for GitHub Actions artifact zips with nested archive support.

Handles multi-level archives common in vllm-ascend CI/Daily artifacts such as:
    <artifact.zip> -> ascend-logs.tar.gz -> node_0_external_dp_logs.tar.gz -> node-0/rank-0.log

Pure standard library (no DB/network dependencies) with strict bounds on nesting
depth, archive expansion size, entry count, and path traversal safety.
"""

from __future__ import annotations

import gzip
import io
import re
import tarfile
import zipfile
from dataclasses import dataclass
from typing import Any

MAX_ARTIFACT_BYTES = 30 * 1024 * 1024
MAX_NESTED_ARCHIVE_BYTES = 20 * 1024 * 1024
MAX_ARTIFACT_TEXT_BYTES = 8 * 1024 * 1024
MAX_NESTING_DEPTH = 4
MAX_INDEXED_ENTRIES = 2000
MAX_ARTIFACT_ENTRIES = 150
MAX_ARTIFACT_LIST_RETURNED = 50
NESTED_SEP = "!"

ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_TAR_SUFFIXES = (".tar.gz", ".tgz", ".tar")


@dataclass(frozen=True)
class ArtifactFileEntry:
    """One leaf file addressable inside an artifact zip (possibly nested in tar.gz/zip)."""

    path: str
    size_bytes: int
    chain: tuple[tuple[str, str], ...]
    gzipped: bool = False


@dataclass(frozen=True)
class ArtifactIndex:
    """Flattened read-only file index for one GitHub Actions artifact zip."""

    files: tuple[ArtifactFileEntry, ...]
    index_truncated: bool = False


def normalize_match_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (value or "").casefold())


def _clean_member_path(raw: str) -> str | None:
    normalized = raw.replace("\\", "/").strip()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    normalized = normalized.lstrip("/")
    if not normalized:
        return None
    parts = normalized.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return None
    return "/".join(parts)


def _normalize_query_path(raw: str) -> str:
    cleaned = raw.replace("\\", "/").strip()
    if not cleaned:
        return ""
    segments: list[str] = []
    for chunk in cleaned.split(NESTED_SEP):
        part = _clean_member_path(chunk)
        if part is None:
            raise ValueError("Invalid artifact file path")
        segments.append(part)
    return NESTED_SEP.join(segments)


def _is_tar_name(path: str) -> bool:
    lower = path.casefold()
    return lower.endswith(_TAR_SUFFIXES)


def _is_zip_name(path: str) -> bool:
    return path.casefold().endswith(".zip")


def _is_plain_gzip_name(path: str) -> bool:
    lower = path.casefold()
    return lower.endswith(".gz") and not lower.endswith(".tar.gz")


def _read_bounded_stream(handle: io.BufferedIOBase | Any, limit: int) -> tuple[bytes, bool]:
    data = handle.read(limit + 1)
    if len(data) > limit:
        return data[:limit], True
    return data, False


def _index_zip(
    archive_bytes: bytes,
    *,
    prefix: str,
    chain: tuple[tuple[str, str], ...],
    depth: int,
    entries: list[ArtifactFileEntry],
    truncated_flag: list[bool],
) -> None:
    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as zf:
        for info in zf.infolist():
            if len(entries) >= MAX_INDEXED_ENTRIES:
                truncated_flag[0] = True
                return
            if info.is_dir():
                continue
            member_path = _clean_member_path(info.filename)
            if member_path is None:
                continue
            virtual_path = f"{prefix}{member_path}" if prefix else member_path
            next_chain = (*chain, ("zip", info.filename))

            if depth < MAX_NESTING_DEPTH and (_is_tar_name(member_path) or _is_zip_name(member_path)):
                if info.file_size <= MAX_NESTED_ARCHIVE_BYTES:
                    try:
                        with zf.open(info, "r") as handle:
                            child_bytes, too_large = _read_bounded_stream(handle, MAX_NESTED_ARCHIVE_BYTES)
                        if not too_large and _try_index_nested(
                            child_bytes,
                            member_path=member_path,
                            virtual_path=virtual_path,
                            chain=next_chain,
                            depth=depth + 1,
                            entries=entries,
                            truncated_flag=truncated_flag,
                        ):
                            continue
                    except (zipfile.BadZipFile, tarfile.TarError, OSError, EOFError, RuntimeError):
                        pass

            entries.append(
                ArtifactFileEntry(
                    path=virtual_path,
                    size_bytes=int(info.file_size),
                    chain=next_chain,
                    gzipped=_is_plain_gzip_name(member_path),
                )
            )


def _index_tar(
    archive_bytes: bytes,
    *,
    prefix: str,
    chain: tuple[tuple[str, str], ...],
    depth: int,
    entries: list[ArtifactFileEntry],
    truncated_flag: list[bool],
) -> None:
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:*") as tf:
        for member in tf.getmembers():
            if len(entries) >= MAX_INDEXED_ENTRIES:
                truncated_flag[0] = True
                return
            if not member.isfile():
                continue
            member_path = _clean_member_path(member.name)
            if member_path is None:
                continue
            virtual_path = f"{prefix}{member_path}" if prefix else member_path
            next_chain = (*chain, ("tar", member.name))

            if depth < MAX_NESTING_DEPTH and (_is_tar_name(member_path) or _is_zip_name(member_path)):
                if member.size <= MAX_NESTED_ARCHIVE_BYTES:
                    try:
                        extracted = tf.extractfile(member)
                        if extracted is not None:
                            child_bytes, too_large = _read_bounded_stream(
                                extracted, MAX_NESTED_ARCHIVE_BYTES
                            )
                            if not too_large and _try_index_nested(
                                child_bytes,
                                member_path=member_path,
                                virtual_path=virtual_path,
                                chain=next_chain,
                                depth=depth + 1,
                                entries=entries,
                                truncated_flag=truncated_flag,
                            ):
                                continue
                    except (zipfile.BadZipFile, tarfile.TarError, OSError, EOFError, RuntimeError):
                        pass

            entries.append(
                ArtifactFileEntry(
                    path=virtual_path,
                    size_bytes=int(member.size),
                    chain=next_chain,
                    gzipped=_is_plain_gzip_name(member_path),
                )
            )


def _try_index_nested(
    child_bytes: bytes,
    *,
    member_path: str,
    virtual_path: str,
    chain: tuple[tuple[str, str], ...],
    depth: int,
    entries: list[ArtifactFileEntry],
    truncated_flag: list[bool],
) -> bool:
    before = len(entries)
    nested_prefix = f"{virtual_path}{NESTED_SEP}"
    if _is_zip_name(member_path):
        _index_zip(
            child_bytes,
            prefix=nested_prefix,
            chain=chain,
            depth=depth,
            entries=entries,
            truncated_flag=truncated_flag,
        )
    else:
        _index_tar(
            child_bytes,
            prefix=nested_prefix,
            chain=chain,
            depth=depth,
            entries=entries,
            truncated_flag=truncated_flag,
        )
    return len(entries) > before


def build_artifact_index(zip_bytes: bytes) -> ArtifactIndex:
    """Build a bounded flattened index of readable leaf files inside a GitHub artifact zip."""
    entries: list[ArtifactFileEntry] = []
    truncated_flag = [False]
    _index_zip(
        zip_bytes,
        prefix="",
        chain=(),
        depth=0,
        entries=entries,
        truncated_flag=truncated_flag,
    )
    entries.sort(key=lambda item: item.path.casefold())
    return ArtifactIndex(files=tuple(entries), index_truncated=truncated_flag[0])


def _extract_entry_bytes(zip_bytes: bytes, entry: ArtifactFileEntry) -> tuple[bytes, bool]:
    current = zip_bytes
    for idx, (kind, raw_name) in enumerate(entry.chain):
        is_leaf = idx == len(entry.chain) - 1
        byte_limit = MAX_ARTIFACT_TEXT_BYTES if (is_leaf and not entry.gzipped) else MAX_NESTED_ARCHIVE_BYTES
        if kind == "zip":
            with zipfile.ZipFile(io.BytesIO(current)) as zf:
                with zf.open(raw_name, "r") as handle:
                    current, truncated = _read_bounded_stream(handle, byte_limit)
        elif kind == "tar":
            with tarfile.open(fileobj=io.BytesIO(current), mode="r:*") as tf:
                extracted = tf.extractfile(raw_name)
                if extracted is None:
                    raise FileNotFoundError(raw_name)
                current, truncated = _read_bounded_stream(extracted, byte_limit)
        else:
            raise ValueError(f"Unsupported archive step: {kind}")

        if is_leaf:
            if entry.gzipped:
                with gzip.GzipFile(fileobj=io.BytesIO(current)) as gz:
                    decompressed, gz_truncated = _read_bounded_stream(gz, MAX_ARTIFACT_TEXT_BYTES)
                return decompressed, truncated or gz_truncated
            return current, truncated

    return b"", False


def slice_text_lines(
    lines: list[str],
    *,
    query: str = "",
    start_line: int = 1,
    limit: int = 60,
    from_end: bool = False,
    max_line_length: int = 600,
) -> dict[str, Any]:
    total = len(lines)
    needle = (query or "").casefold()
    if from_end and not needle:
        effective_start = max(1, total - limit + 1)
        sliced = [
            {"line": i, "text": lines[i - 1][:max_line_length]}
            for i in range(effective_start, total + 1)
        ]
        return {
            "line_count": total,
            "next_line": None,
            "lines": sliced,
        }

    hits: list[tuple[int, str]] = []
    for idx in range(max(1, start_line), total + 1):
        line = lines[idx - 1]
        if not needle or needle in line.casefold():
            hits.append((idx, line))
            if not from_end and len(hits) > limit:
                break

    if from_end and needle:
        selected = hits[-limit:]
        return {
            "line_count": total,
            "next_line": None,
            "lines": [{"line": i, "text": text[:max_line_length]} for i, text in selected],
        }

    return {
        "line_count": total,
        "next_line": hits[limit][0] if len(hits) > limit else None,
        "lines": [{"line": i, "text": text[:max_line_length]} for i, text in hits[:limit]],
    }


def filter_and_sort_artifacts(
    artifacts: list[dict[str, Any]],
    *,
    case_name: str = "",
    name_filter: str = "",
    max_returned: int = MAX_ARTIFACT_LIST_RETURNED,
) -> dict[str, Any]:
    case_key = normalize_match_key(case_name)
    filter_needle = name_filter.strip().casefold()
    filter_key = normalize_match_key(name_filter)

    def _matches_case(name: str) -> bool:
        if not case_key:
            return False
        return case_key in normalize_match_key(name)

    filtered = []
    for item in artifacts:
        name = str(item.get("name") or "")
        if filter_needle:
            if filter_needle not in name.casefold() and (
                not filter_key or filter_key not in normalize_match_key(name)
            ):
                continue
        filtered.append(
            {
                "id": int(item["id"]),
                "name": name,
                "size_bytes": int(item.get("size_bytes") or item.get("size_in_bytes") or 0),
                "expired": bool(item.get("expired", False)),
                "matches_case": _matches_case(name),
            }
        )

    filtered.sort(
        key=lambda item: (
            0 if item["matches_case"] else 1,
            1 if item["expired"] else 0,
            item["name"].casefold(),
        )
    )
    return {
        "total_artifacts": len(artifacts),
        "matched_count": len(filtered),
        "artifacts": filtered[:max_returned],
        "truncated": len(filtered) > max_returned,
    }


def list_artifact_files(
    index: ArtifactIndex,
    *,
    query: str = "",
    prefix: str = "",
    max_entries: int = MAX_ARTIFACT_ENTRIES,
) -> dict[str, Any]:
    needle = query.strip().casefold()
    prefix_cf = prefix.casefold()
    matched = [
        entry
        for entry in index.files
        if (not prefix_cf or entry.path.casefold().startswith(prefix_cf))
        and (not needle or needle in entry.path.casefold())
    ]
    return {
        "total_files": len(index.files),
        "matched_files": len(matched),
        "files": [
            {"path": entry.path, "size_bytes": entry.size_bytes}
            for entry in matched[:max_entries]
        ],
        "truncated": len(matched) > max_entries or index.index_truncated,
    }


def _resolve_entry(
    index: ArtifactIndex, normalized_path: str
) -> tuple[ArtifactFileEntry | None, list[str], str | None]:
    exact = {entry.path: entry for entry in index.files}
    if normalized_path in exact:
        return exact[normalized_path], [], None

    lower_target = normalized_path.casefold()
    ci_matches = [entry for entry in index.files if entry.path.casefold() == lower_target]
    if len(ci_matches) == 1:
        return ci_matches[0], [], None

    # If the caller supplied a nested archive path directly (e.g. ascend-logs.tar.gz or
    # collected-logs/node0/external-dp/node_0_external_dp_logs.tar.gz), let the caller list it.
    archive_prefix = f"{lower_target}{NESTED_SEP}"
    nested_children = [
        entry
        for entry in index.files
        if entry.path.casefold().startswith(archive_prefix)
        or f"{NESTED_SEP}{archive_prefix}" in entry.path.casefold()
        or f"/{archive_prefix}" in entry.path.casefold()
    ]
    if nested_children:
        common_prefix = nested_children[0].path[
            : nested_children[0].path.casefold().index(archive_prefix) + len(archive_prefix)
        ]
        return None, [], common_prefix

    # Unique suffix match (e.g. "node-0/rank-0.log" or "rank-0.log")
    suffix_matches = [
        entry
        for entry in index.files
        if entry.path.casefold().endswith(f"/{lower_target}")
        or entry.path.casefold().endswith(f"{NESTED_SEP}{lower_target}")
    ]
    if len(suffix_matches) == 1:
        return suffix_matches[0], [], None
    if len(suffix_matches) > 1:
        return None, [entry.path for entry in suffix_matches[:10]], None

    close = [
        entry.path
        for entry in index.files
        if lower_target in entry.path.casefold()
    ][:10]
    return None, close, None


def read_artifact_text_file(
    zip_bytes: bytes,
    index: ArtifactIndex,
    file_path: str,
    *,
    query: str = "",
    start_line: int = 1,
    limit: int = 60,
    from_end: bool = False,
    max_line_length: int = 600,
    max_entries: int = MAX_ARTIFACT_ENTRIES,
) -> dict[str, Any]:
    """List files (when file_path is empty or names a nested archive) or read/search a leaf text file."""
    normalized_path = _normalize_query_path(file_path)
    if not normalized_path:
        return list_artifact_files(index, query=query, max_entries=max_entries)

    entry, suggestions, nested_prefix = _resolve_entry(index, normalized_path)
    if nested_prefix is not None:
        return list_artifact_files(
            index, query=query, prefix=nested_prefix, max_entries=max_entries
        )
    if entry is None:
        return {
            "missing": f"压缩包内未找到文件: {normalized_path}",
            "suggestions": suggestions,
        }

    try:
        raw_bytes, file_truncated = _extract_entry_bytes(zip_bytes, entry)
    except (zipfile.BadZipFile, tarfile.TarError, gzip.BadGzipFile, OSError, EOFError, KeyError) as exc:
        return {"missing": f"无法解压文件 {entry.path}: {type(exc).__name__}"}

    if b"\x00" in raw_bytes[:4096]:
        return {"missing": f"文件 {entry.path} 为二进制文件，无法按文本读取"}

    text = ANSI_ESCAPE_RE.sub("", raw_bytes.decode("utf-8", errors="replace"))
    lines = text.splitlines()
    return {
        "file_path": entry.path,
        "file_truncated": file_truncated,
    } | slice_text_lines(
        lines,
        query=query,
        start_line=start_line,
        limit=limit,
        from_end=from_end,
        max_line_length=max_line_length,
    )
