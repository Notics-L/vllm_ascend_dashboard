import { describe, expect, it } from 'vitest'

import { buildWorkflowBranchOptions, filterRunsByBranch } from './ciReportHelpers'

describe('buildWorkflowBranchOptions', () => {
  it('prepends 全部分支, prioritizes main, deduplicates and sorts branches', () => {
    const options = buildWorkflowBranchOptions(
      ['releases/v0.35.0rc', 'main', 'releases/v0.34.0', '', null],
      ['main', 'releases/v0.34.0', 'dev'],
      'all',
    )

    expect(options).toEqual([
      { label: '全部分支', value: 'all' },
      { label: 'main', value: 'main' },
      { label: 'dev', value: 'dev' },
      { label: 'releases/v0.34.0', value: 'releases/v0.34.0' },
      { label: 'releases/v0.35.0rc', value: 'releases/v0.35.0rc' },
    ])
  })

  it('keeps persisted selected branch visible even when absent in current window', () => {
    const options = buildWorkflowBranchOptions(['main'], [], 'releases/v0.33.0')
    expect(options).toEqual([
      { label: '全部分支', value: 'all' },
      { label: 'main', value: 'main' },
      { label: 'releases/v0.33.0', value: 'releases/v0.33.0' },
    ])
  })
})

describe('filterRunsByBranch', () => {
  const runs = [
    { id: 1, branch: 'main' },
    { id: 2, branch: 'releases/v0.34.0' },
    { id: 3, branch: 'Releases/v0.34.0 ' },
    { id: 4, branch: null },
  ]

  it('returns all runs when branch is all or empty', () => {
    expect(filterRunsByBranch(runs, 'all')).toHaveLength(4)
    expect(filterRunsByBranch(runs, '')).toHaveLength(4)
  })

  it('filters runs by trimmed case-insensitive branch match', () => {
    expect(filterRunsByBranch(runs, 'releases/v0.34.0').map((r) => r.id)).toEqual([2, 3])
    expect(filterRunsByBranch(runs, 'main').map((r) => r.id)).toEqual([1])
    expect(filterRunsByBranch(runs, 'unknown')).toEqual([])
  })
})
