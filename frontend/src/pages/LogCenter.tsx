import { useState, useMemo, useCallback, useRef, useEffect } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Radio,
  Input,
  DatePicker,
  Divider,
  Pagination,
  Space,
  Spin,
} from 'antd'
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import { useLogSources, useLogQuery } from '../hooks/useLogs'
import type { LogQueryRequest } from '../services/logs'
import LogEntryRow from '../components/LogEntry'
import { errorText, responseErrorText } from '../utils/requestError'
import dayjs from 'dayjs'
import './LogCenter.css'

const { RangePicker } = DatePicker

const SOURCE_OPTIONS = [
  { label: 'Claude CLI', value: 'claude_cli' },
  { label: '失败分析', value: 'failure_analysis' },
  { label: '应用日志', value: 'app' },
  { label: '调度器', value: 'scheduler' },
]

const LEVEL_OPTIONS = [
  { label: 'ERROR', value: 'error' },
  { label: 'WARNING', value: 'warning' },
  { label: 'INFO', value: 'info' },
  { label: 'DEBUG', value: 'debug' },
]

const TIME_PRESETS = [
  { label: '最近 1 小时', value: '1h' },
  { label: '最近 24 小时', value: '24h' },
  { label: '最近 7 天', value: '7d' },
  { label: '自定义', value: 'custom' },
]

const DEFAULT_SOURCES = ['claude_cli', 'failure_analysis', 'app', 'scheduler']
const DEFAULT_LEVELS = ['error', 'warning', 'info']

