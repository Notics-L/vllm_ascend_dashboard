"""贡献者报告 PDF 导出。

使用 ReportLab + 内置中文 CID 字体生成 PDF，避免服务器缺少 CJK 字体时
出现中文全部丢失、排版错乱的问题。
"""
from __future__ import annotations

import logging
from datetime import datetime
from io import BytesIO
from typing import Any
from xml.sax.saxutils import escape

from contributor_board.constants import QUADRANT_LABELS

logger = logging.getLogger(__name__)

TOP_N_DIMENSIONS_SHOW = [
    ("commit_count", "提交数"),
    ("code_files", "代码文件"),
    ("doc_files", "文档文件"),
    ("pr_merged", "PR 合并"),
    ("pr_total", "PR 总量"),
    ("active_days_90", "活跃天数(90d)"),
    ("span_days", "贡献持续期"),
    ("review_count", "检视数"),
    ("approval_count", "审批数"),
]

_FONT_NAME = "STSong-Light"
_font_registered = False

_FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "C:/Windows/Fonts/msyh.ttc",
]


def _ensure_font() -> str:
    global _FONT_NAME, _font_registered
    if not _font_registered:
        import os

        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.cidfonts import UnicodeCIDFont
        from reportlab.pdfbase.ttfonts import TTFont

        for path in _FONT_CANDIDATES:
            if not os.path.exists(path):
                continue
            try:
                pdfmetrics.registerFont(TTFont("ReportCJK", path, subfontIndex=0))
                _FONT_NAME = "ReportCJK"
                break
            except Exception:  # noqa: BLE001
                continue
        else:
            pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
            _FONT_NAME = "STSong-Light"
        _font_registered = True
    return _FONT_NAME


def _styles():
    from reportlab.lib.styles import ParagraphStyle

    font = _ensure_font()
    base = ParagraphStyle(
        "base", fontName=font, fontSize=9.5, leading=15, textColor="#333333",
    )
    return {
        "title": ParagraphStyle("title", fontName=font, fontSize=22, leading=30, alignment=1, textColor="#1a1a2e"),
        "subtitle": ParagraphStyle("subtitle", fontName=font, fontSize=12, leading=20, alignment=1, textColor="#666666"),
        "h2": ParagraphStyle("h2", parent=base, fontSize=14, leading=21, textColor="#722ed1", spaceBefore=12, spaceAfter=6),
        "h3": ParagraphStyle("h3", parent=base, fontSize=11, leading=17, textColor="#333333", spaceBefore=8, spaceAfter=4),
        "body": base,
        "small": ParagraphStyle("small", parent=base, fontSize=8, leading=12, textColor="#666666"),
        "cell": ParagraphStyle("cell", parent=base, fontSize=7.2, leading=10),
        "cell_center": ParagraphStyle("cell_center", parent=base, fontSize=7.2, leading=10, alignment=1),
        "eval": ParagraphStyle("eval", parent=base, fontSize=9, leading=14, textColor="#444444"),
    }


def _p(text: Any, style) -> Any:
    from reportlab.platypus import Paragraph

    if text is None:
        text = ""
    value = escape(str(text)).replace("\r\n", "\n").replace("\r", "\n").replace("\n", "<br/>")
    return Paragraph(value, style)


def _table(data: list[list[Any]], col_widths: list[float] | None = None, header_bg: str = "#722ed1") -> Any:
    from reportlab.lib import colors
    from reportlab.platypus import Table

    table = Table(data, colWidths=col_widths, repeatRows=1)
    table.setStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor(header_bg)),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#e0e0e0")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#faf9fd")]),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ])
    return table


def _risk_label(risk: str | None) -> str:
    if not risk:
        return "N/A"
    return {"low": "低", "medium": "中", "high": "高"}.get(risk, risk)


def _pdf_from_story(story: list[Any]) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.platypus import SimpleDocTemplate

    buffer = BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=16 * 2.54,
        rightMargin=16 * 2.54,
        topMargin=14 * 2.54,
        bottomMargin=14 * 2.54,
        title="vLLM Ascend 贡献者分析报告",
    )
    doc.build(story)
    return buffer.getvalue()


