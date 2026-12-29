import { usePermissions } from '../hooks/usePermissions'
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
  Radio,
  Row,
  Segmented,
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
  ClusterNodeMetrics,
  NodeMetricPoint,
  NodeMetricsResponse,
  NodeSeries,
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
import type { LineSeriesOption } from 'echarts'
import { EChartBox, type EChartsOption } from '../components/charts/EChartBox'
import {
  BulletTrack,
  InlineSparkline,
  RangeWhisker,
} from '../components/charts/primitives'
import { useChartPalette } from '../utils/chartPalette'
import './ResourceDashboard.css'

const { Text } = Typography

const formatCpu = (value: number) => `${value.toFixed(2)} 核`
const formatMemory = (bytes: number) => `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`
const formatNpu = (value: number) => `${value.toFixed(0)} 卡`

const percent = (used: number, total: number) => (total > 0 ? Math.round(Math.min((used / total) * 100, 100)) : 0)
const usageColor = (value: number, ct: ChartTheme) => (value >= 90 ? ct.danger : value >= 75 ? ct.warning : ct.primary)
const usageTextColor = (value: number) => (value >= 90 ? 'var(--danger-fill)' : value >= 75 ? 'var(--warning-fill)' : 'var(--brand-text, var(--brand-700))')
const usageBulletTone = (value: number): 'danger' | 'warning' | 'brand' => (
  value >= 90 ? 'danger' : value >= 75 ? 'warning' : 'brand'
)
const nodeTileTier = (avg: number): 'danger' | 'warning' | 'brand' | 'idle' => (
  avg >= 90 ? 'danger' : avg >= 75 ? 'warning' : avg >= 5 ? 'brand' : 'idle'
)

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const computeQuantile = (sorted: number[], q: number): number => {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return sorted[0]
  const pos = (sorted.length - 1) * q
  const base = Math.floor(pos)
  const rest = pos - base
  const next = sorted[base + 1]
  return next !== undefined ? sorted[base] + rest * (next - sorted[base]) : sorted[base]
}

// Keep hardware pools together in the realtime view.  New pools are configured
// as regular Kubernetes clusters, so the model is inferred from the display
// name without changing the existing API or database schema.
const HARDWARE_CARD_ORDER = ['A2', 'A3', 'A3-560T', 'A5'] as const
type HardwareLabel = (typeof HARDWARE_CARD_ORDER)[number]

const HARDWARE_TAG_COLORS: Record<HardwareLabel, string> = {
  A2: 'green',
  A3: 'geekblue',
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
  const cpuPct = percent(summary.used.cpu_cores, summary.total.cpu_cores)
  const memPct = percent(summary.used.memory_bytes, summary.total.memory_bytes)
  const npuPct = percent(summary.used.npu, summary.total.npu)

  return (
    <Space direction="vertical" style={{ width: '100%' }} size={10}>
      <div className="res-usage-row">
        <div className="res-usage-head">
          <Text>CPU</Text>
          <span className="res-usage-nums">
            <Text type="secondary">{formatCpu(summary.used.cpu_cores)} / {formatCpu(summary.total.cpu_cores)}</Text>
            <span className="res-usage-pct">{cpuPct}%</span>
          </span>
        </div>
        <BulletTrack
          value={cpuPct}
          max={100}
          ticks={[75, 90]}
          tone={usageBulletTone(cpuPct)}
          height={8}
          ariaLabel={`CPU 使用率 ${cpuPct}%`}
        />
      </div>
      <div className="res-usage-row">
        <div className="res-usage-head">
          <Text>内存</Text>
          <span className="res-usage-nums">
            <Text type="secondary">{formatMemory(summary.used.memory_bytes)} / {formatMemory(summary.total.memory_bytes)}</Text>
            <span className="res-usage-pct">{memPct}%</span>
          </span>
        </div>
        <BulletTrack
          value={memPct}
          max={100}
          ticks={[75, 90]}
          tone={usageBulletTone(memPct)}
          height={8}
          ariaLabel={`内存使用率 ${memPct}%`}
        />
      </div>
      <div className="res-usage-row">
        <div className="res-usage-head">
          <Text>NPU</Text>
          <span className="res-usage-nums">
            <Text type="secondary">{formatNpu(summary.used.npu)} / {formatNpu(summary.total.npu)}</Text>
            <span className="res-usage-pct">{npuPct}%</span>
          </span>
        </div>
        <BulletTrack
          value={npuPct}
          max={100}
          ticks={[75, 90]}
          tone={usageBulletTone(npuPct)}
          height={8}
          ariaLabel={`NPU 使用率 ${npuPct}%`}
        />
      </div>
    </Space>
  )
}

