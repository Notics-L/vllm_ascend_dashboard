import ContributorReportShareDialog from '../components/ContributorReportShareDialog'
import { usePermissions } from '../hooks/usePermissions'
import { isAxiosError } from 'axios'
import { responseErrorText } from '../utils/requestError'
import {memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState} from 'react'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import * as echarts from 'echarts'
import {useNavigate, useParams} from 'react-router-dom'
import './ContributorBoard.css'

/** 保存当前 tab/repo 到 sessionStorage 以便详情页返回时恢复，然后导航到详情页 */
function navigateToDetail(navigate: ReturnType<typeof useNavigate>, login: string, tab: string, repo: string | undefined) {
  try {
    sessionStorage.setItem('cb_last_tab', tab)
    if (repo) sessionStorage.setItem('cb_last_repo', repo)
  } catch { /* ignore */ }
  navigate(`/contributor-board/detail/${login}`)
}
import {
  Alert,
  App,
  Avatar,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popover,
  Radio,
  Result,
  Row,
  Select,
  Slider,
  Space,
  Statistic,
  Switch,
  Table,
  Tabs,
  Tag,
  Timeline,
  Typography,
} from 'antd'
import {
  CalendarOutlined,
  ClockCircleOutlined,
  CloudUploadOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ColumnHeightOutlined,
  DeleteOutlined,
  HeartOutlined,
  TeamOutlined,
  EyeOutlined,
  FilePdfOutlined,
  DownloadOutlined,
  FlagOutlined,
  GithubOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  RocketOutlined,
  SearchOutlined,
  SettingOutlined,
  ShareAltOutlined,
  SortAscendingOutlined,
  StarOutlined,
  StopOutlined,
  ToolOutlined,
  TrophyOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import dayjs from 'dayjs'
import { formatTimezone, fromTimezoneNow } from '@/utils/timezone'
import {
  type ContributorDetail,
  ExtendedTrend,
  getExtendedTrend,
  getContributorDetail,
  getContributorDistribution,
  getContributorHeatmap,
  getContributorPolicy,
  getContributorTimeline,
  type ContributorHeatmap as HeatmapType,
  type ContributorDistribution as DistributionType,
  type ContributorTimeline as TimelineType,
  getQuadrantData,
  getRanking,
  getReposList,
  getRoleStats,
  PolicyResult,
  type QuadrantData,
  type RankingItem,
  type RoleStats,
  getContributorBoardSettings,
  type ContributorBoardSettings as SettingsType,
  recalculateScores,
  getActiveScoringVersion,
  listScoringVersions,
  listScoreSnapshots,
  listScoreAuditLogs,
  createScoringVersion,
  rollbackScoringVersion,
  compareScoringVersions,
  calculateAutoWeights,
  aiAnalyzeWeights,
  exportPdfByVersion,
  generateAIReport,
  listAIReports,
  getAIReportDetail,
  exportAIReportPdf,
  exportComprehensivePdf,
  generateScoreSnapshot,
  type AIReportListItem,
  type AIReportDetail as AIReportDetailType,
  type AIAnalysisDimension,
  type AITopContributor,
  type ScoringVersion,
  type VersionCompareResult,
  type ScoreSnapshot,
  type ScoreUpdateAudit,
  WEIGHT_DIMENSIONS,
  WEIGHT_LABELS,
  METHOD_CONFIG,
  normalizeWeights,
  type AutoWeightsResult,
  getSyncSchedule,
  updateSyncSchedule,
  type ContributorSyncScheduleConfig,
  syncContributors,
  type SyncRecord,
  type SyncSummary,
  getSyncStatus,
  getSyncHistory,
  getSyncSummary,
  cancelSync,
  clearSyncData,
  triggerDailyBackfill,
} from '../services/contributorBoard'
import { getLLMProviders, type LLMProvider } from '../services/dailySummary'
import MarkdownRenderer from '../components/MarkdownRenderer'
import { BulletTrack, SegmentedRatioBar, type BulletTone } from '../components/charts/primitives'
import { useChartPalette, type ChartPalette } from '../utils/chartPalette'

const { Text, Paragraph } = Typography

const EMPTY_CELL = <span className="cb-empty-cell">—</span>

function ConfidenceBullet({
  ratio,
  width = 128,
  tone = 'auto',
  ariaLabel = '置信度',
}: {
  ratio: number
  width?: number
  tone?: BulletTone
  ariaLabel?: string
}) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)))
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width, maxWidth: '100%' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <BulletTrack
          value={pct}
          max={100}
          ticks={[60, 80]}
          tone={tone}
          height={6}
          ariaLabel={`${ariaLabel} ${pct}%`}
        />
      </div>
      <span
        className="cb-tabular"
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: 'var(--text-primary)',
          minWidth: 34,
          textAlign: 'right',
        }}
      >
        {pct}%
      </span>
    </div>
  )
}

function syncStatusBulletTone(status: string): BulletTone {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'partial' || status === 'cancelling') return 'warning'
  if (status === 'cancelled') return 'info'
  return 'brand'
}

const ECHARTS_TOOLTIP_EXTRA_CSS = 'border-radius: 8px; box-shadow: var(--shadow-md);'

const EMPTY_LOGIN_SET = new Set<string>()

const inFlightCbRequests = new Map<string, Promise<unknown>>()

function dedupCbFetch<T>(key: string, fetcher: () => Promise<T>, force = false): Promise<T> {
  if (!force) {
    const existing = inFlightCbRequests.get(key)
    if (existing) return existing as Promise<T>
  }
  const promise = fetcher().finally(() => {
    if (inFlightCbRequests.get(key) === promise) {
      inFlightCbRequests.delete(key)
    }
  })
  inFlightCbRequests.set(key, promise)
  return promise
}

function useEChartsInstance(
  containerRef: RefObject<HTMLDivElement | null>,
  onInit?: (inst: echarts.ECharts) => void,
) {
  const instRef = useRef<echarts.ECharts | null>(null)
  const onInitRef = useRef(onInit)
  onInitRef.current = onInit

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const inst = echarts.init(el)
    instRef.current = inst
    onInitRef.current?.(inst)

    let rafId = 0
    const safeResize = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = 0
        if (!inst.isDisposed() && el.clientWidth > 0 && el.clientHeight > 0) {
          inst.resize()
        }
      })
    }

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(safeResize)
      : null
    observer?.observe(el)
    window.addEventListener('resize', safeResize)

    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      observer?.disconnect()
      window.removeEventListener('resize', safeResize)
      inst.dispose()
      instRef.current = null
    }
  }, [containerRef])

  return instRef
}

const LEGACY_WEIGHT_LABELS: Record<string, string> = {
  bugfix_weight: '缺陷修复',
  feature_weight: '功能开发',
  review_weight: '代码评审',
  approval_weight: '审批',
  code_review_weight: '代码检视',
  merged_pr_weight: 'PR 合并',
  core_module_weight: '核心模块',
  revert_rate_weight: '回滚率',
  files_changed_weight: '文件变更',
  active_duration_weight: '活跃时长',
  code_line_weight: '代码行数',
}

/* ------------------------------------------------------------------ */
/*                             颜色映射                                 */
/* ------------------------------------------------------------------ */

const roleLabels: Record<string, string> = {
  developer: '开发者',
  reviewer: '检视者',
  maintainer: 'Maintainer',
}

const roleColors: Record<string, string> = {
  developer: 'blue',
  reviewer: 'purple',
  maintainer: 'orange',
}

const quadrantLabels: Record<string, string> = {
  INCENTIVE: '核心区',
  IMPROVE: '成长区',
  ENCOURAGE: '参与区',
  REPLACE: '观察区',
}

const distributionLabels: Record<string, string> = {
  INCENTIVE: '高贡献高协作',
  IMPROVE: '高贡献低协作',
  ENCOURAGE: '低贡献高协作',
  REPLACE: '低贡献低协作',
}

const quadrantCssColors: Record<string, string> = {
  INCENTIVE: 'var(--status-success)',
  IMPROVE: 'var(--status-warning)',
  ENCOURAGE: 'var(--brand-text, var(--brand-700))',
  REPLACE: 'var(--status-danger)',
}

const quadrantTagColors: Record<string, string> = {
  INCENTIVE: 'success',
  IMPROVE: 'warning',
  ENCOURAGE: 'processing',
  REPLACE: 'error',
}

const getQuadrantChartColors = (p: ChartPalette): Record<string, string> => ({
  INCENTIVE: p.success,
  IMPROVE: p.warning,
  ENCOURAGE: p.brand,
  REPLACE: p.danger,
})

const tabularCell = () => ({ style: { fontVariantNumeric: 'tabular-nums' } })

const classificationLabels: Record<string, string> = {
  BugFix: 'Bug 修复',
  Feature: '新功能',
  Performance: '性能优化',
  Revert: '回滚',
  CI: 'CI/CD',
  Doc: '文档',
  Test: '测试',
  Refactor: '重构',
  Misc: '其他',
}

const classificationColors: Record<string, string> = {
  BugFix: 'red',
  Feature: 'green',
  Performance: 'blue',
  Revert: 'volcano',
  CI: 'orange',
  Doc: 'cyan',
  Test: 'purple',
  Refactor: 'magenta',
  Misc: 'default',
}

/* ------------------------------------------------------------------ */
/*                          四象限散点图 Tab                            */
/* ------------------------------------------------------------------ */

type ScatterDataPoint = {
  x: number
  y: number
  z: number
  login: string
  quadrant: string
}

const baseAxisOptions = [
  { label: '检视参与率', value: 'review_ratio' },
  { label: '出错评分', value: 'error_score' },
  { label: '检视次数', value: 'review_count' },
  { label: 'PR 合并数', value: 'merged_pr_count' },
  { label: '代码行数', value: 'code_additions' },
]

const axisLabels: Record<string, string> = {
  review_ratio: '检视参与率',
  review_rate: '检视参与率',
  error_score: '出错评分',
  review_count: '检视次数',
  merged_pr_count: 'PR 合并数',
  code_additions: '代码行数',
  low_activity_score: '低活跃度分',
}

type ViewMode = 'single' | 'quad'

type AxisMetricKind = 'ratio' | 'percent100' | 'score100' | 'count' | 'numeric'

interface AxisBounds {
  min: number
  max: number
  interval?: number
  clampedHighCount: number
  clampedLowCount: number
  formatTick: (val: number) => string
  formatValue: (val: number) => string
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))
  return sorted[idx]
}

function niceStep(range: number, targetIntervals = 5): number {
  if (range <= 0 || !Number.isFinite(range)) return 1
  const rough = range / targetIntervals
  const mag = 10 ** Math.floor(Math.log10(rough))
  const norm = rough / mag
  let mult = 10
  if (norm <= 1) mult = 1
  else if (norm <= 2) mult = 2
  else if (norm <= 2.5) mult = 2.5
  else if (norm <= 5) mult = 5
  return Number((mult * mag).toPrecision(6))
}

function inferAxisKind(metricKey: string | undefined, rawMin: number, rawMax: number, explicit?: AxisMetricKind): AxisMetricKind {
  if (explicit) return explicit
  const key = (metricKey ?? '').toLowerCase()
  if (key.includes('rate') || key.includes('ratio')) {
    if (rawMin >= 0 && rawMax <= 1.0001) return 'ratio'
    if (rawMin >= 0 && rawMax <= 100.0001) return 'percent100'
    return 'numeric'
  }
  if (key === 'contribution_score' || key === 'low_activity_score') {
    return rawMin >= 0 && rawMax <= 100.0001 ? 'score100' : 'numeric'
  }
  if (key === 'review_count' || key === 'merged_pr_count' || key === 'code_additions') {
    return 'count'
  }
  return 'numeric'
}

function makeAxisFormatters(kind: AxisMetricKind, maxVal: number): {
  formatTick: (val: number) => string
  formatValue: (val: number) => string
} {
  if (kind === 'ratio') {
    const decimals = maxVal < 0.1 ? 1 : 0
    return {
      formatTick: (v: number) => `${(v * 100).toFixed(decimals)}%`,
      formatValue: (v: number) => `${(v * 100).toFixed(1)}%`,
    }
  }
  if (kind === 'percent100') {
    return {
      formatTick: (v: number) => `${Number(v.toFixed(1))}%`,
      formatValue: (v: number) => `${v.toFixed(1)}%`,
    }
  }
  if (kind === 'count') {
    return {
      formatTick: (v: number) => (Math.abs(v) >= 10000 ? `${Number((v / 1000).toFixed(1))}k` : `${Math.round(v)}`),
      formatValue: (v: number) => Math.round(v).toLocaleString(),
    }
  }
  return {
    formatTick: (v: number) => (Math.abs(v) >= 10000 ? `${Number((v / 1000).toFixed(1))}k` : `${Number(v.toFixed(2))}`),
    formatValue: (v: number) => v.toFixed(1),
  }
}

/**
 * Fit an axis domain to the active metric's real data range with a P99 outlier guard,
 * ~9% headroom, clean nice ticks, and percentage/ratio bounds ([0, 1] or [0, 100]).
 */
function computeAxisBounds(
  values: number[],
  opts?: { metricKey?: string; kind?: AxisMetricKind; anchorZero?: boolean },
): AxisBounds {
  const finite = values.filter(Number.isFinite)
  const anchorZero = opts?.anchorZero ?? true
  if (finite.length === 0) {
    const kind = inferAxisKind(opts?.metricKey, 0, 1, opts?.kind)
    const fallbackMax = kind === 'ratio' ? 1 : kind === 'percent100' || kind === 'score100' ? 100 : 10
    const { formatTick, formatValue } = makeAxisFormatters(kind, fallbackMax)
    return { min: 0, max: fallbackMax, interval: fallbackMax / 5, clampedHighCount: 0, clampedLowCount: 0, formatTick, formatValue }
  }

  const sorted = [...finite].sort((a, b) => a - b)
  const rawMin = sorted[0]
  const rawMax = sorted[sorted.length - 1]
  const kind = inferAxisKind(opts?.metricKey, rawMin, rawMax, opts?.kind)

  const cap = kind === 'ratio' ? 1 : (kind === 'percent100' || kind === 'score100') ? 100 : undefined
  const floor = rawMin >= 0 ? 0 : undefined

  const p99 = percentileSorted(sorted, 0.99)
  const useHighGuard = sorted.length >= 20 && p99 > 0 && rawMax > p99 * 1.5
  const effectiveMax = useHighGuard ? p99 : rawMax

  const p01 = percentileSorted(sorted, 0.01)
  const useLowGuard = sorted.length >= 20 && rawMin < 0 && p01 < 0 && rawMin < p01 * 1.5
  const effectiveMin = useLowGuard ? p01 : rawMin

  let baseMin = effectiveMin
  if (floor === 0) {
    baseMin = anchorZero || effectiveMin < effectiveMax * 0.25 ? 0 : effectiveMin
  }

  if (effectiveMax <= baseMin) {
    if (effectiveMax === 0) {
      const zeroMax = kind === 'ratio' ? 1 : kind === 'percent100' || kind === 'score100' ? 100 : 10
      const { formatTick, formatValue } = makeAxisFormatters(kind, zeroMax)
      return { min: 0, max: zeroMax, interval: zeroMax / 5, clampedHighCount: 0, clampedLowCount: 0, formatTick, formatValue }
    }
    const singlePad = Math.abs(effectiveMax) * 0.2
    const min = floor === 0 ? 0 : Number((effectiveMax - singlePad).toPrecision(6))
    const targetMax = cap != null ? Math.min(cap, effectiveMax + singlePad) : effectiveMax + singlePad
    let step = niceStep(targetMax - min, 4)
    if (kind === 'count' && targetMax >= 4 && step < 1) step = 1
    let max = Number((Math.ceil(targetMax / step) * step).toPrecision(6))
    if (cap != null && max > cap) max = cap
    const { formatTick, formatValue } = makeAxisFormatters(kind, max)
    return { min, max, interval: undefined, clampedHighCount: 0, clampedLowCount: 0, formatTick, formatValue }
  }

  const span = effectiveMax - baseMin
  const headroom = span * 0.09
  let paddedMax = effectiveMax + headroom
  if (cap != null && effectiveMax <= cap) {
    paddedMax = Math.min(cap, paddedMax)
  }
  let paddedMin = baseMin > 0 ? Math.max(0, baseMin - span * 0.08) : (baseMin < 0 ? baseMin - headroom : 0)
  if (floor === 0 && paddedMin < paddedMax * 0.12) {
    paddedMin = 0
  }

  let step = niceStep(paddedMax - paddedMin, 5)
  if (kind === 'count' && paddedMax >= 4 && step < 1) step = 1

  let niceMin = paddedMin === 0 ? 0 : Number((Math.floor(paddedMin / step) * step).toPrecision(6))
  if (floor != null) niceMin = Math.max(floor, niceMin)

  let niceMax = Number((Math.ceil(paddedMax / step) * step).toPrecision(6))
  if (cap != null && effectiveMax <= cap && niceMax > cap) {
    niceMax = cap
    step = niceStep(niceMax - niceMin, 5)
    if (kind === 'count' && niceMax >= 4 && step < 1) step = 1
    if (niceMin > 0) {
      niceMin = Math.max(floor ?? -Infinity, Number((Math.floor(niceMin / step) * step).toPrecision(6)))
    }
  }

  const ratio = (niceMax - niceMin) / step
  const exactInterval = Math.abs(ratio - Math.round(ratio)) < 1e-6 && Math.round(ratio) <= 6 ? step : undefined

  const clampedHighCount = finite.filter(v => v > niceMax).length
  const clampedLowCount = finite.filter(v => v < niceMin).length
  const { formatTick, formatValue } = makeAxisFormatters(kind, niceMax)

  return {
    min: niceMin,
    max: niceMax,
    interval: exactInterval,
    clampedHighCount,
    clampedLowCount,
    formatTick,
    formatValue,
  }
}

/* ------------------------------------------------------------------ */
/*  独立 ECharts 散点图组件 — 各自管理实例生命周期                      */
/* ------------------------------------------------------------------ */

const quadOrder = ['INCENTIVE', 'ENCOURAGE', 'IMPROVE', 'REPLACE']

interface ScatterOptionResult {
  option: echarts.EChartsOption | null
  clampedCount: number
}

function isScatterDatum(data: unknown): data is {
  value: number[]
  rawX: number
  rawY: number
  clamped: boolean
  login: string
  quadrant: string
} {
  return typeof data === 'object' && data !== null
    && 'value' in data && Array.isArray(data.value) && data.value.length >= 3
    && data.value.every((value) => typeof value === 'number')
    && 'rawX' in data && typeof data.rawX === 'number'
    && 'rawY' in data && typeof data.rawY === 'number'
    && 'clamped' in data && typeof data.clamped === 'boolean'
    && 'login' in data && typeof data.login === 'string'
    && 'quadrant' in data && typeof data.quadrant === 'string'
}

function buildScatterOption(
  data: ScatterDataPoint[],
  yLabel: string,
  yMetricKey: string,
  highlightedLogins: Set<string>,
  palette: ChartPalette,
  options?: {
    quadFilter?: string
    disabledQuads?: Set<string>
    showXAxisName?: boolean
    quadX?: number
    quadY?: number
  },
): ScatterOptionResult {
  const quadFilter = options?.quadFilter
  const disabledQuads = options?.disabledQuads
  const showXAxisName = options?.showXAxisName ?? !quadFilter
  const quadX = options?.quadX
  const quadY = options?.quadY
  const qColors = getQuadrantChartColors(palette)

  let filtered = quadFilter ? data.filter(pt => pt.quadrant === quadFilter) : data
  if (highlightedLogins.size > 0) {
    filtered = filtered.filter(pt => highlightedLogins.has(pt.login))
  } else if (disabledQuads && disabledQuads.size > 0 && !quadFilter) {
    filtered = filtered.filter(pt => !disabledQuads.has(pt.quadrant))
  }

  if (filtered.length === 0) {
    return { option: null, clampedCount: 0 }
  }

  const xBounds = computeAxisBounds(filtered.map(pt => pt.x), {
    metricKey: 'contribution_score',
    anchorZero: !quadFilter,
  })
  const yBounds = computeAxisBounds(filtered.map(pt => pt.y), {
    metricKey: yMetricKey,
    anchorZero: !quadFilter,
  })

  const maxSqrtZ = Math.sqrt(Math.max(1, ...filtered.map(pt => Math.max(0, pt.z))))
  const calcBubbleSize = (val: unknown): number => {
    const z = Array.isArray(val) ? Number(val[2] ?? 0) : 0
    const norm = Math.sqrt(Math.max(0, z)) / maxSqrtZ
    const minPx = highlightedLogins.size > 0 ? 9 : 6
    const maxPx = highlightedLogins.size > 0 ? 24 : 20
    return Math.round(minPx + norm * (maxPx - minPx))
  }

  let clampedPointCount = 0
  const series: echarts.SeriesOption[] = []
  const quadsToShow = quadFilter ? [quadFilter] : quadOrder

  for (const q of quadsToShow) {
    const qData = filtered.filter(pt => pt.quadrant === q)
    if (qData.length === 0 && quadFilter) continue

    series.push({
      type: 'scatter',
      name: distributionLabels[q],
      symbolSize: calcBubbleSize,
      data: qData.map((pt, idx) => {
        const plotX = Math.min(Math.max(pt.x, xBounds.min), xBounds.max)
        const plotY = Math.min(Math.max(pt.y, yBounds.min), yBounds.max)
        const clamped = plotX !== pt.x || plotY !== pt.y
        if (clamped) clampedPointCount += 1
        const isHighlighted = highlightedLogins.has(pt.login)
        return {
          value: [plotX, plotY, pt.z, idx],
          rawX: pt.x,
          rawY: pt.y,
          clamped,
          login: pt.login,
          quadrant: pt.quadrant,
          itemStyle: {
            color: qColors[q],
            opacity: highlightedLogins.size === 0 || isHighlighted ? 0.85 : 0.16,
            borderColor: clamped ? palette.text : palette.surface,
            borderWidth: clamped ? 1.5 : 1,
          },
        }
      }),
    })
  }

  if (!quadFilter) {
    const crosshairData: Array<
      | { xAxis: number; lineStyle: { type: 'dashed'; color: string; width: number }; label: { formatter: string; position: 'insideEndTop'; color: string; fontSize: number } }
      | { yAxis: number; lineStyle: { type: 'dashed'; color: string; width: number }; label: { formatter: string; position: 'insideEndTop'; color: string; fontSize: number } }
    > = []
    if (quadX != null && Number.isFinite(quadX) && quadX >= xBounds.min && quadX <= xBounds.max) {
      crosshairData.push({
        xAxis: quadX,
        lineStyle: { type: 'dashed', color: palette.axis, width: 1.5 },
        label: {
          formatter: `贡献分界 ${xBounds.formatValue(quadX)}`,
          position: 'insideEndTop',
          color: palette.textSecondary,
          fontSize: 11,
        },
      })
    }
    if (quadY != null && Number.isFinite(quadY) && quadY >= yBounds.min && quadY <= yBounds.max) {
      crosshairData.push({
        yAxis: quadY,
        lineStyle: { type: 'dashed', color: palette.axis, width: 1.5 },
        label: {
          formatter: `${yLabel}分界 ${yBounds.formatValue(quadY)}`,
          position: 'insideEndTop',
          color: palette.textSecondary,
          fontSize: 11,
        },
      })
    }
    if (crosshairData.length > 0) {
      series.push({
        type: 'scatter',
        data: [],
        silent: true,
        tooltip: { show: false },
        markLine: {
          silent: true,
          symbol: 'none',
          data: crosshairData,
        },
      })
    }
  }

  const option: echarts.EChartsOption = {
    animation: false,
    tooltip: {
      trigger: 'item',
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      borderWidth: 1,
      textStyle: { color: palette.text, fontSize: 12 },
      extraCssText: ECHARTS_TOOLTIP_EXTRA_CSS,
      formatter: (params) => {
        const raw = (Array.isArray(params) ? params[0] : params).data
        if (!isScatterDatum(raw)) return ''
        const [, , zVal] = raw.value
        const { login, quadrant, rawX, rawY, clamped } = raw
        if (!login) return ''
        const isMatch = highlightedLogins.has(login)
        return `
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
            <img src="https://avatars.githubusercontent.com/${login}" style="width:20px;height:20px;border-radius:50%;" />
            <strong>${login}</strong>
            ${isMatch ? `<span style="background:${palette.brandSoft};border:1px solid ${palette.brand};color:${palette.brand};padding:1px 6px;border-radius:4px;font-size:11px;font-weight:bold;">匹配</span>` : ''}
          </div>
          <div style="border-top:1px solid ${palette.tooltipBorder};padding-top:6px;">
            贡献分数: <b>${xBounds.formatValue(rawX)}</b><br/>
            ${yLabel}: <b>${yBounds.formatValue(rawY)}</b>${clamped ? ' <span style="opacity:0.75">(贴边显示)</span>' : ''}<br/>
            合并 PR: <b>${zVal}</b><br/>
            象限: <span style="color:${qColors[quadrant]};font-weight:bold">${distributionLabels[quadrant] || quadrant}</span>
          </div>
        `
      },
    },
    legend: quadFilter ? undefined : {
      orient: 'horizontal',
      bottom: 0,
      data: quadOrder.map(q => ({
        name: distributionLabels[q],
        itemStyle: { color: qColors[q] },
      })),
      textStyle: { fontSize: 12, color: palette.textTertiary },
      itemGap: 20,
      itemWidth: 10,
      itemHeight: 10,
      selected: disabledQuads
        ? Object.fromEntries(quadOrder.map(q => [distributionLabels[q], !disabledQuads.has(q)]))
        : undefined,
    },
    grid: {
      left: 60,
      right: quadFilter ? 14 : 20,
      top: 14,
      bottom: quadFilter ? 28 : 58,
    },
    xAxis: {
      type: 'value',
      name: showXAxisName ? '贡献分数' : undefined,
      nameLocation: 'middle',
      nameGap: 22,
      min: xBounds.min,
      max: xBounds.max,
      interval: xBounds.interval,
      axisLine: { lineStyle: { color: palette.axis } },
      axisTick: { show: false },
      axisLabel: {
        color: palette.textTertiary,
        fontSize: 12,
        formatter: (val: number) => xBounds.formatTick(val),
      },
      nameTextStyle: { color: palette.textSecondary, fontSize: 12 },
      splitLine: { lineStyle: { type: 'dashed', color: palette.grid } },
    },
    yAxis: {
      type: 'value',
      name: yLabel,
      nameLocation: 'middle',
      nameGap: 44,
      min: yBounds.min,
      max: yBounds.max,
      interval: yBounds.interval,
      axisLine: { lineStyle: { color: palette.axis } },
      axisTick: { show: false },
      axisLabel: {
        color: palette.textTertiary,
        fontSize: 12,
        formatter: (val: number) => yBounds.formatTick(val),
      },
      nameTextStyle: { color: palette.textSecondary, fontSize: 12 },
      splitLine: { lineStyle: { type: 'dashed', color: palette.grid } },
    },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0, filterMode: 'filter', zoomOnMouseWheel: true, moveOnMouseWheel: true },
      { type: 'inside', yAxisIndex: 0, filterMode: 'filter', zoomOnMouseWheel: true, moveOnMouseWheel: true },
    ],
    series,
    graphic: [],
  }

  return { option, clampedCount: clampedPointCount }
}

