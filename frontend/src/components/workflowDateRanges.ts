import dayjs, { type Dayjs } from 'dayjs'

export type DateFilterMode = 'recent_day' | 'recent_week' | 'custom' | 'all'

export type StoredDateRange = {
  start: string | null
  end: string | null
}

export interface WorkflowDateFilterPreferences {
  dateFilterMode?: DateFilterMode
  dateRange?: StoredDateRange | null
}

export const getDateRangeForMode = (
  mode: DateFilterMode,
  baseDate = dayjs(),
): [Dayjs, Dayjs] | null => {
  if (mode === 'recent_day') {
    return [baseDate.startOf('day'), baseDate.endOf('day')]
  }
  if (mode === 'recent_week') {
    return [baseDate.subtract(6, 'day').startOf('day'), baseDate.endOf('day')]
  }
  return null
}

export function getInitialDateFilterMode(
  preferences: WorkflowDateFilterPreferences,
): DateFilterMode {
  if (preferences.dateFilterMode) return preferences.dateFilterMode
  if (preferences.dateRange === null) return 'all'
  // 无偏好时默认显示全部：nightly 运行多归属凌晨/昨日，
  // 默认"只看今天"会让看板看起来没有数据。
  if (!preferences.dateRange?.start && !preferences.dateRange?.end) return 'all'

  const today = dayjs()
  const start = preferences.dateRange.start ? dayjs(preferences.dateRange.start) : null
  const end = preferences.dateRange.end ? dayjs(preferences.dateRange.end) : null
  if (start?.isSame(today, 'day') && end?.isSame(today, 'day')) return 'recent_day'
  if (start?.isSame(today.subtract(6, 'day'), 'day') && end?.isSame(today, 'day')) return 'recent_week'
  return 'custom'
}

export function getInitialCustomDateRange(
  preferences: WorkflowDateFilterPreferences,
  mode: DateFilterMode,
): [Dayjs | null, Dayjs | null] | null {
  if (mode !== 'custom' || !preferences.dateRange) return null
  return [
    preferences.dateRange.start ? dayjs(preferences.dateRange.start) : null,
    preferences.dateRange.end ? dayjs(preferences.dateRange.end) : null,
  ]
}