async def export_comprehensive_pdf(
    db: Any,
    top_n_list: list[dict[str, Any]],
    period_desc: str,
    statistics: dict[str, Any],
    ai_evaluations: dict[str, str] | None = None,
    recommendations: list[str] | None = None,
    risk_level: str | None = None,
    confidence_overall: float | None = None,
    repo_name: str | None = None,
) -> tuple[bytes, str]:
    """生成综合 PDF 报告（含统计、象限、Top N、逐人评价和决策建议）。"""
    from reportlab.lib.units import mm
    from reportlab.platypus import PageBreak, Spacer

    styles = _styles()
    quadrant_dist = statistics.get("quadrant_distribution", {})
    dim_averages = statistics.get("dimension_averages", {})
    generated_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    story: list[Any] = []
    story.append(Spacer(1, 55 * mm))
    story.append(_p("vLLM Ascend 贡献者综合分析报告", styles["title"]))
    story.append(Spacer(1, 6 * mm))
    story.append(_p(f"仓库：{repo_name or '全部'}", styles["subtitle"]))
    story.append(_p(f"时间范围：{period_desc}", styles["subtitle"]))
    story.append(_p(f"生成时间：{generated_at}", styles["subtitle"]))
    if risk_level or confidence_overall is not None:
        extra = f"风险等级：{_risk_label(risk_level)}"
        if confidence_overall is not None:
            extra += f"    置信度：{round(confidence_overall * 100)}%"
        story.append(Spacer(1, 4 * mm))
        story.append(_p(extra, styles["subtitle"]))
    story.append(PageBreak())

    story.append(_p("统计摘要", styles["h2"]))
    stats_data = [
        [_p("贡献者总数", styles["cell_center"]), _p("平均分", styles["cell_center"]),
         _p("最高分", styles["cell_center"]), _p("最低分", styles["cell_center"])],
        [_p(statistics.get("total_contributors", len(top_n_list)), styles["cell_center"]),
         _p(f"{float(statistics.get('score_avg', 0) or 0):.1f}", styles["cell_center"]),
         _p(f"{float(statistics.get('score_max', 0) or 0):.1f}", styles["cell_center"]),
         _p(f"{float(statistics.get('score_min', 0) or 0):.1f}", styles["cell_center"])],
    ]
    story.append(_table(stats_data))

    if dim_averages:
        story.append(_p("核心指标平均值", styles["h3"]))
        dim_rows = [[_p(label, styles["cell_center"]) for _, label in TOP_N_DIMENSIONS_SHOW]]
        values = []
        for key, _label in TOP_N_DIMENSIONS_SHOW:
            value = dim_averages.get(key, 0)
            values.append(_p(f"{value:.1f}" if isinstance(value, (int, float)) else value, styles["cell_center"]))
        dim_rows.append(values)
        story.append(_table(dim_rows))

    story.append(_p("四象限分布", styles["h2"]))
    total_q = sum(quadrant_dist.values()) or 1
    quad_rows = [[_p("象限", styles["cell_center"]), _p("人数", styles["cell_center"]), _p("占比", styles["cell_center"])]]
    for key in ["INCENTIVE", "ENCOURAGE", "IMPROVE", "REPLACE"]:
        count = quadrant_dist.get(key, 0)
        quad_rows.append([
            _p(QUADRANT_LABELS.get(key, key), styles["cell_center"]),
            _p(count, styles["cell_center"]),
            _p(f"{count / total_q * 100:.1f}%", styles["cell_center"]),
        ])
    story.append(_table(quad_rows))
    story.append(PageBreak())

    story.append(_p(f"Top {len(top_n_list)} 贡献者明细", styles["h2"]))
    headers = ["排名", "用户", "分数", "角色", "象限", "提交", "代码文件", "PR(合/总)", "活跃(90d)", "持续期", "检视"]
    rows = [[_p(h, styles["cell_center"]) for h in headers]]
    for index, person in enumerate(top_n_list, start=1):
        rows.append([
            _p(index, styles["cell_center"]),
            _p(person.get("login", ""), styles["cell"]),
            _p(f"{float(person.get('score', 0) or 0):.1f}", styles["cell_center"]),
            _p(person.get("role") or "developer", styles["cell_center"]),
            _p(QUADRANT_LABELS.get(person.get("tier"), "未知"), styles["cell_center"]),
            _p(person.get("commit_count", 0), styles["cell_center"]),
            _p(person.get("code_files", 0), styles["cell_center"]),
            _p(f"{person.get('pr_merged', 0)}/{person.get('pr_total', 0)}", styles["cell_center"]),
            _p(person.get("active_days_90", 0), styles["cell_center"]),
            _p(person.get("span_days", 0), styles["cell_center"]),
            _p(person.get("review_count", 0), styles["cell_center"]),
        ])
    story.append(_table(rows, col_widths=[10 * mm, 24 * mm, 13 * mm, 15 * mm, 14 * mm, 11 * mm, 14 * mm, 17 * mm, 15 * mm, 13 * mm, 11 * mm]))

    story.append(_p("AI 逐人客观评价", styles["h2"]))
    if ai_evaluations:
        for index, person in enumerate(top_n_list, start=1):
            evaluation = ai_evaluations.get(person.get("login", ""))
            if not evaluation:
                continue
            story.append(_p(f"{index}. {person.get('login', '')}（{float(person.get('score', 0) or 0):.1f} 分）", styles["h3"]))
            story.append(_p(evaluation, styles["eval"]))
            story.append(Spacer(1, 2 * mm))
    else:
        story.append(_p("（未启用 AI 评价）", styles["small"]))

    story.append(PageBreak())
    story.append(_p("决策建议", styles["h2"]))
    if recommendations:
        for index, rec in enumerate(recommendations, start=1):
            story.append(_p(f"{index}. {rec}", styles["body"]))
            story.append(Spacer(1, 1.5 * mm))
    else:
        story.append(_p("（暂无决策建议）", styles["small"]))

    story.append(Spacer(1, 8 * mm))
    story.append(_p("本报告由 vLLM Ascend Dashboard 自动生成 | 数据来源：GitHub API", styles["small"]))

    pdf_bytes = _pdf_from_story(story)
    filename = f"comprehensive_report_{datetime.now().strftime('%Y%m%d_%H%M%S')}.pdf"
    return pdf_bytes, filename


