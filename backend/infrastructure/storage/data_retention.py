"""Bounded retention for dated artifacts stored under ``DATA_DIR``."""
from __future__ import annotations

import logging
import shutil
import time
from datetime import date, timedelta
from pathlib import Path

logger = logging.getLogger(__name__)


def _dated_directories(root: Path) -> list[tuple[date, Path]]:
    if not root.exists():
        return []
    dated: list[tuple[date, Path]] = []
    for child in root.iterdir():
        if not child.is_dir() or child.is_symlink():
            continue
        try:
            dated.append((date.fromisoformat(child.name), child))
        except ValueError:
            continue
    return sorted(dated)


def remove_expired_coverage(root: Path) -> list[Path]:
    """Expire abandoned coverage downloads after 24h, even on the newest date."""
    if root.is_symlink():
        return []
    cutoff = time.time() - 86400
    removed: list[Path] = []
    for _, directory in _dated_directories(root):
        for path in directory.rglob("coverage*.tar"):
            try:
                if path.name != "coverage.tar" and not path.name.startswith("coverage_"):
                    continue
                if not path.is_symlink() and path.is_file() and path.stat().st_mtime <= cutoff:
                    path.unlink()
                    removed.append(path)
            except FileNotFoundError:
                continue
            except OSError as exc:
                logger.warning("Could not remove expired coverage file %s: %s", path, exc)
    return removed


def remove_older_than_days(root: Path, *, retention_days: int, today: date | None = None) -> list[Path]:
    """Keep calendar-date folders for the most recent ``retention_days`` days."""
    if retention_days < 1:
        raise ValueError("retention_days must be at least 1")
    cutoff = (today or date.today()) - timedelta(days=retention_days - 1)
    return _remove([path for day, path in _dated_directories(root) if day < cutoff])


def _remove(paths: list[Path]) -> list[Path]:
    removed: list[Path] = []
    for path in paths:
        try:
            shutil.rmtree(path)
            removed.append(path)
        except FileNotFoundError:
            continue
        except OSError as exc:
            logger.warning("Unable to remove expired artifact directory %s: %s", path, exc)
    return removed
