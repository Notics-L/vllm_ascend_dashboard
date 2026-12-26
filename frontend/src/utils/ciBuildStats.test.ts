import { describe, expect, it } from 'vitest'

import type { CIStats } from '../services/ci'
import {
  aggregateDailyFailedRunPoints,
  buildDailyDurationOverview,
  buildDurationAxis,
  buildRunDurationPoints,
  formatPercentage,
  toBuildStatsSummary,
} from './ciBuildStats'

describe('toBuildStatsSummary', () => {
  it('maps success, failure and other counts from the API', () => {
    const stats: CIStats = {
      total_runs: 10,
      passed_runs: 6,
      failed_runs: 2,
      other_runs: 2,
      success_rate: 60,
      avg_duration_seconds: 149,
      last_7_days: null,
    }

    expect(toBuildStatsSummary(stats)).toEqual({
      totalRuns: 10,
      passedRuns: 6,
      failedRuns: 2,
      otherRuns: 2,
      passRate: 60,
      averageDurationMinutes: 2,
    })
  })

  it('uses stable zero values when data is absent', () => {
    expect(toBuildStatsSummary()).toEqual({
      totalRuns: 0,
      passedRuns: 0,
      failedRuns: 0,
      otherRuns: 0,
      passRate: 0,
      averageDurationMinutes: 0,
    })
  })
})

describe('formatPercentage', () => {
  it('rounds the API percentage for compact display', () => {
    expect(formatPercentage(87.51)).toBe('88%')
    expect(formatPercentage(0)).toBe('0%')
  })
})

describe('build duration chart data', () => {
  it('orders completed runs and maps failure colours without inventing durations', () => {
    const points = buildRunDurationPoints([
      { run_id: 2, conclusion: 'failure', started_at: '2026-09-02T01:00:00Z', completed_at: '2026-09-02T03:00:00Z', duration_seconds: 7200 },
      { run_id: 3, conclusion: 'success', started_at: '2026-09-03T01:00:00Z', completed_at: null, duration_seconds: null },
      { run_id: 1, conclusion: 'success', started_at: '2026-09-01T01:00:00Z', completed_at: '2026-09-01T02:00:00Z', duration_seconds: 3600 },
    ])

    expect(points.map((point) => ({ id: point.id, duration: point.durationMinutes, failed: point.failed }))).toEqual([
      { id: 1, duration: 60, failed: false },
      { id: 2, duration: 120, failed: true },
    ])
  })

  it('groups workflows by Beijing start date instead of completion date', () => {
    const points = buildRunDurationPoints([
      {
        run_id: 4,
        conclusion: 'success',
        started_at: '2026-09-02T22:54:43Z',
        completed_at: '2026-09-04T01:00:00Z',
        duration_seconds: 7200,
      },
    ])

    expect(points[0]).toMatchObject({
      dateKey: '2026-09-03',
      dateLabel: '9月3日',
      timestamp: '9月3日',
      tooltipLabel: '2026/9/3 06:54:43',
    })
  })

  it('calculates daily p50, p90 and peak values for Overview mode', () => {
    const points = buildRunDurationPoints([
      { run_id: 1, conclusion: 'success', started_at: '2026-09-01T01:00:00Z', completed_at: '2026-09-01T02:00:00Z', duration_seconds: 60 },
      { run_id: 2, conclusion: 'failure', started_at: '2026-09-01T02:00:00Z', completed_at: '2026-09-01T03:00:00Z', duration_seconds: 180 },
    ])

    expect(buildDailyDurationOverview(points)).toMatchObject([
      {
        p50: 1,
        p90: 3,
        p50ToP90: 2,
        peak: 3,
        passed: 1,
        failed: 1,
        passRate: 50,
      },
    ])
  })
})

describe('buildDurationAxis', () => {
  it('uses readable whole-hour ticks close to the displayed maximum', () => {
    expect(buildDurationAxis(8 * 60)).toEqual({
      maxMinutes: 8 * 60,
      ticks: [0, 120, 240, 360, 480],
    })
  })

  it('keeps short build durations visible with a one-hour minimum', () => {
    expect(buildDurationAxis(20)).toEqual({ maxMinutes: 60, ticks: [0, 60] })
  })
})

