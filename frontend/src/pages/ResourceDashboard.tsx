import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  Button,
  Card,
  Col,
  Drawer,
  Empty,
  Input,
  Popover,
  Progress,
  Radio,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Tooltip as AntdTooltip,
  Typography,
} from 'antd'
import { SyncOutlined } from '@ant-design/icons'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import { useQuery, useQueries } from '@tanstack/react-query'
import dayjs from 'dayjs'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
} from 'recharts'
import {
  ClusterResourceSummary,
  KubernetesCluster,
  ResourceNodeInfo,
  ResourcePodInfo,
  getEnabledResourceClusters,
  getClusterSummary,
} from '../services/resourceDashboard'
import { useNpuMetrics, useNodeMetrics } from '../hooks/useResourceMetrics'
import type {
  NodeMetricPoint,
  NodeMetricsResponse,
  NpuMetricsResponse,
  TopPodInfo,
} from '../services/resourceMetrics'
import NpuOccupancyTrend from './NpuOccupancyTrend'
import NpuQueueDemand from './NpuQueueDemand'
import {
  type ChartTheme,
  rechartsAxisProps,
  rechartsGridProps,
  rechartsTooltipProps,
  useChartTheme,
} from '../components/charts/chartTheme'

const { Text } = Typography

const formatCpu = (value: number) => `${value.toFixed(2)} 核`
const formatMemory = (bytes: number) => `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`
const formatNpu = (value: number) => `${value.toFixed(0)} 卡`

const percent = (used: number, total: number) => (total > 0 ? Math.round(Math.min((used / total) * 100, 100)) : 0)
const usageColor = (value: number, ct: ChartTheme) => (value >= 90 ? ct.danger : value >= 50 ? ct.primary : ct.success)
const usageTextColor = (value: number) => (value >= 90 ? 'var(--status-danger)' : value >= 50 ? 'var(--brand-text, var(--brand-700))' : 'var(--status-success)')
const buildNodePalette = (ct: ChartTheme) => (
  ct.isDark
    ? [...ct.series, '#6bb89e', '#d9a473', '#8ca8e6']
    : [...ct.series, '#2e856e', '#c97d32', '#4c6fc4']
)

// Keep hardware pools together in the realtime view.  New pools are configured
// as regular Kubernetes clusters, so the model is inferred from the display
// name without changing the existing API or database schema.
const HARDWARE_CARD_ORDER = ['A2', 'A3', 'A3-560T', 'A5'] as const
type HardwareLabel = (typeof HARDWARE_CARD_ORDER)[number]

const HARDWARE_TAG_COLORS: Record<HardwareLabel, string> = {
  A2: 'green',
  A3: 'purple',
  A5: 'blue',
  'A3-560T': 'orange',
}

const inferHardwareLabel = (clusterName: string): HardwareLabel | null => {
  const normalized = clusterName.toUpperCase()
  // Check the more specific A3-560T variant first; it also matches names such
  // as "A3 560T 资源池" and "A3-560T".
  if (/A3\s*[-_/]?\s*560T/.test(normalized) || /560T/.test(normalized)) return 'A3-560T'
  if (/\bA5\b/.test(normalized) || normalized.includes('A5资源')) return 'A5'
  if (/\bA3\b/.test(normalized) || normalized.includes('A3资源')) return 'A3'
  if (/\bA2\b/.test(normalized) || normalized.includes('A2资源')) return 'A2'
  return null
}

const hardwareRank = (clusterName: string) => {
  const hardware = inferHardwareLabel(clusterName)
  return hardware ? HARDWARE_CARD_ORDER.indexOf(hardware) : HARDWARE_CARD_ORDER.length
}

const sortClustersByHardware = <T extends { name: string }>(clusters: T[]) => [...clusters].sort((left, right) => {
  const rankDelta = hardwareRank(left.name) - hardwareRank(right.name)
  return rankDelta || left.name.localeCompare(right.name, 'zh-CN')
})

const mergeClusterSummaries = (summaries: ClusterResourceSummary[], cardName: string): ClusterResourceSummary => {
  const first = summaries[0]
  const nodeResources = summaries.flatMap(summary => summary.node_resources.flatMap(node => ({
    ...node,
    // Keep node names unique if a future card combines multiple source pools.
    node_name: summaries.length > 1 ? `${summary.cluster_name}/${node.node_name}` : node.node_name,
  })))

  return {
    cluster_id: first?.cluster_id ?? 0,
    cluster_name: cardName,
    total: {
      cpu_cores: summaries.reduce((sum, summary) => sum + summary.total.cpu_cores, 0),
      memory_bytes: summaries.reduce((sum, summary) => sum + summary.total.memory_bytes, 0),
      npu: summaries.reduce((sum, summary) => sum + summary.total.npu, 0),
    },
    used: {
      cpu_cores: summaries.reduce((sum, summary) => sum + summary.used.cpu_cores, 0),
      memory_bytes: summaries.reduce((sum, summary) => sum + summary.used.memory_bytes, 0),
      npu: summaries.reduce((sum, summary) => sum + summary.used.npu, 0),
    },
    available: {
      cpu_cores: summaries.reduce((sum, summary) => sum + summary.available.cpu_cores, 0),
      memory_bytes: summaries.reduce((sum, summary) => sum + summary.available.memory_bytes, 0),
      npu: summaries.reduce((sum, summary) => sum + summary.available.npu, 0),
    },
    running_instances: summaries.reduce((sum, summary) => sum + summary.running_instances, 0),
    executing_pods_count: summaries.reduce((sum, summary) => sum + summary.executing_pods_count, 0),
    executed_pods_count: summaries.reduce((sum, summary) => sum + summary.executed_pods_count, 0),
    node_resources: nodeResources,
    executing_pods: summaries.flatMap(summary => summary.executing_pods || []),
    scope: {
      clusters: summaries.map(summary => ({ cluster_id: summary.cluster_id, cluster_name: summary.cluster_name })),
    },
    error: null,
  }
}

function ResourceUsage({ summary }: { summary: ClusterResourceSummary }) {
  const ct = useChartTheme()
  const cpuPct = percent(summary.used.cpu_cores, summary.total.cpu_cores)
  const memPct = percent(summary.used.memory_bytes, summary.total.memory_bytes)
  const npuPct = percent(summary.used.npu, summary.total.npu)

  return (
    <Space direction="vertical" style={{ width: '100%' }} size={10}>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
          <Text>CPU</Text>
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCpu(summary.used.cpu_cores)} / {formatCpu(summary.total.cpu_cores)}</Text>
        </div>
        <Progress percent={cpuPct} strokeColor={usageColor(cpuPct, ct)} status="normal" size="small" />
      </div>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
          <Text>内存</Text>
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMemory(summary.used.memory_bytes)} / {formatMemory(summary.total.memory_bytes)}</Text>
        </div>
        <Progress percent={memPct} strokeColor={usageColor(memPct, ct)} status="normal" size="small" />
      </div>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
          <Text>NPU</Text>
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>{formatNpu(summary.used.npu)} / {formatNpu(summary.total.npu)}</Text>
        </div>
        <Progress percent={npuPct} strokeColor={usageColor(npuPct, ct)} status="normal" size="small" />
      </div>
    </Space>
  )
}