function LogCenter() {
  const [selectedSources, setSelectedSources] = useState<string[]>(DEFAULT_SOURCES)
  const [selectedLevels, setSelectedLevels] = useState<string[]>(DEFAULT_LEVELS)
  const [timePreset, setTimePreset] = useState('24h')
  const [customRange, setCustomRange] = useState<
    [dayjs.Dayjs, dayjs.Dayjs] | null
  >(null)
  const [searchText, setSearchText] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [refreshTick, setRefreshTick] = useState(0)

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const val = e.target.value
      setSearchText(val)
      if (debounceRef.current) clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(() => {
        setDebouncedSearch(val)
        setPage(1)
      }, 300)
    },
    []
  )

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [])

  // Build time range from preset; refreshTick ensures dayjs() updates to current time on refresh.
  const timeRange = useMemo(() => {
    if (timePreset === 'custom' && customRange) {
      return {
        start: customRange[0].toISOString(),
        end: customRange[1].toISOString(),
      }
    }
    void refreshTick
    const now = dayjs()
    let start: dayjs.Dayjs
    switch (timePreset) {
      case '1h':
        start = now.subtract(1, 'hour')
        break
      case '7d':
        start = now.subtract(7, 'day')
        break
      default:
        start = now.subtract(24, 'hour')
    }
    return { start: start.toISOString(), end: now.toISOString() }
  }, [timePreset, customRange, refreshTick])

  // Build query filters
  const queryFilters: LogQueryRequest = useMemo(
    () => ({
      sources:
        selectedSources.length > 0 ? selectedSources : undefined,
      levels:
        selectedLevels.length > 0 ? selectedLevels : undefined,
      time_range: timeRange,
      search: debouncedSearch || undefined,
      page,
      page_size: pageSize,
    }),
    [
      selectedSources,
      selectedLevels,
      timeRange,
      debouncedSearch,
      page,
      pageSize,
    ]
  )

  const {
    data: sourcesData,
    isLoading: sourcesLoading,
    refetch: refetchSources,
  } = useLogSources()
  const {
    data: queryData,
    isLoading: queryLoading,
    isFetching: queryFetching,
    isError: queryIsError,
    error: queryError,
    refetch: refetchLogs,
  } = useLogQuery(queryFilters)

  const handleRefresh = useCallback(() => {
    setRefreshTick((tick) => tick + 1)
    void refetchSources()
    if (timePreset === 'custom') {
      void refetchLogs()
    }
  }, [refetchLogs, refetchSources, timePreset])

  const handleResetFilters = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    setSelectedSources(DEFAULT_SOURCES)
    setSelectedLevels(DEFAULT_LEVELS)
    setTimePreset('24h')
    setCustomRange(null)
    setSearchText('')
    setDebouncedSearch('')
    setPage(1)
    setRefreshTick((tick) => tick + 1)
  }, [])

  return (
    <div className="log-center">
      {/* Left sidebar */}
      <div className="log-center-sidebar">
        {/* Source filter */}
        <div>
          <h3>日志源</h3>
          <Checkbox.Group
            options={SOURCE_OPTIONS}
            value={selectedSources}
            onChange={(vals) => {
              setSelectedSources(vals as string[])
              setPage(1)
            }}
          />
        </div>

        <Divider />

        {/* Level filter */}
        <div>
          <h3>级别</h3>
          <Checkbox.Group
            options={LEVEL_OPTIONS}
            value={selectedLevels}
            onChange={(vals) => {
              setSelectedLevels(vals as string[])
              setPage(1)
            }}
          />
        </div>

        <Divider />

        {/* Time range */}
        <div>
          <h3>时间范围</h3>
          <Radio.Group
            value={timePreset}
            onChange={(e) => {
              setTimePreset(e.target.value)
              setPage(1)
            }}
          >
            {TIME_PRESETS.map((p) => (
              <Radio key={p.value} value={p.value}>
                {p.label}
              </Radio>
            ))}
          </Radio.Group>
          {timePreset === 'custom' && (
            <div style={{ marginTop: 8 }}>
              <RangePicker
                showTime
                value={customRange}
                style={{ width: '100%' }}
                onChange={(dates) => {
                  setCustomRange(
                    dates && dates[0] && dates[1]
                      ? [dates[0], dates[1]]
                      : null
                  )
                  setPage(1)
                }}
              />
            </div>
          )}
        </div>

        <Divider />

        {/* Source stats */}
        <div>
          <h3>统计</h3>
          {sourcesLoading ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0' }}>
              <Spin size="small" />
            </div>
          ) : (
            sourcesData?.sources.map((s) => (
              <div key={s.key} className="source-stat">
                <span>{s.label}</span>
                <span className="count">
                  {s.count.toLocaleString()}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Main area */}
      <div className="log-center-main">
        {/* Toolbar */}
        <div className="log-toolbar">
          <Input
            placeholder="搜索日志内容..."
            prefix={<SearchOutlined />}
            value={searchText}
            onChange={handleSearchChange}
            allowClear
            style={{ flex: '1 1 280px', maxWidth: 420, minWidth: 200 }}
          />
          <Space size={8} align="center" wrap>
            {queryData && (
              <span
                style={{
                  color: 'var(--text-tertiary)',
                  fontSize: 12,
                  fontVariantNumeric: 'tabular-nums',
                  marginRight: 4,
                }}
              >
                {queryData.total.toLocaleString()} 条结果
              </span>
            )}
            <Button
              icon={<ReloadOutlined />}
              loading={queryFetching}
              onClick={handleRefresh}
            >
              刷新
            </Button>
            <Button onClick={handleResetFilters}>
              重置筛选
            </Button>
          </Space>
        </div>

        {/* Log list */}
        <div className="log-list-container">
          {queryLoading && !queryData ? (
            <div className="log-list-empty">
              <Spin size="large" />
            </div>
          ) : queryIsError ? (
            <div style={{ padding: 24 }}>
              <Alert
                type="error"
                showIcon
                message="日志查询失败"
                description={responseErrorText(queryError) || errorText(queryError) || '无法加载日志数据，请稍后重试'}
                action={
                  <Button size="small" onClick={handleRefresh}>
                    重试
                  </Button>
                }
              />
            </div>
          ) : queryData && queryData.entries.length > 0 ? (
            queryData.entries.map((entry) => (
              <LogEntryRow key={entry.id} entry={entry} />
            ))
          ) : (
            <div className="log-list-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={queryLoading ? '加载中...' : '暂无匹配的日志'}
              />
            </div>
          )}
        </div>

        {/* Pagination */}
        {queryData && queryData.total > 0 && (
          <div className="log-pagination">
            <Pagination
              current={page}
              pageSize={pageSize}
              total={queryData.total}
              showSizeChanger
              showQuickJumper
              pageSizeOptions={['20', '50', '100', '200']}
              showTotal={(total) => `共 ${total} 条`}
              onChange={(p, ps) => {
                setPage(p)
                setPageSize(ps)
              }}
            />
          </div>
        )}
      </div>
    </div>
  )
}

export default LogCenter
