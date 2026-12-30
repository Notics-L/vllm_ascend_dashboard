import { usePermissions } from '../hooks/usePermissions'
import { responseErrorText } from '../utils/requestError'
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Card, Tabs, Table, Tag, Space, message, Spin, Typography, Avatar, Tooltip, Badge, Select, Input, Empty, Segmented } from 'antd'
import { LoadingRing, LoadingState } from '../components/LoadingFeedback'
import { PullRequestOutlined, SyncOutlined, DashboardOutlined, AppstoreOutlined, UnorderedListOutlined, BarChartOutlined, TeamOutlined, ClockCircleOutlined, BranchesOutlined, CloseCircleOutlined, EditOutlined, InfoCircleOutlined, ArrowRightOutlined } from '@ant-design/icons'
import * as hooks from '../hooks/usePRPipeline'
import type { PullRequestResponse, PRPipelineContributor } from '../services/prPipeline'
import dayjs from 'dayjs'
import { useChartPalette, chartTooltipStyle, type ChartPalette } from '../utils/chartPalette'
import { BulletTrack, InlineSparkline, RangeWhisker, SegmentedRatioBar } from '../components/charts/primitives'
import { EChartBox, type EChartsOption } from '../components/charts/EChartBox'
import './PRPipelineBoard.css'
import { BarChart, Bar, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, ReferenceLine, Cell } from 'recharts'

const { Text } = Typography

const PIPELINE_STAGE_COLORS: Record<string, string> = {
  submitted: 'default',
  reviewing: 'processing',
  approved: 'cyan',
  ci_running: 'warning',
  ci_passed: 'success',
  ci_failed: 'error',
  merging: 'blue',
  merged: 'geekblue',
  closed: 'default',
}

const STATE_COLORS: Record<string, string> = {
  open: 'blue',
  merged: 'geekblue',
  closed: 'default',
}

const REVIEW_STATUS_COLORS: Record<string, string> = {
  none: 'default',
  reviewing: 'processing',
  approved: 'success',
  changes_requested: 'warning',
}

const CI_STATUS_COLORS: Record<string, string> = {
  success: 'success',
  failure: 'error',
  in_progress: 'processing',
  queued: 'default',
  cancelled: 'warning',
}

const STAGE_LABELS: Record<string, string> = {
  submitted: '已提交',
  reviewing: '评审中',
  approved: '已通过',
  ci_running: 'CI 运行中',
  ci_passed: 'CI 通过',
  ci_failed: 'CI 失败',
  merging: '合并中',
  merged: '已合并',
  closed: '已关闭',
}

const PERIOD_OPTIONS = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
  { value: 365, label: '365 天' },
]

const STAGE_COLUMNS = ['submitted', 'reviewing', 'approved', 'ci_running', 'ci_passed', 'ci_failed', 'merging', 'merged', 'closed'] as const

const METRIC_DEFINITIONS: Record<string, string> = {
  open_count: '当前处于开启状态的 PR 总数（含草稿）',
  merged_count: '已合并的 PR 总数',
  closed_count: '已关闭（未合并）的 PR 总数',
  draft_count: '当前处于草稿状态的 PR 数量',
  backlog_index: '积压指数 = Open(非Draft) PR 数 / 日均合入量。阈值：绿<1.5 / 黄≥1.5 / 红≥3',
  merge_rate: '合并率 = 已合并 PR / (已合并 + 已关闭) × 100%',
  avg_first_review: '从 PR 创建到首次收到 Review 的平均时长',
  avg_merge: '从 PR 创建到合并的平均时长',
  first_response: '首次响应时长：从 PR 创建到首次 Review 的时间',
  review_to_approval: '评审通过时长：从首次 Review 到首次 Approved 的时间',
  ci_duration: 'CI 耗时：从 CI 开始到完成的时间',
  merge_hours: '端到端合入时长：从 PR 创建到合并的时间',
  total_cycle: '总周期：从 PR 创建到合并的完整时长（仅已合并 PR）',
  analyzed_pr_count: '在统计周期内有完整生命周期数据的 PR 数量',
  pr_count: '该作者提交的 PR 总数',
  merged_count_contrib: '该作者已合并的 PR 数',
  lines_added: '该作者新增的代码行数',
  lines_removed: '该作者删除的代码行数',
  review_count: '该评审人参与的 Review 总数',
  avg_first_response_contrib: '该评审人的平均首次响应时长',
}

interface DrillDownFilters {
  state?: string
  author?: string
  pipeline_stage?: string
  review_status?: string
  ci_status?: string
  is_draft?: boolean
  search?: string
}

interface ListTabProps {
  filters: DrillDownFilters
  onFiltersChange: (filters: DrillDownFilters) => void
  page: number
  pageSize: number
  onPageChange: (page: number, pageSize: number) => void
}

const MetricTitle = ({ title, definitionKey }: { title: string; definitionKey?: string }) => {
  if (!definitionKey || !METRIC_DEFINITIONS[definitionKey]) return <>{title}</>
  return (
    <Tooltip title={METRIC_DEFINITIONS[definitionKey]}>
      <span className="pr-metric-title">
        {title}<InfoCircleOutlined />
      </span>
    </Tooltip>
  )
}

const renderPipelineStageTag = (stage: string | null) => {
  if (!stage) return <Tag>—</Tag>
  return <Tag color={PIPELINE_STAGE_COLORS[stage] || 'default'}>{STAGE_LABELS[stage] || stage}</Tag>
}

const STATE_LABELS: Record<string, string> = {
  open: '开启',
  merged: '已合并',
  closed: '已关闭',
}

const REVIEW_STATUS_LABELS: Record<string, string> = {
  none: '无',
  reviewing: '评审中',
  approved: '已通过',
  changes_requested: '要求修改',
}

const CI_STATUS_LABELS: Record<string, string> = {
  success: '通过',
  failure: '失败',
  in_progress: '运行中',
  queued: '排队中',
  cancelled: '已取消',
}

const renderStateTag = (state: string) => <Tag color={STATE_COLORS[state] || 'default'}>{STATE_LABELS[state] || state}</Tag>

const renderReviewStatusTag = (status: string | null) => {
  if (!status) return <Tag>无</Tag>
  return <Tag color={REVIEW_STATUS_COLORS[status] || 'default'}>{REVIEW_STATUS_LABELS[status] || status}</Tag>
}

const renderCIStatusTag = (status: string | null) => {
  if (!status) return <Tag>—</Tag>
  return <Tag color={CI_STATUS_COLORS[status] || 'default'}>{CI_STATUS_LABELS[status] || status}</Tag>
}

const renderAvatar = (
  author: string,
  avatarUrl: string | null,
  avatarBase64?: string | null,
  email?: string | null,
) => {
  const identity = email ? `${author} <${email}>` : author
  return (
    <span className="pr-identity" title={identity}>
      <Avatar size={20} src={avatarBase64 || avatarUrl}>
        {author?.[0]?.toUpperCase()}
      </Avatar>
      <span>{identity}</span>
    </span>
  )
}

const formatHours = (hours: number | null) => {
  if (hours === null || hours === undefined) return '—'
  if (hours < 1) return `${Math.round(hours * 60)}m`
  if (hours < 24) return `${Math.round(hours)}h`
  return `${(hours / 24).toFixed(1)}d`
}

const backlogTone = (index: number) => index < 1.5 ? 'success' : index < 3 ? 'warning' : 'danger'

const stageColorFromPalette = (stage: string, p: ChartPalette): string => {
  switch (stage) {
    case 'submitted': return p.neutral
    case 'reviewing': return p.info
    case 'approved': return p.series[1]
    case 'ci_running': return p.warning
    case 'ci_passed': return p.success
    case 'ci_failed': return p.danger
    case 'merging': return p.brand
    case 'merged': return p.merged
    case 'closed': return p.textSecondary
    default: return p.neutral
  }
}

type PeriodTabProps = {
  period: number
  onDrillDown: (filters: DrillDownFilters) => void
  onSwitchTab?: (tabKey: string) => void
}

const BACKLOG_STATUS_LABELS: Record<'success' | 'warning' | 'danger', string> = {
  success: '健康',
  warning: '偏高',
  danger: '积压',
}

const ACTIVE_STAGE_ORDER = [
  'submitted',
  'reviewing',
  'approved',
  'ci_running',
  'ci_passed',
  'ci_failed',
  'merging',
] as const

type ActiveStageKey = (typeof ACTIVE_STAGE_ORDER)[number]
type StageViewMode = 'mosaic' | 'sankey'

const MAJOR_STAGE_THRESHOLD = 0.02

interface ActiveStageEntry {
  stage: ActiveStageKey
  label: string
  count: number
  share: number
}

const SANKEY_LEAF_LABELS: Record<ActiveStageKey, string> = {
  submitted: '已提交',
  reviewing: '评审中',
  approved: '已通过',
  ci_running: 'CI 运行中',
  ci_passed: 'CI 通过·待评审',
  ci_failed: 'CI 失败',
  merging: '合并中',
}

function formatSharePct(share: number): string {
  const pct = share * 100
  if (pct >= 0.1) return `${pct.toFixed(1)}%`
  return pct > 0 ? '<0.1%' : '0%'
}

interface PipelineSankeyModel {
  option: EChartsOption
  nodeFilters: Map<string, DrillDownFilters>
  linkFilters: Map<string, DrillDownFilters>
}