function NodeResourceTable({ data }: { data: ResourceNodeInfo[] }) {
  const ct = useChartTheme()
  const visibleNodes = data.filter(record => record.total.npu > 0)
  const renderUsage = (used: number, total: number, available: number, formatter: (value: number) => string) => {
    const value = percent(used, total)
    return (
      <Space direction="vertical" size={2} style={{ width: '100%' }}>
        <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{formatter(used)} / {formatter(total)}</Text>
        <Progress percent={value} strokeColor={usageColor(value, ct)} status="normal" size="small" />
        <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>可用 {formatter(available)}</Text>
      </Space>
    )
  }

  return (
    <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="节点资源使用情况">
      <Table<ResourceNodeInfo>
        className="workspace-table"
        rowKey="node_name"
        dataSource={visibleNodes}
        pagination={false}
        scroll={visibleNodes.length > 0 ? { x: 900 } : undefined}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前集群暂无 NPU 节点数据" style={{ padding: '24px 0' }} /> }}
        columns={[
          { title: 'Node', dataIndex: 'node_name', width: 220 },
          { title: 'CPU', render: (_, record) => renderUsage(record.used.cpu_cores, record.total.cpu_cores, record.available.cpu_cores, formatCpu), width: 220 },
          { title: '内存', render: (_, record) => renderUsage(record.used.memory_bytes, record.total.memory_bytes, record.available.memory_bytes, formatMemory), width: 220 },
          { title: 'NPU', render: (_, record) => renderUsage(record.used.npu, record.total.npu, record.available.npu, formatNpu), width: 180 },
          { title: '执行中 Pod', dataIndex: 'executing_pods_count', width: 120 },
        ]}
      />
    </div>
  )
}

function PodTable({ data }: { data: ResourcePodInfo[] }) {
  const [pageSize, setPageSize] = useState(10)

  return (
    <Table<ResourcePodInfo>
      className="workspace-table"
      rowKey={(record) => `${record.cluster_id}-${record.namespace}-${record.name}`}
      dataSource={data}
      pagination={{
        pageSize,
        showSizeChanger: true,
        onShowSizeChange: (_, size) => setPageSize(size),
        onChange: (_, size) => setPageSize(size),
      }}
      scroll={data.length > 0 ? { x: 1060 } : undefined}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前暂无执行中 Pod" style={{ padding: '24px 0' }} /> }}
      columns={[
        {
          title: '集群',
          dataIndex: 'cluster_name',
          width: 180,
          render: (clusterName: string) => {
            const hardware = inferHardwareLabel(clusterName)
            return (
              <Space size={6}>
                <span>{clusterName}</span>
                {hardware ? <Tag bordered={false} color={HARDWARE_TAG_COLORS[hardware]}>{hardware}</Tag> : null}
              </Space>
            )
          },
        },
        { title: 'Namespace', dataIndex: 'namespace', width: 160 },
        { title: 'Pod', dataIndex: 'name', width: 260 },
        {
          title: 'PR ID',
          width: 100,
          render: (_, record) => record.pr_number && record.pr_url ? <a href={record.pr_url} target="_blank" rel="noreferrer">#{record.pr_number}</a> : '-',
          filterDropdown: ({ setSelectedKeys, selectedKeys, confirm, clearFilters }) => (
            <Space direction="vertical" style={{ padding: 8 }}>
              <Input
                placeholder="搜索 PR ID"
                value={selectedKeys[0] as string}
                onChange={event => setSelectedKeys(event.target.value ? [event.target.value] : [])}
                onPressEnter={() => confirm()}
                style={{ width: 160 }}
              />
              <Space>
                <Button type="primary" size="small" onClick={() => confirm()}>搜索</Button>
                <Button size="small" onClick={() => { clearFilters?.(); confirm() }}>重置</Button>
              </Space>
            </Space>
          ),
          onFilter: (value, record) => String(record.pr_number || '').includes(String(value)),
        },
        {
          title: '状态',
          width: 120,
          render: (_, record) => <Tag bordered={false} color={record.phase === 'Running' ? 'green' : record.phase === 'Failed' ? 'red' : 'blue'}>{record.phase}</Tag>,
          filters: Array.from(new Set(data.map(record => record.phase).filter((phase): phase is string => Boolean(phase))))
            .sort()
            .map(value => ({ text: value, value })),
          onFilter: (value, record) => record.phase === value,
        },
        { title: 'CPU Request', render: (_, record) => formatCpu(record.requests.cpu_cores), width: 130 },
        { title: '内存 Request', render: (_, record) => formatMemory(record.requests.memory_bytes), width: 140 },
        {
          title: 'NPU Request',
          render: (_, record) => formatNpu(record.requests.npu),
          width: 120,
          filters: Array.from(new Set(data.map(record => record.requests.npu)))
            .sort((a, b) => a - b)
            .map(value => ({ text: formatNpu(value), value })),
          onFilter: (value, record) => record.requests.npu === Number(value),
        },
        { title: '创建时间', render: (_, record) => record.created_at ? dayjs(record.created_at).format('YYYY-MM-DD HH:mm:ss') : '-', width: 180 },
        { title: '开始时间', render: (_, record) => record.started_at ? dayjs(record.started_at).format('YYYY-MM-DD HH:mm:ss') : '-', width: 180 },
        { title: '耗时', render: (_, record) => record.duration_seconds ? `${Math.round(record.duration_seconds / 60)} 分钟` : '-', width: 100 },
        { title: 'Node', dataIndex: 'node_name', width: 180 },
      ]}
    />
  )
}

interface TrendPoint {
  collected_at: string
  timeLabel: string
  [key: `cluster_name_${string}`]: string
  [key: `top_pods_${string}`]: TopPodInfo[]
  [key: `npu_${string}` | `npu_utilization_${string}` | `executing_pods_count_${string}` | `pr_count_${string}` | `cpu_${string}` | `pods_${string}`]: number | null
}

interface TrendEntry {
  dataKey: string
  color?: string
  value: number
  payload?: TrendPoint
}

interface TrendTooltipProps {
  active?: boolean
  payload?: TrendEntry[]
  label?: string
}

