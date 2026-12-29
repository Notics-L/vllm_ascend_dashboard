import { usePermissions } from '../../hooks/usePermissions'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Col,
  Collapse,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tabs,
  Tag,
  Timeline,
  Tooltip,
  Tree,
  Typography,
  Upload,
} from 'antd'
import type { TabsProps, TableColumnsType } from 'antd'
import './ThirdPartyTab.css'
import { LoadingState, RefreshProgress } from '../LoadingFeedback'
import CompatRulesTab from './CompatRulesTab'
import CompatPreflightCard from './CompatPreflightCard'
import CompatGateTab from './CompatGateTab'
import CompatAttributionTab from './CompatAttributionTab'
import BranchPreflightTab from './BranchPreflightTab'
import DependencyGovernanceTab from './DependencyGovernanceTab'
import ModuleOverviewTab from './ModuleOverviewTab'
import RuntimeSignalsCard from './RuntimeSignalsCard'
import RunPickerModal from './RunPickerModal'
import RunStatusTag from './RunStatusTag'
import {
  CheckCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  DownloadOutlined,
  DownOutlined,
  FolderOpenOutlined,
  InboxOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SearchOutlined,
  SwapOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UploadOutlined,
  ClockCircleOutlined,
  BranchesOutlined,
} from '@ant-design/icons'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { BulletTrack, SegmentedRatioBar } from '../charts/primitives'

import {
  getThirdPartyOverview,
  getVersionHistory,
  getBaselines,
  getAutoBaselines,
  getPreflightMetrics,
  getUpstreamMatrix,
  updateUpstreamMatrix,
  syncUpstreamMatrix,
  getReleaseExemptions,
  createReleaseExemption,
  revokeReleaseExemption,
  getReleaseRuntimeConfig,
  updateReleaseRuntimeConfig,
  createOrUpdateBaseline,
  deleteBaseline,
  exportBaselines,
  previewBaselineImport,
  commitBaselineImport,
  getThirdPartyRuns,
  getThirdPartyBranches,
  getThirdPartyRunSnapshot,
  getThirdPartyRunDiff,
  getThirdPartyMetricsTrend,
  repairReleaseDurations,
  getThirdPartyPackageTrend,
  enrichThirdPartyDependencyMetrics,
  type MetricsTrendResult,
  type PackageTrendResult,
  redetectThirdParty,
  getDependencyTree,
  resolveDependencyTree,
  getDependencyTreeDiff,
  type ThirdPartyComponent,
  type AutoBaseline,
  type PreflightMetrics,
  type ReleaseExemption,
  type ReleaseRuntimeConfig,
  type UpstreamMatrixEntry,
  type ThirdPartyBaseline,
  type ThirdPartyBaselineImportRow,
  type ThirdPartyBaselineImportPreview,
  type ThirdPartyVersionHistory,
  type ThirdPartyRunItem,
  type ThirdPartyBranchInfo,
  type ThirdPartySnapshot,
  type ThirdPartySnapshotComponent,
  type ThirdPartyRunDiff,
  type ThirdPartyDiffItem,
  type ThirdPartyDependencyTree,
  type ThirdPartyDependencyNode,
  type ThirdPartyDependencyTreeDiff,
  type ThirdPartyDependencyDiffItem,
} from '@/services/releaseManagement.ts'
import { formatTimezone } from '@/utils/timezone'
import type { Workflow } from '@/services/releaseManagement'
import { useChartPalette, chartTooltipStyle } from '../../utils/chartPalette'

const { Text } = Typography

const MONO_STYLE = { fontFamily: 'var(--font-mono)', fontSize: 13 } as const
const SUBTLE_STYLE = { fontSize: 13 } as const

const inFlightThirdPartyRequests = new Map<string, Promise<unknown>>()

function dedupThirdPartyFetch<T>(key: string, fetcher: () => Promise<T>, force = false): Promise<T> {
  if (!force) {
    const existing = inFlightThirdPartyRequests.get(key)
    if (existing) return existing as Promise<T>
  }
  const promise = fetcher().finally(() => {
    if (inFlightThirdPartyRequests.get(key) === promise) {
      inFlightThirdPartyRequests.delete(key)
    }
  })
  inFlightThirdPartyRequests.set(key, promise)
  return promise
}

