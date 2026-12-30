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
  baseDate = dayjs(),
): TimePreset {
  if (allTime || !range) return 'all'
  const [start, end] = range
  if (end.isSame(baseDate, 'day')) {
    if (start.isSame(baseDate, 'day')) return 'today'
    if (start.isSame(baseDate.subtract(6, 'day'), 'day')) return '7d'
    if (start.isSame(baseDate.subtract(29, 'day'), 'day')) return '30d'
  }
  return 'custom'
}

export function buildPresetRange(
  preset: Exclude<TimePreset, 'custom' | 'all'>,
  baseDate = dayjs(),
): {
  range: [dayjs.Dayjs, dayjs.Dayjs]
  start: string
  end: string
} {
  const end = baseDate.endOf('day')
  const days = preset === 'today' ? 0 : preset === '7d' ? 6 : 29
  const start = baseDate.subtract(days, 'day').startOf('day')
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

export function buildReportBranchOptions(
  primaryBranches: Array<string | null | undefined>,
  fallbackBranches: Array<string | null | undefined> = [],
  selectedBranches: Array<string | null | undefined> = [],
): Array<{ label: string; value: string }> {
  const unique = new Set<string>()
  for (const br of [...primaryBranches, ...fallbackBranches, ...selectedBranches]) {
    const cleaned = (br || '').trim()
    if (cleaned && cleaned.toLowerCase() !== 'all') unique.add(cleaned)
  }
  const sorted = Array.from(unique).sort((a, b) => {
    if (a === 'main' && b !== 'main') return -1
    if (b === 'main' && a !== 'main') return 1
    return a.localeCompare(b)
  })
  return sorted.map((br) => ({ label: br, value: br }))
}

export function serializeBranchFilter(branches: Array<string | null | undefined>): string | null {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const raw of branches) {
    const cleaned = (raw || '').trim()
    if (!cleaned) continue
    const lowered = cleaned.toLowerCase()
    if (lowered === 'all') return null
    if (!seen.has(lowered)) {
      seen.add(lowered)
      normalized.push(cleaned)
    }
  }
  return normalized.length > 0 ? normalized.join(',') : null
}

export function buildWorkflowBranchOptions(
  runBranches: Array<string | null | undefined>,
  fallbackBranches: Array<string | null | undefined> = [],
  selectedBranch = 'all',
): Array<{ label: string; value: string }> {
  const selected = selectedBranch && selectedBranch !== 'all' ? [selectedBranch] : []
  return [
    { label: '全部分支', value: 'all' },
    ...buildReportBranchOptions(runBranches, fallbackBranches, selected),
  ]
}

export function filterRunsByBranch<T extends { branch?: string | null }>(
  runs: T[],
  selectedBranch: string | string[],
): T[] {
  const rawList = Array.isArray(selectedBranch) ? selectedBranch : [selectedBranch]
  const targets = new Set<string>()
  for (const raw of rawList) {
    const cleaned = (raw || '').trim().toLowerCase()
    if (!cleaned) continue
    if (cleaned === 'all') return runs
    targets.add(cleaned)
  }
  if (targets.size === 0) return runs
  return runs.filter((run) => targets.has((run.branch || '').trim().toLowerCase()))
}
