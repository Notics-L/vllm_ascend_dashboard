import { useEffect, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { Alert, Button, Descriptions, Drawer, Empty, Input, Progress, Select, Space, Statistic, Table, Tabs, Tag, Tooltip, Typography, message } from 'antd'
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip as RechartsTooltip, XAxis, YAxis } from 'recharts'
import { useChartPalette, chartTooltipStyle } from '../utils/chartPalette'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { Link, useSearchParams } from 'react-router-dom'
import ResourceInventoryTab from './resource-inventory/ResourceInventoryTab'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  RunnerInstance,
  RunnerJobFilters,
  RunnerInstanceFilters,
  RunnerAlert,
  RunnerCapacityItem,
  RunnerGroupSummary,
  RunnerJob,
  RunnerRepositoryPool,
  getRunnerOverview,
  getRunnerAlerts,
  getRunnerCapacity,
  getRunnerCrdSample,
  getRunnerDataQuality,
  getRunnerPools,
  getRunnerTrend,
  listRunnerInstances,
  listRunnerJobFeed,
  listRunnerJobs,
} from '../services/runnerMonitoring'

const { Text } = Typography

const STATUS_META: Record<string, { color: string; label: string }> = {
  idle: { color: 'green', label: '空闲' },
  busy: { color: 'blue', label: '忙碌' },
  offline: { color: 'red', label: '离线' },
  unknown: { color: 'default', label: '未知' },
}

const StatusTag = ({ status }: { status: string }) => {
  const meta = STATUS_META[status] || STATUS_META.unknown
  return <Tag color={meta.color}>{meta.label}</Tag>
}

const formatTime = (value?: string | null) => {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

const RunnerDetailDrawer = ({
  runner,
  onClose,
}: {
  runner: RunnerInstance | null
  onClose: () => void
}) => {
  const { data: jobs = [], isLoading } = useQuery({
    queryKey: ['runner-jobs', runner?.runner_name],
    queryFn: () => listRunnerJobs(runner?.runner_name || ''),
    enabled: Boolean(runner?.runner_name),
    staleTime: 30_000,
  })

  const columns: ColumnsType<RunnerJob> = [
    { title: 'Job', dataIndex: 'job_name', ellipsis: true },
    { title: 'Workflow', dataIndex: 'workflow_name', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'conclusion',
      width: 100,
      render: (conclusion: string | null, record) => (
        <Tag color={conclusion === 'success' ? 'green' : conclusion ? 'red' : 'blue'}>
          {conclusion || record.status || '-'}
        </Tag>
      ),
    },
    {
      title: '耗时',
      dataIndex: 'duration_seconds',
      width: 90,
      align: 'right',
      render: value => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value ? `${value}s` : '-'}</span>,
    },
    {
      title: '开始时间',
      dataIndex: 'started_at',
      width: 180,
      render: value => formatTime(value),
    },
    {
      title: '操作',
      width: 120,
      render: (_, record) => (
        <Space size={4}>
          {record.detail_url && <Link to={record.detail_url}>详情</Link>}
          {record.job_url && <a href={record.job_url} target="_blank" rel="noreferrer">GitHub</a>}
        </Space>
      ),
    },
  ]

  return (
    <Drawer
      open={Boolean(runner)}
      onClose={onClose}
      width={760}
      title={runner ? `Runner · ${runner.runner_name}` : 'Runner 详情'}
    >
      {runner && (
        <Space direction="vertical" size="large" style={{ width: '100%' }}>
          <Descriptions column={2} size="small" bordered>
            <Descriptions.Item label="状态"><StatusTag status={runner.status} /></Descriptions.Item>
            <Descriptions.Item label="资源池">{runner.pool_name || '-'}</Descriptions.Item>
            <Descriptions.Item label="集群">{runner.cluster_name}</Descriptions.Item>
            <Descriptions.Item label="命名空间">{runner.namespace || '-'}</Descriptions.Item>
            <Descriptions.Item label="Pod">{runner.pod_name || '-'}</Descriptions.Item>
            <Descriptions.Item label="节点">{runner.node_name || '-'}</Descriptions.Item>
            <Descriptions.Item label="最近心跳">{formatTime(runner.last_seen_at)}</Descriptions.Item>
            <Descriptions.Item label="创建时间">{formatTime(runner.created_at)}</Descriptions.Item>
            <Descriptions.Item label="标签" span={2}>
              <Space wrap size={2}>{runner.runner_labels.map(label => <Tag key={label}>{label}</Tag>)}</Space>
            </Descriptions.Item>
            <Descriptions.Item label="当前 Job" span={2}>
              {runner.current_job ? (
                <Space wrap>
                  <Text>{runner.current_job.repository || '-'}</Text>
                  <Text type="secondary">{runner.current_job.job_name || runner.current_job.workflow_name || '-'}</Text>
                  {runner.current_job.job_url && <a href={runner.current_job.job_url} target="_blank" rel="noreferrer">GitHub Job</a>}
                </Space>
              ) : '-'}
            </Descriptions.Item>
          </Descriptions>
          <section
            style={{
              borderTop: '1px solid var(--hairline, var(--border-subtle))',
              paddingTop: 16,
            }}
            aria-label="最近任务"
          >
            <h3 className="ws-section-title" style={{ marginBottom: 12 }}>最近任务</h3>
            {isLoading && jobs.length === 0 ? (
              <LoadingState layout="section" label="正在加载最近任务…" />
            ) : (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="Runner 最近任务">
                <Table<RunnerJob>
                  rowKey="job_id"
                  size="small"
                  dataSource={jobs}
                  columns={columns}
                  scroll={jobs.length > 0 ? { x: 640 } : undefined}
                  pagination={false}
                />
              </div>
            )}
          </section>
        </Space>
      )}
    </Drawer>
  )
}

