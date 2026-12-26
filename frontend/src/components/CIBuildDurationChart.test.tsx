import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { BuildRunTooltip } from './CIBuildDurationChart'
import {
  aggregateDailyFailedRunPoints,
  buildRunDurationPoints,
} from '../utils/ciBuildStats'
import type { ChartPalette } from '../utils/chartPalette'

const mockPalette: ChartPalette = {
  isDark: false,
  brand: '#1677ff',
  brandSoft: 'rgba(22, 119, 255, 0.12)',
  success: '#15803d',
  warning: '#d97706',
  danger: '#dc2626',
  info: '#3484f2',
  neutral: '#64748b',
  series: ['#1677ff', '#06b6d4', '#7c3aed', '#f59e0b', '#ec4899'],
  grid: '#e2e8f0',
  axis: '#cbd5e1',
  surface: '#ffffff',
  text: '#0f172a',
  textSecondary: '#475569',
  textTertiary: '#64748b',
  tooltipBg: '#ffffff',
  tooltipBorder: '#e2e8f0',
}

describe('BuildRunTooltip', () => {
  it('renders aggregated failure summary and itemized run list for same-day repeated failures', () => {
    const points = aggregateDailyFailedRunPoints(
      buildRunDurationPoints([
        {
          run_id: 1,
          workflow_name: 'Nightly-A2 (scheduled)',
          branch: 'main',
          conclusion: 'failure',
          started_at: '2026-12-21T20:30:08Z',
          completed_at: null,
          duration_seconds: 2700,
        },
        {
          run_id: 2,
          workflow_name: 'Nightly-A2 (scheduled)',
          branch: 'main',
          conclusion: 'failure',
          started_at: '2026-12-22T14:30:07Z',
          completed_at: null,
          duration_seconds: 4200,
        },
      ]),
    )

    const html = renderToStaticMarkup(
      <BuildRunTooltip active payload={[{ payload: points[0] }]} palette={mockPalette} />,
    )

    expect(html).toContain('Failed')
    expect(html).toContain('按日聚合 · 2 次失败')
    expect(html).toContain('Nightly-A2 (scheduled) · main')
    expect(html).toContain('2026/12/22')
    expect(html).toContain('累计耗时：')
    expect(html).toContain('1小时55分钟')
    expect(html).toContain('04:30:08')
    expect(html).toContain('45分钟')
    expect(html).toContain('22:30:07')
    expect(html).toContain('1小时10分钟')
  })

  it('keeps standard single-run tooltip format for passed and single failed runs', () => {
    const points = aggregateDailyFailedRunPoints(
      buildRunDurationPoints([
        {
          run_id: 10,
          workflow_name: 'Nightly-A2 (scheduled)',
          branch: 'main',
          conclusion: 'success',
          started_at: '2026-12-12T14:31:12Z',
          completed_at: null,
          duration_seconds: 5400,
        },
      ]),
    )

    const html = renderToStaticMarkup(
      <BuildRunTooltip active payload={[{ payload: points[0] }]} palette={mockPalette} />,
    )

    expect(html).toContain('Passed')
    expect(html).toContain('Nightly-A2 (scheduled) · main')
    expect(html).toContain('2026/12/12 22:31:12')
    expect(html).toContain('Workflow duration：')
    expect(html).toContain('1小时30分钟')
    expect(html).not.toContain('按日聚合')
  })

  it('shows multi-branch summary and truncates long failure lists beyond 6 runs', () => {
    const rawRuns = Array.from({ length: 8 }, (_, idx) => ({
      run_id: 100 + idx,
      workflow_name: 'Nightly-A2 (scheduled)',
      branch: idx % 2 === 0 ? 'main' : 'releases/v0.34.0',
      conclusion: 'failure',
      started_at: `2026-12-25T0${idx}:00:00Z`,
      completed_at: null,
      duration_seconds: 1800,
    }))
    const points = aggregateDailyFailedRunPoints(buildRunDurationPoints(rawRuns))

    const html = renderToStaticMarkup(
      <BuildRunTooltip active payload={[{ payload: points[0] }]} palette={mockPalette} />,
    )

    expect(html).toContain('按日聚合 · 8 次失败')
    expect(html).toContain('Nightly-A2 (scheduled) · 2 个分支')
    expect(html).toContain('4小时')
    expect(html).toContain('releases/v0.34.0')
    expect(html).toContain('另有 2 次失败记录')
  })
})