function NpuTrendTooltipContent({ active, payload, label }: TrendTooltipProps) {
  if (!active || !payload || payload.length === 0) return null

  const clusterEntries: { clusterId: string; clusterName?: string; entries: TrendEntry[] }[] = []
  for (const p of payload) {
    const clusterId = p.dataKey?.replace(/^(npu_utilization|executing_pods_count|pr_count)_/, '')
    if (!clusterId) continue
    const existing = clusterEntries.find((e) => e.clusterId === clusterId)
    if (!existing) {
      clusterEntries.push({ clusterId, clusterName: p.payload?.[`cluster_name_${clusterId}`], entries: [p] })
    } else {
      existing.entries.push(p)
    }
  }

  return (
    <div
      style={{
        background: 'var(--surface-raised)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-subtle)',
        padding: 12,
        borderRadius: 'var(--radius-comfortable)',
        maxWidth: 500,
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <Text strong>{dayjs(label).format('YYYY-MM-DD HH:mm')}</Text>
      {clusterEntries.map(({ clusterId, clusterName, entries }) => {
        const utilEntry = entries.find((e) => e.dataKey.startsWith('npu_utilization_'))
        const podsEntry = entries.find((e) => e.dataKey.startsWith('executing_pods_count_'))
        const prEntry = entries.find((e) => e.dataKey.startsWith('pr_count_'))
        const topPods: TopPodInfo[] = utilEntry?.payload?.[`top_pods_${clusterId}`] || []

        return (
          <div key={clusterId} style={{ marginTop: 8, borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
            <Text strong style={{ fontSize: 13 }}>{clusterName || `集群 ${clusterId}`}</Text>
            <div style={{ fontSize: 12 }}>
              {utilEntry && <div style={{ color: utilEntry.color }}>NPU 利用率: {utilEntry.value.toFixed(1)}%</div>}
              {podsEntry && <div style={{ color: podsEntry.color }}>执行中 Pod: {podsEntry.value}</div>}
              {prEntry && <div style={{ color: prEntry.color }}>PR 数量: {prEntry.value}</div>}
            </div>
            {topPods.length > 0 && (
              <div style={{ marginTop: 4 }}>
                <Text type="secondary" style={{ fontSize: 11 }}>Top 5 Pod:</Text>
                <ul style={{ margin: 0, padding: '2px 0 0 14px', fontSize: 11 }}>
                  {topPods.map((pod: TopPodInfo, i: number) => (
                    <li key={i}>
                      {pod.name} ({formatNpu(pod.npu)})
                      {pod.pr_number && pod.pr_url && (
                        <a href={pod.pr_url} target="_blank" rel="noreferrer" style={{ marginLeft: 4 }}>#{pod.pr_number}</a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

interface NodeSummaryRow {
  key: string
  cluster_id: number
  cluster_name: string
  node_name: string
  avg: number
  max: number
  min: number
  npu_total: number
  metrics: NodeMetricPoint[]
}

interface ClusterSummary {
  cluster_id: number
  cluster_name: string
  nodeCount: number
  npuTotal: number
  cluster_avg: number
  cluster_spread: number
}

function buildNodeChartData(nodes: { node_name: string; metrics: NodeMetricPoint[] }[], timeRange: string) {
  const allPoints: TrendPoint[] = []
  for (const node of nodes) {
    for (const point of node.metrics) {
      const row: TrendPoint = {
        collected_at: point.collected_at,
        timeLabel: dayjs(point.collected_at).format(
          timeRange === '1h' ? 'HH:mm' : timeRange === '24h' ? 'HH:mm' : timeRange === '7d' ? 'MM-DD HH:mm' : 'MM-DD'
        ),
      }
      row[`npu_${node.node_name}`] = point.npu_utilization
      row[`cpu_${node.node_name}`] = point.cpu_utilization
      row[`pods_${node.node_name}`] = point.executing_pods_count
      allPoints.push(row)
    }
  }
  const timeMap = new Map<string, TrendPoint>()
  for (const point of allPoints) {
    const key = point.collected_at
    if (!timeMap.has(key)) {
      timeMap.set(key, { collected_at: key, timeLabel: point.timeLabel })
    }
    const existing = timeMap.get(key)!
    Object.assign(existing, point)
  }
  return Array.from(timeMap.values()).sort((a, b) => String(a.collected_at).localeCompare(String(b.collected_at)))
}

// Keep each configured resource cluster as an independent series in the
// dashboard.  In particular, A3 and A3-560T must not be aggregated together.
function mergeNpuTrendClusters(data: NpuMetricsResponse | undefined): NpuMetricsResponse | undefined {
  return data
}

function mergeNodeTrendClusters(data: NodeMetricsResponse | undefined): NodeMetricsResponse | undefined {
  if (!data) return undefined
  return data

}

function NodeTrendTooltipContent({ active, payload, label }: TrendTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  return (
    <div
      style={{
        background: 'var(--surface-raised)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-subtle)',
        padding: 12,
        borderRadius: 'var(--radius-comfortable)',
        maxWidth: 400,
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <Text strong>{dayjs(label).format('YYYY-MM-DD HH:mm')}</Text>
      {payload.map((p) => {
        const nodeName = p.dataKey?.replace(/^npu_/, '')
        if (!nodeName) return null
        const cpuVal = p.payload?.[`cpu_${nodeName}`]
        const podsVal = p.payload?.[`pods_${nodeName}`]
        return (
          <div key={nodeName} style={{ marginTop: 4 }}>
            <Text strong style={{ fontSize: 13 }}>{nodeName}</Text>
            <div style={{ fontSize: 12, color: p.color }}>
              NPU: {Number(p.value).toFixed(1)}%
              {cpuVal != null && ` · CPU: ${Number(cpuVal).toFixed(1)}%`}
              {podsVal != null && ` · Pod: ${podsVal}`}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function NodeSparkline({ metrics, timeRange }: { metrics: NodeMetricPoint[]; timeRange: string }) {
  const ct = useChartTheme()
  const tooltipProps = rechartsTooltipProps(ct)
  const data = metrics.map(m => ({
    timeLabel: dayjs(m.collected_at).format(timeRange === '1h' || timeRange === '24h' ? 'HH:mm' : 'MM-DD HH:mm'),
    npu: m.npu_utilization,
  }))
  return (
    <ResponsiveContainer width={280} height={140}>
      <LineChart data={data} margin={{ top: 5, right: 8, bottom: 0, left: 0 }}>
        <Line
          type="monotone"
          dataKey="npu"
          stroke={ct.primary}
          strokeWidth={2}
          dot={false}
          connectNulls
          unit="%"
        />
        <XAxis
          {...rechartsAxisProps(ct)}
          dataKey="timeLabel"
          tick={{ fill: ct.textSecondary, fontSize: 10 }}
          interval="preserveStartEnd"
          minTickGap={30}
        />
        <YAxis domain={[0, 100]} hide />
        <Tooltip
          {...tooltipProps}
          cursor={{ stroke: ct.axisLine, strokeDasharray: '3 3' }}
          formatter={(v: number) => [`${Number(v).toFixed(1)}%`, 'NPU 利用率']}
          labelStyle={{ ...tooltipProps.labelStyle, fontSize: 12 }}
        />
      </LineChart>
    </ResponsiveContainer>
  )
}

function NpuTrendTab({ active }: { active: boolean }) {
  const navigate = useNavigate()
  const ct = useChartTheme()
  const nodePalette = useMemo(() => buildNodePalette(ct), [ct])
  const tooltipProps = useMemo(() => rechartsTooltipProps(ct), [ct])
  const axisProps = useMemo(() => rechartsAxisProps(ct), [ct])
  const gridProps = useMemo(() => rechartsGridProps(ct), [ct])
  const [timeRange, setTimeRange] = useState<string>('24h')
  const [selectedClusters] = useState<number[]>([])
  const [selectedNodes] = useState<string[]>([])
  const [hiddenLines, setHiddenLines] = useState<Set<string>>(new Set())

  const toggleLine = (dataKey: string) => {
    setHiddenLines(prev => {
      const next = new Set(prev)
      if (next.has(dataKey)) {
        next.delete(dataKey)
      } else {
        next.add(dataKey)
      }
      return next
    })
  }

  const renderLegend = (value: string, entry: { dataKey?: unknown }) => {
    const dataKey = String(entry?.dataKey ?? '')
    const isHidden = dataKey ? hiddenLines.has(dataKey) : false
    return (
      <span
        onClick={() => dataKey && toggleLine(dataKey)}
        style={{ cursor: 'pointer', opacity: isHidden ? 0.35 : 1, textDecoration: isHidden ? 'line-through' : 'none' }}
      >
        {value}
      </span>
    )
  }

  const { data: allClustersData = [] } = useQuery({
    queryKey: ['resource-clusters-enabled'],
    queryFn: getEnabledResourceClusters,
  })

  const allClusters = useMemo(() => sortClustersByHardware(allClustersData), [allClustersData])

  const activeClusterIds = selectedClusters.length > 0 ? selectedClusters : allClusters.map(c => c.id)

  const { data: metricsData, isLoading: metricsLoading, isFetching: metricsFetching } = useNpuMetrics({
    cluster_ids: activeClusterIds.length > 0 ? activeClusterIds : undefined,
    time_range: timeRange,
  }, { active })

  const { data: nodeMetricsData, isFetching: nodeMetricsFetching } = useNodeMetrics({
    cluster_ids: activeClusterIds.length > 0 ? activeClusterIds : undefined,
    time_range: timeRange,
  }, { active })

  const trendFetching = metricsFetching || nodeMetricsFetching

  const trendMetricsData = useMemo(() => mergeNpuTrendClusters(metricsData), [metricsData])
  const trendNodeMetricsData = useMemo(() => mergeNodeTrendClusters(nodeMetricsData), [nodeMetricsData])

  const summaryRows = useMemo<NodeSummaryRow[]>(() => {
    const rows: NodeSummaryRow[] = []
    for (const cluster of trendNodeMetricsData?.clusters || []) {
      for (const node of cluster.nodes) {
        if (selectedNodes.length && !selectedNodes.includes(node.node_name)) continue
        const utils = node.metrics.map(m => m.npu_utilization)
        if (utils.length === 0) continue
        rows.push({
          key: `${cluster.cluster_id}-${node.node_name}`,
          cluster_id: cluster.cluster_id,
          cluster_name: cluster.cluster_name,
          node_name: node.node_name,
          avg: utils.reduce((s, v) => s + v, 0) / utils.length,
          max: Math.max(...utils),
          min: Math.min(...utils),
          npu_total: node.metrics[node.metrics.length - 1]?.npu_total ?? 0,
          metrics: node.metrics,
        })
      }
    }
    return rows.sort((a, b) =>
      a.cluster_name.localeCompare(b.cluster_name) || a.node_name.localeCompare(b.node_name))
  }, [trendNodeMetricsData, selectedNodes])

  const clusterSummaries = useMemo<ClusterSummary[]>(() => {
    const map = new Map<number, ClusterSummary & { nodeAvgs: number[] }>()
    for (const row of summaryRows) {
      if (!map.has(row.cluster_id)) {
        map.set(row.cluster_id, {
          cluster_id: row.cluster_id,
          cluster_name: row.cluster_name,
          nodeAvgs: [],
          nodeCount: 0,
          npuTotal: 0,
          cluster_avg: 0,
          cluster_spread: 0,
        })
      }
      const entry = map.get(row.cluster_id)!
      entry.nodeAvgs.push(row.avg)
      entry.nodeCount += 1
      entry.npuTotal += row.npu_total
    }
    const result: ClusterSummary[] = []
    for (const entry of map.values()) {
      const avgOfAvgs = entry.nodeAvgs.reduce((s, v) => s + v, 0) / entry.nodeAvgs.length
      const maxOfAvgs = Math.max(...entry.nodeAvgs)
      const minOfAvgs = Math.min(...entry.nodeAvgs)
      result.push({
        cluster_id: entry.cluster_id,
        cluster_name: entry.cluster_name,
        nodeCount: entry.nodeCount,
        npuTotal: entry.npuTotal,
        cluster_avg: avgOfAvgs,
        cluster_spread: maxOfAvgs - minOfAvgs,
      })
    }
    return result
  }, [summaryRows])

  const hasNodeData = (trendNodeMetricsData?.clusters || []).some(c => c.nodes.length > 0)

  const chartData = useMemo(() => {
    if (!trendMetricsData?.clusters) return []
    const allPoints: TrendPoint[] = []
    for (const cluster of trendMetricsData.clusters) {
      for (const point of cluster.metrics) {
        const row: TrendPoint = {
          collected_at: point.collected_at,
          timeLabel: dayjs(point.collected_at).format(timeRange === '1h' ? 'HH:mm' : timeRange === '24h' ? 'HH:mm' : timeRange === '7d' ? 'MM-DD HH:mm' : 'MM-DD'),
        }
        row[`npu_utilization_${cluster.cluster_id}`] = point.npu_utilization
        row[`executing_pods_count_${cluster.cluster_id}`] = point.executing_pods_count
        row[`pr_count_${cluster.cluster_id}`] = point.pr_count
        row[`cluster_name_${cluster.cluster_id}`] = cluster.cluster_name
        row[`top_pods_${cluster.cluster_id}`] = point.top_pods
        allPoints.push(row)
      }
    }
    const timeMap = new Map<string, TrendPoint>()
    for (const point of allPoints) {
      const key = point.collected_at
      if (!timeMap.has(key)) {
        timeMap.set(key, { collected_at: key, timeLabel: point.timeLabel })
      }
      const existing = timeMap.get(key)!
      Object.assign(existing, point)
    }
    return Array.from(timeMap.values()).sort((a, b) => a.collected_at.localeCompare(b.collected_at))
  }, [trendMetricsData, timeRange])

  const visibleClusterNodeCharts = useMemo(
    () =>
      (trendNodeMetricsData?.clusters ?? []).flatMap(cluster => {
        const visibleNodes = selectedNodes.length
          ? cluster.nodes.filter(n => selectedNodes.includes(n.node_name))
          : cluster.nodes
        if (visibleNodes.length === 0) return []
        const nodeChartData = buildNodeChartData(visibleNodes, timeRange)
        const clusterAvg =
          visibleNodes.reduce(
            (sum, n) =>
              sum + n.metrics.reduce((s, m) => s + m.npu_utilization, 0) / (n.metrics.length || 1),
            0,
          ) / visibleNodes.length
        return [{ cluster, visibleNodes, nodeChartData, clusterAvg }]
      }),
    [selectedNodes, timeRange, trendNodeMetricsData?.clusters],
  )

  if (metricsLoading && !metricsData) {
    return (
      <div className="ws-section-card">
        <LoadingState layout="section" label="正在加载 NPU 趋势数据" />
      </div>
    )
  }

  if (allClusters.length === 0) {
    return (
      <section className="ws-section-card">
        <div className="ws-empty-state">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无已启用的算力资源池"
          >
            <Space direction="vertical" size="small">
              <Text type="secondary">请先在资源看板配置中添加 Kubernetes 集群并启用监控。</Text>
              <Button type="primary" onClick={() => navigate('/admin/resource-dashboard-config')}>
                去配置资源池
              </Button>
            </Space>
          </Empty>
        </div>
      </section>
    )
  }

  return (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={trendFetching || undefined}>
      {trendFetching && Boolean(metricsData) && <RefreshProgress label="正在刷新 NPU 趋势数据" />}

      <section className="ws-command-bar ws-command-bar--subtle" aria-label="趋势时间范围">
        <div className="ws-command-bar__start">
          <Text type="secondary">时间范围</Text>
          <Radio.Group value={timeRange} onChange={e => setTimeRange(e.target.value)} optionType="button" buttonStyle="solid">
            <Radio.Button value="1h">近1小时</Radio.Button>
            <Radio.Button value="24h">近24小时</Radio.Button>
            <Radio.Button value="7d">近7天</Radio.Button>
            <Radio.Button value="30d">近30天</Radio.Button>
          </Radio.Group>
        </div>
        <div className="ws-command-bar__end">
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
            已覆盖 {activeClusterIds.length} 个资源池
          </Text>
        </div>
      </section>

      {clusterSummaries.length > 0 && (
        <div className={clusterSummaries.length === 2 ? 'ws-bento-2col' : 'ws-bento-3col'}>
          {clusterSummaries.map(cs => {
            const avgColor = usageColor(cs.cluster_avg, ct)
            return (
              <Card
                key={cs.cluster_id}
                variant="borderless"
                size="small"
                title={<span style={{ fontSize: 15, fontWeight: 600 }}>{cs.cluster_name} 汇总</span>}
                styles={{ body: { padding: 20 } }}
                style={{ height: '100%', borderLeft: `4px solid ${avgColor}` }}
              >
                <Row gutter={[16, 16]} align="middle">
                  <Col xs={12} sm={12}>
                    <Statistic
                      title={
                        <AntdTooltip title="所选时间范围内，集群内所有机器 NPU 利用率均值的平均值。先计算每台机器在选定时段的平均利用率，再对所有机器取均值，反映集群整体利用率水平。">
                          <span style={{ fontSize: 13, cursor: 'help', borderBottom: '1px dashed var(--border-strong)' }}>集群均值</span>
                        </AntdTooltip>
                      }
                      value={cs.cluster_avg}
                      precision={1}
                      suffix="%"
                      valueStyle={{ color: usageTextColor(cs.cluster_avg), fontSize: 32, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
                    />
                  </Col>
                  <Col xs={12} sm={12}>
                    <Statistic
                      title={<span style={{ fontSize: 13 }}>机器数</span>}
                      value={cs.nodeCount}
                      suffix="台"
                      valueStyle={{ fontSize: 32, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
                    />
                  </Col>
                  <Col xs={12} sm={12}>
                    <Statistic
                      title={<span style={{ fontSize: 13 }}>NPU 总卡数</span>}
                      value={formatNpu(cs.npuTotal)}
                      valueStyle={{ fontSize: 22, fontVariantNumeric: 'tabular-nums' }}
                    />
                  </Col>
                  <Col xs={12} sm={12}>
                    <div>
                      <AntdTooltip title="集群内最高与最低机器利用率均值之差（极差）。极差越大，负载分布越不均匀。判定标准：极差 ≥ 50% 为负载失衡，30%~50% 为轻度不均，< 30% 为负载均衡。">
                        <Text type="secondary" style={{ fontSize: 13, cursor: 'help', borderBottom: '1px dashed var(--border-strong)' }}>负载均衡度</Text>
                      </AntdTooltip>
                      <div style={{ marginTop: 8 }}>
                        <Space size={4} wrap>
                          <span style={{ fontSize: 16, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>极差 {cs.cluster_spread.toFixed(1)}%</span>
                          {cs.cluster_spread >= 50
                            ? <Tag bordered={false} color="red">负载失衡</Tag>
                            : cs.cluster_spread >= 30
                              ? <Tag bordered={false} color="orange">轻度不均</Tag>
                              : <Tag bordered={false} color="green">负载均衡</Tag>}
                        </Space>
                      </div>
                    </div>
                  </Col>
                </Row>
              </Card>
            )
          })}
        </div>
      )}

      {trendMetricsData?.clusters && trendMetricsData.clusters.length > 0 ? (
        <div className="ws-bento-2col">
          <section className="ws-section-card">
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h3 className="ws-section-title">NPU 利用率趋势</h3>
              </div>
              <div className="ws-section-actions">
                <Text type="secondary" style={{ fontSize: 12 }}>点击图例可切换曲线</Text>
              </div>
            </div>
            <div className="ws-section-body">
              <div className="ws-chart-stage">
                <ResponsiveContainer width="100%" height={320}>
                  <LineChart data={chartData}>
                    <CartesianGrid {...gridProps} />
                    <XAxis
                      {...axisProps}
                      dataKey="timeLabel"
                      tick={{ fill: ct.textSecondary, fontSize: 12 }}
                      angle={-30}
                      textAnchor="end"
                      height={50}
                    />
                    <YAxis
                      {...axisProps}
                      domain={[0, 100]}
                      label={{ value: 'NPU 利用率 (%)', angle: -90, position: 'insideLeft', fill: ct.textSecondary }}
                      tickFormatter={(v: number) => `${v}%`}
                    />
                    <Tooltip content={<NpuTrendTooltipContent />} cursor={{ stroke: ct.axisLine, strokeDasharray: '3 3' }} />
                    <Legend formatter={renderLegend} wrapperStyle={{ color: ct.textSecondary }} />
                    {trendMetricsData.clusters.map((cluster, index) => (
                      <Line
                        key={cluster.cluster_id}
                        type="monotone"
                        dataKey={`npu_utilization_${cluster.cluster_id}`}
                        name={`${cluster.cluster_name} NPU利用率`}
                        stroke={ct.series[index % ct.series.length]}
                        strokeWidth={2}
                        dot={{ r: 2 }}
                        activeDot={{ r: 4 }}
                        connectNulls
                        unit="%"
                        hide={hiddenLines.has(`npu_utilization_${cluster.cluster_id}`)}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </section>

          <section className="ws-section-card">
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h3 className="ws-section-title">Pod / PR 数量趋势</h3>
              </div>
              <div className="ws-section-actions">
                <Text type="secondary" style={{ fontSize: 12 }}>实线 Pod · 虚线 PR</Text>
              </div>
            </div>
            <div className="ws-section-body">
              <div className="ws-chart-stage">
                <ResponsiveContainer width="100%" height={320}>
                  <LineChart data={chartData}>
                    <CartesianGrid {...gridProps} />
                    <XAxis
                      {...axisProps}
                      dataKey="timeLabel"
                      tick={{ fill: ct.textSecondary, fontSize: 12 }}
                      angle={-30}
                      textAnchor="end"
                      height={50}
                    />
                    <YAxis
                      {...axisProps}
                      label={{ value: '数量', angle: -90, position: 'insideLeft', fill: ct.textSecondary }}
                    />
                    <Tooltip
                      {...tooltipProps}
                      cursor={{ stroke: ct.axisLine, strokeDasharray: '3 3' }}
                    />
                    <Legend formatter={renderLegend} wrapperStyle={{ color: ct.textSecondary }} />
                    {trendMetricsData.clusters.map((cluster, index) => (
                      <Line
                        key={`pods-${cluster.cluster_id}`}
                        type="monotone"
                        dataKey={`executing_pods_count_${cluster.cluster_id}`}
                        name={`${cluster.cluster_name} Pod数`}
                        stroke={ct.series[index % ct.series.length]}
                        strokeWidth={2}
                        dot={{ r: 2 }}
                        connectNulls
                        hide={hiddenLines.has(`executing_pods_count_${cluster.cluster_id}`)}
                      />
                    ))}
                    {trendMetricsData.clusters.map((cluster, index) => (
                      <Line
                        key={`pr-${cluster.cluster_id}`}
                        type="monotone"
                        dataKey={`pr_count_${cluster.cluster_id}`}
                        name={`${cluster.cluster_name} PR数`}
                        stroke={ct.series[index % ct.series.length]}
                        strokeDasharray="4 4"
                        strokeWidth={1.5}
                        dot={{ r: 2 }}
                        connectNulls
                        hide={hiddenLines.has(`pr_count_${cluster.cluster_id}`)}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </section>
        </div>
      ) : (
        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">NPU 利用率趋势</h3>
            </div>
          </div>
          <div className="ws-empty-state">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 NPU 趋势数据，请等待采集任务运行" />
          </div>
        </section>
      )}

      {hasNodeData ? (
        <>
          {visibleClusterNodeCharts.length > 0 && (
            <div className={visibleClusterNodeCharts.length >= 2 ? 'ws-bento-2col' : 'ws-stack'}>
              {visibleClusterNodeCharts.map(({ cluster, visibleNodes, nodeChartData, clusterAvg }) => (
                <section key={cluster.cluster_id} className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <h3 className="ws-section-title">{cluster.cluster_name} — 机器 NPU 利用率趋势</h3>
                    </div>
                    <div className="ws-section-actions">
                      <Tag bordered={false}>{visibleNodes.length} 台机器</Tag>
                    </div>
                  </div>
                  <div className="ws-section-body">
                    <div className="ws-chart-stage">
                      <ResponsiveContainer width="100%" height={320}>
                        <LineChart data={nodeChartData}>
                          <CartesianGrid {...gridProps} />
                          <XAxis {...axisProps} dataKey="timeLabel" tick={{ fill: ct.textSecondary, fontSize: 12 }} angle={-30} textAnchor="end" height={50} />
                          <YAxis {...axisProps} domain={[0, 100]} tickFormatter={(v: number) => `${v}%`} />
                          <Tooltip content={<NodeTrendTooltipContent />} cursor={{ stroke: ct.axisLine, strokeDasharray: '3 3' }} />
                          <Legend formatter={renderLegend} wrapperStyle={{ color: ct.textSecondary }} />
                          <ReferenceLine
                            y={clusterAvg}
                            stroke={ct.warning}
                            strokeDasharray="6 4"
                            label={{ value: `集群均值 ${clusterAvg.toFixed(1)}%`, position: 'right', fontSize: 11, fill: ct.warning }}
                          />
                          {visibleNodes.map((node, i) => (
                            <Line
                              key={node.node_name}
                              type="monotone"
                              dataKey={`npu_${node.node_name}`}
                              name={node.node_name}
                              stroke={nodePalette[i % nodePalette.length]}
                              strokeWidth={2}
                              dot={{ r: 2 }}
                              connectNulls
                              unit="%"
                              hide={hiddenLines.has(`npu_${node.node_name}`)}
                            />
                          ))}
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </section>
              ))}
            </div>
          )}

          <section className="ws-section-card ws-section-card--flush">
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h3 className="ws-section-title">机器利用率汇总（按集群分组）</h3>
              </div>
              <div className="ws-section-actions">
                <Tag bordered={false}>{summaryRows.length} 台机器</Tag>
              </div>
            </div>
            <div className="ws-section-body">
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="机器利用率汇总">
                <Table<NodeSummaryRow>
                  className="workspace-table"
                  dataSource={summaryRows}
                  pagination={false}
                  scroll={summaryRows.length > 0 ? { x: 900 } : undefined}
                  locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无机器级趋势数据" style={{ padding: '24px 0' }} /> }}
                  columns={[
                    {
                      title: '集群',
                      dataIndex: 'cluster_name',
                      width: 140,
                      filters: Array.from(new Set(summaryRows.map(r => r.cluster_name)))
                        .sort()
                        .map(v => ({ text: v, value: v })),
                      onFilter: (value, record) => record.cluster_name === value,
                    },
                    {
                      title: '机器',
                      dataIndex: 'node_name',
                      width: 220,
                      render: (nodeName: string, record: NodeSummaryRow) => (
                        <Popover
                          trigger="hover"
                          placement="right"
                          mouseEnterDelay={0.3}
                          title={nodeName}
                          content={<NodeSparkline metrics={record.metrics} timeRange={timeRange} />}
                        >
                          <span style={{ cursor: 'pointer' }}>{nodeName}</span>
                        </Popover>
                      ),
                    },
                    { title: '均值', dataIndex: 'avg', width: 100, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.toFixed(1)}%</span>, sorter: (a, b) => a.avg - b.avg },
                    { title: '峰值', dataIndex: 'max', width: 100, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.toFixed(1)}%</span> },
                    { title: '最低', dataIndex: 'min', width: 100, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.toFixed(1)}%</span> },
                    { title: 'NPU 卡数', dataIndex: 'npu_total', width: 100, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatNpu(v)}</span> },
                    {
                      title: '状态',
                      width: 140,
                      render: (_: unknown, record: NodeSummaryRow) => (
                        <Space size={4} wrap>
                          {record.avg < 5 && <Tag bordered={false} color="orange">疑似闲置</Tag>}
                          {record.max >= 100 && <Tag bordered={false} color="red">存在满载</Tag>}
                        </Space>
                      ),
                    },
                  ]}
                  summary={() => (
                    <>
                      {clusterSummaries.map(cs => (
                        <Table.Summary.Row
                          key={cs.cluster_id}
                          style={{
                            background: 'var(--surface-subtle)',
                            color: 'var(--text-primary)',
                            fontWeight: 600,
                          }}
                        >
                          <Table.Summary.Cell index={0}>{cs.cluster_name} 汇总</Table.Summary.Cell>
                          <Table.Summary.Cell index={1}>{cs.nodeCount} 台</Table.Summary.Cell>
                          <Table.Summary.Cell index={2}><span style={{ fontVariantNumeric: 'tabular-nums' }}>{cs.cluster_avg.toFixed(1)}%</span></Table.Summary.Cell>
                          <Table.Summary.Cell index={3}>—</Table.Summary.Cell>
                          <Table.Summary.Cell index={4}>—</Table.Summary.Cell>
                          <Table.Summary.Cell index={5}><span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatNpu(cs.npuTotal)}</span></Table.Summary.Cell>
                          <Table.Summary.Cell index={6}>
                            <Space size={4}>
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}>极差 {cs.cluster_spread.toFixed(1)}%</span>
                              {cs.cluster_spread >= 50
                                ? <Tag bordered={false} color="red">负载失衡</Tag>
                                : cs.cluster_spread >= 30
                                  ? <Tag bordered={false} color="orange">轻度不均</Tag>
                                  : <Tag bordered={false} color="green">负载均衡</Tag>}
                            </Space>
                          </Table.Summary.Cell>
                        </Table.Summary.Row>
                      ))}
                    </>
                  )}
                />
              </div>
            </div>
          </section>
        </>
      ) : (
        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">机器利用率汇总（按集群分组）</h3>
            </div>
          </div>
          <div className="ws-empty-state">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无机器级趋势数据" />
          </div>
        </section>
      )}
    </div>
  )
}

function RealtimeDashboardTab({ active }: { active: boolean }) {
  const navigate = useNavigate()
  const [selectedClusters, setSelectedClusters] = useState<number[]>([])
  const [appliedFilters, setAppliedFilters] = useState({ clusterIds: [] as number[] })
  const [selectedClusterSummary, setSelectedClusterSummary] = useState<ClusterResourceSummary | null>(null)

  const { data: allClustersData = [], isLoading: clustersLoading, error: clustersError, refetch: refetchClusters } = useQuery({
    queryKey: ['resource-clusters-enabled'],
    queryFn: getEnabledResourceClusters,
  })

  const allClusters = useMemo(() => sortClustersByHardware(allClustersData), [allClustersData])

  const clusterOptions = allClusters.map(c => ({ label: c.name, value: c.id }))

  const activeClusterIds = appliedFilters.clusterIds.length
    ? allClusters.filter(c => appliedFilters.clusterIds.includes(c.id)).map(c => c.id)
    : allClusters.map(c => c.id)

  const clusterQueries = useQueries({
    queries: activeClusterIds.map(clusterId => ({
      queryKey: ['cluster-summary', clusterId],
      queryFn: () => getClusterSummary(clusterId),
      refetchInterval: active ? 60000 : false,
      placeholderData: (prev: ClusterResourceSummary | undefined) => prev,
      retry: false,
    })),
  })

  const cardGroups = useMemo(() => {
    type CardGroup = {
      key: string
      name: string
      hardware: HardwareLabel | null
      entries: Array<{ cluster: KubernetesCluster; query: (typeof clusterQueries)[number] }>
    }

    const groups = new Map<string, CardGroup>()
    activeClusterIds.forEach((clusterId, index) => {
      const cluster = allClusters.find(item => item.id === clusterId)
      if (!cluster) return

      const hardware = inferHardwareLabel(cluster.name)
      const key = `cluster:${cluster.id}`
      const existing = groups.get(key)
      if (existing) {
        existing.entries.push({ cluster, query: clusterQueries[index] })
        return
      }

      groups.set(key, {
        key,
        name: cluster.name,
        hardware,
        entries: [{ cluster, query: clusterQueries[index] }],
      })
    })
    return Array.from(groups.values())
  }, [activeClusterIds, allClusters, clusterQueries])

  const arrivedSummaries = useMemo(
    () => clusterQueries.filter(q => q.data && !q.data.error).map(q => q.data!),
    [clusterQueries],
  )

  const failedSummaries = useMemo(
    () => clusterQueries.filter(q => q.data?.error).map(q => q.data!),
    [clusterQueries],
  )

  const overall = useMemo(() => ({
    total: {
      cpu_cores: arrivedSummaries.reduce((s, c) => s + c.total.cpu_cores, 0),
      memory_bytes: arrivedSummaries.reduce((s, c) => s + c.total.memory_bytes, 0),
      npu: arrivedSummaries.reduce((s, c) => s + c.total.npu, 0),
    },
    used: {
      cpu_cores: arrivedSummaries.reduce((s, c) => s + c.used.cpu_cores, 0),
      memory_bytes: arrivedSummaries.reduce((s, c) => s + c.used.memory_bytes, 0),
      npu: arrivedSummaries.reduce((s, c) => s + c.used.npu, 0),
    },
    available: {
      cpu_cores: arrivedSummaries.reduce((s, c) => s + c.available.cpu_cores, 0),
      memory_bytes: arrivedSummaries.reduce((s, c) => s + c.available.memory_bytes, 0),
      npu: arrivedSummaries.reduce((s, c) => s + c.available.npu, 0),
    },
    running_instances: arrivedSummaries.reduce((s, c) => s + c.running_instances, 0),
    executing_pods_count: arrivedSummaries.reduce((s, c) => s + c.executing_pods_count, 0),
    executed_pods_count: arrivedSummaries.reduce((s, c) => s + c.executed_pods_count, 0),
  }), [arrivedSummaries])

  const executingPods = useMemo(
    () => arrivedSummaries.flatMap(c => c.executing_pods || []),
    [arrivedSummaries],
  )

  const anyLoading = clustersLoading || (clusterQueries.some(q => q.isLoading) && arrivedSummaries.length === 0)
  const anyFetching = clusterQueries.some(q => q.isFetching)

  const applyFilters = () => setAppliedFilters({ clusterIds: selectedClusters })
  const resetFilters = () => { setSelectedClusters([]); setAppliedFilters({ clusterIds: [] }) }

  if (anyLoading) {
    return (
      <div className="ws-section-card">
        <LoadingState layout="section" label="正在加载资源池实时快照" />
      </div>
    )
  }

  if (clustersError) {
    return (
      <Alert
        type="error"
        showIcon
        message="资源看板数据加载失败"
        description={`无法获取集群列表：${(clustersError as Error).message}。请检查后端服务是否正常运行。`}
        action={<Button size="small" onClick={() => refetchClusters()}>重试</Button>}
      />
    )
  }

  if (allClusters.length === 0) {
    return (
      <section className="ws-section-card">
        <div className="ws-empty-state">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无已启用的算力资源池"
          >
            <Space direction="vertical" size="small">
              <Text type="secondary">请先在资源看板配置中添加 Kubernetes 集群并启用监控。</Text>
              <Button type="primary" onClick={() => navigate('/admin/resource-dashboard-config')}>
                去配置资源池
              </Button>
            </Space>
          </Empty>
        </div>
      </section>
    )
  }

  return (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={anyFetching || undefined}>
      {anyFetching && arrivedSummaries.length > 0 && <RefreshProgress label="正在刷新实时资源数据" />}

      <section className="ws-command-bar ws-command-bar--subtle" aria-label="集群筛选与刷新">
        <div className="ws-command-bar__start">
          <Text type="secondary" style={{ whiteSpace: 'nowrap' }}>集群</Text>
          <Select
            mode="multiple"
            allowClear
            maxTagCount="responsive"
            placeholder="默认全部启用集群"
            options={clusterOptions}
            value={selectedClusters}
            onChange={setSelectedClusters}
            style={{ flex: '1 1 240px', maxWidth: 480, minWidth: 200 }}
          />
        </div>
        <div className="ws-command-bar__end">
          <Button type="primary" onClick={applyFilters}>应用筛选</Button>
          <Button onClick={resetFilters}>重置</Button>
          <span className="ws-command-bar__divider" aria-hidden="true" />
          <Button
            icon={<SyncOutlined spin={anyFetching} />}
            onClick={() => clusterQueries.forEach(query => { void query.refetch() })}
            title={anyFetching ? '正在刷新资源数据…' : '刷新资源数据'}
            aria-label="刷新资源数据"
          >
            刷新
          </Button>
        </div>
      </section>

      {failedSummaries.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message={`以下集群查询失败：${failedSummaries.map(c => c.cluster_name).join('、')}`}
          description={failedSummaries.map(c => c.error).filter(Boolean).join('；')}
        />
      )}

      <section className="ws-kpi-band ws-kpi-band--cols-6" aria-label="全局算力汇总">
        <Statistic title="运行实例" value={overall.running_instances} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="执行中 Pod" value={overall.executing_pods_count} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="可用 NPU" value={formatNpu(overall.available.npu)} valueStyle={{ color: 'var(--brand-text, var(--brand-700))', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="CPU 总量" value={formatCpu(overall.total.cpu_cores)} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="内存总量" value={formatMemory(overall.total.memory_bytes)} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="NPU 总量" value={formatNpu(overall.total.npu)} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
      </section>

      <div className={cardGroups.length === 2 ? 'ws-bento-2col' : 'ws-bento-3col'}>
        {cardGroups.map(group => {
          const successfulSummaries = group.entries
            .map(entry => entry.query.data)
            .filter((summary): summary is ClusterResourceSummary => Boolean(summary && !summary.error))
          const failedEntries = group.entries.filter(entry => entry.query.error || entry.query.data?.error)
          const isLoading = group.entries.some(entry => entry.query.isLoading)
          const summary = successfulSummaries.length > 0
            ? mergeClusterSummaries(successfulSummaries, group.name)
            : null
          const errorMessage = failedEntries
            .map(entry => entry.query.data?.error || (entry.query.error as Error | null)?.message)
            .filter(Boolean)
            .join('；')
          const hardwareLabels = Array.from(new Set(
            group.entries
              .map(entry => inferHardwareLabel(entry.cluster.name))
              .filter((hardware): hardware is HardwareLabel => Boolean(hardware)),
          ))

          return (
            <Card
              key={group.key}
              variant="borderless"
              hoverable
              title={
                <Space size={8} wrap>
                  <span>{group.name}</span>
                  {hardwareLabels.map(hardware => (
                    <Tag bordered={false} key={hardware} color={HARDWARE_TAG_COLORS[hardware]}>{hardware}</Tag>
                  ))}
                </Space>
              }
              extra={
                failedEntries.length > 0 ? <Tag bordered={false} color="orange">部分异常</Tag>
                  : isLoading ? <Tag bordered={false} color="blue">加载中</Tag>
                    : <Tag bordered={false} color="green">正常</Tag>
              }
              onClick={() => summary && setSelectedClusterSummary(summary)}
              style={{ height: '100%', cursor: summary ? 'pointer' : 'default' }}
            >
              {summary ? (
                <Space direction="vertical" size={12} style={{ width: '100%' }}>
                  <ResourceUsage summary={summary} />
                  <Space size={6} wrap>
                    <Tag bordered={false}>运行实例 {summary.running_instances}</Tag>
                    <Tag bordered={false}>执行中 Pod {summary.executing_pods_count}</Tag>
                  </Space>
                  {errorMessage && <Text type="warning">部分资源池查询失败：{errorMessage}</Text>}
                </Space>
              ) : isLoading ? (
                <LoadingState layout="inline" label="正在获取集群快照" />
              ) : (
                <Alert type="error" showIcon message="集群查询失败" description={errorMessage || '暂无可用资源数据'} />
              )}
            </Card>
          )
        })}
      </div>

      <section className="ws-section-card ws-section-card--flush" aria-label="执行中 Pod 列表">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">执行中 Pod</h3>
          </div>
          <div className="ws-section-actions">
            <Tag bordered={false}>{executingPods.length} 个</Tag>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="执行中 Pod 列表">
            <PodTable data={executingPods} />
          </div>
        </div>
      </section>

      <Drawer
        title={selectedClusterSummary ? `${selectedClusterSummary.cluster_name} 节点资源使用情况` : '节点资源使用情况'}
        width={920}
        open={Boolean(selectedClusterSummary)}
        onClose={() => setSelectedClusterSummary(null)}
      >
        {selectedClusterSummary?.error ? (
          <Alert type="error" showIcon message="集群查询失败" description={selectedClusterSummary.error} />
        ) : (
          <NodeResourceTable data={selectedClusterSummary?.node_resources || []} />
        )}
      </Drawer>
    </div>
  )
}

function ResourceDashboard() {
  const [activeTab, setActiveTab] = useState('realtime')

  return (
    <div className="stripe-page-container ws-container-scope ws-stack">
      <header className="ws-page-header">
        <div>
          <h1 className="ws-page-title">资源看板</h1>
          <div className="ws-page-meta">Kubernetes 资源池 CPU · 内存 · NPU 分配</div>
        </div>
      </header>

      <Tabs
        className="workspace-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'realtime',
            label: '实时看板',
            children: <RealtimeDashboardTab active={activeTab === 'realtime'} />,
          },
          {
            key: 'trend',
            label: 'NPU 趋势',
            children: <NpuTrendTab active={activeTab === 'trend'} />,
          },
          {
            key: 'occupancy',
            label: 'NPU 卡占用趋势',
            children: <NpuOccupancyTrend />,
          },
          {
            key: 'queue-demand',
            label: 'NPU 排队与需求',
            children: <NpuQueueDemand active={activeTab === 'queue-demand'} />,
          },
        ]}
      />
    </div>
  )
}

export default ResourceDashboard
