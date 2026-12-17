"""配套规则导入模板、解析与预览（P0-2 step D）。"""
from __future__ import annotations

import csv
import io
from typing import Any

from openpyxl import load_workbook

from release_management.compat_rule_service import (
    detect_rule_conflicts,
    normalize_rule_payload,
)

TEMPLATE_COLUMNS = [
    "rule_name",
    "left_component",
    "left_constraint",
    "right_component",
    "right_constraint",
    "relation",
    "severity",
    "status",
    "source",
    "source_ref",
    "confidence",
    "effective_from",
    "effective_to",
    "env_python",
    "env_arch",
    "env_os",
    "env_cann",
    "env_device",
    "env_build_variant",
    "notes",
]

ENV_COLUMNS = {
    "env_python": "python",
    "env_arch": "arch",
    "env_os": "os",
    "env_cann": "cann",
    "env_device": "device",
    "env_build_variant": "build_variant",
}
LIST_ENV_KEYS = {"arch", "os", "device", "build_variant"}
REQUIRED_COLUMNS = ("rule_name", "left_component", "right_component", "relation")


def build_template_csv() -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(TEMPLATE_COLUMNS)
    writer.writerow([
        "torch-triton-tested-with",
        "torch",
        "==2.13.0",
        "triton",
        ">=3.2,<3.3",
        "tested_with",
        "warn",
        "draft",
        "manual",
        "https://example.com/support-matrix",
        "1.0",
        "",
        "",
        ">=3.10,<3.12",
        "aarch64",
        "linux",
        "",
        "npu",
        "cpu,npu",
        "示例行，导入前请删除或修改",
    ])
    return ("\ufeff" + buffer.getvalue()).encode("utf-8")


def _decode_csv(content: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gbk"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ValueError("无法识别 CSV 编码，请使用 UTF-8")


def parse_import_file(content: bytes, filename: str) -> list[dict[str, Any]]:
    """解析 CSV / XLSX，返回带 row 号的原始行。"""
    lower = (filename or "").lower()
    if lower.endswith(".xlsx"):
        return _parse_xlsx(content)
    if lower.endswith(".csv") or not lower:
        return _parse_csv(content)
    raise ValueError("仅支持 .csv 或 .xlsx 文件")


def _parse_csv(content: bytes) -> list[dict[str, Any]]:
    reader = csv.DictReader(io.StringIO(_decode_csv(content)))
    rows: list[dict[str, Any]] = []
    for index, raw in enumerate(reader, start=2):
        row = {key: (value or "").strip() if isinstance(value, str) else value
               for key, value in raw.items() if key}
        if not any(row.values()):
            continue
        row["row"] = index
        rows.append(row)
    return rows


def _parse_xlsx(content: bytes) -> list[dict[str, Any]]:
    workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    sheet = workbook.active
    rows_iter = sheet.iter_rows(values_only=True)
    try:
        headers = [str(value).strip() if value is not None else "" for value in next(rows_iter)]
    except StopIteration:
        return []

    rows: list[dict[str, Any]] = []
    for index, values in enumerate(rows_iter, start=2):
        row: dict[str, Any] = {}
        for header, value in zip(headers, values, strict=False):
            if not header:
                continue
            row[header] = str(value).strip() if value is not None else ""
        if not any(row.values()):
            continue
        row["row"] = index
        rows.append(row)
    return rows


def _split_list(value: Any) -> list[str]:
    if value is None:
        return []
    text = str(value).replace("，", ",")
    return [item.strip() for item in text.split(",") if item.strip()]


def row_to_payload(row: dict[str, Any]) -> dict[str, Any]:
    payload = {key: row.get(key) for key in TEMPLATE_COLUMNS if key in row}
    env: dict[str, Any] = {}
    for column, key in ENV_COLUMNS.items():
        value = row.get(column)
        if value in (None, ""):
            continue
        env[key] = _split_list(value) if key in LIST_ENV_KEYS else value
    payload["env_constraints"] = env
    return payload


def build_preview(
    rows: list[dict[str, Any]],
    existing_by_name: dict[str, Any],
    existing_rules: list[Any],
) -> dict[str, Any]:
    """逐行校验并生成预览，不落库。"""
    preview_rows: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for raw in rows:
        payload = row_to_payload(raw)
        normalized = normalize_rule_payload(payload)
        errors = list(normalized["validation_errors"])
        for column in REQUIRED_COLUMNS:
            if not str(raw.get(column) or "").strip():
                errors.append(f"{column}_required")

        rule_name = normalized["rule_name"]
        if rule_name in seen_names:
            errors.append("duplicate_rule_name_in_file")
        seen_names.add(rule_name)

        existing = existing_by_name.get(rule_name)
        conflicts = detect_rule_conflicts(normalized, existing_rules)
        if any(item["type"] == "duplicate" for item in conflicts) and not existing:
            errors.append("duplicate_rule")

        preview_rows.append({
            "row": raw.get("row"),
            **{key: raw.get(key) for key in TEMPLATE_COLUMNS},
            "left_component": normalized["left_component"],
            "right_component": normalized["right_component"],
            "left_constraint": normalized["left_constraint"],
            "right_constraint": normalized["right_constraint"],
            "env_constraints": normalized["env_constraints"],
            "confidence": normalized["confidence"],
            "errors": errors,
            "conflicts": conflicts,
            "exists": bool(existing),
            "existing_id": getattr(existing, "id", None) if existing else None,
            "action": "update" if existing else ("skip" if errors else "create"),
        })

    return {
        "rows": preview_rows,
        "total": len(preview_rows),
        "new_count": sum(1 for row in preview_rows if row["action"] == "create"),
        "existing_count": sum(1 for row in preview_rows if row["exists"]),
        "error_count": sum(1 for row in preview_rows if row["errors"]),
    }