function formatBytes(value?: number | null): string {
  if (value == null || value <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let idx = 0
  while (size >= 1024 && idx < units.length - 1) {
    size /= 1024
    idx += 1
  }
  return `${size.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`
}

function formatCount(value?: number | null): string {
  if (value == null) return '—'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(value)
}

function formatSeconds(value?: number | null): string {
  if (value == null || value <= 0) return '—'
  if (value < 60) return `${Math.round(value)}s`
  const minutes = Math.floor(value / 60)
  if (minutes < 60) return `${minutes}m ${Math.round(value % 60)}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

/* ===================== 基线状态标签 ===================== */

function BaselineStatusTag({ status }: { status?: string }) {
  const map: Record<string, { color: string; label: string }> = {
    compliant: { color: 'success', label: '合规' },
    violation: { color: 'error', label: '违规' },
    no_baseline: { color: 'default', label: '无基线' },
  }
  const info = map[status || ''] || map.no_baseline
  return <Tag color={info.color}>{info.label}</Tag>
}

/* ===================== 执行状态标签 ===================== */

/* ===================== 版本变化标签 ===================== */

function ChangeTypeTag({ type }: { type: ThirdPartyDiffItem['change_type'] }) {
  const map: Record<string, { color: string; label: string; icon: React.ReactNode }> = {
    unchanged: { color: 'default', label: '不变', icon: null },
    changed: { color: 'error', label: '变更', icon: <SwapOutlined /> },
    variant_changed: { color: 'volcano', label: '变体变更', icon: <SwapOutlined /> },
    added: { color: 'success', label: '新增', icon: <PlusOutlined /> },
    removed: { color: 'warning', label: '移除', icon: <DeleteOutlined /> },
  }
  const info = map[type] || map.unchanged
  return (
    <Tag color={info.color}>
      {info.icon} {info.label}
    </Tag>
  )
}

/* ===================== 版本历史 Drawer ===================== */

function VersionHistoryDrawer({
  open, onClose, componentName, branch, workflowId, onSelectRun,
}: {
  open: boolean
  onClose: () => void
  componentName: string | null
  branch?: string | null
  workflowId?: number
  onSelectRun?: (runId: number) => void
}) {
  const { message } = App.useApp()
  const chartPalette = useChartPalette()
  const [loading, setLoading] = useState(false)
  const [history, setHistory] = useState<ThirdPartyVersionHistory[]>([])
  const [view, setView] = useState<'table' | 'timeline' | 'trend'>('timeline')
  const [onlyChanges, setOnlyChanges] = useState(true)
  const [visibleCount, setVisibleCount] = useState(20)
  const [statusFilter, setStatusFilter] = useState('all')
  const [anomalyFilter, setAnomalyFilter] = useState('all')
  const [versionKeyword, setVersionKeyword] = useState('')
  const [trend, setTrend] = useState<PackageTrendResult | null>(null)
  const [trendGranularity, setTrendGranularity] = useState<'month' | 'year'>('month')
  const [trendLoading, setTrendLoading] = useState(false)

  const drawerTooltipStyle = useMemo(() => chartTooltipStyle(chartPalette), [chartPalette])

  useEffect(() => {
    if (!open || !componentName) return
    const controller = new AbortController()
    setLoading(true)
    const key = `tp:history:${componentName}:${branch ?? ''}:${workflowId ?? ''}`
    dedupThirdPartyFetch(key, () => getVersionHistory(componentName, 100, branch || undefined, workflowId))
      .then((data) => {
        if (!controller.signal.aborted) setHistory(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) message.error('加载版本历史失败')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
    }
  }, [open, componentName, branch, workflowId, message])

  useEffect(() => {
    setVisibleCount(20)
  }, [onlyChanges, statusFilter, anomalyFilter, versionKeyword, componentName, branch, open])

  useEffect(() => {
    setStatusFilter('all')
    setAnomalyFilter('all')
    setVersionKeyword('')
    setOnlyChanges(true)
  }, [componentName, branch, open])

  useEffect(() => {
    if (!open || !componentName || view !== 'trend') return
    const controller = new AbortController()
    setTrendLoading(true)
    const key = `tp:pkgTrend:${componentName}:${trendGranularity}:${branch ?? ''}`
    dedupThirdPartyFetch(key, () => getThirdPartyPackageTrend(componentName, trendGranularity, branch || undefined))
      .then((data) => {
        if (!controller.signal.aborted) setTrend(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) setTrend(null)
      })
      .finally(() => {
        if (!controller.signal.aborted) setTrendLoading(false)
      })
    return () => {
      controller.abort()
    }
  }, [open, componentName, view, trendGranularity, branch])

  const trendSizesChartData = useMemo(
    () => (trend?.sizes ?? []).map((item) => ({
      label: item.date ? item.date.slice(5, 10) : '',
      mb: Math.round((item.size_bytes / 1024 / 1024) * 10) / 10,
      version: item.version,
    })),
    [trend?.sizes],
  )

  const versionTableColumns = useMemo<TableColumnsType<ThirdPartyVersionHistory>>(() => [
    {
      title: '版本',
      dataIndex: 'version',
      width: 200,
      ellipsis: { showTitle: true },
      render: (v: string) => (
        <Tag style={{ whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', marginInlineEnd: 0 }}>{v}</Tag>
      ),
    },
    {
      title: '变化',
      width: 84,
      render: (_: unknown, r: ThirdPartyVersionHistory, index: number) => {
        const older = history[index + 1]
        if (!older) return <Text type="secondary">—</Text>
        return older.version === r.version
          ? <Tag>相同</Tag>
          : <Tag color="orange">变更</Tag>
      },
    },
    { title: 'Run ID', dataIndex: 'run_id', width: 118, render: (v: number) => <span style={{ fontFamily: 'var(--font-mono)' }}>{v}</span> },
    {
      title: '分支',
      dataIndex: 'branch',
      width: 230,
      ellipsis: { showTitle: true },
      render: (v?: string) => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{v || '—'}</span>,
    },
    {
      title: 'Commit',
      dataIndex: 'commit_sha',
      width: 104,
      render: (v?: string) => v ? <code style={{ fontSize: 12 }}>{v}</code> : '—',
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 96,
      render: (v?: string) => <RunStatusTag status={v} />,
    },
    {
      title: '指标异常',
      width: 120,
      render: (_: unknown, r: ThirdPartyVersionHistory) => {
        if (!r.anomaly) return <Text type="secondary">—</Text>
        const labels = (r.anomaly_metrics || []).map((metric) => ({
          image_size: '镜像',
          duration: '时长',
          dependency_size: '依赖',
        }[metric] || metric))
        return <Tag color="red">{labels.join('、') || '异常'}</Tag>
      },
    },
    {
      title: '镜像体积',
      dataIndex: 'image_size_bytes',
      width: 110,
      render: (v?: number | null) => formatBytes(v),
    },
    {
      title: '构建耗时',
      dataIndex: 'wall_duration',
      width: 110,
      render: (_: unknown, r: ThirdPartyVersionHistory) => formatSeconds(r.wall_duration ?? r.exec_duration),
    },
    { title: '时间', dataIndex: 'used_at', width: 168, render: (v: string) => <span style={{ whiteSpace: 'nowrap' }}>{formatTimezone(v)}</span> },
  ], [history])

  const runGroups = useMemo(() => {
    type Group = {
      runId: number
      internalRunId: number
      versions: string[]
      branch: string | null
      commitSha?: string
      status?: string
      usedAt: string
      imageSize?: number | null
      wallDuration?: number | null
      execDuration?: number | null
      anomaly: boolean
      anomalyMetrics: string[]
    }
    const map = new Map<number, Group>()
    for (const item of history) {
      const existing = map.get(item.run_id)
      if (!existing) {
        map.set(item.run_id, {
          runId: item.run_id,
          internalRunId: item.internal_run_id ?? item.run_id,
          versions: [item.version],
          branch: item.branch,
          commitSha: item.commit_sha,
          status: item.status,
          usedAt: item.used_at,
          imageSize: item.image_size_bytes,
          wallDuration: item.wall_duration,
          execDuration: item.exec_duration,
          anomaly: !!item.anomaly,
          anomalyMetrics: [...(item.anomaly_metrics || [])],
        })
      } else if (!existing.versions.includes(item.version)) {
        existing.versions.push(item.version)
      }
      if (existing && item.anomaly) {
        existing.anomaly = true
        for (const metric of item.anomaly_metrics || []) {
          if (!existing.anomalyMetrics.includes(metric)) {
            existing.anomalyMetrics.push(metric)
          }
        }
      }
    }
    const list = Array.from(map.values())
    return list.map((group, index) => {
      const older = list[index + 1]
      const sameAsOlder = older
        ? [...group.versions].sort().join('|') === [...older.versions].sort().join('|')
        : false
      return {
        ...group,
        changed: !!older && !sameAsOlder,
        isLatest: index === 0,
      }
    })
  }, [history])

  const changeCount = runGroups.filter((group) => group.changed).length
  const filteredGroups = useMemo(() => {
    const keyword = versionKeyword.trim().toLowerCase()
    return runGroups.filter((group, index) => {
      if (onlyChanges && !(group.changed || index === 0)) return false
      const status = String(group.status || '').toLowerCase()
      if (statusFilter === 'other') {
        if (['success', 'failure', 'cancelled', 'in_progress'].includes(status)) return false
      } else if (statusFilter !== 'all' && status !== statusFilter) {
        return false
      }
      if (anomalyFilter === 'anomaly' && !group.anomaly) return false
      if (anomalyFilter === 'normal' && group.anomaly) return false
      if (keyword && !group.versions.some((version) => version.toLowerCase().includes(keyword))) {
        return false
      }
      return true
    })
  }, [runGroups, onlyChanges, statusFilter, anomalyFilter, versionKeyword])
  const visibleGroups = filteredGroups.slice(0, visibleCount)

  const timelineItems = visibleGroups.map((group) => {
    const multiple = group.versions.length > 1
    return {
      color: group.anomaly ? 'red' : group.changed ? 'orange' : 'gray',
      dot: group.anomaly || group.changed ? <ClockCircleOutlined /> : undefined,
      children: (
        <div>
          <Space size={6} wrap>
            {group.versions.map((version) => (
              <Tag key={version} style={{ fontFamily: 'var(--font-mono)', marginInlineEnd: 0 }}>{version}</Tag>
            ))}
            {multiple && <Tag color="red">同一次构建多版本</Tag>}
            {group.changed
              ? <Tag color="orange">变更</Tag>
              : group.isLatest ? <Tag color="blue">当前</Tag> : <Tag>相同</Tag>}
            {group.anomaly && (
              <Tag color="red">
                指标异常：{group.anomalyMetrics.map((metric) => ({
                  image_size: '镜像体积',
                  duration: '构建时长',
                  dependency_size: '依赖总体积',
                }[metric] || metric)).join('、')}
              </Tag>
            )}
            <RunStatusTag status={group.status} />
            <Text type="secondary" className="tp-meta-text">{formatTimezone(group.usedAt)}</Text>
          </Space>
          <div className="tp-timeline-meta">
            #{group.runId} · 分支 {group.branch || '—'} · commit {group.commitSha || '—'}
            {' '}· 镜像 {formatBytes(group.imageSize)}
            {' '}· 耗时 {formatSeconds(group.wallDuration ?? group.execDuration)}
            {onSelectRun && (
              <Button
                type="link"
                size="small"
                className="tp-inline-link-btn"
                onClick={() => { onSelectRun(group.internalRunId); onClose() }}
              >
                查看该次体检
              </Button>
            )}
          </div>
        </div>
      ),
    }
  })

  return (
    <Modal
      rootClassName="third-party-tab-modal"
      title={
        <span>
          <SafetyOutlined className="tp-accent-icon" />
          版本历史 — {componentName}
          {branch && <Tag color="blue" className="tp-tag-ml">仅 {branch}</Tag>}
        </span>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={1100}
      style={{ maxWidth: '95vw', top: 24 }}
    >
      <Tabs
        size="small"
        activeKey={view}
        onChange={(k) => setView(k as 'table' | 'timeline' | 'trend')}
        items={[
          {
            key: 'timeline',
            label: '时间轴',
            children: (
              <div className="tp-refresh-host" aria-busy={loading}>
                {loading && history.length > 0 && (
                  <RefreshProgress label="正在刷新版本历史" />
                )}
                {loading && history.length === 0 ? (
                  <LoadingState layout="section" label="正在加载版本历史…" />
                ) : history.length === 0 ? (
                  <div className="ws-empty-state">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无版本历史" />
                  </div>
                ) : (
                  <div className={loading ? 'ws-stale' : undefined}>
                    <Space wrap className="tp-block-gap">
                      <Switch
                        size="small"
                        checked={onlyChanges}
                        onChange={setOnlyChanges}
                        checkedChildren="仅看变更"
                        unCheckedChildren="全部"
                      />
                      <Select
                        size="small"
                        value={statusFilter}
                        onChange={setStatusFilter}
                        style={{ width: 110 }}
                        options={[
                          { value: 'all', label: '全部状态' },
                          { value: 'success', label: '成功' },
                          { value: 'failure', label: '失败' },
                          { value: 'cancelled', label: '已取消' },
                          { value: 'in_progress', label: '进行中' },
                          { value: 'other', label: '其他' },
                        ]}
                      />
                      <Select
                        size="small"
                        value={anomalyFilter}
                        onChange={setAnomalyFilter}
                        style={{ width: 110 }}
                        options={[
                          { value: 'all', label: '全部指标' },
                          { value: 'anomaly', label: '仅异常' },
                          { value: 'normal', label: '仅正常' },
                        ]}
                      />
                      <Input
                        size="small"
                        allowClear
                        value={versionKeyword}
                        onChange={(event) => setVersionKeyword(event.target.value)}
                        placeholder="搜索版本"
                        style={{ width: 180 }}
                      />
                      <Text type="secondary" className="tp-meta-text">
                        共 {runGroups.length} 次构建，{changeCount} 次版本变更；同一次构建的多个版本合并展示
                        {filteredGroups.length !== runGroups.length ? `；筛选后 ${filteredGroups.length} 次` : ''}
                      </Text>
                    </Space>
                    {visibleGroups.length === 0 ? (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无符合筛选条件的记录" />
                      </div>
                    ) : (
                      <Timeline items={timelineItems} className="tp-table-top" />
                    )}
                    {filteredGroups.length > visibleCount && (
                      <Button
                        onClick={() => setVisibleCount((count) => count + 20)}
                        style={{ marginTop: 4 }}
                      >
                        加载更多（还有 {filteredGroups.length - visibleCount} 次构建）
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ),
          },
          {
            key: 'trend',
            label: '趋势图',
            children: (
              <div className="tp-refresh-host" aria-busy={trendLoading}>
                {trendLoading && Boolean(trend) && (
                  <RefreshProgress label="正在刷新趋势数据" />
                )}
                {trendLoading && !trend ? (
                  <LoadingState layout="section" label="正在加载趋势数据…" />
                ) : !trend ? (
                  <div className="ws-empty-state">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />
                  </div>
                ) : (
                  <div className={trendLoading ? 'ws-stale' : undefined}>
                    {trend.note && (
                      <Alert type="info" showIcon className="tp-block-gap" message={trend.note} />
                    )}
                    <Space wrap className="tp-block-gap-sm">
                      <Text strong>下载量趋势</Text>
                      <Select
                        size="small"
                        value={trendGranularity}
                        onChange={(value) => setTrendGranularity(value)}
                        style={{ width: 100 }}
                        options={[
                          { value: 'month', label: '月度' },
                          { value: 'year', label: '年度' },
                        ]}
                      />
                      <Text type="secondary" className="tp-meta-text">
                        来自 pypistats 日级历史聚合，当前展示最近 {trendGranularity === 'year' ? '5 年' : '24 个月'}
                      </Text>
                    </Space>
                    {trend.downloads.length > 0 ? (
                      <div className="tp-chart-box--spaced">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={trend.downloads}>
                            <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                            <XAxis
                              dataKey="period"
                              fontSize={12}
                              tick={{ fill: chartPalette.textTertiary }}
                              axisLine={{ stroke: chartPalette.axis }}
                              tickLine={false}
                            />
                            <YAxis
                              fontSize={12}
                              tick={{ fill: chartPalette.textTertiary }}
                              axisLine={{ stroke: chartPalette.axis }}
                              tickLine={false}
                              tickFormatter={(value) => formatCount(Number(value))}
                            />
                            <RechartsTooltip
                              contentStyle={drawerTooltipStyle}
                              formatter={(value) => [formatCount(Number(value)), '下载量']}
                            />
                            <Line type="monotone" dataKey="downloads" name="下载量" stroke={chartPalette.brand} dot={false} />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="ws-empty-state tp-block-gap">
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description="暂无下载量历史，后台采集任务执行后生成"
                        />
                      </div>
                    )}
                    <Space wrap className="tp-block-gap-sm">
                      <Text strong>体积变化</Text>
                      <Text type="secondary" className="tp-meta-text">
                        来自各次构建依赖树的包体积，分支{branch ? ` ${branch}` : '不限'}
                      </Text>
                    </Space>
                    {trendSizesChartData.length > 0 ? (
                      <div className="tp-chart-box--md">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={trendSizesChartData}>
                            <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                            <XAxis
                              dataKey="label"
                              fontSize={12}
                              tick={{ fill: chartPalette.textTertiary }}
                              axisLine={{ stroke: chartPalette.axis }}
                              tickLine={false}
                            />
                            <YAxis
                              unit="MB"
                              fontSize={12}
                              tick={{ fill: chartPalette.textTertiary }}
                              axisLine={{ stroke: chartPalette.axis }}
                              tickLine={false}
                            />
                            <RechartsTooltip
                              contentStyle={drawerTooltipStyle}
                              formatter={(value) => [`${value} MB`, '体积']}
                            />
                            <Line
                              type="monotone"
                              dataKey="mb"
                              name="体积(MB)"
                              stroke={chartPalette.warning}
                              dot={{ fill: chartPalette.warning, stroke: chartPalette.surface }}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="ws-empty-state">
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description="暂无体积历史，需先解析依赖树并补全体积"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            ),
          },
          {
            key: 'table',
            label: '表格',
            children: (
              <Table
                dataSource={history}
                rowKey={(r) => `${r.run_id}-${r.version}`}
                size="small"
                loading={loading}
                scroll={{ x: 1000, y: 400 }}
                tableLayout="fixed"
                pagination={{ pageSize: 10 }}
                columns={versionTableColumns}
              />
            ),
          },
        ]}
      />
    </Modal>
  )
}

/* ===================== 基线管理 Modal ===================== */

function BaselineModal({
  open, onClose, editingBaseline, refreshBaselines,
}: {
  open: boolean
  onClose: () => void
  editingBaseline: ThirdPartyBaseline | null
  refreshBaselines: () => void
}) {
  const { message } = App.useApp()
  const [form] = Form.useForm()
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (editingBaseline) {
      form.setFieldsValue({
        component_name: editingBaseline.component_name,
        approved_versions: editingBaseline.approved_versions.join(', '),
        min_version: editingBaseline.min_version,
        max_version: editingBaseline.max_version,
        notes: editingBaseline.notes,
        is_active: editingBaseline.is_active,
      })
    } else {
      form.resetFields()
    }
  }, [editingBaseline, open, form])

  const handleSubmit = async () => {
    const values = await form.validateFields()
    setSubmitting(true)
    try {
      await createOrUpdateBaseline({
        component_name: values.component_name,
        approved_versions: values.approved_versions
          .split(',')
          .map((v: string) => v.trim())
          .filter(Boolean),
        min_version: values.min_version || null,
        max_version: values.max_version || null,
        notes: values.notes || null,
        is_active: values.is_active ?? true,
      })
      message.success('基线保存成功')
      form.resetFields()
      onClose()
      refreshBaselines()
    } catch {
      message.error('保存失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      rootClassName="third-party-tab-modal"
      title={editingBaseline ? '编辑基线' : '新增基线'}
      open={open}
      onCancel={onClose}
      destroyOnHidden
      maskClosable={false}
      onOk={handleSubmit}
      confirmLoading={submitting}
      width={600}
    >
      <Form form={form} layout="vertical">
        <Form.Item name="component_name" label="组件名称" rules={[{ required: true, message: '请输入组件名称' }]}>
          <Input placeholder="例如: torch" readOnly={!!editingBaseline} />
        </Form.Item>
        <Form.Item name="approved_versions" label="批准版本（逗号分隔）" rules={[{ required: true, message: '请输入批准版本' }]}>
          <Input placeholder="例如: 2.0.0, 2.1.0" />
        </Form.Item>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="min_version" label="最低版本">
              <Input placeholder="例如: 2.0.0" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="max_version" label="最高版本">
              <Input placeholder="例如: 2.5.0" />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="notes" label="备注">
          <Input.TextArea rows={2} placeholder="可选说明" />
        </Form.Item>
        <Form.Item name="is_active" label="启用" valuePropName="checked" initialValue={true}>
          <Switch checkedChildren="启用" unCheckedChildren="停用" />
        </Form.Item>
      </Form>
    </Modal>
  )
}

/* ===================== 主组件 ===================== */

interface ThirdPartyTabProps {
  selectedIds: number[] | null
  workflows?: Workflow[]
  onOpenAiEvaluation?: () => void
  onWorkflowChange?: (id: number | undefined) => void
  onBranchChange?: (branch: string | undefined) => void
  subtabRequest?: { key: string; seq: number } | null
  selectedBranch?: string | null
}

function CategoryComponentTable({
  items,
  columns,
}: {
  items: ThirdPartySnapshot['components']
  columns: TableColumnsType<ThirdPartySnapshot['components'][0]>
}) {
  const [keyword, setKeyword] = useState('')
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return items
    return items.filter((c) =>
      [c.component_name, c.component_version, c.source_file, c.version_constraint]
        .some((v) => (v || '').toLowerCase().includes(kw)),
    )
  }, [items, keyword])
  return (
    <>
      <Space className="tp-block-gap-sm">
        <Input
          size="small"
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索组件 / 版本 / 来源"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 260 }}
        />
        <Text type="secondary">共 {filtered.length} 个</Text>
      </Space>
      <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="分类组件列表">
        <Table
          dataSource={filtered}
          rowKey={(r) => `${r.component_name}-${r.component_version}`}
          size="small"
          pagination={{
            pageSize: 10,
            showSizeChanger: false,
            showTotal: (t) => `共 ${t} 个`,
          }}
          scroll={{ x: 1100 }}
          tableLayout="fixed"
          columns={columns}
        />
      </div>
    </>
  )
}

const mkMockDepNode = (
  name: string,
  version: string,
  depth: number,
  parentPath: string | null,
  children: ThirdPartyDependencyNode[] = [],
): ThirdPartyDependencyNode => ({
  name,
  version,
  version_constraint: null,
  parent_name: parentPath ? parentPath.split('>').pop() ?? null : null,
  parent_path: parentPath,
  path: parentPath ? `${parentPath}>${name}` : name,
  depth,
  is_root: depth === 0,
  status: 'resolved',
  extras: [],
  requires_python: null,
  summary: null,
  children,
})

const isLocalPreview = (): boolean => {
  if (import.meta.env.DEV) return true
  const host = window.location.hostname
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.')
  )
}

const DEV_MOCK_DEP_TREE: ThirdPartyDependencyTree = {
  run_id: -1,
  resolved_at: new Date().toISOString(),
  node_count: 14,
  max_depth: 3,
  roots: [
    mkMockDepNode('vllm', '0.34.0', 0, null, [
      mkMockDepNode('torch', '2.15.0', 1, 'vllm', [
        mkMockDepNode('numpy', '2.3.5', 2, 'vllm>torch'),
        mkMockDepNode('sympy', '1.14.0', 2, 'vllm>torch'),
      ]),
      mkMockDepNode('transformers', '5.27.0', 1, 'vllm', [
        mkMockDepNode('tokenizers', '0.22.1', 2, 'vllm>transformers'),
      ]),
      mkMockDepNode('compressed-tensors', '0.20.1', 1, 'vllm', [
        mkMockDepNode('pydantic', '2.14.4', 2, 'vllm>compressed-tensors'),
      ]),
    ]),
    mkMockDepNode('torch-npu', '2.15.0.post1', 0, null, [
      mkMockDepNode('torch', '2.15.0', 1, 'torch-npu'),
    ]),
    mkMockDepNode('datasets', '5.2.0', 0, null, [
      mkMockDepNode('pyarrow', '21.0.0', 1, 'datasets'),
      mkMockDepNode('huggingface-hub', '1.2.0', 1, 'datasets'),
    ]),
  ],
  nodes: [],
}

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function BaselineImportModal({
  open, onClose, onSuccess,
}: {
  open: boolean
  onClose: () => void
  onSuccess: () => void
}) {
  const { message } = App.useApp()
  const canExport = usePermissions()('release.export')
  const [loading, setLoading] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [rows, setRows] = useState<ThirdPartyBaselineImportRow[]>([])
  const [fileName, setFileName] = useState('')
  const [defaultAction, setDefaultAction] = useState<'skip' | 'update' | 'merge'>('merge')
  const [errorOnly, setErrorOnly] = useState(false)
  const [errorFilterRows, setErrorFilterRows] = useState<number[]>([])

  useEffect(() => {
    if (!open) {
      setRows([])
      setFileName('')
      setDefaultAction('merge')
      setErrorOnly(false)
      setErrorFilterRows([])
    }
  }, [open])

  const handleFile = async (file: File) => {
    setLoading(true)
    try {
      const preview: ThirdPartyBaselineImportPreview = await previewBaselineImport(file)
      setFileName(file.name)
      setErrorOnly(false)
      setErrorFilterRows([])
      setRows(preview.rows.map((r) => ({
        ...r,
        notes: r.errors.length > 0 ? null : r.notes,
        action: r.exists ? defaultAction : 'merge',
      })))
      if (preview.error_count > 0) {
        message.warning(`解析完成，有 ${preview.error_count} 行需要修正`)
      } else {
        message.success(`解析完成，共 ${preview.total} 行`)
      }
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '文件解析失败')
    } finally {
      setLoading(false)
    }
    return false
  }

  const patchRow = useCallback((rowNo: number, patch: Partial<ThirdPartyBaselineImportRow>) => {
    setRows((prev) => prev.map((r) => (
      r.row === rowNo ? { ...r, ...patch } : r
    )))
  }, [])

  const cmpVersion = (a: string, b: string): number => {
    const pa = a.split(/[.\-+_]/).map((x) => parseInt(x, 10) || 0)
    const pb = b.split(/[.\-+_]/).map((x) => parseInt(x, 10) || 0)
    const len = Math.max(pa.length, pb.length)
    for (let i = 0; i < len; i += 1) {
      const da = pa[i] || 0
      const db = pb[i] || 0
      if (da !== db) return da - db
    }
    return 0
  }

  const validateRows = (list: ThirdPartyBaselineImportRow[]) => {
    const seen = new Set<string>()
    return list.map((r) => {
      const errors: string[] = []
      const name = (r.component_name || '').trim()
      if (!name) {
        errors.push('组件名称不能为空')
      } else if (seen.has(name)) {
        errors.push('文件内组件名称重复')
      } else {
        seen.add(name)
      }
      if (r.min_version && r.max_version && cmpVersion(r.min_version, r.max_version) > 0) {
        errors.push('最小版本大于最大版本')
      }
      return { ...r, errors }
    })
  }

  const handleRecheck = () => {
    const next = validateRows(rows)
    setRows(next)
    const errorRows = next.filter((r) => r.errors.length > 0).map((r) => r.row)
    if (errorOnly) {
      setErrorFilterRows((prev) => Array.from(new Set([...prev, ...errorRows])))
    }
    if (errorRows.length > 0) {
      message.warning(`检测完成，仍有 ${errorRows.length} 行错误`)
    } else {
      message.success('检测完成，所有错误已修复')
    }
  }

  const errorCount = rows.filter((r) => r.errors.length > 0).length
  const displayRows = errorOnly
    ? rows.filter((r) => errorFilterRows.includes(r.row))
    : rows

  const handleShowErrors = () => {
    setErrorFilterRows(rows.filter((r) => r.errors.length > 0).map((r) => r.row))
    setErrorOnly(true)
  }

  const handleCommit = async () => {
    setCommitting(true)
    try {
      const result = await commitBaselineImport(rows, defaultAction)
      message.success(
        `导入完成：新增 ${result.created}，更新 ${result.updated}，合并 ${result.merged}，跳过 ${result.skipped}`
        + (result.failed ? `，失败 ${result.failed}` : ''),
      )
      onSuccess()
      onClose()
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '基线导入失败')
    } finally {
      setCommitting(false)
    }
  }

  const columns: TableColumnsType<ThirdPartyBaselineImportRow> = useMemo(() => [
    { title: '行', dataIndex: 'row', width: 52 },
    {
      title: '组件名称',
      dataIndex: 'component_name',
      width: 160,
      render: (v: string, r) => (
        <Input size="small" value={v} onChange={(e) => patchRow(r.row, { component_name: e.target.value })} />
      ),
    },
    {
      title: '分类',
      dataIndex: 'component_category',
      width: 110,
      render: (v: string | null, r) => (
        <Input size="small" value={v || ''} onChange={(e) => patchRow(r.row, { component_category: e.target.value || null })} />
      ),
    },
    {
      title: '批准版本',
      dataIndex: 'approved_versions',
      width: 220,
      render: (v: string[], r) => (
        <Input
          size="small"
          value={(v || []).join(', ')}
          placeholder="多个版本用逗号分隔"
          onChange={(e) => patchRow(r.row, {
            approved_versions: e.target.value.split(/[,，;；\n\r、]/).map((s) => s.trim()).filter(Boolean),
          })}
        />
      ),
    },
    {
      title: '版本范围',
      width: 190,
      render: (_v, r) => (
        <Space size={4}>
          <Input
            size="small"
            style={{ width: 84 }}
            placeholder="最小"
            value={r.min_version || ''}
            onChange={(e) => patchRow(r.row, { min_version: e.target.value || null })}
          />
          <span>~</span>
          <Input
            size="small"
            style={{ width: 84 }}
            placeholder="最大"
            value={r.max_version || ''}
            onChange={(e) => patchRow(r.row, { max_version: e.target.value || null })}
          />
        </Space>
      ),
    },
    {
      title: '备注',
      dataIndex: 'notes',
      width: 150,
      render: (v: string | null, r) => (
        <Input size="small" value={v || ''} onChange={(e) => patchRow(r.row, { notes: e.target.value || null })} />
      ),
    },
    {
      title: '启用',
      dataIndex: 'is_active',
      width: 64,
      render: (v: boolean, r) => (
        <Switch size="small" checked={v} onChange={(checked) => patchRow(r.row, { is_active: checked })} />
      ),
    },
    {
      title: '状态',
      width: 120,
      render: (_v, r) => {
        if (r.errors.length > 0) {
          return <Tooltip title={r.errors.join('；')}><Tag color="red">错误</Tag></Tooltip>
        }
        if (errorOnly && errorFilterRows.includes(r.row)) {
          return <Tag color="green">已修复</Tag>
        }
        return r.exists
          ? <Tooltip title="数据库已存在同名组件基线"><Tag color="orange">已存在</Tag></Tooltip>
          : <Tag color="green">新增</Tag>
      },
    },
    {
      title: '已存在处理',
      width: 120,
      render: (_v, r) => r.exists ? (
        <Select
          size="small"
          style={{ width: 104 }}
          value={r.action || defaultAction}
          onChange={(value) => patchRow(r.row, { action: value as 'skip' | 'update' | 'merge' })}
          options={[
            { value: 'merge', label: '合并' },
            { value: 'update', label: '覆盖' },
            { value: 'skip', label: '跳过' },
          ]}
        />
      ) : <Text type="secondary">新增</Text>,
    },
  ], [defaultAction, errorOnly, errorFilterRows, patchRow])

  return (
    <Modal
      rootClassName="third-party-tab-modal"
      title={<span><UploadOutlined className="tp-accent-icon" />批量导入基线</span>}
      open={open}
      onCancel={onClose}
      width={1200}
      style={{ maxWidth: '96vw', top: 24 }}
      styles={{ body: { maxHeight: '68vh', overflowY: 'auto' } }}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button
            type="primary"
            loading={committing}
            disabled={rows.length === 0 || errorCount > 0}
            onClick={handleCommit}
          >
            确认导入{rows.length > 0 ? `（${rows.length}）` : ''}
          </Button>
        </Space>
      }
    >
      <Upload.Dragger
        accept=".xlsx,.csv"
        maxCount={1}
        showUploadList={false}
        disabled={loading}
        beforeUpload={(file) => { void handleFile(file as File); return false }}
      >
        <p><InboxOutlined className="tp-upload-icon" /></p>
        <p className="tp-upload-title">点击或拖拽上传 Excel / CSV 文件</p>
        <p className="tp-upload-hint">
          先解析预览，可手动修改，确认后再导入
        </p>
      </Upload.Dragger>

      <Space wrap style={{ marginTop: 12 }}>
        <Button disabled={!canExport} size="small" icon={<DownloadOutlined />} onClick={() => void exportBaselines(true).then((b) => downloadBlob(b, 'third_party_baseline_template.xlsx'))}>
          下载模板
        </Button>
        <span style={{ color: 'var(--text-secondary)' }}>已存在项默认处理：</span>
        <Select
          size="small"
          style={{ width: 120 }}
          value={defaultAction}
          onChange={(value) => {
            const action = value as 'skip' | 'update' | 'merge'
            setDefaultAction(action)
            setRows((prev) => prev.map((r) => (r.exists ? { ...r, action } : r)))
          }}
          options={[
            { value: 'merge', label: '合并' },
            { value: 'update', label: '覆盖' },
            { value: 'skip', label: '跳过' },
          ]}
        />
        {fileName && <Text type="secondary">已解析：{fileName}</Text>}
      </Space>

      {errorCount > 0 && (
        <Alert
          style={{ marginTop: 12 }}
          type="error"
          showIcon
          message={`有 ${errorCount} 行存在错误，请修正后点击「重新检测」`}
          description="修改后不会自动消除错误标记，需手动重新检测；已修正的行会保留在错误视图中并标注「已修复」。错误行的备注不会随导入写入，请按需重新填写。"
          action={
            <Space>
              <Button size="small" type="primary" danger onClick={handleShowErrors}>
                仅看错误（{errorCount}）
              </Button>
              <Popconfirm
                title={`删除 ${errorCount} 行错误数据？`}
                okText="删除"
                cancelText="取消"
                onConfirm={() => {
                  setRows((prev) => prev.filter((r) => r.errors.length === 0))
                  setErrorFilterRows([])
                  setErrorOnly(false)
                }}
              >
                <Button size="small" danger>删除错误行</Button>
              </Popconfirm>
            </Space>
          }
        />
      )}

      {errorOnly && (
        <Space style={{ marginTop: 12 }}>
          <Tag color="red">错误视图（{errorFilterRows.length}）</Tag>
          <Tag color="green">已修复 {errorFilterRows.filter((row) => { const r = rows.find((x) => x.row === row); return r && r.errors.length === 0 }).length}</Tag>
          <Button size="small" type="primary" onClick={handleRecheck}>重新检测</Button>
          <Button
            size="small"
            onClick={() => {
              setErrorOnly(false)
              setErrorFilterRows([])
            }}
          >
            显示全部（{rows.length}）
          </Button>
        </Space>
      )}

      {rows.length > 0 && (
        <Table
          style={{ marginTop: 12 }}
          size="small"
          rowKey="row"
          dataSource={displayRows}
          columns={columns}
          onRow={(r) => ({
            style: r.errors.length > 0 ? { background: 'color-mix(in oklab, var(--status-danger) 10%, transparent)' } : undefined,
          })}
          pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (t) => `共 ${t} 行` }}
          scroll={{ x: 1260 }}
          loading={loading}
        />
      )}
    </Modal>
  )
}

function ExemptionModal({
  open,
  saving,
  onSubmit,
  onCancel,
}: {
  open: boolean
  saving: boolean
  onSubmit: (values: {
    scope_type: string
    scope_value?: string
    reason?: string
    rule?: string
    days?: number
  }) => Promise<boolean>
  onCancel: () => void
}) {
  const [form] = Form.useForm()

  const handleOk = async () => {
    try {
      const values = await form.validateFields()
      const ok = await onSubmit(values)
      if (ok) {
        form.resetFields()
      }
    } catch (e) {
      const err = e as { errorFields?: unknown }
      if (err?.errorFields) return
    }
  }

  return (
    <Modal
      rootClassName="third-party-tab-modal"
      title="新增门禁豁免"
      open={open}
      confirmLoading={saving}
      onOk={handleOk}
      onCancel={onCancel}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{ scope_type: 'global', days: 7 }}
      >
        <Form.Item name="scope_type" label="豁免范围" rules={[{ required: true }]}>
          <Select
            options={[
              { value: 'global', label: '全局' },
              { value: 'workflow', label: '工作流' },
              { value: 'commit', label: 'Commit' },
              { value: 'pr', label: 'PR' },
            ]}
          />
        </Form.Item>
        <Form.Item noStyle shouldUpdate>
          {({ getFieldValue }) =>
            getFieldValue('scope_type') !== 'global' && (
              <Form.Item
                name="scope_value"
                label="作用域值"
                rules={[{ required: true, message: '请输入工作流 ID / Commit / PR 号' }]}
              >
                <Input placeholder="工作流 ID、完整 commit sha 或 PR 号" />
              </Form.Item>
            )
          }
        </Form.Item>
        <Form.Item name="rule" label="限定规则 / 组件（可选）">
          <Input placeholder="留空表示整条豁免；填规则名或组件名则只豁免该阻断项" />
        </Form.Item>
        <Form.Item name="days" label="有效天数" rules={[{ required: true }]}>
          <InputNumber min={1} max={365} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item name="reason" label="豁免原因">
          <Input.TextArea rows={2} placeholder="说明为何允许绕过该阻断" />
        </Form.Item>
      </Form>
    </Modal>
  )
}

function ThirdPartyTab({
  selectedIds,
  workflows: externalWorkflows,
  onOpenAiEvaluation,
  onWorkflowChange,
  onBranchChange,
  subtabRequest,
  selectedBranch,
}: ThirdPartyTabProps) {
  const { message } = App.useApp()
  const can = usePermissions()
  const canEditBaseline = can('release.baseline')
  const canExempt = can('release.exempt')
  const canEvaluate = can('release.evaluate')
  const canExport = can('release.export')
  const chartPalette = useChartPalette()
  const chartTooltipContentStyle = useMemo(() => chartTooltipStyle(chartPalette), [chartPalette])
  /* ─── 工作流 & 执行选择 ─── */
  const [wfId, setWfId] = useState<number | undefined>()
  const [activeTab, setActiveTab] = useState('overview')
  useEffect(() => {
    const key = subtabRequest?.key
    if (key && [
      'overview',
      'branch',
      'inspection',
      'trend',
      'governance',
      'dependency-governance',
    ].includes(key)) {
      setActiveTab(key)
    }
  }, [subtabRequest])
  const [branch, setBranch] = useState<string | undefined>()
  useEffect(() => {
    onBranchChange?.(branch)
  }, [branch, onBranchChange])
  const [sharedBranches, setSharedBranches] = useState<ThirdPartyBranchInfo[]>([])
  const [sharedBranchSource, setSharedBranchSource] = useState('')
  useEffect(() => {
    if (selectedBranch && sharedBranches.some((item) => item.name === selectedBranch)) {
      setBranch((prev) => (prev === selectedBranch ? prev : selectedBranch))
    }
  }, [selectedBranch, sharedBranches])
  const [runs, setRuns] = useState<ThirdPartyRunItem[]>([])
  const [runsLoading, setRunsLoading] = useState(false)
  const [selectedRunId, setSelectedRunId] = useState<number | undefined>()
  const [runPickerOpen, setRunPickerOpen] = useState(false)

  /* ─── 快照 & 差异 ─── */
  const [snapshot, setSnapshot] = useState<ThirdPartySnapshot | null>(null)
  const [snapshotLoading, setSnapshotLoading] = useState(false)
  const [diff, setDiff] = useState<ThirdPartyRunDiff | null>(null)

  /* ─── 快照筛选 ─── */
  const [componentSearch, setComponentSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [baselineFilter, setBaselineFilter] = useState<string>('all')
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [diffOnlyChanged, setDiffOnlyChanged] = useState(false)
  const [redetecting, setRedetecting] = useState(false)

  /* ─── 依赖树 ─── */
  const [depTree, setDepTree] = useState<ThirdPartyDependencyTree | null>(null)
  const [depTreeIsMock, setDepTreeIsMock] = useState(false)
  const [depTreeLoading, setDepTreeLoading] = useState(false)
  const [depTreeResolving, setDepTreeResolving] = useState(false)
  const [depDiff, setDepDiff] = useState<ThirdPartyDependencyTreeDiff | null>(null)
  const [depDiffOpen, setDepDiffOpen] = useState(false)
  const [depDiffLoading, setDepDiffLoading] = useState(false)
  const [depDiffOnlyChanged, setDepDiffOnlyChanged] = useState(true)
  const [depExpandedKeys, setDepExpandedKeys] = useState<string[]>([])
  const [metricsEnriching, setMetricsEnriching] = useState(false)
  const [metricsTrend, setMetricsTrend] = useState<MetricsTrendResult | null>(null)
  const [trendDays, setTrendDays] = useState(30)
  const [trendStatus, setTrendStatus] = useState<string | undefined>()
  const [trendEvent, setTrendEvent] = useState<string | undefined>()
  const [repairingDurations, setRepairingDurations] = useState(false)
  const [compareBranch, setCompareBranch] = useState<string | undefined>()
  const [compareDays, setCompareDays] = useState(30)
  const [compareMetrics, setCompareMetrics] = useState<MetricsTrendResult | null>(null)
  const [prevMetrics, setPrevMetrics] = useState<MetricsTrendResult | null>(null)
  const [compareMetric, setCompareMetric] = useState<
    'image_size' | 'duration' | 'dependency_size'
  >('duration')
  const [riskDimensionType, setRiskDimensionType] = useState<'all' | 'rule' | 'component'>('all')
  const [riskDimensionName, setRiskDimensionName] = useState('')
  const [inspectionPanels, setInspectionPanels] = useState<string[]>([])

  /* ─── 基线 ─── */
  const [baselines, setBaselines] = useState<ThirdPartyBaseline[]>([])
  const [autoBaselines, setAutoBaselines] = useState<AutoBaseline[]>([])
  const [autoLoading, setAutoLoading] = useState(false)
  const [metrics, setMetrics] = useState<PreflightMetrics | null>(null)
  const [runtimeConfig, setRuntimeConfig] = useState<ReleaseRuntimeConfig | null>(null)
  const [runtimeSaving, setRuntimeSaving] = useState(false)
  const [exemptions, setExemptions] = useState<ReleaseExemption[]>([])
  const [exemptionOpen, setExemptionOpen] = useState(false)
  const [exemptionSaving, setExemptionSaving] = useState(false)
  const [matrixEntries, setMatrixEntries] = useState<UpstreamMatrixEntry[]>([])
  const [matrixOpen, setMatrixOpen] = useState(false)
  const [matrixText, setMatrixText] = useState('')
  const [matrixSaving, setMatrixSaving] = useState(false)
  const [matrixSyncing, setMatrixSyncing] = useState(false)
  const [selectedBaselineKeys, setSelectedBaselineKeys] = useState<number[]>([])
  const [baselineModalOpen, setBaselineModalOpen] = useState(false)
  const [baselineImportOpen, setBaselineImportOpen] = useState(false)
  const [editingBaseline, setEditingBaseline] = useState<ThirdPartyBaseline | null>(null)
  const [overviewComponents, setOverviewComponents] = useState<ThirdPartyComponent[]>([])
  const [overviewLoading, setOverviewLoading] = useState(false)

  /* ─── 懒加载状态跟踪（避免切回 Tab 重复拉取） ─── */
  const loadedRunsKeyRef = useRef('')
  const loadedSnapshotRunRef = useRef<number | undefined>(undefined)
  const loadedOverviewKeyRef = useRef('')
  const loadedTrendKeyRef = useRef('')
  const loadedPrevTrendKeyRef = useRef('')
  const loadedCompareKeyRef = useRef('')
  const baselinesLoadedRef = useRef(false)
  const loadedAutoBaselinesWfRef = useRef<number | undefined>(undefined)
  const loadedPreflightMetricsWfRef = useRef<number | undefined>(undefined)
  const runtimeConfigLoadedRef = useRef(false)
  const exemptionsLoadedRef = useRef(false)
  const matrixLoadedRef = useRef(false)

  /* ─── 版本历史 ─── */
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false)
  const [historyComponent, setHistoryComponent] = useState<string | null>(null)

  /* ─── 工作流列表 ─── */
  const wfOptions = useMemo(() => {
    if (externalWorkflows) return externalWorkflows
    if (selectedIds && selectedIds.length > 0) return []
    return []
  }, [externalWorkflows, selectedIds])

  const wfSelectOptions = useMemo(
    () => wfOptions.map((w) => ({
      label: `${w.workflow_name} · ${w.workflow_path}`,
      value: w.id,
      name: w.workflow_name,
      path: w.workflow_path,
    })),
    [wfOptions],
  )

  const branchSelectOptions = useMemo(
    () => sharedBranches.map((item) => ({ label: item.name, value: item.name })),
    [sharedBranches],
  )

  const compareBranchOptions = useMemo(
    () => sharedBranches
      .filter((item) => item.name !== branch)
      .map((item) => ({ value: item.name, label: item.name })),
    [sharedBranches, branch],
  )

  /* ─── 加载执行列表 ─── */
  const loadRuns = useCallback(async (
    wf: number | undefined,
    targetBranch?: string,
    options?: { signal?: AbortSignal; force?: boolean },
  ) => {
    if (!wf || !targetBranch) return
    const key = `${wf}:${targetBranch}`
    if (!options?.force && loadedRunsKeyRef.current === key) return
    setRunsLoading(true)
    if (loadedRunsKeyRef.current !== key) {
      setRuns([])
      setSnapshot(null)
      setDiff(null)
      loadedSnapshotRunRef.current = undefined
    }
    try {
      const data = await dedupThirdPartyFetch(
        `tp:runs:${key}`,
        () => getThirdPartyRuns(wf, 100, targetBranch),
        options?.force,
      )
      if (options?.signal?.aborted) return
      loadedRunsKeyRef.current = key
      setRuns(data)
      if (data.length > 0) {
        setSelectedRunId((prev) => prev ?? data[0].id)
      } else {
        setSelectedRunId(undefined)
      }
    } catch {
      if (!options?.signal?.aborted) message.error('加载执行列表失败')
    } finally {
      if (!options?.signal?.aborted) setRunsLoading(false)
    }
  }, [message])

  const loadSnapshot = useCallback(async (
    runId: number,
    options?: { signal?: AbortSignal; force?: boolean },
  ): Promise<boolean> => {
    setSnapshotLoading(true)
    try {
      const [snap, diffData] = await Promise.all([
        dedupThirdPartyFetch(
          `tp:snapshot:${runId}`,
          () => getThirdPartyRunSnapshot(runId),
          options?.force,
        ),
        dedupThirdPartyFetch(
          `tp:diff:${runId}`,
          () => getThirdPartyRunDiff(runId).catch(() => null),
          options?.force,
        ),
      ])
      if (options?.signal?.aborted) return false
      setSnapshot(snap)
      setDiff(diffData)
      return true
    } catch {
      if (options?.signal?.aborted) return false
      setSnapshot(null)
      setDiff(null)
      message.error('加载版本快照失败')
      return false
    } finally {
      if (!options?.signal?.aborted) setSnapshotLoading(false)
    }
  }, [message])

  /* ─── 加载基线（仅基线治理子 Tab 激活时按需拉取） ─── */
  const loadBaselines = useCallback((force = false, signal?: AbortSignal) => {
    if (!force && baselinesLoadedRef.current) return
    dedupThirdPartyFetch('tp:baselines', () => getBaselines(), force)
      .then((data) => {
        if (signal?.aborted) return
        baselinesLoadedRef.current = true
        setBaselines(data)
      })
      .catch(() => {})
  }, [])

  const loadAutoBaselines = useCallback((
    wf: number | undefined,
    force = false,
    signal?: AbortSignal,
  ) => {
    if (!wf) {
      loadedAutoBaselinesWfRef.current = undefined
      setAutoBaselines([])
      return
    }
    if (!force && loadedAutoBaselinesWfRef.current === wf) return
    setAutoLoading(true)
    dedupThirdPartyFetch(`tp:autoBaselines:${wf}`, () => getAutoBaselines(wf), force)
      .then((data) => {
        if (signal?.aborted) return
        loadedAutoBaselinesWfRef.current = wf
        setAutoBaselines(data)
      })
      .catch(() => {
        if (!signal?.aborted) setAutoBaselines([])
      })
      .finally(() => {
        if (!signal?.aborted) setAutoLoading(false)
      })
  }, [])

  /* ─── 基线治理子 Tab 按需拉取 ─── */
  useEffect(() => {
    if (activeTab !== 'governance') return
    const controller = new AbortController()
    loadBaselines(false, controller.signal)
    loadAutoBaselines(wfId, false, controller.signal)
    if (!wfId) {
      loadedPreflightMetricsWfRef.current = undefined
      setMetrics(null)
    } else if (loadedPreflightMetricsWfRef.current !== wfId) {
      dedupThirdPartyFetch(`tp:preflightMetrics:${wfId}`, () => getPreflightMetrics(wfId))
        .then((data) => {
          if (controller.signal.aborted) return
          loadedPreflightMetricsWfRef.current = wfId
          setMetrics(data)
        })
        .catch(() => {
          if (!controller.signal.aborted) setMetrics(null)
        })
    }
    if (!runtimeConfigLoadedRef.current) {
      dedupThirdPartyFetch('tp:runtimeConfig', () => getReleaseRuntimeConfig())
        .then((data) => {
          if (controller.signal.aborted) return
          runtimeConfigLoadedRef.current = true
          setRuntimeConfig(data)
        })
        .catch(() => {
          if (!controller.signal.aborted) setRuntimeConfig(null)
        })
    }
    if (!exemptionsLoadedRef.current) {
      dedupThirdPartyFetch('tp:exemptions', () => getReleaseExemptions())
        .then((data) => {
          if (controller.signal.aborted) return
          exemptionsLoadedRef.current = true
          setExemptions(data)
        })
        .catch(() => {
          if (!controller.signal.aborted) setExemptions([])
        })
    }
    if (!matrixLoadedRef.current) {
      dedupThirdPartyFetch('tp:upstreamMatrix', () => getUpstreamMatrix())
        .then((result) => {
          if (controller.signal.aborted) return
          matrixLoadedRef.current = true
          setMatrixEntries(result.entries || [])
        })
        .catch(() => {
          if (!controller.signal.aborted) setMatrixEntries([])
        })
    }
    return () => {
      controller.abort()
    }
  }, [activeTab, wfId, loadBaselines, loadAutoBaselines])

  /* ─── 健康趋势子 Tab 按需拉取 ─── */
  useEffect(() => {
    if (activeTab !== 'trend') return
    if (!wfId) {
      loadedTrendKeyRef.current = ''
      setMetricsTrend(null)
      return
    }
    const key = `${wfId}:${branch ?? ''}:${trendDays}:${trendStatus ?? ''}:${trendEvent ?? ''}`
    if (loadedTrendKeyRef.current === key) return
    const controller = new AbortController()
    dedupThirdPartyFetch(
      `tp:trend:${key}`,
      () => getThirdPartyMetricsTrend(wfId, branch, trendDays, trendStatus, trendEvent),
    )
      .then((data) => {
        if (controller.signal.aborted) return
        loadedTrendKeyRef.current = key
        setMetricsTrend(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) setMetricsTrend(null)
      })
    return () => {
      controller.abort()
    }
  }, [activeTab, wfId, branch, trendDays, trendStatus, trendEvent])

  useEffect(() => {
    if (activeTab !== 'trend') return
    if (!wfId) {
      loadedPrevTrendKeyRef.current = ''
      setPrevMetrics(null)
      return
    }
    const key = `${wfId}:${branch ?? ''}:${trendDays}:${trendStatus ?? ''}:${trendEvent ?? ''}:prev`
    if (loadedPrevTrendKeyRef.current === key) return
    const controller = new AbortController()
    dedupThirdPartyFetch(
      `tp:prevTrend:${key}`,
      () => getThirdPartyMetricsTrend(
        wfId,
        branch,
        trendDays,
        trendStatus,
        trendEvent,
        trendDays,
      ),
    )
      .then((data) => {
        if (controller.signal.aborted) return
        loadedPrevTrendKeyRef.current = key
        setPrevMetrics(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) setPrevMetrics(null)
      })
    return () => {
      controller.abort()
    }
  }, [activeTab, wfId, branch, trendDays, trendStatus, trendEvent])

  useEffect(() => {
    if (activeTab !== 'trend') return
    if (!wfId || !compareBranch) {
      loadedCompareKeyRef.current = ''
      setCompareMetrics(null)
      return
    }
    const key = `${wfId}:${compareBranch}:${compareDays}:${trendStatus ?? ''}:${trendEvent ?? ''}`
    if (loadedCompareKeyRef.current === key) return
    const controller = new AbortController()
    dedupThirdPartyFetch(
      `tp:compareTrend:${key}`,
      () => getThirdPartyMetricsTrend(
        wfId,
        compareBranch,
        compareDays,
        trendStatus,
        trendEvent,
      ),
    )
      .then((data) => {
        if (controller.signal.aborted) return
        loadedCompareKeyRef.current = key
        setCompareMetrics(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) setCompareMetrics(null)
      })
    return () => {
      controller.abort()
    }
  }, [activeTab, wfId, compareBranch, compareDays, trendStatus, trendEvent])

  const reloadExemptions = useCallback(() => {
    dedupThirdPartyFetch('tp:exemptions', () => getReleaseExemptions(), true)
      .then((data) => {
        exemptionsLoadedRef.current = true
        setExemptions(data)
      })
      .catch(() => setExemptions([]))
  }, [])

  const handleCreateExemption = useCallback(async (values: {
    scope_type: string
    scope_value?: string
    reason?: string
    rule?: string
    days?: number
  }): Promise<boolean> => {
    try {
      setExemptionSaving(true)
      await createReleaseExemption({
        scope_type: values.scope_type,
        scope_value: values.scope_value || '',
        reason: values.reason || '',
        rule: values.rule || '',
        days: Number(values.days || 7),
      })
      message.success('豁免已创建')
      setExemptionOpen(false)
      reloadExemptions()
      return true
    } catch {
      message.error('创建豁免失败')
      return false
    } finally {
      setExemptionSaving(false)
    }
  }, [reloadExemptions, message])

  const handleRevokeExemption = useCallback(async (id: string) => {
    try {
      await revokeReleaseExemption(id)
      message.success('已撤销豁免')
      reloadExemptions()
    } catch {
      message.error('撤销豁免失败')
    }
  }, [reloadExemptions, message])

  const handleToggleWebhookAsync = async (checked: boolean) => {
    setRuntimeSaving(true)
    try {
      const next = await updateReleaseRuntimeConfig({ webhook_async: checked })
      setRuntimeConfig(next)
      message.success(
        checked ? '已开启 webhook 后台处理' : '已关闭 webhook 后台处理',
      )
    } catch {
      message.error('保存运行配置失败')
    } finally {
      setRuntimeSaving(false)
    }
  }

  const handlePromoteAutoBaseline = useCallback(async (row: AutoBaseline) => {
    try {
      await createOrUpdateBaseline({
        component_name: row.component_name,
        component_category: row.component_category || undefined,
        approved_versions: [row.version],
        min_version: null,
        max_version: null,
        notes: `由最近 ${row.total_runs} 次绿色构建自动晋级（覆盖率 ${Math.round(row.ratio * 100)}%）`,
        is_active: true,
      })
      message.success(`${row.component_name} 已晋级为硬基线`)
      loadBaselines(true)
      loadAutoBaselines(wfId, true)
    } catch {
      message.error('晋级失败，请重试')
    }
  }, [loadBaselines, loadAutoBaselines, wfId, message])

  const handleBatchDeleteBaselines = async () => {
    try {
      await Promise.all(selectedBaselineKeys.map((id) => deleteBaseline(id)))
      message.success(`已删除 ${selectedBaselineKeys.length} 条基线`)
      setSelectedBaselineKeys([])
      loadBaselines(true)
    } catch {
      message.error('批量删除失败，请重试')
    }
  }

  const handleExportBaselines = async () => {
    try {
      const blob = await exportBaselines(false)
      downloadBlob(blob, `third_party_baselines_${new Date().toISOString().slice(0, 10)}.xlsx`)
      message.success('基线导出成功')
    } catch {
      message.error('基线导出失败')
    }
  }

  /* ─── 加载概览（仅展开「组件概览」面板时按需拉取） ─── */
  const selectedIdsKey = (selectedIds || []).join(',')
  const loadOverview = useCallback((options?: { signal?: AbortSignal; force?: boolean }) => {
    const ids = selectedIdsKey
      ? selectedIdsKey.split(',').map(Number)
      : (wfId ? [wfId] : null)
    const key = `${ids ? ids.join(',') : ''}:${selectedRunId ?? ''}`
    if (!options?.force && loadedOverviewKeyRef.current === key) return
    setOverviewLoading(true)
    dedupThirdPartyFetch(
      `tp:overview:${key}`,
      () => getThirdPartyOverview(ids, selectedRunId),
      options?.force,
    )
      .then((data) => {
        if (options?.signal?.aborted) return
        loadedOverviewKeyRef.current = key
        setOverviewComponents(data)
      })
      .catch(() => {
        if (!options?.signal?.aborted) setOverviewComponents([])
      })
      .finally(() => {
        if (!options?.signal?.aborted) setOverviewLoading(false)
      })
  }, [selectedIdsKey, wfId, selectedRunId])

  useEffect(() => {
    if (activeTab !== 'inspection' || !inspectionPanels.includes('overview')) return
    const controller = new AbortController()
    loadOverview({ signal: controller.signal })
    return () => {
      controller.abort()
    }
  }, [activeTab, inspectionPanels, loadOverview])

  /* ─── 初始化默认工作流 ─── */
  const initializedWf = useRef(false)
  useEffect(() => {
    if (initializedWf.current) return
    if (selectedIds && selectedIds.length > 0) {
      initializedWf.current = true
      setWfId(selectedIds[0])
    }
  }, [selectedIds])

  /* ─── 工作流/分支切换：仅发布件体检 & 健康趋势需要执行列表 ─── */
  useEffect(() => {
    if (!wfId || !branch) {
      loadedRunsKeyRef.current = ''
      setRuns([])
      return
    }
    if (activeTab !== 'inspection' && activeTab !== 'trend') return
    const controller = new AbortController()
    void loadRuns(wfId, branch, { signal: controller.signal })
    return () => {
      controller.abort()
    }
  }, [activeTab, wfId, branch, loadRuns])

  /* ─── 共享分支列表 ─── */
  useEffect(() => {
    if (!wfId) {
      setSharedBranches([])
      setSharedBranchSource('')
      setBranch(undefined)
      return
    }
    const controller = new AbortController()
    dedupThirdPartyFetch(`tp:branches:${wfId}`, () => getThirdPartyBranches(wfId))
      .then((data) => {
        if (controller.signal.aborted) return
        const list = data.branches || []
        setSharedBranches(list)
        setSharedBranchSource(data.source || '')
        setBranch((prev) => {
          if (prev && list.some((item) => item.name === prev)) return prev
          const preferred = list.find((item) => item.name === 'main')
          return preferred?.name || list[0]?.name || prev
        })
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setSharedBranches([])
        setSharedBranchSource('')
      })
    return () => {
      controller.abort()
    }
  }, [wfId])

  const loadDepTree = useCallback(async (
    runId: number,
    options?: { signal?: AbortSignal; force?: boolean },
  ) => {
    setDepTreeLoading(true)
    try {
      const data = await dedupThirdPartyFetch(
        `tp:depTree:${runId}`,
        () => getDependencyTree(runId),
        options?.force,
      )
      if (options?.signal?.aborted) return
      if (isLocalPreview() && (!data || data.roots.length === 0)) {
        setDepTree(DEV_MOCK_DEP_TREE)
        setDepTreeIsMock(true)
      } else {
        setDepTree(data)
        setDepTreeIsMock(false)
      }
    } catch {
      if (options?.signal?.aborted) return
      if (isLocalPreview()) {
        setDepTree(DEV_MOCK_DEP_TREE)
        setDepTreeIsMock(true)
      } else {
        setDepTree(null)
        setDepTreeIsMock(false)
      }
    } finally {
      if (!options?.signal?.aborted) setDepTreeLoading(false)
    }
  }, [])

  /* ─── 执行切换（仅发布件体检子 Tab 激活时拉取快照与依赖树） ─── */
  useEffect(() => {
    if (activeTab !== 'inspection') return
    if (!selectedRunId) {
      loadedSnapshotRunRef.current = undefined
      setSnapshot(null)
      setDiff(null)
      setDepTree(null)
      setDepDiff(null)
      return
    }
    if (loadedSnapshotRunRef.current === selectedRunId) return
    const controller = new AbortController()
    void Promise.all([
      loadSnapshot(selectedRunId, { signal: controller.signal }),
      loadDepTree(selectedRunId, { signal: controller.signal }),
    ]).then(([snapOk]) => {
      if (!controller.signal.aborted && snapOk) {
        loadedSnapshotRunRef.current = selectedRunId
      }
    })
    return () => {
      controller.abort()
    }
  }, [activeTab, selectedRunId, loadSnapshot, loadDepTree])

  const handleEnrichMetrics = async () => {
    if (!selectedRunId) return
    setMetricsEnriching(true)
    try {
      const result = await enrichThirdPartyDependencyMetrics(selectedRunId)
      await loadDepTree(selectedRunId, { force: true })
      message.success(`已补全 ${result.updated} 个节点的体积/下载量`)
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '补全失败，请稍后重试')
    } finally {
      setMetricsEnriching(false)
    }
  }

  const handleResolveDepTree = async () => {
    if (!selectedRunId) return
    setDepTreeResolving(true)
    try {
      const tree = await resolveDependencyTree(selectedRunId)
      setDepTree(tree)
      setDepTreeIsMock(false)
      message.success(`依赖树解析完成，共 ${tree.node_count} 个节点`)
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '依赖树解析失败')
    } finally {
      setDepTreeResolving(false)
    }
  }

  const handleDiffDepTree = async () => {    if (!selectedRunId) return
    setDepDiffLoading(true)
    try {
      const result = await getDependencyTreeDiff(selectedRunId, true)
      setDepDiff(result)
      setDepDiffOpen(true)
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '依赖树对比失败，请先解析当前依赖树')
    } finally {
      setDepDiffLoading(false)
    }
  }

  const diffMap = useMemo(
    () => new Map((diff?.diffs ?? []).map((d) => [d.component_name, d])),
    [diff],
  )

  const depDiffColumns = useMemo<TableColumnsType<ThirdPartyDependencyDiffItem>>(() => [
    {
      title: '变化',
      dataIndex: 'change_type',
      width: 90,
      render: (type: string) => <ChangeTypeTag type={type as ThirdPartyDiffItem['change_type']} />,
    },
    {
      title: '依赖路径',
      dataIndex: 'path',
      width: 400,
      ellipsis: true,
      render: (v: string, r: ThirdPartyDependencyDiffItem) => (
        <Tooltip title={v}>
          <Text style={{ fontFamily: 'var(--font-mono)', fontSize: 13, paddingLeft: r.depth * 12 }} ellipsis>
            {v.split('>').pop()}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: '上次版本',
      dataIndex: 'previous_version',
      width: 150,
      ellipsis: true,
      render: (v: string | null) => v
        ? <Tag style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{v}</Tag>
        : <Text type="secondary">—</Text>,
    },
    {
      title: '当前版本',
      dataIndex: 'current_version',
      width: 150,
      ellipsis: true,
      render: (v: string | null) => v
        ? <Tag color="blue" style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{v}</Tag>
        : <Text type="secondary">—</Text>,
    },
  ], [])

  const depTreeData = useMemo(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const toNode = (n: ThirdPartyDependencyNode): any => ({
      key: n.path,
      title: (
        <div className="tp-dep-node">
          <span
            className={`tp-dep-node__name${n.is_root ? ' tp-dep-node__name--root' : ''}`}
            title={n.name}
          >
            {n.name}
          </span>
          {n.version && (
            <Tag
              color={n.status === 'unresolved' ? 'default' : 'blue'}
              className="tp-inline-tag tp-mono-sm"
            >
              {n.version}
            </Tag>
          )}
          {n.version_constraint && n.version_constraint !== `==${n.version}` && (
            <Text type="secondary" className="tp-meta-text">{n.version_constraint}</Text>
          )}
          {n.status === 'unresolved' && <Tag color="red" className="tp-inline-tag">未解析</Tag>}
          {n.size_bytes != null && (
            <Text type="secondary" className="tp-meta-text">{formatBytes(n.size_bytes)}</Text>
          )}
          {n.download_count != null && (
            <Text type="secondary" className="tp-meta-text">下载 {formatCount(n.download_count)}</Text>
          )}
        </div>
      ),
      children: n.children.map(toNode),
    })
    return (depTree?.roots || []).map(toNode)
  }, [depTree])

  const allDepKeys = useMemo(() => {
    const walk = (nodes: ThirdPartyDependencyNode[]): string[] =>
      nodes.flatMap((node) => [node.path, ...walk(node.children)])
    return depTree ? walk(depTree.roots) : []
  }, [depTree])

  useEffect(() => {
    setDepExpandedKeys((depTree?.roots || []).map((node) => node.path))
  }, [depTree])


  /* ─── 组件列 ─── */
  const componentColumns = useMemo<TableColumnsType<ThirdPartySnapshotComponent>>(() => [
    {
      title: '组件',
      dataIndex: 'component_name',
      width: 180,
      ellipsis: true,
      render: (name: string, r: ThirdPartySnapshot['components'][0]) => (
        <Space size={4} wrap>
          <a onClick={() => { setHistoryComponent(name); setHistoryDrawerOpen(true); }}>
            <SafetyOutlined className="tp-accent-icon--sm" />
            {name}
          </a>
          {r.device_model && (
            <Tag color="gold" style={SUBTLE_STYLE}>{r.device_model}</Tag>
          )}
          {r.repository_url && (
            <Tooltip title="打开仓库">
              <a
                href={r.repository_url}
                target="_blank"
                rel="noopener noreferrer"
                className="tp-subtle-link"
              >
                仓库
              </a>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: '阶段 / 变体',
      dataIndex: 'phase',
      width: 150,
      render: (_: string, r: ThirdPartySnapshot['components'][0]) => {
        const labels: Record<string, string> = { declared: '声明态', resolved: '解析态', observed: '观测态' }
        const colors: Record<string, string> = { declared: 'cyan', resolved: 'purple', observed: 'geekblue' }
        const phases = r.phases || (r.phase ? [r.phase] : [])
        return (
          <Space size={4} wrap>
            {phases.map(p => (
              <Tag key={p} color={colors[p] || 'default'} style={SUBTLE_STYLE}>
                {labels[p] || p}
              </Tag>
            ))}
            {r.variant && r.variant !== 'unknown' && (
              <Tag color="orange" style={SUBTLE_STYLE}>{r.variant}</Tag>
            )}
          </Space>
        )
      },
    },
    {
      title: '版本',
      dataIndex: 'component_version',
      width: 220,
      ellipsis: true,
      render: (v: string, r: ThirdPartySnapshot['components'][0]) => {
        const changed = diffMap.get(r.component_name)
        const isChanged = changed && (changed.change_type === 'changed' || changed.change_type === 'variant_changed')
        const phaseConflict = Object.values(r.phase_details || {}).some(
          d => d.conflict_status && d.conflict_status !== 'ok'
        )
        return (
          <Space size={4} wrap={false} style={{ fontSize: 13 }}>
            <Text copyable={{ text: v }} style={MONO_STYLE}>
              <Tag
                color={isChanged ? 'red' : 'blue'}
                style={{ ...MONO_STYLE, whiteSpace: 'nowrap', marginInlineEnd: 0 }}
              >
                {v}
              </Tag>
            </Text>
            {r.artifact && (
              <Tooltip title={r.artifact}>
                <Text style={{ ...MONO_STYLE, maxWidth: 80 }} ellipsis>
                  {r.artifact}
                </Text>
              </Tooltip>
            )}
            {(r.version_conflict || phaseConflict) && (
              <Tooltip title={`同一构建检测到多个版本/变体：${(r.detected_versions || []).join(' / ')}`}>
                <Tag color="orange" style={{ ...SUBTLE_STYLE, marginInlineEnd: 0 }}>冲突</Tag>
              </Tooltip>
            )}
            {changed && changed.previous_version && (
              <Text
                type="secondary"
                style={{ ...MONO_STYLE, textDecoration: 'line-through', whiteSpace: 'nowrap' }}
              >
                {changed.previous_version}
              </Text>
            )}
          </Space>
        )
      },
    },
    {
      title: '体积',
      dataIndex: 'size_bytes',
      width: 100,
      render: (v?: number | null) => (
        <Text type="secondary" style={SUBTLE_STYLE}>{formatBytes(v)}</Text>
      ),
    },
    {
      title: '下载量',
      dataIndex: 'download_count',
      width: 110,
      render: (v?: number | null, r?: ThirdPartySnapshotComponent) => (
        v == null
          ? <Text type="secondary">—</Text>
          : (
            <Tooltip title={r?.download_count_at ? `统计时间 ${formatTimezone(r.download_count_at)}` : undefined}>
              <Text style={SUBTLE_STYLE}>{formatCount(v)}</Text>
            </Tooltip>
          )
      ),
    },
    {
      title: '来源',
      dataIndex: 'source_file',
      width: 260,
      ellipsis: false,
      render: (file: string | null | undefined, r: ThirdPartySnapshot['components'][0]) => {
        const types = (r.source_type || '').split(',').map(t => t.trim()).filter(Boolean)
        const typeColor: Record<string, string> = {
          build_log: 'geekblue',
          requirements: 'green',
          pyproject: 'purple',
          dockerfile: 'volcano',
          constraint: 'gold',
          lockfile: 'magenta',
        }
        const typeLabel: Record<string, string> = {
          build_log: '日志',
          requirements: 'req',
          pyproject: 'pyproject',
          dockerfile: 'docker',
          constraint: 'constraint',
          lockfile: 'lock',
        }
        const names = (file || r.source_line || '—')
          .split(',')
          .map(f => f.split('/').pop())
          .join(', ')
        return (
          <Space size={4} wrap style={{ fontSize: 13 }}>
            {types.map(t => (
              <Tag key={t} color={typeColor[t] || 'default'} style={{ ...SUBTLE_STYLE, marginInlineEnd: 0 }}>
                {typeLabel[t] || t}
              </Tag>
            ))}
            <Tooltip title={file || r.source_line || '-'}>
              <Text style={{ ...MONO_STYLE, whiteSpace: 'normal', wordBreak: 'break-all' }}>
                {names}
              </Text>
            </Tooltip>
          </Space>
        )
      },
    },
    {
      title: '版本约束',
      dataIndex: 'version_constraint',
      width: 150,
      ellipsis: true,
      render: (c?: string | null) => c
        ? (
          <Tooltip title={c}>
            <Text code style={{ ...MONO_STYLE, maxWidth: 130 }} ellipsis>{c}</Text>
          </Tooltip>
        )
        : <Text type="secondary">—</Text>,
    },
    {
      title: '声明/解析',
      width: 110,
      render: (_: unknown, record: ThirdPartySnapshotComponent) =>
        record.stage_conflict ? (
          <Tooltip
            title={`声明 ${record.declared_version || '—'} ≠ 解析 ${record.resolved_version || '—'}`}
          >
            <Tag color="orange">不一致</Tag>
          </Tooltip>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: '基线',
      dataIndex: 'baseline_status',
      width: 118,
      render: (status: string, record: ThirdPartySnapshotComponent) => (
        <Space size={4} wrap>
          <BaselineStatusTag status={status} />
          {record.baseline_source === 'auto_green' && (
            <Tooltip
              title={`按最近绿色构建自动生成（覆盖率 ${Math.round((record.baseline_confidence ?? 0) * 100)}%）`}
            >
              <Tag color="blue" bordered={false}>自动</Tag>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: '批准版本',
      dataIndex: 'approved_versions',
      width: 160,
      ellipsis: true,
      render: (v: string[]) => {
        if (!v || v.length === 0) return <Text type="secondary">—</Text>
        const shown = v.slice(0, 2)
        return (
          <Space size={4} wrap={false}>
            {shown.map(ver => <Tag key={ver} color="green" style={SUBTLE_STYLE}>{ver}</Tag>)}
            {v.length > shown.length && (
              <Tooltip title={v.slice(shown.length).join(', ')}>
                <Tag style={SUBTLE_STYLE}>+{v.length - shown.length}</Tag>
              </Tooltip>
            )}
          </Space>
        )
      },
    },
  ], [diffMap])

  /* ─── 差异对比列 ─── */
  const diffColumns = useMemo<TableColumnsType<ThirdPartyDiffItem>>(() => [
    {
      title: '组件',
      dataIndex: 'component_name',
      width: 210,
      render: (v: string, r: ThirdPartyDiffItem) => (
        <Space size={4} wrap>
          <strong>{v}</strong>
          {r.device_model && <Tag color="gold" style={SUBTLE_STYLE}>{r.device_model}</Tag>}
        </Space>
      ),
    },
    {
      title: '上次版本',
      dataIndex: 'previous_version',
      width: 170,
      ellipsis: true,
      render: (v: string | null) => v
        ? <Tag style={{ ...MONO_STYLE, whiteSpace: 'nowrap' }}>{v}</Tag>
        : <Text type="secondary">—</Text>,
    },
    {
      title: '当前版本',
      dataIndex: 'current_version',
      width: 170,
      ellipsis: true,
      render: (v: string | null) => v
        ? <Tag color="blue" style={{ ...MONO_STYLE, whiteSpace: 'nowrap' }}>{v}</Tag>
        : <Text type="secondary">—</Text>,
    },
    {
      title: '变化',
      dataIndex: 'change_type',
      width: 130,
      render: (type: string, r: ThirdPartyDiffItem) => (
        <Space direction="vertical" size={2}>
          <ChangeTypeTag type={type as ThirdPartyDiffItem['change_type']} />
          {r.change_type === 'variant_changed' && (
            <Text type="secondary" style={{ fontSize: 12, fontFamily: 'var(--font-mono)' }}>
              {r.previous_variant || '—'} → {r.current_variant || '—'}
            </Text>
          )}
        </Space>
      ),
    },
  ], [])

  /* ─── 基线列 ─── */
  const baselineColumns = useMemo<TableColumnsType<ThirdPartyBaseline>>(() => [
    { title: '组件', dataIndex: 'component_name', width: 140, render: (v: string) => <strong>{v}</strong> },
    { title: '分类', dataIndex: 'component_category', width: 100, render: (v: string) => v ? <Tag color="cyan">{v}</Tag> : '-' },
    {
      title: '批准版本',
      dataIndex: 'approved_versions',
      render: (v: string[]) => (
        <Space wrap>{v.map(ver => <Tag key={ver} color="green">{ver}</Tag>)}</Space>
      ),
    },
    {
      title: '版本范围',
      width: 180,
      render: (_: unknown, r: ThirdPartyBaseline) => {
        if (!r.min_version && !r.max_version) return <span style={{ color: 'var(--text-tertiary)' }}>未限制</span>
        if (r.min_version && r.max_version) return <span style={{ fontFamily: 'var(--font-mono)' }}>{r.min_version} ~ {r.max_version}</span>
        if (r.min_version) return <span style={{ fontFamily: 'var(--font-mono)' }}>≥ {r.min_version}</span>
        return <span style={{ fontFamily: 'var(--font-mono)' }}>≤ {r.max_version}</span>
      },
    },
    { title: '状态', dataIndex: 'is_active', width: 70, render: (v: boolean) => <Tag color={v ? 'success' : 'default'}>{v ? '启用' : '停用'}</Tag> },
    {
      title: '操作',
      width: 150,
      fixed: 'right' as const,
      render: (_: unknown, record: ThirdPartyBaseline) => !canEditBaseline ? null : (
        <Space size={4}>
          <Button
            type="text"
            size="small"
            icon={<EditOutlined />}
            className="tp-action-btn"
            onClick={() => { setEditingBaseline(record); setBaselineModalOpen(true); }}
          >
            编辑
          </Button>
          <Popconfirm
            title="确认删除此基线？"
            onConfirm={async () => { await deleteBaseline(record.id); message.success('删除成功'); loadBaselines(true) }}
            okText="确认" cancelText="取消"
          >
            <Button type="text" size="small" danger icon={<DeleteOutlined />} className="tp-danger-action-btn">
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ], [canEditBaseline, loadBaselines, message])

  /* ─── 概览组件列 ─── */
  const overviewColumns = useMemo<TableColumnsType<ThirdPartyComponent>>(() => [
    {
      title: '组件名称',
      dataIndex: 'component_name',
      width: 160,
      render: (name: string) => (
        <a onClick={() => { setHistoryComponent(name); setHistoryDrawerOpen(true); }}>
          <SafetyOutlined className="tp-accent-icon--sm" />
          {name}
        </a>
      ),
    },
    { title: '最新检测版本', dataIndex: 'latest_version', width: 130, render: (v: string) => v ? <Tag color="blue">{v}</Tag> : '-' },
    {
      title: '所有版本',
      dataIndex: 'versions',
      render: (versions: { version: string; usage_count: number }[]) => (
        <Space wrap>{versions.map(v => <Tooltip key={v.version} title={`使用 ${v.usage_count} 次`}><Tag>{v.version}</Tag></Tooltip>)}</Space>
      ),
    },
    { title: '分类', dataIndex: 'component_category', width: 120, render: (v: string) => v ? <Tag color="cyan">{v}</Tag> : '-' },
    { title: '基线状态', dataIndex: 'baseline_status', width: 100, render: (status?: string) => <BaselineStatusTag status={status} /> },
  ], [])

  const exemptionColumns: TableColumnsType<ReleaseExemption> = useMemo(() => [
    {
      title: '范围',
      dataIndex: 'scope_type',
      width: 100,
      render: (v: string) =>
        ({ global: '全局', workflow: '工作流', commit: 'Commit', pr: 'PR' } as Record<string, string>)[v] || v,
    },
    {
      title: '作用域值',
      dataIndex: 'scope_value',
      width: 170,
      render: (v: string) => v || '—',
    },
    { title: '限定规则', dataIndex: 'rule', width: 140, render: (v: string) => v || '整条' },
    { title: '原因', dataIndex: 'reason', ellipsis: true },
    { title: '审批人', dataIndex: 'approved_by', width: 120 },
    {
      title: '到期',
      dataIndex: 'expires_at',
      width: 170,
      render: (v: string) => (v ? formatTimezone(v) : '—'),
    },
    {
      title: '状态',
      dataIndex: 'active',
      width: 90,
      render: (active: boolean) =>
        active ? <Tag color="green">生效中</Tag> : <Tag>已过期</Tag>,
    },
    {
      title: '操作',
      width: 80,
      render: (_: unknown, r: ReleaseExemption) => !canExempt ? null : (
        <Popconfirm title="撤销该豁免？" onConfirm={() => handleRevokeExemption(r.id)}>
          <Button size="small" type="link" danger>撤销</Button>
        </Popconfirm>
      ),
    },
  ], [canExempt, handleRevokeExemption])

  const autoBaselineColumns: TableColumnsType<AutoBaseline> = useMemo(() => [
    { title: '组件', dataIndex: 'component_name', width: 200 },
    {
      title: '建议版本',
      dataIndex: 'version',
      width: 140,
      render: (v: string) => <Tag color="geekblue">{v}</Tag>,
    },
    {
      title: '覆盖率',
      dataIndex: 'ratio',
      width: 156,
      render: (v: number) => {
        const pct = Math.max(0, Math.min(100, Math.round((v ?? 0) * 100)))
        return (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: 132 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <BulletTrack
                value={pct}
                max={100}
                ticks={[60, 80]}
                tone="auto"
                height={6}
                ariaLabel={`自动基线覆盖率 ${pct}%`}
              />
            </div>
            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', minWidth: 34, textAlign: 'right' }}>
              {pct}%
            </span>
          </div>
        )
      },
    },
    {
      title: '样本',
      width: 130,
      render: (_: unknown, r: AutoBaseline) => (
        <span className="tp-tabular">{r.runs}/{r.total_runs} 次绿色</span>
      ),
    },
    {
      title: '状态',
      dataIndex: 'promoted',
      width: 100,
      render: (p: boolean) =>
        p ? <Tag color="green">已晋级</Tag> : <Tag color="orange">待晋级</Tag>,
    },
    {
      title: '操作',
      width: 130,
      render: (_: unknown, r: AutoBaseline) => (
        <Button
          size="small"
          type="link"
          disabled={!canEditBaseline || r.promoted}
          onClick={() => handlePromoteAutoBaseline(r)}
        >
          晋级为硬基线
        </Button>
      ),
    },
  ], [canEditBaseline, handlePromoteAutoBaseline])

  /* ─── 快照筛选结果 ─── */
  const filteredComponents = useMemo(() => {
    if (!snapshot) return []
    const keyword = componentSearch.trim().toLowerCase()
    return snapshot.components.filter((c) => {
      if (keyword && !c.component_name.toLowerCase().includes(keyword)) return false
      if (categoryFilter !== 'all' && c.component_category !== categoryFilter) return false
      if (baselineFilter !== 'all' && c.baseline_status !== baselineFilter) return false
      if (onlyChanged) {
        const d = diffMap.get(c.component_name)
        if (!d || d.change_type === 'unchanged') return false
      }
      return true
    })
  }, [snapshot, diffMap, componentSearch, categoryFilter, baselineFilter, onlyChanged])

  const filteredByCategory = useMemo(() => {
    const grouped: Record<string, ThirdPartySnapshot['components']> = {}
    for (const c of filteredComponents) {
      const cat = c.component_category || 'other'
      if (!grouped[cat]) grouped[cat] = []
      grouped[cat].push(c)
    }
    return grouped
  }, [filteredComponents])

  const filteredDiffItems = useMemo(() => {
    if (!diff) return []
    return diffOnlyChanged
      ? diff.diffs.filter(d => d.change_type !== 'unchanged')
      : diff.diffs
  }, [diff, diffOnlyChanged])

  const selectedRun = useMemo(() => runs.find(r => r.id === selectedRunId), [runs, selectedRunId])
  const handleRedetect = async () => {
    if (!selectedRunId) return
    setRedetecting(true)
    try {
      const result = await redetectThirdParty(selectedRunId)
      message.success(
        `补采完成，检测到 ${result.detected} 个组件`
        + (result.preflight_status ? `，预检结论 ${result.preflight_status}` : ''),
      )
      await loadSnapshot(selectedRunId, { force: true })
      if (wfId) void loadRuns(wfId, branch, { force: true })
    } catch {
      message.error('补采失败')
    } finally {
      setRedetecting(false)
    }
  }

  const handleExport = () => {
    if (!snapshot || filteredComponents.length === 0) return
    const header = ['组件', '版本', '制品后缀', '分类', '基线状态', '变更类型']
    const baselineLabels: Record<string, string> = {
      compliant: '合规',
      violation: '违规',
      no_baseline: '无基线',
    }
    const changeLabels: Record<string, string> = {
      unchanged: '不变',
      changed: '变更',
      variant_changed: '变体变更',
      added: '新增',
      removed: '移除',
    }
    const rows = filteredComponents.map((c) => {
      const d = diffMap.get(c.component_name)
      const changeType = d?.change_type || 'unchanged'
      return [
        c.component_name,
        c.component_version,
        c.artifact || '',
        c.component_category || '',
        baselineLabels[c.baseline_status] || c.baseline_status,
        changeLabels[changeType] || changeType,
      ]
    })
    const escape = (value: string) => `"${String(value).replace(/"/g, '""')}"`
    const csv = [header, ...rows].map(row => row.map(escape).join(',')).join('\n')
    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `third-party-${snapshot.github_run_id}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  /* ─── 发布件体检（按需渲染） ─── */
  const renderInspectionTab = () => (
    <div className="tp-stack">
      <div className="tp-stack">
        {/* 选择器 */}
        <section className="ws-command-bar tp-toolbar" aria-label="构建执行选择">
          <div className="ws-command-bar__start">
            <Button
              icon={<DownOutlined />}
              loading={runsLoading}
              disabled={!wfId || !branch}
              onClick={() => setRunPickerOpen(true)}
              className="tp-run-picker-btn"
            >
              <span className="tp-run-picker-label">
                {selectedRun
                  ? `#${selectedRun.github_run_id} · ${selectedRun.branch || 'unknown'} · ${selectedRun.created_at ? formatTimezone(selectedRun.created_at) : '—'} · ${selectedRun.component_count} 个组件`
                  : '选择构建执行'}
              </span>
            </Button>
          </div>
          <div className="ws-command-bar__end">
            <Button icon={<ReloadOutlined />} onClick={() => { if (selectedRunId) void loadSnapshot(selectedRunId, { force: true }); if (wfId) void loadRuns(wfId, branch, { force: true }) }}>
              刷新
            </Button>
          </div>
        </section>

      {/* 构建执行体检：执行信息 + 结论 + 配套预检 + 运行期信号 + 阶段摘要（L1 面板内扁平细线分隔） */}
      <section className="ws-section-card tp-inspection-shell" aria-label="构建执行与配套检查">
        {snapshot && (
          <div className="tp-inspection-meta">
            <Descriptions
              size="small"
              column={{ xs: 1, sm: 2, md: 4 }}
              items={[
                { key: '1', label: 'Run #', children: <Tag color="blue">#{snapshot.github_run_id}</Tag> },
                { key: '2', label: '状态', children: <RunStatusTag status={snapshot.status} /> },
                { key: '3', label: '分支', children: snapshot.branch || '—' },
                { key: '4', label: 'Commit', children: <code className="tp-mono">{(snapshot.commit_sha || '').slice(0, 8)}</code> },
                { key: '5', label: '时间', children: snapshot.created_at ? formatTimezone(snapshot.created_at) : '—' },
                { key: '6', label: '组件数', children: <Tag>{snapshot.total_components}</Tag> },
              ]}
            />
          </div>
        )}

        {/* 体检结论聚合 */}
        {snapshot && (() => {
          const violations = snapshot.components.filter(c => c.baseline_status === 'violation')
          const stageConflicts = snapshot.components.filter(c => c.stage_conflict)
          const noBaseline = snapshot.components.filter(c => c.baseline_status === 'no_baseline')
          const phaseConflicts = snapshot.conflicts?.length || 0
          const riskCount = violations.length + stageConflicts.length + phaseConflicts
          const changedCount = (diff?.diffs || []).filter(d => d.change_type !== 'unchanged').length
          const status = riskCount > 0 ? 'error' : noBaseline.length > 0 ? 'warning' : 'success'
          const title = riskCount > 0
            ? `发现 ${riskCount} 项配套风险，建议确认后再放行`
            : noBaseline.length > 0
              ? `配套检查通过，但 ${noBaseline.length} 个组件暂无基线`
              : '配套检查通过，可以放行'
          const riskItems = [
            ...violations.map(c => `${c.component_name}(基线违规)`),
            ...stageConflicts.map(c => `${c.component_name}(声明/解析不一致)`),
          ].slice(0, 6)
          return (
            <div className={`tp-inner-section tp-verdict-strip tp-verdict-strip--${status}`} role="status">
              <Space direction="vertical" size={4} className="tp-full-width">
                <Space wrap>
                  {status === 'success' ? (
                    <CheckCircleOutlined className="tp-verdict-icon--success" />
                  ) : (
                    <ExclamationCircleOutlined className={`tp-verdict-icon--${status}`} />
                  )}
                  <Text strong>{title}</Text>
                </Space>
                <Space size={8} wrap>
                  <Tag>变更 {changedCount}</Tag>
                  <Tag color={violations.length ? 'red' : 'default'}>基线违规 {violations.length}</Tag>
                  <Tag color={stageConflicts.length ? 'orange' : 'default'}>声明/解析不一致 {stageConflicts.length}</Tag>
                  <Tag color={phaseConflicts ? 'orange' : 'default'}>阶段冲突 {phaseConflicts}</Tag>
                  <Tag>无基线 {noBaseline.length}</Tag>
                </Space>
                {riskItems.length > 0 && (
                  <Text type="secondary" className="tp-meta-text">
                    重点关注：{riskItems.join('、')}
                  </Text>
                )}
              </Space>
            </div>
          )
        })()}

        {/* 配套预检 */}
        <CompatPreflightCard runId={selectedRunId} commitSha={snapshot?.commit_sha} />

        {/* 运行期信号 */}
        <RuntimeSignalsCard runId={selectedRunId} />

        {/* 快照阶段摘要 */}
        {snapshot?.phases && snapshot.phases.length > 0 && (
          <div className="tp-inner-section tp-phase-summary">
            <Space size={8} wrap>
              <Text strong>快照阶段</Text>
              {snapshot.phases.map((phase) => {
                const summary = snapshot.phase_summary?.[phase.phase]
                const completeness = Math.round((summary?.completeness ?? phase.completeness) * 100)
                return (
                  <Tooltip
                    key={phase.phase}
                    title={`revision ${phase.revision} · 更新于 ${phase.generated_at ? formatTimezone(phase.generated_at) : '—'}`}
                  >
                    <Tag
                      color={phase.phase === 'declared' ? 'cyan' : phase.phase === 'resolved' ? 'purple' : 'geekblue'}
                    >
                      {phase.label} · {summary?.total ?? 0} 组件
                      {summary?.conflicts ? ` · ${summary.conflicts} 冲突` : ''}
                      {' · '}完整度 {completeness}%
                    </Tag>
                  </Tooltip>
                )
              })}
            </Space>
          </div>
        )}
      </section>

      {/* KPI 统计 */}
      {snapshot && diff && (() => {
        const compliantCount = snapshot.components.filter(c => c.baseline_status === 'compliant').length
        const violationCount = snapshot.components.filter(c => c.baseline_status === 'violation').length
        const noBaselineCount = snapshot.components.filter(c => c.baseline_status === 'no_baseline').length
        const conflictCount = snapshot.components.filter(c => c.stage_conflict).length
        const coveragePct = snapshot.total_components
          ? `${Math.round(snapshot.components.filter(c => c.baseline_status !== 'no_baseline').length / snapshot.total_components * 100)}%`
          : '0%'
        return (
          <section className="ws-kpi-band ws-kpi-band--cols-7" aria-label="版本快照核心指标">
            <div className="ws-kpi-item ws-kpi-item--quiet">
              <span className="ws-kpi-label">组件总数</span>
              <span className="ws-kpi-value tp-tabular">{snapshot.total_components}</span>
            </div>
            <div className={`ws-kpi-item ${diff.changed_count > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'}`}>
              <span className="ws-kpi-label"><SwapOutlined /> 与上次对比 — 变更数</span>
              <span className="ws-kpi-value tp-tabular">{diff.changed_count}</span>
            </div>
            <div className="ws-kpi-item ws-kpi-item--quiet">
              <span className="ws-kpi-label"><CheckCircleOutlined /> 基线合规</span>
              <span className="ws-kpi-value tp-tabular">{compliantCount}</span>
            </div>
            <div className={`ws-kpi-item ${violationCount > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--quiet'}`}>
              <span className="ws-kpi-label"><ExclamationCircleOutlined /> 基线违规</span>
              <span className="ws-kpi-value tp-tabular">{violationCount}</span>
            </div>
            <div className="ws-kpi-item ws-kpi-item--quiet">
              <span className="ws-kpi-label">无基线</span>
              <span className="ws-kpi-value tp-tabular">{noBaselineCount}</span>
            </div>
            <div className={`ws-kpi-item ${conflictCount > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'}`}>
              <span className="ws-kpi-label">声明/解析不一致</span>
              <span className="ws-kpi-value tp-tabular">{conflictCount}</span>
            </div>
            <div className="ws-kpi-item ws-kpi-item--quiet">
              <span className="ws-kpi-label">基线覆盖率</span>
              <span className="ws-kpi-value tp-tabular">{coveragePct}</span>
            </div>
          </section>
        )
      })()}

      {/* 版本快照 — 按分类分组 */}
      <section
        className="ws-section-card tp-refresh-host"
        aria-label="组件版本快照"
        aria-busy={snapshotLoading}
      >
        {snapshotLoading && Boolean(snapshot) && (
          <RefreshProgress label="正在刷新版本快照" />
        )}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">组件版本快照</h3>
            {snapshot && (
              <p className="ws-section-subtitle">
                匹配 {filteredComponents.length} / {snapshot.total_components} 个组件
              </p>
            )}
          </div>
          {snapshot && (
            <div className="ws-section-actions">
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={redetecting}
                onClick={handleRedetect}
                disabled={!canEvaluate || !selectedRunId}
              >
                重新检测
              </Button>
              <Button
                size="small"
                icon={<DownloadOutlined />}
                onClick={handleExport}
                disabled={!canExport || filteredComponents.length === 0}
              >
                导出 CSV
              </Button>
            </div>
          )}
        </div>

        {/* 组件筛选 */}
        {snapshot && (
          <div className="tp-filter-strip">
            <Space wrap size={12}>
              <Input
                allowClear
                value={componentSearch}
                onChange={(e) => setComponentSearch(e.target.value)}
                placeholder="搜索组件名称"
                style={{ width: 200 }}
              />
              <Select
                value={categoryFilter}
                onChange={setCategoryFilter}
                style={{ width: 160 }}
                options={[
                  { label: '全部分类', value: 'all' },
                  ...(snapshot.category_order || []).map(cat => ({
                    label: snapshot.category_labels?.[cat] || cat,
                    value: cat,
                  })),
                ]}
              />
              <Select
                value={baselineFilter}
                onChange={setBaselineFilter}
                style={{ width: 150 }}
                options={[
                  { label: '全部基线状态', value: 'all' },
                  { label: '合规', value: 'compliant' },
                  { label: '违规', value: 'violation' },
                  { label: '无基线', value: 'no_baseline' },
                ]}
              />
              <Space>
                <span>仅看变更</span>
                <Switch size="small" checked={onlyChanged} onChange={setOnlyChanged} />
              </Space>
            </Space>
          </div>
        )}

        <div className={`ws-section-body${snapshotLoading && snapshot ? ' ws-stale' : ''}`}>
          {snapshotLoading && !snapshot ? (
            <LoadingState layout="section" label="正在加载版本快照…" />
          ) : snapshot ? (
            filteredComponents.length === 0 ? (
              <div className="ws-empty-state">
                <Empty description="没有符合筛选条件的组件" image={Empty.PRESENTED_IMAGE_SIMPLE} />
              </div>
            ) : (
              <Collapse
                ghost
                className="tp-category-collapse"
                defaultActiveKey={snapshot.category_order || []}
                items={(snapshot.category_order || Object.keys(filteredByCategory)).flatMap((cat) => {
                  const items = filteredByCategory[cat] || []
                  if (items.length === 0) return []
                  const label = snapshot.category_labels?.[cat] || cat
                  const changedInCat = items.filter(c => {
                    const d = diffMap.get(c.component_name)
                    return d && d.change_type !== 'unchanged'
                  }).length
                  return [{
                    key: cat,
                    label: (
                      <Space>
                        <strong>{label}</strong>
                        <Tag>{items.length}</Tag>
                        {changedInCat > 0 && <Tag color="red">{changedInCat} 变更</Tag>}
                      </Space>
                    ),
                    children: (
                      <CategoryComponentTable items={items} columns={componentColumns} />
                    ),
                  }]
                })}
              />
            )
          ) : (
            <div className="ws-empty-state">
              <Empty description={wfId ? '请选择一次构建执行' : '请先选择工作流'} image={Empty.PRESENTED_IMAGE_SIMPLE} />
            </div>
          )}
        </div>
      </section>

      {/* 差异对比 */}
      {diff && diff.diffs.length > 0 && (
        <section className="ws-section-card ws-section-card--compact" aria-label="版本差异对比">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <SwapOutlined />
                版本差异对比
              </h3>
              <p className="ws-section-subtitle">
                {diff.previous_run
                  ? `上次: #${diff.previous_run.github_run_id} (${diff.previous_run.branch || '-'}) ${diff.previous_run.created_at ? formatTimezone(diff.previous_run.created_at) : ''}`
                  : '首次检测，无历史对比'}
              </p>
            </div>
            <div className="ws-section-actions">
              <span>仅看变更</span>
              <Switch size="small" checked={diffOnlyChanged} onChange={setDiffOnlyChanged} />
              <Text type="secondary">变更 {diff.changed_count} / 共 {diff.diffs.length}</Text>
            </div>
          </div>
          <div className="ws-section-body">
            {diff.previous_run ? (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="版本差异对比表">
                <Table
                  dataSource={filteredDiffItems}
                  rowKey="component_name"
                  size="small"
                  pagination={{ pageSize: 15 }}
                  scroll={{ x: 620 }}
                  tableLayout="fixed"
                  columns={diffColumns}
                  locale={{ emptyText: '没有符合筛选条件的差异' }}
                  rowClassName={(r) => r.change_type !== 'unchanged' ? 'diff-row-changed' : ''}
                />
              </div>
            ) : (
              <Alert message="这是该工作流首次检测到三方件数据的构建执行，无历史对比数据。" type="info" showIcon />
            )}
          </div>
        </section>
      )}

      {/* 依赖树 */}
      {snapshot && (
        <section
          className="ws-section-card ws-section-card--compact tp-refresh-host"
          aria-label="依赖树"
          aria-busy={depTreeLoading}
        >
          {depTreeLoading && Boolean(depTree) && (
            <RefreshProgress label="正在刷新依赖树" />
          )}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <FolderOpenOutlined />
                依赖树（传递依赖穿透）
                {depTreeIsMock && <Tag color="gold">示例数据</Tag>}
                {depTree?.source === 'lockfile' && <Tag color="blue">lockfile 真值</Tag>}
                {depTree?.source === 'pypi' && <Tag color="orange">PyPI 解析回退</Tag>}
              </h3>
              {depTree && (
                <p className="ws-section-subtitle">
                  节点 {depTree.node_count} · 深度 {depTree.max_depth}
                  {depTree.resolved_at ? ` · 解析于 ${formatTimezone(depTree.resolved_at)}` : ''}
                </p>
              )}
            </div>
            <div className="ws-section-actions">
              <Button
                size="small"
                icon={<SwapOutlined />}
                loading={depDiffLoading}
                onClick={handleDiffDepTree}
                disabled={!selectedRunId || !depTree}
              >
                对比上次
              </Button>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={depTreeResolving}
                onClick={handleResolveDepTree}
                disabled={!canEvaluate || !selectedRunId}
              >
                {depTree ? '重新解析' : '解析依赖树'}
              </Button>
              <Button
                size="small"
                loading={metricsEnriching}
                onClick={handleEnrichMetrics}
                disabled={!canEvaluate || !selectedRunId || !depTree}
              >
                刷新体积/下载量
              </Button>
              <Button
                size="small"
                onClick={() => setDepExpandedKeys(allDepKeys)}
                disabled={!depTree}
              >
                全部展开
              </Button>
              <Button
                size="small"
                onClick={() => setDepExpandedKeys([])}
                disabled={!depTree}
              >
                折叠
              </Button>
            </div>
          </div>
          <div className={`ws-section-body${depTreeLoading && depTree ? ' ws-stale' : ''}`}>
            {depTreeLoading && !depTree ? (
              <LoadingState layout="section" label="正在加载依赖树…" />
            ) : depTree && depTree.roots.length > 0 ? (
              <Tree
                treeData={depTreeData}
                expandedKeys={depExpandedKeys}
                onExpand={(keys) => setDepExpandedKeys(keys.map(String))}
                height={520}
                itemHeight={32}
                virtual
                blockNode
                selectable={false}
                style={{ fontSize: 13 }}
              />
            ) : (
              <div className="ws-empty-state">
                <Empty
                  description="尚未解析依赖树。点击右上角「解析依赖树」，将基于 PyPI metadata 展开传递依赖。"
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                >
                  <Button size="small" onClick={() => { setDepTree(DEV_MOCK_DEP_TREE); setDepTreeIsMock(true) }}>
                    查看示例数据
                  </Button>
                </Empty>
              </div>
            )}
          </div>
        </section>
      )}

      <Modal
        rootClassName="third-party-tab-modal"
        open={depDiffOpen}
        onCancel={() => setDepDiffOpen(false)}
        footer={null}
        width={900}
        title={
          <Space>
            <SwapOutlined />
            依赖树对比
            {depDiff?.previous_run ? (
              <Text type="secondary" style={{ fontSize: 13, fontWeight: 'normal' }}>
                上次: #{depDiff.previous_run.github_run_id}（{depDiff.previous_run.branch || '-'}）
                {depDiff.previous_run.available ? '' : ' · 未解析'}
              </Text>
            ) : (
              <Text type="secondary" style={{ fontSize: 13, fontWeight: 'normal' }}>无历史执行</Text>
            )}
          </Space>
        }
      >
        {depDiff && (
          <Space direction="vertical" className="tp-full-width">
            <Space>
              <Tag color="green">新增 {depDiff.added_count}</Tag>
              <Tag color="red">移除 {depDiff.removed_count}</Tag>
              <Tag color="orange">版本变化 {depDiff.changed_versions_count}</Tag>
              <Tag>未变 {depDiff.unchanged_count}</Tag>
              <span className="tp-tag-ml">仅看变更</span>
              <Switch size="small" checked={depDiffOnlyChanged} onChange={setDepDiffOnlyChanged} />
            </Space>
            {depDiff.previous_run && !depDiff.previous_run.available && (
              <Alert
                type="info"
                showIcon
                message="上次执行尚未解析依赖树，本次仅能列出新增节点。可先切换到上次执行并解析后再对比。"
              />
            )}
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="依赖树对比表">
              <Table
                size="small"
                rowKey="path"
                dataSource={depDiffOnlyChanged ? depDiff.diffs.filter(d => d.change_type !== 'unchanged') : depDiff.diffs}
                columns={depDiffColumns}
                pagination={{ pageSize: 20 }}
                scroll={{ x: 800, y: 420 }}
                tableLayout="fixed"
                rowClassName={(r) => r.change_type !== 'unchanged' ? 'diff-row-changed' : ''}
              />
            </div>
          </Space>
        )}
      </Modal>
      </div>
      <Collapse
        ghost
        className="tp-drilldown-collapse"
        activeKey={inspectionPanels}
        onChange={(keys) => setInspectionPanels(
          Array.isArray(keys) ? keys.map(String) : [String(keys)]
        )}
        items={[
          {
            key: 'overview',
            label: (
              <span>
                <FolderOpenOutlined /> 组件概览
                {overviewComponents.length > 0 && <Tag className="tp-tag-ml">{overviewComponents.length}</Tag>}
              </span>
            ),
            children: (
              <section className="ws-section-card ws-section-card--compact tp-refresh-host" aria-label="组件概览" aria-busy={overviewLoading}>
                {overviewLoading && overviewComponents.length > 0 && (
                  <RefreshProgress label="正在刷新组件概览" />
                )}
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <h3 className="ws-section-title">组件版本概览</h3>
                  </div>
                  <div className="ws-section-actions">
                    <Button size="small" icon={<ReloadOutlined />} loading={overviewLoading} onClick={() => loadOverview({ force: true })}>刷新</Button>
                  </div>
                </div>
                <div className="ws-section-body">
                  {overviewLoading && overviewComponents.length === 0 ? (
                    <LoadingState layout="section" label="正在加载组件概览…" />
                  ) : overviewComponents.length > 0 ? (
                    <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="组件版本概览表">
                      <Table
                        dataSource={overviewComponents}
                        rowKey="component_name"
                        size="small"
                        scroll={{ x: 900 }}
                        pagination={{ pageSize: 15, showTotal: (t) => `共 ${t} 个组件` }}
                        columns={overviewColumns}
                      />
                    </div>
                  ) : (
                    <div className="ws-empty-state">
                      <Empty description="暂无三方件数据，请先选择工作流并同步数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                    </div>
                  )}
                </div>
              </section>
            ),
          },
          {
            key: 'attribution',
            label: <span><SearchOutlined /> 失败证据链</span>,
            children: <CompatAttributionTab workflowId={wfId} runId={selectedRunId} />,
          },
        ]}
      />
    </div>
  )

  const handleOpenMatrix = () => {
    setMatrixText(JSON.stringify(matrixEntries, null, 2))
    setMatrixOpen(true)
  }

  const handleSaveMatrix = async () => {
    try {
      const parsed = JSON.parse(matrixText || '[]')
      const entries = Array.isArray(parsed) ? parsed : parsed.entries
      setMatrixSaving(true)
      const result = await updateUpstreamMatrix(entries || [])
      setMatrixEntries(result.entries || [])
      setMatrixOpen(false)
      message.success('上游矩阵已保存')
    } catch {
      message.error('JSON 解析或保存失败')
    } finally {
      setMatrixSaving(false)
    }
  }

  const handleSyncMatrix = async () => {
    setMatrixSyncing(true)
    try {
      const result = await syncUpstreamMatrix()
      setMatrixEntries(result.entries || [])
      message.success('已从仓库同步上游矩阵')
    } catch {
      message.error('同步失败，请检查仓库路径、分支与网络')
    } finally {
      setMatrixSyncing(false)
    }
  }

  const trendData = useMemo(
    () => (metrics?.daily ?? []).map((item) => ({
      date: item.date.slice(5),
      accuracy: item.accuracy == null ? null : Math.round(item.accuracy * 1000) / 10,
      precision: item.precision == null ? null : Math.round(item.precision * 1000) / 10,
      recall: item.recall == null ? null : Math.round(item.recall * 1000) / 10,
    })),
    [metrics?.daily],
  )

  /* ─── 基线治理：低频运维（基线 + 规则 + 门禁，按需渲染） ─── */
  const renderGovernanceTab = () => (
    <div className="tp-stack">
      <section className="ws-section-card ws-section-card--compact" aria-label="运行配置">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <SettingOutlined /> 运行配置
            </h3>
          </div>
        </div>
        <div className="ws-section-body">
          <Space align="start">
            <Switch disabled={!can('release.maintain')}
              checked={Boolean(runtimeConfig?.webhook_async)}
              loading={runtimeSaving}
              onChange={handleToggleWebhookAsync}
            />
            <div>
              <Text strong>Webhook 后台处理</Text>
              <div>
                <Text type="secondary" className="tp-meta-text">
                  开启后 PR/push 立即返回 accepted，采集与预检在后台完成，避免大仓库超时
                </Text>
              </div>
            </div>
          </Space>
        </div>
      </section>

      <section className="ws-section-card ws-section-card--compact" aria-label="门禁豁免">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <SafetyOutlined /> 门禁豁免
            </h3>
          </div>
          <div className="ws-section-actions">
            <Button disabled={!canExempt} size="small" type="primary" onClick={() => setExemptionOpen(true)}>
              新增豁免
            </Button>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="门禁豁免列表">
            <Table
              rowKey="id"
              size="small"
              dataSource={exemptions}
              columns={exemptionColumns}
              scroll={{ x: 'max-content' }}
              pagination={{ pageSize: 5, showTotal: (t) => `共 ${t} 条` }}
              locale={{ emptyText: '暂无豁免记录' }}
            />
          </div>
        </div>
      </section>
      {exemptionOpen && (
        <ExemptionModal
          open={canExempt && exemptionOpen}
          saving={exemptionSaving}
          onSubmit={handleCreateExemption}
          onCancel={() => setExemptionOpen(false)}
        />
      )}

      <section className="ws-section-card ws-section-card--compact" aria-label="上游支持矩阵">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <SafetyOutlined /> 上游支持矩阵
            </h3>
          </div>
          <div className="ws-section-actions">
            <Button disabled={!can('release.sync')} size="small" loading={matrixSyncing} onClick={handleSyncMatrix}>
              从仓库同步
            </Button>
            <Button disabled={!can('release.rules')} size="small" onClick={handleOpenMatrix}>导入 / 编辑</Button>
          </div>
        </div>
        <div className="ws-section-body">
          <Space size={8} wrap>
            <Tag color="geekblue">{matrixEntries.length} 条规则</Tag>
            <Text type="secondary" className="tp-meta-text">
              导入组件版本与配套依赖的对应关系，预检时自动校验实际版本是否匹配
            </Text>
          </Space>
        </div>
      </section>
      <Modal
        rootClassName="third-party-tab-modal"
        title="导入上游支持矩阵"
        open={can('release.rules') && matrixOpen}
        width={720}
        confirmLoading={matrixSaving}
        onOk={handleSaveMatrix}
        onCancel={() => setMatrixOpen(false)}
      >
        <Text type="secondary" className="tp-meta-text">
          {'格式示例：[{"component":"vllm-ascend","version":"0.9.0","requires":{"torch":"2.6.0"}}]'}
        </Text>
        <Input.TextArea
          rows={14}
          value={matrixText}
          onChange={(e) => setMatrixText(e.target.value)}
          className="tp-mono tp-table-top"
        />
      </Modal>

      <section className="ws-section-card ws-section-card--compact" aria-label="预检准确率">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <ThunderboltOutlined /> 预检准确率（近 30 天）
            </h3>
          </div>
          <div className="ws-section-actions">
            <Button
              size="small"
              icon={<ReloadOutlined />}
              disabled={!wfId}
              onClick={() => {
                if (wfId) {
                  dedupThirdPartyFetch(`tp:preflightMetrics:${wfId}`, () => getPreflightMetrics(wfId), true)
                    .then((data) => {
                      loadedPreflightMetricsWfRef.current = wfId
                      setMetrics(data)
                    })
                    .catch(() => setMetrics(null))
                }
              }}
            >
              刷新
            </Button>
          </div>
        </div>
        <div className="ws-section-body">
          {!wfId ? (
            <div className="ws-empty-state">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="请先在顶部的共享选择器中选择工作流"
              />
            </div>
          ) : !metrics || metrics.evaluated === 0 ? (
            <Text type="secondary">
              暂无可匹配构建结果的预检记录（预检后需有同 commit 的构建运行）
            </Text>
          ) : (
            <>
              <Row gutter={[16, 16]}>
                <Col xs={12} md={6}>
                  <Statistic title="准确率" value={(metrics.accuracy ?? 0) * 100} precision={1} suffix="%" valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                </Col>
                <Col xs={12} md={6}>
                  <Statistic title="精确率" value={(metrics.precision ?? 0) * 100} precision={1} suffix="%" valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                </Col>
                <Col xs={12} md={6}>
                  <Statistic title="召回率" value={(metrics.recall ?? 0) * 100} precision={1} suffix="%" valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                </Col>
                <Col xs={12} md={6}>
                  <Statistic title="样本数" value={metrics.evaluated} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                </Col>
              </Row>
              <Text type="secondary" className="tp-meta-text tp-tabular">
                TP {metrics.true_positive} · FP {metrics.false_positive} · FN{' '}
                {metrics.false_negative} · TN {metrics.true_negative}（预检{' '}
                {metrics.total_preflights} 条，已匹配 {metrics.matched_runs} 条）
              </Text>
              {trendData.length > 0 && (
                <div className="tp-chart-box--sm">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={trendData}>
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" fontSize={12} tick={{ fill: chartPalette.textTertiary }} axisLine={{ stroke: chartPalette.axis }} tickLine={false} />
                      <YAxis domain={[0, 100]} unit="%" fontSize={12} tick={{ fill: chartPalette.textTertiary }} axisLine={{ stroke: chartPalette.axis }} tickLine={false} />
                      <RechartsTooltip contentStyle={chartTooltipContentStyle} />
                      <Legend wrapperStyle={{ fontSize: 12, color: chartPalette.textSecondary }} />
                      <Line type="monotone" dataKey="accuracy" name="准确率" stroke={chartPalette.brand} />
                      <Line type="monotone" dataKey="precision" name="精确率" stroke={chartPalette.success} />
                      <Line type="monotone" dataKey="recall" name="召回率" stroke={chartPalette.warning} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--compact" aria-label="自动软基线">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <ThunderboltOutlined /> 自动软基线
              {autoBaselines.length > 0 && (
                <Tag color="blue">{autoBaselines.length}</Tag>
              )}
            </h3>
            <p className="ws-section-subtitle">
              最近 5 次绿色构建 · 覆盖率 ≥ 80%
            </p>
          </div>
          <div className="ws-section-actions">
            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={() => loadAutoBaselines(wfId, true)}
              disabled={!wfId}
            >
              刷新
            </Button>
          </div>
        </div>
        <div className="ws-section-body">
          {!wfId ? (
            <div className="ws-empty-state">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="请先在顶部的共享选择器中选择工作流"
              />
            </div>
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="自动软基线候选表">
              <Table
                dataSource={autoBaselines}
                rowKey="component_name"
                size="small"
                loading={autoLoading}
                scroll={{ x: 'max-content' }}
                pagination={{ pageSize: 10, showTotal: (t) => `共 ${t} 条候选` }}
                columns={autoBaselineColumns}
              />
            </div>
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--compact" aria-label="基线管理">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <SafetyOutlined />
              硬基线清单
              {baselines.length > 0 && <Tag color="green">{baselines.length}</Tag>}
            </h3>
          </div>
          <div className="ws-section-actions">
            {canEditBaseline && selectedBaselineKeys.length > 0 && (
              <Popconfirm
                title={`删除选中的 ${selectedBaselineKeys.length} 条基线？`}
                okText="删除"
                cancelText="取消"
                onConfirm={handleBatchDeleteBaselines}
              >
                <Button size="small" danger icon={<DeleteOutlined />}>
                  批量删除（{selectedBaselineKeys.length}）
                </Button>
              </Popconfirm>
            )}
            <Button disabled={!canEditBaseline} size="small" type="primary" icon={<PlusOutlined />} onClick={() => { setEditingBaseline(null); setBaselineModalOpen(true) }}>
              新增基线
            </Button>
            <Button disabled={!canExport} size="small" icon={<DownloadOutlined />} onClick={handleExportBaselines}>导出</Button>
            <Button disabled={!canEditBaseline} size="small" icon={<UploadOutlined />} onClick={() => setBaselineImportOpen(true)}>导入</Button>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => loadBaselines(true)}>刷新</Button>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="基线列表">
            <Table
              dataSource={baselines}
              rowKey="id"
              size="small"
              scroll={{ x: 'max-content' }}
              rowSelection={canEditBaseline ? {
                selectedRowKeys: selectedBaselineKeys,
                onChange: (keys) => setSelectedBaselineKeys(keys.map(Number)),
              } : undefined}
              pagination={{ pageSize: 15, showTotal: (t) => `共 ${t} 条基线` }}
              columns={baselineColumns}
            />
          </div>
        </div>
      </section>

      <Collapse
        ghost
        className="tp-drilldown-collapse"
        items={[
          {
            key: 'rules',
            label: <span><SafetyOutlined /> 配套关系规则</span>,
            children: <CompatRulesTab />,
          },
          {
            key: 'gate',
            label: <span><SafetyOutlined /> 门禁策略</span>,
            children: <CompatGateTab />,
          },
        ]}
      />
    </div>
  )

  /* ─── 健康趋势：复用已有时长/组件数数据 ─── */
  const trendRuns = useMemo(
    () => (branch ? runs.filter((r) => r.branch === branch) : runs).slice().reverse(),
    [runs, branch],
  )
  const durationTrend = useMemo(() => {
    const backendPoints = metricsTrend?.duration || []
    const runById = new Map(trendRuns.map((r) => [r.id, r]))
    const points = backendPoints.length > 0
      ? backendPoints.map((p) => ({
        label: p.date,
        runId: p.run_id,
        minutes: p.value == null ? null : Math.round((p.value / 60) * 10) / 10,
        components: runById.get(p.run_id)?.component_count ?? null,
        anomaly: p.anomaly,
      }))
      : trendRuns.map((r) => {
        const seconds = r.wall_duration ?? r.exec_duration ?? null
        return {
          label: r.created_at ? formatTimezone(r.created_at).slice(5, 16) : `#${r.github_run_id}`,
          runId: r.id,
          minutes: seconds == null ? null : Math.round((seconds / 60) * 10) / 10,
          components: r.component_count,
          anomaly: false,
        }
      })
    const lastBaseline = [...backendPoints].reverse().find((p) => p.baseline != null)
    const lastThreshold = [...backendPoints].reverse().find((p) => p.threshold != null)
    const median = lastBaseline?.baseline == null
      ? null
      : Math.round((lastBaseline.baseline / 60) * 10) / 10
    const threshold = lastThreshold?.threshold == null
      ? null
      : Math.round((lastThreshold.threshold / 60) * 10) / 10
    return {
      points,
      median,
      threshold,
    }
  }, [trendRuns, metricsTrend])

  const handleTrendDrill = useCallback((runId: number) => {
    setSelectedRunId(runId)
    setActiveTab('inspection')
  }, [])

  const handleAttributionDrill = useCallback((runId?: number) => {
    if (runId) setSelectedRunId(runId)
    setInspectionPanels(['attribution'])
    setActiveTab('inspection')
  }, [])

  const handleRepairDurations = async () => {
    setRepairingDurations(true)
    try {
      const result = await repairReleaseDurations({
        workflow_id: wfId,
        days: 90,
        limit: 200,
      })
      if (result.error) {
        message.warning(result.error)
      } else {
        message.success(
          `耗时修复完成：修复 ${result.repaired} 条，跳过 ${result.skipped} 条，失败 ${result.failed} 条`,
        )
      }
      if (wfId) {
        const key = `${wfId}:${branch ?? ''}:${trendDays}:${trendStatus ?? ''}:${trendEvent ?? ''}`
        dedupThirdPartyFetch(
          `tp:trend:${key}`,
          () => getThirdPartyMetricsTrend(
            wfId,
            branch,
            trendDays,
            trendStatus,
            trendEvent,
          ),
          true,
        ).then((data) => {
          loadedTrendKeyRef.current = key
          setMetricsTrend(data)
        }).catch(() => {})
      }
    } catch {
      message.error('耗时修复失败')
    } finally {
      setRepairingDurations(false)
    }
  }

  const handleCopyTrendSummary = async () => {
    if (!metricsTrend) return
    const summary = metricsTrend.summary
    const lines = [
      '# 健康趋势摘要',
      `- 分支：${branch || '全部'}`,
      `- 统计周期：近 ${trendDays} 天`,
      summary
        ? `- 构建成功率：${summary.success_rate == null ? '—' : `${(summary.success_rate * 100).toFixed(1)}%`}`
        : '- 构建成功率：—',
      summary
        ? `- 平均构建时长：${formatSeconds(summary.avg_duration_seconds)}`
        : '- 平均构建时长：—',
      summary
        ? `- 最近镜像体积：${formatBytes(summary.latest_image_size)}`
        : '- 最近镜像体积：—',
      summary
        ? `- 预检风险：阻断 ${summary.preflight_block} / 告警 ${summary.preflight_warn}`
        : '- 预检风险：—',
      summary
        ? `- 历史耗时不一致：${summary.duration_inconsistent_runs ?? 0} 条`
        : '- 历史耗时不一致：—',
    ]
    if (metricsTrend.risk_top_rules?.length) {
      lines.push('', '## 风险 Top 规则')
      for (const item of metricsTrend.risk_top_rules.slice(0, 5)) {
        lines.push(`- ${item.name}：阻断 ${item.block}，告警 ${item.warn}`)
      }
    }
    if (metricsTrend.risk_top_components?.length) {
      lines.push('', '## 风险 Top 组件')
      for (const item of metricsTrend.risk_top_components.slice(0, 5)) {
        lines.push(`- ${item.name}：阻断 ${item.block}，告警 ${item.warn}`)
      }
    }
    if (metricsTrend.anomalies.length) {
      lines.push('', '## 最近异常')
      for (const item of metricsTrend.anomalies.slice(0, 5)) {
        lines.push(
          `- ${item.date} ${item.metric}：实际 ${item.actual ?? '—'}，阈值 ${item.threshold ?? '—'}`,
        )
      }
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      message.success('已复制趋势摘要')
    } catch {
      message.error('复制失败，请检查浏览器剪贴板权限')
    }
  }

  const handleExportTrendCsv = () => {
    if (!metricsTrend) return
    const imageByRun = new Map(
      metricsTrend.image_size.map((point) => [point.run_id, point]),
    )
    const dependencyByRun = new Map(
      metricsTrend.dependency_size.map((point) => [point.run_id, point]),
    )
    const anomaliesByRun = new Map<number, string[]>()
    for (const item of metricsTrend.anomalies) {
      const list = anomaliesByRun.get(item.run_id) || []
      list.push({
        image_size: '镜像体积',
        duration: '构建时长',
        dependency_size: '依赖总体积',
      }[item.metric] || item.metric)
      anomaliesByRun.set(item.run_id, list)
    }
    const header = [
      '日期',
      'Run ID',
      'GitHub Run ID',
      '镜像体积(字节)',
      '构建时长(秒)',
      '排队等待(秒)',
      '实际执行(秒)',
      '依赖总体积(字节)',
      '指标异常',
    ]
    const rows = metricsTrend.duration.map((point) => {
      const image = imageByRun.get(point.run_id)
      const dependency = dependencyByRun.get(point.run_id)
      return [
        point.date,
        point.run_id,
        point.github_run_id,
        image?.value ?? '',
        point.value ?? '',
        point.wait ?? '',
        point.exec ?? '',
        dependency?.value ?? '',
        (anomaliesByRun.get(point.run_id) || []).join('；'),
      ]
    })
    const escape = (value: unknown) => `"${String(value).replace(/"/g, '""')}"`
    const sections: unknown[][] = [[], ['## 摘要'], ['指标', '值']]
    const summary = metricsTrend.summary
    if (summary) {
      sections.push(
        ['构建成功率', summary.success_rate],
        ['平均构建时长(秒)', summary.avg_duration_seconds],
        ['最近镜像体积(字节)', summary.latest_image_size],
        ['预检阻断 finding', summary.preflight_block],
        ['预检告警 finding', summary.preflight_warn],
        ['历史耗时不一致记录', summary.duration_inconsistent_runs ?? 0],
      )
    }
    sections.push(
      [],
      ['## 事件类型对比'],
      ['事件', '构建数', '成功数', '失败数', '成功率', '平均时长(秒)', '平均镜像体积(字节)'],
      ...(metricsTrend.event_breakdown || []).map((item) => [
        item.event,
        item.total,
        item.success,
        item.failure,
        item.success_rate,
        item.avg_duration_seconds,
        item.avg_image_size,
      ]),
      [],
      ['## 风险 Top 规则'],
      ['规则', '阻断', '告警', '合计'],
      ...(metricsTrend.risk_top_rules || []).map((item) => [
        item.name,
        item.block,
        item.warn,
        item.total,
      ]),
      [],
      ['## 风险 Top 组件'],
      ['组件', '阻断', '告警', '合计'],
      ...(metricsTrend.risk_top_components || []).map((item) => [
        item.name,
        item.block,
        item.warn,
        item.total,
      ]),
    )
    const csv = [header, ...rows, ...sections]
      .map((row) => row.map(escape).join(','))
      .join('\n')
    const blob = new Blob([`\ufeff${csv}`], {
      type: 'text/csv;charset=utf-8;',
    })
    downloadBlob(
      blob,
      `third_party_health_trend_${branch || 'all'}_${new Date().toISOString().slice(0, 10)}.csv`,
    )
  }

  const preflightStatusData = useMemo(() => {
    const totals = { pass: 0, warn: 0, block: 0 }
    for (const point of metricsTrend?.preflight_trend || []) {
      totals.pass += point.pass || 0
      totals.warn += point.warn || 0
      totals.block += point.block || 0
    }
    return [
      { key: 'pass', name: '通过', value: totals.pass, color: chartPalette.success, tone: 'success' },
      { key: 'warn', name: '告警', value: totals.warn, color: chartPalette.warning, tone: 'warning' },
      { key: 'block', name: '阻断', value: totals.block, color: chartPalette.danger, tone: 'danger' },
    ].filter((item) => item.value > 0)
  }, [metricsTrend, chartPalette.success, chartPalette.warning, chartPalette.danger])
  const preflightStatusTotal = useMemo(
    () => preflightStatusData.reduce((sum, item) => sum + item.value, 0),
    [preflightStatusData],
  )
  const [hoveredVerdictKey, setHoveredVerdictKey] = useState<string | null>(null)

  const imageSizeRef = useMemo(() => {
    const pts = metricsTrend?.image_size ?? []
    const lastBase = [...pts].reverse().find((p) => p.baseline != null)
    const lastThresh = [...pts].reverse().find((p) => p.threshold != null)
    return {
      median: lastBase?.baseline == null ? null : Math.round((lastBase.baseline / 1024 / 1024 / 1024) * 100) / 100,
      threshold: lastThresh?.threshold == null ? null : Math.round((lastThresh.threshold / 1024 / 1024 / 1024) * 100) / 100,
    }
  }, [metricsTrend?.image_size])

  const dependencySizeRef = useMemo(() => {
    const pts = metricsTrend?.dependency_size ?? []
    const lastBase = [...pts].reverse().find((p) => p.baseline != null)
    const lastThresh = [...pts].reverse().find((p) => p.threshold != null)
    return {
      median: lastBase?.baseline == null ? null : Math.round((lastBase.baseline / 1024 / 1024) * 10) / 10,
      threshold: lastThresh?.threshold == null ? null : Math.round((lastThresh.threshold / 1024 / 1024) * 10) / 10,
    }
  }, [metricsTrend?.dependency_size])

  const riskDimensionOptions = useMemo(
    () => (riskDimensionType === 'rule'
      ? (metricsTrend?.risk_trend_rules || [])
      : riskDimensionType === 'component'
        ? (metricsTrend?.risk_trend_components || [])
        : []),
    [riskDimensionType, metricsTrend?.risk_trend_rules, metricsTrend?.risk_trend_components],
  )
  const riskChartData = useMemo(() => {
    const selectedRiskSeries = riskDimensionOptions.find(
      (item) => item.name === riskDimensionName
    )
    return riskDimensionType !== 'all' && selectedRiskSeries
      ? selectedRiskSeries.points.map((point) => ({
        date: point.date,
        block_findings: point.block,
        warn_findings: point.warn,
        info_findings: 0,
      }))
      : (metricsTrend?.preflight_trend || [])
  }, [riskDimensionType, riskDimensionOptions, riskDimensionName, metricsTrend?.preflight_trend])

  const imageSizeChartData = useMemo(
    () => (metricsTrend?.image_size ?? []).map((p) => ({
      label: p.date,
      runId: p.run_id,
      gb: p.value == null ? null : Math.round((p.value / 1024 / 1024 / 1024) * 100) / 100,
      anomaly: p.anomaly,
    })),
    [metricsTrend?.image_size],
  )
  const hasImageSizeData = useMemo(
    () => Boolean(metricsTrend?.image_size.some((p) => p.value != null)),
    [metricsTrend?.image_size],
  )

  const dependencySizeChartData = useMemo(
    () => (metricsTrend?.dependency_size ?? []).map((p) => ({
      label: p.date,
      runId: p.run_id,
      mb: p.value == null ? null : Math.round((p.value / 1024 / 1024) * 10) / 10,
      anomaly: p.anomaly,
    })),
    [metricsTrend?.dependency_size],
  )
  const hasDependencySizeData = useMemo(
    () => Boolean(metricsTrend?.dependency_size.some((p) => p.value != null)),
    [metricsTrend?.dependency_size],
  )

  const durationSplitChartData = useMemo(
    () => (metricsTrend?.duration ?? []).map((point) => ({
      label: point.date,
      wait: point.wait == null ? 0 : Math.round((point.wait / 60) * 10) / 10,
      exec: point.exec == null ? 0 : Math.round((point.exec / 60) * 10) / 10,
    })),
    [metricsTrend?.duration],
  )
  const hasDurationSplitData = useMemo(
    () => Boolean(metricsTrend?.duration?.some((point) => point.wait != null || point.exec != null)),
    [metricsTrend?.duration],
  )

  const componentChangeTopData = useMemo(
    () => (metricsTrend?.component_change_top ?? []).map((item) => ({
      component: item.component,
      label: `${item.component}${item.latest_version ? ` ${item.latest_version}` : ''}`,
      changes: item.changes,
    })),
    [metricsTrend?.component_change_top],
  )

  const eventBreakdownChartData = useMemo(
    () => (metricsTrend?.event_breakdown ?? []).map((item) => ({
      event: item.event,
      minutes: item.avg_duration_seconds == null
        ? 0
        : Math.round((item.avg_duration_seconds / 60) * 10) / 10,
    })),
    [metricsTrend?.event_breakdown],
  )

  const componentSizeChangeTopData = useMemo(
    () => (metricsTrend?.component_size_change_top ?? []).map((item) => ({
      component: item.component,
      label: `${item.component}${item.latest_version ? ` ${item.latest_version}` : ''}`,
      changes: item.changes,
    })),
    [metricsTrend?.component_size_change_top],
  )

  const topDependenciesChartData = useMemo(
    () => (metricsTrend?.top_dependencies ?? []).map((item) => ({
      label: `${item.name}${item.version ? ` ${item.version}` : ''}`,
      mb: item.size_bytes == null ? 0 : Math.round((item.size_bytes / 1024 / 1024) * 10) / 10,
    })),
    [metricsTrend?.top_dependencies],
  )

  const topDownloadsChartData = useMemo(
    () => (metricsTrend?.top_downloads ?? []).map((item) => ({
      label: `${item.name}${item.version ? ` ${item.version}` : ''}`,
      downloads: item.download_count ?? 0,
    })),
    [metricsTrend?.top_downloads],
  )

  const riskTopRulesColumns = useMemo<TableColumnsType<NonNullable<MetricsTrendResult['risk_top_rules']>[number]>>(() => [
    { title: '规则', dataIndex: 'name', ellipsis: true },
    {
      title: '阻断',
      dataIndex: 'block',
      width: 64,
      render: (value: number) => value ? <Tag color="red">{value}</Tag> : '—',
    },
    {
      title: '告警',
      dataIndex: 'warn',
      width: 64,
      render: (value: number) => value ? <Tag color="orange">{value}</Tag> : '—',
    },
    { title: '合计', dataIndex: 'total', width: 64 },
  ], [])

  const riskTopComponentsColumns = useMemo<TableColumnsType<NonNullable<MetricsTrendResult['risk_top_components']>[number]>>(() => [
    {
      title: '组件',
      dataIndex: 'name',
      ellipsis: true,
      render: (name: string) => (
        <Button
          size="small"
          type="link"
          className="tp-link-btn"
          onClick={() => {
            setHistoryComponent(name)
            setHistoryDrawerOpen(true)
          }}
        >
          {name}
        </Button>
      ),
    },
    {
      title: '阻断',
      dataIndex: 'block',
      width: 64,
      render: (value: number) => value ? <Tag color="red">{value}</Tag> : '—',
    },
    {
      title: '告警',
      dataIndex: 'warn',
      width: 64,
      render: (value: number) => value ? <Tag color="orange">{value}</Tag> : '—',
    },
    { title: '合计', dataIndex: 'total', width: 64 },
  ], [])

  const attributionTopComponentsColumns = useMemo<TableColumnsType<NonNullable<MetricsTrendResult['attribution_summary']>['top_components'][number]>>(() => [
    {
      title: '组件',
      dataIndex: 'component',
      ellipsis: true,
      render: (component: string, record: { sample_run_id?: number }) => (
        <Button
          size="small"
          type="link"
          className="tp-link-btn"
          onClick={() => handleAttributionDrill(record.sample_run_id)}
        >
          {component}
        </Button>
      ),
    },
    { title: '归因次数', dataIndex: 'count', width: 90 },
    {
      title: '最高置信度',
      dataIndex: 'max_confidence',
      width: 110,
      render: (value: number) => `${Math.round((value ?? 0) * 100)}%`,
    },
  ], [handleAttributionDrill])

  const eventBreakdownColumns = useMemo<TableColumnsType<NonNullable<MetricsTrendResult['event_breakdown']>[number]>>(() => [
    {
      title: '事件',
      dataIndex: 'event',
      render: (event: string) => (
        <Button
          size="small"
          type="link"
          className="tp-link-btn"
          onClick={() => setTrendEvent(event)}
        >
          {event}
        </Button>
      ),
    },
    { title: '构建数', dataIndex: 'total', width: 70 },
    {
      title: '成功率',
      dataIndex: 'success_rate',
      width: 80,
      render: (value: number | null) => (
        value == null ? '—' : `${(value * 100).toFixed(1)}%`
      ),
    },
    {
      title: '平均镜像',
      dataIndex: 'avg_image_size',
      width: 100,
      render: (value: number | null) => formatBytes(value),
    },
  ], [])

  const combinedRiskRunsColumns = useMemo<TableColumnsType<NonNullable<MetricsTrendResult['combined_risk_runs']>[number]>>(() => [
    { title: '时间', dataIndex: 'date', width: 130 },
    {
      title: '指标异常',
      dataIndex: 'anomaly_metrics',
      render: (metricsList: string[]) => (
        <Space size={4} wrap>
          {metricsList.map((metric) => (
            <Tag key={metric} color="red">
              {{
                image_size: '镜像体积',
                duration: '构建时长',
                dependency_size: '依赖总体积',
              }[metric] || metric}
            </Tag>
          ))}
        </Space>
      ),
    },
    {
      title: '预检',
      dataIndex: 'preflight_status',
      width: 80,
      render: (status: string) => <Tag color="red">{status}</Tag>,
    },
    {
      title: '操作',
      width: 120,
      render: (_: unknown, record: { run_id: number }) => (
        <Button
          size="small"
          type="link"
          onClick={() => handleTrendDrill(record.run_id)}
        >
          查看该次体检
        </Button>
      ),
    },
  ], [handleTrendDrill])

  const anomaliesColumns = useMemo<TableColumnsType<MetricsTrendResult['anomalies'][number]>>(() => [
    { title: '时间', dataIndex: 'date', width: 130 },
    {
      title: '指标',
      dataIndex: 'metric',
      width: 130,
      render: (value: string) => ({
        image_size: '镜像体积',
        duration: '构建时长',
        dependency_size: '依赖总体积',
      }[value] || value),
    },
    {
      title: '实际值',
      dataIndex: 'actual',
      render: (value: number | null, record: { metric: string }) => {
        if (value == null) return '—'
        if (record.metric === 'duration') return formatSeconds(value)
        return formatBytes(value)
      },
    },
    {
      title: '阈值',
      dataIndex: 'threshold',
      render: (value: number | null | undefined, record: { metric: string }) => {
        if (value == null) return '—'
        if (record.metric === 'duration') return formatSeconds(value)
        return formatBytes(value)
      },
    },
    {
      title: '基线样本',
      dataIndex: 'samples',
      width: 100,
      render: (value?: number | null) => value ?? '—',
    },
    {
      title: '操作',
      width: 120,
      render: (_: unknown, record: { run_id: number }) => (
        <Button
          size="small"
          type="link"
          onClick={() => handleTrendDrill(record.run_id)}
        >
          查看该次体检
        </Button>
      ),
    },
  ], [handleTrendDrill])

  const branchCompareData = useMemo(() => {
    if (!metricsTrend || !compareMetrics) return []
    const aggregate = (points: Array<{ date: string; value: number | null }>) => {
      const buckets = new Map<string, { sum: number; count: number }>()
      for (const point of points) {
        if (point.value == null) continue
        const day = point.date.slice(0, 5)
        const bucket = buckets.get(day) || { sum: 0, count: 0 }
        bucket.sum += point.value
        bucket.count += 1
        buckets.set(day, bucket)
      }
      return new Map(
        Array.from(buckets.entries()).map(([day, bucket]) => [
          day,
          bucket.sum / bucket.count,
        ]),
      )
    }
    const currentSeries = metricsTrend[compareMetric] || []
    const compareSeries = compareMetrics[compareMetric] || []
    const currentByDay = aggregate(currentSeries)
    const compareByDay = aggregate(compareSeries)
    const convert = (value: number | undefined) => {
      if (value == null) return null
      if (compareMetric === 'duration') return Math.round((value / 60) * 10) / 10
      if (compareMetric === 'image_size') {
        return Math.round((value / 1024 / 1024 / 1024) * 100) / 100
      }
      return Math.round((value / 1024 / 1024) * 10) / 10
    }
    const days = Array.from(
      new Set([...currentByDay.keys(), ...compareByDay.keys()])
    ).sort()
    return days.map((day) => ({
      date: day,
      current: convert(currentByDay.get(day)),
      compare: convert(compareByDay.get(day)),
    }))
  }, [metricsTrend, compareMetrics, compareMetric])

  const wowSummary = useMemo(() => {
    const current = metricsTrend?.summary
    const previous = prevMetrics?.summary
    if (!current || !previous) return null
    const successDelta = (
      current.success_rate != null && previous.success_rate != null
    )
      ? (current.success_rate - previous.success_rate) * 100
      : null
    const durationDelta = (
      current.avg_duration_seconds != null
      && previous.avg_duration_seconds != null
    )
      ? current.avg_duration_seconds - previous.avg_duration_seconds
      : null
    return {
      successDelta,
      durationDelta,
      blockDelta: current.preflight_block - previous.preflight_block,
      warnDelta: current.preflight_warn - previous.preflight_warn,
    }
  }, [metricsTrend, prevMetrics])

  const renderHealthTrendTab = () => (
    <div className="tp-stack">
      <section className="ws-command-bar tp-toolbar" aria-label="健康趋势筛选">
        <div className="ws-command-bar__start">
          <Text strong>统计周期</Text>
          <Select
            size="small"
            value={trendDays}
            onChange={setTrendDays}
            style={{ width: 100 }}
            options={[
              { value: 7, label: '近 7 天' },
              { value: 30, label: '近 30 天' },
              { value: 90, label: '近 90 天' },
            ]}
          />
          <Select
            size="small"
            allowClear
            value={trendStatus}
            onChange={setTrendStatus}
            placeholder="全部状态"
            style={{ width: 110 }}
            options={[
              { value: 'success', label: '仅成功' },
              { value: 'failure', label: '仅失败' },
            ]}
          />
          <Select
            size="small"
            allowClear
            value={trendEvent}
            onChange={setTrendEvent}
            placeholder="全部事件"
            style={{ width: 150 }}
            options={[
              { value: 'schedule', label: 'schedule（定时）' },
              { value: 'workflow_dispatch', label: 'workflow_dispatch' },
              { value: 'pull_request', label: 'pull_request' },
              { value: 'push', label: 'push' },
              { value: 'release', label: 'release' },
            ]}
          />
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={repairingDurations}
            disabled={!can('release.maintain') || !wfId}
            onClick={handleRepairDurations}
          >
            修复历史耗时
          </Button>
          <Button
            size="small"
            icon={<CopyOutlined />}
            disabled={!metricsTrend}
            onClick={handleCopyTrendSummary}
          >
            复制趋势摘要
          </Button>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            disabled={!canExport || !metricsTrend}
            onClick={handleExportTrendCsv}
          >
            导出趋势 CSV
          </Button>
          <Text type="secondary" className="tp-meta-text">
            历史耗时不一致 {metricsTrend?.summary?.duration_inconsistent_runs ?? 0} 条
          </Text>
          {metricsTrend?.summary?.last_duration_repair && (
            <Text type="secondary" className="tp-meta-text">
              上次修复
              {metricsTrend.summary.last_duration_repair.finished_at
                ? ` ${formatTimezone(metricsTrend.summary.last_duration_repair.finished_at)}`
                : ''}
              ：修复 {metricsTrend.summary.last_duration_repair.repaired} / 跳过{' '}
              {metricsTrend.summary.last_duration_repair.skipped} / 失败{' '}
              {metricsTrend.summary.last_duration_repair.failed}
            </Text>
          )}
          <Text type="secondary" className="tp-meta-text">
            趋势基于顶部所选工作流与分支近 {trendDays} 天构建；异常标记来自后端中位数与 MAD 基线
            {branch ? `（当前分支：${branch}）` : ''}
          </Text>
        </div>
      </section>
      {metricsTrend?.summary && (
        <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="健康趋势汇总指标">
          <div
            className={`ws-kpi-item ${
              metricsTrend.summary.success_rate == null
                ? 'ws-kpi-item--quiet'
                : metricsTrend.summary.success_rate >= 0.85
                  ? 'ws-kpi-item--success'
                  : metricsTrend.summary.success_rate >= 0.6
                    ? 'ws-kpi-item--warning'
                    : 'ws-kpi-item--danger'
            }`}
          >
            <span className="ws-kpi-label">构建成功率</span>
            <span className="ws-kpi-value tp-tabular">
              {metricsTrend.summary.success_rate == null
                ? '—'
                : `${Number((metricsTrend.summary.success_rate * 100).toFixed(1))}%`}
            </span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">平均构建时长</span>
            <span className="ws-kpi-value tp-tabular">
              {formatSeconds(metricsTrend.summary.avg_duration_seconds)}
            </span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">最近镜像体积</span>
            <span className="ws-kpi-value tp-tabular">
              {formatBytes(metricsTrend.summary.latest_image_size)}
            </span>
          </div>
          <div
            className={`ws-kpi-item ${
              metricsTrend.summary.preflight_block > 0
                ? 'ws-kpi-item--danger'
                : metricsTrend.summary.preflight_warn > 0
                  ? 'ws-kpi-item--warning'
                  : 'ws-kpi-item--quiet'
            }`}
          >
            <span className="ws-kpi-label">预检风险（阻断/告警）</span>
            <span className="ws-kpi-value tp-tabular">
              {`${metricsTrend.summary.preflight_block} / ${metricsTrend.summary.preflight_warn}`}
            </span>
          </div>
        </section>
      )}
      {wowSummary && (
        <section className="ws-section-card ws-section-card--compact" aria-label="环比上期">
          <div className="ws-section-body">
            <Space wrap size={24}>
              <Text strong>环比上期（近 {trendDays} 天）</Text>
              <Text>
                成功率{' '}
                {wowSummary.successDelta == null
                  ? '—'
                  : `${wowSummary.successDelta >= 0 ? '+' : ''}${wowSummary.successDelta.toFixed(1)} 个百分点`}
              </Text>
              <Text>
                平均构建时长{' '}
                {wowSummary.durationDelta == null
                  ? '—'
                  : `${wowSummary.durationDelta >= 0 ? '+' : ''}${Math.round(wowSummary.durationDelta / 60)} 分钟`}
              </Text>
              <Text>
                预检阻断 {wowSummary.blockDelta >= 0 ? '+' : ''}{wowSummary.blockDelta}
              </Text>
              <Text>
                预检告警 {wowSummary.warnDelta >= 0 ? '+' : ''}{wowSummary.warnDelta}
              </Text>
            </Space>
          </div>
        </section>
      )}
      {sharedBranches.length > 1 && (
        <section className="ws-section-card ws-section-card--compact" aria-label="分支对比">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <BranchesOutlined /> 分支对比
              </h3>
            </div>
            <div className="ws-section-actions">
              <Space>
                <Select
                  size="small"
                  allowClear
                  value={compareBranch}
                  onChange={setCompareBranch}
                  placeholder="选择对比分支"
                  style={{ width: 180 }}
                  options={compareBranchOptions}
                />
                <Select
                  size="small"
                  value={compareMetric}
                  onChange={setCompareMetric}
                  style={{ width: 130 }}
                  options={[
                    { value: 'image_size', label: '镜像体积' },
                    { value: 'duration', label: '构建时长' },
                    { value: 'dependency_size', label: '依赖体积' },
                  ]}
                />
                <Select
                  size="small"
                  value={compareDays}
                  onChange={setCompareDays}
                  style={{ width: 100 }}
                  options={[
                    { value: 7, label: '近 7 天' },
                    { value: 30, label: '近 30 天' },
                    { value: 90, label: '近 90 天' },
                  ]}
                />
              </Space>
            </div>
          </div>
          <div className="ws-section-body">
            {!compareBranch ? (
              <Text type="secondary">选择另一个分支后，按天对比同一指标变化。</Text>
            ) : branchCompareData.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无对比数据" />
            ) : (
              <div className="tp-chart-box">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={branchCompareData}>
                    <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="date"
                      fontSize={12}
                      tick={{ fill: chartPalette.textTertiary }}
                      axisLine={{ stroke: chartPalette.axis }}
                      tickLine={false}
                    />
                    <YAxis
                      fontSize={12}
                      tick={{ fill: chartPalette.textTertiary }}
                      axisLine={{ stroke: chartPalette.axis }}
                      tickLine={false}
                      unit={{
                        image_size: 'GB',
                        duration: 'min',
                        dependency_size: 'MB',
                      }[compareMetric]}
                    />
                    <RechartsTooltip contentStyle={chartTooltipContentStyle} />
                    <Legend wrapperStyle={{ fontSize: 12, color: chartPalette.textSecondary }} />
                    <Line
                      type="monotone"
                      dataKey="current"
                      name={branch || '当前分支'}
                      stroke={chartPalette.brand}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="compare"
                      name={compareBranch}
                      stroke={chartPalette.warning}
                      connectNulls
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </section>
      )}
      {(hasImageSizeData || hasDependencySizeData) && (
        <div className={hasImageSizeData && hasDependencySizeData ? 'ws-bento-2col' : undefined}>
          {hasImageSizeData && (
            <section className="ws-section-card ws-section-card--compact" aria-label="镜像体积趋势">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <ThunderboltOutlined /> 镜像体积趋势{branch ? `（${branch}）` : ''}
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div className="tp-chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={imageSizeChartData}>
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="label"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        unit="GB"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip contentStyle={chartTooltipContentStyle} />
                      {imageSizeRef.median != null && (
                        <ReferenceLine
                          y={imageSizeRef.median}
                          stroke={chartPalette.neutral}
                          strokeDasharray="4 4"
                          ifOverflow="extendDomain"
                          label={{ value: `中位 ${imageSizeRef.median}GB`, position: 'insideTopRight', fill: chartPalette.textSecondary, fontSize: 11 }}
                        />
                      )}
                      {imageSizeRef.threshold != null && (
                        <ReferenceLine
                          y={imageSizeRef.threshold}
                          stroke={chartPalette.danger}
                          strokeDasharray="4 4"
                          ifOverflow="extendDomain"
                          label={{ value: `阈值 ${imageSizeRef.threshold}GB`, position: 'insideTopRight', fill: chartPalette.dangerInk, fontSize: 11 }}
                        />
                      )}
                      <Line
                        type="monotone"
                        dataKey="gb"
                        name="镜像体积(GB)"
                        stroke={chartPalette.series[2]}
                        dot={(props: { cx?: number; cy?: number; index?: number; payload?: { runId?: number; anomaly?: boolean } }) => (
                          <circle
                            key={`img-dot-${props.index ?? props.payload?.runId ?? props.cx}`}
                            cx={props.cx}
                            cy={props.cy}
                            r={props.payload?.anomaly ? 4 : 2}
                            fill={props.payload?.anomaly ? chartPalette.danger : chartPalette.series[2]}
                            stroke={chartPalette.surface}
                            className="tp-clickable-dot"
                            onClick={() => { if (props.payload?.runId) handleTrendDrill(props.payload.runId) }}
                          />
                        )}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
          {hasDependencySizeData && (
            <section className="ws-section-card ws-section-card--compact" aria-label="依赖体积趋势">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <FolderOpenOutlined /> 依赖体积趋势{branch ? `（${branch}）` : ''}
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div className="tp-chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={dependencySizeChartData}>
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="label"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        unit="MB"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip contentStyle={chartTooltipContentStyle} />
                      {dependencySizeRef.median != null && (
                        <ReferenceLine
                          y={dependencySizeRef.median}
                          stroke={chartPalette.neutral}
                          strokeDasharray="4 4"
                          ifOverflow="extendDomain"
                          label={{ value: `中位 ${dependencySizeRef.median}MB`, position: 'insideTopRight', fill: chartPalette.textSecondary, fontSize: 11 }}
                        />
                      )}
                      {dependencySizeRef.threshold != null && (
                        <ReferenceLine
                          y={dependencySizeRef.threshold}
                          stroke={chartPalette.danger}
                          strokeDasharray="4 4"
                          ifOverflow="extendDomain"
                          label={{ value: `阈值 ${dependencySizeRef.threshold}MB`, position: 'insideTopRight', fill: chartPalette.dangerInk, fontSize: 11 }}
                        />
                      )}
                      <Line
                        type="monotone"
                        dataKey="mb"
                        name="依赖总体积(MB)"
                        stroke={chartPalette.warning}
                        dot={(props: { cx?: number; cy?: number; index?: number; payload?: { runId?: number; anomaly?: boolean } }) => (
                          <circle
                            key={`dep-dot-${props.index ?? props.payload?.runId ?? props.cx}`}
                            cx={props.cx}
                            cy={props.cy}
                            r={props.payload?.anomaly ? 4 : 2}
                            fill={props.payload?.anomaly ? chartPalette.danger : chartPalette.warning}
                            stroke={chartPalette.surface}
                            className="tp-clickable-dot"
                            onClick={() => { if (props.payload?.runId) handleTrendDrill(props.payload.runId) }}
                          />
                        )}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
        </div>
      )}
      <section className="ws-section-card ws-section-card--compact" aria-label="构建时长趋势">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <ThunderboltOutlined /> 构建时长趋势{branch ? `（${branch}）` : ''}
            </h3>
            <p className="ws-section-subtitle tp-tabular">
              {durationTrend.median == null
                ? '暂无可计算时长的构建'
                : `中位数 ${durationTrend.median} 分钟 · 异常阈值 ${durationTrend.threshold} 分钟（1.5×）`}
            </p>
          </div>
        </div>
        <div className="ws-section-body">
          {durationTrend.points.length === 0 ? (
            <div className="ws-empty-state">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请先选择工作流" />
            </div>
          ) : (
            <div className="tp-chart-box--lg">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={durationTrend.points}>
                  <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="label"
                    fontSize={12}
                    tick={{ fill: chartPalette.textTertiary }}
                    axisLine={{ stroke: chartPalette.axis }}
                    tickLine={false}
                  />
                  <YAxis
                    unit="min"
                    fontSize={12}
                    tick={{ fill: chartPalette.textTertiary }}
                    axisLine={{ stroke: chartPalette.axis }}
                    tickLine={false}
                  />
                  <RechartsTooltip contentStyle={chartTooltipContentStyle} />
                  {durationTrend.median != null && (
                    <ReferenceLine
                      y={durationTrend.median}
                      stroke={chartPalette.neutral}
                      strokeDasharray="4 4"
                      ifOverflow="extendDomain"
                      label={{ value: `中位 ${durationTrend.median}m`, position: 'insideTopRight', fill: chartPalette.textSecondary, fontSize: 11 }}
                    />
                  )}
                  {durationTrend.threshold != null && (
                    <ReferenceLine
                      y={durationTrend.threshold}
                      stroke={chartPalette.danger}
                      strokeDasharray="4 4"
                      ifOverflow="extendDomain"
                      label={{ value: `1.5×阈值 ${durationTrend.threshold}m`, position: 'insideTopRight', fill: chartPalette.dangerInk, fontSize: 11 }}
                    />
                  )}
                  <Line
                    type="monotone"
                    dataKey="minutes"
                    name="构建时长(分钟)"
                    stroke={chartPalette.brand}
                    dot={(props: { cx?: number; cy?: number; index?: number; payload?: { anomaly?: boolean; runId?: number } }) =>
                      props.payload?.anomaly ? (
                        <circle
                          key={`dur-dot-${props.index ?? props.payload?.runId ?? props.cx}`}
                          cx={props.cx}
                          cy={props.cy}
                          r={4}
                          fill={chartPalette.danger}
                          stroke={chartPalette.surface}
                          className="tp-clickable-dot"
                          onClick={() => { if (props.payload?.runId) handleTrendDrill(props.payload.runId) }}
                        />
                      ) : (
                        <circle
                          key={`dur-dot-${props.index ?? props.payload?.runId ?? props.cx}`}
                          cx={props.cx}
                          cy={props.cy}
                          r={2}
                          fill={chartPalette.brand}
                          stroke={chartPalette.surface}
                          className="tp-clickable-dot"
                          onClick={() => { if (props.payload?.runId) handleTrendDrill(props.payload.runId) }}
                        />
                      )
                    }
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </section>
      {(hasDurationSplitData || Boolean(metricsTrend?.build_status && metricsTrend.build_status.length > 0)) && (
        <div className={hasDurationSplitData && Boolean(metricsTrend?.build_status && metricsTrend.build_status.length > 0) ? 'ws-bento-2col' : undefined}>
          {hasDurationSplitData && (
            <section className="ws-section-card ws-section-card--compact" aria-label="排队与执行耗时趋势">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <SwapOutlined /> 排队与执行耗时趋势{branch ? `（${branch}）` : ''}
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div className="tp-chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={durationSplitChartData}>
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="label"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        unit="min"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                      />
                      <Legend wrapperStyle={{ fontSize: 12, color: chartPalette.textSecondary }} />
                      <Bar dataKey="wait" stackId="duration" name="排队等待(分钟)" fill={chartPalette.warning} />
                      <Bar dataKey="exec" stackId="duration" name="实际执行(分钟)" fill={chartPalette.info} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
          {metricsTrend?.build_status && metricsTrend.build_status.length > 0 && (
            <section className="ws-section-card ws-section-card--compact" aria-label="构建结果趋势">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <SwapOutlined /> 构建结果趋势{branch ? `（${branch}）` : ''}
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div className="tp-chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={metricsTrend.build_status}
                      onClick={(state) => {
                        const active = (state as {
                          activePayload?: Array<{ payload?: { run_ids?: number[] } }>
                        }).activePayload
                        const runId = active?.[0]?.payload?.run_ids?.[0]
                        if (runId) handleTrendDrill(runId)
                      }}
                    >
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="date"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        fontSize={12}
                        allowDecimals={false}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                      />
                      <Legend wrapperStyle={{ fontSize: 12, color: chartPalette.textSecondary }} />
                      <Bar dataKey="success" stackId="status" name="成功" fill={chartPalette.success} />
                      <Bar dataKey="failure" stackId="status" name="失败" fill={chartPalette.danger} />
                      <Bar dataKey="other" stackId="status" name="其他" fill={chartPalette.neutral} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
        </div>
      )}
      {preflightStatusData.length > 0 && (
        <section className="ws-section-card ws-section-card--compact" aria-label="预检结论分布">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <SafetyOutlined /> 预检结论分布
              </h3>
              <p className="ws-section-subtitle tp-tabular">
                共 {preflightStatusTotal} 次预检结论统计
              </p>
            </div>
          </div>
          <div className="ws-section-body">
            <SegmentedRatioBar
              segments={preflightStatusData.map((item) => ({
                key: item.key,
                label: item.name,
                value: item.value,
                color: item.color,
                tone: item.tone,
              }))}
              height={24}
              activeKey={hoveredVerdictKey}
              onHover={setHoveredVerdictKey}
              ariaLabel="预检结论占比分布条"
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', marginTop: 10, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              {preflightStatusData.map((item) => {
                const pct = preflightStatusTotal > 0 ? ((item.value / preflightStatusTotal) * 100).toFixed(1) : '0.0'
                const isDimmed = hoveredVerdictKey !== null && hoveredVerdictKey !== item.key
                return (
                  <span
                    key={item.key}
                    onMouseEnter={() => setHoveredVerdictKey(item.key)}
                    onMouseLeave={() => setHoveredVerdictKey(null)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      color: 'var(--text-secondary)',
                      opacity: isDimmed ? 0.35 : 1,
                      transition: 'opacity 120ms ease',
                    }}
                  >
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: item.color, flex: 'none' }} />
                    <strong style={{ color: 'var(--text-primary)' }}>{item.name}</strong>
                    <span>{item.value} 次 ({pct}%)</span>
                  </span>
                )
              })}
            </div>
          </div>
        </section>
      )}
      {((metricsTrend && (metricsTrend.preflight_trend?.length || 0) > 0)
        || Boolean(metricsTrend?.attribution_trend && metricsTrend.attribution_trend.length > 0)) && (
        <div
          className={
            (metricsTrend && (metricsTrend.preflight_trend?.length || 0) > 0)
            && Boolean(metricsTrend?.attribution_trend && metricsTrend.attribution_trend.length > 0)
              ? 'ws-bento-2col'
              : undefined
          }
        >
          {metricsTrend && (metricsTrend.preflight_trend?.length || 0) > 0 && (
            <section className="ws-section-card ws-section-card--compact" aria-label="预检风险趋势">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <SafetyOutlined /> 预检风险趋势{branch ? `（${branch}）` : ''}
                  </h3>
                </div>
                <div className="ws-section-actions">
                  <Select
                    size="small"
                    value={riskDimensionType}
                    onChange={(value) => {
                      setRiskDimensionType(value)
                      setRiskDimensionName('')
                    }}
                    style={{ width: 110 }}
                    options={[
                      { value: 'all', label: '全部风险' },
                      { value: 'rule', label: '按规则' },
                      { value: 'component', label: '按组件' },
                    ]}
                  />
                  {riskDimensionType !== 'all' && (
                    <Select
                      size="small"
                      showSearch
                      value={riskDimensionName || undefined}
                      onChange={setRiskDimensionName}
                      placeholder={riskDimensionType === 'rule' ? '选择规则' : '选择组件'}
                      style={{ width: 180 }}
                      options={riskDimensionOptions.map((item) => ({
                        value: item.name,
                        label: item.name,
                      }))}
                    />
                  )}
                </div>
              </div>
              <div className="ws-section-body">
                <div className="tp-chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={riskChartData}>
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="date"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        fontSize={12}
                        allowDecimals={false}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                      />
                      <Legend wrapperStyle={{ fontSize: 12, color: chartPalette.textSecondary }} />
                      <Bar dataKey="block_findings" stackId="risk" name="阻断 finding" fill={chartPalette.danger} />
                      <Bar dataKey="warn_findings" stackId="risk" name="告警 finding" fill={chartPalette.warning} />
                      <Bar dataKey="info_findings" stackId="risk" name="提示 finding" fill={chartPalette.info} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
          {metricsTrend?.attribution_trend && metricsTrend.attribution_trend.length > 0 && (
            <section className="ws-section-card ws-section-card--compact" aria-label="失败归因趋势">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <SearchOutlined /> 失败归因趋势
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div className="tp-chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={metricsTrend.attribution_trend}
                      onClick={(state) => {
                        const active = (state as {
                          activePayload?: Array<{ payload?: { sample_run_id?: number } }>
                        }).activePayload
                        const runId = active?.[0]?.payload?.sample_run_id
                        if (runId) handleAttributionDrill(runId)
                      }}
                    >
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="date"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        fontSize={12}
                        allowDecimals={false}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                      />
                      <Legend wrapperStyle={{ fontSize: 12, color: chartPalette.textSecondary }} />
                      <Bar dataKey="confirmed" stackId="attr" name="已确认" fill={chartPalette.danger} />
                      <Bar dataKey="likely" stackId="attr" name="很可能" fill={chartPalette.warning} />
                      <Bar dataKey="candidate" stackId="attr" name="候选" fill={chartPalette.info} />
                      <Bar dataKey="insufficient" stackId="attr" name="证据不足" fill={chartPalette.neutral} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
        </div>
      )}
      {metricsTrend
        && ((metricsTrend.risk_top_rules?.length || 0) > 0
          || (metricsTrend.risk_top_components?.length || 0) > 0) && (
        <section className="ws-section-card ws-section-card--compact" aria-label="预检风险 Top">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <SafetyOutlined /> 预检风险 Top
              </h3>
            </div>
          </div>
          <div className="ws-section-body">
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Text strong style={{ fontSize: 13 }}>按规则类型</Text>
                <div className="ws-table-scroll tp-table-top" tabIndex={0} role="region" aria-label="按规则类型预检风险表">
                  <Table
                    size="small"
                    pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                    rowKey="name"
                    scroll={{ x: 'max-content' }}
                    dataSource={metricsTrend.risk_top_rules || []}
                    columns={riskTopRulesColumns}
                  />
                </div>
              </Col>
              <Col xs={24} md={12}>
                <Text strong style={{ fontSize: 13 }}>按组件</Text>
                <div className="ws-table-scroll tp-table-top" tabIndex={0} role="region" aria-label="按组件预检风险表">
                  <Table
                    size="small"
                    pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                    rowKey="name"
                    scroll={{ x: 'max-content' }}
                    dataSource={metricsTrend.risk_top_components || []}
                    columns={riskTopComponentsColumns}
                  />
                </div>
              </Col>
            </Row>
          </div>
        </section>
      )}
      {metricsTrend?.attribution_summary && metricsTrend.attribution_summary.total > 0 && (
        <section className="ws-section-card ws-section-card--compact" aria-label="失败归因摘要">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <SearchOutlined /> 失败归因摘要
              </h3>
            </div>
          </div>
          <div className="ws-section-body">
            <Row gutter={16}>
              <Col xs={24} md={10}>
                <Space wrap size={[16, 16]}>
                  {metricsTrend.attribution_summary.by_verdict.map((item) => (
                    <div
                      key={item.verdict}
                      className={`tp-verdict-stat${item.sample_run_id ? ' tp-verdict-stat--clickable' : ''}`}
                      onClick={() => handleAttributionDrill(item.sample_run_id)}
                    >
                      <Statistic
                        title={{
                          confirmed: '已确认',
                          likely: '很可能',
                          candidate: '候选',
                          insufficient: '证据不足',
                        }[item.verdict] || item.verdict}
                        value={item.count}
                        valueStyle={{
                          fontVariantNumeric: 'tabular-nums',
                          color: item.verdict === 'confirmed' && item.count > 0
                            ? 'var(--danger-fill)'
                            : item.verdict === 'likely' && item.count > 0
                              ? 'var(--warning-fill)'
                              : 'var(--text-primary)',
                        }}
                      />
                    </div>
                  ))}
                </Space>
              </Col>
              <Col xs={24} md={14}>
                <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="失败归因高频组件表">
                  <Table
                    size="small"
                    pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                    rowKey="component"
                    scroll={{ x: 'max-content' }}
                    dataSource={metricsTrend.attribution_summary.top_components}
                    columns={attributionTopComponentsColumns}
                  />
                </div>
              </Col>
            </Row>
          </div>
        </section>
      )}
      {(componentChangeTopData.length > 0 || componentSizeChangeTopData.length > 0) && (
        <div className={componentChangeTopData.length > 0 && componentSizeChangeTopData.length > 0 ? 'ws-bento-2col' : undefined}>
          {componentChangeTopData.length > 0 && (
            <section className="ws-section-card ws-section-card--compact" aria-label="组件版本变更 Top">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <SwapOutlined /> 组件版本变更 Top
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div style={{ height: Math.max(220, componentChangeTopData.length * 32) }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      layout="vertical"
                      data={componentChangeTopData}
                      onClick={(state) => {
                        const active = (state as {
                          activePayload?: Array<{ payload?: { component?: string } }>
                        }).activePayload
                        const component = active?.[0]?.payload?.component
                        if (component) {
                          setHistoryComponent(component)
                          setHistoryDrawerOpen(true)
                        }
                      }}
                    >
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" horizontal={false} />
                      <XAxis
                        type="number"
                        fontSize={12}
                        allowDecimals={false}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        type="category"
                        dataKey="label"
                        width={180}
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                      />
                      <Bar dataKey="changes" name="版本变更次数" fill={chartPalette.series[2]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
          {componentSizeChangeTopData.length > 0 && (
            <section className="ws-section-card ws-section-card--compact" aria-label="依赖体积变化 Top">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <FolderOpenOutlined /> 依赖体积变化 Top
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div style={{ height: Math.max(220, componentSizeChangeTopData.length * 32) }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      layout="vertical"
                      data={componentSizeChangeTopData}
                      onClick={(state) => {
                        const active = (state as {
                          activePayload?: Array<{ payload?: { component?: string } }>
                        }).activePayload
                        const component = active?.[0]?.payload?.component
                        if (component) {
                          setHistoryComponent(component)
                          setHistoryDrawerOpen(true)
                        }
                      }}
                    >
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" horizontal={false} />
                      <XAxis
                        type="number"
                        fontSize={12}
                        allowDecimals={false}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        type="category"
                        dataKey="label"
                        width={180}
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                      />
                      <Bar dataKey="changes" name="体积变化次数" fill={chartPalette.series[1]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
        </div>
      )}
      {metricsTrend?.event_breakdown && metricsTrend.event_breakdown.length > 0 && (
        <section className="ws-section-card ws-section-card--compact" aria-label="事件类型对比">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <SwapOutlined /> 事件类型对比
              </h3>
            </div>
          </div>
          <div className="ws-section-body">
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <div className="tp-chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={eventBreakdownChartData}
                      onClick={(state) => {
                        const active = (state as {
                          activePayload?: Array<{ payload?: { event?: string } }>
                        }).activePayload
                        const event = active?.[0]?.payload?.event
                        if (event) setTrendEvent(event)
                      }}
                    >
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="event"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        unit="min"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                      />
                      <Bar dataKey="minutes" name="平均构建时长(分钟)" fill={chartPalette.brand} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Col>
              <Col xs={24} md={12}>
                <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="事件类型统计表">
                  <Table
                    size="small"
                    pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                    rowKey="event"
                    scroll={{ x: 'max-content' }}
                    dataSource={metricsTrend.event_breakdown}
                    columns={eventBreakdownColumns}
                  />
                </div>
              </Col>
            </Row>
          </div>
        </section>
      )}
      <section className="ws-section-card ws-section-card--compact" aria-label="三方件数量趋势">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <FolderOpenOutlined /> 三方件数量趋势{branch ? `（${branch}）` : ''}
            </h3>
          </div>
        </div>
        <div className="ws-section-body">
          {durationTrend.points.length === 0 ? (
            <div className="ws-empty-state">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
            </div>
          ) : (
            <div className="tp-chart-box--md">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={durationTrend.points}>
                  <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="label"
                    fontSize={12}
                    tick={{ fill: chartPalette.textTertiary }}
                    axisLine={{ stroke: chartPalette.axis }}
                    tickLine={false}
                  />
                  <YAxis
                    fontSize={12}
                    allowDecimals={false}
                    tick={{ fill: chartPalette.textTertiary }}
                    axisLine={{ stroke: chartPalette.axis }}
                    tickLine={false}
                  />
                  <RechartsTooltip
                    contentStyle={chartTooltipContentStyle}
                    cursor={{ fill: chartPalette.brandSoft }}
                  />
                  <Bar dataKey="components" name="组件数" fill={chartPalette.success} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </section>
      {(topDependenciesChartData.length > 0 || topDownloadsChartData.length > 0) && (
        <div className={topDependenciesChartData.length > 0 && topDownloadsChartData.length > 0 ? 'ws-bento-2col' : undefined}>
          {topDependenciesChartData.length > 0 && (
            <section className="ws-section-card ws-section-card--compact" aria-label="最近一次构建的 Top 依赖体积">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <FolderOpenOutlined /> 最近一次构建的 Top 依赖体积
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div style={{ height: Math.max(220, topDependenciesChartData.length * 32) }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      layout="vertical"
                      data={topDependenciesChartData}
                    >
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" horizontal={false} />
                      <XAxis
                        type="number"
                        unit="MB"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <YAxis
                        type="category"
                        dataKey="label"
                        width={180}
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                      />
                      <Bar dataKey="mb" name="依赖体积(MB)" fill={chartPalette.warning} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
          {topDownloadsChartData.length > 0 && (
            <section className="ws-section-card ws-section-card--compact" aria-label="最近一次构建的 Top 依赖下载量">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h3 className="ws-section-title">
                    <DownloadOutlined /> 最近一次构建的 Top 依赖下载量
                  </h3>
                </div>
              </div>
              <div className="ws-section-body">
                <div style={{ height: Math.max(220, topDownloadsChartData.length * 32) }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      layout="vertical"
                      data={topDownloadsChartData}
                    >
                      <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" horizontal={false} />
                      <XAxis
                        type="number"
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                        tickFormatter={(value) => formatCount(Number(value))}
                      />
                      <YAxis
                        type="category"
                        dataKey="label"
                        width={180}
                        fontSize={12}
                        tick={{ fill: chartPalette.textTertiary }}
                        axisLine={{ stroke: chartPalette.axis }}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        contentStyle={chartTooltipContentStyle}
                        cursor={{ fill: chartPalette.brandSoft }}
                        formatter={(value) => [formatCount(Number(value)), '下载量']}
                      />
                      <Bar dataKey="downloads" name="下载量" fill={chartPalette.info} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </section>
          )}
        </div>
      )}
      {metricsTrend?.combined_risk_runs && metricsTrend.combined_risk_runs.length > 0 && (
        <section className="ws-section-card ws-section-card--compact" aria-label="指标异常且预检阻断的构建">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <ExclamationCircleOutlined /> 指标异常且预检阻断的构建
              </h3>
            </div>
          </div>
          <div className="ws-section-body">
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="指标异常且预检阻断的构建列表">
              <Table
                size="small"
                pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                scroll={{ x: 'max-content' }}
                rowKey="run_id"
                dataSource={metricsTrend.combined_risk_runs}
                columns={combinedRiskRunsColumns}
              />
            </div>
          </div>
        </section>
      )}
      {metricsTrend && metricsTrend.anomalies.length > 0 && (
        <section className="ws-section-card ws-section-card--compact" aria-label="最近异常">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <ExclamationCircleOutlined /> 最近异常
              </h3>
            </div>
          </div>
          <div className="ws-section-body">
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="最近异常列表">
              <Table
                size="small"
                pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                scroll={{ x: 'max-content' }}
                rowKey={(record) => `${record.run_id}-${record.metric}`}
                dataSource={metricsTrend.anomalies}
                columns={anomaliesColumns}
              />
            </div>
          </div>
        </section>
      )}
    </div>
  )

  const tabItems: TabsProps['items'] = [
    {
      key: 'overview',
      label: <span><SafetyOutlined /> 治理总览</span>,
      children: activeTab === 'overview' ? (
        <ModuleOverviewTab
          workflowId={wfId}
          branch={branch}
          onNavigate={setActiveTab}
          onOpenAiEvaluation={onOpenAiEvaluation}
          onOpenRun={(runId) => {
            setSelectedRunId(runId)
            setActiveTab('inspection')
          }}
        />
      ) : null,
    },
    {
      key: 'branch',
      label: <span><BranchesOutlined /> 分支提前预检</span>,
      children: activeTab === 'branch' ? (
        <BranchPreflightTab
          workflowId={wfId}
          branch={branch}
          branches={sharedBranches}
          branchSource={sharedBranchSource}
        />
      ) : null,
    },
    {
      key: 'inspection',
      label: <span><SwapOutlined /> 发布件体检</span>,
      children: activeTab === 'inspection' ? renderInspectionTab() : null,
    },
    {
      key: 'trend',
      label: <span><ThunderboltOutlined /> 健康趋势</span>,
      children: activeTab === 'trend' ? renderHealthTrendTab() : null,
    },
    {
      key: 'governance',
      label: (
        <span>
          <CheckCircleOutlined /> 基线治理
          {baselines.length > 0 && <Tag color="green" className="tp-tag-ml">{baselines.length}</Tag>}
        </span>
      ),
      children: activeTab === 'governance' ? renderGovernanceTab() : null,
    },
    {
      key: 'dependency-governance',
      label: <span><FolderOpenOutlined /> 依赖治理</span>,
      children: activeTab === 'dependency-governance' ? (
        <DependencyGovernanceTab
          workflowId={wfId}
          branch={branch}
          onOpenGovernance={() => setActiveTab('governance')}
        />
      ) : null,
    },
  ]

  return (
    <div className="third-party-tab">
      <section className="ws-command-bar tp-context-bar" aria-label="三方件监控上下文">
        <div className="ws-command-bar__start">
          <div className="tp-context-field">
            <Text strong>工作流</Text>
            <Select
              value={wfId}
              onChange={(v) => {
                setWfId(v)
                setSelectedRunId(undefined)
                onWorkflowChange?.(v)
              }}
              className="tp-wf-select"
              placeholder="选择工作流"
              showSearch
              popupMatchSelectWidth={false}
              filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
              options={wfSelectOptions}
              optionRender={(option) => {
                const data = option.data as { name?: string; path?: string }
                return (
                  <div>
                    <div>{data.name || option.label}</div>
                    <div className="tp-option-path">{data.path}</div>
                  </div>
                )
              }}
            />
          </div>
          <div className="tp-context-field">
            <Text strong>分支</Text>
            <Select
              value={branch}
              onChange={(v) => { setBranch(v); setSelectedRunId(undefined) }}
              className="tp-branch-select"
              placeholder="选择分支"
              showSearch
              loading={runsLoading}
              disabled={!wfId}
              options={branchSelectOptions}
            />
          </div>
          <Text type="secondary" className="tp-meta-text">
            四个 Tab 共用该上下文；分支列表来源：{sharedBranchSource || '—'}
          </Text>
        </div>
      </section>
      <section className="tp-subtabs-panel" aria-label="三方件监控子视图">
        <div className="tp-subtabs-caption">三方件监控 · 子视图</div>
        <Segmented
          className="tp-subtabs-segmented"
          value={activeTab}
          onChange={(value) => setActiveTab(String(value))}
          options={tabItems.map((item) => ({
            value: String(item.key),
            label: item.label,
          }))}
        />
        <div className="tp-subtab-content">
          {tabItems.find((item) => String(item.key) === activeTab)?.children}
        </div>
      </section>

      {/* 构建执行选择 Modal */}
      <RunPickerModal
        open={runPickerOpen}
        runs={runs}
        loading={runsLoading}
        selectedRunId={selectedRunId}
        emptyText={wfId && branch ? '该分支暂无可选构建执行' : '请先选择工作流与分支'}
        onClose={() => setRunPickerOpen(false)}
        onSelect={(record) => { setSelectedRunId(record.id); setBranch(record.branch || undefined); setRunPickerOpen(false) }}
        onRefresh={() => { if (wfId) void loadRuns(wfId, branch, { force: true }) }}
      />

      {/* 版本历史 Modal */}
      <VersionHistoryDrawer
        open={historyDrawerOpen}
        onClose={() => setHistoryDrawerOpen(false)}
        componentName={historyComponent}
        branch={snapshot?.branch ?? branch}
        workflowId={wfId}
        onSelectRun={(runId) => setSelectedRunId(runId)}
      />

      {/* 基线 Modal */}
      <BaselineModal
        open={canEditBaseline && baselineModalOpen}
        onClose={() => { setBaselineModalOpen(false); setEditingBaseline(null) }}
        editingBaseline={editingBaseline}
        refreshBaselines={() => loadBaselines(true)}
      />

      <BaselineImportModal
        open={canEditBaseline && baselineImportOpen}
        onClose={() => setBaselineImportOpen(false)}
        onSuccess={() => loadBaselines(true)}
      />
    </div>
  )
}

export default memo(ThirdPartyTab)
