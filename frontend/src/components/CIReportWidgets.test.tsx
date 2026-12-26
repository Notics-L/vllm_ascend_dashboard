import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CIReportTrendCard, ReportTooltip } from './CIReportWidgets'

describe('CIReportTrendCard failure attribution breakdown', () => {
  it('renders 待判定 alongside 失败总数, 非 CI 问题, and CI 问题 in legend and tooltip', () => {
    const html = renderToStaticMarkup(
      <CIReportTrendCard
        trendMode="failures"
        setTrendMode={vi.fn()}
        nonCiDrill={false}
        setNonCiDrill={vi.fn()}
        focusedNonCiCat={null}
        setFocusedNonCiCat={vi.fn()}
        activeNonCiCategories={[]}
        trendData={[
          {
            date: '2026-12-25',
            label: '12-25',
            failure_total: 30,
            failure_non_ci: 5,
            failure_ci_issue: 11,
            failure_unset: 14,
          },
        ]}
      />,
    )
    expect(html).toContain('失败总数')
    expect(html).toContain('非 CI 问题')
    expect(html).toContain('CI 问题')
    expect(html).toContain('待判定')

    const tooltipHtml = renderToStaticMarkup(
      <ReportTooltip
        active
        label="12-25"
        unit=" 条"
        payload={[
          { dataKey: 'failure_total', name: '失败总数', value: 30, color: '#ef4444' },
          { dataKey: 'failure_non_ci', name: '非 CI 问题', value: 5, color: '#2563eb' },
          { dataKey: 'failure_ci_issue', name: 'CI 问题', value: 11, color: '#f59e0b' },
          { dataKey: 'failure_unset', name: '待判定', value: 14, color: '#94a3b8' },
        ]}
      />,
    )
    expect(tooltipHtml).toContain('失败总数')
    expect(tooltipHtml).toContain('30 条')
    expect(tooltipHtml).toContain('非 CI 问题')
    expect(tooltipHtml).toContain('5 条')
    expect(tooltipHtml).toContain('CI 问题')
    expect(tooltipHtml).toContain('11 条')
    expect(tooltipHtml).toContain('待判定')
    expect(tooltipHtml).toContain('14 条')
  })
})
