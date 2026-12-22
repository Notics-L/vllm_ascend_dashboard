"""上游测试结果采集。

公共 CSV 使用匿名请求。CI 和文件树统计通过受审计的 GitHub 客户端读取。

仓库结构::

    weekly/upstream_cases_<YYYYMMDDHHMMSS>.csv   本周用例快照（每次 CI 覆盖新增一份）
                                                 新格式只含「未通过」用例的分析；
                                                 通过用例由当次 CI 的 upstream_config.yaml
                                                 （已上线 CI 的用例全集）补齐
    local/<version>.csv                          某个 vLLM 版本的本地上游用例结果
    local/local.csv                              v0.32.0 之前历史用例的执行分析（未来启用）
    issue/issue.csv                              未关闭的关联 issue
    issue/issue_resolved.csv                     已关闭的关联 issue
    issue/issue_other.csv                        其他状态（已修复待确认、非问题等）

CSV 列固定为：``test_path,status,关键片段,分析,原因分类,版本,是否已删除``。
"""
from __future__ import annotations

import asyncio
import base64
import csv
import io
import logging
import re
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import httpx
import yaml

from infrastructure.clients.github_http import GitHubAsyncClient
from infrastructure.core.github_credentials import GitHubCredential, global_github_credential

logger = logging.getLogger(__name__)

SOURCE_REPO = "vllm-ascend/upstream-test"
SOURCE_BRANCH = "main"
RAW_BASE = f"https://raw.githubusercontent.com/{SOURCE_REPO}/{SOURCE_BRANCH}"
AUDIT_SOURCE = "upstream_test"

# E2E-upstream workflow（上游用例的 CI 执行入口）
DEFAULT_CI_OWNER = "vllm-project"
DEFAULT_CI_REPO = "vllm-ascend"
DEFAULT_CI_WORKFLOW_FILE = "e2e-upstream.yaml"

# vLLM 主社区仓库：用于统计上游 tests 目录下的用例规模（可迁移率的分母）
UPSTREAM_TEST_OWNER = "vllm-project"
UPSTREAM_TEST_REPO = "vllm"

WEEKLY_PREFIX = "upstream_cases_"
VERSION_RE = re.compile(r"^v\d+(?:\.\d+)*$", re.IGNORECASE)
WEEKLY_TS_RE = re.compile(r"(\d{14})")

# vllm-ascend 仓库里记录「已上线 CI 的用例全集」的配置
UPSTREAM_CI_CONFIG_PATH = ".github/workflows/scripts/upstream_config.yaml"

# 「是否已删除」列可能出现的真值写法
REMOVED_TRUE_VALUES = {"是", "yes", "y", "true", "1"}

STATUS_KEYS = ("passed", "failed", "skipped", "unknown")

# 上游测试情况里失败原因分类最多展示多少类（超出合并为「其他」）
REASON_LIMIT = 12

# 首页失败原因展示的最大字符数：横条下方要能一行扫完，完整分析留在详情页
SUMMARY_CHARS = 40


def _shorten(text: str, limit: int = SUMMARY_CHARS) -> str:
    """截断到 ``limit`` 个字符，超出部分用省略号代替。"""
    cleaned = " ".join(text.split())
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[:limit] + "…"


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _norm_status(value: str | None) -> str:
    raw = (value or "").strip().lower()
    if raw in STATUS_KEYS:
        return raw
    if raw in {"pass", "success"}:
        return "passed"
    if raw in {"fail", "failure", "error"}:
        return "failed"
    if raw in {"skip"}:
        return "skipped"
    return "unknown" if raw else "unknown"


def _summary(rows: list[dict[str, Any]]) -> dict[str, int]:
    counts = dict.fromkeys(STATUS_KEYS, 0)
    for row in rows:
        counts[_norm_status(row.get("status"))] = counts.get(_norm_status(row.get("status")), 0) + 1
    total = len(rows)
    counts["total"] = total
    return counts


def parse_case_csv(text: str) -> list[dict[str, Any]]:
    """解析用例 CSV，兼容 BOM 与空行。"""
    if not text:
        return []
    if text.startswith("\ufeff"):
        text = text.lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(text))
    rows: list[dict[str, Any]] = []
    for raw in reader:
        test_path = (raw.get("test_path") or "").strip()
        if not test_path:
            continue
        rows.append(
            {
                "test_path": test_path,
                "status": _norm_status(raw.get("status")),
                "snippet": (raw.get("关键片段") or "").strip() or None,
                "analysis": (raw.get("分析") or "").strip() or None,
                "category": (raw.get("原因分类") or "").strip() or None,
                "case_version": (raw.get("版本") or "").strip() or None,
                "removed": (raw.get("是否已删除") or "").strip() or None,
            }
        )
    return rows


