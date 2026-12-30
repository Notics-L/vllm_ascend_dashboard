import os
import time

import pytest

from infrastructure.storage.analysis_workspaces import (
    analysis_workspace,
    remove_abandoned_analysis_workspaces,
)


def _age(*paths):
    old = time.time() - 25 * 3600
    for path in paths:
        os.utime(path, (old, old))


@pytest.mark.parametrize("prefix", ["ci-dsh-", "analysis-logs-"])
def test_workspace_lifetime_is_scoped_to_each_session(tmp_path, prefix):
    with analysis_workspace(tmp_path, prefix) as first:
        with pytest.raises(RuntimeError), analysis_workspace(tmp_path, prefix) as second:
            (second / "partial.log").touch()
            raise RuntimeError("interrupted")
        assert first.exists() and not second.exists()
    assert not first.exists()


@pytest.mark.skipif(os.name != "posix", reason="requires advisory directory locks")
def test_cleanup_reaps_abandoned_sessions_but_not_active_or_recent_ones(tmp_path):
    with analysis_workspace(tmp_path, "ci-dsh-") as active:
        _age(active)
        expired = active.parent / "ci-dsh-12345678"
        expired.mkdir()
        log = expired / "ci-evidence.jsonl"
        log.touch()
        _age(expired)
        # A fresh child protects a directory whose own timestamp is old.
        assert remove_abandoned_analysis_workspaces(tmp_path) == 0
        _age(log)
        assert remove_abandoned_analysis_workspaces(tmp_path) == 1
        assert active.exists() and not expired.exists()
        assert remove_abandoned_analysis_workspaces(tmp_path) == 0


@pytest.mark.skipif(os.name != "posix", reason="requires advisory directory locks")
def test_cleanup_recognizes_legacy_scratch_but_preserves_reports_and_links(tmp_path):
    root = tmp_path / "failure-analysis"
    expired = root / "analysis-logs-abcd_123"
    (expired / "123").mkdir(parents=True)
    (expired / "123" / "456.log").touch()
    _age(expired, *expired.rglob("*"))
    reports = root / "analysis-logs-abcdefgh"
    reports.mkdir()
    (reports / "report.pdf").touch()
    cache = tmp_path / "ci_failure_analysis" / "harness"
    cache.mkdir(parents=True)
    (cache / "keep").touch()
    link = root / "analysis-logs-12345678"
    link.symlink_to(cache, target_is_directory=True)
    other = root / "Nightly"
    other.mkdir()
    _age(reports, reports / "report.pdf", other, cache, cache / "keep")
    assert remove_abandoned_analysis_workspaces(tmp_path) == 1
    assert not expired.exists()
    assert other.exists() and (reports / "report.pdf").exists()
    assert link.is_symlink() and (cache / "keep").is_file()
