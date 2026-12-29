import { useId, useMemo } from 'react'
import { Alert, Empty, Table, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useQuery } from '@tanstack/react-query'
import { LoadingState, RefreshProgress } from '../../components/LoadingFeedback'
import { SegmentedRatioBar } from '../../components/charts/primitives'
import { useChartPalette, type ChartPalette } from '../../utils/chartPalette'
import {
  getRunnerOverview,
  getRunnerTrend,
  type RunnerClusterHealth,
  type RunnerGroupSummary,
  type RunnerTrendPoint,
} from '../../services/runnerMonitoring'
import { CollectionNotice, formatDuration, HealthTag, TimeText } from './shared'

const { Text } = Typography

const tabularCell = () => ({ style: { fontVariantNumeric: 'tabular-nums' } })

const SummaryTable = ({
  title,
  data,
  nameLabel,
  onSelect,
  compact = false,
  showQueued = true,
}: {
  title: string
  data: RunnerGroupSummary[]
  nameLabel: string
  onSelect: (name: string) => void
  compact?: boolean
  showQueued?: boolean
}) => {
  const columns: ColumnsType<RunnerGroupSummary> = [
    { title: nameLabel, dataIndex: 'name', ellipsis: true },
    { title: '活跃', dataIndex: 'active', width: 68, align: 'right', onCell: tabularCell },
    { title: '运行', dataIndex: 'busy', width: 68, align: 'right', onCell: tabularCell },
    { title: '空闲', dataIndex: 'idle', width: 68, align: 'right', onCell: tabularCell },
    { title: '等待', dataIndex: 'pending', width: 68, align: 'right', onCell: tabularCell },
    ...(showQueued
      ? [{ title: '排队', dataIndex: 'queued_jobs' as const, width: 68, align: 'right' as const, onCell: tabularCell }]
      : []),
    {
      title: '忙碌率',
      dataIndex: 'utilization',
      width: 92,
      align: 'right',
      onCell: tabularCell,
      render: (value: number) => `${Number(value || 0).toFixed(1)}%`,
    },
  ]
  return (
    <section
      className={`ws-section-card ws-section-card--flush${compact ? ' ws-section-card--compact' : ''}`}
      style={{ height: '100%' }}
      aria-label={title}
    >
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <h3 className="ws-section-title">{title}</h3>
        </div>
        <div className="ws-section-actions">
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>{data.length} 项</Text>
        </div>
      </div>
      <div className="ws-section-body">
        {data.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" style={{ padding: '20px 0' }} />
        ) : (
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label={title}>
            <Table<RunnerGroupSummary>
              rowKey="name"
              size="small"
              dataSource={data}
              columns={columns}
              pagination={false}
              scroll={{ x: 620 }}
              onRow={record => ({
                onClick: () => onSelect(record.name),
                style: { cursor: 'pointer' },
              })}
            />
          </div>
        )}
      </div>
    </section>
  )
}

const ClusterHealthPanel = ({ health }: { health: RunnerClusterHealth[] }) => {
  const columns: ColumnsType<RunnerClusterHealth> = [
    {
      title: '集群',
      dataIndex: 'cluster_name',
      ellipsis: true,
      render: (name: string) => <Text strong>{name}</Text>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 120,
      render: (status: string) => <HealthTag status={status} />,
    },
    {
      title: 'Runner',
      dataIndex: 'instance_count',
      width: 72,
      align: 'right',
      onCell: tabularCell,
    },
    {
      title: '最近成功',
      dataIndex: 'last_success_at',
      width: 120,
      render: value => <TimeText value={value} relative />,
    },
    {
      title: '耗时',
      dataIndex: 'duration_ms',
      width: 78,
      align: 'right',
      onCell: tabularCell,
      render: (value: number) => formatDuration(Math.round((value || 0) / 1000)),
    },
  ]
  return (
    <section
      className="ws-section-card ws-section-card--compact"
      style={{ height: '100%' }}
      aria-label="集群采集状态"
    >
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <h2 className="ws-section-title">集群采集状态</h2>
        </div>
        <div className="ws-section-actions">
          <Text type="secondary">
            {health.filter(item => item.status === 'ok').length} / {health.length} 正常
          </Text>
        </div>
      </div>
      <div className="ws-section-body">
        {health.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无集群配置" style={{ padding: '24px 0' }} />
        ) : (
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="集群采集状态">
            <Table<RunnerClusterHealth>
              rowKey="cluster_name"
              size="small"
              dataSource={health}
              columns={columns}
              pagination={false}
              scroll={{ x: 500 }}
            />
          </div>
        )}
      </div>
    </section>
  )
}