function RunnerInstances({
  active,
  filters,
  onFiltersChange,
}: {
  active: boolean
  filters: RunnerInstanceFilters
  onFiltersChange: Dispatch<SetStateAction<RunnerInstanceFilters>>
}) {
  const setFilters = (updater: SetStateAction<RunnerInstanceFilters>) => {
    onFiltersChange(prev => (typeof updater === 'function' ? updater(prev) : updater))
  }
  const [clusterInput, setClusterInput] = useState(filters.cluster || '')
  const [repoInput, setRepoInput] = useState(filters.repository || '')
  const [labelInput, setLabelInput] = useState(filters.label || '')
  const [selected, setSelected] = useState<RunnerInstance | null>(null)
  const [downloading, setDownloading] = useState(false)

  useEffect(() => {
    setClusterInput(filters.cluster || '')
  }, [filters.cluster])

  useEffect(() => {
    setRepoInput(filters.repository || '')
  }, [filters.repository])

  useEffect(() => {
    setLabelInput(filters.label || '')
  }, [filters.label])

  const { data, isLoading, isPlaceholderData, error, refetch, isFetching } = useQuery({
    queryKey: ['runner-instances', filters],
    queryFn: () => listRunnerInstances(filters),
    refetchInterval: active ? 30_000 : false,
    placeholderData: keepPreviousData,
  })

  const downloadSample = async () => {
    setDownloading(true)
    try {
      const payload = await getRunnerCrdSample()
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `runner-crd-sample-${Date.now()}.json`
      link.click()
      URL.revokeObjectURL(url)
      message.success('诊断样例已导出')
    } catch (err) {
      message.error((err as Error).message || '导出失败')
    } finally {
      setDownloading(false)
    }
  }

  const columns: ColumnsType<RunnerInstance> = [
    {
      title: 'Runner',
      dataIndex: 'runner_name',
      width: 220,
      render: (name: string, record) => (
        <Space direction="vertical" size={0}>
          <Text strong>{name}</Text>
          <Text type="secondary">{record.runner_id}</Text>
        </Space>
      ),
    },
    { title: '状态', dataIndex: 'status', width: 90, render: status => <StatusTag status={status} /> },
    { title: '资源池', dataIndex: 'pool_name', width: 220, ellipsis: true, render: value => value || '-' },
    {
      title: '集群',
      dataIndex: 'cluster_name',
      width: 150,
      render: value => <Link to="/resources">{value}</Link>,
    },
    {
      title: '当前 Job',
      key: 'current_job',
      ellipsis: true,
      render: (_, record) => {
        const job = record.current_job
        if (!job) return '-'
        return (
          <Space direction="vertical" size={0}>
            <Text>{job.repository || '-'}</Text>
            <Space size={8}>
              <Text type="secondary" ellipsis>{job.job_name || job.workflow_name || '-'}</Text>
              {job.job_url && <a href={job.job_url} target="_blank" rel="noreferrer">GitHub</a>}
            </Space>
          </Space>
        )
      },
    },
    {
      title: '最近心跳',
      dataIndex: 'last_seen_at',
      width: 180,
      render: value => (
        <Tooltip title={value || ''}>
          <Text type="secondary">{formatTime(value)}</Text>
        </Tooltip>
      ),
    },
  ]

  const totals = data?.totals || {}
  const instances = data?.instances || []

  return (
    <div className="ws-stack">
      <section className="ws-kpi-band ws-kpi-band--cols-6" aria-label="Runner 实例统计">
        <Statistic title="Runner 总数" loading={isLoading && !data} value={totals.total || 0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="空闲" loading={isLoading && !data} value={totals.idle || 0} valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="忙碌" loading={isLoading && !data} value={totals.busy || 0} valueStyle={{ color: 'var(--info-text, var(--brand-text, var(--brand-700)))', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="离线" loading={isLoading && !data} value={totals.offline || 0} valueStyle={{ color: 'var(--status-danger)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="未知" loading={isLoading && !data} value={totals.unknown || 0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="采集时间" loading={isLoading && !data} value={formatTime(data?.generated_at)} valueStyle={{ fontSize: 14, fontVariantNumeric: 'tabular-nums' }} />
      </section>

      {data?.errors && data.errors.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message="部分集群采集失败"
          description={data.errors.map(item => `${item.cluster_name}: ${item.error}`).join('；')}
        />
      )}

      <section className="ws-command-bar ws-command-bar--subtle" aria-label="Runner 实例筛选工具栏">
        <div className="ws-command-bar__start">
          <Select
            allowClear
            placeholder="状态"
            style={{ width: 120 }}
            value={filters.status}
            onChange={value => setFilters(prev => ({ ...prev, status: value }))}
            options={[
              { value: 'idle', label: '空闲' },
              { value: 'busy', label: '忙碌' },
              { value: 'offline', label: '离线' },
              { value: 'unknown', label: '未知' },
            ]}
          />
          <Input.Search
            allowClear
            placeholder="集群"
            style={{ width: 160 }}
            value={clusterInput}
            onChange={e => {
              const value = e.target.value
              setClusterInput(value)
              if (!value.trim()) setFilters(prev => ({ ...prev, cluster: undefined }))
            }}
            onSearch={value => {
              const trimmed = value.trim()
              setClusterInput(trimmed)
              setFilters(prev => ({ ...prev, cluster: trimmed || undefined }))
            }}
          />
          <Input.Search
            allowClear
            placeholder="仓库"
            style={{ width: 220 }}
            value={repoInput}
            onChange={e => {
              const value = e.target.value
              setRepoInput(value)
              if (!value.trim()) setFilters(prev => ({ ...prev, repository: undefined }))
            }}
            onSearch={value => {
              const trimmed = value.trim()
              setRepoInput(trimmed)
              setFilters(prev => ({ ...prev, repository: trimmed || undefined }))
            }}
          />
          <Input.Search
            allowClear
            placeholder="标签"
            style={{ width: 180 }}
            value={labelInput}
            onChange={e => {
              const value = e.target.value
              setLabelInput(value)
              if (!value.trim()) setFilters(prev => ({ ...prev, label: undefined }))
            }}
            onSearch={value => {
              const trimmed = value.trim()
              setLabelInput(trimmed)
              setFilters(prev => ({ ...prev, label: trimmed || undefined }))
            }}
          />
          {(filters.status || filters.cluster || filters.repository || filters.label || clusterInput.trim() || repoInput.trim() || labelInput.trim()) && (
            <Button
              onClick={() => {
                setClusterInput('')
                setRepoInput('')
                setLabelInput('')
                setFilters({})
              }}
            >
              重置筛选
            </Button>
          )}
        </div>
        <div className="ws-command-bar__end">
          <Button icon={<DownloadOutlined />} loading={downloading} onClick={downloadSample}>导出诊断样例</Button>
          <Button icon={<ReloadOutlined />} loading={isFetching} onClick={() => refetch()}>刷新</Button>
        </div>
      </section>

      <section
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
        aria-label="Runner 实例列表卡片"
        aria-busy={isFetching}
      >
        {isFetching && !isLoading && <RefreshProgress label="正在刷新 Runner 实例" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">Runner 实例</h2>
          </div>
          <div className="ws-section-actions">
            <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
              共 {instances.length} 个
            </Text>
          </div>
        </div>
        <div className="ws-section-body">
          {error ? (
            <div style={{ padding: 16 }}>
              <Alert type="error" showIcon message="Runner 数据加载失败" description={(error as Error).message} />
            </div>
          ) : isLoading && !data ? (
            <LoadingState layout="section" label="正在加载 Runner 实例…" />
          ) : (
            <div className={`ws-table-scroll${isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="Runner 实例列表">
              <Table<RunnerInstance>
                rowKey="runner_id"
                size="small"
                dataSource={instances}
                columns={columns}
                scroll={instances.length > 0 ? { x: 1100 } : undefined}
                pagination={{ pageSize: 20, showSizeChanger: true, style: { paddingInline: 16, marginBlock: 12 } }}
                onRow={record => ({ onClick: () => setSelected(record), style: { cursor: 'pointer' } })}
              />
            </div>
          )}
        </div>
      </section>

      <RunnerDetailDrawer runner={selected} onClose={() => setSelected(null)} />
    </div>
  )
}


const tabularCell = () => ({ style: { fontVariantNumeric: 'tabular-nums' } })

const GroupSummaryTable = ({ title, data }: { title: string; data: RunnerGroupSummary[] }) => {
  const columns: ColumnsType<RunnerGroupSummary> = [
    { title: '名称', dataIndex: 'name', ellipsis: true },
    { title: '总数', dataIndex: 'total', width: 80, align: 'right', onCell: tabularCell },
    { title: '空闲', dataIndex: 'idle', width: 80, align: 'right', onCell: tabularCell },
    { title: '忙碌', dataIndex: 'busy', width: 80, align: 'right', onCell: tabularCell },
    { title: '离线', dataIndex: 'offline', width: 80, align: 'right', onCell: tabularCell },
    { title: '未知', dataIndex: 'unknown', width: 80, align: 'right', onCell: tabularCell },
    {
      title: '忙碌率',
      dataIndex: 'utilization',
      width: 100,
      align: 'right',
      onCell: tabularCell,
      render: (value: number) => `${value.toFixed(1)}%`,
    },
  ]
  return (
    <section className="ws-section-card ws-section-card--flush ws-section-card--compact" style={{ height: '100%' }}>
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <h3 className="ws-section-title">{title}</h3>
        </div>
        <div className="ws-section-actions">
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>{data.length} 项</Text>
        </div>
      </div>
      <div className="ws-section-body">
        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label={title}>
          <Table<RunnerGroupSummary>
            rowKey="name"
            size="small"
            dataSource={data}
            columns={columns}
            pagination={false}
            scroll={data.length > 0 ? { x: 640 } : undefined}
          />
        </div>
      </div>
    </section>
  )
}

const RunnerDataQuality = ({ active }: { active: boolean }) => {
  const p = useChartPalette()
  const qualityColor = (value: number) => (value >= 95 ? p.success : value >= 80 ? p.warning : p.danger)
  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['runner-data-quality'],
    queryFn: getRunnerDataQuality,
    refetchInterval: active ? 60_000 : false,
  })

  const metrics = [
    { label: 'Runner 名称', value: data?.runner_name_rate || 0 },
    { label: '状态识别', value: data?.status_known_rate || 0 },
    { label: '资源池识别', value: data?.pool_name_rate || 0 },
    { label: '节点识别', value: data?.node_name_rate || 0 },
    { label: '当前 Job 覆盖', value: data?.current_job_rate || 0 },
    { label: 'Job 链接率', value: data?.job_link_rate || 0 },
    { label: '仓库匹配率', value: data?.repository_match_rate || 0 },
  ]

  return (
    <section
      className="ws-section-card ws-section-card--compact"
      style={{ position: 'relative', height: '100%' }}
      aria-label="数据质量"
      aria-busy={isFetching}
    >
      {isFetching && !isLoading && <RefreshProgress label="正在刷新数据质量" />}
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <h2 className="ws-section-title">数据质量</h2>
        </div>
        <div className="ws-section-actions">
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
            集群采集 {data?.clusters_ok || 0}/{data?.clusters_total || 0}，Runner {data?.runners_total || 0}
          </Text>
        </div>
      </div>
      <div className="ws-section-body">
        {isLoading ? (
          <LoadingState label="正在加载数据质量…" layout="section" />
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(165px, 100%), 1fr))',
              gap: '12px 16px',
            }}
          >
            {metrics.map(metric => (
              <div key={metric.label} style={{ display: 'flex', flexDirection: 'column', gap: 2, minInlineSize: 0 }}>
                <Text type="secondary">{metric.label}</Text>
                <Progress percent={metric.value} strokeColor={qualityColor(metric.value)} size="small" />
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

const RunnerTrendChart = ({ active }: { active: boolean }) => {
  const p = useChartPalette()
  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['runner-trend', 24],
    queryFn: () => getRunnerTrend(24),
    refetchInterval: active ? 60_000 : false,
  })
  const points = data?.points || []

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
          <h2 className="ws-section-title">24 小时 Runner 趋势</h2>
        </div>
        {points.length > 0 && (
          <div className="ws-section-actions">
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
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={points}>
                <CartesianGrid stroke={p.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="captured_at"
                  tickFormatter={(value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                  tick={{ fill: p.textTertiary }}
                  axisLine={{ stroke: p.axis }}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="left"
                  allowDecimals={false}
                  tick={{ fill: p.textTertiary }}
                  axisLine={{ stroke: p.axis }}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  domain={[0, 100]}
                  unit="%"
                  tick={{ fill: p.textTertiary }}
                  axisLine={{ stroke: p.axis }}
                  tickLine={false}
                />
                <RechartsTooltip
                  contentStyle={chartTooltipStyle(p)}
                  labelFormatter={(value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false })}
                />
                <Legend wrapperStyle={{ color: p.textSecondary }} />
                <Line yAxisId="left" type="monotone" dataKey="busy" name="忙碌" stroke={p.brand} dot={false} />
                <Line yAxisId="left" type="monotone" dataKey="idle" name="空闲" stroke={p.success} dot={false} />
                <Line yAxisId="left" type="monotone" dataKey="queued_jobs" name="排队 Job" stroke={p.warning} dot={false} />
                <Line yAxisId="right" type="monotone" dataKey="utilization" name="忙碌率" stroke={p.series[2]} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  )
}

function RunnerOverview({ active }: { active: boolean }) {
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['runner-overview'],
    queryFn: getRunnerOverview,
    refetchInterval: active ? 30_000 : false,
  })
  const totals = data?.totals || {}

  if (error) {
    return <Alert type="error" showIcon message="Runner 总览加载失败" description={(error as Error).message} />
  }

  return (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={isFetching}>
      {isFetching && !isLoading && <RefreshProgress label="正在刷新 Runner 总览" />}

      <section className="ws-kpi-band ws-kpi-band--cols-6" aria-label="Runner 运行总览指标">
        <Statistic title="Runner 总数" loading={isLoading && !data} value={totals.total || 0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="空闲" loading={isLoading && !data} value={totals.idle || 0} valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="忙碌" loading={isLoading && !data} value={totals.busy || 0} valueStyle={{ color: 'var(--info-text, var(--brand-text, var(--brand-700)))', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="离线" loading={isLoading && !data} value={totals.offline || 0} valueStyle={{ color: 'var(--status-danger)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="未知" loading={isLoading && !data} value={totals.unknown || 0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="采集时间" loading={isLoading && !data} value={formatTime(data?.generated_at)} valueStyle={{ fontSize: 14, fontVariantNumeric: 'tabular-nums' }} />
      </section>

      {data?.errors && data.errors.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message="部分集群采集失败"
          description={data.errors.map(item => `${item.cluster_name}: ${item.error}`).join('；')}
        />
      )}

      <section className="ws-bento-7-5" aria-label="Runner 趋势与数据质量">
        <RunnerTrendChart active={active} />
        <RunnerDataQuality active={active} />
      </section>

      <section className="ws-bento-2col" aria-label="集群与资源池分布">
        <GroupSummaryTable title="按集群分布" data={data?.by_cluster || []} />
        <GroupSummaryTable title="按资源池分布" data={data?.by_pool || []} />
      </section>

      <GroupSummaryTable title="最忙资源池 Top 5" data={data?.top_busy_pools || []} />
    </div>
  )
}

const formatDuration = (seconds?: number | null) => {
  if (seconds === undefined || seconds === null) return '-'
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function RunnerJobs({ active }: { active: boolean }) {
  const [filters, setFilters] = useState<RunnerJobFilters>({ status: 'queued', limit: 50 })
  const [repoInput, setRepoInput] = useState('')
  const [poolInput, setPoolInput] = useState('')
  const { data = [], isLoading, isPlaceholderData, error, refetch, isFetching } = useQuery({
    queryKey: ['runner-jobs-feed', filters],
    queryFn: () => listRunnerJobFeed(filters),
    refetchInterval: active ? 30_000 : false,
    placeholderData: keepPreviousData,
  })

  const columns: ColumnsType<RunnerJob> = [
    {
      title: '仓库 / Job',
      key: 'job',
      ellipsis: true,
      render: (_, record) => (
        <Space direction="vertical" size={0}>
          <Text>{record.repository || '-'}</Text>
          <Text type="secondary" ellipsis>{record.job_name || record.workflow_name || '-'}</Text>
        </Space>
      ),
    },
    { title: '资源池', dataIndex: 'pool', width: 150, render: value => value || '-' },
    {
      title: '标签',
      dataIndex: 'runner_labels',
      width: 260,
      render: (labels: string[]) => (
        <Space wrap size={2}>{(labels || []).slice(0, 4).map(label => <Tag key={label}>{label}</Tag>)}</Space>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string) => <Tag color={value === 'queued' ? 'orange' : value === 'in_progress' ? 'blue' : 'default'}>{value || '-'}</Tag>,
    },
    {
      title: '等待/开始',
      key: 'waiting',
      width: 140,
      render: (_, record) => record.status === 'queued'
        ? <Text type="warning">{formatDuration(record.waiting_seconds)}</Text>
        : <Text type="secondary">{formatTime(record.started_at)}</Text>,
    },
    {
      title: '操作',
      width: 130,
      render: (_, record) => (
        <Space size={4}>
          {record.detail_url && <Link to={record.detail_url}>详情</Link>}
          {record.job_url && <a href={record.job_url} target="_blank" rel="noreferrer">GitHub</a>}
        </Space>
      ),
    },
  ]

  return (
    <div className="ws-stack">
      <section className="ws-command-bar ws-command-bar--subtle" aria-label="队列与任务筛选">
        <div className="ws-command-bar__start">
          <Select
            style={{ width: 130 }}
            value={filters.status}
            onChange={value => setFilters(prev => ({ ...prev, status: value }))}
            options={[
              { value: 'queued', label: '排队中' },
              { value: 'in_progress', label: '运行中' },
              { value: 'all', label: '全部状态' },
            ]}
          />
          <Input.Search
            allowClear
            placeholder="仓库"
            style={{ width: 220 }}
            value={repoInput}
            onChange={e => {
              const value = e.target.value
              setRepoInput(value)
              if (!value.trim()) setFilters(prev => ({ ...prev, repository: undefined }))
            }}
            onSearch={value => {
              const trimmed = value.trim()
              setRepoInput(trimmed)
              setFilters(prev => ({ ...prev, repository: trimmed || undefined }))
            }}
          />
          <Input.Search
            allowClear
            placeholder="资源池"
            style={{ width: 160 }}
            value={poolInput}
            onChange={e => {
              const value = e.target.value
              setPoolInput(value)
              if (!value.trim()) setFilters(prev => ({ ...prev, pool: undefined }))
            }}
            onSearch={value => {
              const trimmed = value.trim()
              setPoolInput(trimmed)
              setFilters(prev => ({ ...prev, pool: trimmed || undefined }))
            }}
          />
          {(filters.status !== 'queued' || filters.repository || filters.pool || repoInput.trim() || poolInput.trim()) && (
            <Button
              onClick={() => {
                setRepoInput('')
                setPoolInput('')
                setFilters({ status: 'queued', limit: 50 })
              }}
            >
              重置筛选
            </Button>
          )}
        </div>
        <div className="ws-command-bar__end">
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
            <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>共 {data.length} 条</Text>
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
                dataSource={data}
                columns={columns}
                scroll={data.length > 0 ? { x: 1050 } : undefined}
                pagination={{ pageSize: 20, showSizeChanger: true, style: { paddingInline: 16, marginBlock: 12 } }}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function RunnerPools({ active, onOpenInstances }: { active: boolean; onOpenInstances: (repository: string) => void }) {
  const [keyword, setKeyword] = useState('')
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['runner-pools'],
    queryFn: getRunnerPools,
    refetchInterval: active ? 30_000 : false,
  })

  const pools = (data?.pools || []).filter(pool =>
    !keyword || pool.repository.toLowerCase().includes(keyword.toLowerCase()),
  )

  const columns: ColumnsType<RunnerRepositoryPool> = [
    { title: '仓库', dataIndex: 'repository', width: 240, ellipsis: true },
    { title: '路由数', dataIndex: 'routes', width: 80, align: 'right', onCell: tabularCell },
    { title: '配置 Runners', dataIndex: 'configured_runners', width: 120, align: 'right', onCell: tabularCell },
    { title: '实时总数', dataIndex: 'live_total', width: 90, align: 'right', onCell: tabularCell },
    { title: '空闲', dataIndex: 'idle', width: 80, align: 'right', onCell: tabularCell },
    { title: '忙碌', dataIndex: 'busy', width: 80, align: 'right', onCell: tabularCell },
    { title: '离线', dataIndex: 'offline', width: 80, align: 'right', onCell: tabularCell },
    {
      title: '忙碌率',
      dataIndex: 'utilization',
      width: 90,
      align: 'right',
      onCell: tabularCell,
      render: (value: number) => `${value.toFixed(1)}%`,
    },
    {
      title: '目标集群',
      dataIndex: 'target_clusters',
      width: 260,
      render: (clusters: string[]) => (
        <Space wrap size={2}>{(clusters || []).map(cluster => <Tag key={cluster} color="blue">{cluster}</Tag>)}</Space>
      ),
    },
    {
      title: '芯片',
      dataIndex: 'chip_types',
      width: 160,
      render: (chips: string[]) => (
        <Space wrap size={2}>{(chips || []).map(chip => <Tag key={chip}>{chip}</Tag>)}</Space>
      ),
    },
  ]

  return (
    <div className="ws-stack">
      {data?.errors && data.errors.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message="部分集群采集失败"
          description={data.errors.map(item => `${item.cluster_name}: ${item.error}`).join('；')}
        />
      )}

      <section className="ws-command-bar ws-command-bar--subtle" aria-label="仓库资源池筛选">
        <div className="ws-command-bar__start">
          <Input.Search
            allowClear
            placeholder="按仓库过滤"
            style={{ width: 260 }}
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
            onSearch={value => setKeyword(value.trim())}
          />
          {keyword.trim() && (
            <Button onClick={() => setKeyword('')}>重置筛选</Button>
          )}
        </div>
        <div className="ws-command-bar__end">
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>共 {pools.length} 个资源池</Text>
          <span className="ws-command-bar__divider" aria-hidden="true" />
          <Button icon={<ReloadOutlined />} loading={isFetching} onClick={() => refetch()}>刷新</Button>
        </div>
      </section>

      <section
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
        aria-label="仓库资源池列表"
        aria-busy={isFetching}
      >
        {isFetching && !isLoading && <RefreshProgress label="正在刷新仓库资源池" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">仓库资源池</h2>
          </div>
        </div>
        <div className="ws-section-body">
          {error ? (
            <div style={{ padding: 16 }}>
              <Alert type="error" showIcon message="资源池加载失败" description={(error as Error).message} />
            </div>
          ) : isLoading && !data ? (
            <LoadingState layout="section" label="正在加载仓库资源池…" />
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="仓库资源池数据表">
              <Table<RunnerRepositoryPool>
                rowKey="repository"
                size="small"
                dataSource={pools}
                columns={columns}
                scroll={pools.length > 0 ? { x: 1250 } : undefined}
                pagination={{ pageSize: 20, showSizeChanger: true, style: { paddingInline: 16, marginBlock: 12 } }}
                onRow={record => ({
                  onClick: () => onOpenInstances(record.repository),
                  style: { cursor: 'pointer' },
                })}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function RunnerCapacity({ active }: { active: boolean }) {
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['runner-capacity'],
    queryFn: getRunnerCapacity,
    refetchInterval: active ? 60_000 : false,
  })
  const totals = data?.totals || {}
  const items = data?.items || []

  const columns: ColumnsType<RunnerCapacityItem> = [
    { title: '仓库', dataIndex: 'repository', width: 240, ellipsis: true },
    { title: '配置', dataIndex: 'configured_runners', width: 80, align: 'right', onCell: tabularCell },
    { title: '实时', dataIndex: 'live_total', width: 80, align: 'right', onCell: tabularCell },
    { title: '空闲', dataIndex: 'idle', width: 80, align: 'right', onCell: tabularCell },
    { title: '忙碌', dataIndex: 'busy', width: 80, align: 'right', onCell: tabularCell },
    { title: '离线', dataIndex: 'offline', width: 80, align: 'right', onCell: tabularCell },
    { title: '排队', dataIndex: 'queued_jobs', width: 80, align: 'right', onCell: tabularCell },
    {
      title: '忙碌率',
      dataIndex: 'utilization',
      width: 90,
      align: 'right',
      onCell: tabularCell,
      render: (value: number) => `${value.toFixed(1)}%`,
    },
    {
      title: '级别',
      dataIndex: 'severity',
      width: 90,
      render: (value: string) => (
        <Tag color={value === 'critical' ? 'red' : value === 'warning' ? 'orange' : value === 'info' ? 'blue' : 'green'}>
          {value === 'critical' ? '严重' : value === 'warning' ? '警告' : value === 'info' ? '提示' : '正常'}
        </Tag>
      ),
    },
    { title: '建议', dataIndex: 'recommendation', ellipsis: true },
  ]

  return (
    <div className="ws-stack">
      <section className="ws-kpi-band ws-kpi-band--cols-5" aria-label="容量分析统计">
        <Statistic title="仓库总数" loading={isLoading && !data} value={totals.total || 0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="严重" loading={isLoading && !data} value={totals.critical || 0} valueStyle={{ color: 'var(--status-danger)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="警告" loading={isLoading && !data} value={totals.warning || 0} valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="提示" loading={isLoading && !data} value={totals.info || 0} valueStyle={{ color: 'var(--info-text, var(--brand-text, var(--brand-700)))', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="正常" loading={isLoading && !data} value={totals.ok || 0} valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
      </section>
      {error ? (
        <Alert type="error" showIcon message="容量分析加载失败" description={(error as Error).message} />
      ) : (
        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-label="容量建议列表"
          aria-busy={isFetching}
        >
          {isFetching && !isLoading && <RefreshProgress label="正在刷新容量分析" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h2 className="ws-section-title">容量建议</h2>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>共 {items.length} 条</Text>
            </div>
          </div>
          <div className="ws-section-body">
            {isLoading && !data ? (
              <LoadingState layout="section" label="正在加载容量分析…" />
            ) : (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="容量建议数据表">
                <Table<RunnerCapacityItem>
                  rowKey="repository"
                  size="small"
                  dataSource={items}
                  columns={columns}
                  scroll={items.length > 0 ? { x: 1200 } : undefined}
                  pagination={{ pageSize: 20, showSizeChanger: true, style: { paddingInline: 16, marginBlock: 12 } }}
                />
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

function RunnerAlerts({ active }: { active: boolean }) {
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['runner-alerts'],
    queryFn: getRunnerAlerts,
    refetchInterval: active ? 30_000 : false,
  })
  const totals = data?.totals || {}
  const alerts = data?.alerts || []

  const columns: ColumnsType<RunnerAlert> = [
    {
      title: '级别',
      dataIndex: 'severity',
      width: 90,
      render: (value: string) => (
        <Tag color={value === 'critical' ? 'red' : value === 'warning' ? 'orange' : 'blue'}>
          {value === 'critical' ? '严重' : value === 'warning' ? '警告' : '提示'}
        </Tag>
      ),
    },
    { title: '异常', dataIndex: 'title', width: 260, ellipsis: true },
    { title: '详情', dataIndex: 'detail', ellipsis: true },
    {
      title: '范围',
      key: 'scope',
      width: 220,
      render: (_, record) => record.repository || record.pool || record.cluster_name || '-',
    },
    { title: '数量', dataIndex: 'count', width: 80, align: 'right', onCell: tabularCell },
    {
      title: '操作',
      width: 90,
      render: (_, record) => record.action_url ? <Link to={record.action_url}>查看</Link> : '-',
    },
  ]

  return (
    <div className="ws-stack">
      <section className="ws-kpi-band ws-kpi-band--cols-3" aria-label="异常告警统计">
        <Statistic title="异常总数" loading={isLoading} value={totals.total || 0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="严重" loading={isLoading} value={totals.critical || 0} valueStyle={{ color: 'var(--status-danger)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="警告" loading={isLoading} value={totals.warning || 0} valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
      </section>
      {error ? (
        <Alert type="error" showIcon message="告警加载失败" description={(error as Error).message} />
      ) : (
        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-label="实时异常列表"
          aria-busy={isFetching}
        >
          {isFetching && !isLoading && <RefreshProgress label="正在刷新实时异常" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h2 className="ws-section-title">实时异常</h2>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>共 {alerts.length} 条</Text>
            </div>
          </div>
          <div className="ws-section-body">
            {isLoading && !data ? (
              <LoadingState layout="section" label="正在加载实时异常…" />
            ) : (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="实时异常数据表">
                <Table<RunnerAlert>
                  rowKey="id"
                  size="small"
                  dataSource={alerts}
                  columns={columns}
                  scroll={alerts.length > 0 ? { x: 1000 } : undefined}
                  pagination={{ pageSize: 20, showSizeChanger: true, style: { paddingInline: 16, marginBlock: 12 } }}
                />
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

export default function RunnerMonitoring() {
  const [searchParams] = useSearchParams()
  const [activeTab, setActiveTab] = useState(() => searchParams.get('tab') || 'overview')
  const [instanceFilters, setInstanceFilters] = useState<RunnerInstanceFilters>(() => ({
    status: searchParams.get('status') || undefined,
    repository: searchParams.get('repository') || undefined,
  }))

  useEffect(() => {
    const tab = searchParams.get('tab')
    if (tab) setActiveTab(tab)
    const status = searchParams.get('status')
    const repository = searchParams.get('repository')
    if (status || repository) {
      setInstanceFilters(prev => ({ ...prev, status: status || prev.status, repository: repository || prev.repository }))
    }
  }, [searchParams])
  return (
    <div className="ws-container-scope ws-stack">
      <Tabs
        className="workspace-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          { key: 'overview', label: '总览', children: <RunnerOverview active={activeTab === 'overview'} /> },
          {
            key: 'instances',
            label: 'Runner 实例',
            children: (
              <RunnerInstances
                active={activeTab === 'instances'}
                filters={instanceFilters}
                onFiltersChange={setInstanceFilters}
              />
            ),
          },
          {
            key: 'pools',
            label: '资源池',
            children: (
              <RunnerPools
                active={activeTab === 'pools'}
                onOpenInstances={repository => {
                  setInstanceFilters({ repository })
                  setActiveTab('instances')
                }}
              />
            ),
          },
          { key: 'jobs', label: '队列与任务', children: <RunnerJobs active={activeTab === 'jobs'} /> },
          { key: 'capacity', label: '容量分析', children: <RunnerCapacity active={activeTab === 'capacity'} /> },
          { key: 'alerts', label: '告警', children: <RunnerAlerts active={activeTab === 'alerts'} /> },
          { key: 'inventory', label: '资源拓扑', children: <ResourceInventoryTab /> },
        ]}
      />
    </div>
  )
}