def parse_issue_csv(text: str, state: str) -> list[dict[str, Any]]:
    """解析 issue CSV。

    ``影响程度`` / ``影响`` 两列目前在上游基本为空，保留原值以便后续填充。
    """
    if not text:
        return []
    if text.startswith("\ufeff"):
        text = text.lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(text))
    rows: list[dict[str, Any]] = []
    for raw in reader:
        number_raw = (raw.get("issue") or "").strip()
        number: int | None = None
        if number_raw.isdigit():
            number = int(number_raw)
        title = (raw.get("title") or "").strip() or None
        test_path = (raw.get("test_path") or "").strip() or None
        if number is None and not title:
            continue
        rows.append(
            {
                "state": state,
                "issue_number": number,
                "issue_title": title,
                "test_path": test_path,
                "impact_level": (raw.get("影响程度") or "").strip() or None,
                "impact": (raw.get("影响") or "").strip() or None,
                "notes": (raw.get("notes") or "").strip() or None,
            }
        )
    return rows


def _is_removed(value: str | None) -> bool:
    """「是否已删除」列是否为真。"""
    return (value or "").strip().lower() in REMOVED_TRUE_VALUES


def _csv_timestamp(filename: str | None) -> datetime | None:
    """从 weekly CSV 文件名里取时间戳（按北京时间理解：CI 在夜里跑、次日上午出文件）。"""
    match = WEEKLY_TS_RE.search(filename or "")
    if not match:
        return None
    try:
        return datetime.strptime(match.group(1), "%Y%m%d%H%M%S").replace(
            tzinfo=timezone(timedelta(hours=8))
        )
    except ValueError:
        return None


def _case_area(path: str) -> str:
    """用例所在二级目录；直接放在 tests/ 下的归到根目录。"""
    parts = path.split("/")
    return parts[1] if len(parts) >= 3 else "tests（根目录）"


def open_issue_paths(issues: list[dict[str, Any]]) -> set[str]:
    """已经提了「未关闭」issue 的用例路径集合（resolved/other 不算）。"""
    return {
        str(row["test_path"])
        for row in issues
        if row.get("test_path") and row.get("state") == "open"
    }


def build_local_case_status(
    files: list[tuple[str, list[dict[str, Any]]]],
) -> dict[str, dict[str, Any]]:
    """把 local/ 全部 CSV 展开成「用例路径 → 最近一次执行情况」。

    用于特性覆盖视察：判断相关用例在上游测试里是否有历史执行记录。同一用例
    只出现在一个文件里；``是否已删除=是`` 的不收录。
    """
    status_map: dict[str, dict[str, Any]] = {}
    for name, rows in files:
        version = name[:-4] if name.lower().endswith(".csv") else name
        for row in rows:
            if _is_removed(row.get("removed")):
                continue
            path = str(row.get("test_path") or "").strip()
            if not path:
                continue
            status_map[path] = {
                "status": row.get("status"),
                "category": row.get("category"),
                "version": version,
            }
    return status_map


def summarize_local_cases(
    files: list[tuple[str, list[dict[str, Any]]]],
    *,
    issue_paths: set[str] | None = None,
) -> dict[str, Any]:
    """汇总 local/ 下所有 CSV 的执行情况。

    口径：同一用例只出现在一个文件里；``是否已删除=是`` 的行不纳入统计，
    但会单独记下被排除的条数，便于页面说明。

    ``issue_paths`` 是已经提过**未关闭** issue 的用例路径集合：未通过用例如果没有
    「原因分类」，但已经关联了未关闭 issue，就归到「已提issue」，剩下的才算「未分类」。
    """
    issue_paths = issue_paths or set()
    status_keys = ("total", "passed", "failed", "skipped", "unknown")
    totals = dict.fromkeys(status_keys, 0)
    areas: dict[str, dict[str, int]] = {}
    file_rows: list[dict[str, Any]] = []
    removed_total = 0
    reason_counts: dict[str, int] = {}

    for name, rows in files:
        counts = dict.fromkeys(status_keys, 0)
        removed = 0
        for row in rows:
            if _is_removed(row.get("removed")):
                removed += 1
                continue
            status = row.get("status") or "unknown"
            if status not in STATUS_KEYS:
                status = "unknown"
            counts["total"] += 1
            counts[status] += 1
            area = _case_area(row["test_path"])
            bucket = areas.setdefault(area, dict.fromkeys(status_keys, 0))
            bucket["total"] += 1
            bucket[status] += 1
            if status != "passed":
                reason = (row.get("category") or "").strip()
                if not reason:
                    reason = "已提issue" if row["test_path"] in issue_paths else "未分类"
                reason_counts[reason] = reason_counts.get(reason, 0) + 1
        removed_total += removed
        if counts["total"] == 0 and removed == 0:
            continue
        version = name[:-4] if name.lower().endswith(".csv") else name
        file_rows.append(
            {"file": name, "version": version, **counts, "removed_excluded": removed}
        )
        for key in status_keys:
            totals[key] += counts[key]

    area_rows = [
        {"area": area, **values}
        for area, values in sorted(
            areas.items(), key=lambda item: (-item[1]["total"], item[0])
        )
    ]
    ordered_reasons = sorted(reason_counts.items(), key=lambda item: (-item[1], item[0]))
    if len(ordered_reasons) > REASON_LIMIT:
        kept = ordered_reasons[: REASON_LIMIT - 1]
        rest = sum(count for _, count in ordered_reasons[REASON_LIMIT - 1 :])
        ordered_reasons = kept + [("其他", rest)]
    failure_reasons = [
        {"reason": reason, "count": count} for reason, count in ordered_reasons
    ]
    return {
        "totals": totals,
        "files": file_rows,
        "areas": area_rows,
        "failure_reasons": failure_reasons,
        "removed_excluded": removed_total,
    }


