import { describe, expect, it } from 'vitest'
import { buildHardwareDistribution } from './overviewCharts'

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