function NodeResourceTable({ data }: { data: ResourceNodeInfo[] }) {
  const visibleNodes = data.filter(record => record.total.npu > 0)
  const renderUsage = (label: string, used: number, total: number, available: number, formatter: (value: number) => string) => {
    const value = percent(used, total)
    return (
      <div className="res-usage-row">
        <div className="res-usage-head">
          <Text style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12 }}>{formatter(used)} / {formatter(total)}</Text>
          <span className="res-usage-pct">{value}%</span>
        </div>
        <BulletTrack
          value={value}
          max={100}
          ticks={[75, 90]}
          tone={usageBulletTone(value)}
          height={7}
          ariaLabel={`${label} 使用率 ${value}%`}
        />
        <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums', fontSize: 11 }}>可用 {formatter(available)}</Text>
      </div>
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
          { title: 'CPU', render: (_, record) => renderUsage(`${record.node_name} CPU`, record.used.cpu_cores, record.total.cpu_cores, record.available.cpu_cores, formatCpu), width: 220 },
          { title: '内存', render: (_, record) => renderUsage(`${record.node_name} 内存`, record.used.memory_bytes, record.total.memory_bytes, record.available.memory_bytes, formatMemory), width: 220 },
          { title: 'NPU', render: (_, record) => renderUsage(`${record.node_name} NPU`, record.used.npu, record.total.npu, record.available.npu, formatNpu), width: 180 },
          { title: '执行中 Pod', dataIndex: 'executing_pods_count', width: 120, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span> },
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
  cluster_min_avg: number
  cluster_max_avg: number
  cluster_spread: number
}

