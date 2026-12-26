"""Unit tests for image build monitor pure helpers."""
from datetime import UTC, datetime

from image_build_monitor.service import (
    _as_utc,
    _normalize_emails,
    _previous_fire_time,
)
from image_build_monitor.analysis_service import (
    ImageBuildAnalysisContext,
    build_analysis_prompt,
    parse_image_build_output,
)


def test_normalize_emails_handles_list_and_string():
    assert _normalize_emails(["a@x.com", " b@x.com "]) == ["a@x.com", "b@x.com"]
    assert _normalize_emails("a@x.com; b@x.com\nc@x.com") == [
        "a@x.com",
        "b@x.com",
        "c@x.com",
    ]
    assert _normalize_emails(None) == []


def test_as_utc_attaches_utc_for_naive_datetime():
    naive = datetime(2026, 1, 1, 8, 0, 0)
    assert _as_utc(naive) == datetime(2026, 1, 1, 8, 0, 0, tzinfo=UTC)
    assert _as_utc(None) is None


def test_previous_fire_time_returns_utc_time_before_now():
    now = datetime(2026, 11, 16, 4, 30, tzinfo=UTC)
    prev = _previous_fire_time("0 2 * * *", "Asia/Shanghai", now)
    assert prev is not None
    assert prev.tzinfo is not None
    # 2026-11-16 02:00 +08:00 == 2026-11-15 18:00 UTC
    assert prev == datetime(2026, 11, 15, 18, 0, tzinfo=UTC)


def test_previous_fire_time_invalid_cron_returns_none():
    assert _previous_fire_time("not-a-cron", "Asia/Shanghai", datetime.now(UTC)) is None
    assert _previous_fire_time("", "Asia/Shanghai", datetime.now(UTC)) is None


def test_parse_image_build_output_accepts_json_code_block():
    raw = """```json
    {
      "headline": "镜像构建缺少字体依赖导致打包失败",
      "root_cause": "Docker 构建阶段 apt 安装 fonts-noto-cjk 失败，日志报 404 Not Found。",
      "category": "dependency",
      "failed_job": "build-image",
      "failed_step": "Build docker image",
      "error_signal": "E: Unable to locate package fonts-noto-cjk",
      "evidence": ["build-image 日志在 Build docker image 步骤报 404"],
      "suggestions": ["在 Dockerfile 中改用可用的 apt 源并重新触发构建"],
      "confidence": "high"
    }
    ```"""
    result, structured = parse_image_build_output(raw)
    assert structured is True
    assert result.headline == "镜像构建缺少字体依赖导致打包失败"
    assert result.category == "dependency"
    assert result.failed_step == "Build docker image"
    assert result.confidence == "high"


def test_parse_image_build_output_falls_back_to_raw_text():
    result, structured = parse_image_build_output(
        "<think>先看日志</think>\n构建日志显示 runner 磁盘空间不足，写入镜像失败。"
    )
    assert structured is False
    assert "磁盘空间不足" in result.root_cause
    assert result.confidence == "low"
    assert result.category == "unclassified"


def test_build_analysis_prompt_contains_context_and_schema():
    prompt = build_analysis_prompt(
        ImageBuildAnalysisContext(
            repository="vllm-project/vllm-ascend",
            run_id=51810851863,
            attempt=1,
            workflow_name="Nightly Image Build",
            branch="releases/v0.34.0",
            head_sha="4722600b",
            previous_success_sha="386fe0a8",
        )
    )
    assert "51810851863" in prompt
    assert "releases/v0.34.0" in prompt
    assert "get_build_run_context" in prompt
    assert "search_build_job_log" in prompt
    assert "root_cause" in prompt
