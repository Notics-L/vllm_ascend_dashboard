"""Materialize data blobs only. Never import or execute files from the delivery repo."""

import os
import re
import subprocess
import tempfile
from pathlib import Path

from infrastructure.clients.github_http import delivery_git_environment, fetch_private_delivery
from main2main_bugfix.feed import LIMIT, Feed, check, load

DEFAULT_REPOSITORY = "zhao-stack/main2main-dashboard"
DEFAULT_BRANCH = "codex/dashboard-selected-data-20261215"

_ALLOWED = re.compile(
    r"selected-data/(inventory\.json|records/[\w-]+\.jsonl)"
    r"|updates/(\.gitkeep|\d{8}/(manifest\.json|\d{5}\.jsonl))"
)


def read_tree(cwd: Path, root: Path, revision: str) -> Feed:
    env = delivery_git_environment()

    def git(*args: str, stdin: bytes | None = None) -> bytes:
        return subprocess.run(
            ["git", *args],
            cwd=cwd,
            env=env,
            input=stdin,
            capture_output=True,
            timeout=120,
            check=True,
        ).stdout

    listing = git(
        "ls-tree",
        "-rlz",
        revision,
        "--",
        "selected-data/inventory.json",
        "selected-data/records",
        "updates",
    )
    files = []
    total = 0
    for entry in listing.rstrip(b"\0").split(b"\0"):
        metadata, path = entry.decode().split("\t", 1)
        mode, kind, oid, length = metadata.split()
        check(mode == "100644" and kind == "blob" and _ALLOWED.fullmatch(path), "非法交付文件")
        total += int(length)
        check(int(length) < LIMIT and total <= 256 * 1024 * 1024, "交付内容超限")
        files.append((path, oid, int(length)))
    data = git("cat-file", "--batch", stdin="".join(oid + "\n" for _, oid, _ in files).encode())
    cursor = 0
    (root / "updates").mkdir(parents=True)
    for path, oid, size in files:
        header = f"{oid} blob {size}\n".encode()
        check(data.startswith(header, cursor), "交付对象错误")
        cursor += len(header)
        dest = root / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as stream:
            stream.write(data[cursor : cursor + size])
        cursor += size + 1
    check(cursor == len(data), "交付内容不完整")
    return load(root)


def fetch(database_token_file: str | None = None) -> Feed:
    if os.getenv("BUGFIX_OFFLINE") == "1":
        raise RuntimeError("离线模式仅允许本地目录")
    with tempfile.TemporaryDirectory(prefix="bugfix-") as tmp:
        cwd = Path(tmp) / "input.git"
        cwd.mkdir()
        if database_token_file is not None:
            source = {
                "repository": DEFAULT_REPOSITORY, "branch": DEFAULT_BRANCH,
                "auth_mode": "https", "token_file": database_token_file,
            }
        else:
            source = {
                "repository": os.environ["BUGFIX_REPOSITORY"],
                "branch": os.environ["BUGFIX_BRANCH"],
                "auth_mode": os.getenv("BUGFIX_AUTH_MODE", "ssh"),
                "token_file": os.getenv("BUGFIX_TOKEN_FILE", "/run/bugfix-ssh/token"),
                "key_file": os.getenv("BUGFIX_KEY_FILE", ""),
                "hosts_file": os.getenv("BUGFIX_KNOWN_HOSTS", ""),
            }
        fetch_private_delivery(cwd=str(cwd), **source)
        return read_tree(cwd, Path(tmp) / "data", "FETCH_HEAD")