function buildPipelineSankeyModel(
  dist: Record<string, number>,
  activeTotal: number,
  palette: ChartPalette,
): PipelineSankeyModel {
  const visualFloor = Math.max(1, Math.round(activeTotal * 0.032))
  const visualWeight = (count: number) => Math.max(count, visualFloor)

  const passedLeaves: Array<{ stage: ActiveStageKey; count: number }> = (
    ['ci_passed', 'merging'] as const
  )
    .map((stage) => ({ stage, count: dist[stage] ?? 0 }))
    .filter((item) => item.count > 0)

  const earlyLeaves: Array<{ stage: ActiveStageKey; count: number }> = (
    ['submitted', 'reviewing', 'approved', 'ci_running'] as const
  )
    .map((stage) => ({ stage, count: dist[stage] ?? 0 }))
    .filter((item) => item.count > 0)

  const failedCount = dist.ci_failed ?? 0

  const nodes: Array<{ name: string; depth: number; itemStyle: { color: string } }> = []
  const links: Array<{ source: string; target: string; value: number }> = []
  const nodeCounts = new Map<string, number>()
  const linkCounts = new Map<string, number>()
  const nodeFilters = new Map<string, DrillDownFilters>()
  const linkFilters = new Map<string, DrillDownFilters>()

  const addNode = (name: string, depth: number, realCount: number, color: string, filter: DrillDownFilters) => {
    nodes.push({ name, depth, itemStyle: { color } })
    nodeCounts.set(name, realCount)
    nodeFilters.set(name, filter)
  }

  const addLink = (source: string, target: string, value: number, realCount: number, filter: DrillDownFilters) => {
    links.push({ source, target, value })
    const key = `${source}\u0000${target}`
    linkCounts.set(key, realCount)
    linkFilters.set(key, filter)
  }

  addNode('活跃 WIP', 0, activeTotal, palette.brand, { state: 'open' })

  if (passedLeaves.length > 0) {
    const groupReal = passedLeaves.reduce((sum, item) => sum + item.count, 0)
    const groupVisual = passedLeaves.reduce((sum, item) => sum + visualWeight(item.count), 0)
    const groupFilter: DrillDownFilters = { state: 'open', ci_status: 'success' }
    addNode('CI 已通过', 1, groupReal, palette.success, groupFilter)
    addLink('活跃 WIP', 'CI 已通过', groupVisual, groupReal, groupFilter)
    for (const item of passedLeaves) {
      const targetName = SANKEY_LEAF_LABELS[item.stage]
      const leafFilter: DrillDownFilters = { pipeline_stage: item.stage, state: 'open' }
      addNode(targetName, 2, item.count, stageColorFromPalette(item.stage, palette), leafFilter)
      addLink('CI 已通过', targetName, visualWeight(item.count), item.count, leafFilter)
    }
  }

  if (earlyLeaves.length > 0) {
    const groupReal = earlyLeaves.reduce((sum, item) => sum + item.count, 0)
    const groupVisual = earlyLeaves.reduce((sum, item) => sum + visualWeight(item.count), 0)
    const groupFilter: DrillDownFilters = { state: 'open' }
    addNode('前期 / 运行', 1, groupReal, palette.info, groupFilter)
    addLink('活跃 WIP', '前期 / 运行', groupVisual, groupReal, groupFilter)
    for (const item of earlyLeaves) {
      const targetName = SANKEY_LEAF_LABELS[item.stage]
      const leafFilter: DrillDownFilters = { pipeline_stage: item.stage, state: 'open' }
      addNode(targetName, 2, item.count, stageColorFromPalette(item.stage, palette), leafFilter)
      addLink('前期 / 运行', targetName, visualWeight(item.count), item.count, leafFilter)
    }
  }

  // Place CI 阻断 -> CI 失败 last so failed flow drops cleanly downward in Ascend red
  if (failedCount > 0) {
    const failedVisual = visualWeight(failedCount)
    const failedFilter: DrillDownFilters = { pipeline_stage: 'ci_failed', state: 'open' }
    addNode('CI 阻断', 1, failedCount, palette.danger, failedFilter)
    addLink('活跃 WIP', 'CI 阻断', failedVisual, failedCount, failedFilter)
    addNode(SANKEY_LEAF_LABELS.ci_failed, 2, failedCount, palette.danger, failedFilter)
    addLink('CI 阻断', SANKEY_LEAF_LABELS.ci_failed, failedVisual, failedCount, failedFilter)
  }

  const option: EChartsOption = {
    animation: false,
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      borderWidth: 1,
      padding: [8, 12],
      extraCssText: 'border-radius:10px;font-variant-numeric:tabular-nums;',
      textStyle: { color: palette.text, fontSize: 12.5 },
      formatter: (params: unknown) => {
        const item = params as {
          dataType?: 'node' | 'edge'
          name?: string
          data?: { name?: string; source?: string; target?: string }
        }
        const isEdge = item.dataType === 'edge'
        const source = item.data?.source ?? ''
        const target = item.data?.target ?? ''
        const nodeName = item.data?.name ?? item.name ?? ''
        const count = isEdge
          ? (linkCounts.get(`${source}\u0000${target}`) ?? 0)
          : (nodeCounts.get(nodeName) ?? 0)
        const pct = activeTotal > 0 ? ((count / activeTotal) * 100).toFixed(1) : '0.0'
        const title = isEdge ? `${source} → ${target}` : nodeName
        return `
          <div style="font-variant-numeric:tabular-nums;line-height:1.5;">
            <div style="font-weight:600;color:${palette.text};margin-bottom:2px;">${title}</div>
            <div style="color:${palette.textSecondary};">
              <strong style="color:${palette.text};">${count.toLocaleString()}</strong> 个活跃 PR · 占活跃 ${pct}%
            </div>
            <div style="color:${palette.textTertiary};font-size:11px;margin-top:2px;">点击下钻明细列表</div>
          </div>
        `
      },
    },
    series: [
      {
        type: 'sankey',
        left: 8,
        right: 148,
        top: 10,
        bottom: 10,
        nodeWidth: 10,
        nodeGap: 14,
        nodeAlign: 'justify',
        layoutIterations: 0,
        draggable: false,
        emphasis: { focus: 'adjacency' },
        lineStyle: {
          color: 'gradient',
          curveness: 0.45,
          opacity: palette.isDark ? 0.42 : 0.34,
        },
        label: {
          color: palette.text,
          fontSize: 12,
          formatter: (params: unknown) => {
            const p = params as { name?: string; data?: { name?: string } }
            const name = p.data?.name ?? p.name ?? ''
            const count = nodeCounts.get(name) ?? 0
            return `${name}  ${count.toLocaleString()}`
          },
        },
        data: nodes,
        links,
      },
    ],
  }

  return { option, nodeFilters, linkFilters }
}

