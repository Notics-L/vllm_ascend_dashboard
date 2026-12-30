"""Per-session scratch space, separate from saved reports and the DSH cache."""
from __future__ import annotations

import logging
import os
import re
import shutil
import stat
import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal

logger = logging.getLogger(__name__)


def _workspace_root(data_root: Path) -> Path:
    return data_root / "ci_failure_analysis" / "workspaces"


@contextmanager
def _lock_directory(path: Path) -> Iterator[None]:
    """Lock the directory inode itself. Process exit releases the lock."""
    import fcntl

    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if not os.path.samestat(os.fstat(fd), path.lstat()):
            raise FileNotFoundError(path)
        yield
    finally:
        os.close(fd)


@contextmanager
def analysis_workspace(data_root: Path, prefix: Literal["analysis-logs-", "ci-dsh-"]) -> Iterator[Path]:
    root = _workspace_root(data_root.resolve())
    if root.resolve() != root:
        raise ValueError("Refusing redirected analysis workspace")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Keep the lease until TemporaryDirectory has finished removing the tree.
    with ExitStack() as locks, TemporaryDirectory(prefix=prefix, dir=root) as name:
        path = Path(name)
        if os.name == "posix":
            locks.enter_context(_lock_directory(path))
        yield path


def _stale_tree(path: Path, cutoff: float, device: int, *, legacy: bool) -> bool:
    """A stale parent alone says nothing about a recently updated child."""
    info = path.lstat()
    if info.st_mtime > cutoff or info.st_dev != device:
        return False
    if stat.S_ISREG(info.st_mode):
        if legacy:
            # The old parent also holds workflow reports. Never delete an
            # unfamiliar file even if the workflow name resembles a temp dir.
            return re.fullmatch(r"[0-9]+\.log|run_[0-9]+_(?:logs\.zip|jobs\.json)", path.name) is not None
        return path.suffix.lower() not in {".md", ".pdf"}
    if not stat.S_ISDIR(info.st_mode) or path.is_mount():
        return False
    return all(_stale_tree(child, cutoff, device, legacy=legacy) for child in path.iterdir())


def remove_abandoned_analysis_workspaces(data_root: Path) -> int:
    """Reap crashed sessions only; never walk arbitrary workflow or cache trees."""
    if os.name != "posix":
        return 0  # No cross-process directory locks. Normal cleanup still runs.
    data_root = data_root.resolve()
    cutoff = time.time() - 24 * 3600
    removed = 0
    for root, pattern, legacy in (
        (_workspace_root(data_root), r"(?:ci-dsh|analysis-logs)-[a-z0-9_]{8}", False),
        (data_root / "failure-analysis", r"analysis-logs-[a-z0-9_]{8}", True),
    ):
        if not root.is_dir() or root.resolve() != root:
            continue
        device = root.stat().st_dev
        for path in root.iterdir():
            if not re.fullmatch(pattern, path.name):
                continue
            try:
                if path.is_symlink() or not path.is_dir() or path.stat().st_mtime > cutoff:
                    continue
                with _lock_directory(path):
                    if _stale_tree(path, cutoff, device, legacy=legacy):
                        shutil.rmtree(path)
                        removed += 1
            except (BlockingIOError, FileNotFoundError):
                continue  # Active session, or the owner already cleaned up.
            except OSError as exc:
                logger.warning("Analysis workspace cleanup failed: %s", type(exc).__name__)
    return removed
