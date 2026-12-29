"""上游测试周报邮件：把最新快照渲染成 HTML 正文。

邮件结构：
1. 总览指标 + 一句话结论（含「需迁移率」口径说明）
2. 风险列表（可选）
3. 本版新增用例情况（含新增 issue 表格）
4. 本周 CI 执行情况
5. 当前全量 issue 情况
6. 历史版本趋势
"""
from __future__ import annotations

import html
from collections.abc import Iterable, Mapping
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

BEIJING = timezone(timedelta(hours=8))

_SECTION_H = (
    "margin:22px 0 10px 0;font-size:15px;color:#111827;"
    "border-left:4px solid #2563eb;padding-left:8px;"
)
_TEXT = "font-size:12px;color:#4b5563;line-height:1.7;"
_MUTED = "font-size:12px;color:#6b7280;line-height:1.6;"
_TH = (
    "padding:8px 10px;background:#f3f4f6;border-bottom:1px solid #e5e7eb;"
    "text-align:left;font-size:12px;color:#374151;white-space:nowrap;"
)
_TD = (
    "padding:7px 10px;border-bottom:1px solid #f0f2f5;"
    "font-size:12px;color:#1f2937;vertical-align:top;"
)
_TD_NUM = _TD + "white-space:nowrap;"
_TABLE = "width:100%;border-collapse:collapse;margin:6px 0 2px 0;"


def _esc(value: Any) -> str:
    return html.escape(str(value)) if value is not None else ""