def _pick_latest_weekly(names: list[str]) -> str | None:
    candidates = [n for n in names if n.startswith(WEEKLY_PREFIX) and n.endswith(".csv")]
    if not candidates:
        return None

    def sort_key(name: str) -> str:
        match = WEEKLY_TS_RE.search(name)
        return match.group(1) if match else ""

    return sorted(candidates, key=sort_key)[-1]


def _pick_latest_version(names: list[str]) -> str | None:
    versions = [n for n in names if n.lower().endswith(".csv") and VERSION_RE.match(n[:-4])]
    if not versions:
        return None

    def sort_key(name: str) -> tuple[int, ...]:
        parts = name[:-4].lstrip("vV").split(".")
        return tuple(int(p) if p.isdigit() else 0 for p in parts)

    return sorted(versions, key=sort_key)[-1]


def _version_sort_key(name: str) -> tuple[int, ...]:
    parts = name[:-4].lstrip("vV").split(".")
    return tuple(int(p) if p.isdigit() else 0 for p in parts)


def _pick_previous_version(names: list[str], latest: str | None) -> str | None:
    """返回版本号小于 ``latest`` 的最近一个版本文件。

    页面需要「相对上一版本」的口径时才用到；上游只保留有限几个版本文件。
    """
    if not latest:
        return None
    versions = [
        n
        for n in names
        if n.lower().endswith(".csv") and VERSION_RE.match(n[:-4]) and n != latest
    ]
    older = [n for n in versions if _version_sort_key(n) < _version_sort_key(latest)]
    if not older:
        return None
    return sorted(older, key=_version_sort_key)[-1]


def _failure_reasons(rows: list[dict[str, Any]], limit: int = 8) -> list[dict[str, Any]]:
    """把「未通过」用例聚合成「原因 + 条数」，供首页直接展示失败原因。

    口径说明：``skipped`` 也要计入。上游把「无法执行」的用例标成 ``skipped``
    而不是 ``failed``（例如「无法执行-后端」58 条全部是 skipped），只看 failed
    会严重低估后端适配缺口。因此只排除真正通过的 ``passed``。

    标签优先用 ``原因分类``（本身是短标签）；缺失时退回 ``分析`` 并截断。
    """
    counts: dict[str, int] = {}
    for row in rows:
        if _norm_status(row.get("status")) == "passed":
            continue
        category = (row.get("category") or "").strip()
        analysis = (row.get("analysis") or "").strip()
        if category:
            label = category
        elif analysis:
            label = _shorten(analysis)
        else:
            label = "未分类"
        counts[label] = counts.get(label, 0) + 1
    ordered = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    return [{"reason": reason, "count": count} for reason, count in ordered[:limit]]


class UpstreamTestUnavailable(RuntimeError):
    """A collection error safe to show in the dashboard."""


def _request_error(exc: Exception) -> str:
    if isinstance(exc, httpx.HTTPStatusError):
        return f"GitHub 返回 HTTP {exc.response.status_code}"
    if isinstance(exc, httpx.TimeoutException):
        return "GitHub 请求超时"
    if isinstance(exc, httpx.RequestError):
        return "GitHub 请求失败"
    return "无法处理 GitHub 数据"


