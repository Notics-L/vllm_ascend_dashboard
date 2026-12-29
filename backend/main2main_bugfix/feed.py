"""Read an immutable selected-data/updates delivery. Never load code from it."""

import hashlib
import json
import re
from collections import Counter
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from main2main_bugfix.fields import protected_fields

BATCH, ITEM, SNAP = TABLES = ("import_batches", "bugfix_items", "bugfix_snapshots")
IDENTITY = {
    BATCH: ("file_sha256",),
    ITEM: ("business_key",),
    SNAP: ("business_key", "item_id", "batch_id"),
}
LIMIT = 500_000


class InvalidFeed(ValueError):
    pass


def check(condition, reason: str):
    if not condition:
        raise InvalidFeed(reason)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_file(path: Path) -> bytes:
    check(not path.is_symlink() and path.is_file(), "缺失或非法数据文件")
    with path.open("rb") as stream:
        data = stream.read(LIMIT)
    check(len(data) < LIMIT, "单个数据文件超限")
    return data


@dataclass
class Feed:
    # Store only the last published image of each row and its last changed sequence.
    tables: dict[str, dict[int, dict]]
    touched: dict[str, dict[int, int]]
    chain: list[tuple[str, str | None]]


def load(root: Path) -> Feed:
    seed, updates = root / "selected-data", root / "updates"
    for directory in (seed, seed / "records", updates):
        check(directory.is_dir() and not directory.is_symlink(), "数据目录不可用")
    inv = json.loads(read_file(seed / "inventory.json"))
    initial = digest((json.dumps(inv, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
    result = Feed({k: {} for k in TABLES}, {k: {} for k in TABLES}, [(initial, None)])
    tables = result.tables
    schemas: dict[str, set] = {}

    def add(table, row, seq):
        check(table in tables and isinstance(row, dict), "无效数据表")
        key = row["id"]
        check(
            type(key) is int and key > 0 and result.touched[table].get(key) != seq, "源记录 ID 重复"
        )
        check(set(row) == schemas.setdefault(table, set(row)), "字段定义发生变化")
        old = tables[table].get(key)
        if old is not None:
            check(all(row[k] == old[k] for k in IDENTITY[table]), "源记录标识重用")
        if table == ITEM:
            incoming = json.loads(row["manual_fields_json"])
            check(isinstance(incoming, dict), "人工标记格式错误")
            # Full bootstrap and one-by-one replay must protect exactly the same fields.
            if old is not None:
                prior = json.loads(old["manual_fields_json"])
                for field in protected_fields(prior):
                    if field in row and field not in {
                        "id",
                        "business_key",
                        "latest_batch_id",
                        "manual_fields_json",
                    }:
                        row[field] = old[field]
                row["manual_fields_json"] = json.dumps({**incoming, **prior}, ensure_ascii=False)
        if table == BATCH and seq:
            check(not row["stored_path"], "不接收附件")
        # Never persist raw imports, local filesystem paths or free-form extension data.
        for field in ("raw_json", "extra_fields_json", "stored_path"):
            row.pop(field, None)
        tables[table][key] = row
        result.touched[table][key] = seq

    def validate_links():
        check(
            len({r["business_key"] for r in tables[ITEM].values()}) == len(tables[ITEM]), "重复工单"
        )
        check(
            len({r["file_sha256"] for r in tables[BATCH].values()}) == len(tables[BATCH]),
            "重复批次",
        )
        for r in tables[ITEM].values():
            check(r["latest_batch_id"] in tables[BATCH], "工单缺少批次")
        for r in tables[SNAP].values():
            item = tables[ITEM].get(r["item_id"])
            check(
                item
                and item["business_key"] == r["business_key"]
                and r["batch_id"] in tables[BATCH],
                "快照关联错误",
            )

    for part in inv["files"]:
        check(re.fullmatch(r"records/[\w-]+\.jsonl", part["path"]), "基线路径错误")
        data = read_file(seed / part["path"])
        check(len(data) == part["bytes"] and digest(data) == part["sha256"], "基线校验失败")
        lines = data.splitlines()
        check(len(lines) == part["rows"], "基线文件行数错误")
        for line in lines:
            table, row = json.loads(line)
            add(table, row, 0)
    check({t: len(v) for t, v in tables.items()} == inv["counts"], "基线总数错误")
    validate_links()
    packages = sorted(p for p in updates.iterdir() if p.name != ".gitkeep")
    for seq, folder in enumerate(packages, 1):
        check(
            folder.name == f"{seq:08d}" and folder.is_dir() and not folder.is_symlink(),
            "增量序号不连续",
        )
        raw = read_file(folder / "manifest.json")
        meta = json.loads(raw)
        check(
            meta["version"] == 1
            and meta["sequence"] == seq
            and meta["previous"] == result.chain[-1][0],
            "增量链不匹配",
        )
        check(
            {p.name for p in folder.iterdir()} == set(meta["hashes"]) | {"manifest.json"},
            "增量文件清单不匹配",
        )
        counts: Counter[str] = Counter()
        order = -1
        for file, sha in sorted(meta["hashes"].items()):
            check(re.fullmatch(r"\d{5}\.jsonl", file), "增量路径错误")
            data = read_file(folder / file)
            check(digest(data) == sha, "增量摘要错误")
            for line in data.splitlines():
                table, row = json.loads(line)
                check(table in TABLES and TABLES.index(table) >= order, "增量记录顺序错误")
                order = TABLES.index(table)
                add(table, row, seq)
                counts[table] += 1
        check(counts and dict(counts) == meta["counts"], "增量行数错误")
        validate_links()
        result.chain.append((digest(raw), date.fromisoformat(meta["report_day"]).isoformat()))
    return result