describe('aggregateDailyFailedRunPoints', () => {
  it('accumulates failed runs of the same workflow on the same Beijing day while keeping passed runs separate', () => {
    const points = buildRunDurationPoints([
      {
        run_id: 101,
        workflow_name: 'Nightly-A2 (scheduled)',
        branch: 'main',
        conclusion: 'failure',
        started_at: '2026-12-21T20:30:08Z', // 2026-12-22 04:30:08 BJT
        completed_at: null,
        duration_seconds: 2700, // 45m
      },
      {
        run_id: 102,
        workflow_name: 'Nightly-A2 (scheduled)',
        branch: 'main',
        conclusion: 'success',
        started_at: '2026-12-22T04:00:00Z', // 2026-12-22 12:00:00 BJT
        completed_at: null,
        duration_seconds: 3600, // 60m
      },
      {
        run_id: 103,
        workflow_name: 'Nightly-A2 (scheduled)',
        branch: 'main',
        conclusion: 'failure',
        started_at: '2026-12-22T14:30:07Z', // 2026-12-22 22:30:07 BJT
        completed_at: null,
        duration_seconds: 4200, // 70m
      },
      {
        run_id: 104,
        workflow_name: 'Nightly-A3 (scheduled)',
        branch: 'main',
        conclusion: 'failure',
        started_at: '2026-12-22T14:35:00Z', // 2026-12-22 22:35:00 BJT
        completed_at: null,
        duration_seconds: 1800, // 30m
      },
      {
        run_id: 105,
        workflow_name: 'Nightly-A2 (scheduled)',
        branch: 'main',
        conclusion: 'failure',
        started_at: '2026-12-23T02:00:00Z', // 2026-12-23 10:00:00 BJT
        completed_at: null,
        duration_seconds: 5400, // 90m
      },
    ])

    const aggregated = aggregateDailyFailedRunPoints(points)
    expect(aggregated).toHaveLength(4)

    expect(aggregated[0]).toMatchObject({
      dateKey: '2026-12-22',
      workflowName: 'Nightly-A2 (scheduled)',
      branch: 'main',
      branches: ['main'],
      failed: true,
      runCount: 2,
      durationMinutes: 115,
    })
    expect(aggregated[0].runs.map((r) => r.id)).toEqual([101, 103])

    expect(aggregated[1]).toMatchObject({
      id: 102,
      dateKey: '2026-12-22',
      workflowName: 'Nightly-A2 (scheduled)',
      failed: false,
      runCount: 1,
      durationMinutes: 60,
    })

    expect(aggregated[2]).toMatchObject({
      id: 104,
      dateKey: '2026-12-22',
      workflowName: 'Nightly-A3 (scheduled)',
      failed: true,
      runCount: 1,
      durationMinutes: 30,
    })

    expect(aggregated[3]).toMatchObject({
      id: 105,
      dateKey: '2026-12-23',
      workflowName: 'Nightly-A2 (scheduled)',
      failed: true,
      runCount: 1,
      durationMinutes: 90,
    })
  })

  it('tracks distinct branches when aggregating same-day failed runs across branches', () => {
    const points = buildRunDurationPoints([
      {
        run_id: 201,
        workflow_name: 'Nightly-A2 (scheduled)',
        branch: 'main',
        conclusion: 'failure',
        started_at: '2026-12-25T15:22:29Z',
        completed_at: null,
        duration_seconds: 6600,
      },
      {
        run_id: 202,
        workflow_name: 'Nightly-A2 (scheduled)',
        branch: 'releases/v0.34.0',
        conclusion: 'failure',
        started_at: '2026-12-25T15:40:00Z',
        completed_at: null,
        duration_seconds: 3600,
      },
    ])

    const aggregated = aggregateDailyFailedRunPoints(points)
    expect(aggregated).toHaveLength(1)
    expect(aggregated[0]).toMatchObject({
      workflowName: 'Nightly-A2 (scheduled)',
      runCount: 2,
      durationMinutes: 170,
      branches: ['main', 'releases/v0.34.0'],
    })
  })

  it('does not merge anonymous failed runs without workflow names', () => {
    const points = buildRunDurationPoints([
      {
        run_id: 301,
        conclusion: 'failure',
        started_at: '2026-12-25T01:00:00Z',
        completed_at: null,
        duration_seconds: 600,
      },
      {
        run_id: 302,
        conclusion: 'failure',
        started_at: '2026-12-25T02:00:00Z',
        completed_at: null,
        duration_seconds: 900,
      },
    ])

    const aggregated = aggregateDailyFailedRunPoints(points)
    expect(aggregated).toHaveLength(2)
    expect(aggregated.map((item) => item.runCount)).toEqual([1, 1])
  })
})
