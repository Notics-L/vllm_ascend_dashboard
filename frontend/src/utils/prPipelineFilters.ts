import dayjs, { type Dayjs } from 'dayjs'
import { buildPresetRange, type TimePreset } from '../components/ciReportHelpers'
import type { PRScope } from '../services/prPipeline'
import { formatTimezone } from './timezone'

export const PR_PRESETS = [
  ['today', '今天'],
  ['7d', '近 7 天'],
  ['30d', '近 30 天'],
  ['all', '全部'],
] as const

export type PRFilters = {
  branches: string[]
} & (
  | { preset: Exclude<TimePreset, 'custom'> }
  | { preset: 'custom'; range: [Dayjs, Dayjs] }
)

export const prToday = () => formatTimezone(new Date(), 'YYYY-MM-DD')

export function resolvePRFilters(filters: PRFilters, today: string) {
  const range = filters.preset === 'all' ? null
    : filters.preset === 'custom' ? filters.range
      : buildPresetRange(filters.preset, dayjs(today)).range
  const branches = [...new Set(filters.branches.map(branch => branch.trim()).filter(Boolean))].sort()
  const scope: PRScope = range ? {
    start_date: range[0].format('YYYY-MM-DD'),
    end_date: range[1].format('YYYY-MM-DD'),
  } : { all_time: true }
  if (branches.length) scope.base_branch = branches
  return { range, scope }
}