const OverviewTab = memo(function OverviewTab({ period, onDrillDown, onSwitchTab }: PeriodTabProps) {
  const { data, isLoading } = hooks.usePRPipelineOverview(period)
  const { data: trendsData } = hooks.usePRPipelineTrends(period)
  const palette = useChartPalette()
  const [stageView, setStageView] = useState<StageViewMode>('mosaic')
  const [hoveredStage, setHoveredStage] = useState<string | null>(null)

  const stageStats = useMemo(() => {
    const dist = data?.pipeline_stage_distribution ?? ({} as Record<string, number>)
    const activeEntries: ActiveStageEntry[] = ACTIVE_STAGE_ORDER.map((stage) => ({
      stage,
      label: STAGE_LABELS[stage] || stage,
      count: dist[stage] ?? 0,
      share: 0,
    }))
    const activeStageTotal = activeEntries.reduce((sum, item) => sum + item.count, 0)
    const normalizedActive = activeEntries.map((item) => ({
      ...item,
      share: activeStageTotal > 0 ? item.count / activeStageTotal : 0,
    }))

    const majorStages = normalizedActive
      .filter((item) => item.count > 0 && item.share >= MAJOR_STAGE_THRESHOLD)
      .sort((a, b) => b.count - a.count)

    const microStages = normalizedActive.filter(
      (item) => item.count === 0 || item.share < MAJOR_STAGE_THRESHOLD,
    )

    const topActiveStage = majorStages[0] ?? normalizedActive.reduce<ActiveStageEntry | null>(
      (best, curr) => (curr.count > (best?.count ?? 0) ? curr : best),
      null,
    )
    const ciFailedCount = dist.ci_failed ?? 0
    const bottleneckCount = (topActiveStage?.count ?? 0)
      + (topActiveStage && topActiveStage.stage !== 'ci_failed' ? ciFailedCount : 0)
    const bottleneckPct = activeStageTotal > 0 ? Math.round((bottleneckCount / activeStageTotal) * 100) : 0

    const mergedStageCount = dist.merged ?? data?.merged_count ?? 0
    const closedStageCount = dist.closed ?? data?.closed_count ?? 0
    const terminalTotal = mergedStageCount + closedStageCount

    return {
      dist,
      activeStageTotal,
      majorStages,
      microStages,
      topActiveStage,
      ciFailedCount,
      bottleneckPct,
      mergedStageCount,
      closedStageCount,
      terminalTotal,
    }
  }, [data?.pipeline_stage_distribution, data?.merged_count, data?.closed_count])

  const trendSeries = useMemo(() => {
    const points = trendsData?.trends ?? []
    return {
      openTotals: points.map((pt) => pt.open_total),
      mergedSeries: points.map((pt) => pt.merged),
      openedSeries: points.map((pt) => pt.opened),
    }
  }, [trendsData?.trends])

  const sankeyModel = useMemo(
    () => (stageStats.activeStageTotal > 0
      ? buildPipelineSankeyModel(stageStats.dist, stageStats.activeStageTotal, palette)
      : null),
    [stageStats.dist, stageStats.activeStageTotal, palette],
  )

  const sankeyEvents = useMemo(
    () => ({
      click: (params: unknown) => {
        if (!sankeyModel) return
        const item = params as {
          dataType?: 'node' | 'edge'
          name?: string
          data?: { name?: string; source?: string; target?: string }
        }
        const filter = item.dataType === 'edge'
          ? sankeyModel.linkFilters.get(`${item.data?.source ?? ''}\u0000${item.data?.target ?? ''}`)
          : sankeyModel.nodeFilters.get(item.data?.name ?? item.name ?? '')
        if (filter) {
          onDrillDown(filter)
        }
      },
    }),
    [onDrillDown, sankeyModel],
  )

  if (isLoading) return <LoadingState />
  if (!data) return <div className="pr-state-center"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" /></div>

  const {
    activeStageTotal,
    majorStages,
    microStages,
    topActiveStage,
    ciFailedCount,
    bottleneckPct,
    mergedStageCount,
    closedStageCount,
    terminalTotal,
  } = stageStats

  const stageColor = (stage: string) => stageColorFromPalette(stage, palette)
  const currentBacklogTone = backlogTone(data.backlog_index)
  const mergeRatePct = Number((data.merge_rate * 100).toFixed(1))
  const mergeRateTone = data.merge_rate >= 0.6 ? 'success' : 'warning'
  const finishedTotal = data.merged_count + data.closed_count
  const terminalMergePct = terminalTotal > 0 ? Math.round((mergedStageCount / terminalTotal) * 100) : 0

  const recentOpened = data.recent_opened_count ?? 0
  const recentMerged = data.recent_merged_count ?? 0
  const throughputRatio = recentOpened > 0
    ? Math.round((recentMerged / recentOpened) * 100)
    : recentMerged > 0
      ? 100
      : null
  const netDelta = recentOpened - recentMerged
  const isNetGrowing = recentOpened > recentMerged
  const hasTrendSparkline = trendSeries.mergedSeries.length >= 2 && trendSeries.openedSeries.length >= 2
  const throughputBarMax = Math.max(recentOpened, recentMerged, 1)

  const firstReviewHours = data.avg_time_to_first_review_hours
  const avgMergeHours = data.avg_time_to_merge_hours
  const hasLatencyRatio = firstReviewHours != null && avgMergeHours != null && avgMergeHours > 0
  const reviewSharePct = hasLatencyRatio
    ? Math.min(100, Math.max(3, Math.round((firstReviewHours / avgMergeHours) * 100)))
    : null
  const postReviewGapHours = hasLatencyRatio
    ? Math.max(0, avgMergeHours - firstReviewHours)
    : null

  const primaryStage = majorStages[0] ?? null
  const secondaryStages = majorStages.slice(1)
  const secondaryTotal = secondaryStages.reduce((sum, item) => sum + item.count, 0)

  const renderMosaicTile = (entry: ActiveStageEntry, variant: 'primary' | 'secondary' | 'compact') => {
    const isDimmed = hoveredStage !== null && hoveredStage !== entry.stage
    const isFailed = entry.stage === 'ci_failed'
    return (
      <button
        key={entry.stage}
        type="button"
        className={[
          'pr-mosaic-tile',
          `pr-mosaic-tile--${entry.stage}`,
          `pr-mosaic-tile--${variant}`,
          isDimmed ? 'is-dimmed' : '',
        ].filter(Boolean).join(' ')}
        style={
          variant === 'primary'
            ? { flexGrow: Math.max(entry.count, 1) }
            : { flexGrow: Math.max(entry.count, 1) }
        }
        aria-label={`${entry.label}：${entry.count.toLocaleString()} 个活跃 PR，占活跃 ${formatSharePct(entry.share)}，点击查看列表`}
        onMouseEnter={() => setHoveredStage(entry.stage)}
        onMouseLeave={() => setHoveredStage(null)}
        onFocus={() => setHoveredStage(entry.stage)}
        onBlur={() => setHoveredStage(null)}
        onClick={() => onDrillDown({ pipeline_stage: entry.stage, state: 'open' })}
      >
        <div className="pr-mosaic-tile__head">
          <span className="pr-mosaic-tile__title">
            <span className="pr-stage-dot" style={{ background: stageColor(entry.stage) }} aria-hidden="true" />
            <span className="pr-stage-name">{entry.label}</span>
          </span>
          {isFailed && <span className="pr-mosaic-badge pr-mosaic-badge--danger">阻断</span>}
          <ArrowRightOutlined rotate={-45} className="pr-mosaic-arrow" aria-hidden="true" />
        </div>
        <div className="pr-mosaic-tile__metrics">
          <strong className="pr-mosaic-tile__count">{entry.count.toLocaleString()}</strong>
          <span className="pr-mosaic-tile__share">占活跃 {formatSharePct(entry.share)}</span>
        </div>
      </button>
    )
  }

  return (
    <div className="pr-overview ws-stack">
      <div className="ws-kpi-band ws-kpi-band--cols-4 pr-volume-band" role="region" aria-label="PR 状态总览">
        <button
          type="button"
          className="ws-kpi-item ws-kpi-item--interactive ws-kpi-item--brand ws-kpi-item--quiet pr-volume-item"
          aria-label="查看开启的 PR"
          onClick={() => onDrillDown({ state: 'open' })}
        >
          <span className="ws-kpi-label pr-volume-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <MetricTitle title="开启" definitionKey="open_count" />
            <PullRequestOutlined className="pr-volume-icon" aria-hidden="true" />
          </span>
          <span className="ws-kpi-value">{data.open_count.toLocaleString()}</span>
          <span className="ws-kpi-meta pr-volume-meta">
            <span>活跃开启 PR</span>
            <ArrowRightOutlined rotate={-45} className="pr-drill-arrow" aria-hidden="true" />
          </span>
        </button>

        <button
          type="button"
          className="ws-kpi-item ws-kpi-item--interactive ws-kpi-item--success ws-kpi-item--quiet pr-volume-item"
          aria-label="查看已合并的 PR"
          onClick={() => onDrillDown({ state: 'merged' })}
        >
          <span className="ws-kpi-label pr-volume-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <MetricTitle title="已合并" definitionKey="merged_count" />
            <BranchesOutlined className="pr-volume-icon" aria-hidden="true" />
          </span>
          <span className="ws-kpi-value">{data.merged_count.toLocaleString()}</span>
          <span className="ws-kpi-meta pr-volume-meta">
            <span>近 {period} 天合入 {recentMerged.toLocaleString()}</span>
            <ArrowRightOutlined rotate={-45} className="pr-drill-arrow" aria-hidden="true" />
          </span>
        </button>

        <button
          type="button"
          className="ws-kpi-item ws-kpi-item--interactive pr-volume-item pr-volume-item--neutral"
          aria-label="查看已关闭的 PR"
          onClick={() => onDrillDown({ state: 'closed' })}
        >
          <span className="ws-kpi-label pr-volume-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <MetricTitle title="已关闭" definitionKey="closed_count" />
            <CloseCircleOutlined className="pr-volume-icon" aria-hidden="true" />
          </span>
          <span className="ws-kpi-value">{data.closed_count.toLocaleString()}</span>
          <span className="ws-kpi-meta pr-volume-meta">
            <span>未合入关闭</span>
            <ArrowRightOutlined rotate={-45} className="pr-drill-arrow" aria-hidden="true" />
          </span>
        </button>

        <button
          type="button"
          className="ws-kpi-item ws-kpi-item--interactive ws-kpi-item--warning ws-kpi-item--quiet pr-volume-item"
          aria-label="查看草稿 PR"
          onClick={() => onDrillDown({ state: 'open', is_draft: true })}
        >
          <span className="ws-kpi-label pr-volume-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <MetricTitle title="草稿" definitionKey="draft_count" />
            <EditOutlined className="pr-volume-icon" aria-hidden="true" />
          </span>
          <span className="ws-kpi-value">{data.draft_count.toLocaleString()}</span>
          <span className="ws-kpi-meta pr-volume-meta">
            <span>WIP 草稿状态</span>
            <ArrowRightOutlined rotate={-45} className="pr-drill-arrow" aria-hidden="true" />
          </span>
        </button>
      </div>

      <div className="ws-bento-7-5 pr-overview-bento">
        <section className="ws-section-card pr-stages" aria-label="流水线阶段分布">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="pr-stages-title-row">
                <h4 className="ws-section-title">流水线阶段分布</h4>
                <span className="pr-stage-total-pill">活跃 WIP {activeStageTotal.toLocaleString()}</span>
                {data.last_sync_at && (
                  <span className="pr-sync-time">
                    <ClockCircleOutlined /> 同步 {dayjs(data.last_sync_at).format('MM-DD HH:mm')}
                  </span>
                )}
              </div>
            </div>
            <div className="ws-section-actions">
              <Segmented
                size="small"
                aria-label="活跃阶段视图切换"
                value={stageView}
                onChange={(val) => setStageView(val as StageViewMode)}
                options={[
                  { label: '面积', value: 'mosaic' },
                  { label: '流向', value: 'sankey' },
                ]}
              />
            </div>
          </div>

          <div className="ws-section-body pr-stages-body">
            {activeStageTotal === 0 ? (
              <div className="pr-stages-empty">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前无活跃在途 PR" />
              </div>
            ) : stageView === 'mosaic' ? (
              <div className="pr-mosaic" role="group" aria-label="活跃 PR 阶段面积分布">
                {primaryStage && renderMosaicTile(primaryStage, 'primary')}
                {secondaryStages.length > 0 && (
                  <div
                    className="pr-mosaic-stack"
                    style={{ flexGrow: Math.max(secondaryTotal, 1) }}
                  >
                    {secondaryStages.map((entry) =>
                      renderMosaicTile(
                        entry,
                        secondaryStages.length >= 4 ? 'compact' : 'secondary',
                      ),
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="pr-sankey-wrap">
                {sankeyModel && (
                  <EChartBox
                    option={sankeyModel.option}
                    height={216}
                    onEvents={sankeyEvents}
                    ariaLabel="活跃 PR 流水线门禁流向图"
                  />
                )}
              </div>
            )}

            {microStages.length > 0 && (
              <div className="pr-micro-rail" role="group" aria-label="其余活跃阶段">
                <span className="pr-micro-rail__label">其余活跃</span>
                <div className="pr-micro-rail__pills">
                  {microStages.map((entry) => (
                    <button
                      key={entry.stage}
                      type="button"
                      className={entry.count > 0 ? 'pr-micro-pill pr-micro-pill--nonzero' : 'pr-micro-pill'}
                      onClick={() => onDrillDown({ pipeline_stage: entry.stage, state: 'open' })}
                    >
                      <span className="pr-stage-dot" style={{ background: stageColor(entry.stage) }} aria-hidden="true" />
                      <span>{entry.label}</span>
                      <strong>{entry.count.toLocaleString()}</strong>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="pr-terminal-strip" role="region" aria-label="已完结归档统计">
              <div className="pr-terminal-strip__head">
                <span className="pr-terminal-strip__title">
                  已完结归档 <strong>{terminalTotal.toLocaleString()}</strong>
                </span>
                <div className="pr-terminal-strip__legend">
                  <button
                    type="button"
                    className="pr-terminal-chip"
                    onClick={() => onDrillDown({ pipeline_stage: 'merged', state: 'merged' })}
                  >
                    <span className="pr-stage-dot" style={{ background: palette.merged }} aria-hidden="true" />
                    <span>已合并</span>
                    <strong>{mergedStageCount.toLocaleString()}</strong>
                    <span className="pr-terminal-chip__pct">({terminalMergePct}%)</span>
                  </button>
                  <button
                    type="button"
                    className="pr-terminal-chip"
                    onClick={() => onDrillDown({ pipeline_stage: 'closed', state: 'closed' })}
                  >
                    <span className="pr-stage-dot" style={{ background: palette.neutral }} aria-hidden="true" />
                    <span>已关闭</span>
                    <strong>{closedStageCount.toLocaleString()}</strong>
                  </button>
                </div>
              </div>
              <SegmentedRatioBar
                height={12}
                minSlicePx={6}
                inlineLabelMinPct={18}
                ariaLabel={`已完结 PR 归档分布：已合并 ${mergedStageCount}，已关闭 ${closedStageCount}`}
                segments={[
                  {
                    key: 'merged',
                    label: '已合并',
                    value: mergedStageCount,
                    color: palette.merged,
                    tone: 'merged',
                    title: `已合并 ${mergedStageCount.toLocaleString()} (${terminalMergePct}%)`,
                  },
                  {
                    key: 'closed',
                    label: '已关闭',
                    value: closedStageCount,
                    color: palette.neutral,
                    tone: 'neutral',
                    title: `已关闭 ${closedStageCount.toLocaleString()} (${100 - terminalMergePct}%)`,
                  },
                ]}
                onSelect={(key) => onDrillDown({ pipeline_stage: key, state: key })}
              />
            </div>
          </div>

          {topActiveStage && activeStageTotal > 0 && (
            <div className="ws-section-footer pr-bottleneck-footer">
              <div className="pr-bottleneck-copy">
                <span
                  className="pr-stage-dot"
                  style={{ background: stageColor(topActiveStage.stage) }}
                  aria-hidden="true"
                />
                <span>
                  当前主要滞留：<strong>{topActiveStage.label} ({topActiveStage.count.toLocaleString()})</strong>
                  {topActiveStage.stage !== 'ci_failed' && ciFailedCount > 0 && (
                    <> 与 <strong className="pr-bottleneck-danger">CI 失败 ({ciFailedCount.toLocaleString()})</strong></>
                  )}
                  ，占活跃开启 PR 的 {bottleneckPct}%
                </span>
              </div>
              {onSwitchTab && (
                <button
                  type="button"
                  className="pr-inline-link"
                  onClick={() => onSwitchTab('kanban')}
                >
                  查看看板 →
                </button>
              )}
            </div>
          )}
        </section>

        <section className="ws-section-card pr-velocity-card" aria-label="评审与合并效率">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h4 className="ws-section-title">评审与合并效率</h4>
            </div>
            <div className="ws-section-actions">
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>近 {period} 天</Tag>
            </div>
          </div>

          <div className="ws-section-body pr-velocity-body">
            <div className="pr-velocity-grid">
              <button
                type="button"
                className={`pr-velocity-cell pr-velocity-cell--interactive pr-velocity-cell--${currentBacklogTone}`}
                aria-label="查看积压的 PR"
                onClick={() => onDrillDown({ state: 'open' })}
              >
                <div className="pr-velocity-head">
                  <span className="ws-kpi-label pr-velocity-label">
                    <MetricTitle title="积压指数" definitionKey="backlog_index" />
                  </span>
                  <span className={`pr-velocity-pill pr-velocity-pill--${currentBacklogTone}`}>
                    {BACKLOG_STATUS_LABELS[currentBacklogTone]}
                  </span>
                </div>
                <div className="pr-velocity-value-wrap">
                  <div className="pr-velocity-value-row">
                    <span className="ws-kpi-value pr-velocity-value">{data.backlog_index.toFixed(1)}</span>
                    <span className="ws-kpi-meta pr-velocity-unit">天</span>
                  </div>
                  {trendSeries.openTotals.length >= 2 && (
                    <InlineSparkline
                      values={trendSeries.openTotals}
                      tone={currentBacklogTone === 'danger' ? 'danger' : 'brand'}
                      width={72}
                      height={28}
                      ariaLabel={`近 ${period} 天开启 PR 积压走势`}
                    />
                  )}
                </div>
                <div className="ws-kpi-meta pr-velocity-meta">
                  <span>健康阈值 &lt; 1.5 天</span>
                  <ArrowRightOutlined rotate={-45} className="pr-drill-arrow" aria-hidden="true" />
                </div>
              </button>

              <button
                type="button"
                className={`pr-velocity-cell pr-velocity-cell--interactive pr-velocity-cell--${mergeRateTone}`}
                aria-label="查看已合并的 PR 列表"
                onClick={() => onDrillDown({ state: 'merged' })}
              >
                <div className="pr-velocity-head">
                  <span className="ws-kpi-label pr-velocity-label">
                    <MetricTitle title="合并率" definitionKey="merge_rate" />
                  </span>
                  <span className="pr-velocity-target-hint">目标 60%</span>
                </div>
                <div className="pr-velocity-value-row">
                  <span className="ws-kpi-value pr-velocity-value">{mergeRatePct.toFixed(1)}</span>
                  <span className="ws-kpi-meta pr-velocity-unit">%</span>
                </div>
                <BulletTrack
                  value={mergeRatePct}
                  max={100}
                  target={60}
                  tone={mergeRateTone === 'success' ? 'success' : 'warning'}
                  height={6}
                  ariaLabel={`合并率 ${mergeRatePct}%，健康目标 60%`}
                />
                <div className="ws-kpi-meta pr-velocity-meta">
                  <span>{data.merged_count.toLocaleString()} / {finishedTotal.toLocaleString()} 已完结</span>
                  <ArrowRightOutlined rotate={-45} className="pr-drill-arrow" aria-hidden="true" />
                </div>
              </button>

              <div className="pr-velocity-cell pr-velocity-cell--brand">
                <div className="pr-velocity-head">
                  <span className="ws-kpi-label pr-velocity-label">
                    <MetricTitle title="平均首次 Review" definitionKey="avg_first_review" />
                  </span>
                  {reviewSharePct !== null && (
                    <span className="pr-velocity-target-hint">占周期 {reviewSharePct}%</span>
                  )}
                </div>
                <div className="ws-kpi-value pr-velocity-value">
                  {formatHours(firstReviewHours)}
                </div>
                <div className="ws-kpi-meta pr-velocity-meta">
                  <span>创建 → 首次 Review</span>
                </div>
              </div>

              <div className="pr-velocity-cell">
                <div className="pr-velocity-head">
                  <span className="ws-kpi-label pr-velocity-label">
                    <MetricTitle title="平均合并时间" definitionKey="avg_merge" />
                  </span>
                </div>
                <div className="ws-kpi-value pr-velocity-value">
                  {formatHours(avgMergeHours)}
                </div>
                {hasLatencyRatio && reviewSharePct !== null && postReviewGapHours !== null ? (
                  <div className="pr-latency-ratio" title={`首次 Review ${formatHours(firstReviewHours)} (${reviewSharePct}%) · 后续评审至合并 ${formatHours(postReviewGapHours)} (${100 - reviewSharePct}%)`}>
                    <div className="pr-latency-ratio__track" aria-hidden="true">
                      <span className="pr-latency-ratio__review" style={{ flexGrow: Math.max(reviewSharePct, 4) }} />
                      <span className="pr-latency-ratio__tail" style={{ flexGrow: Math.max(100 - reviewSharePct, 4) }} />
                    </div>
                    <div className="ws-kpi-meta pr-velocity-meta">
                      <span>Review 后耗时 {formatHours(postReviewGapHours)}</span>
                    </div>
                  </div>
                ) : (
                  <div className="ws-kpi-meta pr-velocity-meta">
                    <span>创建 → 合并入库</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="ws-section-footer pr-velocity-footer">
            <div className="pr-velocity-throughput">
              <div className="pr-velocity-throughput-row">
                <span className="pr-velocity-throughput-title">周期吞吐</span>
                <span className="pr-velocity-throughput-nums">
                  <strong>合入 {recentMerged.toLocaleString()}</strong>
                  <span aria-hidden="true">·</span>
                  <span>新增 {recentOpened.toLocaleString()}</span>
                </span>
              </div>
              <div className="pr-velocity-throughput-viz">
                {hasTrendSparkline ? (
                  <div className="pr-throughput-spark-wrap">
                    <InlineSparkline
                      values={trendSeries.mergedSeries}
                      compareValues={trendSeries.openedSeries}
                      tone="success"
                      width={112}
                      height={36}
                      ariaLabel={`近 ${period} 天每日合入（实线）与新增（虚线）走势`}
                    />
                    <span className="pr-throughput-spark-legend">实线合入 · 虚线新增</span>
                  </div>
                ) : (
                  <div className="pr-throughput-pair" aria-hidden="true">
                    <div className="pr-throughput-pair__row">
                      <span>合入</span>
                      <span className="pr-throughput-pair__track">
                        <span
                          className="pr-throughput-pair__fill pr-throughput-pair__fill--merged"
                          style={{ width: `${Math.round((recentMerged / throughputBarMax) * 100)}%` }}
                        />
                      </span>
                    </div>
                    <div className="pr-throughput-pair__row">
                      <span>新增</span>
                      <span className="pr-throughput-pair__track">
                        <span
                          className={isNetGrowing
                            ? 'pr-throughput-pair__fill pr-throughput-pair__fill--growing'
                            : 'pr-throughput-pair__fill pr-throughput-pair__fill--opened'}
                          style={{ width: `${Math.round((recentOpened / throughputBarMax) * 100)}%` }}
                        />
                      </span>
                    </div>
                  </div>
                )}

                {throughputRatio !== null && (
                  <span
                    className={`pr-throughput-pill ${isNetGrowing ? 'pr-throughput-pill--danger' : 'pr-throughput-pill--success'}`}
                  >
                    吞吐比 {throughputRatio}% · {netDelta > 0
                      ? `净增 +${netDelta.toLocaleString()}`
                      : netDelta < 0
                        ? `净消化 -${Math.abs(netDelta).toLocaleString()}`
                        : '净变化 0'}
                  </span>
                )}
              </div>
            </div>
            {onSwitchTab && (
              <button
                type="button"
                className="pr-inline-link"
                onClick={() => onSwitchTab('metrics')}
              >
                详细指标 →
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  )
})

interface KanbanTabProps {
  kanbanState: string
  onKanbanStateChange: (value: string) => void
  includeDraft: boolean
  onIncludeDraftChange: (value: boolean) => void
  onDrillDown: (filters: DrillDownFilters) => void
}

const KANBAN_STATE_OPTIONS = [
  { value: 'open', label: '开启' },
  { value: 'all', label: '全部' },
]

const KANBAN_DRAFT_OPTIONS = [
  { value: 'no', label: '否' },
  { value: 'yes', label: '是' },
]

const KanbanTab = memo(function KanbanTab({
  kanbanState,
  onKanbanStateChange,
  includeDraft,
  onIncludeDraftChange,
  onDrillDown,
}: KanbanTabProps) {
  const navigate = useNavigate()
  const palette = useChartPalette()
  const { data, isLoading } = hooks.usePRPipelineKanban(kanbanState, includeDraft, 20)

  const handleCardClick = useCallback(
    (prNumber: number) => {
      navigate(`/pr-pipeline/${prNumber}`)
    },
    [navigate],
  )

  const { visibleColumns, visiblePRCount } = useMemo(() => {
    if (!data) return { visibleColumns: [] as Array<(typeof STAGE_COLUMNS)[number]>, visiblePRCount: 0 }
    const cols = STAGE_COLUMNS.filter((stage) => {
      const prs = data[stage] || []
      return !(prs.length === 0 && kanbanState === 'open' && stage !== 'submitted')
    })
    const count = cols.reduce((sum, stage) => sum + (data[stage]?.length || 0), 0)
    return { visibleColumns: cols, visiblePRCount: count }
  }, [data, kanbanState])

  if (isLoading) return <LoadingState />

  const stageColor = (stage: string) => stageColorFromPalette(stage, palette)

  return (
    <div className="ws-stack pr-list-view">
      <div className="ws-command-bar ws-command-bar--subtle pr-toolbar">
        <div className="ws-command-bar__start">
          <Select
            value={kanbanState}
            onChange={onKanbanStateChange}
            style={{ width: 120 }}
            options={KANBAN_STATE_OPTIONS}
          />
          <Space>
            <Text>包含草稿：</Text>
            <Select
              value={includeDraft ? 'yes' : 'no'}
              onChange={(v) => onIncludeDraftChange(v === 'yes')}
              style={{ width: 80 }}
              options={KANBAN_DRAFT_OPTIONS}
            />
          </Space>
        </div>
        {data && (
          <div className="ws-command-bar__end">
            <Text type="secondary" className="pr-num">
              {visibleColumns.length} 个阶段 · {visiblePRCount} 个 PR
            </Text>
          </div>
        )}
      </div>

      {!data ? (
        <div className="pr-state-center"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" /></div>
      ) : (
        <div className="pr-kanban-board">
          {visibleColumns.map((stage) => {
            const prs = data[stage] || []
            return (
              <div key={stage} className="pr-kanban-col">
                <div
                  className="pr-kanban-col-head"
                  style={{
                    fontWeight: 600,
                    fontSize: 14,
                    backgroundColor: `color-mix(in oklab, ${stageColor(stage)} 12%, var(--surface-raised))`,
                    borderTop: `3px solid ${stageColor(stage)}`,
                  }}
                >
                  <Tag color={PIPELINE_STAGE_COLORS[stage]} style={{ fontSize: 13 }}>
                    {STAGE_LABELS[stage]}
                  </Tag>
                  <Tooltip title="点击查看明细列表">
                    <Badge
                      count={prs.length}
                      style={{
                        backgroundColor: 'var(--surface-raised)',
                        color: 'var(--text-primary)',
                        boxShadow: '0 0 0 1px var(--border-subtle) inset',
                        cursor: 'pointer',
                      }}
                      onClick={() => onDrillDown({ pipeline_stage: stage })}
                    />
                  </Tooltip>
                </div>
                <div className="pr-kanban-col-body">
                  {prs.length === 0 && (
                    <Text
                      type="secondary"
                      style={{ display: 'block', textAlign: 'center', padding: 24, color: 'var(--text-tertiary)' }}
                    >
                      暂无 PR
                    </Text>
                  )}
                  {prs.map((pr: PullRequestResponse) => (
                    <div
                      key={pr.id}
                      role="button"
                      tabIndex={0}
                      className="pr-kanban-card"
                      style={{ padding: 12 }}
                      onClick={() => handleCardClick(pr.pr_number)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          handleCardClick(pr.pr_number)
                        }
                      }}
                    >
                      <div
                        title={pr.title}
                        style={{
                          marginBottom: 4,
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {pr.title}
                      </div>
                      <div style={{ marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Avatar size={16} src={pr.author_avatar_url}>
                          {pr.author?.[0]?.toUpperCase()}
                        </Avatar>
                        <span style={{ fontSize: 12, color: 'var(--text-primary)' }}>#{pr.pr_number}</span>
                        <span style={{ fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pr.author}</span>
                      </div>
                      <div style={{ marginBottom: 4, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {pr.is_draft && <Tag color="gold" style={{ fontSize: 11, marginInlineEnd: 0 }}>草稿</Tag>}
                        {pr.review_status && (
                          <Tag color={REVIEW_STATUS_COLORS[pr.review_status] || 'default'} style={{ fontSize: 11, marginInlineEnd: 0 }}>
                            {REVIEW_STATUS_LABELS[pr.review_status] || pr.review_status}
                          </Tag>
                        )}
                        {pr.ci_status && (
                          <Tag color={CI_STATUS_COLORS[pr.ci_status] || 'default'} style={{ fontSize: 11, marginInlineEnd: 0 }}>
                            {CI_STATUS_LABELS[pr.ci_status] || pr.ci_status}
                          </Tag>
                        )}
                        {pr.labels?.slice(0, 2).map((label: string) => (
                          <Tag key={label} style={{ fontSize: 11, marginInlineEnd: 0 }}>{label}</Tag>
                        ))}
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                        {dayjs(pr.created_at).fromNow()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
})

const ListResults = memo(function ListResults({ filters, page, pageSize, onPageChange }: Omit<ListTabProps, 'onFiltersChange'>) {
  const navigate = useNavigate()
  const { data: response, isLoading, isPlaceholderData } = hooks.usePRPipelineList({
    ...filters,
    page,
    page_size: pageSize,
  })
  // Query notifications are synchronous. Let input and navigation interrupt
  // the expensive row render, including when a fresh response arrives.
  const data = useDeferredValue(response)
  const updating = isPlaceholderData || data !== response
  const columns = useMemo(() => [
    {
      title: 'PR #',
      dataIndex: 'pr_number',
      key: 'pr_number',
      width: 96,
      render: (prNumber: number) => (
        <a onClick={(event) => { event.stopPropagation(); navigate(`/pr-pipeline/${prNumber}`) }} style={{ fontWeight: 500 }}>
          #{prNumber}
        </a>
      ),
    },
    {
      title: '标题',
      dataIndex: 'title',
      key: 'title',
      width: 250,
      ellipsis: true,
    },
    {
      title: '作者',
      dataIndex: 'author',
      key: 'author',
      width: 150,
      render: (author: string, record: PullRequestResponse) => renderAvatar(author, record.author_avatar_url),
    },
    {
      title: '状态',
      dataIndex: 'state',
      key: 'state',
      width: 80,
      render: (state: string) => renderStateTag(state),
    },
    {
      title: '流水线阶段',
      dataIndex: 'pipeline_stage',
      key: 'pipeline_stage',
      width: 120,
      render: (stage: string | null) => renderPipelineStageTag(stage),
    },
    {
      title: 'Review 状态',
      dataIndex: 'review_status',
      key: 'review_status',
      width: 120,
      render: (status: string | null) => renderReviewStatusTag(status),
    },
    {
      title: 'CI 状态/耗时',
      dataIndex: 'ci_status',
      key: 'ci_status',
      width: 130,
      render: (status: string | null, record: PullRequestResponse) => {
        const tag = renderCIStatusTag(status)
        if (!record.ci_started_at && !record.ci_completed_at) {
          return tag
        }
        const tooltipLines: string[] = []
        if (record.ci_started_at) {
          tooltipLines.push(`开始: ${dayjs(record.ci_started_at).format('YYYY-MM-DD HH:mm:ss')}`)
        }
        if (record.ci_completed_at) {
          tooltipLines.push(`结束: ${dayjs(record.ci_completed_at).format('YYYY-MM-DD HH:mm:ss')}`)
        }
        return (
          <div style={{ cursor: 'help' }} title={tooltipLines.join('\n')}>
            {tag}
            {record.ci_duration_hours != null && (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{formatHours(record.ci_duration_hours)}</div>
            )}
          </div>
        )
      },
    },
    {
      title: 'NPU 需求',
      dataIndex: 'npu_demand',
      key: 'npu_demand',
      width: 100,
      render: (demand: number, record: PullRequestResponse) => (
        <Tag
          color={demand > 0 ? 'orange' : 'default'}
          style={{ cursor: 'help' }}
          title={[
            `待执行/执行中 NPU 任务：${record.pending_npu_jobs || 0} 个`,
            `计划资源：${record.planned_npu || 0} 卡`,
            `当前已分配：${record.allocated_npu || 0} 卡`,
            `仍需资源：${demand || 0} 卡`,
          ].join('\n')}
        >
          {demand || 0} 卡
        </Tag>
      ),
    },
    {
      title: '草稿',
      dataIndex: 'is_draft',
      key: 'is_draft',
      width: 60,
      render: (draft: boolean) => draft ? <Badge status="warning" text="草稿" /> : <Badge status="default" text="—" />,
    },
    {
      title: '首次 Review',
      dataIndex: 'time_to_first_review_hours',
      key: 'time_to_first_review_hours',
      width: 100,
      align: 'right' as const,
      className: 'pr-num',
      render: (hours: number | null) => formatHours(hours),
    },
    {
      title: '合并耗时',
      dataIndex: 'time_to_merge_hours',
      key: 'time_to_merge_hours',
      width: 100,
      align: 'right' as const,
      className: 'pr-num',
      render: (hours: number | null) => formatHours(hours),
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 140,
      className: 'pr-num',
      render: (date: string) => dayjs(date).format('YYYY-MM-DD HH:mm'),
    },
    {
      title: '更新时间',
      dataIndex: 'updated_at',
      key: 'updated_at',
      width: 140,
      className: 'pr-num',
      render: (date: string | null) => date ? dayjs(date).format('YYYY-MM-DD HH:mm') : '—',
    },
  ], [navigate])

  const table = useMemo(() => {
    const items = data?.items || []
    return (
      <Table
        columns={columns}
        dataSource={items}
        rowKey="id"
        pagination={{
          current: page,
          pageSize,
          total: data?.total || 0,
          showSizeChanger: true,
          showTotal: (total) => `共 ${total} 个 PR`,
          onChange: onPageChange,
        }}
        scroll={items.length > 0 ? { x: 1400 } : undefined}
        onRow={(record: PullRequestResponse) => ({
          onClick: () => navigate(`/pr-pipeline/${record.pr_number}`),
          style: { cursor: 'pointer' },
        })}
      />
    )
  }, [columns, data, navigate, onPageChange, page, pageSize])

  return (
    <Spin spinning={isLoading || updating}>
      <div className="ws-table-scroll" tabIndex={0} aria-busy={isLoading || updating} inert={updating}>{table}</div>
    </Spin>
  )
})

const ListTab = memo(function ListTab({ filters, onFiltersChange, page, pageSize, onPageChange }: ListTabProps) {
  const {
    state: stateFilter,
    author: authorFilter,
    pipeline_stage: stageFilter,
    is_draft: isDraftFilter,
    search: searchFilter,
  } = filters
  const [authorInput, setAuthorInput] = useState(authorFilter ?? '')
  const [searchInput, setSearchInput] = useState(searchFilter ?? '')
  const filtersRef = useRef(filters)
  filtersRef.current = filters

  useEffect(() => {
    setAuthorInput((prev) => (prev.trim() === (authorFilter ?? '') ? prev : (authorFilter ?? '')))
  }, [authorFilter])

  useEffect(() => {
    setSearchInput((prev) => (prev.trim() === (searchFilter ?? '') ? prev : (searchFilter ?? '')))
  }, [searchFilter])

  useEffect(() => {
    const normalized = authorInput.trim() || undefined
    if (normalized === filtersRef.current.author) return undefined
    const timer = window.setTimeout(() => {
      onFiltersChange({ ...filtersRef.current, author: normalized })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [authorInput, onFiltersChange])

  useEffect(() => {
    const normalized = searchInput.trim() || undefined
    if (normalized === filtersRef.current.search) return undefined
    const timer = window.setTimeout(() => {
      onFiltersChange({ ...filtersRef.current, search: normalized })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput, onFiltersChange])

  const updateFilter = (patch: Partial<DrillDownFilters>) => {
    onFiltersChange({ ...filters, ...patch })
  }
  // Defer the table, not the controlled inputs. Keep page and filters in one snapshot.
  const query = useMemo(() => ({ filters, page, pageSize }), [filters, page, pageSize])
  const results = useDeferredValue(query)
  const hasActiveFilters = Boolean(authorInput.trim() || searchInput.trim())
    || Object.values(filters).some(value => value != null && value !== '')

  return (
    <div className="ws-stack pr-list-view">
      <div className="ws-command-bar ws-command-bar--subtle pr-toolbar">
        <div className="ws-command-bar__start">
          <Select
            placeholder="状态"
            allowClear
            style={{ width: 120 }}
            value={stateFilter}
            onChange={(v) => updateFilter({ state: v })}
            options={[
              { value: 'open', label: '开启' },
              { value: 'merged', label: '已合并' },
              { value: 'closed', label: '已关闭' },
            ]}
          />
          <Input
            placeholder="作者"
            allowClear
            style={{ width: 150 }}
            value={authorInput}
            onChange={(e) => setAuthorInput(e.target.value)}
          />
          <Select
            placeholder="流水线阶段"
            allowClear
            style={{ width: 150 }}
            value={stageFilter}
            onChange={(v) => updateFilter({ pipeline_stage: v })}
            options={STAGE_COLUMNS.map((s) => ({ value: s, label: STAGE_LABELS[s] }))}
          />
          <Select
            aria-label="草稿"
            placeholder="草稿"
            allowClear
            style={{ width: 110 }}
            value={isDraftFilter === undefined ? undefined : isDraftFilter ? 'true' : 'false'}
            onChange={(v) => updateFilter({ is_draft: v === undefined ? undefined : v === 'true' })}
            options={[
              { value: 'true', label: '仅草稿' },
              { value: 'false', label: '非草稿' },
            ]}
          />
          <Input.Search
            placeholder="搜索 PR"
            allowClear
            style={{ width: 200 }}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onSearch={(v) => {
              setSearchInput(v)
              const normalized = v.trim() || undefined
              if (normalized !== filters.search) {
                updateFilter({ search: normalized })
              }
            }}
          />
        </div>
        {hasActiveFilters && (
          <div className="ws-command-bar__end">
            <button
              type="button"
              className="pr-clear-filters"
              onClick={() => {
                setAuthorInput('')
                setSearchInput('')
                onFiltersChange({})
              }}
            >
              清除筛选
            </button>
          </div>
        )}
      </div>

      <section className="ws-section-card ws-section-card--flush pr-list-card" aria-busy={query !== results} inert={query !== results}>
        <div className="ws-section-body">
          <ListResults {...results} onPageChange={onPageChange} />
        </div>
      </section>
    </div>
  )
})

const METRIC_SHORT_NAMES: Record<string, string> = {
  first_response_hours: '首次响应',
  review_to_approval_hours: 'Review→通过',
  ci_duration_hours: 'CI耗时',
  merge_hours: '合并时间',
  total_cycle_hours: '总周期',
}

interface MetricRowItem {
  label: ReactNode
  key: string
  metric?: { p50: number | null; p90: number | null; avg: number | null; count: number } | null
}

const PERCENTILE_TABLE_COLUMNS = [
  { title: '指标', dataIndex: 'label', key: 'label', width: 132 },
  { title: 'P50', key: 'p50', width: 68, align: 'right' as const, className: 'pr-num', render: (_: unknown, row: MetricRowItem) => formatHours(row.metric?.p50 ?? null) },
  { title: 'P90', key: 'p90', width: 68, align: 'right' as const, className: 'pr-num', render: (_: unknown, row: MetricRowItem) => formatHours(row.metric?.p90 ?? null) },
  { title: '平均值', key: 'avg', width: 72, align: 'right' as const, className: 'pr-num', render: (_: unknown, row: MetricRowItem) => formatHours(row.metric?.avg ?? null) },
  { title: '数量', key: 'count', width: 62, align: 'right' as const, className: 'pr-num', render: (_: unknown, row: MetricRowItem) => row.metric?.count || 0 },
]

const MetricsTab = memo(function MetricsTab({ period, onDrillDown }: PeriodTabProps) {
  const { data, isLoading } = hooks.usePRPipelineMetrics(period)
  const palette = useChartPalette()
  const tooltipStyle = useMemo(() => chartTooltipStyle(palette), [palette])
  const [percentileScale, setPercentileScale] = useState<'local' | 'global'>('local')

  const metricRows: MetricRowItem[] = useMemo(
    () =>
      data
        ? [
            { label: <MetricTitle title="首次响应" definitionKey="first_response" />, key: 'first_response_hours', metric: data.first_response_hours },
            { label: <MetricTitle title="Review → 通过" definitionKey="review_to_approval" />, key: 'review_to_approval_hours', metric: data.review_to_approval_hours },
            { label: <MetricTitle title="CI 耗时" definitionKey="ci_duration" />, key: 'ci_duration_hours', metric: data.ci_duration_hours },
            { label: <MetricTitle title="合并时间" definitionKey="merge_hours" />, key: 'merge_hours', metric: data.merge_hours },
            { label: <MetricTitle title="总周期" definitionKey="total_cycle" />, key: 'total_cycle_hours', metric: data.total_cycle_hours },
          ]
        : [],
    [data],
  )

  const globalPercentileMax = useMemo(() => {
    let maxVal = 0
    for (const row of metricRows) {
      const m = row.metric
      if (!m) continue
      maxVal = Math.max(maxVal, m.p50 ?? 0, m.p90 ?? 0, m.avg ?? 0)
    }
    return maxVal > 0 ? maxVal : 1
  }, [metricRows])

  const { survivalChartData, p50Day, p90Day } = useMemo(() => {
    const chartData = (data?.survival_distribution || []).map((p) => ({ day: p.day, percent: p.cumulative_percent }))
    return {
      survivalChartData: chartData,
      p50Day: chartData.find((p) => p.percent >= 50)?.day ?? null,
      p90Day: chartData.find((p) => p.percent >= 90)?.day ?? null,
    }
  }, [data?.survival_distribution])

  const slowestChartData = useMemo(
    () =>
      (data?.slowest_prs || []).map((p) => ({
        name: `#${p.pr_number} ${p.title.length > 28 ? p.title.slice(0, 28) + '…' : p.title}`,
        hours: p.hours,
      })),
    [data?.slowest_prs],
  )

  if (isLoading) return <LoadingState />
  if (!data) return <div className="pr-state-center"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" /></div>

  const metricsBacklogTone = backlogTone(data.backlog_index)
  const metricsMergeTone = data.merge_rate >= 0.6 ? 'success' : 'warning'

  const survivalCard = survivalChartData.length > 0 ? (
    <Card variant="borderless" title="存活分布（累计合并率）" className="pr-metrics-chart-card">
      <div className="ws-chart-stage">
        <ResponsiveContainer width="100%" height={280}>
          <AreaChart data={survivalChartData} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="survivalGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={palette.brand} stopOpacity={0.38} />
                <stop offset="100%" stopColor={palette.brand} stopOpacity={0.03} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} vertical={false} />
            <XAxis dataKey="day" tickFormatter={(d) => `${d}d`} tick={{ fontSize: 12, fill: palette.textTertiary }} axisLine={{ stroke: palette.axis }} tickLine={false} />
            <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} tick={{ fontSize: 12, fill: palette.textTertiary }} axisLine={false} tickLine={false} />
            <RechartsTooltip formatter={(v) => `${Math.round(Number(v))}%`} labelFormatter={(d) => `${d} 天内`} contentStyle={tooltipStyle} />
            <Area type="monotone" dataKey="percent" stroke={palette.brand} strokeWidth={2} fill="url(#survivalGrad)" name="累计合并率" isAnimationActive={false} />
            {p50Day !== null && <ReferenceLine x={p50Day} stroke={palette.success} strokeDasharray="4 4" label={{ value: `P50 ${p50Day}d`, position: 'top', fill: palette.success, fontSize: 11 }} />}
            {p90Day !== null && <ReferenceLine x={p90Day} stroke={palette.warning} strokeDasharray="4 4" label={{ value: `P90 ${p90Day}d`, position: 'top', fill: palette.warning, fontSize: 11 }} />}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </Card>
  ) : null

  const slowestCard = slowestChartData.length > 0 ? (
    <Card variant="borderless" title="最慢合并 PR Top 10（created → merged）" className="pr-metrics-chart-card">
      <div className="ws-chart-stage">
        <ResponsiveContainer width="100%" height={Math.max(260, slowestChartData.length * 34)}>
          <BarChart data={slowestChartData} layout="vertical" margin={{ top: 8, right: 24, left: 8, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} horizontal={false} />
            <XAxis type="number" tickFormatter={(v) => formatHours(Number(v))} tick={{ fontSize: 12, fill: palette.textTertiary }} axisLine={{ stroke: palette.axis }} tickLine={false} />
            <YAxis type="category" dataKey="name" width={200} tick={{ fontSize: 11, fill: palette.textSecondary }} axisLine={false} tickLine={false} />
            <RechartsTooltip formatter={(v) => formatHours(Number(v))} contentStyle={tooltipStyle} cursor={{ fill: palette.brandSoft }} />
            <Bar dataKey="hours" name="合并耗时" radius={[0, 4, 4, 0]} maxBarSize={22} isAnimationActive={false}>
              {slowestChartData.map((entry, i) => (
                <Cell key={i} fill={entry.hours >= 72 ? palette.danger : entry.hours >= 24 ? palette.warning : palette.success} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  ) : null

  return (
    <div className="ws-stack">
      <div className="ws-kpi-band ws-kpi-band--cols-3" role="region" aria-label="核心效能指标">
        <button
          type="button"
          className={`ws-kpi-item ws-kpi-item--interactive ws-kpi-item--${metricsMergeTone}`}
          onClick={() => onDrillDown({ state: 'merged' })}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <MetricTitle title="合并率" definitionKey="merge_rate" />
          </span>
          <span className="ws-kpi-value">{(data.merge_rate * 100).toFixed(1)}%</span>
        </button>

        <button
          type="button"
          className={`ws-kpi-item ws-kpi-item--interactive ws-kpi-item--${metricsBacklogTone}`}
          onClick={() => onDrillDown({ state: 'open' })}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <MetricTitle title="积压指数" definitionKey="backlog_index" />
          </span>
          <span className="ws-kpi-value">{data.backlog_index.toFixed(1)} 天</span>
        </button>

        <button
          type="button"
          className="ws-kpi-item ws-kpi-item--interactive ws-kpi-item--brand"
          onClick={() => onDrillDown({ state: 'merged' })}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <MetricTitle title="已分析 PR 数" definitionKey="analyzed_pr_count" />
          </span>
          <span className="ws-kpi-value">{(data.total_cycle_hours?.count || 0).toLocaleString()}</span>
        </button>
      </div>

      <section className="ws-section-card" aria-label="百分位指标（小时）">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h4 className="ws-section-title">百分位耗时分布（0 ──●P50── P90）</h4>
          </div>
          <div className="ws-section-actions">
            <Segmented
              size="small"
              aria-label="百分位刻度模式"
              value={percentileScale}
              onChange={(val) => setPercentileScale(val as 'local' | 'global')}
              options={[
                { label: '各阶段独立量程', value: 'local' },
                { label: '全局同轴', value: 'global' },
              ]}
            />
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>近 {period} 天</Tag>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="ws-bento-7-5 ws-bento-align-start">
            <div className="pr-percentile-whiskers" role="list" aria-label="各阶段耗时百分位须线">
              {metricRows.map((row) => {
                const m = row.metric
                const p50 = m?.p50 ?? null
                const p90 = m?.p90 ?? null
                const avg = m?.avg ?? null
                const count = m?.count ?? 0
                const hasData = p50 !== null || p90 !== null
                const hi = Math.max(p90 ?? 0, p50 ?? 0)
                const localMax = Math.max(hi, avg ?? 0, 0.1)
                const domainMax = percentileScale === 'global' ? globalPercentileMax : localMax
                const tone = row.key === 'ci_duration_hours'
                  ? 'success'
                  : hi >= 72
                    ? 'warning'
                    : 'brand'
                return (
                  <div key={row.key} className="pr-percentile-row" role="listitem">
                    <div className="pr-percentile-row__head">
                      <span className="pr-percentile-row__name">
                        {row.label}
                        <span className="pr-percentile-row__count">n={count.toLocaleString()}</span>
                      </span>
                      <span className="pr-percentile-row__nums">
                        <span>P50 <strong>{formatHours(p50)}</strong></span>
                        <span>均值 <strong>{formatHours(avg)}</strong></span>
                        <span>P90 <strong>{formatHours(p90)}</strong></span>
                      </span>
                    </div>
                    {hasData ? (
                      <div className="pr-percentile-row__track">
                        <RangeWhisker
                          min={0}
                          mid={p50 ?? 0}
                          max={hi}
                          domainMin={0}
                          domainMax={domainMax}
                          format={(v) => formatHours(v)}
                          tone={tone}
                          width={320}
                          showLabels={false}
                          ariaLabel={`${METRIC_SHORT_NAMES[row.key] || row.key}：P50 ${formatHours(p50)}，均值 ${formatHours(avg)}，P90 ${formatHours(p90)}`}
                        />
                        <span className="pr-percentile-row__scale">
                          量程 0 – {formatHours(domainMax)}
                        </span>
                      </div>
                    ) : (
                      <div className="pr-percentile-row__empty">暂无样本</div>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="ws-table-scroll" tabIndex={0}>
              <Table
                dataSource={metricRows}
                rowKey="key"
                pagination={false}
                size="small"
                columns={PERCENTILE_TABLE_COLUMNS}
              />
            </div>
          </div>
        </div>
      </section>

      {survivalCard && slowestCard ? (
        <div className="ws-bento-2col">
          {survivalCard}
          {slowestCard}
        </div>
      ) : (
        <>
          {survivalCard}
          {slowestCard}
        </>
      )}
    </div>
  )
})

const REVIEWER_COLUMNS = [
  {
    title: '评审人',
    key: 'username',
    width: 180,
    render: (_: unknown, record: PRPipelineContributor) => renderAvatar(record.username, record.avatar_url, record.avatar_base64),
  },
  {
    title: '公司',
    key: 'company',
    width: 80,
    render: (_: unknown, record: PRPipelineContributor) => {
      if (!record.company) return <Text type="secondary">—</Text>
      return <Tag color="blue">{record.company}</Tag>
    },
  },
  {
    title: <MetricTitle title="Review 数量" definitionKey="review_count" />,
    dataIndex: 'review_count',
    key: 'review_count',
    width: 120,
    align: 'right' as const,
    className: 'pr-num',
    sorter: (a: PRPipelineContributor, b: PRPipelineContributor) => a.review_count - b.review_count,
  },
  {
    title: <MetricTitle title="平均首次响应" definitionKey="avg_first_response_contrib" />,
    dataIndex: 'avg_first_response_hours',
    key: 'avg_first_response_hours',
    width: 150,
    align: 'right' as const,
    className: 'pr-num',
    render: (hours: number | null) => formatHours(hours),
    sorter: (a: PRPipelineContributor, b: PRPipelineContributor) => (a.avg_first_response_hours || 0) - (b.avg_first_response_hours || 0),
  },
]

const COMPANY_FILTER_OPTIONS = [
  { value: '华为', label: '华为' },
  { value: 'none', label: '未标注' },
]

const ContributorsTab = memo(function ContributorsTab({ period, onDrillDown }: PeriodTabProps) {
  const [authorCompany, setAuthorCompany] = useState<string | undefined>(undefined)
  const [reviewerCompany, setReviewerCompany] = useState<string | undefined>(undefined)
  const [authorPage, setAuthorPage] = useState(1)
  const [reviewerPage, setReviewerPage] = useState(1)
  const [prevPeriod, setPrevPeriod] = useState(period)
  if (prevPeriod !== period) {
    setPrevPeriod(period)
    if (authorPage !== 1) setAuthorPage(1)
    if (reviewerPage !== 1) setReviewerPage(1)
  }
  const pageSize = 20

  const { data: authorResponse, isFetching: authorFetching } = hooks.usePRPipelineContributors(
    period, 'author', (authorPage - 1) * pageSize, pageSize, authorCompany,
  )
  const { data: reviewerResponse, isFetching: reviewerFetching } = hooks.usePRPipelineContributors(
    period, 'reviewer', (reviewerPage - 1) * pageSize, pageSize, reviewerCompany,
  )

  const authorData = useDeferredValue(authorResponse)
  const reviewerData = useDeferredValue(reviewerResponse)
  const authors = authorData?.items || []
  const authorTotal = authorData?.total || 0
  const reviewers = reviewerData?.items || []
  const reviewerTotal = reviewerData?.total || 0

  const authorColumns = useMemo(
    () => [
      {
        title: '作者',
        key: 'username',
        width: 260,
        render: (_: unknown, record: PRPipelineContributor) => renderAvatar(record.username, record.avatar_url, record.avatar_base64, record.primary_email),
      },
      {
        title: '公司',
        key: 'company',
        width: 80,
        render: (_: unknown, record: PRPipelineContributor) => {
          if (!record.company) return <Text type="secondary">—</Text>
          return <Tag color="blue">{record.company}</Tag>
        },
      },
      {
        title: <MetricTitle title="PR 数量" definitionKey="pr_count" />,
        dataIndex: 'pr_count',
        key: 'pr_count',
        width: 100,
        align: 'right' as const,
        className: 'pr-num',
        sorter: (a: PRPipelineContributor, b: PRPipelineContributor) => a.pr_count - b.pr_count,
        render: (val: number, record: PRPipelineContributor) => (
          <a onClick={() => onDrillDown({ author: record.username })}>{val}</a>
        ),
      },
      {
        title: <MetricTitle title="已合并" definitionKey="merged_count_contrib" />,
        dataIndex: 'merged_count',
        key: 'merged_count',
        width: 100,
        align: 'right' as const,
        className: 'pr-num',
        sorter: (a: PRPipelineContributor, b: PRPipelineContributor) => a.merged_count - b.merged_count,
        render: (val: number, record: PRPipelineContributor) => (
          <a onClick={() => onDrillDown({ author: record.username, state: 'merged' })}>{val}</a>
        ),
      },
      {
        title: <MetricTitle title="新增行数" definitionKey="lines_added" />,
        dataIndex: 'lines_added',
        key: 'lines_added',
        width: 120,
        align: 'right' as const,
        className: 'pr-num',
        sorter: (a: PRPipelineContributor, b: PRPipelineContributor) => a.lines_added - b.lines_added,
      },
      {
        title: <MetricTitle title="删除行数" definitionKey="lines_removed" />,
        dataIndex: 'lines_removed',
        key: 'lines_removed',
        width: 120,
        align: 'right' as const,
        className: 'pr-num',
        sorter: (a: PRPipelineContributor, b: PRPipelineContributor) => a.lines_removed - b.lines_removed,
      },
    ],
    [onDrillDown],
  )

  return (
    <div className="ws-bento-7-5 ws-bento-align-start pr-contributors-grid">
      <Card
        variant="borderless"
        title="作者"
        extra={
          <Select
            placeholder="公司筛选"
            allowClear
            size="small"
            style={{ width: 130 }}
            value={authorCompany}
            onChange={(val) => { setAuthorCompany(val); setAuthorPage(1); }}
            options={COMPANY_FILTER_OPTIONS}
          />
        }
      >
        <div className="ws-table-scroll" tabIndex={0}>
          <Table
            columns={authorColumns}
            dataSource={authors}
            loading={authorFetching || authorData !== authorResponse}
            tableLayout="fixed"
            scroll={authors.length > 0 ? { x: 780 } : undefined}
            rowKey="username"
            pagination={{
              current: authorPage,
              pageSize,
              total: authorTotal,
              onChange: (p) => setAuthorPage(p),
              showSizeChanger: false,
            }}
          />
        </div>
      </Card>

      <Card
        variant="borderless"
        title="评审人"
        extra={
          <Select
            placeholder="公司筛选"
            allowClear
            size="small"
            style={{ width: 130 }}
            value={reviewerCompany}
            onChange={(val) => { setReviewerCompany(val); setReviewerPage(1); }}
            options={COMPANY_FILTER_OPTIONS}
          />
        }
      >
        <div className="ws-table-scroll" tabIndex={0}>
          <Table
            columns={REVIEWER_COLUMNS}
            dataSource={reviewers}
            loading={reviewerFetching || reviewerData !== reviewerResponse}
            tableLayout="fixed"
            scroll={reviewers.length > 0 ? { x: 530 } : undefined}
            rowKey="username"
            pagination={{
              current: reviewerPage,
              pageSize,
              total: reviewerTotal,
              onChange: (p) => setReviewerPage(p),
              showSizeChanger: false,
            }}
          />
        </div>
      </Card>
    </div>
  )
})

const SyncButton = memo(function SyncButton({ daysBack }: { daysBack: number }) {
  const canSync = usePermissions()('pr.sync')
  const syncMutation = hooks.usePRPipelineSync()
  const { data: syncStatus } = hooks.usePRPipelineSyncStatus()
  const isSyncing = syncStatus?.running || syncMutation.isPending

  const handleSync = () => {
    if (!canSync) return
    if (isSyncing) {
      message.warning('同步正在进行中，请稍候')
      return
    }
    syncMutation.mutate(daysBack, {
      onSuccess: (data) => {
        if (data?.running) {
          message.warning('同步正在进行中，请稍候')
        } else {
          message.success(data?.message || '同步已开始')
        }
      },
      onError: (error) => {
        message.error(responseErrorText(error) || '同步失败')
      },
    })
  }

  if (!canSync) return null
  return (
    <Button
      type="primary"
      icon={isSyncing ? <LoadingRing /> : <SyncOutlined />}
      aria-busy={isSyncing}
      disabled={isSyncing}
      onClick={handleSync}
      style={{
        minWidth: 116,
        height: 36,
        paddingInline: 16,
        fontWeight: 600,
        boxShadow: 'var(--action-shadow)',
      }}
    >
      {isSyncing ? '同步中…' : '同步数据'}
    </Button>
  )
})

const PRPipelineBoard = () => {
  const [activeTab, setActiveTab] = useState('overview')
  const [overviewPeriod, setOverviewPeriod] = useState(30)
  const [metricsPeriod, setMetricsPeriod] = useState(30)
  const [contributorsPeriod, setContributorsPeriod] = useState(30)
  const [kanbanState, setKanbanState] = useState<string>('open')
  const [kanbanIncludeDraft, setKanbanIncludeDraft] = useState<boolean>(false)
  const [listFilters, setListFilters] = useState<DrillDownFilters>({})
  const [listPage, setListPage] = useState(1)
  const [listPageSize, setListPageSize] = useState(20)

  const handleFiltersChange = useCallback((filters: DrillDownFilters) => {
    setListFilters(filters)
    setListPage(1)
  }, [])
  const handlePageChange = useCallback((page: number, size: number) => {
    setListPage(page)
    setListPageSize(size)
  }, [])
  const handleDrillDown = useCallback((filters: DrillDownFilters) => {
    handleFiltersChange(filters)
    setActiveTab('list')
  }, [handleFiltersChange])

  // Render only the active tab cleanly so inactive heavy panels (180-card kanban,
  // tables, 3 Recharts views) are not kept mounted simultaneously.
  const tabItems = useMemo(() => [
    {
      key: 'overview',
      label: (
          <Space>
            <DashboardOutlined />
            <span>概览</span>
          </Space>
      ),
      children: activeTab === 'overview'
        ? <OverviewTab period={overviewPeriod} onDrillDown={handleDrillDown} onSwitchTab={setActiveTab} />
        : null,
    },
    {
      key: 'kanban',
      label: (
          <Space>
            <AppstoreOutlined />
            <span>看板</span>
          </Space>
      ),
      children: activeTab === 'kanban'
        ? (
          <KanbanTab
            kanbanState={kanbanState}
            onKanbanStateChange={setKanbanState}
            includeDraft={kanbanIncludeDraft}
            onIncludeDraftChange={setKanbanIncludeDraft}
            onDrillDown={handleDrillDown}
          />
        )
        : null,
    },
    {
      key: 'list',
      label: (
          <Space>
            <UnorderedListOutlined />
            <span>列表</span>
          </Space>
      ),
      children: activeTab === 'list'
        ? (
          <ListTab
            filters={listFilters}
            onFiltersChange={handleFiltersChange}
            page={listPage}
            pageSize={listPageSize}
            onPageChange={handlePageChange}
          />
        )
        : null,
    },
    {
      key: 'metrics',
      label: (
          <Space>
            <BarChartOutlined />
            <span>指标</span>
          </Space>
      ),
      children: activeTab === 'metrics'
        ? <MetricsTab period={metricsPeriod} onDrillDown={handleDrillDown} />
        : null,
    },
    {
      key: 'contributors',
      label: (
          <Space>
            <TeamOutlined />
            <span>贡献者</span>
          </Space>
      ),
      children: activeTab === 'contributors'
        ? <ContributorsTab period={contributorsPeriod} onDrillDown={handleDrillDown} />
        : null,
    },
  ], [activeTab, overviewPeriod, metricsPeriod, contributorsPeriod, kanbanState, kanbanIncludeDraft,
    listFilters, listPage, listPageSize, handleDrillDown, handleFiltersChange, handlePageChange])

  const periods = {
    overview: [overviewPeriod, setOverviewPeriod],
    metrics: [metricsPeriod, setMetricsPeriod],
    contributors: [contributorsPeriod, setContributorsPeriod],
  } as const
  const period = periods[activeTab as keyof typeof periods]
  const viewportClass = activeTab === 'list'
    ? ' pr-board--viewport pr-board--list'
    : activeTab === 'contributors'
      ? ' pr-board--viewport pr-board--contributors'
      : ''

  return (
    <div className={`pr-board ws-container-scope ws-stack${viewportClass}`}>
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        className="workspace-tabs pr-view-switch"
        tabBarExtraContent={(
          <div className="pr-tools">
            {period && <Select<number> aria-label="统计周期" value={period[0]} onChange={period[1]} options={PERIOD_OPTIONS} />}
            <SyncButton daysBack={Math.max(overviewPeriod, metricsPeriod, contributorsPeriod)} />
          </div>
        )}
        items={tabItems}
      />
    </div>
  )
}

export default PRPipelineBoard
