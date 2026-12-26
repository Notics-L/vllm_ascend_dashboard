import type { ReactNode } from 'react'
import { Button, DatePicker, InputNumber, Switch } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import dayjs, { type Dayjs } from 'dayjs'

export type CIDatePreset = 'today' | '7d' | '30d' | 'all'

export interface CIDateRefreshBarProps {
  startDate: Dayjs | null
  endDate: Dayjs | null
  onStartChange?: (value: Dayjs | null) => void
  onEndChange?: (value: Dayjs | null) => void
  onRangeChange?: (start: Dayjs | null, end: Dayjs | null) => void
  onPresetSelect?: (preset: CIDatePreset) => void
  onToday: () => void
  onAll?: () => void
  onRefresh?: () => void
  refreshLoading?: boolean
  showRefreshButton?: boolean
  showAutoRefresh?: boolean
  autoRefresh?: boolean
  onAutoRefreshChange?: (checked: boolean) => void
  refreshInterval?: number
  onRefreshIntervalChange?: (seconds: number) => void
  allowClear?: boolean
  extra?: ReactNode
}

export function CIDateRefreshBar({
  startDate,
  endDate,
  onStartChange,
  onEndChange,
  onRangeChange,
  onPresetSelect,
  onToday,
  onAll,
  onRefresh,
  refreshLoading = false,
  showRefreshButton = true,
  showAutoRefresh = true,
  autoRefresh = false,
  onAutoRefreshChange,
  refreshInterval = 30,
  onRefreshIntervalChange,
  allowClear = false,
  extra,
}: CIDateRefreshBarProps) {
  const today = dayjs()
  const start7d = today.subtract(6, 'day')
  const start30d = today.subtract(29, 'day')
  const isAllActive = Boolean(onAll) && !startDate && !endDate
  const isTodayActive = Boolean(
    startDate && endDate && startDate.isSame(today, 'day') && endDate.isSame(today, 'day'),
  )
  const is7dActive = Boolean(
    startDate && endDate && startDate.isSame(start7d, 'day') && endDate.isSame(today, 'day'),
  )
  const is30dActive = Boolean(
    startDate && endDate && startDate.isSame(start30d, 'day') && endDate.isSame(today, 'day'),
  )

  const handleRangeChange = (values: [Dayjs | null, Dayjs | null] | null) => {
    const nextStart = values?.[0] ? values[0].startOf('day') : null
    const nextEnd = values?.[1] ? values[1].endOf('day') : null
    if (onRangeChange) {
      onRangeChange(nextStart, nextEnd)
      return
    }
    if (!nextStart && !nextEnd && onAll) {
      onAll()
      return
    }
    onStartChange?.(nextStart)
    onEndChange?.(nextEnd)
  }

  const handleQuickDays = (days: number) => {
    const now = dayjs()
    const nextStart = now.subtract(days - 1, 'day').startOf('day')
    const nextEnd = now.endOf('day')
    if (onRangeChange) {
      onRangeChange(nextStart, nextEnd)
      return
    }
    onStartChange?.(nextStart)
    onEndChange?.(nextEnd)
  }

  return (
    <div className="ci-filter-row">
      <div className="ci-filter-group">
        <span className="ci-filter-label">时间范围</span>
        <DatePicker.RangePicker
          className="ci-date-range-picker"
          aria-label="时间范围"
          size="small"
          value={[startDate, endDate]}
          placeholder={['开始日期', '结束日期']}
          allowEmpty={[true, true]}
          allowClear={allowClear}
          onChange={handleRangeChange}
        />
        <Button
          size="small"
          autoInsertSpace={false}
          className={`ci-date-quick-btn${isTodayActive ? ' is-active' : ''}`}
          aria-pressed={isTodayActive}
          onClick={() => {
            onPresetSelect?.('today')
            onToday()
          }}
        >
          今天
        </Button>
        <Button
          size="small"
          autoInsertSpace={false}
          className={`ci-date-quick-btn${is7dActive ? ' is-active' : ''}`}
          aria-pressed={is7dActive}
          onClick={() => {
            onPresetSelect?.('7d')
            handleQuickDays(7)
          }}
        >
          近 7 天
        </Button>
        <Button
          size="small"
          autoInsertSpace={false}
          className={`ci-date-quick-btn${is30dActive ? ' is-active' : ''}`}
          aria-pressed={is30dActive}
          onClick={() => {
            onPresetSelect?.('30d')
            handleQuickDays(30)
          }}
        >
          近 30 天
        </Button>
        {onAll && (
          <Button
            size="small"
            autoInsertSpace={false}
            className={`ci-date-quick-btn${isAllActive ? ' is-active' : ''}`}
            aria-pressed={isAllActive}
            onClick={() => {
              onPresetSelect?.('all')
              onAll()
            }}
          >
            全部
          </Button>
        )}
        {showRefreshButton && onRefresh && (
          <Button
            type="primary"
            size="small"
            icon={<ReloadOutlined />}
            loading={refreshLoading}
            onClick={onRefresh}
          >
            刷新
          </Button>
        )}
      </div>
      {(extra || (showAutoRefresh && onAutoRefreshChange && onRefreshIntervalChange)) && (
        <div className="ci-filter-group">
          {showAutoRefresh && onAutoRefreshChange && onRefreshIntervalChange && (
            <div className="ci-auto-refresh-control">
              <Switch size="small" aria-label="自动更新" checked={autoRefresh} onChange={onAutoRefreshChange} />
              <span className="ci-filter-label">自动更新</span>
              <InputNumber
                aria-label="自动更新间隔（秒）"
                size="small"
                min={5}
                max={6000}
                value={refreshInterval}
                onChange={(value) => {
                  if (typeof value === 'number') {
                    onRefreshIntervalChange(Math.min(6000, Math.max(5, value)))
                  }
                }}
                style={{ width: 64 }}
              />
              <span className="ci-filter-label">秒</span>
            </div>
          )}
          {extra}
        </div>
      )}
    </div>
  )
}

export default CIDateRefreshBar
