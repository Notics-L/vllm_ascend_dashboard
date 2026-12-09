"""上游测试采集的解析与统计口径测试。"""
from __future__ import annotations

import base64
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from infrastructure.core.config import settings
from upstream_test.collector import (
    DEFAULT_CI_WORKFLOW_FILE,
    UpstreamTestCollector,
    _cached_commit,
    _csv_timestamp,
    _failure_reasons,
    _is_removed,
    _pick_latest_version,
    _pick_latest_weekly,
    _pick_previous_version,
    _shorten,
    _summary,
    build_local_case_status,
    open_issue_paths,
    parse_case_csv,
    parse_issue_csv,
    summarize_local_cases,
)

VLLM_TREE = {
    "sha": "tree-sha-1",
    "tree": [
        {"type": "blob", "path": "tests/test_a.py"},
        {"type": "blob", "path": "tests/v1/test_b.py"},
        {"type": "blob", "path": "tests/v1/utils.py"},
        {"type": "tree", "path": "tests/models"},
        {"type": "blob", "path": "vllm/test_c.py"},
    ],
    "truncated": False,
}

CASE_CSV = """\ufefftest_path,status,关键片段,分析,原因分类,版本,是否已删除
tests/a.py,passed,,,,,
tests/b.py,failed,"E   AssertionError: boom",分析说明,后端未适配,v0.33.0,
tests/c.py,unknown,OSError: gated repo,需要授权,无法执行-权限,v0.33.0,
tests/d.py,skipped,,,,,
tests/e.py,failed,,,,v0.33.0,
"""

ISSUE_CSV = """test_path,issue,影响程度,影响,notes,title
tests/a.py,12942,,,,[Bug][Upstream]: ray related case failed
tests/b.py,,,,"已修复待CI确认",[Bug][Upstream]: no number
"""


def test_parse_case_csv_handles_bom_and_quotes() -> None:
    rows = parse_case_csv(CASE_CSV)

    assert [row["test_path"] for row in rows] == [
        "tests/a.py",
        "tests/b.py",
        "tests/c.py",
        "tests/d.py",
        "tests/e.py",
    ]
    # 带引号且含逗号的片段必须完整保留
    assert rows[1]["snippet"] == "E   AssertionError: boom"
    assert rows[1]["category"] == "后端未适配"
    assert rows[2]["category"] == "无法执行-权限"


def test_summary_counts_each_status() -> None:
    summary = _summary(parse_case_csv(CASE_CSV))

    assert summary == {
        "passed": 1,
        "failed": 2,
        "skipped": 1,
        "unknown": 1,
        "total": 5,
    }


def test_parse_issue_csv_keeps_nullable_number() -> None:
    rows = parse_issue_csv(ISSUE_CSV, "open")

    assert rows[0]["issue_number"] == 12942
    assert rows[0]["state"] == "open"
    # 没有编号但有标题的行也要保留，后续可人工补齐
    assert rows[1]["issue_number"] is None
    assert rows[1]["notes"] == "已修复待CI确认"


def test_parse_case_csv_skips_rows_without_path() -> None:
    rows = parse_case_csv("test_path,status\n,passed\ntests/x.py,failed\n")
    assert [row["test_path"] for row in rows] == ["tests/x.py"]


def test_pick_latest_weekly_uses_timestamp_suffix() -> None:
    names = [
        "upstream_cases_20261109085518.csv",
        "upstream_cases_20261117091228.csv",
        "weekly.csv",
    ]
    assert _pick_latest_weekly(names) == "upstream_cases_20261117091228.csv"


def test_pick_latest_version_compares_numerically() -> None:
    # 字符串排序会把 v0.9.0 排在 v0.33.0 之后，必须按数值比较
    names = ["v0.9.0.csv", "v0.33.0.csv", "v0.32.0.csv", "local.csv"]
    assert _pick_latest_version(names) == "v0.33.0.csv"


