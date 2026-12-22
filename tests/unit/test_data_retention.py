import os
import time
from datetime import date

from infrastructure.storage.data_retention import (
    remove_expired_coverage,
    remove_older_than_days,
)


def _date_dir(root, name: str):
    path = root / name
    path.mkdir()
    (path / "artifact.txt").write_text(name, encoding="utf-8")
    return path


def test_coverage_retention_uses_file_age_even_in_only_remaining_date(tmp_path):
    latest = _date_dir(tmp_path, "2026-10-22")
    nested = latest / "updates" / "version"
    nested.mkdir(parents=True)
    stale = [nested / "coverage.tar", nested / "coverage_partial.tar"]
    unrelated = _date_dir(tmp_path, "misc") / "coverage.tar"
    old = time.time() - 86401
    for path in [*stale, unrelated, latest / "artifact.txt"]:
        path.touch()
        os.utime(path, (old, old))
    fresh = nested / "coverage_download.tar"
    fresh.touch()

    assert set(remove_expired_coverage(tmp_path)) == set(stale)
    assert fresh.exists() and unrelated.exists() and (latest / "artifact.txt").exists()
    assert remove_expired_coverage(tmp_path) == []


def test_claude_log_retention_keeps_last_seven_calendar_dates(tmp_path):
    expired = _date_dir(tmp_path, "2026-10-15")
    boundary = _date_dir(tmp_path, "2026-10-16")
    current = _date_dir(tmp_path, "2026-10-22")

    removed = remove_older_than_days(tmp_path, retention_days=7, today=date(2026, 10, 22))

    assert removed == [expired]
    assert boundary.exists()
    assert current.exists()