async def export_report_pdf(report: Any) -> tuple[bytes, str]:
    """将数据库中已生成的 AI 综合报告导出为 PDF。"""
    from reportlab.lib.units import mm
    from reportlab.platypus import PageBreak, Spacer

    styles = _styles()
    structured = getattr(report, "structured_analysis", None) or {}
    top_contributors = structured.get("top_contributors") or []
    risk_level = structured.get("risk_level")
    recommendations = getattr(report, "recommendations", None) or []

    story: list[Any] = [_p(report.report_name, styles["title"]), Spacer(1, 4 * mm)]
    period = "全量"
    if report.period_start and report.period_end:
        period = f"{report.period_start} ~ {report.period_end}"
    generated_at = report.generated_at.strftime("%Y-%m-%d %H:%M:%S") if report.generated_at else "N/A"
    story.append(_p(f"报告类型：{report.report_type or 'adhoc'}    模型：{report.llm_model or 'N/A'}", styles["subtitle"]))
    story.append(_p(f"时间范围：{period}    生成时间：{generated_at}", styles["subtitle"]))
    story.append(_p(f"操作人：{report.generated_by or 'N/A'}    风险等级：{_risk_label(risk_level)}    置信度：{round((report.confidence_overall or 0) * 100)}%", styles["subtitle"]))
    story.append(Spacer(1, 6 * mm))

    if report.executive_summary:
        story.append(_p("Executive Summary", styles["h2"]))
        story.append(_p(report.executive_summary, styles["body"]))
        story.append(Spacer(1, 3 * mm))

    dimension_titles = [
        ("team_health", "团队健康度"),
        ("core_contributors", "核心贡献者"),
        ("new_contributors", "新晋贡献者"),
        ("improvement_areas", "改进方向"),
    ]
    for key, title in dimension_titles:
        dimension = structured.get(key) or {}
        content = dimension.get("content") if isinstance(dimension, dict) else None
        if not content:
            continue
        story.append(_p(title, styles["h2"]))
        metrics = dimension.get("metrics") if isinstance(dimension, dict) else None
        if metrics:
            metric_rows = [[_p(k, styles["cell"]), _p(v, styles["cell"])] for k, v in metrics.items()]
            story.append(_table(metric_rows))
        story.append(_p(content, styles["body"]))
        story.append(Spacer(1, 2 * mm))

    if top_contributors:
        story.append(PageBreak())
        story.append(_p(f"Top {len(top_contributors)} 贡献者明细", styles["h2"]))
        headers = ["排名", "用户", "分数", "象限", "评价"]
        rows = [[_p(h, styles["cell_center"]) for h in headers]]
        for index, person in enumerate(top_contributors, start=1):
            rows.append([
                _p(index, styles["cell_center"]),
                _p(person.get("login", ""), styles["cell"]),
                _p(f"{float(person.get('score', 0) or 0):.1f}", styles["cell_center"]),
                _p(QUADRANT_LABELS.get(person.get("tier"), "未知"), styles["cell_center"]),
                _p(person.get("evaluation", ""), styles["cell"]),
            ])
        story.append(_table(rows, col_widths=[10 * mm, 26 * mm, 14 * mm, 18 * mm, 110 * mm]))

    if recommendations:
        story.append(_p("决策建议", styles["h2"]))
        for index, rec in enumerate(recommendations, start=1):
            text = rec if isinstance(rec, str) else rec.get("content") or rec.get("text") or str(rec)
            story.append(_p(f"{index}. {text}", styles["body"]))
            story.append(Spacer(1, 1.5 * mm))

    if report.report_content:
        story.append(PageBreak())
        story.append(_p("完整报告正文", styles["h2"]))
        for paragraph in str(report.report_content).splitlines():
            if paragraph.strip():
                story.append(_p(paragraph.strip(), styles["body"]))
            else:
                story.append(Spacer(1, 1.5 * mm))

    story.append(Spacer(1, 8 * mm))
    story.append(_p("本报告由 vLLM Ascend Dashboard 自动生成 | 数据来源：GitHub API", styles["small"]))

    pdf_bytes = _pdf_from_story(story)
    safe_name = "".join(ch for ch in (report.report_name or "report") if ch not in '\\/:*?"<>|')[:80]
    return pdf_bytes, f"{safe_name}_{datetime.now().strftime('%Y%m%d')}.pdf"