def test_pick_helpers_return_none_on_empty_input() -> None:
    assert _pick_latest_weekly([]) is None
    assert _pick_latest_version(["local.csv"]) is None


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("pass", "passed"),
        ("FAIL", "failed"),
        ("error", "failed"),
        ("skip", "skipped"),
        ("", "unknown"),
        ("weird", "unknown"),
    ],
)
def test_status_normalization(raw: str, expected: str) -> None:
    rows = parse_case_csv(f"test_path,status\ntests/x.py,{raw}\n")
    assert rows[0]["status"] == expected


def test_week_window_boundaries_are_comparable() -> None:
    """定时运行的时间戳带时区，窗口起点必须也是 aware datetime。"""
    now = datetime.now(UTC)
    week_start = now - timedelta(days=now.weekday())
    assert week_start.tzinfo is not None


def test_pick_previous_version_returns_next_lower_version() -> None:
    names = ["local.csv", "v0.31.0.csv", "v0.32.0.csv", "v0.33.0.csv"]
    assert _pick_previous_version(names, "v0.33.0.csv") == "v0.32.0.csv"


def test_pick_previous_version_none_when_only_one_version() -> None:
    assert _pick_previous_version(["local.csv", "v0.33.0.csv"], "v0.33.0.csv") is None
    assert _pick_previous_version(["v0.33.0.csv"], None) is None


def test_pick_previous_version_ignores_newer_versions() -> None:
    """只在更旧的版本里找，避免把更高版本当成"上一版本"。"""
    names = ["v0.33.0.csv", "v0.34.0.csv"]
    assert _pick_previous_version(names, "v0.33.0.csv") is None


def test_failure_reasons_groups_and_skips_passed() -> None:
    rows = parse_case_csv(
        "test_path,status,分析,原因分类\n"
        "tests/a.py,failed,,无法执行-后端\n"
        "tests/b.py,failed,,无法执行-后端\n"
        "tests/c.py,unknown,需要授权,\n"
        "tests/d.py,passed,,\n"
        "tests/e.py,skipped,,\n"
    )
    reasons = _failure_reasons(rows)

    # 通过不计入；未通过按分类聚合，分类优先于分析文本
    assert reasons[0] == {"reason": "无法执行-后端", "count": 2}
    assert {"reason": "需要授权", "count": 1} in reasons
    assert {"reason": "未分类", "count": 1} in reasons
    assert sum(item["count"] for item in reasons) == 4


def test_failure_reasons_counts_skipped_with_category() -> None:
    """上游把「无法执行」标成 skipped，这类必须计入，否则低估后端缺口。"""
    rows = parse_case_csv(
        "test_path,status,分析,原因分类\n"
        "tests/a.py,skipped,昇腾镜像无 CUDA,无法执行-后端\n"
        "tests/b.py,skipped,昇腾镜像无 CUDA,无法执行-后端\n"
        "tests/c.py,unknown,,无法执行-后端\n"
        "tests/d.py,failed,,无法执行-后端\n"
        "tests/e.py,passed,,\n"
    )
    assert _failure_reasons(rows) == [{"reason": "无法执行-后端", "count": 4}]


def test_failure_reasons_falls_back_to_uncategorized() -> None:
    rows = parse_case_csv("test_path,status,分析,原因分类\ntests/a.py,failed,,\n")
    assert _failure_reasons(rows) == [{"reason": "未分类", "count": 1}]


def test_failure_reasons_caps_number_of_items() -> None:
    lines = ["test_path,status,分析,原因分类"]
    for index in range(20):
        lines.append(f"tests/case{index}.py,failed,,原因{index}")
    reasons = _failure_reasons(parse_case_csv("\n".join(lines)), limit=5)
    assert len(reasons) == 5


def test_shorten_keeps_short_text_and_truncates_long_text() -> None:
    assert _shorten("短原因") == "短原因"
    long_text = "很长的分析" * 20
    shortened = _shorten(long_text)
    assert shortened.endswith("…")
    assert len(shortened) == 41  # 40 字 + 省略号


