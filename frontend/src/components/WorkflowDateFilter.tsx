import { DatePicker, Select, Space } from 'antd'
import type { Dayjs } from 'dayjs'
import type { DateFilterMode } from './workflowDateRanges'

const { RangePicker } = DatePicker

interface WorkflowDateFilterProps {
  mode: DateFilterMode
  customDateRange: [Dayjs | null, Dayjs | null] | null
  onModeChange: (mode: DateFilterMode) => void
  onRangeChange: (range: [Dayjs | null, Dayjs | null] | null) => void
}

export function WorkflowDateFilter({
  mode,
  customDateRange,
  onModeChange,
  onRangeChange,
}: WorkflowDateFilterProps) {
  return (
    <Space.Compact>
      <Select
        value={mode}
        options={[
          { label: '最近一天', value: 'recent_day' },
          { label: '最近一周', value: 'recent_week' },
          { label: '自定义日期', value: 'custom' },
          { label: '全部日期', value: 'all' },
        ]}
        onChange={(value: DateFilterMode) => onModeChange(value)}
        style={{ width: 130 }}
      />
      {mode === 'custom' && (
        <RangePicker
          value={customDateRange}
          onChange={(dates) => onRangeChange(dates as [Dayjs | null, Dayjs | null] | null)}
          allowClear
          format="YYYY-MM-DD"
          style={{ width: 240 }}
        />
      )}
    </Space.Compact>
  )
}