def _cached_commit(version: str | None, cached_ref: dict[str, Any] | None) -> str | None:
    """版本号一致时才复用缓存里的 commit sha。

    缓存只有一份（藏在最近一次成功快照的 ``upstream_tests`` 里）：版本一变
    就对不上，新版本重新解析后自然覆盖旧缓存，不需要额外的失效逻辑。
    """
    if not version or not cached_ref:
        return None
    if cached_ref.get("version") != version:
        return None
    return cached_ref.get("commit_sha") or None


class UpstreamTestCollector:
    """从 upstream-test 仓库抓取并汇总上游测试结果。"""

    def __init__(
        self,
        timeout: float = 60.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._timeout = timeout
        self._transport = transport

    def _client(self, credential: GitHubCredential) -> GitHubAsyncClient:
        return GitHubAsyncClient(
            audit_source=AUDIT_SOURCE,
            credential=credential,
            timeout=self._timeout,
            transport=self._transport,
            headers={"Accept": "application/vnd.github+json"},
            follow_redirects=True,
        )

    async def _get(
        self,
        client: httpx.AsyncClient,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        attempts: int = 5,
    ) -> httpx.Response:
        """带重试的 GET。

        raw.githubusercontent.com 访问不稳定（常见 SSL EOF / 连接重置 / 读超时），
        而每次失败都会让某份 CSV 整份缺失，因此这里重试刻意给得比普通请求多。
        """
        last_exc: Exception | None = None
        for attempt in range(attempts):
            try:
                response = await client.get(url, params=params)
                response.raise_for_status()
                return response
            except httpx.HTTPStatusError:
                raise
            except (httpx.TransportError, httpx.TimeoutException) as exc:
                # TransportError 覆盖 ConnectError/ReadError/RemoteProtocolError，
                # 包括 SSL EOF；TimeoutException 覆盖连接/读/写超时。
                last_exc = exc
                if attempt < attempts - 1:
                    await asyncio.sleep(min(2.0 * (attempt + 1), 8.0))
        raise last_exc if last_exc else RuntimeError("unreachable")

    async def _list_dir(self, client: httpx.AsyncClient, path: str) -> list[str]:
        response = await self._get(
            client, f"/repos/{SOURCE_REPO}/contents/{path}", params={"ref": SOURCE_BRANCH}
        )
        payload = response.json()
        if not isinstance(payload, list):
            return []
        return [item.get("name", "") for item in payload if item.get("type") == "file"]

    async def _read_raw(self, client: httpx.AsyncClient, path: str) -> str:
        response = await self._get(client, f"{RAW_BASE}/{path}")
        return response.text

    async def _resolve_commit(
        self,
        client: httpx.AsyncClient,
        *,
        ref: str,
        owner: str,
        repo: str,
    ) -> str | None:
        """把版本 tag 解析成 commit sha（每个版本只做一次，结果由调用方缓存）。"""
        response = await client.get(f"/repos/{owner}/{repo}/commits/{ref}")
        response.raise_for_status()
        payload = response.json() or {}
        sha = payload.get("sha")
        return str(sha) if sha else None

    async def fetch_test_tree(
        self,
        *,
        commit_sha: str,
        owner: str = UPSTREAM_TEST_OWNER,
        repo: str = UPSTREAM_TEST_REPO,
    ) -> dict[str, Any]:
        """读取某个 commit 的完整文件树（含 blob 大小），用于全量用例全景。

        与 ``count_upstream_tests`` 读的是同一个接口，但这里把整棵树交给调用方
        聚合；因为结果按版本缓存，正常每个版本只会调用一次。
        """
        async with self._client(global_github_credential()) as client:
            response = await client.get(
                f"/repos/{owner}/{repo}/git/trees/{commit_sha}",
                params={"recursive": "1"},
            )
            response.raise_for_status()
            payload = response.json() or {}
            return payload

    async def fetch_weekly_passed_paths(
        self,
        client: httpx.AsyncClient,
        *,
        ci_summary: dict[str, Any],
        weekly_file: str | None,
        ci_owner: str = DEFAULT_CI_OWNER,
        ci_repo: str = DEFAULT_CI_REPO,
    ) -> dict[str, Any]:
        """新格式 weekly CSV 只含未通过用例时，用它来补齐「通过」的用例。

        做法：
        1. 用 CSV 文件名时间戳匹配出对应的那次定时 CI（取该时间点之前最近的一次）；
        2. 读该 CI 提交下 vllm-ascend 仓库的 ``.github/workflows/scripts/upstream_config.yaml``，
           也就是已上线 CI 的用例全集；
        3. CSV 里没有出现的用例都视为通过。

        注意：分母是「已上线 CI 的用例」，不是 vLLM 仓库 tests 下的全量用例。
        """
        runs = [run for run in (ci_summary.get("recent_scheduled") or []) if run.get("id")]
        if not runs:
            return {"available": False, "reason": "未找到本周 CI 的定时运行记录"}

        chosen: dict[str, Any] | None = None
        csv_dt = _csv_timestamp(weekly_file)
        if csv_dt is None:
            chosen = runs[0]
        else:
            eligible = []
            for run in runs:
                created = run.get("created_at")
                try:
                    created_dt = datetime.fromisoformat(str(created).replace("Z", "+00:00"))
                except (TypeError, ValueError):
                    continue
                if created_dt <= csv_dt:
                    eligible.append(run)
            chosen = eligible[0] if eligible else runs[0]

        head_sha = (chosen or {}).get("head_sha")
        if not head_sha:
            return {"available": False, "reason": "本周 CI 运行记录缺少提交 SHA"}

        response = await client.get(
            f"/repos/{ci_owner}/{ci_repo}/contents/{UPSTREAM_CI_CONFIG_PATH}",
            params={"ref": head_sha},
        )
        response.raise_for_status()
        payload = response.json() or {}
        encoded = payload.get("content") or ""
        try:
            config_text = base64.b64decode(encoded).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            return {"available": False, "reason": "无法解码 upstream_config.yaml"}

        try:
            config = yaml.safe_load(config_text) or {}
        except yaml.YAMLError as exc:
            return {"available": False, "reason": f"无法解析 upstream_config.yaml：{exc}"}
        if not isinstance(config, dict):
            return {"available": False, "reason": "upstream_config.yaml 格式不符合预期"}

        paths: set[str] = set()
        for items in config.values():
            if not isinstance(items, list):
                continue
            for item in items:
                name = str((item or {}).get("name") or "").split("::")[0].strip()
                if name:
                    paths.add(name)
        if not paths:
            return {"available": False, "reason": "upstream_config.yaml 里没有用例"}

        return {
            "available": True,
            "run_id": chosen.get("id"),
            "head_sha": head_sha,
            "paths": paths,
        }

    async def count_upstream_tests(
        self,
        client: httpx.AsyncClient,
        *,
        version: str | None,
        cached_commit_sha: str | None = None,
        owner: str = UPSTREAM_TEST_OWNER,
        repo: str = UPSTREAM_TEST_REPO,
    ) -> dict[str, Any]:
        """统计 vLLM 主仓库 ``tests/`` 下的 ``test_*.py`` 文件数量。

        口径：
        - 仓库：``vllm-project/vllm``（vLLM 主社区仓库）
        - 路径：``tests/`` 目录及其所有子目录
        - 文件名：以 ``test_`` 开头、``.py`` 结尾的文件（Git blob 计数，不做任何去重）
        - 版本：按当前分析版本对应的 tag 解析出 commit，再按 commit 取树；
          解析结果由 service 缓存，同一版本后续同步直接命中，不再解析 tag

        拿不到就返回 ``available=False``，**不回退到默认分支**：回退会让
        「v0.34.0 的分母」在 2049 和 main 的 2268 之间来回漂移，比报错更误导人。
        """
        repo_name = f"{owner}/{repo}"
        base: dict[str, Any] = {"repo": repo_name, "version": version, "ref": version}

        if not version:
            return {
                **base,
                "available": False,
                "commit_sha": None,
                "count": None,
                "reason": "未找到上游版本文件，无法确定统计 ref",
            }

        commit_sha = cached_commit_sha
        if commit_sha:
            base["cache_hit"] = True
        else:
            try:
                commit_sha = await self._resolve_commit(client, ref=version, owner=owner, repo=repo)
            except Exception as exc:  # noqa: BLE001 - 解析失败必须显式失败，不做任何顶替
                reason = _request_error(exc)
                logger.warning("Failed to resolve upstream test ref %s: %s", version, reason)
                return {
                    **base,
                    "available": False,
                    "commit_sha": None,
                    "count": None,
                    "reason": f"无法解析 {version} 对应的 commit：{reason}",
                }
            if not commit_sha:
                return {
                    **base,
                    "available": False,
                    "commit_sha": None,
                    "count": None,
                    "reason": f"{version} 未解析出 commit sha",
                }

        try:
            response = await client.get(
                f"/repos/{owner}/{repo}/git/trees/{commit_sha}",
                params={"recursive": "1"},
            )
            response.raise_for_status()
            payload = response.json()
        except Exception as exc:  # noqa: BLE001 - 总用例数是辅助指标，但失败必须可见
            reason = _request_error(exc)
            logger.warning("Failed to read vLLM tree for %s: %s", version, reason)
            return {
                **base,
                "available": False,
                "commit_sha": commit_sha,
                "count": None,
                "reason": f"无法读取 {version} 的 tests 目录树：{reason}",
            }

        tree = payload.get("tree") or []
        count = sum(
            1
            for item in tree
            if item.get("type") == "blob"
            and item.get("path", "").startswith("tests/")
            and item["path"].endswith(".py")
            and item["path"].rsplit("/", 1)[-1].startswith("test_")
        )
        return {
            **base,
            "available": True,
            "commit_sha": commit_sha,
            "tree_sha": payload.get("sha"),
            "count": count,
            "truncated": bool(payload.get("truncated")),
            "rule": "tests/**/test_*.py（Git 树中 blob 文件计数）",
        }

    async def fetch_ci_summary(
        self,
        client: httpx.AsyncClient,
        *,
        owner: str = DEFAULT_CI_OWNER,
        repo: str = DEFAULT_CI_REPO,
        workflow_id_override: int | None = None,
    ) -> dict[str, Any]:
        """读取 E2E-upstream 最近若干天的运行情况。

        未配置 token 时 GitHub API 匿名额度有限，失败不影响主体数据，只返回
        ``available=False``。
        """
        # 仓库 workflow 数量远超一页（40000+ runs），全局 runs 列表里几乎
        # 看不到 E2E-upstream。按 workflow id 查询最稳，id 来自仓库
        # .github/workflows/e2e-upstream.yaml，可用环境变量覆盖。
        workflow_id: int | None = workflow_id_override
        if workflow_id is None:
            try:
                listing = await client.get(
                    f"/repos/{owner}/{repo}/actions/workflows",
                    params={"per_page": 100},
                )
                listing.raise_for_status()
                for item in (listing.json() or {}).get("workflows") or []:
                    if (item.get("path") or "").lower().endswith(DEFAULT_CI_WORKFLOW_FILE):
                        workflow_id = item.get("id")
                        break
            except Exception as exc:  # noqa: BLE001
                reason = _request_error(exc)
                logger.warning("Failed to resolve workflow id: %s", reason)
                return {"available": False, "reason": reason}

        if workflow_id is None:
            return {"available": False, "reason": "未找到 E2E-upstream workflow id"}

        try:
            runs_resp = await client.get(
                f"/repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs",
                params={"per_page": 50},
            )
            runs_resp.raise_for_status()
            runs = (runs_resp.json() or {}).get("workflow_runs") or []
        except Exception as exc:  # noqa: BLE001 - CI 数据是附属信息
            reason = _request_error(exc)
            logger.warning("Failed to list E2E-upstream runs: %s", reason)
            return {"available": False, "reason": reason, "workflow_id": workflow_id}

        workflow_name = "E2E-upstream"
        workflow_path = f".github/workflows/{DEFAULT_CI_WORKFLOW_FILE}"

        # 本周窗口：以本周一 00:00 UTC 为起点。周初窗口内往往还没有定时运行，
        # 此时统计回退到最近 7 天的定时运行，保证"数字"和"列表"口径一致。
        since = _utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
        weekday = since.weekday()
        week_start = since - timedelta(days=weekday)
        rolling_start = since - timedelta(days=7)

        def parse_time(value: str | None) -> datetime | None:
            if not value:
                return None
            try:
                return datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError:
                return None

        def shape(run: dict[str, Any]) -> dict[str, Any]:
            return {
                "id": run.get("id"),
                "run_number": run.get("run_number"),
                "event": run.get("event"),
                "status": run.get("status"),
                "conclusion": run.get("conclusion"),
                "branch": run.get("head_branch"),
                "head_sha": run.get("head_sha"),
                "created_at": run.get("created_at"),
                "updated_at": run.get("updated_at"),
                "html_url": run.get("html_url"),
            }

        all_shaped = [shape(run) for run in runs]
        scheduled_all = [r for r in all_shaped if r.get("event") == "schedule"]
        week_scheduled = [
            r for r in scheduled_all if (parse_time(r.get("created_at")) or week_start) >= week_start
        ]
        rolling_scheduled = [
            r for r in scheduled_all if (parse_time(r.get("created_at")) or rolling_start) >= rolling_start
        ]

        # 统计窗口：优先本周；本周没有定时运行时退到最近 7 天，避免周初页面
        # 显示"0 次运行"而下方又列出上一轮定时运行的矛盾。
        stats_scope = "week"
        stats_start = week_start
        window_runs = week_scheduled
        if not window_runs:
            stats_scope = "last_7_days"
            stats_start = rolling_start
            window_runs = rolling_scheduled
        if not window_runs:
            window_runs = all_shaped

        # 展示哪一次运行：优先本周定时运行，其次最近一次定时运行。
        latest: dict[str, Any] | None = None
        fallback_used = False
        if week_scheduled:
            latest = week_scheduled[0]
        elif scheduled_all:
            latest = scheduled_all[0]
            fallback_used = True
        elif all_shaped:
            latest = all_shaped[0]
            fallback_used = True

        pr_total = sum(
            1
            for r in all_shaped
            if r.get("event") != "schedule"
            and (parse_time(r.get("created_at")) or stats_start) >= stats_start
        )

        succeeded = sum(1 for r in window_runs if r.get("conclusion") == "success")
        failed = sum(1 for r in window_runs if r.get("conclusion") == "failure")
        cancelled = sum(1 for r in window_runs if r.get("conclusion") == "cancelled")

        return {
            "available": True,
            "workflow_id": workflow_id,
            "workflow_name": workflow_name,
            "workflow_path": workflow_path,
            "workflow_url": (
                f"https://github.com/{owner}/{repo}/actions/workflows/{workflow_id}"
            ),
            "repo_url": f"https://github.com/{owner}/{repo}",
            "week_start": week_start.isoformat(),
            "stats_scope": stats_scope,
            "stats_start": stats_start.isoformat(),
            "total": len(window_runs),
            "scheduled_total": len(window_runs),
            "pr_total": pr_total,
            "fallback_used": fallback_used,
            "succeeded": succeeded,
            "failed": failed,
            "cancelled": cancelled,
            "latest": latest,
            "runs": window_runs[:10],
            "recent_scheduled": scheduled_all[:5],
        }

    async def collect(
        self,
        *,
        ci_owner: str = DEFAULT_CI_OWNER,
        ci_repo: str = DEFAULT_CI_REPO,
        ci_workflow_id: int | None = None,
        cached_ref: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """抓取一次完整结果。

        每个数据源独立降级：某份 CSV 或 CI 接口失败时记录 warning，其余数据照常
        入库，避免一次瞬断导致整天的数据缺失。全部数据源都失败才上抛。

        ``cached_ref`` 是上次成功同步留下的 ``{"version": ..., "commit_sha": ...}``：
        版本号一致就直接按 commit 取树，跳过 tag 解析。
        """
        warnings: list[str] = []

        async def safe(coro, label: str, default: Any) -> Any:
            try:
                return await coro
            except Exception as exc:  # noqa: BLE001 - 单源降级
                reason = _request_error(exc)
                logger.warning("Upstream test source %s failed: %s", label, reason)
                warnings.append(f"{label}: {reason}")
                return default

        async with self._client(global_github_credential("")) as client:
            weekly_names = await safe(self._list_dir(client, "weekly"), "weekly 目录", [])
            local_names = await safe(self._list_dir(client, "local"), "local 目录", [])

            weekly_file = _pick_latest_weekly(weekly_names)
            version_file = _pick_latest_version(local_names)
            previous_version_file = _pick_previous_version(local_names, version_file)
            version_name = version_file[:-4] if version_file else None

            weekly_cases: list[dict[str, Any]] = []
            weekly_csv_ok = False
            if weekly_file:
                raw = await safe(
                    self._read_raw(client, f"weekly/{weekly_file}"), weekly_file, None
                )
                if raw is None:
                    # 用例 CSV 抓不到时必须显式告警，否则页面会显示"0 条用例"，
                    # 比报错更容易误导人。
                    warnings.append(f"{weekly_file}: 抓取失败，本周用例数据缺失")
                else:
                    weekly_cases = parse_case_csv(raw)
                    weekly_csv_ok = True

            # local/ 下的 CSV 全部读一遍：除了给「最新版本用例」用，还要汇总
            # 上游用例的历史执行情况（排除「是否已删除=是」）。
            local_files: list[tuple[str, list[dict[str, Any]]]] = []
            version_cases: list[dict[str, Any]] = []
            for name in local_names:
                if not name.lower().endswith(".csv"):
                    continue
                raw = await safe(self._read_raw(client, f"local/{name}"), name, None)
                if raw is None:
                    warnings.append(f"{name}: 抓取失败，本地执行数据缺失")
                    continue
                rows = parse_case_csv(raw)
                local_files.append((name, rows))
                if name == version_file:
                    version_cases = rows

            issues: list[dict[str, Any]] = []
            for path, state in (
                ("issue/issue.csv", "open"),
                ("issue/issue_resolved.csv", "resolved"),
                ("issue/issue_other.csv", "other"),
            ):
                raw = await safe(self._read_raw(client, path), path, None)
                if raw is None:
                    warnings.append(f"{path}: 抓取失败，{state} issue 数据缺失")
                    continue
                issues.extend(parse_issue_csv(raw, state))

        async with self._client(global_github_credential()) as client:
            ci_summary = await safe(
                self.fetch_ci_summary(
                    client,
                    owner=ci_owner,
                    repo=ci_repo,
                    workflow_id_override=ci_workflow_id,
                ),
                "CI 运行信息",
                {"available": False, "reason": "获取失败"},
            )

            upstream_tests = await self.count_upstream_tests(
                client,
                version=version_name,
                cached_commit_sha=_cached_commit(version_name, cached_ref),
            )
            if not upstream_tests.get("available"):
                # 总用例数失败必须显式提示：静默缺失会让页面上的可迁移率
                # 显示 "-"，而顶替成别的 ref 又会让分母悄悄变化。
                warnings.append(f"上游总用例数: {upstream_tests.get('reason')}")

            # 新格式：weekly CSV 只保留未通过用例的分析；通过用例改从当次 CI
            # 使用的 vLLM 发布 tag 里取全集，CSV 没提到的都算通过。
            if (
                weekly_csv_ok
                and weekly_file
                and not any(row.get("status") == "passed" for row in weekly_cases)
            ):
                passed = await safe(
                    self.fetch_weekly_passed_paths(
                        client,
                        ci_summary=ci_summary,
                        weekly_file=weekly_file,
                        ci_owner=ci_owner,
                        ci_repo=ci_repo,
                    ),
                    "本周通过用例",
                    {"available": False, "reason": "获取失败"},
                )
                if passed.get("available"):
                    known = {row["test_path"] for row in weekly_cases}
                    for path in sorted(passed["paths"]):
                        if path in known:
                            continue
                        known.add(path)
                        weekly_cases.append(
                            {
                                "test_path": path,
                                "status": "passed",
                                "snippet": None,
                                "analysis": None,
                                "category": None,
                                "case_version": None,
                                "removed": None,
                            }
                        )
                else:
                    warnings.append(f"本周通过用例: {passed.get('reason')}")

            local_case_summary = summarize_local_cases(
                local_files, issue_paths=open_issue_paths(issues)
            )
            local_case_status = build_local_case_status(local_files)

        if not weekly_cases and not version_cases and not issues:
            raise UpstreamTestUnavailable(
                "上游测试数据全部获取失败" + (f"：{'; '.join(warnings)}" if warnings else "")
            )

        issue_counts = {"open": 0, "resolved": 0, "other": 0}
        for row in issues:
            if row.get("issue_number"):
                row["issue_url"] = (
                    f"https://github.com/{DEFAULT_CI_OWNER}/{DEFAULT_CI_REPO}"
                    f"/issues/{row['issue_number']}"
                )
            issue_counts[row["state"]] = issue_counts.get(row["state"], 0) + 1

        # 「新增 issue」= 与最新版本用例关联（用例路径相同）的未关闭 issue 数。
        # 这正是"这个版本新增用例冒出来的问题"：issue 表里的 test_path 指向的
        # 用例属于最新版本用例集，才算这一版新增用例带来的 issue。
        version_paths = {row["test_path"] for row in version_cases}
        version_open_issue_numbers = {
            row["issue_number"]
            for row in issues
            if row["state"] == "open"
            and row.get("issue_number")
            and (row.get("test_path") or "") in version_paths
        }
        issue_added_count = len(version_open_issue_numbers)

        # 版本用例里的未通过用例，按原因分类聚合成「简单原因」列表，
        # 供首页横条下方直接展示，避免用户为看原因而先点进详情。
        version_failure_reasons = _failure_reasons(version_cases)
        weekly_failure_reasons = _failure_reasons(weekly_cases)

        return {
            "fetched_at": _utcnow(),
            "source_repo": SOURCE_REPO,
            "weekly_file": weekly_file,
            "weekly_cases": weekly_cases,
            "weekly_summary": _summary(weekly_cases),
            "weekly_failure_reasons": weekly_failure_reasons,
            "version_name": version_name,
            "version_file": version_file,
            "previous_version_name": previous_version_file[:-4] if previous_version_file else None,
            "version_cases": version_cases,
            "version_summary": _summary(version_cases),
            "version_failure_reasons": version_failure_reasons,
            "issues": issues,
            "issue_summary": issue_counts,
            "issue_added_count": issue_added_count,
            "upstream_tests": upstream_tests,
            "local_case_summary": local_case_summary,
            "local_case_status": local_case_status,
            "ci_summary": ci_summary,
            "warnings": warnings,
        }
