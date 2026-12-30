import { ReloadOutlined } from '@ant-design/icons'
import { Button, ConfigProvider, DatePicker, Select, message } from 'antd'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { refreshPRView } from '../hooks/usePRPipeline'
import { PR_PRESETS, type PRFilters } from '../utils/prPipelineFilters'
import type { PRPipelineView } from '../utils/prPipelineViews'
import { buildReportBranchOptions } from './ciReportHelpers'
import { RefreshProgress } from './LoadingFeedback'
import type { Dayjs } from 'dayjs'

const controlTheme = { token: { controlHeight: 32, fontSize: 13 } }
const periods = [7, 30, 90, 365].map(value => ({ value, label: `${value} 天` }))

interface RefreshProps {
  view: PRPipelineView['id']
  disabled?: boolean
  onDayChange?: () => boolean
}

export function PRRefreshButton({ view, disabled, onDayChange }: RefreshProps) {
  const client = useQueryClient()
  const refresh = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (!navigator.onLine) throw new Error('offline')
      // Bound manual feedback even if a client interceptor pauses the request.
      let timer: number | undefined
      try {
        await Promise.race([
          refreshPRView(client, view),
          new Promise<never>((_, reject) => {
            timer = window.setTimeout(() => reject(new Error('timeout')), 15_000)
          }),
        ])
      } finally {
        window.clearTimeout(timer)
      }
    },
  })
  return (
    <ConfigProvider theme={controlTheme}>
      {onDayChange && refresh.isPending && <RefreshProgress />}
      <Button
        className="pr-refresh"
        icon={<ReloadOutlined spin={refresh.isPending} />}
        disabled={refresh.isPending || disabled}
        aria-busy={refresh.isPending}
        onClick={() => {
          if (onDayChange?.()) return
          refresh.mutate(undefined, {
            onError: () => message.error('刷新失败，请稍后重试'),
          })
        }}
      >
        刷新
      </Button>
    </ConfigProvider>
  )
}

export function PRContributorActions({ period, onChange }: { period: number; onChange: (days: number) => void }) {
  return (
    <ConfigProvider theme={controlTheme}>
      <div className="pr-period-controls">
        <Select aria-label="统计周期" value={period} onChange={onChange} options={periods} />
        <PRRefreshButton view="contributors" />
      </div>
    </ConfigProvider>
  )
}

interface Props {
  view: Extract<PRPipelineView, { id: 'overview' | 'metrics' }>
  filters: PRFilters
  range: [Dayjs, Dayjs] | null
  branches: string[]
  legacy: boolean
  loading: boolean
  onChange: (filters: PRFilters) => void
  syncDay: () => boolean
}

export default function PRPipelineActions({ view, filters, range, branches, legacy, loading, onChange, syncDay }: Props) {
  const options = buildReportBranchOptions(branches, [], filters.branches)
  return (
    <ConfigProvider theme={controlTheme}>
      <header className="pr-heading" aria-label={view.name}>
        <DatePicker.RangePicker
          className="pr-date-filter"
          aria-label="PR 创建日期（北京时间）"
          allowClear
          format="YYYY-MM-DD"
          value={range}
          onChange={dates => onChange(dates?.[0] && dates[1]
            ? { preset: 'custom', range: [dates[0], dates[1]], branches: filters.branches }
            : { preset: 'all', branches: filters.branches })}
        />
        <div className="pr-date-presets" role="group" aria-label="创建日期快捷筛选">
          {PR_PRESETS.map(([preset, label]) => (
            <Button
              key={preset}
              autoInsertSpace={false}
              aria-pressed={filters.preset === preset}
              onClick={() => {
                syncDay()
                onChange({ preset, branches: filters.branches })
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        <Select<string[]>
          className="pr-target-branch"
          aria-label="按 PR 目标分支筛选"
          mode={legacy ? 'tags' : 'multiple'}
          allowClear
          showSearch
          loading={loading}
          optionFilterProp="label"
          maxTagCount="responsive"
          popupMatchSelectWidth={false}
          placeholder="全部分支"
          options={options}
          value={filters.branches}
          onChange={values => onChange({ ...filters, branches: legacy ? values.slice(-1) : values })}
          notFoundContent={loading ? '正在读取分支' : '没有匹配的目标分支'}
        />
        <PRRefreshButton
          view={view.id}
          disabled={loading}
          onDayChange={() => syncDay() && filters.preset !== 'custom' && filters.preset !== 'all'}
        />
      </header>
    </ConfigProvider>
  )
}