interface FleetTimeSlot {
  collected_at: string
  label: string
  p10: number | null
  p90: number | null
  mean: number | null
  min: number | null
  max: number | null
  byNode: Map<string, NodeMetricPoint>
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

function ClusterFleetEnvelopeCard({
  cluster,
  visibleNodes,
  timeRange,
  pinnedNodeNames,
  onTogglePin,
  onClearPins,
}: {
  cluster: ClusterNodeMetrics
  visibleNodes: NodeSeries[]
  timeRange: string
  pinnedNodeNames: string[]
  onTogglePin: (nodeName: string) => void
  onClearPins: () => void
}) {
  const palette = useChartPalette()
  const [viewMode, setViewMode] = useState<'envelope' | 'heatmap'>('envelope')

  const { timeSlots, sortedNodes, hottestNode, coldestNode } = useMemo(() => {
    const timeMap = new Map<string, Map<string, NodeMetricPoint>>()
    for (const node of visibleNodes) {
      for (const point of node.metrics) {
        let bucket = timeMap.get(point.collected_at)
        if (!bucket) {
          bucket = new Map()
          timeMap.set(point.collected_at, bucket)
        }
        bucket.set(node.node_name, point)
      }
    }

    const fmt = timeRange === '1h' || timeRange === '24h' ? 'HH:mm' : timeRange === '7d' ? 'MM-DD HH:mm' : 'MM-DD'
    const slots: FleetTimeSlot[] = Array.from(timeMap.entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([collected_at, byNode]) => {
        const vals = Array.from(byNode.values())
          .map(pt => pt.npu_utilization)
          .filter(Number.isFinite)
          .sort((a, b) => a - b)
        if (vals.length === 0) {
          return {
            collected_at,
            label: dayjs(collected_at).format(fmt),
            p10: null,
            p90: null,
            mean: null,
            min: null,
            max: null,
            byNode,
          }
        }
        const mean = vals.reduce((sum, v) => sum + v, 0) / vals.length
        return {
          collected_at,
          label: dayjs(collected_at).format(fmt),
          p10: Number(computeQuantile(vals, 0.1).toFixed(1)),
          p90: Number(computeQuantile(vals, 0.9).toFixed(1)),
          mean: Number(mean.toFixed(1)),
          min: Number(vals[0].toFixed(1)),
          max: Number(vals[vals.length - 1].toFixed(1)),
          byNode,
        }
      })

    const withAvg = visibleNodes
      .map(node => {
        const vals = node.metrics.map(m => m.npu_utilization).filter(Number.isFinite)
        const avg = vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : 0
        return { node, avg }
      })
      .sort((a, b) => b.avg - a.avg || a.node.node_name.localeCompare(b.node.node_name))

    const hottest = withAvg.length >= 2 ? withAvg[0].node : null
    const coldest = withAvg.length >= 2 ? withAvg[withAvg.length - 1].node : null

    return {
      timeSlots: slots,
      sortedNodes: withAvg.map(entry => entry.node),
      hottestNode: hottest,
      coldestNode: coldest && hottest && coldest.node_name !== hottest.node_name ? coldest : null,
    }
  }, [timeRange, visibleNodes])

  const pinnedSet = useMemo(() => new Set(pinnedNodeNames), [pinnedNodeNames])

  const envelopeOption = useMemo<EChartsOption>(() => {
    const xLabels = timeSlots.map(slot => slot.label)
    const bandLabel = visibleNodes.length <= 2 ? 'Min–Max 包络带' : 'P10–P90 包络带'
    const pinPalette = [
      palette.series[1] ?? '#0d9488',
      palette.series[2] ?? '#4f6bed',
      palette.warning,
      palette.series[5] ?? palette.info,
      palette.neutral,
    ]

    const extraPinnedNodes = pinnedNodeNames
      .filter(name => name !== hottestNode?.node_name && name !== coldestNode?.node_name)
      .map(name => visibleNodes.find(n => n.node_name === name))
      .filter((node): node is NodeSeries => Boolean(node))

    const legendItems: string[] = [bandLabel, '集群均值']
    const series: LineSeriesOption[] = [
      {
        name: '__p10_base',
        type: 'line',
        stack: 'fleet-envelope',
        data: timeSlots.map(slot => slot.p10),
        lineStyle: { opacity: 0 },
        areaStyle: { opacity: 0 },
        symbol: 'none',
        silent: true,
        tooltip: { show: false },
        z: 1,
      },
      {
        name: bandLabel,
        type: 'line',
        stack: 'fleet-envelope',
        data: timeSlots.map(slot => (
          slot.p10 !== null && slot.p90 !== null
            ? Number(Math.max(0, slot.p90 - slot.p10).toFixed(1))
            : null
        )),
        lineStyle: { width: 1, type: 'dashed', color: palette.brand, opacity: 0.3 },
        areaStyle: { color: palette.brand, opacity: 0.16 },
        itemStyle: { color: palette.brand },
        symbol: 'none',
        connectNulls: true,
        z: 2,
      },
      {
        name: '集群均值',
        type: 'line',
        data: timeSlots.map(slot => slot.mean),
        lineStyle: { width: 2.5, color: palette.brand },
        itemStyle: { color: palette.brand },
        symbol: 'none',
        connectNulls: true,
        emphasis: { focus: 'series' },
        z: 5,
      },
    ]

    if (hottestNode) {
      const hottestLabel = `最热 · ${hottestNode.node_name}`
      legendItems.push(hottestLabel)
      series.push({
        name: hottestLabel,
        type: 'line',
        data: timeSlots.map(slot => {
          const pt = slot.byNode.get(hottestNode.node_name)
          return pt ? Number(pt.npu_utilization.toFixed(1)) : null
        }),
        lineStyle: {
          width: pinnedSet.has(hottestNode.node_name) ? 2.6 : 1.75,
          color: palette.danger,
        },
        itemStyle: { color: palette.danger },
        symbol: 'none',
        connectNulls: true,
        emphasis: { focus: 'series' },
        z: 6,
      })
    }

    if (coldestNode) {
      const coldestLabel = `最冷 · ${coldestNode.node_name}`
      legendItems.push(coldestLabel)
      series.push({
        name: coldestLabel,
        type: 'line',
        data: timeSlots.map(slot => {
          const pt = slot.byNode.get(coldestNode.node_name)
          return pt ? Number(pt.npu_utilization.toFixed(1)) : null
        }),
        lineStyle: {
          width: pinnedSet.has(coldestNode.node_name) ? 2.4 : 1.5,
          type: pinnedSet.has(coldestNode.node_name) ? 'solid' : 'dashed',
          color: palette.info,
        },
        itemStyle: { color: palette.info },
        symbol: 'none',
        connectNulls: true,
        emphasis: { focus: 'series' },
        z: 6,
      })
    }

    extraPinnedNodes.forEach((node, idx) => {
      const color = pinPalette[idx % pinPalette.length]
      const label = `钉选 · ${node.node_name}`
      legendItems.push(label)
      series.push({
        name: label,
        type: 'line',
        data: timeSlots.map(slot => {
          const pt = slot.byNode.get(node.node_name)
          return pt ? Number(pt.npu_utilization.toFixed(1)) : null
        }),
        lineStyle: { width: 2.2, color },
        itemStyle: { color },
        symbol: 'none',
        connectNulls: true,
        emphasis: { focus: 'series' },
        z: 7,
      })
    })

    return {
      animationDuration: 280,
      grid: { top: 44, right: 18, bottom: 38, left: 46 },
      legend: {
        top: 0,
        left: 0,
        right: 0,
        type: 'scroll',
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { color: palette.textSecondary, fontSize: 12 },
        data: legendItems,
      },
      tooltip: {
        trigger: 'axis',
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        axisPointer: {
          type: 'line',
          lineStyle: { color: palette.axis, type: 'dashed' },
        },
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [raw]
          const first = items[0] as { dataIndex?: number } | undefined
          const idx = first?.dataIndex
          if (idx === undefined || !timeSlots[idx]) return ''
          const slot = timeSlots[idx]
          const lines: string[] = [
            `<div style="font-weight:600;margin-bottom:6px;font-variant-numeric:tabular-nums">${escapeHtml(dayjs(slot.collected_at).format('YYYY-MM-DD HH:mm'))}</div>`,
          ]
          if (slot.mean !== null) {
            lines.push(
              `<div style="display:flex;justify-content:space-between;gap:16px;font-variant-numeric:tabular-nums">`
              + `<span style="color:${palette.brand};font-weight:600">集群均值</span>`
              + `<strong>${slot.mean.toFixed(1)}%</strong></div>`,
            )
          }
          if (slot.p10 !== null && slot.p90 !== null) {
            lines.push(
              `<div style="display:flex;justify-content:space-between;gap:16px;color:${palette.textSecondary};font-variant-numeric:tabular-nums">`
              + `<span>${visibleNodes.length <= 2 ? 'Min–Max' : 'P10–P90'}</span>`
              + `<span>${slot.p10.toFixed(1)}% – ${slot.p90.toFixed(1)}%</span></div>`,
            )
          }
          const highlightList: Array<{ label: string; nodeName: string; color: string }> = []
          if (hottestNode) {
            highlightList.push({ label: `最热 · ${hottestNode.node_name}`, nodeName: hottestNode.node_name, color: palette.danger })
          }
          if (coldestNode) {
            highlightList.push({ label: `最冷 · ${coldestNode.node_name}`, nodeName: coldestNode.node_name, color: palette.info })
          }
          extraPinnedNodes.forEach((node, i) => {
            highlightList.push({
              label: `钉选 · ${node.node_name}`,
              nodeName: node.node_name,
              color: pinPalette[i % pinPalette.length],
            })
          })
          if (highlightList.length > 0) {
            lines.push(`<div style="margin-top:6px;padding-top:6px;border-top:1px solid ${palette.grid};display:flex;flex-direction:column;gap:3px">`)
            for (const entry of highlightList) {
              const pt = slot.byNode.get(entry.nodeName)
              if (!pt) continue
              lines.push(
                `<div style="display:flex;justify-content:space-between;gap:14px;font-variant-numeric:tabular-nums">`
                + `<span style="color:${entry.color}">${escapeHtml(entry.label)}</span>`
                + `<span><strong>${pt.npu_utilization.toFixed(1)}%</strong> · CPU ${pt.cpu_utilization.toFixed(0)}% · Pod ${pt.executing_pods_count}</span></div>`,
              )
            }
            lines.push('</div>')
          }
          return lines.join('')
        },
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: { color: palette.textSecondary, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.textSecondary, fontSize: 11, formatter: '{value}%' },
        splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
      },
      series,
    }
  }, [coldestNode, hottestNode, palette, pinnedNodeNames, pinnedSet, timeSlots, visibleNodes])