interface RunnerTrendTooltipProps {
  active?: boolean
  payload?: Array<{ payload?: RunnerTrendPoint }>
  palette: ChartPalette
}

const RunnerTrendTooltipContent = ({ active, payload, palette }: RunnerTrendTooltipProps) => {
  if (!active || !payload?.length || !payload[0].payload) return null
  const pt = payload[0].payload
  const util = Number(pt.utilization || 0)
  const utilColor = util >= 90 ? palette.danger : util >= 75 ? palette.warning : palette.brand
  const rows = [
    { label: '运行中', value: pt.busy ?? 0, color: palette.brand },
    { label: '空闲', value: pt.idle ?? 0, color: palette.neutral },
    { label: '等待调度', value: pt.pending ?? 0, color: palette.warning },
    { label: '排队 Job', value: pt.queued_jobs ?? 0, color: palette.danger },
  ]
  return (
    <div
      style={{
        background: palette.tooltipBg,
        border: `1px solid ${palette.tooltipBorder}`,
        borderRadius: 10,
        padding: '10px 12px',
        color: palette.text,
        boxShadow: palette.isDark
          ? '0 10px 28px rgba(3, 8, 20, 0.45)'
          : '0 10px 28px rgba(15, 23, 42, 0.10)',
        fontVariantNumeric: 'tabular-nums',
        minWidth: 186,
      }}
    >
      <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 6 }}>
        {new Date(pt.captured_at).toLocaleString('zh-CN', { hour12: false })}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          paddingBottom: 6,
          marginBottom: 6,
          borderBottom: `1px solid ${palette.grid}`,
          fontSize: 12,
        }}
      >
        <span style={{ color: palette.textSecondary }}>忙碌率</span>
        <strong style={{ color: utilColor, fontSize: 13 }}>{util.toFixed(1)}%</strong>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
        {rows.map(row => (
          <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: palette.textSecondary }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: row.color, flexShrink: 0 }} />
              {row.label}
            </span>
            <strong>{row.value}</strong>
          </div>
        ))}
      </div>
    </div>
  )
}