def _fmt_time(value: Any) -> str:
    """把时间格式化为北京时间；解析失败时原样返回。"""
    if not value:
        return "-"
    if isinstance(value, datetime):
        dt = value
    else:
        try:
            dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return str(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(BEIJING).strftime("%Y-%m-%d %H:%M")


def format_beijing_time(value: Any) -> str:
    """对外暴露的时间格式化（北京时间）。"""
    return _fmt_time(value)


def _pct(numerator: Any, denominator: Any) -> str:
    try:
        den = float(denominator or 0)
        num = float(numerator or 0)
    except (TypeError, ValueError):
        return "-"
    if den <= 0:
        return "-"
    return f"{num / den * 100:.1f}%"


def _summary_cells(summary: Mapping[str, Any]) -> tuple[str, str, str, str, str, str]:
    total = summary.get("total") or 0
    passed = summary.get("passed") or 0
    failed = summary.get("failed") or 0
    skipped = summary.get("skipped") or 0
    unknown = summary.get("unknown") or 0
    return (
        str(total),
        str(passed),
        str(failed),
        str(skipped),
        str(unknown),
        _pct(passed, total),
    )


def _status_table(summary: Mapping[str, Any]) -> str:
    cells = _summary_cells(summary)
    headers = ("用例数", "通过", "失败", "跳过", "未知", "通过率")
    head = "".join(f'<th style="{_TH}">{_esc(h)}</th>' for h in headers)
    body = "".join(f'<td style="{_TD_NUM}">{_esc(c)}</td>' for c in cells)
    return f'<table style="{_TABLE}"><tr>{head}</tr><tr>{body}</tr></table>'


def _table(
    headers: Iterable[str],
    rows: Iterable[Iterable[str]],
    *,
    empty: str = "暂无数据",
    numeric_from: int | None = None,
    widths: Mapping[int, str] | None = None,
) -> str:
    header_list = list(headers)
    widths = widths or {}

    def with_width(style: str, col: int) -> str:
        width = widths.get(col)
        return style + (f"width:{width};" if width else "")

    head = "".join(
        f'<th style="{with_width(_TH, col)}">{_esc(h)}</th>'
        for col, h in enumerate(header_list)
    )
    body_parts: list[str] = []
    for index, row in enumerate(rows):
        tds = []
        for col, cell in enumerate(row):
            base = _TD_NUM if numeric_from is not None and col >= numeric_from else _TD
            tds.append(f'<td style="{with_width(base, col)}">{cell}</td>')
        bg = "#fafafa" if index % 2 else "#ffffff"
        body_parts.append(f'<tr style="background:{bg};">{"".join(tds)}</tr>')
    if not body_parts:
        return (
            f'<table style="{_TABLE}"><tr>{head}</tr>'
            f'<tr><td style="{_TD}" colspan="{len(header_list)}">{_esc(empty)}</td></tr></table>'
        )
    return f'<table style="{_TABLE}"><tr>{head}</tr>{"".join(body_parts)}</table>'


def _section(title: str, body: str, tag: str = "") -> str:
    tag_html = (
        f' <span style="font-size:12px;color:#2563eb;font-weight:400;">{_esc(tag)}</span>'
        if tag
        else ""
    )
    return f'<div><h3 style="{_SECTION_H}">{_esc(title)}{tag_html}</h3>{body}</div>'


def _reason_table(
    reasons: Iterable[Mapping[str, Any]],
    *,
    limit: int = 10,
) -> str:
    items = [r for r in reasons if r.get("reason")]
    rows = [
        [_esc(r.get("reason")), _esc(r.get("count") or 0)]
        for r in items[:limit]
    ]
    table = _table(
        ("原因分类", "数量"),
        rows,
        empty="暂无失败原因",
        numeric_from=1,
        widths={1: "90px"},
    )
    if len(items) > limit:
        table += (
            f'<div style="{_MUTED}margin-top:4px;">'
            f"仅显示前 {limit} 类（共 {len(items)} 类），其余 {len(items) - limit} 类已省略。"
            "</div>"
        )
    return table


def _kpi_grid(items: list[tuple[str, str, str]]) -> str:
    """4 列 KPI 网格：items = [(标题, 值 HTML, 颜色), ...]。"""
    cells: list[str] = []
    for title, value, color in items:
        cells.append(
            '<td style="width:25%;padding:10px 12px;background:#f9fafb;'
            'border:1px solid #e5e7eb;border-radius:10px;vertical-align:top;">'
            f'<div style="font-size:12px;color:#6b7280;">{_esc(title)}</div>'
            f'<div style="font-size:20px;font-weight:700;color:{color};margin-top:4px;'
            f'line-height:1.2;">{value}</div></td>'
        )
    rows: list[str] = []
    for i in range(0, len(cells), 4):
        chunk = cells[i : i + 4]
        while len(chunk) < 4:
            chunk.append('<td style="width:25%;"></td>')
        rows.append(
            '<table role="presentation" style="width:100%;border-collapse:separate;'
            f'border-spacing:8px;"><tr>{"".join(chunk)}</tr></table>'
        )
    return "".join(rows)


def _issue_summary_table(summary: Mapping[str, Any]) -> str:
    opened = int(summary.get("open") or 0)
    resolved = int(summary.get("resolved") or 0)
    other = int(summary.get("other") or 0)
    total = opened + resolved + other
    head = "".join(
        f'<th style="{_TH}">{_esc(h)}</th>' for h in ("未关闭", "已修复", "其他", "合计")
    )
    body = (
        f'<td style="{_TD_NUM}">{opened}</td>'
        f'<td style="{_TD_NUM}">{resolved}</td>'
        f'<td style="{_TD_NUM}">{other}</td>'
        f'<td style="{_TD_NUM}"><b>{total}</b></td>'
    )
    return f'<table style="{_TABLE}"><tr>{head}</tr><tr>{body}</tr></table>'


def _risk_table(risks: Iterable[Mapping[str, Any]]) -> str:
    rows = [
        [
            _esc(str(index)),
            _esc(item.get("risk") or ""),
            _esc(item.get("owner") or ""),
            _esc(item.get("due_date") or ""),
        ]
        for index, item in enumerate(risks, start=1)
    ]
    return _table(("序号", "风险", "责任人", "计划完成时间"), rows)


def _issue_table(issues: Iterable[Mapping[str, Any]]) -> str:
    rows: list[list[str]] = []
    for item in issues:
        number = item.get("issue_number")
        url = item.get("issue_url")
        if number is not None and url:
            number_html = (
                f'<a href="{_esc(url)}" style="color:#2563eb;text-decoration:none;">'
                f"#{_esc(number)}</a>"
            )
        else:
            number_html = f"#{_esc(number)}" if number is not None else "-"
        impact = item.get("impact") or item.get("issue_title") or item.get("notes") or "-"
        rows.append(
            [
                _esc(item.get("impact_level") or "-"),
                number_html,
                _esc(item.get("test_path") or "-"),
                _esc(impact),
            ]
        )
    return _table(("影响程度", "编号", "用例", "影响说明"), rows, empty="本版暂无新增 issue")


def _version_label(version: str | None) -> str:
    if not version:
        return "未知版本"
    if version.lower() == "local":
        return "local（v0.32.0 之前）"
    return version


def _version_trend_table(rows: Iterable[Mapping[str, Any]]) -> str:
    body = []
    for row in rows:
        summary = {
            "total": row.get("total"),
            "passed": row.get("passed"),
            "failed": row.get("failed"),
            "skipped": row.get("skipped"),
            "unknown": row.get("unknown"),
        }
        total, passed, failed, skipped, unknown, rate = _summary_cells(summary)
        body.append(
            [
                _esc(_version_label(str(row.get("version") or ""))),
                total,
                passed,
                failed,
                skipped,
                unknown,
                rate,
            ]
        )
    table = _table(
        ("版本", "用例数", "通过", "失败", "跳过", "未知", "通过率"),
        body,
        empty="暂无历史版本数据",
        numeric_from=1,
    )
    return table


def render_report_email(
    context: Mapping[str, Any],
    risks: Iterable[Mapping[str, Any]] | None = None,
) -> tuple[str, str]:
    """渲染周报邮件，返回 (subject, html)。"""
    risk_items = [dict(item) for item in (risks or [])]

    version = str(context.get("version") or "未知版本")
    previous_version = context.get("previous_version")
    report_date = str(context.get("report_date") or "")
    subject = f"【vLLM Ascend 上游测试周报】{version} · {report_date}"
    if risk_items:
        subject += f"（{len(risk_items)} 项风险）"

    migration = context.get("migration") or {}
    upstream = context.get("upstream") or {}
    weekly = context.get("weekly") or {}
    version_info = context.get("version_info") or {}
    issues = context.get("issues") or {}
    ci = context.get("ci") or {}
    issue_summary = issues.get("summary") or {}
    weekly_summary = weekly.get("summary") or {}
    version_summary = version_info.get("summary") or {}
    ci_latest = ci.get("latest") or {}

    dashboard_link = str(context.get("dashboard_link") or "")
    dashboard_link_text = (
        dashboard_link.split("://", 1)[1] if "://" in dashboard_link else dashboard_link
    )

    version_tag = f"相对 {previous_version}" if previous_version else ""
    upstream_count = upstream.get("count")

    kpis = [
        ("最新分析版本", _esc(version), "#111827"),
        ("上游全量用例", _esc(upstream_count if upstream_count is not None else "-"), "#111827"),
        (
            "本周 CI 用例数",
            _esc(weekly_summary.get("total") or 0),
            "#111827",
        ),
        (
            "本周 CI 通过率",
            _esc(_pct(weekly_summary.get("passed"), weekly_summary.get("total"))),
            "#16a34a",
        ),
        (
            "需迁移率",
            _esc(migration.get("rate_text") or "-"),
            "#2563eb",
        ),
        (
            "本版新增用例",
            _esc(version_summary.get("total") or 0),
            "#111827",
        ),
        (
            "本版新增 issue",
            _esc(issues.get("added_count") if issues.get("added_count") is not None else "-"),
            "#dc2626",
        ),
        ("当前未关闭 issue", _esc(issue_summary.get("open") or 0), "#dc2626"),
    ]

    migration_formula = (
        f"需迁移率 = （本周 CI 执行 {migration.get('weekly', 0)}"
        f" + 本版待迁移上 CI {migration.get('pending', 0)}）"
        f" / 上游全量用例 {migration.get('denominator') if migration.get('denominator') is not None else '-'}"
        f" = {migration.get('rate_text') or '-'}"
    )

    overview_body = (
        '<div style="margin-top:8px;">'
        f'<div style="font-size:13px;color:#111827;background:#eff6ff;border:1px solid #dbeafe;'
        f'border-radius:8px;padding:10px 12px;line-height:1.7;">'
        f'<b>一句话结论：</b>{_esc(context.get("conclusion") or "-")}</div>'
        f'<p style="{_MUTED}margin:8px 0 0 0;">{_esc(migration_formula)}</p>'
        "</div>"
    )

    parts: list[str] = []
    parts.append(overview_body)

    if risk_items:
        parts.append(_section("风险", _risk_table(risk_items)))

    version_body = (
        f'<div style="{_TEXT}">'
        f"最新版本 <b>{_esc(version_info.get('name') or version)}</b>"
        + (f"（相对 {_esc(version_info.get('previous_name'))}）" if version_info.get("previous_name") else "")
        + " 的新增用例执行情况：</div>"
        + _status_table(version_summary)
        + _reason_table(version_info.get("failure_reasons") or [])
        + f'<div style="{_TEXT}margin-top:10px;"><b>新增 issue</b>'
        f"（与最新版本用例关联的未关闭 issue，共 {_esc(issues.get('added_count') if issues.get('added_count') is not None else len(issues.get('version_issues') or []))} 个）：</div>"
        + _issue_table(issues.get("version_issues") or [])
    )
    parts.append(_section("本版新增用例情况", version_body, version_tag))

    ci_run_html = ""
    if ci_latest:
        run_link = ci_latest.get("html_url")
        run_label = f"#{ci_latest.get('run_number') or '-'} {ci.get('workflow_name') or 'E2E-upstream'}"
        linked = (
            f'<a href="{_esc(run_link)}" style="color:#2563eb;text-decoration:none;">{_esc(run_label)}</a>'
            if run_link
            else _esc(run_label)
        )
        ci_run_html = (
            f'<div style="{_TEXT}margin-bottom:6px;">最近一次 CI 运行：'
            f"{linked}（{_esc(ci_latest.get('conclusion') or '运行中')}，"
            f"{_esc(_fmt_time(ci_latest.get('created_at')))}）</div>"
        )
    weekly_body = (
        ci_run_html
        + f'<div style="{_TEXT}">本周 CI 用例执行情况（数据来自 {_esc(weekly.get("file") or "-")}）：</div>'
        + _status_table(weekly_summary)
        + _reason_table(weekly.get("failure_reasons") or [])
        + f'<div style="{_TEXT}margin-top:6px;">本周 CI 失败用例关联的未关闭 issue：'
        f"<b>{_esc(weekly.get('issue_count') or 0)}</b> 个（按 issue 去重）。</div>"
    )
    parts.append(_section("本周 CI 执行情况", weekly_body))

    all_issues_body = _issue_summary_table(issue_summary)
    parts.append(_section("当前全量 issue 情况", all_issues_body))

    trend_body = (
        f'<div style="{_TEXT}">各版本本地 CSV 的上游用例执行情况（已删除用例不纳入统计）：</div>'
        + _version_trend_table(context.get("version_trend") or [])
    )
    parts.append(_section("历史版本趋势", trend_body))

    body = "".join(parts)
    html_content = (
        '<div style="background:#ffffff;padding:0;margin:0;'
        "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',Arial,sans-serif;"
        'color:#1f2937;text-align:left;">'
        '<div style="max-width:920px;margin:0;background:#ffffff;overflow:hidden;">'
        '<div style="background:#1d4ed8;color:#ffffff;padding:20px 24px;">'
        f'<div style="font-size:22px;font-weight:700;color:#ffffff;">vLLM 上游用例昇腾执行情况 · {_esc(version)}</div>'
        '<div style="font-size:12px;color:#ffffff;opacity:.8;margin-top:6px;">本邮件由 vLLM Ascend Dashboard 上游测试模块自动生成，请勿直接回复。</div>'
        '<table role="presentation" style="width:100%;border-collapse:collapse;margin-top:6px;"><tr>'
        f'<td style="padding:0;font-size:12px;color:#ffffff;opacity:.85;">数据时间 {_esc(context.get("fetched_at_text") or "-")}'
        f' · 数据来源 {_esc(context.get("source_repo") or "vllm-ascend/upstream-test")}</td>'
        + (
            '<td style="padding:0;font-size:12px;color:#ffffff;opacity:.95;text-align:right;white-space:nowrap;">'
            f'详情见 <a href="{_esc(dashboard_link)}" style="color:#ffffff;text-decoration:underline;">'
            f"{_esc(dashboard_link_text)}</a></td>"
            if dashboard_link
            else ""
        )
        + "</tr></table>"
        "</div>"
        f'<div style="padding:20px 24px;">'
        f'{_kpi_grid(kpis)}'
        f"{body}"
        "</div></div></div>"
    )
    return subject, html_content