def test_shorten_collapses_whitespace() -> None:
    assert _shorten("a\n\n b   c") == "a b c"


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_runs", [False, True])
async def test_collection_authenticates_and_audits_github_api_only(
    monkeypatch, caplog, fail_runs, github_audit_records,
):
    token = "local-audit-test-token"
    monkeypatch.setattr(settings, "GITHUB_TOKEN", token)
    operations = github_audit_records

    def respond(request):
        path = request.url.path
        if request.url.host == "raw.githubusercontent.com":
            assert "Authorization" not in request.headers
            return httpx.Response(200, text=CASE_CSV if path.endswith("v0.33.0.csv") else ISSUE_CSV)
        if "/contents/" in path:
            assert "Authorization" not in request.headers
            return httpx.Response(200, json=[{"type": "file", "name": "v0.33.0.csv"}])
        assert request.headers["Authorization"] == f"Bearer {token}"
        if path.endswith("/workflows"):
            return httpx.Response(200, json={"workflows": [{"id": 5, "path": DEFAULT_CI_WORKFLOW_FILE}]})
        if path.endswith("/runs"):
            if fail_runs:
                raise httpx.ReadTimeout(f"raw transport error with {token}", request=request)
            return httpx.Response(200, json={"workflow_runs": []})
        if path.endswith("/commits/v0.33.0"):
            return httpx.Response(200, json={"sha": "commit-33"})
        assert "/git/trees/commit-33" in path
        return httpx.Response(200, json=VLLM_TREE)

    result = await UpstreamTestCollector(transport=httpx.MockTransport(respond)).collect()

    assert result["upstream_tests"]["available"]
    assert result["upstream_tests"]["commit_sha"] == "commit-33"
    assert result["upstream_tests"]["count"] == 2
    assert result["ci_summary"]["available"] is not fail_runs
    # workflows / runs / commits / trees（总用例数在 CI 信息之后统计）
    assert len(operations) == 4
    assert {record["source"] for record in operations} == {"upstream_test"}
    assert {record["credential_source"] for record in operations} == {"global"}
    assert [record["result"] for record in operations] == [
        "success", "failed" if fail_runs else "success", "success", "success",
    ]
    assert token not in repr(result)
    assert token not in caplog.text


# ---------------------------------------------------------------------------
# 总用例数：ref 解析失败必须显式失败，且同一版本复用缓存里的 commit sha
# ---------------------------------------------------------------------------

def test_cached_commit_only_matches_the_same_version() -> None:
    assert _cached_commit("v0.34.0", {"version": "v0.34.0", "commit_sha": "abc"}) == "abc"
    # 版本一变就不命中，新版本要重新解析
    assert _cached_commit("v0.35.0", {"version": "v0.34.0", "commit_sha": "abc"}) is None
    assert _cached_commit("v0.34.0", {"version": "v0.34.0"}) is None
    assert _cached_commit(None, {"version": "v0.34.0", "commit_sha": "abc"}) is None
    assert _cached_commit("v0.34.0", None) is None


def _tree_response() -> httpx.Response:
    return httpx.Response(200, json=VLLM_TREE)


@pytest.mark.asyncio
async def test_count_upstream_tests_resolves_commit_then_reads_that_tree() -> None:
    paths: list[str] = []

    def respond(request):
        paths.append(request.url.path)
        if request.url.path.endswith("/commits/v0.34.0"):
            return httpx.Response(200, json={"sha": "commit-34"})
        return _tree_response()

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond), base_url="https://api.github.com"
    ) as client:
        result = await UpstreamTestCollector().count_upstream_tests(client, version="v0.34.0")

    assert result["available"] is True
    assert result["count"] == 2
    assert result["commit_sha"] == "commit-34"
    assert result["tree_sha"] == VLLM_TREE["sha"]
    assert result["ref"] == "v0.34.0"
    assert "cache_hit" not in result
    assert any(path.endswith("/commits/v0.34.0") for path in paths)


@pytest.mark.asyncio
async def test_count_upstream_tests_uses_cached_commit_without_resolving() -> None:
    def respond(request):
        assert "/commits/" not in request.url.path, "命中缓存后不应再解析 tag"
        assert request.url.path.endswith("/git/trees/commit-34")
        return _tree_response()

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond), base_url="https://api.github.com"
    ) as client:
        result = await UpstreamTestCollector().count_upstream_tests(
            client, version="v0.34.0", cached_commit_sha="commit-34"
        )

    assert result["available"] is True
    assert result["cache_hit"] is True
    assert result["commit_sha"] == "commit-34"
    assert result["count"] == 2


