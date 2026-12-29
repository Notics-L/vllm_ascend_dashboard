import { useMemo, useState } from 'react'
import { Alert, Button, Empty, Input, Select, Space, Table, Tag, Tooltip, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { ReloadOutlined } from '@ant-design/icons'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { LoadingState, RefreshProgress } from '../../components/LoadingFeedback'
import { SegmentedRatioBar, type SegmentedRatioSegment } from '../../components/charts/primitives'
import { useChartPalette } from '../../utils/chartPalette'
import {
  listRunnerJobFeed,
  type RunnerJob,
  type RunnerJobFilters,
} from '../../services/runnerMonitoring'
import { formatDuration, formatTime, JobDetailLink, JobStatusTag, RunnerLink, TimeText } from './shared'

const { Text } = Typography

type WaitBucketKey = 'lt5' | 'm5_30' | 'm30_60' | 'gt60'

const WAIT_BUCKETS: Array<{
  key: WaitBucketKey
  label: string
  tone: 'info' | 'brand' | 'warning' | 'danger'
  cssFill: string
  cssSurface: string
  cssBorder: string
  cssInk: string
  matches: (seconds: number) => boolean
}> = [
  {
    key: 'lt5',
    label: '< 5m',
    tone: 'info',
    cssFill: 'var(--info-fill)',
    cssSurface: 'var(--info-surface)',
    cssBorder: 'var(--info-border)',
    cssInk: 'var(--info-ink)',
    matches: (s) => s < 300,
  },
  {
    key: 'm5_30',
    label: '5–30m',
    tone: 'brand',
    cssFill: 'var(--brand-600)',
    cssSurface: 'var(--brand-50)',
    cssBorder: 'var(--brand-200)',
    cssInk: 'var(--brand-700)',
    matches: (s) => s >= 300 && s < 1800,
  },
  {
    key: 'm30_60',
    label: '30–60m',
    tone: 'warning',
    cssFill: 'var(--warning-fill)',
    cssSurface: 'var(--warning-surface)',
    cssBorder: 'var(--warning-border)',
    cssInk: 'var(--warning-ink)',
    matches: (s) => s >= 1800 && s < 3600,
  },
  {
    key: 'gt60',
    label: '> 60m',
    tone: 'danger',
    cssFill: 'var(--danger-fill)',
    cssSurface: 'var(--danger-surface)',
    cssBorder: 'var(--danger-border)',
    cssInk: 'var(--danger-ink)',
    matches: (s) => s >= 3600,
  },
]

function isQueuedStatus(status?: string | null): boolean {
  return status === 'queued' || status === 'waiting' || status === 'pending'
}

const SingleLineText = ({
  text,
  strong = false,
  secondary = false,
}: {
  text: string
  strong?: boolean
  secondary?: boolean
}) => (
  <Tooltip title={text}>
    <Text
      strong={strong}
      type={secondary ? 'secondary' : undefined}
      style={{
        display: 'block',
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </Text>
  </Tooltip>
)

const statusOptions = [
  { value: 'queued', label: '排队中' },
  { value: 'in_progress', label: '运行中' },
  { value: 'completed', label: '已完成' },
  { value: 'all', label: '全部活跃状态' },
]

export default function JobsTab({
  active,
  initialFilters,
}: {
  active: boolean
  initialFilters: RunnerJobFilters
}) {
  const palette = useChartPalette()
  const [filters, setFilters] = useState<RunnerJobFilters>({
    status: initialFilters.status || 'queued',
    repository: initialFilters.repository,
    pool: initialFilters.pool,
    limit: 200,
  })
  const [repoInput, setRepoInput] = useState(initialFilters.repository || '')
  const [poolInput, setPoolInput] = useState(initialFilters.pool || '')
  const [waitBucket, setWaitBucket] = useState<WaitBucketKey | null>(null)
  const [hoveredBucket, setHoveredBucket] = useState<WaitBucketKey | null>(null)

  const { data = [], isLoading, isFetching, isPlaceholderData, dataUpdatedAt, error, refetch } = useQuery({
    queryKey: ['runner-jobs-feed', filters],
    queryFn: () => listRunnerJobFeed(filters),
    refetchInterval: active && filters.status !== 'completed' ? 20_000 : false,
    placeholderData: keepPreviousData,
  })

  const { queuedCount, runningCount, p90Wait, maxWait, bucketCounts } = useMemo(() => {
    const queued = data.filter(job => isQueuedStatus(job.status))
    const running = data.filter(job => job.status === 'in_progress').length
    const waitValues = queued
      .map(job => job.waiting_seconds)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
      .sort((a, b) => a - b)

    const counts: Record<WaitBucketKey, number> = {
      lt5: 0,
      m5_30: 0,
      m30_60: 0,
      gt60: 0,
    }
    for (const sec of waitValues) {
      const found = WAIT_BUCKETS.find(bucket => bucket.matches(sec))
      if (found) counts[found.key] += 1
    }

    const max = waitValues.length > 0 ? waitValues[waitValues.length - 1] : null
    const p90 =
      waitValues.length > 0
        ? waitValues[Math.min(waitValues.length - 1, Math.ceil(waitValues.length * 0.9) - 1)]
        : null

    return {
      queuedCount: queued.length,
      runningCount: running,
      p90Wait: p90,
      maxWait: max,
      bucketCounts: counts,
    }
  }, [data])

  const bucketSegments: SegmentedRatioSegment[] = useMemo(() => {
    const toneColorMap: Record<WaitBucketKey, string> = {
      lt5: palette.info,
      m5_30: palette.brand,
      m30_60: palette.warning,
      gt60: palette.danger,
    }
    return WAIT_BUCKETS.map(bucket => ({
      key: bucket.key,
      label: bucket.label,
      value: bucketCounts[bucket.key],
      color: toneColorMap[bucket.key],
      tone: bucket.tone,
      title: `等待 ${bucket.label}: ${bucketCounts[bucket.key]} 个任务`,
    }))
  }, [bucketCounts, palette])

  const displayedJobs = useMemo(() => {
    if (!waitBucket) return data
    const matcher = WAIT_BUCKETS.find(bucket => bucket.key === waitBucket)?.matches
    if (!matcher) return data
    return data.filter(
      job =>
        isQueuedStatus(job.status) &&
        typeof job.waiting_seconds === 'number' &&
        Number.isFinite(job.waiting_seconds) &&
        matcher(job.waiting_seconds),
    )
  }, [data, waitBucket])

  const updateFilter = (key: keyof RunnerJobFilters, value?: string) => {
    setWaitBucket(null)
    setFilters(prev => ({ ...prev, [key]: value || undefined }))
  }

  const toggleBucket = (key: WaitBucketKey) => {
    setWaitBucket(prev => (prev === key ? null : key))
  }

  const totalBucketed = bucketCounts.lt5 + bucketCounts.m5_30 + bucketCounts.m30_60 + bucketCounts.gt60
  const lastUpdatedText = dataUpdatedAt ? formatTime(new Date(dataUpdatedAt).toISOString()) : '-'

  const columns: ColumnsType<RunnerJob> = [
    {
      title: '仓库 / Job',
      key: 'job',
      width: 360,
      render: (_, record) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, width: '100%' }}>
          <RunnerLink repository={record.repository} />
          <SingleLineText text={record.job_name || record.workflow_name || '-'} strong />
          {record.workflow_name && record.workflow_name !== record.job_name && (
            <SingleLineText text={record.workflow_name} secondary />
          )}
          {record.hardware && <Tag bordered={false}>{record.hardware}</Tag>}
        </div>
      ),
    },
    {
      title: 'Runs-on 标签',
      dataIndex: 'runner_labels',
      width: 250,
      render: (labels: string[]) => (
        <Space wrap size={2}>
          {(labels || []).slice(0, 4).map(label => <Tag key={label}>{label}</Tag>)}
          {(labels || []).length > 4 && (
            <Tooltip title={(labels || []).join('\n')}>
              <Tag>+{(labels || []).length - 4}</Tag>
            </Tooltip>
          )}
          {!(labels || []).length && <Text type="secondary">-</Text>}
        </Space>
      ),
    },
    {
      title: '可路由到',
      key: 'targets',
      width: 210,
      render: (_, record) => (
        <Space direction="vertical" size={2}>
          <Space wrap size={2}>
            {(record.target_clusters || []).map(cluster => <Tag key={cluster} color="blue">{cluster}</Tag>)}
            {!(record.target_clusters || []).length && <Text type="secondary">未匹配到台账路由</Text>}
          </Space>
          {(record.chip_types || []).length > 0 && (
            <Text type="secondary">{(record.chip_types || []).join(' / ')}</Text>
          )}
        </Space>
      ),
    },
    {
      title: '资源池',
      dataIndex: 'pool',
      width: 190,
      ellipsis: true,
      render: (value: string | null) => value || '-',
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string | null) => <JobStatusTag status={value} />,
    },
    {
      title: '等待 / 开始时间',
      key: 'waiting',
      width: 160,
      render: (_, record) => {
        if (isQueuedStatus(record.status)) {
          const sec = record.waiting_seconds ?? 0
          const waitColor =
            sec >= 3600
              ? 'var(--danger-ink)'
              : sec >= 1800
                ? 'var(--warning-ink)'
                : 'var(--text-secondary)'
          return (
            <Text style={{ color: waitColor, fontWeight: sec >= 1800 ? 600 : 400, fontVariantNumeric: 'tabular-nums' }}>
              已等待 {formatDuration(record.waiting_seconds)}
            </Text>
          )
        }
        return (
          <Space direction="vertical" size={0}>
            <TimeText value={record.started_at} relative />
            {record.duration_seconds !== null && record.duration_seconds !== undefined && (
              <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
                耗时 {formatDuration(record.duration_seconds)}
              </Text>
            )}
          </Space>
        )
      },
    },
    {
      title: '操作',
      width: 140,
      fixed: 'right',
      render: (_, record) => (
        <Space size={8}>
          {record.detail_url && <JobDetailLink to={record.detail_url}>看板详情</JobDetailLink>}
          {record.job_url && <a href={record.job_url} target="_blank" rel="noreferrer">GitHub</a>}
        </Space>
      ),
    },
  ]

  const p90ToneClass =
    p90Wait !== null && p90Wait >= 3600
      ? 'ws-kpi-item--danger'
      : p90Wait !== null && p90Wait >= 1800
        ? 'ws-kpi-item--warning'
        : 'ws-kpi-item--quiet'

  const maxToneClass =
    maxWait !== null && maxWait >= 3600
      ? 'ws-kpi-item--danger'
      : maxWait !== null && maxWait >= 1800
        ? 'ws-kpi-item--warning'
        : 'ws-kpi-item--quiet'

  return (
    <div className="ws-stack">
      <section className="ws-kpi-band ws-kpi-band--cols-5" aria-label="队列概况">
        <div className={`ws-kpi-item ${queuedCount > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>当前列表排队</span>
          </span>
          <span className="ws-kpi-value">{isLoading && !data.length ? '—' : queuedCount}</span>
          <span className="ws-kpi-meta">含等待调度任务</span>
        </div>

        <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>当前列表运行中</span>
          </span>
          <span className="ws-kpi-value">{isLoading && !data.length ? '—' : runningCount}</span>
          <span className="ws-kpi-meta">正在执行</span>
        </div>

        <div className={`ws-kpi-item ${p90ToneClass}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>P90 等待</span>
          </span>
          <span className="ws-kpi-value">
            {isLoading && !data.length ? '—' : p90Wait !== null ? formatDuration(p90Wait) : '-'}
          </span>
          <span className="ws-kpi-meta">90% 排队任务在此以内</span>
        </div>

        <div className={`ws-kpi-item ${maxToneClass}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>最长等待</span>
          </span>
          <span className="ws-kpi-value">
            {isLoading && !data.length ? '—' : maxWait !== null ? formatDuration(maxWait) : '-'}
          </span>
          <span className="ws-kpi-meta">队列尾部最大时长</span>
        </div>

        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">最近刷新</span>
          <span className="ws-kpi-value" style={{ fontSize: 15, lineHeight: 1.5 }}>
            {isLoading && !data.length ? '—' : lastUpdatedText}
          </span>
          <span className="ws-kpi-meta">
            {filters.status !== 'completed' ? '每 20s 自动更新' : '手动刷新'}
          </span>
        </div>
      </section>

      {filters.status !== 'completed' && (
        <section className="ws-section-card ws-section-card--compact" aria-label="排队等待时长分桶">
          <div className="ws-section-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Text strong style={{ fontSize: 13 }}>等待时长分桶</Text>
                <div style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  {WAIT_BUCKETS.map(bucket => {
                    const count = bucketCounts[bucket.key]
                    const isSelected = waitBucket === bucket.key
                    const isHovered = hoveredBucket === bucket.key
                    const isQuiet = count === 0 && !isSelected
                    return (
                      <button
                        key={bucket.key}
                        type="button"
                        aria-pressed={isSelected}
                        disabled={count === 0 && !isSelected}
                        onClick={() => toggleBucket(bucket.key)}
                        onMouseEnter={() => setHoveredBucket(bucket.key)}
                        onMouseLeave={() => setHoveredBucket(null)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '2px 10px',
                          borderRadius: 999,
                          fontSize: 12,
                          lineHeight: '20px',
                          fontVariantNumeric: 'tabular-nums',
                          cursor: count === 0 && !isSelected ? 'default' : 'pointer',
                          background: isSelected || isHovered ? bucket.cssSurface : 'var(--surface-subtle)',
                          border: `1px solid ${isSelected ? bucket.cssFill : isHovered ? bucket.cssBorder : 'var(--border-subtle)'}`,
                          color: isQuiet ? 'var(--text-tertiary)' : isSelected ? bucket.cssInk : 'var(--text-secondary)',
                          fontWeight: isSelected ? 600 : 500,
                          opacity: isQuiet ? 0.72 : 1,
                          transition: 'border-color 120ms ease, background-color 120ms ease, opacity 120ms ease',
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: '50%',
                            background: bucket.cssFill,
                            flex: 'none',
                          }}
                        />
                        <span>{bucket.label}</span>
                        <strong style={{ color: isQuiet ? 'var(--text-tertiary)' : 'var(--text-primary)' }}>
                          {count}
                        </strong>
                      </button>
                    )
                  })}
                </div>
              </div>
              {waitBucket && (
                <Button size="small" type="link" onClick={() => setWaitBucket(null)} style={{ paddingInline: 4 }}>
                  清除分桶筛选
                </Button>
              )}
            </div>
            {totalBucketed > 0 && (
              <SegmentedRatioBar
                segments={bucketSegments}
                height={18}
                activeKey={waitBucket ?? hoveredBucket}
                onHover={(key) => setHoveredBucket(key as WaitBucketKey | null)}
                onSelect={(key) => toggleBucket(key as WaitBucketKey)}
                ariaLabel="排队任务等待时长分桶分布"
              />
            )}
          </div>
        </section>
      )}

      <section className="ws-command-bar ws-command-bar--subtle" aria-label="队列与任务筛选">
        <div className="ws-command-bar__start">
          <Select
            style={{ width: 150 }}
            value={filters.status}
            onChange={value => updateFilter('status', value)}
            options={statusOptions}
          />
          <Input.Search
            allowClear
            placeholder="仓库"
            style={{ width: 230 }}
            value={repoInput}
            onChange={event => {
              setRepoInput(event.target.value)
              if (!event.target.value.trim()) updateFilter('repository')
            }}
            onSearch={value => {
              setRepoInput(value.trim())
              updateFilter('repository', value.trim())
            }}
          />
          <Input.Search
            allowClear
            placeholder="资源池"
            style={{ width: 190 }}
            value={poolInput}
            onChange={event => {
              setPoolInput(event.target.value)
              if (!event.target.value.trim()) updateFilter('pool')
            }}
            onSearch={value => {
              setPoolInput(value.trim())
              updateFilter('pool', value.trim())
            }}
          />
          {(filters.status !== 'queued' || filters.repository || filters.pool || waitBucket) && (
            <Button
              onClick={() => {
                setRepoInput('')
                setPoolInput('')
                setWaitBucket(null)
                setFilters({ status: 'queued', limit: 200 })
              }}
            >
              重置筛选
            </Button>
          )}
        </div>
        <div className="ws-command-bar__end">
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {waitBucket ? `分桶筛选 ${displayedJobs.length} / ${data.length} 条` : `当前返回 ${data.length} 条`}
          </Text>
          <Button icon={<ReloadOutlined />} loading={isFetching} onClick={() => refetch()}>刷新</Button>
        </div>
      </section>

      <section
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
        aria-label="队列与任务列表"
        aria-busy={isFetching}
      >
        {isFetching && !isLoading && <RefreshProgress label="正在刷新任务队列" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">队列与任务</h2>
          </div>
          <div className="ws-section-actions">
            <Text type="secondary">等待时间按任务进入 GitHub 队列的时刻计算</Text>
          </div>
        </div>
        <div className="ws-section-body">
          {error ? (
            <div style={{ padding: 16 }}>
              <Alert type="error" showIcon message="任务数据加载失败" description={(error as Error).message} />
            </div>
          ) : isLoading && data.length === 0 ? (
            <LoadingState layout="section" label="正在加载任务队列…" />
          ) : (
            <div className={`ws-table-scroll${isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="队列与任务数据表">
              <Table<RunnerJob>
                rowKey="job_id"
                size="small"
                dataSource={displayedJobs}
                columns={columns}
                scroll={displayedJobs.length > 0 ? { x: 1380 } : undefined}
                pagination={{ pageSize: 20, showSizeChanger: true, style: { paddingInline: 16, marginBlock: 12 } }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        waitBucket
                          ? '该等待时长分桶内暂无任务'
                          : filters.status === 'queued'
                            ? '当前没有排队的 NPU Job'
                            : '当前筛选条件下没有任务'
                      }
                    />
                  ),
                }}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
