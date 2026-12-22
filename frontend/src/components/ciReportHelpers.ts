import dayjs from 'dayjs'

export type TimePreset = 'today' | '7d' | '30d' | 'all' | 'custom'
export type TrendMode = 'duration' | 'failures' | 'pass_rate'
export type DistTab = 'category' | 'ci'
export type DimTab = 'hardware' | 'branch' | 'fo'

export type ReportQueryParams = {
  start: string | null
  end: string | null
  allTime: boolean
  hardware: string | null
  branch: string | null
  collectRawLogs: boolean
}

export const CATEGORY_COLORS: Record<string, string> = {
  代码问题: '#1677ff',
  环境问题: '#f59e0b',
  用例问题: '#06b6d4',
  版本配套问题: '#7c3aed',
  workflow执行问题: '#ec4899',
  未能分类: '#64748b',
  未分类: '#94a3b8',
}

export function detectPresetFromRange(
  range: [dayjs.Dayjs, dayjs.Dayjs] | null,
  allTime: boolean,
): TimePreset {
  if (allTime || !range) return 'all'
  const [start, end] = range
  const today = dayjs()
  if (end.isSame(today, 'day')) {
    if (start.isSame(today, 'day')) return 'today'
    if (start.isSame(today.subtract(6, 'day'), 'day')) return '7d'
    if (start.isSame(today.subtract(29, 'day'), 'day')) return '30d'
  }
  return 'custom'
}

export function buildPresetRange(preset: Exclude<TimePreset, 'custom' | 'all'>): {
  range: [dayjs.Dayjs, dayjs.Dayjs]
  start: string
  end: string
} {
  const end = dayjs().endOf('day')
  const days = preset === 'today' ? 0 : preset === '7d' ? 6 : 29
  const start = dayjs().subtract(days, 'day').startOf('day')
  return {
    range: [start, end],
    start: start.format('YYYY-MM-DD HH:mm:ss'),
    end: end.format('YYYY-MM-DD HH:mm:ss'),
  }
}

export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return '—'
  const total = Math.round(seconds)
  if (total < 60) return `${total}s`
  const mins = Math.floor(total / 60)
  const secs = total % 60
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`
}

export function truncateText(text: string, max = 28): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