@pytest.mark.asyncio
async def test_count_upstream_tests_fails_instead_of_falling_back_to_main() -> None:
    paths: list[str] = []

    def respond(request):
        paths.append(request.url.path)
        if "/commits/" in request.url.path:
            return httpx.Response(404, json={"message": "Not Found"})
        return _tree_response()

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond), base_url="https://api.github.com"
    ) as client:
        result = await UpstreamTestCollector().count_upstream_tests(client, version="v0.34.0")

    assert result["available"] is False
    assert "无法解析 v0.34.0" in result["reason"]
    assert result["count"] is None
    # 关键：不能悄悄改去数 main
    assert not any(path.endswith("/git/trees/main") for path in paths)


@pytest.mark.asyncio
async def test_count_upstream_tests_requires_a_version() -> None:
    def respond(request):  # pragma: no cover - 不应被调用
        raise AssertionError("版本缺失时不应发起任何请求")

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond), base_url="https://api.github.com"
    ) as client:
        result = await UpstreamTestCollector().count_upstream_tests(client, version=None)

    assert result["available"] is False
    assert result["reason"] == "未找到上游版本文件，无法确定统计 ref"


@pytest.mark.asyncio
async def test_count_upstream_tests_marks_failure_when_tree_unavailable() -> None:
    def respond(request):
        if "/commits/" in request.url.path:
            return httpx.Response(200, json={"sha": "commit-34"})
        return httpx.Response(500, json={"message": "boom"})

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond), base_url="https://api.github.com"
    ) as client:
        result = await UpstreamTestCollector().count_upstream_tests(client, version="v0.34.0")

    assert result["available"] is False
    assert "tests 目录树" in result["reason"]
    # 解析出来的 sha 仍要保留，便于排查到底是哪棵树读不到
    assert result["commit_sha"] == "commit-34"


def _upstream_transport(calls: list[str], *, resolve_ok: bool = True):
    """collect() 的完整 mock：CSV 走 raw，其余走 API。"""

    def respond(request):
        path = request.url.path
        calls.append(path)
        if request.url.host == "raw.githubusercontent.com":
            return httpx.Response(200, text=ISSUE_CSV)
        if path.endswith("/contents/weekly"):
            return httpx.Response(
                200, json=[{"type": "file", "name": "upstream_cases_20261123082035.csv"}]
            )
        if path.endswith("/contents/local"):
            return httpx.Response(200, json=[{"type": "file", "name": "v0.34.0.csv"}])
        if "/commits/" in path:
            if not resolve_ok:
                return httpx.Response(404, json={"message": "Not Found"})
            return httpx.Response(200, json={"sha": "commit-34"})
        if path.endswith("/workflows"):
            return httpx.Response(
                200, json={"workflows": [{"id": 5, "path": DEFAULT_CI_WORKFLOW_FILE}]}
            )
        if path.endswith("/runs"):
            return httpx.Response(200, json={"workflow_runs": []})
        if "/git/trees/" in path:
            return _tree_response()
        raise AssertionError(f"unexpected path: {path}")

    return respond


@pytest.mark.asyncio
async def test_collection_reuses_cached_commit_for_same_version(github_audit_records) -> None:
    calls: list[str] = []
    collector = UpstreamTestCollector(transport=httpx.MockTransport(_upstream_transport(calls)))

    result = await collector.collect(
        cached_ref={"version": "v0.34.0", "commit_sha": "cached-commit"}
    )

    assert result["upstream_tests"]["available"] is True
    assert result["upstream_tests"]["cache_hit"] is True
    assert result["upstream_tests"]["commit_sha"] == "cached-commit"
    assert not any("/commits/" in path for path in calls), "命中缓存不应再解析 tag"
    assert any(path.endswith("/git/trees/cached-commit") for path in calls)


