import { describe, expect, it } from 'vitest'

import {
  buildReportBranchOptions,
  buildWorkflowBranchOptions,
  filterRunsByBranch,
  serializeBranchFilter,
} from './ciReportHelpers'

describe('buildReportBranchOptions', () => {
  it('prioritizes main, deduplicates, sorts branches, and preserves selected values without an all option', () => {
    const options = buildReportBranchOptions(
      ['releases/v0.35.0rc', 'main', 'releases/v0.34.0', '', null],
      ['main', 'dev', 'all'],
      ['releases/v0.33.0'],
    )

    expect(options).toEqual([
      { label: 'main', value: 'main' },
      { label: 'dev', value: 'dev' },
      { label: 'releases/v0.33.0', value: 'releases/v0.33.0' },
      { label: 'releases/v0.34.0', value: 'releases/v0.34.0' },
      { label: 'releases/v0.35.0rc', value: 'releases/v0.35.0rc' },
    ])
  })
})

describe('serializeBranchFilter', () => {
  it('returns null when empty or containing all, and comma-joins deduplicated branches', () => {
    expect(serializeBranchFilter([])).toBeNull()
    expect(serializeBranchFilter(['', '  '])).toBeNull()
    expect(serializeBranchFilter(['main', 'all'])).toBeNull()
    expect(serializeBranchFilter(['main'])).toBe('main')
    expect(serializeBranchFilter([' main ', 'releases/v0.34.0', 'MAIN'])).toBe('main,releases/v0.34.0')
  })
})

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
    expect(filterRunsByBranch(runs, [])).toHaveLength(4)
  })

  it('filters runs by single or multiple trimmed case-insensitive branches', () => {
    expect(filterRunsByBranch(runs, 'releases/v0.34.0').map((r) => r.id)).toEqual([2, 3])
    expect(filterRunsByBranch(runs, 'main').map((r) => r.id)).toEqual([1])
    expect(filterRunsByBranch(runs, ['main', 'releases/v0.34.0']).map((r) => r.id)).toEqual([1, 2, 3])
    expect(filterRunsByBranch(runs, 'unknown')).toEqual([])
  })
})