const RunnerTrendChart = ({ active }: { active: boolean }) => {
  const palette = useChartPalette()
  const rawId = useId().replace(/:/g, '')
  const busyGradId = `runner-busy-${rawId}`
  const idleGradId = `runner-idle-${rawId}`
  const pendingGradId = `runner-pending-${rawId}`
  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['runner-trend', 24],
    queryFn: () => getRunnerTrend(24),
    refetchInterval: active ? 60_000 : false,
  })
  const points = data?.points || []
  const latestPoint = points.length > 0 ? points[points.length - 1] : null
  const latestUtil = latestPoint ? Number(latestPoint.utilization || 0) : null
  const utilTagColor = latestUtil === null
    ? 'default'
    : latestUtil >= 90
      ? 'red'
      : latestUtil >= 75
        ? 'orange'
        : 'blue'

  return (
    <section
      className="ws-section-card ws-section-card--compact"
      style={{ position: 'relative', height: '100%' }}
      aria-label="24 小时 Runner 趋势"
      aria-busy={isFetching}
    >
      {isFetching && !isLoading && <RefreshProgress label="正在刷新 Runner 趋势" />}
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <h2 className="ws-section-title">24 小时 Runner 容量与排队趋势</h2>
        </div>
        {points.length > 0 && (
          <div className="ws-section-actions" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {latestUtil !== null && (
              <Tag bordered={false} color={utilTagColor} style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>
                忙碌率 {latestUtil.toFixed(1)}%
              </Tag>
            )}
            <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {points.length} 个采样点
            </Text>
          </div>
        )}
      </div>
      <div className="ws-section-body">
        {isLoading ? (
          <LoadingState label="正在加载 Runner 趋势…" layout="section" />
        ) : points.length === 0 ? (
          <div className="ws-empty-state">
            <Empty description="暂无快照数据，系统每 5 分钟采集一次" />
          </div>
        ) : (
          <div className="ws-chart-stage">
            <ResponsiveContainer width="100%" height={280}>
              <ComposedChart data={points} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
                <defs>
                  <linearGradient id={busyGradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={palette.brand} stopOpacity={palette.isDark ? 0.42 : 0.32} />
                    <stop offset="95%" stopColor={palette.brand} stopOpacity={palette.isDark ? 0.14 : 0.08} />
                  </linearGradient>
                  <linearGradient id={idleGradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={palette.neutral} stopOpacity={palette.isDark ? 0.24 : 0.18} />
                    <stop offset="95%" stopColor={palette.neutral} stopOpacity={0.04} />
                  </linearGradient>
                  <linearGradient id={pendingGradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={palette.warning} stopOpacity={palette.isDark ? 0.4 : 0.3} />
                    <stop offset="95%" stopColor={palette.warning} stopOpacity={0.08} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={palette.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="captured_at"
                  tickFormatter={(value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                  tick={{ fill: palette.textTertiary, fontSize: 11 }}
                  axisLine={{ stroke: palette.axis }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: palette.textTertiary, fontSize: 11 }}
                  axisLine={{ stroke: palette.axis }}
                  tickLine={false}
                />
                <RechartsTooltip
                  content={<RunnerTrendTooltipContent palette={palette} />}
                  cursor={{ stroke: palette.axis, strokeDasharray: '3 3' }}
                />
                <Legend wrapperStyle={{ color: palette.textSecondary, fontSize: 12 }} />
                <Area
                  type="monotone"
                  dataKey="busy"
                  name="运行中"
                  stackId="fleet"
                  stroke={palette.brand}
                  strokeWidth={1.75}
                  fill={`url(#${busyGradId})`}
                  dot={false}
                />
                <Area
                  type="monotone"
                  dataKey="idle"
                  name="空闲"
                  stackId="fleet"
                  stroke={palette.neutral}
                  strokeWidth={1.25}
                  fill={`url(#${idleGradId})`}
                  dot={false}
                />
                <Area
                  type="monotone"
                  dataKey="pending"
                  name="等待调度"
                  stackId="fleet"
                  stroke={palette.warning}
                  strokeWidth={1.5}
                  fill={`url(#${pendingGradId})`}
                  dot={false}
                />
                <Line
                  type="stepAfter"
                  dataKey="queued_jobs"
                  name="排队 Job"
                  stroke={palette.danger}
                  strokeWidth={2.2}
                  dot={false}
                  activeDot={{ r: 4, fill: palette.danger, stroke: palette.surface, strokeWidth: 2 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  )
}

export default function OverviewTab({
  active,
  onNavigate,
  onOpenCollection,
}: {
  active: boolean
  onNavigate: (tab: string, params?: Record<string, string>) => void
  onOpenCollection: () => void
}) {
  const palette = useChartPalette()
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['runner-overview'],
    queryFn: getRunnerOverview,
    refetchInterval: active ? 20_000 : false,
  })
  const totals = data?.totals || {}
  const pendingCount = totals.pending || 0
  const queuedCount = totals.queued_jobs || 0
  const offlineCount = totals.offline || 0
  const busyCount = totals.busy || 0
  const idleCount = totals.idle || 0
  const activeCount = totals.active || 0
  const poolsCount = totals.pools || 0

  const fleetSegments = useMemo(
    () => [
      { key: 'busy', label: '运行中', value: busyCount, color: palette.brand, tone: 'brand' },
      { key: 'idle', label: '空闲', value: idleCount, color: palette.neutral, tone: 'neutral' },
      { key: 'pending', label: '等待调度', value: pendingCount, color: palette.warning, tone: 'warning' },
      { key: 'offline', label: '离线', value: offlineCount, color: palette.danger, tone: 'danger' },
    ],
    [busyCount, idleCount, offlineCount, palette.brand, palette.danger, palette.neutral, palette.warning, pendingCount],
  )

  const fleetTotal = busyCount + idleCount + pendingCount + offlineCount
  const showPlaceholder = isLoading && !data

  if (error) {
    return <Alert type="error" showIcon message="Runner 总览加载失败" description={(error as Error).message} />
  }

  return (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={isFetching}>
      {isFetching && !isLoading && <RefreshProgress label="正在刷新 Runner 总览" />}

      <section className="ws-kpi-band ws-kpi-band--cols-7" aria-label="Runner 运行总览指标">
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">活跃 Runner</span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : activeCount}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            运行中
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : busyCount}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" style={{ background: 'var(--neutral-fill)' }} aria-hidden="true" />
            空闲
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : idleCount}</span>
        </div>
        <div className={`ws-kpi-item ws-kpi-item--warning${pendingCount > 0 ? '' : ' ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            等待调度
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : pendingCount}</span>
        </div>
        <div className={`ws-kpi-item ws-kpi-item--danger${queuedCount > 0 ? '' : ' ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            排队 Job
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : queuedCount}</span>
        </div>
        <div className={`ws-kpi-item ws-kpi-item--danger${offlineCount > 0 ? '' : ' ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            离线
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : offlineCount}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">实时资源池</span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : poolsCount}</span>
        </div>
      </section>

      {fleetTotal > 0 && (
        <section className="ws-section-card ws-section-card--compact" aria-label="集群 Runner 状态构成">
          <div style={{ padding: '12px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <Text strong style={{ fontSize: 13 }}>集群 Runner 状态分布</Text>
              <div style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, fontSize: 12, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                {fleetSegments.map(seg => (
                  <span key={seg.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: seg.color }} aria-hidden="true" />
                    <span>{seg.label}</span>
                    <strong style={{ color: 'var(--text-primary)' }}>{seg.value}</strong>
                  </span>
                ))}
              </div>
            </div>
            <SegmentedRatioBar
              segments={fleetSegments}
              height={18}
              minSlicePx={6}
              inlineLabelMinPct={12}
              onSelect={key => onNavigate('instances', { status: key })}
              ariaLabel="集群 Runner 状态占比分布（点击分段筛选实例）"
            />
          </div>
        </section>
      )}

      <CollectionNotice health={data?.cluster_health || []} onOpenCollection={onOpenCollection} />

      <section className="ws-bento-7-5" aria-label="Runner 趋势与采集状态">
        <RunnerTrendChart active={active} />
        <ClusterHealthPanel health={data?.cluster_health || []} />
      </section>

      <section className="ws-bento-2col" aria-label="集群与资源池分布">
        <SummaryTable
          title="按集群分布"
          data={data?.by_cluster || []}
          nameLabel="集群"
          showQueued={false}
          onSelect={name => onNavigate('instances', { cluster: name })}
        />
        <SummaryTable
          title="按资源池分布"
          data={data?.by_pool || []}
          nameLabel="资源池"
          onSelect={name => onNavigate('instances', { label: name })}
        />
      </section>

      <section className="ws-bento-2col" aria-label="忙碌与排队资源池">
        <SummaryTable
          title="最忙资源池"
          data={data?.top_busy_pools || []}
          nameLabel="资源池"
          compact
          onSelect={name => onNavigate('instances', { label: name })}
        />
        <SummaryTable
          title="排队最多资源池"
          data={data?.top_queue_pools || []}
          nameLabel="资源池"
          compact
          onSelect={name => onNavigate('jobs', { pool: name })}
        />
      </section>
    </div>
  )
}