@pytest.mark.asyncio
async def test_collection_resolves_again_when_version_changes(github_audit_records) -> None:
    calls: list[str] = []
    collector = UpstreamTestCollector(transport=httpx.MockTransport(_upstream_transport(calls)))

    result = await collector.collect(
        cached_ref={"version": "v0.33.0", "commit_sha": "stale-commit"}
    )

    assert result["upstream_tests"]["available"] is True
    assert "cache_hit" not in result["upstream_tests"]
    assert result["upstream_tests"]["commit_sha"] == "commit-34"
    assert any(path.endswith("/commits/v0.34.0") for path in calls)
    assert not any(path.endswith("/git/trees/stale-commit") for path in calls)


@pytest.mark.asyncio
async def test_collection_marks_total_unavailable_without_fallback(github_audit_records) -> None:
    calls: list[str] = []
    collector = UpstreamTestCollector(
        transport=httpx.MockTransport(_upstream_transport(calls, resolve_ok=False))
    )

    result = await collector.collect()

    assert result["upstream_tests"]["available"] is False
    assert "无法解析 v0.34.0" in result["upstream_tests"]["reason"]
    assert any("上游总用例数" in warning for warning in result["warnings"])
    assert not any(path.endswith("/git/trees/main") for path in calls)


# ---------------------------------------------------------------------------
# local/ 全部 CSV 的执行情况汇总（排除「是否已删除=是」）
# ---------------------------------------------------------------------------

def test_is_removed_accepts_common_true_values() -> None:
    assert _is_removed("是")
    assert _is_removed(" YES ")
    assert _is_removed("true")
    assert not _is_removed("否")
    assert not _is_removed("")
    assert not _is_removed(None)


def test_csv_timestamp_parses_beijing_time() -> None:
    ts = _csv_timestamp("upstream_cases_20261201090056.csv")

    assert ts is not None
    assert ts.utcoffset() == timedelta(hours=8)
    assert (ts.year, ts.month, ts.day) == (2026, 12, 1)
    assert _csv_timestamp("weekly.csv") is None


def test_open_issue_paths_only_counts_open_issues() -> None:
    issues = [
        {"test_path": "tests/a.py", "state": "open"},
        {"test_path": "tests/a.py", "state": "resolved"},
        {"test_path": "tests/b.py", "state": "resolved"},
        {"test_path": "tests/c.py", "state": "other"},
        {"test_path": None, "state": "open"},
    ]

    assert open_issue_paths(issues) == {"tests/a.py"}


def test_build_local_case_status_maps_paths_without_removed() -> None:
    files = [
        (
            "v0.34.0.csv",
            [
                {"test_path": "tests/v1/test_a.py", "status": "passed", "category": None, "removed": None},
                {
                    "test_path": "tests/v1/test_b.py",
                    "status": "failed",
                    "category": "无法执行-后端",
                    "removed": "是",
                },
            ],
        )
    ]

    assert build_local_case_status(files) == {
        "tests/v1/test_a.py": {"status": "passed", "category": None, "version": "v0.34.0"}
    }


def test_summarize_local_cases_excludes_removed_rows() -> None:
    files = [
        (
            "v0.34.0.csv",
            [
                {"test_path": "tests/v1/test_a.py", "status": "passed", "removed": None},
                {"test_path": "tests/v1/test_b.py", "status": "failed", "removed": None},
                {"test_path": "tests/models/test_c.py", "status": "skipped", "removed": "是"},
            ],
        ),
        (
            "v0.33.0.csv",
            [
                {"test_path": "tests/entrypoints/test_d.py", "status": "unknown", "removed": "否"},
            ],
        ),
    ]

    result = summarize_local_cases(files, issue_paths={"tests/entrypoints/test_d.py"})

    assert result["totals"] == {
        "total": 3,
        "passed": 1,
        "failed": 1,
        "skipped": 0,
        "unknown": 1,
    }
    assert result["removed_excluded"] == 1
    # 没有原因分类、但已提 issue 的用例归到「已提issue」，剩下的才是「未分类」
    assert result["failure_reasons"] == [
        {"reason": "已提issue", "count": 1},
        {"reason": "未分类", "count": 1},
    ]
    assert {row["version"] for row in result["files"]} == {"v0.34.0", "v0.33.0"}
    # 某目录只剩被排除的行时不应出现在结果里
    assert "models" not in {row["area"] for row in result["areas"]}
    areas = {row["area"]: row for row in result["areas"]}
    assert areas["v1"]["total"] == 2
    assert areas["v1"]["passed"] == 1
    assert areas["entrypoints"]["unknown"] == 1