  const heatmapOption = useMemo<EChartsOption>(() => {
    const xLabels = timeSlots.map(slot => slot.label)
    const yLabels = sortedNodes.map(node => node.node_name)
    const cells: Array<[number, number, number]> = []

    sortedNodes.forEach((node, yIdx) => {
      timeSlots.forEach((slot, xIdx) => {
        const pt = slot.byNode.get(node.node_name)
        if (pt && Number.isFinite(pt.npu_utilization)) {
          cells.push([xIdx, yIdx, Number(pt.npu_utilization.toFixed(1))])
        }
      })
    })

    const ramp = palette.isDark
      ? [
          { min: 0, max: 5, label: '0–5%', color: '#1e2c42' },
          { gt: 5, lte: 25, label: '5–25%', color: '#1f3b61' },
          { gt: 25, lte: 50, label: '25–50%', color: '#27558c' },
          { gt: 50, lte: 75, label: '50–75%', color: '#3574c4' },
          { gt: 75, lt: 90, label: '75–90%', color: palette.brand },
          { gte: 90, label: '≥90%', color: palette.danger },
        ]
      : [
          { min: 0, max: 5, label: '0–5%', color: '#edf2f8' },
          { gt: 5, lte: 25, label: '5–25%', color: '#d6e6fb' },
          { gt: 25, lte: 50, label: '25–50%', color: '#9ac0f5' },
          { gt: 50, lte: 75, label: '50–75%', color: '#4b8be8' },
          { gt: 75, lt: 90, label: '75–90%', color: palette.brand },
          { gte: 90, label: '≥90%', color: palette.danger },
        ]

    return {
      animationDuration: 240,
      grid: { top: 14, right: 16, bottom: 62, left: 148 },
      tooltip: {
        position: 'top',
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (raw: unknown) => {
          const param = raw as { value?: [number, number, number] }
          const tuple = param?.value
          if (!tuple) return ''
          const [xIdx, yIdx, val] = tuple
          const slot = timeSlots[xIdx]
          const node = sortedNodes[yIdx]
          if (!slot || !node) return ''
          const pt = slot.byNode.get(node.node_name)
          return (
            `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(node.node_name)}</div>`
            + `<div style="color:${palette.textSecondary};font-variant-numeric:tabular-nums">${escapeHtml(dayjs(slot.collected_at).format('YYYY-MM-DD HH:mm'))}</div>`
            + `<div style="margin-top:4px;font-variant-numeric:tabular-nums">NPU: <strong>${val.toFixed(1)}%</strong>`
            + (pt ? ` · CPU: ${pt.cpu_utilization.toFixed(0)}% · Pod: ${pt.executing_pods_count}` : '')
            + `</div>`
            + `<div style="margin-top:4px;font-size:11px;color:${palette.textTertiary}">点击单元格可钉选/取消钉选节点曲线</div>`
          )
        },
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: { color: palette.textSecondary, fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: yLabels,
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: {
          color: palette.textSecondary,
          fontSize: 11,
          width: 136,
          overflow: 'truncate',
        },
      },
      visualMap: {
        type: 'piecewise',
        orient: 'horizontal',
        left: 'center',
        bottom: 4,
        itemWidth: 12,
        itemHeight: 10,
        itemGap: 10,
        textStyle: { color: palette.textSecondary, fontSize: 11 },
        pieces: ramp,
      },
      series: [
        {
          name: '节点 NPU 利用率',
          type: 'heatmap',
          data: cells,
          itemStyle: {
            borderColor: palette.surface,
            borderWidth: 1,
            borderRadius: 2,
          },
          emphasis: {
            itemStyle: {
              borderColor: palette.text,
              borderWidth: 1.5,
            },
          },
        },
      ],
    }
  }, [palette, sortedNodes, timeSlots])

  const heatmapEvents = useMemo(
    () => ({
      click: (params: unknown) => {
        const tuple = (params as { value?: [number, number, number] })?.value
        if (!tuple) return
        const node = sortedNodes[tuple[1]]
        if (node) onTogglePin(node.node_name)
      },
    }),
    [onTogglePin, sortedNodes],
  )

  const chartHeight = viewMode === 'heatmap'
    ? Math.max(280, Math.min(480, sortedNodes.length * 26 + 98))
    : 320

  return (
    <section className="ws-section-card">
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <h3 className="ws-section-title">{cluster.cluster_name} — 集群节点利用率包络</h3>
        </div>
        <div className="ws-section-actions">
          <div className="res-cluster-header-meta">
            <Tag bordered={false} style={{ fontVariantNumeric: 'tabular-nums' }}>{visibleNodes.length} 台机器</Tag>
            <Segmented
              size="small"
              value={viewMode}
              onChange={(val) => setViewMode(val as 'envelope' | 'heatmap')}
              options={[
                { label: '包络带', value: 'envelope' },
                { label: '热力图', value: 'heatmap' },
              ]}
            />
          </div>
        </div>
      </div>
      <div className="ws-section-body">
        {pinnedNodeNames.length > 0 && (
          <div className="res-pinned-strip" aria-label="已钉选节点">
            <span>已钉选曲线：</span>
            {pinnedNodeNames.map(nodeName => (
              <button
                key={nodeName}
                type="button"
                className="res-pinned-chip"
                onClick={() => onTogglePin(nodeName)}
                title={`取消钉选 ${nodeName}`}
              >
                <span>{nodeName}</span>
                <span aria-hidden="true">×</span>
              </button>
            ))}
            <button type="button" className="res-pinned-clear" onClick={onClearPins}>
              清除钉选
            </button>
          </div>
        )}
        <div className="ws-chart-stage">
          {viewMode === 'envelope' ? (
            <EChartBox
              option={envelopeOption}
              height={chartHeight}
              ariaLabel={`${cluster.cluster_name} P10-P90 节点 NPU 利用率包络图`}
            />
          ) : (
            <EChartBox
              option={heatmapOption}
              height={chartHeight}
              onEvents={heatmapEvents}
              ariaLabel={`${cluster.cluster_name} 节点×时间 NPU 利用率热力图`}
            />
          )}
        </div>
      </div>
    </section>
  )
}

function NpuTrendTab({ active }: { active: boolean }) {
  const can = usePermissions()
  const navigate = useNavigate()
  const ct = useChartTheme()
  const tooltipProps = useMemo(() => rechartsTooltipProps(ct), [ct])
  const axisProps = useMemo(() => rechartsAxisProps(ct), [ct])
  const gridProps = useMemo(() => rechartsGridProps(ct), [ct])
  const [timeRange, setTimeRange] = useState<string>('24h')
  const [selectedClusters] = useState<number[]>([])
  const [selectedNodes] = useState<string[]>([])
  const [hiddenLines, setHiddenLines] = useState<Set<string>>(new Set())
  const [pinnedNodesByCluster, setPinnedNodesByCluster] = useState<Record<number, string[]>>({})

  const toggleNodePin = (clusterId: number, nodeName: string) => {
    setPinnedNodesByCluster(prev => {
      const existing = prev[clusterId] ?? []
      const nextList = existing.includes(nodeName)
        ? existing.filter(item => item !== nodeName)
        : [...existing, nodeName]
      return { ...prev, [clusterId]: nextList }
    })
  }

  const clearClusterPins = (clusterId: number) => {
    setPinnedNodesByCluster(prev => ({ ...prev, [clusterId]: [] }))
  }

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
          cluster_min_avg: 0,
          cluster_max_avg: 0,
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
        cluster_min_avg: minOfAvgs,
        cluster_max_avg: maxOfAvgs,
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
        return [{ cluster, visibleNodes }]
      }),
    [selectedNodes, trendNodeMetricsData?.clusters],
  )

  const clusterExtrema = useMemo(() => {
    const extrema = new Map<number, { hottest?: string; coldest?: string }>()
    const byCluster = new Map<number, NodeSummaryRow[]>()
    for (const row of summaryRows) {
      const list = byCluster.get(row.cluster_id) ?? []
      list.push(row)
      byCluster.set(row.cluster_id, list)
    }
    for (const [clusterId, rows] of byCluster.entries()) {
      if (rows.length < 2) continue
      const sorted = [...rows].sort((a, b) => b.avg - a.avg || a.node_name.localeCompare(b.node_name))
      extrema.set(clusterId, {
        hottest: sorted[0].node_name,
        coldest: sorted[sorted.length - 1].node_name !== sorted[0].node_name
          ? sorted[sorted.length - 1].node_name
          : undefined,
      })
    }
    return extrema
  }, [summaryRows])

  const groupedSummaryRows = useMemo(() => {
    const groups = new Map<number, { cluster_id: number; cluster_name: string; rows: NodeSummaryRow[] }>()
    for (const row of summaryRows) {
      let group = groups.get(row.cluster_id)
      if (!group) {
        group = { cluster_id: row.cluster_id, cluster_name: row.cluster_name, rows: [] }
        groups.set(row.cluster_id, group)
      }
      group.rows.push(row)
    }
    return Array.from(groups.values()).map(group => ({
      ...group,
      rows: [...group.rows].sort((a, b) => b.avg - a.avg || a.node_name.localeCompare(b.node_name)),
    }))
  }, [summaryRows])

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
            {can('config.resource.read') && (<Space direction="vertical" size="small">
              <Text type="secondary">请先在资源看板配置中添加 Kubernetes 集群并启用监控。</Text>
              <Button type="primary" onClick={() => navigate('/admin/resource-dashboard-config')}>
                去配置资源池
              </Button>
            </Space>)}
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
                        dot={false}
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
                        dot={false}
                        activeDot={{ r: 4 }}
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
                        dot={false}
                        activeDot={{ r: 4 }}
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
              {visibleClusterNodeCharts.map(({ cluster, visibleNodes }) => (
                <ClusterFleetEnvelopeCard
                  key={cluster.cluster_id}
                  cluster={cluster}
                  visibleNodes={visibleNodes}
                  timeRange={timeRange}
                  pinnedNodeNames={pinnedNodesByCluster[cluster.cluster_id] ?? []}
                  onTogglePin={(nodeName) => toggleNodePin(cluster.cluster_id, nodeName)}
                  onClearPins={() => clearClusterPins(cluster.cluster_id)}
                />
              ))}
            </div>
          )}

          {groupedSummaryRows.length > 0 && (
            <section className="ws-section-card" aria-label="集群节点瓦片图">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">集群节点矩阵（点击瓦片钉选曲线）</h3>
                </div>
                <div className="ws-section-actions">
                  <div className="res-node-legend" aria-label="利用率色阶图例">
                    <span className="res-node-legend__item">
                      <i className="res-node-legend__swatch" style={{ background: 'var(--neutral-fill)' }} />
                      闲置 &lt;5%
                    </span>
                    <span className="res-node-legend__item">
                      <i className="res-node-legend__swatch" style={{ background: 'var(--brand-600)' }} />
                      正常 5–75%
                    </span>
                    <span className="res-node-legend__item">
                      <i className="res-node-legend__swatch" style={{ background: 'var(--warning-fill)' }} />
                      高载 75–90%
                    </span>
                    <span className="res-node-legend__item">
                      <i className="res-node-legend__swatch" style={{ background: 'var(--danger-fill)' }} />
                      饱和 ≥90%
                    </span>
                  </div>
                </div>
              </div>
              <div className="ws-section-body">
                <div className="res-bento-clusters">
                  {groupedSummaryRows.map(group => {
                    const summary = clusterSummaries.find(c => c.cluster_id === group.cluster_id)
                    const extrema = clusterExtrema.get(group.cluster_id)
                    const pinnedList = pinnedNodesByCluster[group.cluster_id] ?? []
                    return (
                      <div key={group.cluster_id} className="res-bento-cluster-group">
                        <div className="res-bento-cluster-head">
                          <span className="res-bento-cluster-title">
                            <span>{group.cluster_name}</span>
                            <Tag bordered={false} style={{ fontVariantNumeric: 'tabular-nums' }}>{group.rows.length} 台</Tag>
                          </span>
                          {summary && (
                            <span className="res-bento-cluster-stats">
                              <span>集群均值 {summary.cluster_avg.toFixed(1)}%</span>
                              <span>极差 {summary.cluster_spread.toFixed(1)}%</span>
                            </span>
                          )}
                        </div>
                        <div className="res-node-tile-grid">
                          {group.rows.map(row => {
                            const tier = nodeTileTier(row.avg)
                            const isPinned = pinnedList.includes(row.node_name)
                            const isHot = extrema?.hottest === row.node_name
                            const isCold = extrema?.coldest === row.node_name
                            return (
                              <button
                                key={row.key}
                                type="button"
                                aria-pressed={isPinned}
                                className={`res-node-tile res-node-tile--${tier}${isPinned ? ' is-pinned' : ''}`}
                                onClick={() => toggleNodePin(row.cluster_id, row.node_name)}
                                title={`${row.node_name} · 均值 ${row.avg.toFixed(1)}% · 区间 ${row.min.toFixed(0)}%–${row.max.toFixed(0)}%（点击钉选/取消钉选曲线）`}
                              >
                                <div className="res-node-tile__top">
                                  <span className="res-node-tile__name">{row.node_name}</span>
                                  <span className="res-node-tile__avg">{row.avg.toFixed(1)}%</span>
                                </div>
                                <div className="res-node-tile__bottom">
                                  <span>{formatNpu(row.npu_total)} · {row.min.toFixed(0)}–{row.max.toFixed(0)}%</span>
                                  <span className="res-node-tile__badges">
                                    {isHot && <span className="res-node-badge res-node-badge--hot">最热</span>}
                                    {isCold && <span className="res-node-badge res-node-badge--cold">最冷</span>}
                                    {isPinned && <span className="res-node-badge res-node-badge--pinned">已钉选</span>}
                                  </span>
                                </div>
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </section>
          )}

          <section className="ws-section-card ws-section-card--flush">
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h3 className="ws-section-title">机器利用率汇总（按集群分组）</h3>
              </div>
              <div className="ws-section-actions">
                <Text type="secondary" style={{ fontSize: 12 }}>点击行可在包络图中钉选/取消钉选</Text>
                <Tag bordered={false} style={{ fontVariantNumeric: 'tabular-nums' }}>{summaryRows.length} 台机器</Tag>
              </div>
            </div>
            <div className="ws-section-body">
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="机器利用率汇总">
                <Table<NodeSummaryRow>
                  className="workspace-table"
                  dataSource={summaryRows}
                  pagination={false}
                  scroll={summaryRows.length > 0 ? { x: 900 } : undefined}
                  rowClassName={(record) =>
                    (pinnedNodesByCluster[record.cluster_id] ?? []).includes(record.node_name)
                      ? 'res-node-row--pinned'
                      : ''
                  }
                  onRow={(record) => ({
                    onClick: () => toggleNodePin(record.cluster_id, record.node_name),
                    style: { cursor: 'pointer' },
                  })}
                  locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无机器级趋势数据" style={{ padding: '24px 0' }} /> }}
                  columns={[
                    {
                      title: '集群',
                      dataIndex: 'cluster_name',
                      width: 150,
                      filters: Array.from(new Set(summaryRows.map(r => r.cluster_name)))
                        .sort()
                        .map(v => ({ text: v, value: v })),
                      onFilter: (value, record) => record.cluster_name === value,
                    },
                    {
                      title: '机器',
                      dataIndex: 'node_name',
                      width: 240,
                      render: (nodeName: string, record: NodeSummaryRow) => {
                        const extrema = clusterExtrema.get(record.cluster_id)
                        const isPinned = (pinnedNodesByCluster[record.cluster_id] ?? []).includes(nodeName)
                        return (
                          <Space size={6} wrap>
                            <span style={{ fontWeight: isPinned ? 600 : 500 }}>{nodeName}</span>
                            {extrema?.hottest === nodeName && <span className="res-node-badge res-node-badge--hot">最热</span>}
                            {extrema?.coldest === nodeName && <span className="res-node-badge res-node-badge--cold">最冷</span>}
                            {isPinned && <span className="res-node-badge res-node-badge--pinned">已钉选</span>}
                          </Space>
                        )
                      },
                    },
                    {
                      title: '利用率区间 (低 · 均 · 峰)',
                      dataIndex: 'avg',
                      width: 190,
                      sorter: (a, b) => a.avg - b.avg,
                      render: (_: number, record: NodeSummaryRow) => (
                        <RangeWhisker
                          min={record.min}
                          mid={record.avg}
                          max={record.max}
                          domainMin={0}
                          domainMax={100}
                          width={156}
                          format={(value) => `${value.toFixed(0)}%`}
                          tone={usageBulletTone(record.avg)}
                          ariaLabel={`${record.node_name} 利用率最小 ${record.min.toFixed(1)}%、均值 ${record.avg.toFixed(1)}%、峰值 ${record.max.toFixed(1)}%`}
                        />
                      ),
                    },
                    {
                      title: '走势',
                      key: 'sparkline',
                      width: 112,
                      render: (_: unknown, record: NodeSummaryRow) => (
                        <InlineSparkline
                          values={record.metrics.map(m => m.npu_utilization)}
                          width={80}
                          height={22}
                          tone={usageBulletTone(record.avg)}
                          ariaLabel={`${record.node_name} NPU 利用率走势`}
                        />
                      ),
                    },
                    { title: 'NPU 卡数', dataIndex: 'npu_total', width: 100, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatNpu(v)}</span> },
                    {
                      title: '状态',
                      width: 140,
                      render: (_: unknown, record: NodeSummaryRow) => (
                        <Space size={4} wrap>
                          {record.avg < 5 && <Tag bordered={false} color="orange">疑似闲置</Tag>}
                          {record.max >= 100 && <Tag bordered={false} color="red">存在满载</Tag>}
                          {record.avg >= 5 && record.max < 100 && <Tag bordered={false}>正常</Tag>}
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
                          <Table.Summary.Cell index={1}><span style={{ fontVariantNumeric: 'tabular-nums' }}>{cs.nodeCount} 台</span></Table.Summary.Cell>
                          <Table.Summary.Cell index={2}>
                            <RangeWhisker
                              min={cs.cluster_min_avg}
                              mid={cs.cluster_avg}
                              max={cs.cluster_max_avg}
                              domainMin={0}
                              domainMax={100}
                              width={156}
                              format={(value) => `${value.toFixed(0)}%`}
                              tone={usageBulletTone(cs.cluster_avg)}
                              ariaLabel={`${cs.cluster_name} 节点均值范围 ${cs.cluster_min_avg.toFixed(1)}% 至 ${cs.cluster_max_avg.toFixed(1)}%，集群均值 ${cs.cluster_avg.toFixed(1)}%`}
                            />
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={3}>—</Table.Summary.Cell>
                          <Table.Summary.Cell index={4}><span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatNpu(cs.npuTotal)}</span></Table.Summary.Cell>
                          <Table.Summary.Cell index={5}>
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
  const can = usePermissions()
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
            {can('config.resource.read') && (<Space direction="vertical" size="small">
              <Text type="secondary">请先在资源看板配置中添加 Kubernetes 集群并启用监控。</Text>
              <Button type="primary" onClick={() => navigate('/admin/resource-dashboard-config')}>
                去配置资源池
              </Button>
            </Space>)}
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
