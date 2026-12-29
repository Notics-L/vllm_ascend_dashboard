import { describe, expect, it } from 'vitest'
import { getChartPalette } from '../../../utils/chartPalette'
import {
  buildFailureCategorySlices,
  buildHardwareDistribution,
  formatRunAxisLabel,
  overviewCategories,
  overviewProcessing,
  overviewRunDurations,
} from './overviewCharts'

const palette = getChartPalette()

describe('buildHardwareDistribution', () => {
  it('computes bar share percentages proportional to total hardware counts', () => {
    const result = buildHardwareDistribution([
      { hardware: 'a2', enabled: 1, disabled: 0 },
      { hardware: 'a3', enabled: 3, disabled: 0 },
    ])

    expect(result).toEqual([
      { hardware: 'a3', enabled: 3, disabled: 0, count: 3, sharePercent: 75 },
      { hardware: 'a2', enabled: 1, disabled: 0, count: 1, sharePercent: 25 },
    ])
  })

  it('includes disabled cases in total count and sorts ties alphabetically', () => {
    const result = buildHardwareDistribution([
      { hardware: 'a5', enabled: 1, disabled: 1 },
      { hardware: 'a2', enabled: 2, disabled: 0 },
      { hardware: 'a3', enabled: 3, disabled: 1 },
    ])

    expect(result.map((entry) => ({
      hardware: entry.hardware,
      count: entry.count,
      sharePercent: entry.sharePercent,
    }))).toEqual([
      { hardware: 'a3', count: 4, sharePercent: 50 },
      { hardware: 'a2', count: 2, sharePercent: 25 },
      { hardware: 'a5', count: 2, sharePercent: 25 },
    ])
  })

  it('handles empty or zero-count hardware inputs without NaN', () => {
    expect(buildHardwareDistribution(undefined)).toEqual([])
    expect(buildHardwareDistribution([{ hardware: 'a3', enabled: 0, disabled: 0 }])).toEqual([
      { hardware: 'a3', enabled: 0, disabled: 0, count: 0, sharePercent: 0 },
    ])
  })
})

describe('Daily Overview diversified chart options', () => {
  it('caps failure category donut slices at <= 6 by folding long tails into 其他', () => {
    const slices = buildFailureCategorySlices([
      { name: '环境问题', count: 50 },
      { name: '未分类', count: 20 },
      { name: '代码问题', count: 10 },
      { name: '版本配套问题', count: 8 },
      { name: '超时问题', count: 6 },
      { name: '用例问题', count: 4 },
      { name: '基础设施问题', count: 2 },
    ], 100)

    expect(slices).toHaveLength(6)
    expect(slices[5]).toEqual({ name: '其他', count: 6, sharePercent: 6 })
  })

  it('renders failure categories as a thin-ring donut with center total KPI', () => {
    const option = overviewCategories({
      summary: {
        totalCases: 4,
        enabledCases: 4,
        totalRuns: 24,
        successfulRuns: 2,
        runningRuns: 0,
        completedRuns: 24,
        successRate: 8.3,
        failedCases: 101,
        unresolvedCases: 2,
        openIssues: 2,
        closedIssues: 55,
      },
      trend: [],
      recentRuns: [],
      categories: [
        { name: '环境问题', count: 56 },
        { name: '未分类', count: 36 },
        { name: '代码问题', count: 7 },
        { name: '版本配套问题', count: 2 },
      ],
      processing: [],
      hardware: [],
    }, palette)

    const series = Array.isArray(option.series) ? option.series[0] : option.series
    expect(series?.type).toBe('pie')
    expect((series as { radius?: string[] }).radius).toEqual(['62%', '84%'])
    expect((option.title as { text?: string }).text).toBe('101')
  })

  it('renders failure processing progress as vertical stacked columns (category xAxis)', () => {
    const option = overviewProcessing({
      summary: {
        totalCases: 4,
        enabledCases: 4,
        totalRuns: 10,
        successfulRuns: 5,
        runningRuns: 0,
        completedRuns: 10,
        successRate: 50,
        failedCases: 101,
        unresolvedCases: 2,
        openIssues: 2,
        closedIssues: 55,
      },
      trend: [],
      recentRuns: [],
      categories: [],
      processing: [
        { type: 'Daily', resolved: 19, unresolved: 0, running: 0, ended: 10 },
        { type: 'UT', resolved: 2, unresolved: 0, running: 2, ended: 7 },
        { type: 'E2E', resolved: 42, unresolved: 0, running: 0, ended: 19 },
      ],
      hardware: [],
    }, palette)

    expect((option.xAxis as { type?: string }).type).toBe('category')
    expect((option.yAxis as { type?: string }).type).toBe('value')
  })

  it('renders run durations as a vertical lollipop with readable time xAxis and horizontal average markLine', () => {
    const option = overviewRunDurations([
      { id: '2042825317', seconds: 7500, startedAt: '2026-12-27T06:05:00+08:00', result: '失败' },
      { id: '2431300800', seconds: 956, startedAt: '2026-12-29T06:02:00+08:00', result: '失败' },
    ], (s) => `${Math.round(s / 60)}m`, palette)

    expect((option.xAxis as { type?: string; data?: string[] }).type).toBe('category')
    expect((option.xAxis as { data?: string[] }).data).toEqual(['12-27\n06:05', '12-29\n06:02'])
    expect((option.yAxis as { type?: string }).type).toBe('value')
    const scatterSeries = (option.series as Array<{ type?: string; markLine?: { data?: Array<{ yAxis?: number }> } }>)[1]
    expect(scatterSeries.type).toBe('scatter')
    expect(scatterSeries.markLine?.data?.[0]?.yAxis).toBeCloseTo((7500 + 956) / 2 / 60, 4)
    expect(formatRunAxisLabel({ id: '2431300800', startedAt: null })).toBe('#…0800')
  })
})