# ---------------------------------------------------------------------------
# 新格式 weekly CSV：只含未通过用例，通过用例从当次 CI 的 vLLM tag 补齐
# ---------------------------------------------------------------------------

WEEKLY_FAILED_ONLY = """test_path,status,关键片段,分析,原因分类,版本,是否已删除
tests/v1/test_fail.py,failed,,,,,
"""

UPSTREAM_CONFIG_YAML = """e2e-upstream_singlecard:
  - name: tests/v1/test_fail.py
  - name: tests/test_a.py
  - name: tests/v1/test_b.py
e2e-upstream_pr:
  - name: tests/pr_only/test_pr_subset.py
"""


@pytest.mark.asyncio
async def test_collection_fills_passed_cases_from_ci_config(monkeypatch) -> None:
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    config_content = base64.b64encode(UPSTREAM_CONFIG_YAML.encode("utf-8")).decode()

    def respond(request):
        path = request.url.path
        if request.url.host == "raw.githubusercontent.com":
            if path.endswith("upstream_cases_20261206000000.csv"):
                return httpx.Response(200, text=WEEKLY_FAILED_ONLY)
            if path.endswith("v0.34.0.csv"):
                return httpx.Response(200, text=CASE_CSV)
            return httpx.Response(200, text=ISSUE_CSV)
        if path.endswith("/contents/weekly"):
            return httpx.Response(
                200, json=[{"type": "file", "name": "upstream_cases_20261206000000.csv"}]
            )
        if path.endswith("/contents/local"):
            return httpx.Response(200, json=[{"type": "file", "name": "v0.34.0.csv"}])
        if path.endswith("/upstream_config.yaml"):
            return httpx.Response(200, json={"content": config_content, "encoding": "base64"})
        if path.endswith("/workflows"):
            return httpx.Response(
                200, json={"workflows": [{"id": 5, "path": DEFAULT_CI_WORKFLOW_FILE}]}
            )
        if path.endswith("/runs"):
            return httpx.Response(
                200,
                json={
                    "workflow_runs": [
                        {
                            "id": 42,
                            "run_number": 1,
                            "event": "schedule",
                            "status": "completed",
                            "conclusion": "failure",
                            "head_branch": "main",
                            "head_sha": "ascendsha",
                            "created_at": "2026-12-05T16:00:00Z",
                            "updated_at": "2026-12-06T00:00:00Z",
                            "html_url": "https://example/run/42",
                        }
                    ]
                },
            )
        if path.endswith("/commits/v0.34.0"):
            return httpx.Response(200, json={"sha": "commit-34"})
        assert "/git/trees/commit-34" in path
        return httpx.Response(200, json=VLLM_TREE)

    result = await UpstreamTestCollector(transport=httpx.MockTransport(respond)).collect()

    statuses = {row["test_path"]: row["status"] for row in result["weekly_cases"]}
    assert statuses["tests/v1/test_fail.py"] == "failed"
    # 配置里存在、但 CSV 没提到的用例都视为通过
    assert statuses["tests/test_a.py"] == "passed"
    assert statuses["tests/v1/test_b.py"] == "passed"
    # 不在 upstream_config.yaml 里的用例不算 CI 全量
    assert "tests/v1/utils.py" not in statuses
    # PR 套件同样属于「已上线 CI 的用例」，也要计入全量并视为通过
    assert statuses["tests/pr_only/test_pr_subset.py"] == "passed"
    assert result["weekly_summary"]["passed"] == 3
    assert result["weekly_summary"]["failed"] == 1
    assert result["local_case_summary"]["totals"]["total"] > 0