function SingleChart({
  data,
  yLabel,
  yMetricKey,
  highlightedLogins,
  quadX,
  quadY,
  height = 400,
  sourceTab = 'quadrant',
}: {
  data: ScatterDataPoint[];
  yLabel: string;
  yMetricKey: string;
  highlightedLogins: Set<string>;
  quadX?: number;
  quadY?: number;
  height?: number;
  sourceTab?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const sourceTabRef = useRef(sourceTab)
  sourceTabRef.current = sourceTab
  const [disabledQuads, setDisabledQuads] = useState<Set<string>>(() => new Set())
  const p = useChartPalette()

  const { option, clampedCount } = useMemo(
    () => buildScatterOption(data, yLabel, yMetricKey, highlightedLogins, p, {
      disabledQuads,
      showXAxisName: true,
      quadX,
      quadY,
    }),
    [data, yLabel, yMetricKey, highlightedLogins, p, disabledQuads, quadX, quadY],
  )

  const instRef = useEChartsInstance(containerRef, (inst) => {
    inst.on('click', (params) => {
      if (isScatterDatum(params.data) && params.data.login) {
        navigateToDetail(navigateRef.current, params.data.login, sourceTabRef.current, undefined)
      }
    })

    inst.on('legendselectchanged', (params) => {
      if (!params || typeof params !== 'object' || !('selected' in params) || !params.selected || typeof params.selected !== 'object') return
      const selected = new Map(Object.entries(params.selected))
      const newDisabled = new Set<string>()
      for (const q of quadOrder) {
        if (!selected.get(distributionLabels[q])) {
          newDisabled.add(q)
        }
      }
      setDisabledQuads((prev) => {
        if (prev.size === newDisabled.size && Array.from(prev).every(q => newDisabled.has(q))) {
          return prev
        }
        return newDisabled
      })
    })
  })

  useEffect(() => {
    const inst = instRef.current
    if (!inst || inst.isDisposed()) return
    if (option) {
      inst.setOption(option, { notMerge: true })
    } else {
      inst.clear()
    }
  }, [instRef, option])

  return (
    <div>
      <div ref={containerRef} className="cb-scatter-canvas" style={{ height }} />
      <div className="cb-scatter-note">
        气泡大小按合并 PR 数（√PR）缩放；虚线为四象限分界阈值
        {clampedCount > 0 ? ` · 坐标轴已按 P99 适配，${clampedCount} 个极端值已贴边显示（悬停查看原值）` : ''}
      </div>
    </div>
  )
}

function QuadSubChart({
  option,
  title,
  color,
  count,
  height = 280,
}: {
  option: echarts.EChartsOption | null;
  title: string;
  color: string;
  count: number;
  height?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const titleRef = useRef(title)
  titleRef.current = title

  const instRef = useEChartsInstance(containerRef, (inst) => {
    inst.on('click', (params) => {
      if (isScatterDatum(params.data) && params.data.login) {
        navigateToDetail(navigateRef.current, params.data.login, titleRef.current.toLowerCase(), undefined)
      }
    })
  })

  useEffect(() => {
    const inst = instRef.current
    if (!inst || inst.isDisposed()) return
    if (option) {
      inst.setOption(option, { notMerge: true })
    } else {
      inst.clear()
    }
  }, [instRef, option])

  return (
    <div className="cb-quad-cell">
      <div className="cb-quad-heading">
        <span className="cb-quad-dot" style={{ backgroundColor: color }} />
        <span>{title}</span>
        <span className="cb-quad-count">({count})</span>
      </div>
      <div ref={containerRef} className="cb-scatter-canvas" style={{ height }} />
    </div>
  )
}

const QuadrantTab = memo(function QuadrantTab({ refreshKey, selectedRepo }: { refreshKey?: number; selectedRepo?: string }) {
  const { message } = App.useApp()
  const p = useChartPalette()
  const [searchLogin, setSearchLogin] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [quadrantData, setQuadrantData] = useState<QuadrantData | null>(null)
  const [quadrantLoading, setQuadrantLoading] = useState(true)
  const [quadrantHasLoaded, setQuadrantHasLoaded] = useState(false)
  const [quadrantError, setQuadrantError] = useState<string | null>(null)
  const [yAxisType, setYAxisType] = useState('review_ratio')
  const [viewMode, setViewMode] = useState<ViewMode>('single')

  useEffect(() => {
    const trimmed = searchLogin.trim()
    if (!trimmed) {
      setDebouncedSearch('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedSearch(trimmed), 200)
    return () => window.clearTimeout(timer)
  }, [searchLogin])

  useEffect(() => {
    const controller = new AbortController()
    const loadSettings = async () => {
      try {
        const data = await dedupCbFetch('cb:settings', () => getContributorBoardSettings())
        if (!controller.signal.aborted && data.quadrant_config?.y_axis_type) {
          setYAxisType(data.quadrant_config.y_axis_type)
        }
      } catch { /* ignore */ }
    }
    loadSettings()
    return () => { controller.abort() }
  }, [])

  useEffect(() => {
    if (!refreshKey || refreshKey <= 0) return
    const controller = new AbortController()
    const reloadAxis = async () => {
      try {
        const data = await dedupCbFetch('cb:settings', () => getContributorBoardSettings(), true)
        if (!controller.signal.aborted && data.quadrant_config?.y_axis_type) {
          setYAxisType(data.quadrant_config.y_axis_type)
        }
      } catch { /* ignore */ }
    }
    reloadAxis()
    return () => { controller.abort() }
  }, [refreshKey])

  useEffect(() => {
    const controller = new AbortController()
    setQuadrantLoading(true)
    setQuadrantError(null)
    const key = `cb:quadrant:${yAxisType}:${selectedRepo ?? ''}`
    dedupCbFetch(key, () => getQuadrantData({ y_axis_type: yAxisType, repo_name: selectedRepo || null }))
      .then((data) => {
        if (controller.signal.aborted) return
        setQuadrantData(data)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setQuadrantError('贡献分布加载失败，请稍后重试')
      })
      .finally(() => {
        if (controller.signal.aborted) return
        setQuadrantLoading(false)
        setQuadrantHasLoaded(true)
      })
    return () => { controller.abort() }
  }, [yAxisType, selectedRepo])

  const scatterData: ScatterDataPoint[] = useMemo(() => {
    const deduped = new Map<string, ScatterDataPoint>()
    ;(quadrantData?.points ?? []).forEach(ptRaw => {
      const pt: ScatterDataPoint = {
        x: ptRaw.contribution_score, y: ptRaw.y_value, z: ptRaw.merged_pr_count, login: ptRaw.login, quadrant: ptRaw.quadrant,
      }
      const existing = deduped.get(pt.login)
      if (!existing || pt.z > existing.z || (pt.z === existing.z && pt.x > existing.x)) {
        deduped.set(pt.login, pt)
      }
    })
    return Array.from(deduped.values())
  }, [quadrantData])

  const highlightedLogins = useMemo(() => {
    const query = debouncedSearch.trim().toLowerCase()
    if (!query) return EMPTY_LOGIN_SET
    const s = new Set<string>()
    scatterData.forEach(pt => {
      if (pt.login.toLowerCase().includes(query)) s.add(pt.login)
    })
    return s
  }, [scatterData, debouncedSearch])

  const selectAxisOptions = useMemo(() => {
    if (baseAxisOptions.some(opt => opt.value === yAxisType)) {
      return baseAxisOptions
    }
    return [
      { label: axisLabels[yAxisType] || yAxisType, value: yAxisType },
      ...baseAxisOptions,
    ]
  }, [yAxisType])

  const activeYMetricKey = quadrantData?.y_axis_type || yAxisType
  const yLabel = axisLabels[activeYMetricKey] || axisLabels[yAxisType] || 'Y 轴指标'

  const quadOptions = useMemo(() => {
    if (viewMode !== 'quad') return []
    return quadOrder.map(q =>
      buildScatterOption(scatterData, yLabel, activeYMetricKey, highlightedLogins, p, { quadFilter: q }).option,
    )
  }, [viewMode, scatterData, yLabel, activeYMetricKey, highlightedLogins, p])

  const handleLocate = () => {
    const trimmed = searchLogin.trim()
    if (!trimmed) return
    setDebouncedSearch(trimmed)
    const lower = trimmed.toLowerCase()
    const found = scatterData.filter(pt => pt.login.toLowerCase().includes(lower))
    if (found.length > 0) {
      message.success(`找到 ${found.length} 位贡献者: ${found.map(pt => pt.login).join(', ')} (点击散点查看详情)`)
    } else {
      message.warning(`未找到匹配的贡献者: ${searchLogin}`)
    }
  }

  const quadCounts = quadrantData?.quadrant_counts ?? {}

  return (
    <div className="ws-stack">
      {quadrantError && (
        <Alert type="error" showIcon message={quadrantError} />
      )}
      <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="贡献分布四象限人数统计">
        {quadOrder.map(q => (
          <Statistic
            key={q}
            title={distributionLabels[q]}
            value={quadCounts[q] ?? 0}
            valueStyle={{ color: quadrantCssColors[q], fontVariantNumeric: 'tabular-nums' }}
          />
        ))}
      </section>

      <section
        className="ws-section-card cb-relative"
        aria-busy={quadrantLoading}
      >
        {quadrantLoading && quadrantHasLoaded && <RefreshProgress label="正在刷新贡献分布" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">贡献分布图（相对位置）</div>
          </div>
          <div className="ws-section-actions">
            <Tag color="blue" className="cb-tag-flush">
              数据截至 {quadrantData?.last_synced_at ? fromTimezoneNow(quadrantData.last_synced_at) : '未知'}
            </Tag>
            <Radio.Group size="small" value={viewMode} onChange={e => setViewMode(e.target.value)}>
              <Radio.Button value="single">单图</Radio.Button>
              <Radio.Button value="quad">四分图</Radio.Button>
            </Radio.Group>
            <Select
              size="small"
              aria-label="Y轴指标"
              value={yAxisType}
              onChange={v => setYAxisType(v)}
              options={selectAxisOptions}
              popupMatchSelectWidth={false}
              className="cb-axis-select"
            />
            <Input
              placeholder="输入用户名模糊搜索"
              aria-label="搜索贡献者用户名"
              value={searchLogin}
              onChange={e => setSearchLogin(e.target.value)}
              allowClear
              size="small"
              className="cb-search-input"
              prefix={<SearchOutlined />}
              onPressEnter={handleLocate}
            />
          </div>
        </div>
        <div className={viewMode === 'quad' && scatterData.length > 0 ? 'ws-section-body' : 'ws-section-body cb-scatter-body'}>
          {quadrantLoading && !quadrantHasLoaded ? (
            <LoadingState label="正在加载贡献分布..." />
          ) : scatterData.length > 0 ? (
            viewMode === 'single' ? (
              <SingleChart
                key="single"
                data={scatterData}
                yLabel={yLabel}
                yMetricKey={activeYMetricKey}
                highlightedLogins={highlightedLogins}
                quadX={quadrantData?.quad_x}
                quadY={quadrantData?.quad_y}
                height={400}
              />
            ) : (
              <div className="cb-quad-grid">
                {quadOrder.map((q, i) => (
                  <QuadSubChart
                    key={`${q}-${i}`}
                    option={quadOptions[i]}
                    title={distributionLabels[q]}
                    color={quadrantCssColors[q]}
                    count={quadCounts[q] ?? 0}
                  />
                ))}
              </div>
            )
          ) : (
            <div className="ws-empty-state">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据 — 先执行同步采集" />
            </div>
          )}
        </div>
      </section>
    </div>
  )
})

type SortRule = { field: string; order: 'asc' | 'desc' }

const sortableColumns: { key: string; label: string }[] = [
  { key: 'contribution_score', label: '贡献分数' },
  { key: 'pr_count', label: 'PR 数' },
  { key: 'merged_pr_count', label: '合并 PR' },
  { key: 'pending_pr_count', label: '开放 PR' },
  { key: 'code_additions', label: '代码增加' },
  { key: 'code_deletions', label: '代码删除' },
  { key: 'review_count', label: 'Review 数' },
  { key: 'approval_count', label: 'Approval 数' },
  { key: 'login', label: '用户名' },
]

const SORTABLE_COLUMN_OPTIONS = sortableColumns.map(c => ({ label: c.label, value: c.key }))

const RANKING_DAYS_OPTIONS = [
  { label: '近 7 天', value: 7 },
  { label: '近 30 天', value: 30 },
  { label: '近 60 天', value: 60 },
  { label: '近 90 天', value: 90 },
  { label: '近 180 天', value: 180 },
  { label: '近 365 天', value: 365 },
  { label: '全部时间', value: 3650 },
]

const sortFieldLabelMap: Record<string, string> = {
  ...Object.fromEntries(sortableColumns.map(c => [c.key, c.label])),
  score: '贡献分数',
  error_score: '出错评分',
}

function getSortFieldLabel(field: string): string {
  return sortFieldLabelMap[field] ?? field
}

const RankingTab = memo(function RankingTab({ loading: _, selectedRepo }: { loading: boolean; selectedRepo: string | undefined }) {
  const { message } = App.useApp()
  const can = usePermissions()
  const navigate = useNavigate()
  const [roleType, setRoleType] = useState('author')
  const [rankings, setRankings] = useState<RankingItem[]>([])
  const [rankingLoading, setRankingLoading] = useState(false)
  const [rankingTotal, setRankingTotal] = useState(0)
   const [quadrantFilter, setQuadrantFilter] = useState<string>('')
  const [roleStats, setRoleStats] = useState<RoleStats | null>(null)
  const [pagination, setPagination] = useState({ current: 1, pageSize: 20 })
  const [prevRepo, setPrevRepo] = useState(selectedRepo)
  if (prevRepo !== selectedRepo) {
    setPrevRepo(selectedRepo)
    if (pagination.current !== 1) {
      setPagination(p => ({ ...p, current: 1 }))
    }
  }
  const [rankingDays, setRankingDays] = useState(30)
  const [rankingError, setRankingError] = useState<string | null>(null)
  const [rankingSyncedAt, setRankingSyncedAt] = useState<string | null>(null)
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)
  // 排行榜展示累计贡献分层；四象限看板保留独立维度选择

  const [searchText, setSearchText] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [exportingCsv, setExportingCsv] = useState(false)
  const [methodologyOpen, setMethodologyOpen] = useState(false)
  const [sortModalOpen, setSortModalOpen] = useState(false)
  const [sortRules, setSortRules] = useState<SortRule[]>([{ field: 'contribution_score', order: 'desc' }])
  const fetchSeqRef = useRef(0)

  const [form] = Form.useForm()

  useEffect(() => {
    const trimmed = searchText.trim()
    if (!trimmed) {
      setDebouncedSearch('')
      return
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), 300)
    return () => clearTimeout(timer)
  }, [searchText])

  const fetchRanking = useCallback(async (page: number, size: number, force = false, signal?: AbortSignal) => {
    const seq = ++fetchSeqRef.current
    setRankingLoading(true)
    setRankingError(null)
    try {
      const sortField = sortRules.length > 0 ? sortRules[0].field : 'contribution_score'
      const sortDir = sortRules.length > 0 ? sortRules[0].order : 'desc'
      const key = `cb:ranking:${roleType}:${size}:${page}:${selectedRepo ?? ''}:${sortField}:${sortDir}:${quadrantFilter}:${rankingDays}:${debouncedSearch}:${JSON.stringify(sortRules)}`
      const data = await dedupCbFetch(
        key,
        () => getRanking(roleType, size, {
          repo_name: selectedRepo || null,
          sort_by: sortField,
          sort_order: sortDir,
          offset: (page - 1) * size,
          quadrant: quadrantFilter || undefined,
          // 排行榜不再使用 Y 轴判定
          days: rankingDays,
          search: debouncedSearch || undefined,
          sort_rules: sortRules,
        }),
        force,
      )
      if (signal?.aborted || seq !== fetchSeqRef.current) return
      setRankings(data.rankings)
      setRankingTotal(data.total)
      setRankingSyncedAt(data.last_synced_at || null)
      setHasLoadedOnce(true)
    } catch {
      if (signal?.aborted || seq !== fetchSeqRef.current) return
      setRankingError('排行榜加载失败，请稍后重试')
    } finally {
      if (!signal?.aborted && seq === fetchSeqRef.current) {
        setRankingLoading(false)
        setHasLoadedOnce(true)
      }
    }
  }, [roleType, selectedRepo, sortRules, quadrantFilter, rankingDays, debouncedSearch])

  const { current: currentPage, pageSize } = pagination

  useEffect(() => {
    const controller = new AbortController()
    void fetchRanking(currentPage, pageSize, false, controller.signal)
    return () => { controller.abort() }
  }, [fetchRanking, currentPage, pageSize])

  // 异步加载 stats（不阻塞排行榜表格）
  useEffect(() => {
    const controller = new AbortController()
    const loadStats = async () => {
      try {
        const key = `cb:roleStats:${selectedRepo ?? ''}:${rankingDays}`
        const nextRoleStats = await dedupCbFetch(
          key,
          () => getRoleStats({ repo_name: selectedRepo || undefined, days: rankingDays }),
        )
        if (!controller.signal.aborted) {
          setRoleStats(nextRoleStats)
        }
      } catch { /* ignore */ }
    }
    loadStats()
    return () => { controller.abort() }
  }, [selectedRepo, rankingDays])

  const applySort = useCallback((data: RankingItem[], rules: SortRule[]) => {
    if (rules.length === 0) return data
    return [...data].sort((a, b) => {
      for (const rule of rules) {
        const aVal = a[rule.field as keyof RankingItem]
        const bVal = b[rule.field as keyof RankingItem]
        let cmp = 0
        if (typeof aVal === 'string' && typeof bVal === 'string') {
          cmp = (aVal || '').localeCompare(bVal || '')
        } else {
          cmp = Number(aVal ?? 0) - Number(bVal ?? 0)
        }
        if (cmp !== 0) return rule.order === 'asc' ? cmp : -cmp
      }
      return 0
    })
  }, [])

  const handleExportCSV = async () => {
    const pageSize = 200
    const all: RankingItem[] = []
    setExportingCsv(true)
    try {
      for (let offset = 0; ; offset += pageSize) {
        const data = await getRanking(roleType, pageSize, {
          repo_name: selectedRepo || null,
          sort_by: sortRules.length > 0 ? sortRules[0].field : 'contribution_score',
          sort_order: sortRules.length > 0 ? sortRules[0].order : 'desc',
          offset,
          quadrant: quadrantFilter || undefined,
          days: rankingDays,
          search: searchText.trim() || undefined,
          sort_rules: sortRules,
        })
        all.push(...data.rankings)
        if (all.length >= data.total || data.rankings.length === 0) break
      }
      const deduped = Array.from(new Map(all.map(r => [r.login, r])).values())
      const rowsData = applySort(deduped, sortRules)
      const headers = ['排名', '用户名', '工号', '分数', '合并PR', '开放PR', 'Commits', '代码增加行数', '代码删除行数', 'Review', 'Approval', '贡献分层', '角色']
      const escapeCsvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
      const rows = rowsData.map((r, idx) => [
        idx + 1,
        r.login,
        r.employee_id || '',
        (r.score ?? 0).toFixed(1),
        r.merged_pr_count,
        r.pending_pr_count,
        r.commit_count || 0,
        r.code_additions,
        r.code_deletions,
        r.review_count,
        r.approval_count,
        r.dynamic_quadrant || '',
        r.role_label || '',
      ])
      const csvContent = '\uFEFF' + [
        headers.map(escapeCsvCell).join(','),
        ...rows.map(row => row.map(escapeCsvCell).join(',')),
      ].join('\n')
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `排行榜_${roleType}_${dayjs().format('YYYYMMDD')}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      message.error(responseErrorText(err) || '导出失败，请稍后重试')
    } finally {
      setExportingCsv(false)
    }
  }

  const roleTypeLabel = roleType === 'reviewer' ? '评审人' : '贡献者'

  const displayData = useMemo(() => {
    const seen = new Set<string>()
    const data = rankings.filter(r => {
      if (seen.has(r.login)) return false
      seen.add(r.login)
      return true
    })
    return applySort(data, sortRules)
  }, [rankings, sortRules, applySort])

  const handleAddSortRule = () => {
    form.resetFields()
    setSortModalOpen(true)
  }

  const handleApplySort = () => {
    const values = form.getFieldsValue()
    setSortRules(prev => [...prev, { field: values.field, order: values.order || 'desc' }])
    setPagination(p => ({ ...p, current: 1 }))
    form.resetFields()
    setSortModalOpen(false)
  }

  const handleRemoveSortRule = (index: number) => {
    setSortRules(prev => prev.filter((_, i) => i !== index))
    setPagination(p => ({ ...p, current: 1 }))
  }

  const maxRankingScore = useMemo(
    () => Math.max(100, ...displayData.map((r) => r.score ?? 0)),
    [displayData],
  )

  const rankingColumns = useMemo(() => [
    {
      title: '排名',
      dataIndex: 'rank',
      key: 'rank',
      width: 78,
      fixed: 'left' as const,
      align: 'center' as const,
      onCell: tabularCell,
      render: (rank: number) => (
        <Tag color={rank <= 3 ? 'gold' : rank <= 10 ? 'blue' : 'default'}>
          <TrophyOutlined /> #{rank}
        </Tag>
      ),
    },
    {
      title: '用户名',
      dataIndex: 'login',
      key: 'login',
      width: 210,
      fixed: 'left' as const,
      render: (login: string, record: RankingItem) => (
        <div className="cb-login-cell">
          <div className="cb-login-row">
            <Avatar src={record.avatar_url} size="small" icon={<GithubOutlined />} />
            <a onClick={() => navigateToDetail(navigate, login, 'ranking', selectedRepo)} className="cb-login-link">
              {login}
            </a>
            {record.is_bot && <Tag color="purple" className="cb-bot-tag">Bot</Tag>}
          </div>
          {record.primary_email && (
            <span className="cb-login-email" title={record.primary_email}>{record.primary_email}</span>
          )}
        </div>
      ),
    },
    {
      title: '公司',
      dataIndex: 'company',
      key: 'company',
      width: 88,
      render: (company: string | null) => company ? <Tag color="blue">{company}</Tag> : EMPTY_CELL,
    },
    {
      title: '工号',
      dataIndex: 'employee_id',
      key: 'employee_id',
      width: 100,
      render: (id: string | null) => id ? <Tag color="cyan">{id}</Tag> : EMPTY_CELL,
    },
    {
      title: '分数',
      dataIndex: 'score',
      key: 'score',
      width: 118,
      align: 'right' as const,
      onCell: tabularCell,
      render: (score: number) => (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3 }}>
          <Text strong className="cb-tabular">{score.toFixed(1)}</Text>
          <div style={{ width: 84 }}>
            <BulletTrack
              value={score}
              max={maxRankingScore}
              tone="brand"
              height={4}
              ariaLabel={`贡献分数 ${score.toFixed(1)}`}
            />
          </div>
        </div>
      ),
    },
    {
      title: '合并 PR',
      dataIndex: 'merged_pr_count',
      key: 'merged_pr_count',
      width: 96,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => <Tag color="green">{val}</Tag>,
    },
    {
      title: '开放 PR',
      dataIndex: 'pending_pr_count',
      key: 'pending_pr_count',
      width: 96,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => val > 0 ? <Tag color="orange">{val}</Tag> : EMPTY_CELL,
    },
    {
      title: 'Commits',
      dataIndex: 'commit_count',
      key: 'commit_count',
      width: 90,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => val > 0 ? <Tag color="geekblue">{val}</Tag> : EMPTY_CELL,
    },
    {
      title: '代码增加',
      dataIndex: 'code_additions',
      key: 'code_additions',
      width: 110,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => <Text className="cb-success-text">+{val}</Text>,
    },
    {
      title: '代码删除',
      dataIndex: 'code_deletions',
      key: 'code_deletions',
      width: 110,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => <Text className="cb-danger-text">-{val}</Text>,
    },
    {
      title: 'Review 数',
      dataIndex: 'review_count',
      key: 'review_count',
      width: 100,
      align: 'right' as const,
      onCell: tabularCell,
    },
    {
      title: 'Approval 数',
      dataIndex: 'approval_count',
      key: 'approval_count',
      width: 110,
      align: 'right' as const,
      onCell: tabularCell,
    },
    {
      title: '贡献分层',
      dataIndex: 'dynamic_quadrant',
      key: 'dynamic_quadrant',
      width: 96,
      render: (q: string | null) => q ? <Tag color={quadrantTagColors[q] || 'default'}>{quadrantLabels[q] || q}</Tag> : EMPTY_CELL,
    },
    {
      title: '角色',
      dataIndex: 'role_label',
      key: 'role_label',
      width: 92,
      render: (r: string | null) => r ? <Tag color={roleColors[r]}>{roleLabels[r] || r}</Tag> : EMPTY_CELL,
    },
  ], [navigate, selectedRepo, maxRankingScore])

  const sortRuleLabels = useMemo(
    () => sortRules.map(r => `${getSortFieldLabel(r.field)} ${r.order === 'asc' ? '↑' : '↓'}`).join(' → '),
    [sortRules],
  )

  const tablePagination = useMemo(() => ({
    current: currentPage,
    pageSize,
    total: rankingTotal,
    pageSizeOptions: [10, 20, 50],
    showSizeChanger: true,
    showTotal: (total: number) => `共 ${total} 条`,
    showQuickJumper: true,
    onChange: (page: number, size: number) => {
      setPagination({ current: page, pageSize: size })
    },
  }), [currentPage, pageSize, rankingTotal])

  return (
    <div className="ws-stack">
      <div
        className="ws-command-bar ws-command-bar--subtle"
        role="toolbar"
        aria-label="排行榜筛选与操作"
      >
        <div className="ws-command-bar__start">
          <div role="group" aria-label="榜单角色" className="cb-control-group">
            <Button
              type={roleType === 'author' ? 'primary' : 'default'}
              aria-pressed={roleType === 'author'}
              onClick={() => { setRoleType('author'); setPagination(p => ({ ...p, current: 1 })) }}
            >
              贡献者排行
            </Button>
            <Button
              type={roleType === 'reviewer' ? 'primary' : 'default'}
              aria-pressed={roleType === 'reviewer'}
              onClick={() => { setRoleType('reviewer'); setPagination(p => ({ ...p, current: 1 })) }}
            >
              评审人排行
            </Button>
          </div>
          <span className="ws-command-bar__divider" role="separator" aria-orientation="vertical" aria-hidden="true" />
          <div role="group" aria-label="活跃窗口" className="cb-control-group">
            <span className="cb-control-label">活跃窗口:</span>
            <Select
              aria-label="活跃窗口"
              value={rankingDays}
              onChange={(v) => { setRankingDays(v); setPagination(p => ({ ...p, current: 1 })) }}
              className="cb-window-select"
              options={RANKING_DAYS_OPTIONS}
            />
          </div>
          <span className="ws-command-bar__divider" role="separator" aria-orientation="vertical" aria-hidden="true" />
          <div role="group" aria-label="象限筛选" className="cb-control-group cb-control-group--wrap">
            <span className="cb-control-label">象限筛选:</span>
            <Button
              type={!quadrantFilter ? 'primary' : 'default'}
              aria-pressed={!quadrantFilter}
              onClick={() => { setQuadrantFilter(''); setPagination(p => ({ ...p, current: 1 })) }}
            >
              全部
            </Button>
            {['INCENTIVE', 'IMPROVE', 'ENCOURAGE', 'REPLACE'].map(q => (
              <Button
                key={q}
                type="default"
                aria-pressed={quadrantFilter === q}
                onClick={() => { setQuadrantFilter(q); setPagination(p => ({ ...p, current: 1 })) }}
                style={
                  quadrantFilter === q
                    ? {
                        borderColor: quadrantCssColors[q],
                        background: `color-mix(in oklab, ${quadrantCssColors[q]} 14%, transparent)`,
                        color: quadrantCssColors[q],
                      }
                    : {
                        borderColor: `color-mix(in oklab, ${quadrantCssColors[q]} 38%, transparent)`,
                        color: quadrantCssColors[q],
                      }
                }
              >
                {quadrantLabels[q]}
              </Button>
            ))}
          </div>
        </div>
        <div className="ws-command-bar__end">
          <Tag color="blue" className="cb-tag-flush">
            数据截至 {rankingSyncedAt ? fromTimezoneNow(rankingSyncedAt) : '未知'}
          </Tag>
          <Button
            icon={<ReloadOutlined spin={rankingLoading && hasLoadedOnce} />}
            onClick={() => { void fetchRanking(pagination.current, pagination.pageSize, true) }}
          >
            刷新数据
          </Button>
          {can('contributor.export') && (<Button icon={<DownloadOutlined />} loading={exportingCsv} onClick={handleExportCSV}>
            导出CSV
          </Button>)}
        </div>
      </div>

      <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="排行榜核心统计">
        <Statistic
          title="贡献者（作者）人数"
          value={roleStats?.developer_count ?? 0}
          valueStyle={{ color: 'var(--brand-text, var(--brand-700))', fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="评审人人数"
          value={roleStats?.reviewer_count ?? 0}
          valueStyle={{ color: 'var(--info-text, var(--brand-text, var(--brand-700)))', fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="总 PR 数"
          value={roleStats?.total_pr ?? 0}
          valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="代码增删总行数"
          value={roleStats?.total_code_lines ?? 0}
          valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }}
        />
      </section>

      <section
        className="ws-section-card ws-section-card--flush cb-relative"
        aria-busy={rankingLoading}
      >
        {rankingLoading && hasLoadedOnce && <RefreshProgress label="正在刷新排行榜" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">
              <span>{`排行榜 - ${roleTypeLabel}${selectedRepo ? ` (${selectedRepo})` : ''}`}</span>
              <Popover
                open={methodologyOpen}
                onOpenChange={setMethodologyOpen}
                trigger="click"
                placement="bottomLeft"
                title="统计口径说明"
                content={
                  <div className="cb-methodology-popover">
                    分数与分层按累计贡献计算；代码行只统计 merged PR；Review 为提交次数；Approval 为历史 APPROVED 次数；开放 PR 为当前仍 Open 的 PR；活跃窗口只筛选期间有活动的贡献者
                  </div>
                }
              >
                <button
                  type="button"
                  aria-label="查看排行榜统计口径说明"
                  aria-expanded={methodologyOpen}
                  className="cb-info-trigger"
                >
                  <InfoCircleOutlined aria-hidden="true" />
                </button>
              </Popover>
            </div>
          </div>
          <div className="ws-section-actions">
            <Input.Search
              placeholder="搜索用户名/工号/公司"
              value={searchText}
              onChange={e => {
                setSearchText(e.target.value)
                setPagination(p => ({ ...p, current: 1 }))
              }}
              onSearch={val => {
                setSearchText(val)
                setDebouncedSearch(val.trim())
                setPagination(p => ({ ...p, current: 1 }))
              }}
              allowClear
              className="cb-search-input"
              prefix={<SearchOutlined />}
            />
            <Button
              icon={<SortAscendingOutlined />}
              onClick={handleAddSortRule}
              className={sortRules.length > 0 ? 'cb-sort-btn--active' : undefined}
            >
              排序{sortRuleLabels ? ` (${sortRuleLabels})` : ''}
            </Button>
            {sortRules.length > 0 && (
              <Button danger size="small" onClick={() => { setSortRules([]); setPagination(p => ({ ...p, current: 1 })) }}>清除排序</Button>
            )}
          </div>
        </div>
        <div className="ws-section-body">
          {rankingError && (
            <div className="cb-alert-pad">
              <Alert type="error" showIcon message={rankingError} />
            </div>
          )}
          {rankingLoading && !hasLoadedOnce ? (
            <LoadingState label="正在加载排行榜..." />
          ) : displayData.length === 0 ? (
            <div className="ws-empty-state">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={searchText.trim() || quadrantFilter ? '当前筛选条件下暂无匹配贡献者' : '暂无排行榜数据'}
              />
            </div>
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="贡献者排行榜表格">
              <Table
                className="cb-ranking-table"
                columns={rankingColumns}
                dataSource={displayData}
                rowKey="login"
                loading={false}
                scroll={{ x: 'max-content' }}
                pagination={tablePagination}
              />
            </div>
          )}
        </div>
      </section>

      <Modal
        title="配置排序规则"
        open={sortModalOpen}
        onOk={handleApplySort}
        onCancel={() => { form.resetFields(); setSortModalOpen(false) }}
        okText="添加排序"
        cancelText="取消"
      >
        <Form form={form} layout="vertical">
          <Form.Item name="field" label="排序字段" rules={[{ required: true }]}>
            <Select options={SORTABLE_COLUMN_OPTIONS} />
          </Form.Item>
          <Form.Item name="order" label="排序方式" initialValue="desc">
            <Radio.Group>
              <Radio value="desc">降序 ↓</Radio>
              <Radio value="asc">升序 ↑</Radio>
            </Radio.Group>
          </Form.Item>
        </Form>

        {sortRules.length > 0 && (
          <div className="cb-sort-rules-list">
            <Text strong>当前排序规则：</Text>
            <div className="cb-sort-rules-tags">
              {sortRules.map((rule, idx) => (
                <Tag
                  key={idx}
                  closable
                  onClose={() => handleRemoveSortRule(idx)}
                  className="cb-sort-rule-tag"
                >
                  {idx + 1}. {getSortFieldLabel(rule.field)} {rule.order === 'asc' ? '↑ 升序' : '↓ 降序'}
                </Tag>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
})

/* ------------------------------------------------------------------ */
/*                            设置 Tab                                */
/* ------------------------------------------------------------------ */

function CronModal({ open, cron, onChange, onClose }: {
  open: boolean
  cron: string
  onChange: (cron: string) => void
  onClose: () => void
}) {
  const { message } = App.useApp()
  const [mode, setMode] = useState<'preset' | 'custom' | 'weekly'>('preset')
  const [customHour, setCustomHour] = useState(2)
  const [customMinute, setCustomMinute] = useState(0)
  const [weekDays, setWeekDays] = useState<number[]>([0, 1, 2, 3, 4])
  const [selectedPreset, setSelectedPreset] = useState('0 2 * * *')

  useEffect(() => {
    const parts = cron.split(' ')
    if (parts.length === 5) {
      setCustomMinute(parseInt(parts[0]) || 0)
      setCustomHour(parseInt(parts[1]) || 0)
      setSelectedPreset(cron)
    }
    if (cron.startsWith('0 2 * * *')) {
      setMode('preset')
    } else if (parts.length === 5 && parts[4] !== '*') {
      setMode('weekly')
      const days = parts[4].split(',').map(Number).filter(n => !isNaN(n))
      if (days.length) setWeekDays(days)
    } else {
      setMode('custom')
    }
  }, [cron])

  const cronToText = (expr: string) => {
    const parts = expr.split(' ')
    if (parts.length !== 5) return expr
    const [min, hour, day, , dow] = parts
    if (dow !== '*') {
      const dayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
      const days = dow.split(',').map(n => parseInt(n)).map(n => dayNames[n] || n).join('、')
      return `每周${days} ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
    }
    if (day !== '*') return `每月${day}日 ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
    return `每天 ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
  }

  const presetGroups = [
    {
      title: '每天',
      items: [
        { label: '02:00', value: '0 2 * * *' },
        { label: '03:00', value: '0 3 * * *' },
        { label: '06:00', value: '0 6 * * *' },
        { label: '12:00', value: '0 12 * * *' },
      ],
    },
    {
      title: '每周',
      items: [
        { label: '周日', value: '0 2 * * 0' },
        { label: '周一', value: '0 2 * * 1' },
        { label: '周五', value: '0 2 * * 5' },
        { label: '周六', value: '0 2 * * 6' },
      ],
    },
    {
      title: '每月',
      items: [
        { label: '1号', value: '0 2 1 * *' },
        { label: '15号', value: '0 2 15 * *' },
      ],
    },
  ]

  const weekDayLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

  const toggleWeekDay = (day: number) => {
    setWeekDays(prev =>
      prev.includes(day) ? prev.filter(d => d !== day).sort() : [...prev, day].sort()
    )
  }

  const handleSave = () => {
    if (mode === 'weekly' && weekDays.length === 0) {
      message.warning('请至少选择一个星期几')
      return
    }
    let newCron = cron
    if (mode === 'preset') {
      newCron = selectedPreset
    } else if (mode === 'weekly') {
      newCron = `${customMinute} ${customHour} * * ${weekDays.join(',')}`
    } else if (mode === 'custom') {
      newCron = `${customMinute} ${customHour} * * *`
    }
    onChange(newCron)
    message.success(`已设置为 ${cronToText(newCron)}`)
    onClose()
  }

  return (
    <Modal
      title="设置全量同步时间"
      open={open}
      onCancel={onClose}
      destroyOnHidden={false}
      maskClosable
      width={480}
      footer={[
        <Button key="cancel" onClick={onClose}>取消</Button>,
        <Button key="save" type="primary" onClick={handleSave}>确定</Button>,
      ]}
    >
      <Alert
        message={cronToText(cron)}
        description={<Text code className="cb-meta-text">{cron}</Text>}
        type="info"
        showIcon
        className="cb-form-field-block"
      />

      <Tabs
        activeKey={mode}
        onChange={key => setMode(key as typeof mode)}
        items={[
          {
            key: 'preset',
            label: '快速选择',
            children: (
              <div>
                {presetGroups.map(group => (
                  <div key={group.title} className="cb-cron-group">
                    <Text type="secondary" className="cb-cron-group-title">{group.title}</Text>
                    <div className="cb-cron-presets">
                      {group.items.map(p => (
                        <div
                          key={p.value}
                          className={`cb-cron-preset${p.value === selectedPreset ? ' cb-cron-preset--active' : ''}`}
                          onClick={() => setSelectedPreset(p.value)}
                        >
                          {p.label}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ),
          },
          {
            key: 'custom',
            label: '自定义',
            children: (
              <div>
                <Text type="secondary" className="cb-form-field-block cb-meta-block">
                  每天在固定时间执行全量同步
                </Text>
                <div className="cb-cron-time-row">
                  <Select
                    value={customHour}
                    onChange={v => setCustomHour(v)}
                    className="cb-cron-time-select"
                    options={Array.from({ length: 24 }, (_, i) => ({ label: `${i.toString().padStart(2, '0')}`, value: i }))}
                  />
                  <Text className="cb-cron-colon">:</Text>
                  <Select
                    value={customMinute}
                    onChange={v => setCustomMinute(v)}
                    className="cb-cron-time-select"
                    options={[{ label: '00', value: 0 }, { label: '15', value: 15 }, { label: '30', value: 30 }, { label: '45', value: 45 }]}
                  />
                </div>
                <div className="cb-cron-preview">
                  <Tag color="blue">{cronToText(`${customMinute} ${customHour} * * *`)}</Tag>
                </div>
              </div>
            ),
          },
          {
            key: 'weekly',
            label: '每周指定日',
            children: (
              <div>
                <Text type="secondary" className="cb-form-field-block cb-meta-block">
                  选择星期几，设定执行时间
                </Text>
                <div className="cb-cron-weekdays">
                  {weekDayLabels.map((label, idx) => (
                    <div
                      key={idx}
                      onClick={() => toggleWeekDay(idx)}
                      className={`cb-cron-weekday${weekDays.includes(idx) ? ' cb-cron-weekday--active' : ''}`}
                    >
                      {label.slice(1)}
                    </div>
                  ))}
                </div>
                <div className="cb-cron-time-row">
                  <Select
                    value={customHour}
                    onChange={v => setCustomHour(v)}
                    className="cb-cron-time-select"
                    options={Array.from({ length: 24 }, (_, i) => ({ label: `${i.toString().padStart(2, '0')}`, value: i }))}
                  />
                  <Text className="cb-cron-colon">:</Text>
                  <Select
                    value={customMinute}
                    onChange={v => setCustomMinute(v)}
                    className="cb-cron-time-select"
                    options={[{ label: '00', value: 0 }, { label: '15', value: 15 }, { label: '30', value: 30 }, { label: '45', value: 45 }]}
                  />
                </div>
                <div className="cb-cron-preview">
                  <Tag color="blue">
                    {weekDays.length
                      ? `每周${weekDays.map(d => weekDayLabels[d]).join('、')} ${customHour}:${customMinute.toString().padStart(2, '0')}`
                      : '请选择星期几'}
                  </Tag>
                </div>
              </div>
            ),
          },
        ]}
      />
    </Modal>
  )
}


/* ------------------------------------------------------------------ */
/*                     分析设置 — 权重版本管理                        */
/* ------------------------------------------------------------------ */

function ContributorBoardSettingsPage() {
  const { message } = App.useApp()
  const can = usePermissions()
  const p = useChartPalette()
  const [activeSubTab, setActiveSubTab] = useState('current')
  const [activeVersion, setActiveVersion] = useState<ScoringVersion | null>(null)
  const [versions, setVersions] = useState<ScoringVersion[]>([])
  const [, setVersionsTotal] = useState(0)
  const [snapshots, setSnapshots] = useState<ScoreSnapshot[]>([])
  const [, setSnapshotsTotal] = useState(0)
  const [audits, setAudits] = useState<ScoreUpdateAudit[]>([])
  const [, setAuditsTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [calculating, setCalculating] = useState(false)
  const [aiCalculating, setAiCalculating] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [applying, setApplying] = useState<number | null>(null)
  const [settings, setSettings] = useState<SettingsType | null>(null)
  const [selectedForCompare, setSelectedForCompare] = useState<number | null>(null)
  const [comparingVersion, setComparingVersion] = useState<number | null>(null)
  const [compareResult, setCompareResult] = useState<VersionCompareResult | null>(null)
  const [selectedSnapshot, setSelectedSnapshot] = useState<ScoreSnapshot | null>(null)
  const [aiReporting, setAiReporting] = useState(false)
  const [reportLoading, setReportLoading] = useState(false)
  const [aiReports, setAiReports] = useState<AIReportListItem[]>([])
  const [selectedReport, setSelectedReport] = useState<AIReportDetailType | null>(null)
  const [manualWeights, setManualWeights] = useState<Record<string, number>>({})
  const canAnalyze = can('contributor.analyze')
  const canEdit = can('contributor.edit')
  const canPublish = can('contributor.publish')
  const canShare = can('contributor.share')
  const canExport = can('contributor.export')
  const [shareId, setShareId] = useState<number | null>(null)
  const [applyMode, setApplyMode] = useState<'draft' | 'apply' | null>(null)
  const [savingWeights, setSavingWeights] = useState(false)
  const [llmProviders, setLlmProviders] = useState<LLMProvider[]>([])
  const [modelSelectOpen, setModelSelectOpen] = useState(false)
  const [pendingAction, setPendingAction] = useState<'ai-weights' | 'ai-report' | null>(null)
  const [selectedModel, setSelectedModel] = useState<string | null>(null)
  const [comprehensivePdfOpen, setComprehensivePdfOpen] = useState(false)
  const [comprehensivePdfExporting, setComprehensivePdfExporting] = useState(false)
  const [pdfPeriodRange, setPdfPeriodRange] = useState<[dayjs.Dayjs | null, dayjs.Dayjs | null] | null>(null)
  const [pdfTopN, setPdfTopN] = useState(10)
  const [pdfQuadrantFilter, setPdfQuadrantFilter] = useState<string>('')

  useEffect(() => {
    loadAll().then()
    if (can('system.read') && canAnalyze) void loadLlmProviders()
  }, [can, canAnalyze])

  useEffect(() => {
    window.addEventListener('settings-updated', loadAll)
    return () => window.removeEventListener('settings-updated', loadAll)
  }, [])

  const loadAll = async () => {
    try {
      const [av, vs, ss, au, st, reports] = await Promise.all([
        getActiveScoringVersion().catch(() => null),
        listScoringVersions().catch(() => ({ versions: [], total: 0 })),
        listScoreSnapshots().catch(() => ({ snapshots: [], total: 0 })),
        listScoreAuditLogs().catch(() => ({ audits: [], total: 0 })),
        getContributorBoardSettings().catch(() => null),
        listAIReports({ skip: 0, limit: 50 }).catch(() => ({ reports: [], total: 0 })),
      ])
      setActiveVersion(av)
      setVersions(vs.versions)
      setVersionsTotal(vs.total)
      setSnapshots(ss.snapshots)
      setSnapshotsTotal(ss.total)
      setAudits(au.audits)
      setAuditsTotal(au.total)
      setSettings(st)
      setAiReports(reports.reports)
      if (st) {
        setManualWeights({ ...st.scoring_weights } as Record<string, number>)
      }
    } finally {
      setLoading(false)
    }
  }

  const loadLlmProviders = async () => {
    try {
      const providers = await getLLMProviders()
      setLlmProviders(providers)
    } catch {
      setLlmProviders([])
    }
  }

  const handleAutoWeights = async () => {
    try {
      setCalculating(true)
      const result = await calculateAutoWeights() as AutoWeightsResult
      // 自动创建版本记录
      await createScoringVersion({
        method: 'auto',
        weights: result.weights as Record<string, number>,
        data_summary: result.data_summary,
        confidence_score: result.confidence,
        description: `自动算权 (置信度: ${result.confidence.toFixed(2)})`,
        apply_immediately: false,
      })
      message.success(`自动算权完成 (置信度: ${result.confidence.toFixed(2)})，已创建新版本（草稿）`)
      await loadAll()
    } catch {
      message.error('自动算权失败')
    } finally {
      setCalculating(false)
    }
  }

  const handleAIWeightsClick = () => {
    setPendingAction('ai-weights')
    setSelectedModel(null)
    setModelSelectOpen(true)
  }

  const handleAIWeights = async (model: string | null, provider?: string | null) => {
    try {
      setAiCalculating(true)
      const result = await aiAnalyzeWeights({ model, provider }) as AutoWeightsResult
      const aiModel = result.data_summary?.ai_model || '默认'
      const aiAnalysis = result.data_summary?.ai_analysis || ''
      if (aiAnalysis) {
        const isMarkdown = /\n|^- |###|\*\*/.test(aiAnalysis)
        Modal.info({
          title: 'AI 评权分析结果',
          content: (
            <div className="cb-modal-scroll">
              {isMarkdown ? (
                <MarkdownRenderer content={aiAnalysis} />
              ) : (
                <Paragraph className="cb-pre-wrap">{aiAnalysis}</Paragraph>
              )}
            </div>
          ),
          width: 720,
          footer: null,
          closable: true,
        })
      }
      // 自动创建版本记录
      await createScoringVersion({
        method: 'ai',
        weights: result.weights as Record<string, number>,
        data_summary: result.data_summary,
        confidence_score: result.confidence,
        ai_prompt: result.data_summary?.ai_prompt,
        ai_response: aiAnalysis,
        ai_model: aiModel,
        description: `AI 评权 (模型: ${aiModel}, 置信度: ${result.confidence.toFixed(2)})`,
        apply_immediately: false,
      })
      message.success(`AI 评权完成 (置信度: ${result.confidence.toFixed(2)}, 模型: ${aiModel})，已创建新版本（草稿）`)
      await loadAll()
    } catch (e) {
      const msg = responseErrorText(e, 'msg') || 'AI 评权失败，请检查 LLM 配置'
      message.error(msg)
    } finally {
       setAiCalculating(false)
    }
  }

  const handleGenerateAIReportClick = () => {
    setPendingAction('ai-report')
    setSelectedModel(null)
    setModelSelectOpen(true)
  }

  const handleGenerateAIReport = async (model: string | null, provider?: string | null) => {
    try {
      setAiReporting(true)
      const report = await generateAIReport({ report_type: 'adhoc', model, provider }) as AIReportListItem
      message.success(`AI 综合分析报告生成成功 (报告: ${report.report_name})`)
      await loadAll()
    } catch (error) {
      const detail = isAxiosError<{ detail?: string | { message?: string; detail?: string; suggested_action?: string } }>(error)
        ? error.response?.data?.detail
        : undefined
      const msg = typeof detail === 'string' ? detail : detail?.message || detail?.detail
      message.error(msg || 'AI 报告生成失败，请检查 LLM 配置')
      if (typeof detail === 'object' && detail?.suggested_action) {
        message.warning(`建议：${detail.suggested_action}`)
      }
    } finally {
      setAiReporting(false)
    }
  }

  const handleLoadReportDetail = async (reportId: number) => {
    try {
      setReportLoading(true)
      const detail = await getAIReportDetail(reportId) as AIReportDetailType
      setSelectedReport(detail)
    } catch {
      message.error('加载报告详情失败')
    } finally {
      setReportLoading(false)
    }
  }

  const handleExportByVersion = async (versionId: number, _format: 'pdf') => {
    try {
      setExporting(true)
      const blob = await exportPdfByVersion(versionId)
      const filename = `contributor_report_${new Date().toISOString().slice(0, 10)}.pdf`
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
      message.success('PDF 报告导出成功')
    } catch {
      message.error('导出失败')
    } finally {
      setExporting(false)
    }
  }

  const handleExportComprehensivePdf = async () => {
    try {
      setComprehensivePdfExporting(true)
      const blob = await exportComprehensivePdf({
        period_start: pdfPeriodRange?.[0]?.format('YYYY-MM-DD') || null,
        period_end: pdfPeriodRange?.[1]?.format('YYYY-MM-DD') || null,
        top_n: pdfTopN,
        quadrant_filter: pdfQuadrantFilter || null,
      })
      const filename = `comprehensive_report_${new Date().toISOString().slice(0, 10)}.pdf`
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
      message.success('综合 PDF 报告导出成功')
      setComprehensivePdfOpen(false)
    } catch {
      message.error('导出综合 PDF 失败')
    } finally {
      setComprehensivePdfExporting(false)
    }
  }

  const handleExportReportPdf = async (reportId: number) => {
    try {
      const blob = await exportAIReportPdf(reportId)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `contributor_report_${reportId}_${new Date().toISOString().slice(0, 10)}.pdf`
      a.click()
      URL.revokeObjectURL(url)
      message.success('报告 PDF 导出成功')
    } catch {
      message.error('报告 PDF 导出失败')
    }
  }

  const handleRollback = async (versionId: number) => {
    try {
      setApplying(versionId)
      await rollbackScoringVersion(versionId)
      message.success('回滚成功，已重新计算所有分数')
      await loadAll()
    } catch {
      message.error('回滚失败')
    } finally {
      setApplying(null)
    }
  }

  const handleRecalculate = async () => {
    try {
      await recalculateScores()
      message.success('分数重算完成')
      await loadAll()
    } catch {
      message.error('重算失败')
    }
  }

  const handleCompare = async () => {
    if (!selectedForCompare || !comparingVersion || selectedForCompare === comparingVersion) return
    try {
      const result = await compareScoringVersions(selectedForCompare, comparingVersion)
      setCompareResult(result)
    } catch {
      message.error('对比失败')
    }
  }

  const handleConfirmSaveWeights = async (applyImmediately: boolean) => {
    if (!canEdit || (applyImmediately && !canPublish)) return
    try {
      setSavingWeights(true)
      const normalized = normalizeWeights(manualWeights)
      await createScoringVersion({
        method: 'manual',
        weights: normalized as Record<string, number>,
        description: '手动调整权重（归一化）',
        apply_immediately: applyImmediately,
      })
      if (applyImmediately) {
        message.success('权重修改已创建新版本并立即应用')
      } else {
        message.success('权重修改已保存为新版本（草稿），可在版本历史中应用生效')
      }
      setApplyMode(null)
      await loadAll()
    } catch {
      message.error('保存失败')
    } finally {
      setSavingWeights(false)
    }
  }

  const handleSaveWeights = () => {
    setApplyMode('draft')
  }

  if (loading) return <LoadingState label="正在加载分析设置..." />

  const enabledLlmProviders = llmProviders.filter(prov => prov.enabled && prov.api_key_configured)
  const versionSelectOptions = versions.map(v => ({
    label: `${v.version}（${METHOD_CONFIG[v.method]?.label || v.method}）`,
    value: v.id,
  }))

  const settingsTabItems = [
    {
      key: 'current',
      label: '当前权重',
      children: (
        <div>
          <div className="cb-subsection">
            <div className="cb-two-col-hairline">
              <div className="cb-col-pane">
                <div className="ws-section-header ws-section-header--plain">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">生效版本信息</div>
                  </div>
                </div>
                {activeVersion ? (
                  <Descriptions column={1} size="small" className="cb-descriptions">
                    <Descriptions.Item label="版本">{activeVersion.version}</Descriptions.Item>
                    <Descriptions.Item label="确定方式">
                      <Tag color={METHOD_CONFIG[activeVersion.method]?.color || 'default'}>
                        {METHOD_CONFIG[activeVersion.method]?.emoji || ''} {METHOD_CONFIG[activeVersion.method]?.label || activeVersion.method}
                      </Tag>
                    </Descriptions.Item>
                    <Descriptions.Item label="置信度">
                      {activeVersion.confidence_score ? (
                        <ConfidenceBullet
                          ratio={activeVersion.confidence_score}
                          width={140}
                          tone="brand"
                          ariaLabel="权重版本置信度"
                        />
                      ) : EMPTY_CELL}
                    </Descriptions.Item>
                    <Descriptions.Item label="操作人">{activeVersion.activated_by || EMPTY_CELL}</Descriptions.Item>
                    <Descriptions.Item label="生效时间">{formatTimezone(activeVersion.activated_at) || EMPTY_CELL}</Descriptions.Item>
                    <Descriptions.Item label="说明">{activeVersion.description || EMPTY_CELL}</Descriptions.Item>
                  </Descriptions>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无生效版本" className="cb-empty-pad" />
                )}
              </div>

              <div className="cb-col-pane">
                <div className="ws-section-header ws-section-header--plain">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">权重配置</div>
                  </div>
                </div>
                {activeVersion ? (() => {
                  const entries = Object.entries(activeVersion.weights)
                    .map(([k, v]) => [k, v as number] as [string, number])
                    .sort((a, b) => b[1] - a[1])
                  const maxVal = Math.max(...entries.map(([, v]) => Math.abs(v)), 0)
                  return (
                    <div className="cb-weight-list">
                      {entries.map(([key, value]) => (
                        <div key={key} className="cb-weight-row">
                          <Text className="cb-weight-label">
                            {WEIGHT_LABELS[key as keyof typeof WEIGHT_LABELS] || LEGACY_WEIGHT_LABELS[key] || key}
                          </Text>
                          <div className="cb-weight-track">
                            <div
                              className="cb-weight-fill"
                              style={{ width: `${maxVal > 0 ? (Math.abs(value) / maxVal) * 100 : 0}%` }}
                            />
                          </div>
                          <Text className="cb-weight-value">
                            {typeof value === 'number' ? `${(value * 100).toFixed(1)}%` : value}
                          </Text>
                        </div>
                      ))}
                    </div>
                  )
                })() : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} className="cb-empty-pad" />}
              </div>
            </div>
          </div>

          <div className="cb-subsection">
            <div className="cb-two-col-hairline">
              <div className="cb-col-pane">
                <Space wrap>
                  {canAnalyze && canEdit && (<Button type="primary" onClick={handleAutoWeights} loading={calculating}>
                    自动算权
                  </Button>)}
                  {canAnalyze && canEdit && (<Button onClick={handleAIWeightsClick} loading={aiCalculating} className="cb-accent-soft-btn">
                    AI 评权
                  </Button>)}
                  {canEdit && (<Button onClick={handleRecalculate} danger ghost>
                    仅重算分数
                  </Button>)}
                  {canAnalyze && (<Button onClick={handleGenerateAIReportClick} loading={aiReporting} type="primary">
                    📑 AI 综合报告
                  </Button>)}
                </Space>
                <div className="cb-helper-copy">
                  自动算权基于熵权法，AI 评权调用大模型分析数据分布，AI 综合报告生成多周期决策分析
                </div>
              </div>
              <div className="cb-col-pane">
                <Space wrap>
                  <Text strong>当前版本</Text>
                  {activeVersion?.version ? <Tag color="green">{activeVersion.version}</Tag> : EMPTY_CELL}
                  {activeVersion && (
                    <Tag color={METHOD_CONFIG[activeVersion.method]?.color}>
                      {METHOD_CONFIG[activeVersion.method]?.emoji} {METHOD_CONFIG[activeVersion.method]?.label}
                    </Tag>
                  )}
                </Space>
                <div className="cb-helper-copy">
                  {activeVersion?.activated_at ? `生效于 ${activeVersion.activated_at.slice(0, 10)}` : '尚未生效'}
                </div>
              </div>
            </div>
          </div>

          {settings && (
            <div className="cb-subsection">
              <div className="ws-section-header ws-section-header--plain">
                <div className="ws-section-header__copy">
                  <div className="ws-section-title">手动调整权重</div>
                </div>
                <div className="ws-section-actions">
                  <Text type="secondary" className="cb-meta-text">
                    * 量纲：绝对分值（0-100 分制），所有维度建议合计≈100
                  </Text>
                </div>
              </div>
              <Row gutter={[20, 14]}>
                {WEIGHT_DIMENSIONS.map(dw => (
                  <Col xs={24} md={12} key={dw.key}>
                    <div className="cb-slider-header">
                      <Text className="cb-slider-label">{dw.label}权重</Text>
                      <Text strong className="cb-slider-value">
                        {manualWeights[dw.key]?.toFixed(2) ?? settings.scoring_weights[dw.key]}
                      </Text>
                    </div>
                    <Slider
                      value={manualWeights[dw.key] ?? settings.scoring_weights[dw.key]}
                      min={dw.min}
                      max={dw.max}
                      step={dw.step}
                      onChange={v => setManualWeights(prev => ({ ...prev, [dw.key]: v }))}
                      tooltip={{ formatter: (val) => `${val}` }}
                    />
                  </Col>
                ))}
              </Row>
              {canEdit && (<div className="cb-save-bar">
                <Button type="primary" onClick={handleSaveWeights}>
                  保存修改 — 创建新版本
                </Button>
                <Text className="cb-meta-text">
                  保存后将创建新的手动权重版本（草稿），可在版本历史中应用生效
                </Text>
              </div>)}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'versions',
      label: '版本历史',
      children: (
        <div>
          <div className="cb-inline-toolbar">
            <Space wrap>
              <Text type="secondary">基准版本</Text>
              <Select
                value={selectedForCompare}
                placeholder="请选择基准版本"
                allowClear
                className="cb-version-select"
                options={versionSelectOptions}
                onChange={v => setSelectedForCompare(v)}
              />
              <Text type="secondary">对比版本</Text>
              <Select
                value={comparingVersion}
                placeholder="请选择对比版本"
                allowClear
                className="cb-version-select"
                options={versionSelectOptions}
                onChange={v => setComparingVersion(v)}
              />
              <Button type="primary" onClick={handleCompare}>开始对比</Button>
            </Space>
          </div>

          {compareResult && (
            <div className="cb-subsection">
              <div className="ws-section-header ws-section-header--plain">
                <div className="ws-section-header__copy">
                  <div className="ws-section-title">
                    {`对比: ${compareResult.version_a.version} vs ${compareResult.version_b.version}`}
                  </div>
                </div>
                <div className="ws-section-actions">
                  <Button size="small" onClick={() => setCompareResult(null)}>关闭</Button>
                </div>
              </div>
              <Descriptions column={4} size="small" className="cb-descriptions">
                {Object.entries(compareResult.weight_diff).map(([key, diff]) => (
                  <Descriptions.Item key={key} label={WEIGHT_LABELS[key as keyof typeof WEIGHT_LABELS] || key}>
                    {diff.from} → {diff.to} ({diff.change_pct > 0 ? '+' : ''}{diff.change_pct.toFixed(1)}%)
                  </Descriptions.Item>
                ))}
              </Descriptions>
              {compareResult.score_impact?.quadrant_changes && compareResult.score_impact.quadrant_changes.length > 0 && (
                <div className="cb-helper-copy">
                  <Text strong>象限变动 ({compareResult.score_impact.quadrant_changes.length} 人):</Text>
                  <div className="cb-sort-rules-tags">
                    {compareResult.score_impact.quadrant_changes.map((c, i: number) => (
                      <Tag key={i}>{c.login}: {c.from} → {c.to}</Tag>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {versions.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无版本记录" className="cb-empty-pad" />
          ) : (
            <Timeline
              className="cb-timeline"
              items={versions.map(v => ({
                color: v.status === 'active' ? 'green' : 'gray',
                children: (
                  <div className="cb-timeline-entry">
                    <div className="cb-timeline-header">
                      <Space wrap size={8}>
                        <Text strong className="cb-version-name">{v.version}</Text>
                        <Tag color={v.status === 'active' ? 'green' : v.status === 'draft' ? 'orange' : 'default'}>
                          {v.status === 'active' ? '生效中' : v.status === 'draft' ? '草稿' : '已归档'}
                        </Tag>
                        <Tag color={METHOD_CONFIG[v.method]?.color || 'default'}>
                          {METHOD_CONFIG[v.method]?.emoji || ''} {METHOD_CONFIG[v.method]?.label || v.method}
                        </Tag>
                        {v.confidence_score != null && (
                          <Text type="secondary" className="cb-tabular">置信度 {v.confidence_score.toFixed(2)}</Text>
                        )}
                      </Space>
                      <Space size="small" className="cb-version-actions">
                        {canPublish && v.status !== 'active' && (
                          <Button
                            size="small"
                            className="cb-apply-btn"
                            onClick={() => handleRollback(v.id)}
                            loading={applying === v.id}
                          >
                            {v.status === 'draft' ? '应用' : '回滚'}
                          </Button>
                        )}
                        {canExport && (<Button size="small" type="link" onClick={() => handleExportByVersion(v.id, 'pdf')}>导出 PDF</Button>)}
                        {can('contributor.snapshot') && (<Button size="small" type="link" onClick={() => generateScoreSnapshot(v.id).then(r => { if (r) { message.success('快照生成成功'); loadAll(); } })}>生成快照</Button>)}
                      </Space>
                    </div>
                    <div className="cb-timeline-meta">
                      创建人：{v.created_by || '系统'}
                      <span className="cb-meta-sep">·</span>
                      创建时间：{formatTimezone(v.created_at) || '—'}
                      {v.description && (
                        <>
                          <span className="cb-meta-sep">·</span>
                          说明：{v.description}
                        </>
                      )}
                    </div>
                    {v.ai_response ? (() => {
                      const isMarkdown = /\n|^- |###|\*\*/.test(v.ai_response)
                      const preview = v.ai_response.slice(0, 80)
                      const hasMore = v.ai_response.length > 80
                      return (
                        <div className="cb-callout-inline">
                          <div className="cb-callout-header">
                            <Text strong className="cb-meta-text">AI 分析</Text>
                            <Button
                              type="link"
                              size="small"
                              onClick={() => {
                                Modal.info({
                                  title: `AI 分析 — ${v.version}`,
                                  width: 720,
                                  content: (
                                    <div className="cb-modal-scroll">
                                      {isMarkdown ? (
                                        <MarkdownRenderer content={v.ai_response!} />
                                      ) : (
                                        <Paragraph className="cb-pre-wrap">{v.ai_response}</Paragraph>
                                      )}
                                    </div>
                                  ),
                                  footer: null,
                                  closable: true,
                                })
                              }}
                            >
                              查看详情 →
                            </Button>
                          </div>
                          <div className="cb-callout-body">
                            {preview}{hasMore ? '…' : ''}
                          </div>
                        </div>
                      )
                    })() : null}
                  </div>
                ),
              }))}
            />
          )}
        </div>
      ),
    },
    {
      key: 'snapshots',
      label: '分数快照',
      children: (
        <div>
          <div className="cb-subsection">
            <div className="ws-section-header ws-section-header--plain">
              <div className="ws-section-header__copy">
                <div className="ws-section-title">快照记录</div>
              </div>
              <div className="ws-section-actions">
                {canExport && (<Button size="small" onClick={() => activeVersion && handleExportByVersion(activeVersion.id, 'pdf')} loading={exporting}>
                  导出 PDF（当前版本）
                </Button>)}
              </div>
            </div>
            <Table
              dataSource={snapshots}
              rowKey="id"
              size="middle"
              scroll={{ x: 'max-content' }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无快照记录" /> }}
              pagination={{ pageSize: 10, showSizeChanger: true, showTotal: t => `共 ${t} 条` }}
              columns={[
                { title: '快照时间', width: 190, render: (r: ScoreSnapshot) => formatTimezone(r.created_at) || r.snapshot_date || EMPTY_CELL },
                { title: '所属版本', width: 120, render: (r: ScoreSnapshot) => versions.find(v => v.id === r.version_id)?.version || EMPTY_CELL },
                { title: '贡献者数', dataIndex: 'contributor_count', width: 110, align: 'right' as const, onCell: tabularCell, render: (v: number) => <Text strong>{v ?? 0}</Text> },
                { title: '分数均值', width: 110, align: 'right' as const, onCell: tabularCell, render: (r: ScoreSnapshot) => r.statistics?.score_mean != null ? <Text strong>{r.statistics.score_mean.toFixed(1)}</Text> : EMPTY_CELL },
                { title: '操作人', dataIndex: 'created_by', width: 120, render: (v: string | null) => v || <Text type="secondary">系统</Text> },
                {
                  title: '操作',
                  width: 90,
                  render: (r: ScoreSnapshot) => (
                    <Button size="small" type="link" onClick={() => setSelectedSnapshot(r)}>查看详情</Button>
                  ),
                },
              ]}
            />
          </div>

          {selectedSnapshot && (
            <div className="cb-subsection">
              <div className="ws-section-header ws-section-header--plain">
                <div className="ws-section-header__copy">
                  <div className="ws-section-title">{`快照 ${selectedSnapshot.snapshot_date}`}</div>
                </div>
                <div className="ws-section-actions">
                  <Button size="small" onClick={() => setSelectedSnapshot(null)}>关闭</Button>
                </div>
              </div>
              <Descriptions column={3} size="small" className="cb-descriptions">
                <Descriptions.Item label="贡献者数">{selectedSnapshot.contributor_count}</Descriptions.Item>
                <Descriptions.Item label="分数均值">
                  {selectedSnapshot.statistics?.score_mean != null ? selectedSnapshot.statistics.score_mean.toFixed(1) : EMPTY_CELL}
                </Descriptions.Item>
                <Descriptions.Item label="四象限分布">
                  {selectedSnapshot.statistics?.quadrant_distribution ? (
                    Object.entries(selectedSnapshot.statistics.quadrant_distribution as Record<string, number>).map(([k, v]) => (
                      <Tag key={k} color={quadrantTagColors[k] || 'default'}>
                        {quadrantLabels[k] || k}: {v}
                      </Tag>
                    ))
                  ) : EMPTY_CELL}
                </Descriptions.Item>
              </Descriptions>
              <div className="cb-subsection">
                <Table
                  dataSource={selectedSnapshot.scores}
                  rowKey="login"
                  size="small"
                  scroll={{ x: 'max-content' }}
                  pagination={{ pageSize: 10 }}
                  columns={[
                    { title: '用户', dataIndex: 'login', width: 180 },
                    { title: '分数', dataIndex: 'score', width: 100, align: 'right' as const, onCell: tabularCell, sorter: (a, b) => a.score - b.score, render: (v: number) => Number(v).toFixed(2) },
                    { title: '错误分', dataIndex: 'error_score', width: 100, align: 'right' as const, onCell: tabularCell },
                    { title: '象限', dataIndex: 'quadrant', width: 100, render: (q: string) => <Tag color={quadrantTagColors[q] || 'default'}>{quadrantLabels[q] || q}</Tag> },
                  ]}
                />
              </div>
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'audit',
      label: '审计日志',
      children: (
        <div>
          <div className="ws-section-header ws-section-header--plain">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">操作审计</div>
            </div>
          </div>
          <Table
            dataSource={audits}
            rowKey="id"
            size="middle"
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无审计记录" /> }}
            pagination={{ pageSize: 10, showSizeChanger: true, showTotal: t => `共 ${t} 条` }}
            expandable={{
              rowExpandable: (r: ScoreUpdateAudit) => !!(r.weight_diff && Object.keys(r.weight_diff).length),
              expandedRowRender: (r: ScoreUpdateAudit) => {
                const entries = Object.entries(r.weight_diff || {})
                return (
                  <div className="cb-audit-diff">
                    <div className="cb-audit-diff-header">
                      <Text strong className="cb-body-text">权重变动明细</Text>
                      <Text type="secondary" className="cb-meta-text">共 {entries.length} 个维度</Text>
                    </div>
                    <div className="cb-audit-diff-grid">
                      {entries.map(([key, d]) => {
                        const change = Number(d.change) * 100
                        const up = change > 0.001
                        const down = change < -0.001
                        return (
                          <div key={key} className="cb-audit-diff-row">
                            <Text className="cb-body-text">
                              {WEIGHT_LABELS[key as keyof typeof WEIGHT_LABELS] || LEGACY_WEIGHT_LABELS[key] || key}
                            </Text>
                            <Space size={8} className="cb-tabular">
                              <Text type="secondary" className="cb-meta-text">{Number(d.from).toFixed(1)}%</Text>
                              <span className="cb-empty-cell">→</span>
                              <Text className="cb-meta-text">{Number(d.to).toFixed(1)}%</Text>
                              <Tag color={up ? 'red' : down ? 'green' : 'default'} className="cb-audit-delta-tag">
                                {up ? '+' : ''}{change.toFixed(1)}%
                              </Tag>
                            </Space>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              },
            }}
            columns={[
              {
                title: '操作',
                dataIndex: 'action',
                width: 130,
                render: (a: string) => {
                  const map: Record<string, { color: string; label: string }> = {
                    create_version: { color: 'blue', label: '创建版本' },
                    apply_version: { color: 'green', label: '应用版本' },
                    rollback_version: { color: 'orange', label: '回滚版本' },
                    generate_snapshot: { color: 'purple', label: '生成快照' },
                  }
                  const info = map[a] || { color: 'default', label: a }
                  return <Tag color={info.color}>{info.label}</Tag>
                },
              },
              { title: '操作人', dataIndex: 'created_by', width: 120, render: (v: string | null) => v || <Text type="secondary">系统</Text> },
              {
                title: '详情',
                dataIndex: 'summary',
                ellipsis: true,
                render: (v: string | null, r: ScoreUpdateAudit) =>
                  v || <Text type="secondary">版本 {versions.find(x => x.id === r.version_id)?.version || r.version_id || '—'} 的操作记录</Text>,
              },
              {
                title: '最大变动',
                dataIndex: 'max_weight_shift',
                width: 110,
                align: 'right' as const,
                onCell: tabularCell,
                render: (v: number | null) => v != null
                  ? <Tag color={v > 30 ? 'red' : v > 15 ? 'orange' : 'green'}>{v.toFixed(1)}%</Tag>
                  : EMPTY_CELL,
              },
              { title: '时间', dataIndex: 'created_at', render: (v: string) => formatTimezone(v) || EMPTY_CELL, width: 180 },
            ]}
          />
        </div>
      ),
    },
    {
      key: 'ai-report',
      label: 'AI 综合报告',
      children: (
        <div>
          <div className="cb-subsection">
            <div className="ws-section-header ws-section-header--plain">
              <div className="ws-section-header__copy">
                <div className="ws-section-title">生成 AI 综合分析报告</div>
                <div className="ws-section-subtitle">
                  基于多周期四象限数据，调用大模型生成团队健康度分析和决策建议
                </div>
              </div>
              <div className="ws-section-actions">
                {canExport && (<Button icon={<FilePdfOutlined className="cb-brand-text" />} onClick={() => setComprehensivePdfOpen(true)}>
                  导出综合 PDF
                </Button>)}
                {canAnalyze && (<Button type="primary" onClick={handleGenerateAIReportClick} loading={aiReporting}>
                  生成新报告
                </Button>)}
              </div>
            </div>
          </div>

          <div className="cb-subsection cb-relative" aria-busy={reportLoading}>
            {reportLoading && <RefreshProgress label="正在加载报告详情" />}
            {selectedReport ? (
              <div>
                <div className="cb-report-topbar">
                  <Button size="small" onClick={() => setSelectedReport(null)}>
                    ← 返回列表
                  </Button>
                  <Space>
                    {canExport && (<Button size="small" icon={<FilePdfOutlined />} onClick={() => handleExportReportPdf(selectedReport.id)}>
                      导出 PDF
                    </Button>)}
                    {canShare && (<Button size="small" icon={<ShareAltOutlined />} onClick={() => setShareId(selectedReport.id)}>
                      管理分享
                    </Button>)}
                  </Space>
                </div>

                {selectedReport.quality_status === 'degraded' && (
                  <Alert
                    type="warning"
                    showIcon
                    className="cb-form-field-block"
                    message="报告为降级生成"
                    description={
                      `模型输出未通过完整性校验，本报告由统计快照确定性生成，结论仅作参考。` +
                      (selectedReport.quality_issues?.length
                        ? ` 质量问题：${selectedReport.quality_issues.join('、')}`
                        : '')
                    }
                  />
                )}

                <Descriptions column={3} size="small" className="cb-descriptions">
                  <Descriptions.Item label="报告名称">
                    <Text strong>{selectedReport.report_name}</Text>
                  </Descriptions.Item>
                  <Descriptions.Item label="报告类型">
                    <Tag>{selectedReport.report_type || 'adhoc'}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="模型">
                    {selectedReport.llm_model ? <Tag color="purple">{selectedReport.llm_model}</Tag> : EMPTY_CELL}
                  </Descriptions.Item>
                  <Descriptions.Item label="置信度">
                    {selectedReport.confidence_overall != null ? (
                      <ConfidenceBullet
                        ratio={selectedReport.confidence_overall}
                        width={140}
                        tone="auto"
                        ariaLabel="报告置信度"
                      />
                    ) : EMPTY_CELL}
                  </Descriptions.Item>
                  <Descriptions.Item label="操作人">
                    {selectedReport.generated_by || EMPTY_CELL}
                  </Descriptions.Item>
                  <Descriptions.Item label="生成时间">
                    {formatTimezone(selectedReport.generated_at) || EMPTY_CELL}
                  </Descriptions.Item>
                </Descriptions>

                <div className="cb-report-badges">
                  {selectedReport.risk_level && (
                    <Tag
                      color={selectedReport.risk_level === 'low' ? 'green' : selectedReport.risk_level === 'medium' ? 'orange' : 'red'}
                      className="cb-risk-tag"
                    >
                      风险等级: {selectedReport.risk_level === 'low' ? '低' : selectedReport.risk_level === 'medium' ? '中' : '高'}
                    </Tag>
                  )}
                  {selectedReport.confidence_overall != null && (
                    <div className="cb-confidence-meter">
                      <Text type="secondary" className="cb-body-text">置信度</Text>
                      <ConfidenceBullet
                        ratio={selectedReport.confidence_overall}
                        width={124}
                        tone="auto"
                        ariaLabel="报告综合置信度"
                      />
                    </div>
                  )}
                </div>

                {selectedReport.executive_summary && (
                  <Alert
                    message="Executive Summary"
                    description={selectedReport.executive_summary}
                    type="info"
                    showIcon
                    className="cb-form-field-block"
                  />
                )}

                {(() => {
                  const dimensions: Array<{ key: string; title: string; icon: React.ReactNode; color: string; tagColor: string; data?: AIAnalysisDimension | null }> = [
                    { key: 'team_health', title: '团队健康度', icon: <HeartOutlined />, color: 'var(--brand-text, var(--brand-700))', tagColor: 'processing', data: selectedReport.team_health },
                    { key: 'core_contributors', title: '核心贡献者', icon: <TeamOutlined />, color: 'var(--status-success)', tagColor: 'success', data: selectedReport.core_contributors },
                    { key: 'new_contributors', title: '新晋贡献者', icon: <RocketOutlined />, color: 'var(--info-text, var(--brand-text, var(--brand-700)))', tagColor: 'blue', data: selectedReport.new_contributors },
                    { key: 'improvement_areas', title: '改进方向', icon: <WarningOutlined />, color: 'var(--status-warning)', tagColor: 'warning', data: selectedReport.improvement_areas },
                  ]
                  const visibleDims = dimensions.filter(d => d.data?.content)
                  return visibleDims.length > 0 ? (
                    <div className="cb-subsection">
                      <div className="cb-report-dims-grid">
                        {visibleDims.map(dim => (
                          <div key={dim.key} className="cb-report-dim" style={{ borderTopColor: dim.color }}>
                            <div className="cb-report-dim-title" style={{ color: dim.color }}>
                              {dim.icon}
                              <span>{dim.title}</span>
                            </div>
                            {dim.data!.metrics && Object.keys(dim.data!.metrics).length > 0 && (
                              <div className="cb-report-dim-metrics">
                                {Object.entries(dim.data!.metrics).map(([mk, mv]) => (
                                  <Tag key={mk} color={dim.tagColor} className="cb-tabular">
                                    {mk}: <Text strong className="cb-body-text">{typeof mv === 'number' ? mv : String(mv)}</Text>
                                  </Tag>
                                ))}
                              </div>
                            )}
                            <MarkdownRenderer content={dim.data!.content} maxHeight={200} />
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null
                })()}

                {selectedReport.top_contributors && selectedReport.top_contributors.length > 0 && (
                  <div className="cb-subsection">
                    <div className="ws-section-header ws-section-header--plain">
                      <div className="ws-section-header__copy">
                        <div className="ws-section-title">
                          <TrophyOutlined /> Top {selectedReport.top_contributors.length} 贡献者明细
                        </div>
                      </div>
                    </div>
                    <Table
                      dataSource={selectedReport.top_contributors}
                      rowKey="login"
                      size="small"
                      scroll={{ x: 'max-content' }}
                      pagination={false}
                      columns={[
                        {
                          title: '排名', width: 60, align: 'center' as const, onCell: tabularCell,
                          render: (_: unknown, __: AITopContributor, idx: number) => (
                            <Text strong className={idx < 3 ? 'cb-warning-text' : 'cb-empty-cell'}>#{idx + 1}</Text>
                          ),
                        },
                        { title: '用户', dataIndex: 'login', width: 150, render: (v: string) => <Text strong>{v}</Text> },
                        {
                          title: '分数', dataIndex: 'score', width: 80, align: 'right' as const, onCell: tabularCell,
                          render: (v: number) => (
                            <Text strong className={v >= 70 ? 'cb-success-text' : v >= 40 ? 'cb-brand-text' : 'cb-warning-text'}>
                              {v}
                            </Text>
                          ),
                        },
                        {
                          title: '较上期', dataIndex: 'score_change', width: 110, align: 'right' as const, onCell: tabularCell,
                          render: (v: number | null, r: AITopContributor) => {
                            if (v == null) return EMPTY_CELL
                            const rank = (r as AITopContributor & { rank_change?: number | null }).rank_change
                            return (
                              <div className="cb-login-cell">
                                <Text className={v > 0 ? 'cb-success-text cb-meta-text' : v < 0 ? 'cb-danger-text cb-meta-text' : 'cb-meta-text'}>
                                  {v > 0 ? '+' : ''}{v.toFixed(2)} 分
                                </Text>
                                {rank != null && rank !== 0 && (
                                  <Text type="secondary" className="cb-meta-text">
                                    排名 {rank > 0 ? `↑${rank}` : `↓${Math.abs(rank)}`}
                                  </Text>
                                )}
                              </div>
                            )
                          },
                        },
                        {
                          title: '象限', dataIndex: 'quadrant', width: 100,
                          render: (q: string) => q ? <Tag color={quadrantTagColors[q] || 'default'}>{quadrantLabels[q] || q}</Tag> : EMPTY_CELL,
                        },
                        { title: 'PR', dataIndex: 'pr_merged', width: 60, align: 'right' as const, onCell: tabularCell, render: (v: number | null) => v ?? EMPTY_CELL },
                        { title: '提交', dataIndex: 'commit_count', width: 60, align: 'right' as const, onCell: tabularCell, render: (v: number | null) => v ?? EMPTY_CELL },
                        { title: 'AI 客观评价', dataIndex: 'evaluation', ellipsis: true },
                      ]}
                    />
                  </div>
                )}

                {selectedReport.quadrant_analysis && (() => {
                  const qa = selectedReport.quadrant_analysis
                  const rows = qa.quadrants ? Object.entries(qa.quadrants).map(([k, v]) => (
                    { key: k, quadrant: quadrantLabels[k] || k, count: v as number, pct: qa.total ? `${((v as number) / qa.total * 100).toFixed(1)}%` : '—' }
                  )) : []
                  const trends: Array<{ period: string; distribution: Record<string, number> }> = qa.trends || []
                  return (
                    <div className="cb-subsection">
                      <div className="ws-section-header ws-section-header--plain">
                        <div className="ws-section-header__copy">
                          <div className="ws-section-title">四象限分析</div>
                        </div>
                      </div>
                      {qa.summary && <MarkdownRenderer content={qa.summary} />}
                      {rows.length > 0 && (
                        <Table
                          dataSource={rows}
                          rowKey="key"
                          size="small"
                          scroll={{ x: 'max-content' }}
                          pagination={false}
                          columns={[
                            { title: '象限', dataIndex: 'quadrant', render: (v: string, r) => <Tag color={quadrantTagColors[r.key] || 'default'}>{v}</Tag> },
                            { title: '人数', dataIndex: 'count', align: 'right' as const, onCell: tabularCell },
                            { title: '占比', dataIndex: 'pct', align: 'right' as const, onCell: tabularCell },
                          ]}
                        />
                      )}
                      {trends.length > 1 && (
                        <div className="cb-helper-copy">
                          <Text strong className="cb-body-text">趋势变化</Text>
                          {trends.map((t, i) => {
                            const qColors = getQuadrantChartColors(p)
                            const orderedKeys = [
                              ...quadOrder.filter((k) => k in t.distribution),
                              ...Object.keys(t.distribution).filter((k) => !quadOrder.includes(k)),
                            ]
                            const segments = orderedKeys.map((qkey) => ({
                              key: qkey,
                              label: quadrantLabels[qkey] || qkey,
                              value: Number(t.distribution[qkey] || 0),
                              color: qColors[qkey] || p.neutral,
                            }))
                            return (
                              <div key={i} className="cb-trend-row">
                                <Text type="secondary" className="cb-trend-period">{t.period}</Text>
                                <div className="cb-trend-bars">
                                  <SegmentedRatioBar
                                    segments={segments}
                                    height={18}
                                    ariaLabel={`${t.period} 四象限人数占比`}
                                  />
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })()}

                {selectedReport.recommendations && selectedReport.recommendations.length > 0 && (
                  <div className="cb-subsection">
                    <div className="ws-section-header ws-section-header--plain">
                      <div className="ws-section-header__copy">
                        <div className="ws-section-title">决策建议</div>
                      </div>
                    </div>
                    <div className="cb-recommendation-list">
                      {selectedReport.recommendations.map((rec, i) => {
                        const text = typeof rec === 'string' ? rec : (rec?.description || rec?.title || JSON.stringify(rec))
                        const isMarkdown = /\n|^- |\*\*|###/.test(text)
                        return (
                          <div key={i} className="cb-recommendation-item">
                            <span className="cb-recommendation-index">{String(i + 1).padStart(2, '0')}</span>
                            <div className="cb-recommendation-body">
                              {isMarkdown ? (
                                <MarkdownRenderer content={text} />
                              ) : (
                                <Text className="cb-body-text">{text}</Text>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                {selectedReport.report_content && (
                  <div className="cb-subsection">
                    <div className="ws-section-header ws-section-header--plain">
                      <div className="ws-section-header__copy">
                        <div className="ws-section-title">完整报告正文</div>
                      </div>
                    </div>
                    <MarkdownRenderer content={selectedReport.report_content} maxHeight={800} />
                  </div>
                )}
              </div>
            ) : (
              <Table
                dataSource={aiReports}
                rowKey="id"
                size="small"
                scroll={{ x: 'max-content' }}
                locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 AI 综合报告" /> }}
                pagination={{ pageSize: 10 }}
                columns={[
                  { title: '报告名称', dataIndex: 'report_name', width: 200 },
                  { title: '类型', dataIndex: 'report_type', width: 100 },
                  {
                    title: '置信度',
                    dataIndex: 'confidence_overall',
                    width: 136,
                    render: (v: number | null) => v != null
                      ? <ConfidenceBullet ratio={v} width={112} tone="auto" ariaLabel="AI 报告置信度" />
                      : EMPTY_CELL,
                  },
                  { title: '模型', dataIndex: 'llm_model', width: 120, render: (v: string | null) => v || EMPTY_CELL },
                  { title: '操作人', dataIndex: 'generated_by', width: 100, render: (v: string | null) => v || EMPTY_CELL },
                  { title: '生成时间', render: (_: unknown, r: AIReportListItem) => formatTimezone(r.generated_at) || EMPTY_CELL, width: 180 },
                  {
                    title: '操作',
                    render: (_: unknown, r: AIReportListItem) => (
                      <Space size={4}>
                        <Button size="small" type="link" onClick={() => handleLoadReportDetail(r.id)}>查看</Button>
                        {canExport && (<Button size="small" type="link" onClick={() => handleExportReportPdf(r.id)}>导出 PDF</Button>)}
                        {canShare && (<Button size="small" type="link" onClick={() => setShareId(r.id)}>分享</Button>)}
                      </Space>
                    ),
                    width: 220,
                  },
                ]}
              />
            )}
          </div>
        </div>
      ),
    },
  ]

  return (
    <section className="ws-section-card cb-settings-shell cb-relative" aria-busy={calculating}>
      {calculating && <RefreshProgress label="正在计算权重" />}
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <div className="ws-section-title">
            <SettingOutlined className="cb-brand-text" />
            <span>贡献者分析设置</span>
          </div>
        </div>
      </div>
      <div className="ws-section-body">
        <Tabs activeKey={activeSubTab} onChange={setActiveSubTab} items={settingsTabItems} />
      </div>

      {canShare && shareId !== null && (
        <ContributorReportShareDialog reportId={shareId} canDownload={canExport} onClose={() => setShareId(null)} />
      )}
      <Modal
        title="确认保存权重"
        open={applyMode !== null}
        onCancel={() => setApplyMode(null)}
        footer={[
          <Button key="draft" onClick={() => void handleConfirmSaveWeights(false)}>仅创建（草稿）</Button>,
          canPublish && <Button key="apply" type="primary" onClick={() => void handleConfirmSaveWeights(true)} loading={savingWeights}>
            立即应用
          </Button>,
        ]}
      >
        <div className="cb-form-field-block">
          <Radio.Group value={applyMode} onChange={e => setApplyMode(e.target.value)}>
            <Radio.Button value="draft">仅创建 — 新版本保存为草稿，不立即生效</Radio.Button>
            {canPublish && (<Radio.Button value="apply">立即应用 — 新版本立即生效，自动重算所有分数</Radio.Button>)}
          </Radio.Group>
        </div>
        {applyMode === 'draft' ? (
          <Alert message="仅创建" description="新版本将保存为草稿状态，不会立即生效。您可以在「版本历史」Tab 中对比和应用。" type="info" showIcon />
        ) : (
          <Alert message="立即应用" description="新版本将立即成为生效版本，当前版本将被归档。系统将自动重算所有贡献者的分数并生成快照。" type="warning" showIcon />
        )}
      </Modal>

      <Modal
        title={pendingAction === 'ai-weights' ? '选择 AI 模型 - AI 评权' : '选择 AI 模型 - 生成报告'}
        open={modelSelectOpen}
        onCancel={() => setModelSelectOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setModelSelectOpen(false)}>取消</Button>,
          <Button
            key="confirm"
            type="primary"
            loading={pendingAction === 'ai-weights' ? aiCalculating : aiReporting}
            disabled={!selectedModel && llmProviders.length > 0}
            onClick={() => {
              setModelSelectOpen(false)
              let parsedModel: string | null = null
              let parsedProvider: string | null = null
              if (selectedModel) {
                const sep = selectedModel.lastIndexOf('::')
                parsedProvider = sep > 0 ? selectedModel.slice(0, sep) : null
                parsedModel = sep > 0 ? selectedModel.slice(sep + 2) : selectedModel
              }
              if (pendingAction === 'ai-weights') {
                handleAIWeights(parsedModel, parsedProvider)
              } else if (pendingAction === 'ai-report') {
                handleGenerateAIReport(parsedModel, parsedProvider)
              }
            }}
          >
            确认执行
          </Button>,
        ]}
      >
        <div className="cb-form-field-block">
          <Text type="secondary">选择一个可用的大模型执行操作。未选择时将使用系统默认激活的模型。</Text>
        </div>
        {llmProviders.length === 0 ? (
          <Alert
            message="无可用的 LLM 提供商"
            description="请先在「系统配置 → LLM 配置」中添加并启用至少一个 LLM 提供商。"
            type="warning"
            showIcon
          />
        ) : (
          <Select
            className="cb-full-width"
            placeholder="选择模型（留空使用默认激活模型）"
            value={selectedModel || undefined}
            onChange={v => setSelectedModel(v || null)}
            allowClear
            options={enabledLlmProviders.map(prov => ({
              value: `${prov.provider}::${prov.default_model}`,
              label: (
                <Space>
                  <Tag color={prov.is_active ? 'gold' : 'blue'}>{prov.display_name}</Tag>
                  <Text type="secondary">{prov.default_model}</Text>
                  {prov.is_active && <Tag color="gold">默认</Tag>}
                </Space>
              ),
            }))}
          />
        )}
        {enabledLlmProviders.length === 0 && llmProviders.length > 0 && (
          <Alert
            message="没有已启用且配置 API Key 的模型"
            description="所有已配置的模型都未启用或未配置 API Key，请先在「系统配置 → LLM 配置」中完善配置。"
            type="error"
            showIcon
            className="cb-sort-rules-list"
          />
        )}
      </Modal>

      <Modal
        title={<span><FilePdfOutlined className="cb-brand-text cb-icon-gap" />导出综合 PDF 报告</span>}
        open={comprehensivePdfOpen}
        onOk={handleExportComprehensivePdf}
        confirmLoading={comprehensivePdfExporting}
        onCancel={() => setComprehensivePdfOpen(false)}
        okText="导出"
        cancelText="取消"
        width={480}
      >
        <div>
          <div className="cb-form-field-block">
            <Text strong className="cb-form-field-label">时间范围（可选）</Text>
            <DatePicker.RangePicker
              value={pdfPeriodRange}
              onChange={(range) => setPdfPeriodRange(range as [dayjs.Dayjs | null, dayjs.Dayjs | null] | null)}
              className="cb-full-width"
              placeholder={['开始日期', '结束日期']}
            />
            <div className="cb-helper-copy">留空表示全量数据</div>
          </div>
          <div className="cb-form-field-block">
            <Text strong className="cb-form-field-label">Top N</Text>
            <InputNumber
              value={pdfTopN}
              onChange={(v) => setPdfTopN(v ?? 10)}
              min={1}
              max={50}
              className="cb-full-width"
            />
          </div>
          <div>
            <Text strong className="cb-form-field-label">象限筛选（可选，逗号分隔）</Text>
            <Input
              value={pdfQuadrantFilter}
              onChange={(e) => setPdfQuadrantFilter(e.target.value)}
              placeholder="如 INCENTIVE,ENCOURAGE；留空表示全部"
            />
            <div className="cb-helper-copy">
              可选值: INCENTIVE / ENCOURAGE / IMPROVE / REPLACE
            </div>
          </div>
        </div>
      </Modal>
    </section>
  )
}

/* ------------------------------------------------------------------ */
/*                          贡献者详情页                              */
/* ------------------------------------------------------------------ */

function ContributorDetailPage() {
  const { message } = App.useApp()
  const p = useChartPalette()
  const navigate = useNavigate()
  const { login } = useParams<{ login: string }>()
  const [referrerTab, setReferrerTab] = useState<string | null>(null)
  const [referrerRepo, setReferrerRepo] = useState<string | null>(null)
  const [detail, setDetail] = useState<ContributorDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [policy, setPolicy] = useState<PolicyResult | null>(null)
  const [trend, setTrend] = useState<ExtendedTrend | null>(null)
  const [heatmap, setHeatmap] = useState<HeatmapType | null>(null)
  const [distribution, setDistribution] = useState<DistributionType | null>(null)
  const [timeline, setTimeline] = useState<TimelineType | null>(null)
  const [heatmapLoading, setHeatmapLoading] = useState(false)
  const [distLoading, setDistLoading] = useState(false)
  const [timelineLoading, setTimelineLoading] = useState(false)
  const [trendMetricGroup, setTrendMetricGroup] = useState<'score' | 'activity' | 'loc'>('score')

  const loadAll = useCallback(async () => {
    if (!login) return
    setLoading(true)
    try {
      const [detailData, policyData, trendData, heatmapData, distData, timelineData] = await Promise.all([
        getContributorDetail(login, 3650).catch(() => null),
        getContributorPolicy(login).catch(() => null),
        getExtendedTrend(login).catch(() => null),
        getContributorHeatmap(login).catch(() => null),
        getContributorDistribution(login).catch(() => null),
        getContributorTimeline(login).catch(() => null),
      ])
      setDetail(detailData)
      setPolicy(policyData)
      setTrend(trendData)
      if (heatmapData) setHeatmap(heatmapData)
      if (distData) setDistribution(distData)
      if (timelineData) setTimeline(timelineData)
    } catch {
      message.error('加载贡献者详情失败')
    } finally {
      setLoading(false)
    }
  }, [login, message])

  useEffect(() => {
    try {
      setReferrerTab(sessionStorage.getItem('cb_last_tab'))
      setReferrerRepo(sessionStorage.getItem('cb_last_repo'))
    } catch { /* ignore */ }
    loadAll()
  }, [loadAll])

  const loadHeatmap = async () => {
    if (!login) return
    setHeatmapLoading(true)
    try {
      setHeatmap(await getContributorHeatmap(login))
    } catch { /* ignore */ } finally {
      setHeatmapLoading(false)
    }
  }

  const loadDistribution = async () => {
    if (!login) return
    setDistLoading(true)
    try {
      setDistribution(await getContributorDistribution(login))
    } catch { /* ignore */ } finally {
      setDistLoading(false)
    }
  }

  const loadTimeline = async () => {
    if (!login) return
    setTimelineLoading(true)
    try {
      setTimeline(await getContributorTimeline(login))
    } catch { /* ignore */ } finally {
      setTimelineLoading(false)
    }
  }

  const reviewTrendSeries = useMemo(() => [
    { name: 'Review 数', dataKey: 'review_count', color: p.brand },
    { name: 'Approval 数', dataKey: 'approval_count', color: p.series[2] },
  ], [p])

  const reviewTrendYAxes = useMemo(() => [{ name: '次数', minInterval: 1 }], [])

  const multiTrendConfig = useMemo<{
    data: Array<{ date: string }>
    yAxes: Array<{ name?: string; minInterval?: number }>
    series: Array<{ name: string; dataKey: string; color: string }>
  }>(() => {
    const scorePoints = trend?.score_trend ?? []
    const commitPoints = trend?.commit_trend ?? []
    const hasScoreActivity = scorePoints.some((pt) => {
      const rec = pt as unknown as Record<string, unknown>
      return Number(rec.review_count ?? 0) > 0 || Number(rec.merged_pr_count ?? 0) > 0
    })
    const hasCommitLoc = commitPoints.some(
      (pt) => (pt.code_additions ?? 0) > 0 || (pt.code_deletions ?? 0) > 0,
    )
    const hasScoreLoc = scorePoints.some((pt) => {
      const rec = pt as unknown as Record<string, unknown>
      return Number(rec.code_additions ?? 0) > 0
    })

    if (trendMetricGroup === 'activity') {
      if (hasScoreActivity) {
        return {
          data: scorePoints,
          yAxes: [{ name: '次数', minInterval: 1 }],
          series: [
            { name: 'PR 合并数', dataKey: 'merged_pr_count', color: p.brand },
            { name: '检视次数', dataKey: 'review_count', color: p.series[2] },
          ],
        }
      }
      return {
        data: commitPoints,
        yAxes: [{ name: '次数', minInterval: 1 }],
        series: [
          { name: 'PR 合并数', dataKey: 'merged_pr_count', color: p.brand },
        ],
      }
    }

    if (trendMetricGroup === 'loc') {
      if (hasCommitLoc) {
        return {
          data: commitPoints,
          yAxes: [{ name: '代码行数', minInterval: 1 }],
          series: [
            { name: '代码新增', dataKey: 'code_additions', color: p.success },
            { name: '代码删除', dataKey: 'code_deletions', color: p.danger },
          ],
        }
      }
      if (hasScoreLoc) {
        return {
          data: scorePoints,
          yAxes: [{ name: '代码行数', minInterval: 1 }],
          series: [
            { name: '代码新增', dataKey: 'code_additions', color: p.warning },
          ],
        }
      }
      return {
        data: [] as Array<{ date: string }>,
        yAxes: [{ name: '代码行数', minInterval: 1 }],
        series: [],
      }
    }

    return {
      data: scorePoints,
      yAxes: [{ name: '分数' }],
      series: [
        { name: '贡献分数', dataKey: 'contribution_score', color: p.success },
        { name: '出错分数', dataKey: 'error_score', color: p.danger },
      ],
    }
  }, [trend, trendMetricGroup, p])

  if (loading) return <LoadingState label="正在加载贡献者详情..." />

  if (!detail) {
    return <div className="cb-empty-pad"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`未找到贡献者: ${login}`} /></div>
  }

  return (
    <div className="ws-stack">
      <div>
        <Button onClick={() => {
          const params = new URLSearchParams()
          if (referrerTab && referrerTab !== 'quadrant') params.set('tab', referrerTab)
          if (referrerRepo) params.set('repo', referrerRepo)
          navigate(`/contributor-board${params.toString() ? '?' + params.toString() : ''}`)
        }}>← 返回看板</Button>
      </div>

      <section className="ws-section-card">
        <div className="ws-section-header">
          <div className="ws-section-title">
            <Space>
              <Avatar src={detail.avatar_url} size="large" icon={<GithubOutlined />} />
              <span>{detail.login}</span>
              {detail.is_bot && <Tag color="purple">Bot</Tag>}
              {detail.company && <Tag color="blue">{detail.company}</Tag>}
            </Space>
          </div>
        </div>
        <div className="ws-section-body">
          <Descriptions column={2} size="small" className="cb-descriptions">
            <Descriptions.Item label="姓名">{detail.name || EMPTY_CELL}</Descriptions.Item>
            <Descriptions.Item label="邮箱">{detail.emails?.[0] || detail.email || EMPTY_CELL}</Descriptions.Item>
            <Descriptions.Item label="首次贡献">{formatTimezone(detail.first_contribution_at, 'YYYY-MM-DD') || EMPTY_CELL}</Descriptions.Item>
            <Descriptions.Item label="最近贡献">{formatTimezone(detail.last_contribution_at, 'YYYY-MM-DD') || EMPTY_CELL}</Descriptions.Item>
            <Descriptions.Item label="工号">{detail.employee_id ? <Tag color="cyan">{detail.employee_id}</Tag> : EMPTY_CELL}</Descriptions.Item>
            <Descriptions.Item label="类型">
              {detail.is_community ? <Tag color="blue">社区贡献者</Tag> : <Tag color="green">内部开发者</Tag>}
              {detail.is_bot && <Tag color="purple">机器人</Tag>}
            </Descriptions.Item>
            <Descriptions.Item label="角色标签">
              {detail.role_types && detail.role_types.length > 0 ? (
                <Space>
                  {detail.role_types.map((role) => (
                    <Tag key={role} color={roleColors[role] || 'default'}>
                      {roleLabels[role] || role}
                    </Tag>
                  ))}
                </Space>
              ) : (
                <Tag color="default">未分配角色</Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="象限">
              {detail.quadrant ? <Tag color={quadrantTagColors[detail.quadrant] || 'default'}>{quadrantLabels[detail.quadrant] || detail.quadrant}</Tag> : EMPTY_CELL}
            </Descriptions.Item>
          </Descriptions>
        </div>
      </section>

      <section className="ws-kpi-band ws-kpi-band--cols-6" aria-label="贡献者核心指标">
        <Statistic title="合并 PR" value={detail.merged_pr_count} valueStyle={{ color: 'var(--brand-text, var(--brand-700))', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="开放 PR" value={detail.pending_pr_count} valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="代码添加" value={detail.code_additions} suffix="行" valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="代码删除" value={detail.code_deletions} suffix="行" valueStyle={{ color: 'var(--status-danger)', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="Review 数" value={detail.review_count} valueStyle={{ color: 'var(--info-text, var(--brand-text, var(--brand-700)))', fontVariantNumeric: 'tabular-nums' }} />
        <Statistic title="贡献分数" value={detail.contribution_score.toFixed(1)} valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
      </section>

      {(detail.ci_failure_count || detail.first_review_hours_avg != null || detail.merge_hours_avg != null || detail.ci_duration_hours_avg != null) && (
        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-title">
              <ClockCircleOutlined className="cb-brand-text" />
              <span>PR 效率（来自 PR 流水线）</span>
            </div>
          </div>
          <div className="ws-section-body">
            <Row gutter={[16, 16]}>
              {detail.ci_failure_count != null && (
                <Col xs={12} md={6}>
                  <Statistic title="CI 失败" value={detail.ci_failure_count} suffix="次" valueStyle={{ color: detail.ci_failure_count > 0 ? 'var(--status-danger)' : 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
                </Col>
              )}
              {detail.first_review_hours_avg != null && (
                <Col xs={12} md={6}>
                  <Statistic title="首次 Review 响应" value={detail.first_review_hours_avg} suffix="h" precision={1} valueStyle={{ color: 'var(--brand-text, var(--brand-700))', fontVariantNumeric: 'tabular-nums' }} />
                </Col>
              )}
              {detail.merge_hours_avg != null && (
                <Col xs={12} md={6}>
                  <Statistic title="平均合并时长" value={detail.merge_hours_avg} suffix="h" precision={1} valueStyle={{ color: 'var(--info-text, var(--brand-text, var(--brand-700)))', fontVariantNumeric: 'tabular-nums' }} />
                </Col>
              )}
              {detail.ci_duration_hours_avg != null && (
                <Col xs={12} md={6}>
                  <Statistic title="CI 执行时长" value={detail.ci_duration_hours_avg} suffix="h" precision={2} valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
                </Col>
              )}
            </Row>
          </div>
        </section>
      )}

      {policy && policy.policies.length > 0 && (
        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-title">
              <RocketOutlined className="cb-brand-text" />
              <span>自动化策略中心</span>
              <Tag color={policy.has_critical ? 'error' : policy.has_warning ? 'warning' : 'success'}>
                {policy.has_critical ? '需立即关注' : policy.has_warning ? '有待改进' : '运行良好'}
              </Tag>
            </div>
            <div className="ws-section-actions">
              <Tag color="blue" className="cb-tag-flush">自动 {policy.auto_count}</Tag>
              <Tag color="purple" className="cb-tag-flush">建议 {policy.suggestion_count}</Tag>
              {policy.alert_count > 0 && (
                <Tag color="red" className="cb-tag-flush">告警 {policy.alert_count}</Tag>
              )}
            </div>
          </div>
          <div className="ws-section-body">
            {policy.policies.filter(item => item.execution === 'alert').length > 0 && (
              <div className="cb-subsection">
                <div className="cb-policy-group-title cb-danger-text">
                  <CloseCircleOutlined className="cb-icon-gap" />需关注 ({policy.alert_count})
                </div>
                <Row gutter={[16, 12]}>
                  {policy.policies.filter(item => item.execution === 'alert').map((item, i) => (
                    <Col xs={24} md={12} key={`alert-${i}`}>
                      <div className="cb-policy-item cb-policy-item--danger">
                        <Space size={6} className="cb-meta-text">
                          <CloseCircleOutlined className="cb-danger-text" />
                          <Text strong className="cb-body-text">{item.description}</Text>
                          <Tag color="error" className="cb-tag-flush">{item.impact_level}</Tag>
                        </Space>
                        <div className="cb-policy-reason">{item.reason}</div>
                      </div>
                    </Col>
                  ))}
                </Row>
              </div>
            )}

            {policy.policies.filter(item => item.execution === 'auto').length > 0 && (
              <div className="cb-subsection">
                <div className="cb-policy-group-title cb-success-text">
                  <CheckCircleOutlined className="cb-icon-gap" />已自动执行 ({policy.auto_count})
                </div>
                <Row gutter={[16, 12]}>
                  {policy.policies.filter(item => item.execution === 'auto').map((item, i) => (
                    <Col xs={24} md={12} key={`auto-${i}`}>
                      <div className="cb-policy-item cb-policy-item--success">
                        <Space size={6} className="cb-meta-text">
                          <CheckCircleOutlined className="cb-success-text" />
                          <Text strong className="cb-body-text">{item.description}</Text>
                          <Tag color="success" className="cb-tag-flush">自动</Tag>
                        </Space>
                        <div className="cb-policy-reason">{item.reason}</div>
                      </div>
                    </Col>
                  ))}
                </Row>
              </div>
            )}

            {policy.policies.filter(item => item.execution === 'suggestion').length > 0 && (
              <div className="cb-subsection">
                <div className="cb-policy-group-title cb-brand-text">
                  <FlagOutlined className="cb-icon-gap" />推荐建议 ({policy.suggestion_count})
                </div>
                <Row gutter={[16, 12]}>
                  {policy.policies.filter(item => item.execution === 'suggestion').map((item, i) => (
                    <Col xs={24} md={12} key={`sug-${i}`}>
                      <div className="cb-policy-item cb-policy-item--brand">
                        <Space size={6} className="cb-meta-text">
                          <StarOutlined className="cb-brand-text" />
                          <Text strong className="cb-body-text">{item.description}</Text>
                          <Tag
                            color={item.impact_level === '高' ? 'error' : item.impact_level === '中' ? 'warning' : 'default'}
                            className="cb-tag-flush"
                          >
                            {item.impact_level}
                          </Tag>
                          <Tag color="processing" className="cb-tag-flush">建议</Tag>
                        </Space>
                        <div className="cb-policy-reason">{item.reason}</div>
                      </div>
                    </Col>
                  ))}
                </Row>
              </div>
            )}

            {policy.policies.filter(item => !['alert', 'auto', 'suggestion'].includes(item.execution)).length > 0 && (
              <div className="cb-subsection">
                <div className="cb-policy-group-title cb-info-text">
                  <CheckCircleOutlined className="cb-icon-gap" />其他
                </div>
                <Row gutter={[16, 12]}>
                  {policy.policies.filter(item => !['alert', 'auto', 'suggestion'].includes(item.execution)).map((item, i) => (
                    <Col xs={24} md={12} key={`other-${i}`}>
                      <div className="cb-policy-item cb-policy-item--info">
                        <Space size={6} className="cb-meta-text">
                          <CheckCircleOutlined className="cb-info-text" />
                          <Text strong className="cb-body-text">{item.description}</Text>
                          <Tag color="blue" className="cb-tag-flush">信息</Tag>
                        </Space>
                        <div className="cb-policy-reason">{item.reason}</div>
                      </div>
                    </Col>
                  ))}
                </Row>
              </div>
            )}
          </div>
        </section>
      )}

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card title="提交量趋势">
            <div className="cb-detail-chart-box">
              {trend?.commit_trend && trend.commit_trend.length > 0 ? (
                <EChartsBarChart data={trend.commit_trend} />
              ) : (
                <div className="cb-empty-center">
                  <Empty description="暂无趋势数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card title="Review 趋势">
            <div className="cb-detail-chart-box">
              {trend?.review_trend && trend.review_trend.length > 0 ? (
                <EChartsLineChart
                  data={trend.review_trend}
                  yAxes={reviewTrendYAxes}
                  series={reviewTrendSeries}
                />
              ) : (
                <div className="cb-empty-center">
                  <Empty description="暂无趋势数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>

        <Col span={24}>
          <Card
            title="多维指标趋势"
            extra={
              <Radio.Group
                size="small"
                value={trendMetricGroup}
                onChange={(e) => setTrendMetricGroup(e.target.value)}
                optionType="button"
              >
                <Radio.Button value="score">评分</Radio.Button>
                <Radio.Button value="activity">PR / 检视</Radio.Button>
                <Radio.Button value="loc">代码行数</Radio.Button>
              </Radio.Group>
            }
          >
            <div className="cb-detail-chart-box">
              {multiTrendConfig.data.length > 0 && multiTrendConfig.series.length > 0 ? (
                <EChartsLineChart
                  data={multiTrendConfig.data}
                  yAxes={multiTrendConfig.yAxes}
                  series={multiTrendConfig.series}
                />
              ) : (
                <div className="cb-empty-center">
                  <Empty description="暂无该维度趋势数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>
      </Row>

      <Card
        title="贡献活动热力图"
        extra={<Button size="small" onClick={loadHeatmap} loading={heatmapLoading}>刷新</Button>}
      >
        <div className="cb-detail-heatmap-box">
          {heatmap?.heatmap_data && heatmap.heatmap_data.length > 0 ? (
            <ContributorHeatmapChart data={heatmap.heatmap_data} />
          ) : (
            <div className="cb-empty-center">
              <Empty description="暂无热力图数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
            </div>
          )}
        </div>
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card
            title="模块贡献分布（Top 8）"
            extra={<Button size="small" onClick={loadDistribution} loading={distLoading}>刷新</Button>}
          >
            <div className="cb-detail-chart-box">
              {distribution?.modules && distribution.modules.length > 0 ? (
                <ModuleRankBarChart data={distribution.modules} />
              ) : (
                <div className="cb-empty-center">
                  <Empty description="暂无模块分布数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card title="提交类型分布">
            <div className="cb-detail-chart-box">
              {distribution?.type_distribution && distribution.type_distribution.length > 0 ? (
                <CommitTypeBarChart data={distribution.type_distribution} />
              ) : (
                <div className="cb-empty-center">
                  <Empty description="暂无类型分布数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>
      </Row>

      <Card
        title="最近提交活动 (Timeline)"
        extra={<Button size="small" onClick={loadTimeline} loading={timelineLoading}>刷新</Button>}
      >
        {timeline?.commits && timeline.commits.length > 0 ? (
          <Timeline
            mode="left"
            items={timeline.commits.map(c => ({
              color: classificationColors[c.classification] || 'gray',
              children: (
                <div>
                  <div className="cb-detail-timeline-meta">
                    <Tag color={classificationColors[c.classification] || 'default'}>
                      {classificationLabels[c.classification] || c.classification}
                    </Tag>
                    {c.module && <Tag>{c.module}</Tag>}
                    <Text code className="cb-meta-text">{c.commit_hash.slice(0, 8)}</Text>
                  </div>
                  <Text strong>{c.message}</Text>
                  <div className="cb-helper-copy">
                    {c.committed_at
                      ? `${formatTimezone(c.committed_at, 'YYYY-MM-DD HH:mm')} · `
                      : ''}
                    {c.files_changed > 0 && `${c.files_changed} files · `}
                    +{c.code_additions}/-{c.code_deletions}
                  </div>
                </div>
              ),
            }))}
          />
        ) : (
          <Empty description="暂无时间线数据" image={Empty.PRESENTED_IMAGE_SIMPLE} className="cb-empty-pad" />
        )}
      </Card>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*                       手动同步 子组件                              */
/* ------------------------------------------------------------------ */

const { RangePicker } = DatePicker

function ManualSyncPanel({ selectedRepo }: { selectedRepo?: string }) {
  const { message } = App.useApp()
  const can = usePermissions()
  const canSync = can('contributor.sync')
  const [syncMode, setSyncMode] = useState<'full' | 'incremental' | 'range'>('incremental')
  const [singleDate, setSingleDate] = useState<dayjs.Dayjs | null>(null)
  const [dateRange, setDateRange] = useState<[dayjs.Dayjs, dayjs.Dayjs] | null>(null)
  const [targetRepo, setTargetRepo] = useState<string | undefined>(selectedRepo)
  const [syncLoading, setSyncLoading] = useState(false)
  const [currentRecord, setCurrentRecord] = useState<Pick<SyncRecord, 'id' | 'status' | 'contributors_synced' | 'commits_classified'> | null>(null)
  const [syncProgress, setSyncProgress] = useState(0)
  const [syncProgressMsg, setSyncProgressMsg] = useState('')
  const [repos, setRepos] = useState<string[]>([])
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const pollMetaRef = useRef<{
    recordId: number
    startedAt: number
    lastProgress: number
    stagnantTicks: number
    inFlight: boolean
  } | null>(null)

  const stopPoll = useCallback(() => {
    if (pollTimerRef.current) { clearInterval(pollTimerRef.current); pollTimerRef.current = null }
    pollMetaRef.current = null
  }, [])

  const tickPoll = useCallback(async () => {
    const meta = pollMetaRef.current
    if (!meta) return
    // 防重复请求：上一次 HTTP 还没返回则跳过本次 tick
    if (meta.inFlight) return

    // 总超时：60 分钟没有任何 tick 成功视为停滞，停止轮询并提示手动刷新
    if (Date.now() - meta.startedAt > 60 * 60 * 1000) {
      stopPoll()
      message.warning('同步进度轮询超时已停止，请手动刷新查看')
      return
    }

    // 动态间隔：早期快、中期中、尾部慢、无进展时拉长
    let delayMs: number
    if (meta.stagnantTicks >= 6) delayMs = 30_000
    else if (meta.lastProgress < 20) delayMs = 3_000
    else if (meta.lastProgress < 80) delayMs = 5_000
    else delayMs = 10_000

    const elapsed = Date.now() - meta.startedAt
    if (elapsed < delayMs) return

    meta.inFlight = true
    meta.startedAt = Date.now() // 滑动窗口：每次成功 tick 重置计时
    try {
      const status = await getSyncStatus(meta.recordId)
      setCurrentRecord(status)
      setSyncProgress(status.progress_percent || 0)
      setSyncProgressMsg(status.progress_message || '')

      if ((status.progress_percent || 0) > meta.lastProgress) {
        meta.lastProgress = status.progress_percent || 0
        meta.stagnantTicks = 0
      } else {
        meta.stagnantTicks += 1
      }

      if (['completed', 'failed', 'cancelled'].includes(status.status)) {
        stopPoll()
        setSyncLoading(false)
        message.success(status.status === 'completed' ? '同步完成' : '同步失败')
        setCurrentRecord(null)
        setSyncProgress(0)
        setSyncProgressMsg('')
        window.dispatchEvent(new Event('settings-updated'))
        window.dispatchEvent(new Event('sync-history-refresh'))
      }
    } catch { /* polling error: 静默重试 */ } finally {
      meta.inFlight = false
    }
  }, [stopPoll, message])

  const startPollSync = useCallback((recordId: number) => {
    // 重置元信息：启动时间、上次进度、无进展计数、是否在途请求
    pollMetaRef.current = {
      recordId,
      startedAt: Date.now(),
      lastProgress: 0,
      stagnantTicks: 0,
      inFlight: false,
    }
    if (pollTimerRef.current) { clearInterval(pollTimerRef.current); pollTimerRef.current = null }
    // 立即拉一次，避免第一次要等到 interval 第一次 tick
    void tickPoll()
    pollTimerRef.current = setInterval(() => {
      if (!document.hidden) {
        void tickPoll()
      }
    }, 1000)
  }, [tickPoll])

  useEffect(() => {
    setTargetRepo(selectedRepo)
  }, [selectedRepo])

  useEffect(() => {
    const init = async () => {
      try {
        const data = await getReposList()
        setRepos(data.repos ?? [])
      } catch { /* ignore */ }

      // 检查是否有正在运行的同步任务，刷新后恢复进度条
      try {
        const history = await getSyncHistory({ limit: 1, offset: 0 })
        const running = history.records?.find((r: SyncRecord) => r.status === 'running' || r.status === 'pending')
        if (running) {
          setCurrentRecord(running)
          setSyncProgress(running.progress_percent)
          setSyncProgressMsg(running.progress_message || '')
          setSyncLoading(true)
          startPollSync(running.id)
        }
      } catch { /* ignore */ }
    }
    init()
    return () => {
      stopPoll()
    }
  }, [startPollSync, stopPoll])

  const handleSync = async () => {
    if (syncLoading) return
    if (syncMode === 'incremental' && !singleDate) { message.warning('请选择起始日期'); return }
    if (syncMode === 'range' && (!dateRange || !dateRange[0] || !dateRange[1])) { message.warning('请选择完整的时间范围'); return }

    setSyncLoading(true)
    try {
      const result = await syncContributors({
        fullResync: syncMode === 'full',
        repoName: targetRepo || undefined,
        sinceDate: syncMode === 'range' ? dateRange?.[0]?.format('YYYY-MM-DD') : singleDate?.format('YYYY-MM-DD'),
        untilDate: syncMode === 'range' ? dateRange?.[1]?.format('YYYY-MM-DD') : undefined,
      })
      if (result.record_id) {
        startPollSync(result.record_id)
        message.success('同步已触发，后台执行中...')
      } else { message.warning('同步触发失败'); setSyncLoading(false) }
    } catch (err: unknown) {
      const msg = typeof err === 'object' && err && 'detail' in err ? (err as { detail: string }).detail : '同步触发失败'
      message.error(msg)
      setSyncLoading(false)
    }
  }

  const [clearing, setClearing] = useState(false)

  const handleClearData = () => {
    if (clearing || isRunning) return
    Modal.confirm({
      title: '清除贡献者采集数据？',
      icon: <WarningOutlined />,
      content: (
        <div style={{ fontSize: 13, lineHeight: 1.7 }}>
          <p style={{ margin: '0 0 8px' }}>将彻底清空以下已采集数据（排行榜、四象限、贡献者详情、热力图、时间线），评分设置与权重版本会保留：</p>
          <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)' }}>
            <li>贡献者画像 / 排行 / 四象限</li>
            <li>日度 PR 明细（详情页趋势等）</li>
            <li>日度 commit 明细（热力图 / 模块分布 / 时间线）</li>
            <li>贡献者身份表 + 同步历史</li>
          </ul>
          <p style={{ margin: '10px 0 0', color: 'var(--status-danger)' }}>此为不可逆操作，清除后请重新触发全量同步。</p>
        </div>
      ),
      okText: '确认清除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setClearing(true)
        try {
          await clearSyncData()
          message.success('已清除全部贡献者采集数据，请重新触发全量同步。')
          // 刷新排行榜/统计、四象限、设置、同步历史
          window.dispatchEvent(new Event('settings-updated'))
          window.dispatchEvent(new Event('sync-history-refresh'))
          // 重置本面板状态
          setSyncMode('full')
          setSingleDate(null)
          setDateRange(null)
        } catch (err: unknown) {
          const msg = typeof err === 'object' && err && 'detail' in err ? (err as { detail: string }).detail : '清除失败'
          message.error(msg)
        } finally {
          setClearing(false)
        }
      },
    })
  }

  const [backfilling, setBackfilling] = useState(false)

  const handleDailyBackfill = () => {
    if (backfilling || isRunning) return
    Modal.confirm({
      title: '补录日度明细数据？',
      icon: <WarningOutlined />,
      content: (
        <div style={{ fontSize: 13, lineHeight: 1.7 }}>
          <p style={{ margin: '0 0 8px' }}>仅重新拉取并写入日度 PR / commit 明细（热力图、模块分布、时间线、趋势的数据源），不会修改排行榜数据。</p>
          <p style={{ margin: '0', color: 'var(--status-warning)' }}>
            注意：需要拉取约 2 × PR 数次 GitHub API，全量约 5 小时（受 5000/h 限额约束）。
          </p>
        </div>
      ),
      okText: '开始补录',
      cancelText: '取消',
      onOk: async () => {
        setBackfilling(true)
        try {
          const res = await triggerDailyBackfill({
            full_resync: syncMode === 'full',
            since_date: syncMode === 'incremental' && singleDate ? singleDate.format('YYYY-MM-DD') : (syncMode === 'range' && dateRange ? dateRange[0].format('YYYY-MM-DD') : null),
            until_date: syncMode === 'range' && dateRange ? dateRange[1].format('YYYY-MM-DD') : null,
            repo_name: targetRepo || null,
          })
          message.success(`日度明细补录已启动，任务 ID: ${res.record_id}`)
          setSyncLoading(true)
          setCurrentRecord({ id: res.record_id, status: 'running', contributors_synced: 0, commits_classified: 0 })
          startPollSync(res.record_id)
        } catch (err: unknown) {
          const msg = typeof err === 'object' && err && 'detail' in err ? (err as { detail: string }).detail : '启动补录失败'
          message.error(msg)
        } finally {
          setBackfilling(false)
        }
      },
    })
  }

  const [cancelling, setCancelling] = useState(false)

  const isRunning = currentRecord?.status === 'running' || currentRecord?.status === 'pending' || currentRecord?.status === 'cancelling'

  const handleCancel = async () => {
    if (!currentRecord || cancelling) return
    setCancelling(true)
    try {
      await cancelSync(currentRecord.id)
      message.success('同步任务已取消')
      if (pollTimerRef.current) clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
      setSyncLoading(false)
      setCurrentRecord(null)
      setSyncProgress(0)
      setSyncProgressMsg('')
    } catch {
      message.error('取消失败')
    } finally {
      setCancelling(false)
    }
  }

  const itemGroups = [
    {
      title: <><CloudUploadOutlined className="cb-brand-text cb-icon-gap" />同步模式</>,
      children: (
        <Radio.Group
          value={syncMode}
          onChange={(e) => { if (!isRunning) setSyncMode(e.target.value) }}
          disabled={isRunning}
          optionType="button"
          buttonStyle="solid"
          size="middle"
        >
          <Radio.Button value="full">全量</Radio.Button>
          <Radio.Button value="incremental">增量</Radio.Button>
          <Radio.Button value="range">范围</Radio.Button>
        </Radio.Group>
      ),
    },
    {
      title: <><CalendarOutlined className="cb-success-text cb-icon-gap" />{syncMode === 'incremental' ? '起始日期' : syncMode === 'full' ? '说明' : '时间范围'}</>,
      children: syncMode === 'full' ? (
        <Alert message="从 2024-01-01 开始拉取所有 PR 数据，耗时较长" type="info" showIcon />
      ) : syncMode === 'incremental' ? (
        <DatePicker
          value={singleDate}
          onChange={setSingleDate}
          placeholder="选择起始日期"
          className="cb-full-width"
          disabledDate={(current) => current && current > dayjs().endOf('day')}
        />
      ) : (
        <RangePicker
          value={dateRange}
          onChange={(dates) => setDateRange(dates as [dayjs.Dayjs, dayjs.Dayjs] | null)}
          placeholder={['起始日期', '截止日期']}
          className="cb-full-width"
        />
      ),
    },
    {
      title: <><GithubOutlined className="cb-info-text cb-icon-gap" />目标仓库</>,
      children: (
        <>
          <Select
            allowClear
            placeholder="选择仓库（留空则同步全部）"
            value={targetRepo}
            onChange={setTargetRepo}
            className="cb-full-width"
            options={repos.map(r => ({ label: r, value: r }))}
            suffixIcon={<SearchOutlined />}
          />
          <Space wrap className="cb-sync-actions">
            {canSync && (<Button
              type="primary"
              icon={<CloudUploadOutlined />}
              loading={syncLoading && !currentRecord}
              disabled={isRunning}
              onClick={handleSync}
            >
              {isRunning ? '同步中' : '开始'}
            </Button>)}
            {canSync && (<Button
              icon={<ClockCircleOutlined />}
              loading={backfilling}
              disabled={isRunning}
              onClick={handleDailyBackfill}
            >
              补录日度明细
            </Button>)}
            {can('contributor.clear') && (<Button
              danger
              icon={<DeleteOutlined />}
              loading={clearing}
              disabled={isRunning}
              onClick={handleClearData}
            >
              清除并重置
            </Button>)}
          </Space>
        </>
      ),
    },
  ]

  return (
    <div>
      <div className="cb-sync-grid">
        {itemGroups.map((group, i) => (
          <div className="cb-sync-pane" key={i}>
            <div className="ws-section-header ws-section-header--plain">
              <div className="ws-section-title">{group.title}</div>
            </div>
            {group.children}
          </div>
        ))}
      </div>

      {(currentRecord && (currentRecord.status === 'running' || currentRecord.status === 'pending')) && (
        <div className="cb-subsection">
          <div className="ws-section-header ws-section-header--plain">
            <Space>
              {currentRecord.status === 'running'
                ? <Tag color="processing"><ClockCircleOutlined /> 执行中</Tag>
                : <Tag color="default"><ClockCircleOutlined /> 等待中</Tag>}
              {currentRecord.contributors_synced > 0 && (
                <Text type="secondary" className="cb-meta-text">
                  {currentRecord.contributors_synced} 贡献者 · {currentRecord.commits_classified} 提交
                </Text>
              )}
            </Space>
            {canSync && (<Button danger size="small" icon={<StopOutlined />} loading={cancelling} onClick={handleCancel}>
              终止同步
            </Button>)}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <BulletTrack
                value={Math.round(syncProgress)}
                max={100}
                tone="brand"
                height={8}
                ariaLabel={`同步进度 ${Math.round(syncProgress)}%`}
              />
            </div>
            <Text strong className="cb-tabular" style={{ minWidth: 38, textAlign: 'right', fontSize: 12 }}>
              {Math.round(syncProgress)}%
            </Text>
          </div>
          {syncProgressMsg && (
            <Text type="secondary" className="cb-meta-block">{syncProgressMsg}</Text>
          )}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*                        同步记录历史 Tab                              */
/* ------------------------------------------------------------------ */

function SyncHistoryTab() {
  const { message } = App.useApp()
  const can = usePermissions()
  const [retryingId, setRetryingId] = useState<number | null>(null)
  const [records, setRecords] = useState<SyncRecord[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [pagination, setPagination] = useState({ current: 1, pageSize: 20 })
  const [filterStatus, setFilterStatus] = useState<string | null>(null)
  const [filterRepo, setFilterRepo] = useState<string | null>(null)
  const [repos, setRepos] = useState<string[]>([])
  const [detailRecord, setDetailRecord] = useState<SyncRecord | null>(null)
  const [cancellingId, setCancellingId] = useState<number | null>(null)
  const [summary, setSummary] = useState<SyncSummary | null>(null)

  useEffect(() => {
    const init = async () => {
      try {
        const data = await getReposList()
        setRepos(data.repos ?? [])
      } catch { /* ignore */ }
    }
    init()
  }, [])

  const loadHistory = useCallback(async () => {
    setLoading(true)
    try {
      const offset = (pagination.current - 1) * pagination.pageSize
      const result = await getSyncHistory({
        limit: pagination.pageSize,
        offset,
        repo_name: filterRepo,
        status: filterStatus,
      })
      setRecords(result.records)
      setTotal(result.total)
    } catch { /* ignore */ } finally {
      setLoading(false)
      setHasLoaded(true)
    }
  }, [filterRepo, filterStatus, pagination])

  const loadSummary = useCallback(async () => {
    try {
      const data = await getSyncSummary({ repo_name: filterRepo })
      setSummary(data)
    } catch { /* ignore */ }
  }, [filterRepo])

  const handleCancel = async (recordId: number) => {
    if (cancellingId) return
    setCancellingId(recordId)
    try {
      await cancelSync(recordId)
      message.success('同步任务已取消')
      loadHistory()
    } catch {
      message.error('取消失败')
    } finally {
      setCancellingId(null)
    }
  }

  const toSyncDateParam = (value: string | null | undefined) => {
    if (!value || value === '-') return undefined
    const formatted = formatTimezone(value, 'YYYY-MM-DD')
    return dayjs(formatted).isValid() ? formatted : undefined
  }

  const handleRetry = async (r: SyncRecord) => {
    if (retryingId) return
    setRetryingId(r.id)
    try {
      const sinceDate = toSyncDateParam(r.since_date)
      const untilDate = toSyncDateParam(r.until_date)
      const fullResync = r.sync_type === 'full'
      const result = await syncContributors({
        fullResync,
        repoName: r.repo_name || undefined,
        sinceDate,
        untilDate,
      })
      if (result.record_id) {
        message.success('重试已触发，后台执行中...')
        loadHistory()
      } else {
        message.warning('重试触发失败')
      }
    } catch (err: unknown) {
      const msg = typeof err === 'object' && err && 'detail' in err ? (err as { detail: string }).detail : '重试失败'
      message.error(msg)
    } finally {
      setRetryingId(null)
    }
  }

  const [refreshTrigger, setRefreshTrigger] = useState(0)

  useEffect(() => {
    loadHistory()
    loadSummary()
  }, [loadHistory, loadSummary, refreshTrigger])

  useEffect(() => {
    const handler = () => {
      setRefreshTrigger(t => t + 1)
    }
    window.addEventListener('sync-history-refresh', handler)
    return () => window.removeEventListener('sync-history-refresh', handler)
  }, [])

  const statusConfig: Record<string, { color: string; label: string; icon: React.ReactElement | null }> = {
    pending: { color: 'default', label: '等待中', icon: <ClockCircleOutlined /> },
    running: { color: 'processing', label: '执行中', icon: <ClockCircleOutlined /> },
    cancelling: { color: 'warning', label: '取消中', icon: <StopOutlined /> },
    completed: { color: 'success', label: '成功', icon: <CheckCircleOutlined /> },
    failed: { color: 'error', label: '失败', icon: <CloseCircleOutlined /> },
    partial: { color: 'warning', label: '部分成功', icon: <FlagOutlined /> },
    cancelled: { color: 'orange', label: '已取消', icon: <StopOutlined /> },
  }

  const syncTypeConfig: Record<string, { color: string; label: string; icon: React.ReactElement }> = {
    full: { color: 'blue', label: '全量', icon: <ReloadOutlined /> },
    incremental: { color: 'green', label: '增量', icon: <CalendarOutlined /> },
    range: { color: 'orange', label: '范围', icon: <ColumnHeightOutlined /> },
  }

  const columns = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 60,
      align: 'center' as const,
      onCell: tabularCell,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status: string) => {
        const cfg = statusConfig[status] || { color: 'default', label: status, icon: null }
        return <Tag color={cfg.color}>{cfg.icon} {cfg.label}</Tag>
      },
    },
    {
      title: '同步类型',
      dataIndex: 'sync_type',
      key: 'sync_type',
      width: 90,
      render: (v: string) => {
        const cfg = syncTypeConfig[v] || { color: 'default', label: v || '全量', icon: <ReloadOutlined /> }
        return <Tag color={cfg.color} style={{ margin: 0 }}>{cfg.icon} {cfg.label}</Tag>
      },
    },
    {
      title: '来源',
      dataIndex: 'trigger_source',
      key: 'trigger_source',
      width: 90,
      render: (v: string) => {
        const map: Record<string, { color: string; label: string }> = {
          manual: { color: 'blue', label: '手动' },
          scheduled_full: { color: 'cyan', label: '定时校准' },
          scheduled_refresh: { color: 'cyan', label: '定时校准' },
          scheduled_incremental: { color: 'purple', label: '定时增量' },
        }
        const cfg = map[v ?? ''] || { color: 'default', label: v ?? '其他' }
        return <Tag color={cfg.color} style={{ margin: 0 }}>{cfg.label}</Tag>
      },
    },
    {
      title: '仓库',
      dataIndex: 'repo_name',
      key: 'repo_name',
      width: 180,
      render: (v: string | null) => v || '全部仓库',
    },
    {
      title: '时间范围',
      key: 'date_range',
      width: 200,
      render: (_: unknown, r: SyncRecord) => {
        if (r.sync_type === 'full') {
          return '2024-01-01 ~ 至今'
        }
        if (r.until_date) {
          return `${formatTimezone(r.since_date, 'YYYY-MM-DD')} ~ ${formatTimezone(r.until_date, 'YYYY-MM-DD')}`
        }
        return `${formatTimezone(r.since_date, 'YYYY-MM-DD')} ~ 至今`
      },
    },
    {
      title: '进度',
      key: 'progress',
      width: 148,
      render: (_: unknown, r: SyncRecord) => {
        const pct = Math.max(0, Math.min(100, Math.round(r.progress_percent || 0)))
        return (
          <div style={{ minWidth: 112 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <div style={{ flex: 1, minWidth: 56 }}>
                <BulletTrack
                  value={pct}
                  max={100}
                  tone={syncStatusBulletTone(r.status)}
                  height={6}
                  ariaLabel={`同步任务 #${r.id} 进度 ${pct}%`}
                />
              </div>
              <span className="cb-tabular" style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', minWidth: 32, textAlign: 'right' }}>
                {pct}%
              </span>
            </div>
            {r.progress_message && (
              <div
                title={r.progress_message}
                style={{ fontSize: 11, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 160 }}
              >
                {r.progress_message}
              </div>
            )}
          </div>
        )
      },
    },
    {
      title: 'PR数',
      dataIndex: 'total_prs_scanned',
      key: 'total_prs_scanned',
      width: 70,
      align: 'right' as const,
      onCell: tabularCell,
      render: (v: number) => v || EMPTY_CELL,
    },
    {
      title: '贡献者',
      dataIndex: 'contributors_synced',
      key: 'contributors_synced',
      width: 80,
      align: 'right' as const,
      onCell: tabularCell,
    },
    {
      title: '提交数',
      dataIndex: 'commits_classified',
      key: 'commits_classified',
      width: 80,
      align: 'right' as const,
      onCell: tabularCell,
    },
    {
      title: '耗时',
      key: 'duration',
      width: 80,
      align: 'right' as const,
      onCell: tabularCell,
      render: (_: unknown, r: SyncRecord) => r.duration_seconds > 0 ? `${(r.duration_seconds / 60).toFixed(1)}min` : EMPTY_CELL,
    },
    {
      title: '时间',
      key: 'created_at',
      width: 150,
      render: (_: unknown, r: SyncRecord) => formatTimezone(r.created_at, 'YYYY-MM-DD HH:mm'),
    },
    {
      title: '操作',
      key: 'action',
      width: 140,
      fixed: 'right' as const,
      render: (_: unknown, r: SyncRecord) => {
        const errors = typeof r.errors === 'string' ? (r.errors ? JSON.parse(r.errors) : []) : (r.errors || [])
        return (
          <Space size="small">
            {errors.length > 0 && (
              <Tag color="blue" className="cb-sync-tag-action" onClick={() => setDetailRecord(r)}>
                <EyeOutlined /> 错误
              </Tag>
            )}
            {can('contributor.sync') && (r.status === 'running' || r.status === 'pending') && (
              <Tag color="red" className="cb-sync-tag-action" onClick={() => handleCancel(r.id)}>
                <DeleteOutlined /> 终止
              </Tag>
            )}
            {can('contributor.sync') && (r.status === 'failed' || r.status === 'partial') && (
              <Tag color="orange" className="cb-sync-tag-action" onClick={() => handleRetry(r)}>
                <ReloadOutlined /> 重试
              </Tag>
            )}
          </Space>
        )
      },
    },
  ]

  return (
    <div className="cb-relative" aria-busy={loading}>
      {loading && hasLoaded && <RefreshProgress label="正在刷新同步记录" />}
      {summary && (
        <div className="cb-sync-kpi-grid" aria-label="同步统计摘要">
          <div className="cb-sync-kpi-cell">
            <Statistic title="总同步次数" value={summary.total_syncs} suffix="次" valueStyle={{ color: 'var(--brand-text, var(--brand-700))', fontVariantNumeric: 'tabular-nums' }} />
          </div>
          <div className="cb-sync-kpi-cell">
            <Statistic title="成功次数" value={summary.completed_count} suffix="次" valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
          </div>
          <div className="cb-sync-kpi-cell">
            <Statistic title="失败次数" value={summary.failed_count} suffix="次" valueStyle={{ color: summary.failed_count > 0 ? 'var(--status-danger)' : 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }} />
          </div>
          <div className="cb-sync-kpi-cell">
            <Statistic title="已取消" value={summary.cancelled_count} suffix="次" valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
          </div>
          <div className="cb-sync-kpi-cell">
            <Statistic title="正在运行" value={summary.running_count} suffix="个" valueStyle={{ color: summary.running_count > 0 ? 'var(--status-warning)' : 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }} />
          </div>
          <div className="cb-sync-kpi-cell">
            <Statistic title="最近成功扫描 PR" value={summary.total_prs_scanned} precision={0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
          </div>
          <div className="cb-sync-kpi-cell">
            <Statistic title="当前贡献者" value={summary.total_contributors} precision={0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
          </div>
          <div className="cb-sync-kpi-cell">
            <Statistic title="当前提交总数" value={summary.total_commits} precision={0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
          </div>
          <div className="cb-sync-kpi-cell">
            <Statistic title="上次同步" value={summary.last_sync_at ? fromTimezoneNow(summary.last_sync_at) : '无记录'} valueStyle={{ fontSize: 13, color: ['completed', 'partial'].includes(summary.last_sync_status || '') ? 'var(--status-success)' : 'var(--text-tertiary)' }} />
          </div>
        </div>
      )}

      <div className="cb-inline-toolbar">
        <Space wrap align="center">
          <Select
            placeholder="选择仓库"
            allowClear
            showSearch
            className="cb-version-select"
            value={filterRepo}
            onChange={(v) => { setFilterRepo(v); setPagination(p => ({ ...p, current: 1 })) }}
            options={[
              { label: '全部仓库', value: null },
              ...repos.map(r => ({ label: r, value: r })),
            ]}
          />
          <Select
            allowClear
            placeholder="状态过滤"
            className="cb-window-select"
            value={filterStatus}
            onChange={(v) => { setFilterStatus(v); setPagination(p => ({ ...p, current: 1 })) }}
            options={[
              { label: '等待中', value: 'pending' },
              { label: '执行中', value: 'running' },
              { label: '成功', value: 'completed' },
              { label: '失败', value: 'failed' },
              { label: '部分成功', value: 'partial' },
              { label: '已取消', value: 'cancelled' },
            ]}
          />
          <Text type="secondary">共 {total} 条记录</Text>
        </Space>
        <Button onClick={() => { loadHistory(); loadSummary() }} icon={<ReloadOutlined spin={loading && hasLoaded} />}>刷新</Button>
      </div>
      {loading && !hasLoaded ? (
        <LoadingState label="正在加载同步记录..." />
      ) : total === 0 ? (
        <Empty
          description="暂无同步记录，请先执行数据同步以采集贡献者数据"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          className="cb-empty-pad"
        />
      ) : (
        <Table
          columns={columns}
          dataSource={records}
          loading={false}
          rowKey="id"
          scroll={{ x: 'max-content' }}
          pagination={{
            ...pagination,
            total,
            showSizeChanger: true,
            showTotal: () => `共 ${total} 条`,
            onChange: (page, size) => setPagination({ current: page, pageSize: size }),
          }}
          size="small"
        />
      )}

      <Modal
        title={<><CloudUploadOutlined /> 同步记录详情</>}
        open={!!detailRecord}
        onCancel={() => setDetailRecord(null)}
        footer={[<Button key="close" onClick={() => setDetailRecord(null)}>关闭</Button>]}
        width={700}
      >
        {detailRecord && (
          <div>
            <Descriptions size="small" column={2} className="cb-descriptions">
              <Descriptions.Item label="状态">
                {(() => {
                  const cfg = statusConfig[detailRecord.status] || { color: 'default', label: detailRecord.status, icon: null }
                  return <Tag color={cfg.color}>{cfg.icon} {cfg.label}</Tag>
                })()}
              </Descriptions.Item>
              <Descriptions.Item label="同步类型">
                {(() => {
                  const cfg = syncTypeConfig[detailRecord.sync_type] || { color: 'default', label: detailRecord.sync_type || '全量', icon: <ReloadOutlined /> }
                  return <Tag color={cfg.color}>{cfg.icon} {cfg.label}</Tag>
                })()}
              </Descriptions.Item>
              <Descriptions.Item label="仓库">
                {detailRecord.repo_name || '全部仓库'}
              </Descriptions.Item>
              <Descriptions.Item label="来源">
                {detailRecord.trigger_source === 'manual' ? <Tag color="blue">手动</Tag>
                  : detailRecord.trigger_source === 'scheduled_full' ? <Tag color="cyan">定时全量</Tag>
                  : detailRecord.trigger_source === 'scheduled_incremental' ? <Tag color="purple">定时增量</Tag>
                  : detailRecord.trigger_source}
              </Descriptions.Item>
              <Descriptions.Item label="时间范围">
                {detailRecord.sync_type === 'full' ? '2024-01-01 ~ 至今'
                  : detailRecord.until_date
                    ? `${formatTimezone(detailRecord.since_date, 'YYYY-MM-DD')} ~ ${formatTimezone(detailRecord.until_date, 'YYYY-MM-DD')}`
                    : `${formatTimezone(detailRecord.since_date, 'YYYY-MM-DD')} ~ 至今`}
              </Descriptions.Item>
              <Descriptions.Item label="扫描 PR 数">
                {detailRecord.total_prs_scanned || EMPTY_CELL}
              </Descriptions.Item>
              <Descriptions.Item label="创建时间">
                {formatTimezone(detailRecord.created_at) || EMPTY_CELL}
              </Descriptions.Item>
              <Descriptions.Item label="开始时间">
                {formatTimezone(detailRecord.started_at) || EMPTY_CELL}
              </Descriptions.Item>
              <Descriptions.Item label="完成时间">
                {formatTimezone(detailRecord.completed_at) || EMPTY_CELL}
              </Descriptions.Item>
              <Descriptions.Item label="耗时">
                {detailRecord.duration_seconds > 0 ? `${(detailRecord.duration_seconds / 60).toFixed(1)} min` : EMPTY_CELL}
              </Descriptions.Item>
              <Descriptions.Item label="贡献者数">
                {detailRecord.contributors_synced}
              </Descriptions.Item>
              <Descriptions.Item label="提交数">
                {detailRecord.commits_classified}
              </Descriptions.Item>
              <Descriptions.Item label="构建计划数">
                {detailRecord.build_plans_created}
              </Descriptions.Item>
              <Descriptions.Item label="进度">
                {(() => {
                  const pct = Math.max(0, Math.min(100, Math.round(detailRecord.progress_percent || 0)))
                  return (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: 148, maxWidth: '100%' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <BulletTrack
                          value={pct}
                          max={100}
                          tone={syncStatusBulletTone(detailRecord.status)}
                          height={6}
                          ariaLabel={`同步进度 ${pct}%`}
                        />
                      </div>
                      <span className="cb-tabular" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', minWidth: 34, textAlign: 'right' }}>
                        {pct}%
                      </span>
                    </div>
                  )
                })()}
              </Descriptions.Item>
            </Descriptions>

            {(() => {
              const errors = typeof detailRecord.errors === 'string' ? (detailRecord.errors ? JSON.parse(detailRecord.errors) : []) : (detailRecord.errors || [])
              if (errors.length > 0) {
                return (
                  <div className="cb-sort-rules-list">
                    <Text strong>错误信息 ({errors.length})：</Text>
                    <div className="cb-helper-copy">
                      {errors.map((err: string, i: number) => (
                        <Alert key={i} message={err} type="error" showIcon className="cb-form-field-block" />
                      ))}
                    </div>
                  </div>
                )
              }
              return null
            })()}
          </div>
        )}
      </Modal>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*                       定时设置 子组件                              */
/* ------------------------------------------------------------------ */

function ScheduleSettingsPanel() {
  const { message } = App.useApp()
  const [scheduleForm] = Form.useForm()
  const [schedule, setSchedule] = useState<ContributorSyncScheduleConfig | null>(null)
  const [scheduleLoading, setScheduleLoading] = useState(true)
  const [scheduleHasLoaded, setScheduleHasLoaded] = useState(false)
  const [scheduleSaving, setScheduleSaving] = useState(false)
  const [cronModalOpen, setCronModalOpen] = useState(false)
  const watchedFullCron = Form.useWatch('scheduled_full_cron', scheduleForm) || schedule?.full_cron || '0 2 * * *'

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setScheduleLoading(true)
      try {
        const data = await getSyncSchedule()
        if (!cancelled) {
          setSchedule(data)
          scheduleForm.setFieldsValue({
            scheduled_enabled: data.enabled,
            scheduled_full_cron: data.full_cron || '0 2 * * *',
            scheduled_incremental_interval: data.incremental_interval_minutes,
          })
        }
      } catch { /* ignore */ } finally {
        if (!cancelled) {
          setScheduleLoading(false)
          setScheduleHasLoaded(true)
        }
      }
    }
    load()
    return () => { cancelled = true }
  }, [scheduleForm])

  const handleScheduleSave = async () => {
    try {
      const values = await scheduleForm.validateFields()
      const fullCron = values.scheduled_full_cron || schedule?.full_cron || '0 2 * * *'
      setScheduleSaving(true)
      await updateSyncSchedule({
        enabled: values.scheduled_enabled,
        full_cron: fullCron,
        incremental_interval_minutes: values.scheduled_incremental_interval,
      })
      message.success('定时同步设置已保存，Scheduler 将在下次重载时生效')
      window.dispatchEvent(new CustomEvent('settings-updated'))
      const data = await getSyncSchedule()
      setSchedule(data)
      scheduleForm.setFieldsValue({
        scheduled_enabled: data.enabled,
        scheduled_full_cron: data.full_cron || fullCron,
        scheduled_incremental_interval: data.incremental_interval_minutes,
      })
    } catch {
      message.error('保存定时同步设置失败')
    } finally {
      setScheduleSaving(false)
    }
  }

  const cronToText = (expr: string) => {
    const parts = expr.split(' ')
    if (parts.length !== 5) return expr
    const [min, hour, day, , dow] = parts
    if (dow !== '*') {
      const dayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
      const days = dow.split(',').map(n => parseInt(n)).map(n => dayNames[n] || n).join('、')
      return `每周${days} ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
    }
    if (day !== '*') return `每月${day}日 ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
    return `每天 ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
  }

  if (scheduleLoading && !scheduleHasLoaded) {
    return <LoadingState label="正在加载定时配置..." />
  }

  return (
    <div className="cb-relative" aria-busy={scheduleLoading}>
      {scheduleLoading && <RefreshProgress label="正在刷新定时配置" />}
      <Form form={scheduleForm}>
        <Form.Item
          name="scheduled_full_cron"
          hidden
          rules={[{ required: true, message: '请设置全量同步时间' }]}
        >
          <Input />
        </Form.Item>
        <div className="ws-section-header ws-section-header--plain">
          <div className="ws-section-title">
            <ClockCircleOutlined className="cb-brand-text" />
            <span>定时同步设置</span>
          </div>
          <Space>
            <Form.Item name="scheduled_enabled" valuePropName="checked" noStyle>
              <Switch size="small" checkedChildren="开" unCheckedChildren="关" />
            </Form.Item>
            <Text type="secondary" className="cb-meta-text">启用定时</Text>
          </Space>
        </div>

        <Descriptions size="small" column={1} className="cb-descriptions">
          <Descriptions.Item label={
            <Space><RocketOutlined className="cb-warning-text" /><span>每日校准时间</span></Space>
          }>
            <Space>
              <Tag color="blue" className="cb-tag-flush">{cronToText(watchedFullCron)}</Tag>
              <Text type="secondary" className="cb-meta-text">{watchedFullCron}</Text>
              <Button type="link" size="small" onClick={() => setCronModalOpen(true)}>修改</Button>
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label={
            <Space><ReloadOutlined className="cb-info-text" /><span>增量同步间隔</span></Space>
          }>
            <Space>
              <Form.Item name="scheduled_incremental_interval" noStyle>
                <InputNumber min={30} max={1440} step={30} className="cb-window-select" addonAfter="分钟" />
              </Form.Item>
              <Text type="secondary" className="cb-meta-text">
                当前 {(schedule?.incremental_interval_minutes ?? 360) / 60} 小时
              </Text>
            </Space>
          </Descriptions.Item>
        </Descriptions>

        <div className="cb-schedule-footer">
          <Text type="secondary" className="cb-meta-text">
            每日校准与增量同步都只采集新增数据；需要重建全部画像时，请在手动同步中执行“全量”
          </Text>
          <Button type="primary" loading={scheduleSaving} onClick={handleScheduleSave}>
            保存设置
          </Button>
        </div>
      </Form>

      <CronModal
        open={cronModalOpen}
        cron={watchedFullCron}
        onChange={(newCron) => {
          scheduleForm.setFieldValue('scheduled_full_cron', newCron)
        }}
        onClose={() => setCronModalOpen(false)}
      />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*                          数据同步 Tab（含子Tab）                    */
/* ------------------------------------------------------------------ */

function SyncTab({ selectedRepo }: { selectedRepo?: string }) {
  const can = usePermissions()
  return (
    <section className="ws-section-card cb-sync-shell">
      <Tabs
        tabPosition="left"
        items={[
          {
            key: 'manual',
            label: <span><CloudUploadOutlined /> 手动同步</span>,
            children: <ManualSyncPanel selectedRepo={selectedRepo} />,
          },
          {
            key: 'history',
            label: <span><ReloadOutlined /> 同步记录</span>,
            children: <SyncHistoryTab />,
          },
          {
            key: 'schedule',
            label: <span><ClockCircleOutlined /> 定时设置</span>,
            children: <ScheduleSettingsPanel />,
          },
        ].filter(({ key }) => {
            if (key === 'manual') return can('contributor.sync') || can('contributor.clear')
            return key !== 'schedule' || can('contributor.edit')
          })}
      />
    </section>
  )
}

/* ------------------------------------------------------------------ */
/*                           主页面组件                                */
/* ------------------------------------------------------------------ */

function ContributorBoard() {
   const navigate = useNavigate()
   const searchParams = new URLSearchParams(window.location.search)
    const [activeTab, setActiveTab] = useState<'quadrant' | 'ranking' | 'sync' | 'settings'>(
     () => { const tab = searchParams.get('tab'); return tab === 'ranking' || tab === 'sync' || tab === 'settings' ? tab : 'quadrant' }
    )
   const [selectedRepo, setSelectedRepo] = useState<string | undefined>(
     searchParams.get('repo') || undefined
   )
   const [repos, setRepos] = useState<string[]>([])

   const tabRef = useRef(activeTab)
   const [settingsRefreshTrigger, setSettingsRefreshTrigger] = useState(0)

   useEffect(() => {
    tabRef.current = activeTab
   }, [activeTab])

   useEffect(() => {
    const handler = () => setSettingsRefreshTrigger(t => t + 1)
    window.addEventListener('settings-updated', handler)
    return () => window.removeEventListener('settings-updated', handler)
   }, [])

   useEffect(() => {
    const controller = new AbortController()
    dedupCbFetch('cb:repos', () => getReposList())
      .then((data) => {
        if (!controller.signal.aborted) {
          setRepos(data.repos ?? [])
        }
      })
      .catch(() => { /* ignore */ })
    return () => { controller.abort() }
   }, [])

   useEffect(() => {
     const params = new URLSearchParams()
     if (activeTab !== 'quadrant') params.set('tab', activeTab)
     if (selectedRepo) params.set('repo', selectedRepo)
     const query = params.toString()
     const search = query ? '?' + query : ''
     if (window.location.search !== search) {
       navigate(`/contributor-board${search}`, { replace: true })
     }
   }, [activeTab, selectedRepo, navigate])

   const repoOptions = useMemo(() => repos.map(r => ({ label: r, value: r })), [repos])

   const tabItems = useMemo(() => [
    {
      key: 'quadrant',
      label: <><GithubOutlined /> 贡献分布</>,
      children: <QuadrantTab refreshKey={settingsRefreshTrigger} selectedRepo={selectedRepo} />,
    },
    {
      key: 'ranking',
      label: <><TrophyOutlined /> 排行榜</>,
      children: <RankingTab loading={false} selectedRepo={selectedRepo} />,
    },
    {
      key: 'sync',
      label: <><CloudUploadOutlined /> 数据同步</>,
      children: <SyncTab selectedRepo={selectedRepo} />,
    },
    {
      key: 'settings',
      label: <><ToolOutlined /> 分析设置</>,
      children: <ContributorBoardSettingsPage />,
    },
   ], [settingsRefreshTrigger, selectedRepo])

    return (
      <div className="stripe-project-page ws-container-scope ws-stack">
        {repos.length === 0 && (
          <Result
            status="warning"
            title="暂无贡献者数据"
            subTitle="首次使用请先执行全量数据同步，采集 GitHub PR/提交数据后即可使用分析功能"
            extra={<Button type="primary" onClick={() => { setActiveTab('sync'); setSelectedRepo(undefined) }}>前往数据同步</Button>}
            className="cb-empty-result"
          />
        )}

        <Tabs
          activeKey={activeTab}
          items={tabItems}
          tabBarExtraContent={repos.length > 0 ? (
            <Select
              allowClear
              aria-label="选择仓库"
              placeholder="选择仓库（影响所有 Tab）"
              value={selectedRepo}
              onChange={setSelectedRepo}
              className="cb-repo-select"
              options={repoOptions}
              suffixIcon={<SearchOutlined />}
            />
          ) : undefined}
          onChange={(key) => {
            setActiveTab(key as typeof activeTab)
          }}
        />
      </div>
    )
}

/* ------------------------------------------------------------------ */
/*                  贡献者详情页 — 图表组件                              */
/* ------------------------------------------------------------------ */

function EChartsBarChart({ data }: { data: Array<{ date: string; merged_pr_count: number; code_additions: number; code_deletions: number }> }) {
  const ref = useRef<HTMLDivElement>(null)
  const p = useChartPalette()
  const instRef = useEChartsInstance(ref)

  const option = useMemo<echarts.EChartsOption>(() => {
    const dates = data.map(d => d.date)
    const values = data.map(d => d.merged_pr_count)
    return {
      animationDuration: 200,
      animationDurationUpdate: 0,
      tooltip: {
        trigger: 'axis',
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: p.text, fontSize: 12 },
        extraCssText: ECHARTS_TOOLTIP_EXTRA_CSS,
      },
      grid: { left: 40, right: 20, top: 30, bottom: 30 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textTertiary },
      },
      yAxis: {
        type: 'value',
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textTertiary },
        splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
      },
      series: [{ type: 'bar', data: values, itemStyle: { color: p.brand, borderRadius: [4, 4, 0, 0] } }],
    }
  }, [data, p])

  useEffect(() => {
    const inst = instRef.current
    if (!inst || inst.isDisposed()) return
    inst.setOption(option, { notMerge: true })
  }, [instRef, option])

  return <div ref={ref} className="cb-full-box" />
}

function EChartsLineChart<T extends { date: string }>({ data, series, yAxes }: {
  data: T[]
  series: Array<{ name: string; dataKey: string; color: string; yAxisIndex?: number }>
  yAxes?: Array<{ name?: string; minInterval?: number }>
}) {
  const ref = useRef<HTMLDivElement>(null)
  const p = useChartPalette()
  const instRef = useEChartsInstance(ref)

  const option = useMemo<echarts.EChartsOption>(() => {
    const dates = data.map(d => d.date)
    const hasRightAxis = series.some(s => (s.yAxisIndex ?? 0) === 1)
    return {
      animationDuration: 200,
      animationDurationUpdate: 0,
      tooltip: {
        trigger: 'axis',
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: p.text, fontSize: 12 },
        extraCssText: ECHARTS_TOOLTIP_EXTRA_CSS,
      },
      legend: {
        show: series.length > 1,
        data: series.map(s => s.name),
        top: 0,
        textStyle: { fontSize: 12, color: p.textSecondary },
      },
      grid: { left: 52, right: hasRightAxis ? 56 : 20, top: hasRightAxis || series.length > 1 ? 42 : 30, bottom: 30 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textTertiary },
      },
      yAxis: hasRightAxis
        ? [
            {
              type: 'value' as const,
              min: 0,
              minInterval: yAxes?.[0]?.minInterval,
              name: yAxes?.[0]?.name,
              nameTextStyle: { color: p.textTertiary, fontSize: 12 },
              axisLine: { lineStyle: { color: p.axis } },
              axisLabel: { fontSize: 12, color: p.textTertiary },
              splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
            },
            {
              type: 'value' as const,
              min: 0,
              minInterval: yAxes?.[1]?.minInterval,
              name: yAxes?.[1]?.name,
              nameTextStyle: { color: p.textTertiary, fontSize: 12 },
              position: 'right' as const,
              axisLine: { lineStyle: { color: p.axis } },
              axisLabel: { fontSize: 12, color: p.textTertiary },
              splitLine: { show: false },
            },
          ]
        : {
            type: 'value' as const,
            min: 0,
            minInterval: yAxes?.[0]?.minInterval,
            name: yAxes?.[0]?.name,
            nameTextStyle: { color: p.textTertiary, fontSize: 12 },
            axisLine: { show: false },
            axisLabel: { fontSize: 12, color: p.textTertiary },
            splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
          },
      series: series.map(s => ({
        name: s.name,
        type: 'line' as const,
        ...(hasRightAxis ? { yAxisIndex: s.yAxisIndex ?? 0 } : {}),
        data: data.map(d => Math.max(0, Number((d as Record<string, unknown>)[s.dataKey] ?? 0))),
        smooth: false,
        symbolSize: 5,
        lineStyle: { color: s.color, width: 2 },
        itemStyle: { color: s.color },
      })),
    }
  }, [data, series, yAxes, p])

  useEffect(() => {
    const inst = instRef.current
    if (!inst || inst.isDisposed()) return
    inst.setOption(option, { notMerge: true })
  }, [instRef, option])

  return <div ref={ref} className="cb-full-box" />
}

function ModuleRankBarChart({
  data,
}: {
  data: Array<{ module: string; commit_count: number; code_additions?: number; code_deletions?: number }>
}) {
  const ref = useRef<HTMLDivElement>(null)
  const p = useChartPalette()
  const instRef = useEChartsInstance(ref)

  const option = useMemo<echarts.EChartsOption>(() => {
    const sorted = [...data].sort((a, b) => b.commit_count - a.commit_count)
    const totalCommits = sorted.reduce((sum, item) => sum + Math.max(0, item.commit_count), 0)
    const top8 = sorted.slice(0, 8)
    return {
      animationDuration: 200,
      animationDurationUpdate: 0,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: p.text, fontSize: 12 },
        extraCssText: ECHARTS_TOOLTIP_EXTRA_CSS,
        formatter: (params: unknown) => {
          const item = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number }
          const row = top8[item?.dataIndex ?? -1]
          if (!row) return ''
          const pct = totalCommits > 0 ? ((row.commit_count / totalCommits) * 100).toFixed(1) : '0.0'
          const lines = [
            `<strong>${row.module}</strong>`,
            `提交数：<b>${row.commit_count}</b>（占 ${pct}%）`,
          ]
          if (row.code_additions != null || row.code_deletions != null) {
            lines.push(`代码变更：+${(row.code_additions ?? 0).toLocaleString()} / -${(row.code_deletions ?? 0).toLocaleString()}`)
          }
          return lines.join('<br/>')
        },
      },
      grid: { left: 144, right: 64, top: 16, bottom: 26 },
      xAxis: {
        type: 'value',
        min: 0,
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textTertiary },
        splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: top8.map(d => d.module),
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textSecondary, width: 130, overflow: 'truncate' },
      },
      series: [{
        type: 'bar' as const,
        barMaxWidth: 20,
        data: top8.map((d, idx) => ({
          value: d.commit_count,
          itemStyle: {
            color: idx === 0 ? p.brand : p.info,
            borderRadius: [0, 4, 4, 0],
          },
        })),
        label: {
          show: true,
          position: 'right' as const,
          fontSize: 11,
          color: p.textSecondary,
          formatter: (params: unknown) => {
            const val = Number((params as { value?: number }).value ?? 0)
            const pct = totalCommits > 0 ? Math.round((val / totalCommits) * 100) : 0
            return `${val} (${pct}%)`
          },
        },
      }],
    }
  }, [data, p])

  useEffect(() => {
    const inst = instRef.current
    if (!inst || inst.isDisposed()) return
    inst.setOption(option, { notMerge: true })
  }, [instRef, option])

  return <div ref={ref} className="cb-full-box" />
}

function CommitTypeBarChart({ data }: { data: Array<{ commit_type: string; count: number }> }) {
  const ref = useRef<HTMLDivElement>(null)
  const p = useChartPalette()
  const instRef = useEChartsInstance(ref)

  const option = useMemo<echarts.EChartsOption>(() => {
    const sorted = [...data].sort((a, b) => b.count - a.count)
    const total = sorted.reduce((sum, d) => sum + Math.max(0, d.count), 0)
    return {
      animationDuration: 200,
      animationDurationUpdate: 0,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: p.text, fontSize: 12 },
        extraCssText: ECHARTS_TOOLTIP_EXTRA_CSS,
        formatter: (params: unknown) => {
          const item = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number }
          const row = sorted[item?.dataIndex ?? -1]
          if (!row) return ''
          const label = classificationLabels[row.commit_type] || row.commit_type
          const pct = total > 0 ? ((row.count / total) * 100).toFixed(1) : '0.0'
          return `<strong>${label}</strong> (${row.commit_type})<br/>提交数：<b>${row.count}</b>（${pct}%）`
        },
      },
      grid: { left: 96, right: 60, top: 16, bottom: 26 },
      xAxis: {
        type: 'value',
        min: 0,
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textTertiary },
        splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: sorted.map(d => classificationLabels[d.commit_type] || d.commit_type),
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textSecondary },
      },
      series: [{
        type: 'bar' as const,
        barMaxWidth: 20,
        data: sorted.map(d => d.count),
        itemStyle: { color: p.brand, borderRadius: [0, 4, 4, 0] },
        label: {
          show: true,
          position: 'right' as const,
          fontSize: 11,
          color: p.textSecondary,
          formatter: (params: unknown) => {
            const val = Number((params as { value?: number }).value ?? 0)
            const pct = total > 0 ? Math.round((val / total) * 100) : 0
            return `${val} (${pct}%)`
          },
        },
      }],
    }
  }, [data, p])

  useEffect(() => {
    const inst = instRef.current
    if (!inst || inst.isDisposed()) return
    inst.setOption(option, { notMerge: true })
  }, [instRef, option])

  return <div ref={ref} className="cb-full-box" />
}

const HEATMAP_WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const HEATMAP_OKLAB_FALLBACK_LIGHT = ['#eef2f7', '#bdd3f4', '#86aef0', '#4f8ae7', '#1668dc'] as const
const HEATMAP_OKLAB_FALLBACK_DARK = ['#202f46', '#2c4a73', '#3a669f', '#4b83cf', '#5da0ff'] as const

function resolveOklabHeatmapScale(isDark: boolean, brandColor: string): [string, string, string, string, string] {
  const fallback = isDark ? HEATMAP_OKLAB_FALLBACK_DARK : HEATMAP_OKLAB_FALLBACK_LIGHT
  if (typeof document === 'undefined') {
    return [...fallback] as [string, string, string, string, string]
  }
  const expressions = [
    isDark
      ? 'var(--surface-subtle)'
      : 'color-mix(in oklab, var(--border-subtle) 55%, var(--surface-subtle))',
    'color-mix(in oklab, var(--brand-600) 26%, var(--surface-subtle))',
    'color-mix(in oklab, var(--brand-600) 50%, var(--surface-subtle))',
    'color-mix(in oklab, var(--brand-600) 75%, var(--surface-subtle))',
    brandColor,
  ]
  try {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;'
    document.body.appendChild(probe)
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const resolved = expressions.map((expr, idx) => {
      probe.style.color = fallback[idx]
      probe.style.color = expr
      const computed = getComputedStyle(probe).color
      if (!ctx) return computed || fallback[idx]
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = fallback[idx]
      ctx.fillStyle = computed
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return a >= 255 ? `rgb(${r}, ${g}, ${b})` : fallback[idx]
    })
    probe.remove()
    return resolved as [string, string, string, string, string]
  } catch {
    return [...fallback] as [string, string, string, string, string]
  }
}

function buildHeatmapPieces(maxVal: number, scale: [string, string, string, string, string]) {
  if (maxVal <= 1) {
    return [
      { value: 0, label: '0', color: scale[0] },
      { min: 1, label: '≥1', color: scale[4] },
    ]
  }
  if (maxVal === 2) {
    return [
      { value: 0, label: '0', color: scale[0] },
      { value: 1, label: '1', color: scale[2] },
      { min: 2, label: '2+', color: scale[4] },
    ]
  }
  if (maxVal === 3) {
    return [
      { value: 0, label: '0', color: scale[0] },
      { value: 1, label: '1', color: scale[1] },
      { value: 2, label: '2', color: scale[3] },
      { min: 3, label: '3+', color: scale[4] },
    ]
  }
  const q1 = Math.max(1, Math.ceil(maxVal * 0.25))
  const q2 = Math.max(q1 + 1, Math.ceil(maxVal * 0.5))
  const q3 = Math.max(q2 + 1, Math.ceil(maxVal * 0.75))
  return [
    { value: 0, label: '0', color: scale[0] },
    { min: 1, max: q1, label: q1 === 1 ? '1' : `1–${q1}`, color: scale[1] },
    { min: q1 + 1, max: q2, label: q1 + 1 === q2 ? `${q2}` : `${q1 + 1}–${q2}`, color: scale[2] },
    { min: q2 + 1, max: q3, label: q2 + 1 === q3 ? `${q3}` : `${q2 + 1}–${q3}`, color: scale[3] },
    { min: q3 + 1, label: q3 + 1 >= maxVal ? `${maxVal}` : `${q3 + 1}–${maxVal}`, color: scale[4] },
  ]
}

function ContributorHeatmapChart({ data }: { data: Array<{ date: string; commit_count: number; weekDay: number }> }) {
  const ref = useRef<HTMLDivElement>(null)
  const p = useChartPalette()
  const instRef = useEChartsInstance(ref)

  const option = useMemo<echarts.EChartsOption | null>(() => {
    if (!data.length) return null
    const sorted = [...data].sort((a, b) => a.date.localeCompare(b.date))
    const firstDate = dayjs(sorted[0].date)
    const firstWeekday = (firstDate.day() + 6) % 7 // 0=周一 .. 6=周日
    const gridStart = firstDate.subtract(firstWeekday, 'day')

    let maxWeekIdx = 0
    let maxVal = 1
    const heatData = sorted.map(d => {
      const dt = dayjs(d.date)
      const dayDiff = Math.max(0, dt.diff(gridStart, 'day'))
      const weekIdx = Math.floor(dayDiff / 7)
      const weekdayIdx = (dt.day() + 6) % 7
      if (weekIdx > maxWeekIdx) maxWeekIdx = weekIdx
      if (d.commit_count > maxVal) maxVal = d.commit_count
      return {
        value: [weekIdx, weekdayIdx, d.commit_count] as [number, number, number],
        name: d.date,
      }
    })

    const totalWeeks = Math.max(maxWeekIdx + 1, 1)
    const weekLabels = Array.from({ length: totalWeeks }, (_, w) =>
      gridStart.add(w * 7, 'day').format('MM/DD'),
    )
    const scale = resolveOklabHeatmapScale(p.isDark, p.brand)
    const pieces = buildHeatmapPieces(maxVal, scale)

    return {
      animation: false,
      tooltip: {
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: p.text, fontSize: 12 },
        extraCssText: ECHARTS_TOOLTIP_EXTRA_CSS,
        formatter: (params: unknown) => {
          const item = params as { value: [number, number, number]; name?: string }
          const [weekIdx, wd, cnt] = item.value
          const dateLabel = item.name || `第 ${weekIdx + 1} 周`
          const dayLabel = HEATMAP_WEEKDAY_LABELS[wd] ?? ''
          return `${dateLabel} (${dayLabel})<br/>贡献 <b>${cnt}</b> 次`
        },
      },
      grid: { left: 46, right: 20, top: 20, bottom: 48 },
      xAxis: {
        type: 'category',
        data: weekLabels,
        splitArea: { show: false },
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textTertiary },
      },
      yAxis: {
        type: 'category' as const,
        data: HEATMAP_WEEKDAY_LABELS,
        inverse: true,
        splitArea: { show: false },
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 12, color: p.textTertiary },
      },
      visualMap: {
        type: 'piecewise',
        dimension: 2,
        orient: 'horizontal' as const,
        left: 'center',
        bottom: 0,
        itemWidth: 14,
        itemHeight: 12,
        itemGap: 10,
        textStyle: { fontSize: 11, color: p.textSecondary },
        pieces,
      },
      series: [{
        type: 'heatmap' as const,
        data: heatData,
        label: { show: false },
        itemStyle: {
          borderColor: p.surface,
          borderWidth: 2,
          borderRadius: 3,
        },
      }],
    }
  }, [data, p])

  useEffect(() => {
    const inst = instRef.current
    if (!inst || inst.isDisposed()) return
    if (option) {
      inst.setOption(option, { notMerge: true })
    } else {
      inst.clear()
    }
  }, [instRef, option])

  return <div ref={ref} className="cb-full-box" />
}

export { ContributorDetailPage }
export default ContributorBoard
