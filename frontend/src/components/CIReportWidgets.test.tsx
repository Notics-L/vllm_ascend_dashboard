import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  CIReportBreakdownRow,
  CIReportKpiRow,
  CIReportTrendCard,
  ReportTooltip,
} from './CIReportWidgets'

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
    expect(html).toContain('ws-section-card')
    expect(html).not.toContain('ci-report-chart-card')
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

  it('flattens KPI row into ws-kpi-band--cols-3 and uses ws-section-card for breakdown charts', () => {
    const kpiHtml = renderToStaticMarkup(
      <CIReportKpiRow
        summary={{
          total_runs: 100,
          passed_runs: 88,
          failed_runs: 10,
          running_runs: 2,
          skipped_runs: 0,
          other_runs: 0,
          success_rate: 88,
          avg_duration_seconds: 1200,
          p90_duration_seconds: 2400,
          max_duration_seconds: 3600,
          case_total: 52,
          case_executed: 50,
          case_pass_rate: 90,
          total_failed: 10,
          ci_issue_distribution: { 'CI 问题': 3, '非 CI 问题': 5, 未标记: 2 },
          failure_by_category: {},
          failure_by_branch: {},
          failure_by_hardware: {},
          failure_by_model: {},
          processing_distribution: {},
          analysis_distribution: {},
          unprocessed_failures: 4,
          top_failure_category: '代码问题',
          top_failure_category_count: 6,
          hardware_breakdown: [],
          branch_breakdown: [],
          fo_breakdown: [],
          case_ranking: [],
          evaluation_summary: {
            total_records: 14,
            counted: 10,
            accurate: 7,
            inaccurate: 2,
            unlocated: 1,
            pending: 4,
            accuracy_rate: 70,
            classification_rated: 10,
            classification_accuracy: 80,
            localization_rated: 10,
            localization_accuracy: 70,
          },
        }}
        caseStats={{
          total: 52,
          executed: 50,
          passed: 45,
          failed: 5,
          skipped: 2,
          pass_rate: 90,
          tracked_runs: 12,
        }}
      />,
    )
    expect(kpiHtml).toContain('ws-kpi-band ws-kpi-band--cols-3')
    expect(kpiHtml).toContain('ws-kpi-item')
    expect(kpiHtml).not.toContain('ci-report-kpi-card')
    expect(kpiHtml).not.toContain('ant-card')
    expect(kpiHtml).toContain('88%')
    expect(kpiHtml).toContain('90%')
    expect(kpiHtml).toContain('70%')

    const breakdownHtml = renderToStaticMarkup(
      <CIReportBreakdownRow
        distTab="category"
        setDistTab={vi.fn()}
        dimTab="hardware"
        setDimTab={vi.fn()}
        totalFailed={10}
        categoryEntries={[['代码问题', 6]]}
        ciNo={6}
        ciYes={3}
        ciUnset={1}
        activeDimData={[{ name: 'A3', non_ci: 4, ci_issue: 1, unset: 0, total: 5 }]}
        caseRankData={[
          {
            name: 'Qwen4-35B-A3B-W4A8C8-A5-PD',
            fullName: 'Qwen4-35B-A3B-W4A8C8-A5-PD',
            count: 6,
            category: '代码问题',
            hardware: 'A5',
            model_fo: 'alice',
            color: '#2563eb',
          },
        ]}
      />,
    )
    expect(breakdownHtml).toContain('ws-section-card')
    expect(breakdownHtml).not.toContain('ci-report-chart-card')
    expect(breakdownHtml).toContain('高频失败用例 Top 10')
  })
})
