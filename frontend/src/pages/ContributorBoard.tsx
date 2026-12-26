import { isAxiosError } from 'axios'
import { responseErrorText } from '../utils/requestError'
import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import * as echarts from 'echarts'
import {useNavigate, useParams} from 'react-router-dom'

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
  Avatar,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Divider,
  Empty,
  Form,
  Input,
  InputNumber,
  message,
  Modal,
  Popover,
  Progress,
  Radio,
  Result,
  Row,
  Select,
  Slider,
  Space,
  Spin,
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
import { useChartPalette, type ChartPalette } from '../utils/chartPalette'

const { Title, Text, Paragraph } = Typography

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
  ENCOURAGE: 'var(--brand-600)',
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

const quadrantRoleLabels: Record<string, string> = {
  star: '明星',
  active: '活跃',
  observer: '观察',
  at_risk: '流失风险',
}

const quadrantRoleColors: Record<string, string> = {
  star: 'gold',
  active: 'blue',
  observer: 'default',
  at_risk: 'red',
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

const axisOptions = [
  { label: '出错评分', value: 'error_score' },
  { label: '检视次数', value: 'review_count' },
  { label: 'PR合并数', value: 'merged_pr_count' },
  { label: '代码行数', value: 'code_additions' },
]

const axisLabels: Record<string, string> = {
  error_score: '出错评分',
  review_count: '检视次数',
  merged_pr_count: 'PR合并数',
  code_additions: '代码行数',
}

type ViewMode = 'single' | 'quad'

/* ------------------------------------------------------------------ */
/*  独立 ECharts 散点图组件 — 各自管理实例生命周期                      */
/* ------------------------------------------------------------------ */

function SingleChart({
  data,
  yLabel,
  highlightedLogins,
  height = 750,
  sourceTab = 'quadrant',
}: {
  data: ScatterDataPoint[];
  yLabel: string;
  quadX: number;
  quadY: number;
  highlightedLogins: Set<string>;
  height?: number;
  sourceTab?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const disabledQuadsRef = useRef(new Set<string>())
  const p = useChartPalette()
  const qColors = useMemo(() => getQuadrantChartColors(p), [p])

  const buildOption = useCallback((disabled: Set<string>): echarts.EChartsOption | null => {
    let filtered = data
    if (highlightedLogins.size > 0) {
      filtered = filtered.filter(pt => highlightedLogins.has(pt.login))
    }
    if (disabled.size > 0 && highlightedLogins.size === 0) {
      filtered = filtered.filter(pt => !disabled.has(pt.quadrant))
    }
    if (filtered.length === 0) return null

    const fXMax = Math.max(...filtered.map(pt => pt.x), 1)
    const fYMax = Math.max(...filtered.map(pt => pt.y), 1)
    const xMax = Math.ceil((fXMax + 1) * 1.15)
    const yMax = Math.max(15, Math.ceil((fYMax + 1) * 1.15))

    const series: echarts.SeriesOption[] = []
    const allQuads = ['INCENTIVE', 'ENCOURAGE', 'IMPROVE', 'REPLACE']
    for (const q of allQuads) {
      const qData = filtered.filter(pt => pt.quadrant === q)
      series.push({
        type: 'scatter',
        name: distributionLabels[q],
        symbolSize: () => highlightedLogins.size > 0 ? 10 : 8,
        data: qData.length === 0 ? [] : qData.map((pt, idx) => {
          const isHighlighted = highlightedLogins.has(pt.login)
          return {
            value: [pt.x, pt.y, pt.z, idx],
            login: pt.login,
            quadrant: pt.quadrant,
            itemStyle: {
              color: qColors[q],
              opacity: highlightedLogins.size === 0 || isHighlighted ? 0.9 : 0.15,
            },
          }
        }),
      })
    }

    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        textStyle: { color: p.text },
        formatter: (params) => {
          const raw = (Array.isArray(params) ? params[0] : params).data
          if (!isScatterDatum(raw)) return ''
          const [xVal, yVal, zVal] = raw.value
          const login = raw.login
          const quadrant = raw.quadrant
          if (!login) return ''
          const isMatch = highlightedLogins.has(login)
          return `
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
              <img src="https://avatars.githubusercontent.com/${login}" style="width:20px;height:20px;border-radius:50%;" />
              <strong>${login}</strong>
              ${isMatch ? `<span style="background:${p.brandSoft};border:1px solid ${p.brand};color:${p.brand};padding:1px 8px;border-radius:4px;font-size:12px;font-weight:bold;margin-left:6px;">匹配</span>` : ''}
            </div>
            <div style="border-top:1px solid ${p.tooltipBorder};padding-top:6px;">
              贡献分数: <b>${xVal.toFixed(1)}</b><br/>
              ${yLabel}: <b>${yVal.toFixed(1)}</b><br/>
              合并 PR: <b>${zVal}</b><br/>
              象限: <span style="color:${qColors[quadrant]};font-weight:bold">${distributionLabels[quadrant] || quadrant}</span>
            </div>
          `
        },
      },
      legend: {
        orient: 'horizontal',
        bottom: 0,
        data: allQuads.map(q => ({
          name: distributionLabels[q],
          itemStyle: { color: qColors[q] },
        })),
        textStyle: { fontSize: 12, color: p.textTertiary },
        itemGap: 24,
        itemWidth: 12,
        itemHeight: 12,
        selected: Object.fromEntries(allQuads.map(q => [distributionLabels[q], !disabled.has(q)])),
      },
      grid: {
        left: 60,
        right: 16,
        top: 10,
        bottom: 40,
      },
      xAxis: {
        type: 'value',
        nameLocation: 'middle',
        nameGap: 36,
        min: 0,
        max: xMax,
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { color: p.textTertiary },
        nameTextStyle: { color: p.textSecondary },
        splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
        scale: true,
      },
      yAxis: {
        type: 'value',
        name: yLabel,
        nameLocation: 'middle',
        nameGap: 44,
        min: 0,
        max: yMax,
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { color: p.textTertiary },
        nameTextStyle: { color: p.textSecondary },
        splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
        scale: true,
      },
      dataZoom: [
        { type: 'inside', xAxisIndex: 0, filterMode: 'filter', zoomOnMouseWheel: true, moveOnMouseWheel: true },
        { type: 'inside', yAxisIndex: 0, filterMode: 'filter', zoomOnMouseWheel: true, moveOnMouseWheel: true },
      ],
      series,
      graphic: [],
    }
  }, [data, yLabel, highlightedLogins, p, qColors])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const inst = echarts.init(el)
    const opt = buildOption(disabledQuadsRef.current)
    if (opt) inst.setOption(opt, true)

    inst.on('click', (params) => {
      if (isScatterDatum(params.data) && params.data.login) navigateToDetail(navigate, params.data.login, sourceTab, undefined)
    })

    inst.on('legendselectchanged', (params) => {
      if (!params || typeof params !== 'object' || !('selected' in params) || !params.selected || typeof params.selected !== 'object') return
      const selected = new Map(Object.entries(params.selected))
      const newDisabled = new Set<string>()
      for (const q of ['INCENTIVE', 'ENCOURAGE', 'IMPROVE', 'REPLACE']) {
        if (!selected.get(distributionLabels[q])) {
          newDisabled.add(q)
        }
      }
      disabledQuadsRef.current = newDisabled
      const newOpt = buildOption(newDisabled)
      if (newOpt) inst.setOption(newOpt, true)
    })

    const onResize = () => inst.resize()
    window.addEventListener('resize', onResize)

    return () => {
      window.removeEventListener('resize', onResize)
      inst.dispose()
    }
  }, [buildOption, navigate, sourceTab])

  return <div ref={containerRef} style={{ height, width: '100%' }} />
}

function QuadSubChart({
  option,
  title,
  color,
  count,
  height = 350,
}: {
  option: echarts.EChartsOption | null;
  title: string;
  color: string;
  count: number;
  height?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const inst = echarts.init(el)
    if (option) inst.setOption(option, true)

    inst.on('click', (params) => {
      if (isScatterDatum(params.data) && params.data.login) navigateToDetail(navigate, params.data.login, title.toLowerCase(), undefined)
    })

    const onResize = () => inst.resize()
    window.addEventListener('resize', onResize)

    return () => {
      window.removeEventListener('resize', onResize)
      inst.dispose()
    }
  }, [option, navigate, title])

  return (
    <Card
      size="small"
      title={
        <span>
          <span
            style={{
              display: 'inline-block',
              width: 8,
              height: 8,
              borderRadius: '50%',
              backgroundColor: color,
              marginRight: 6,
            }}
          />
          {title} ({count})
        </span>
      }
      style={{ width: '100%' }}
      styles={{ body: { padding: '4px 8px 8px' } }}
    >
      <div ref={containerRef} style={{ height, width: '100%' }} />
    </Card>
  )
}

const quadOrder = ['INCENTIVE', 'ENCOURAGE', 'IMPROVE', 'REPLACE']

function isScatterDatum(data: unknown): data is { value: number[]; login: string; quadrant: string } {
  return typeof data === 'object' && data !== null
    && 'value' in data && Array.isArray(data.value) && data.value.length >= 3
    && data.value.every((value) => typeof value === 'number')
    && 'login' in data && typeof data.login === 'string'
    && 'quadrant' in data && typeof data.quadrant === 'string'
}

function buildScatterOption(
  data: ScatterDataPoint[],
  yLabel: string,
  quadX: number,
  quadY: number,
  highlightedLogins: Set<string>,
  palette: ChartPalette,
  quadFilter?: string,
  isSearchMode?: boolean,
  showXAxisName?: boolean,
): echarts.EChartsOption | null {
  const qColors = getQuadrantChartColors(palette)
  let filtered = quadFilter ? data.filter(pt => pt.quadrant === quadFilter) : data

  if (isSearchMode && filtered.length > 0) {
    filtered = filtered.filter(pt => highlightedLogins.has(pt.login))
  }

  if (filtered.length === 0) {
    return null
  }

  const fXMax = Math.max(...filtered.map(pt => pt.x), 1)
  const fYMax = Math.max(...filtered.map(pt => pt.y), 1)

  const xMax = Math.ceil((fXMax + 1) * 1.15)
  const yMax = Math.max(15, Math.ceil((fYMax + 1) * 1.15))

  const series: echarts.SeriesOption[] = []
  const quadsToShow = quadFilter ? [quadFilter] : ['INCENTIVE', 'ENCOURAGE', 'IMPROVE', 'REPLACE']

  for (const q of quadsToShow) {
    const qData = filtered.filter(pt => pt.quadrant === q)
    if (qData.length === 0 && !quadFilter) continue

    series.push({
      type: 'scatter',
      name: distributionLabels[q],
      symbolSize: () => isSearchMode && qData.length <= 20 ? 12 : (highlightedLogins.size > 0 ? 10 : 8),
      data: qData.map((pt, idx) => {
        const isHighlighted = highlightedLogins.has(pt.login)
        return {
          value: [pt.x, pt.y, pt.z, idx],
          login: pt.login,
          quadrant: pt.quadrant,
          itemStyle: {
            color: qColors[q],
            opacity: highlightedLogins.size === 0 || isHighlighted ? 0.9 : 0.15,
          },
        }
      }),
    })
  }

  return {
    tooltip: {
      trigger: 'item',
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      textStyle: { color: palette.text },
      formatter: (params) => {
        const raw = (Array.isArray(params) ? params[0] : params).data
        if (!isScatterDatum(raw)) return ''
        const [xVal, yVal, zVal] = raw.value
        const login = raw.login
        const quadrant = raw.quadrant
        if (!login) return ''
        const isMatch = highlightedLogins.has(login)
        return `
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
            <img src="https://avatars.githubusercontent.com/${login}" style="width:20px;height:20px;border-radius:50%;" />
            <strong>${login}</strong>
            ${isMatch ? `<span style="background:${palette.brandSoft};border:1px solid ${palette.brand};color:${palette.brand};padding:1px 6px;border-radius:4px;font-size:11px;font-weight:bold;">匹配</span>` : ''}
          </div>
          <div style="border-top:1px solid ${palette.tooltipBorder};padding-top:6px;">
            贡献分数: <b>${xVal.toFixed(1)}</b><br/>
            ${yLabel}: <b>${yVal.toFixed(1)}</b><br/>
            合并 PR: <b>${zVal}</b><br/>
            象限: <span style="color:${qColors[quadrant]};font-weight:bold">${distributionLabels[quadrant] || quadrant}</span>
          </div>
        `
      },
    },
    legend: quadFilter ? undefined : {
      orient: 'horizontal',
      bottom: 0,
      data: ['INCENTIVE', 'ENCOURAGE', 'IMPROVE', 'REPLACE'].map(q => ({
        name: distributionLabels[q],
        itemStyle: { color: qColors[q] },
      })),
      textStyle: { fontSize: 12, color: palette.textTertiary },
      itemGap: 24,
      itemWidth: 12,
      itemHeight: 12,
    },
    grid: {
      left: 60,
      right: quadFilter ? 12 : 16,
      top: quadFilter ? 8 : 10,
      bottom: quadFilter ? 16 : 40,
    },
    xAxis: {
      type: 'value',
      name: showXAxisName ? '贡献分数' : undefined,
      nameLocation: 'middle',
      nameGap: 36,
      min: 0,
      max: xMax,
      axisLine: { lineStyle: { color: palette.axis } },
      axisTick: { show: false },
      axisLabel: { color: palette.textTertiary },
      nameTextStyle: { color: palette.textSecondary },
      splitLine: { lineStyle: { type: 'dashed', color: palette.grid } },
      scale: true,
    },
    yAxis: {
      type: 'value',
      name: yLabel,
      nameLocation: 'middle',
      nameGap: 44,
      min: 0,
      max: yMax,
      axisLine: { lineStyle: { color: palette.axis } },
      axisTick: { show: false },
      axisLabel: { color: palette.textTertiary },
      nameTextStyle: { color: palette.textSecondary },
      splitLine: { lineStyle: { type: 'dashed', color: palette.grid } },
      scale: true,
    },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0, filterMode: 'filter', zoomOnMouseWheel: true, moveOnMouseWheel: true },
      { type: 'inside', yAxisIndex: 0, filterMode: 'filter', zoomOnMouseWheel: true, moveOnMouseWheel: true },
    ],
    series,
    graphic: [],
  }
}

function QuadrantTab({ refreshKey, selectedRepo }: { refreshKey?: number; selectedRepo?: string }) {
  const p = useChartPalette()
  const [searchLogin, setSearchLogin] = useState('')
  const [quadrantData, setQuadrantData] = useState<QuadrantData | null>(null)
  const [quadrantLoading, setQuadrantLoading] = useState(true)
  const [quadrantHasLoaded, setQuadrantHasLoaded] = useState(false)
  const [quadrantError, setQuadrantError] = useState<string | null>(null)
  const [yAxisType, setYAxisType] = useState('review_count')
  const [viewMode, setViewMode] = useState<ViewMode>('single')

  useEffect(() => {
    let cancelled = false
    const loadSettings = async () => {
      try {
        const data = await getContributorBoardSettings()
        if (!cancelled) setYAxisType(data.quadrant_config.y_axis_type)
      } catch { /* ignore */ }
    }
    loadSettings()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    const reloadAxis = async () => {
      try {
        const data = await getContributorBoardSettings()
        if (!cancelled) setYAxisType(data.quadrant_config.y_axis_type)
      } catch { /* ignore */ }
    }
    if (refreshKey && refreshKey > 0) reloadAxis()
    return () => { cancelled = true }
  }, [refreshKey])

  const loadQuadrant = useCallback(async (axis: string, repo: string | undefined) => {
    setQuadrantLoading(true)
    setQuadrantError(null)
    try {
      const data = await getQuadrantData({ y_axis_type: axis, repo_name: repo || null })
      await new Promise(r => setTimeout(r, 400))
      setQuadrantData(data)
    } catch {
      setQuadrantError('贡献分布加载失败，请稍后重试')
    } finally {
      setQuadrantLoading(false)
      setQuadrantHasLoaded(true)
    }
  }, [])

  useEffect(() => {
    loadQuadrant(yAxisType, selectedRepo)
  }, [yAxisType, selectedRepo, loadQuadrant])

  const scatterData: ScatterDataPoint[] = useMemo(() => {
    const deduped = new Map<string, ScatterDataPoint>()
    ;(quadrantData?.points ?? []).forEach(p => {
      const pt: ScatterDataPoint = {
        x: p.contribution_score, y: p.y_value, z: p.merged_pr_count, login: p.login, quadrant: p.quadrant,
      }
      const existing = deduped.get(p.login)
      if (!existing || pt.z > existing.z || (pt.z === existing.z && pt.x > existing.x)) {
        deduped.set(p.login, pt)
      }
    })
    return Array.from(deduped.values())
  }, [quadrantData])

  const isHighlightedPoint = useCallback((login: string) => {
    if (!searchLogin.trim()) return false
    return login.toLowerCase().includes(searchLogin.trim().toLowerCase())
  }, [searchLogin])

  const highlightedLogins = useMemo(() => {
    const s = new Set<string>()
    scatterData.forEach(p => { if (isHighlightedPoint(p.login)) s.add(p.login) })
    return s
  }, [scatterData, isHighlightedPoint])

  const yLabel = axisLabels[yAxisType] || 'Y轴评分'
  const quadX = quadrantData?.quad_x ?? 0
  const quadY = quadrantData?.quad_y ?? 0



  const quadOptions = useMemo(() => {
    return quadOrder.map(q =>
      buildScatterOption(scatterData, yLabel, quadX, quadY, highlightedLogins, p, q),
    )
  }, [scatterData, yLabel, quadX, quadY, highlightedLogins, p])

  const handleLocate = () => {
    if (!searchLogin.trim()) return
    const found = scatterData.filter(p => p.login.toLowerCase().includes(searchLogin.trim().toLowerCase()))
    if (found.length > 0) {
      message.success(`找到 ${found.length} 位贡献者: ${found.map(p => p.login).join(', ')} (点击散点查看详情)`)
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
        className="ws-section-card"
        style={{ position: 'relative' }}
        aria-busy={quadrantLoading}
      >
        {quadrantLoading && quadrantHasLoaded && <RefreshProgress label="正在刷新贡献分布" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">贡献分布图（相对位置）</div>
          </div>
          <div className="ws-section-actions">
            <Tag color="blue" style={{ margin: 0 }}>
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
              options={axisOptions}
              style={{ width: 110 }}
            />
            <Input
              placeholder="输入用户名模糊搜索"
              aria-label="搜索贡献者用户名"
              value={searchLogin}
              onChange={e => setSearchLogin(e.target.value)}
              allowClear
              size="small"
              style={{ width: 200 }}
              prefix={<SearchOutlined />}
              onPressEnter={handleLocate}
            />
          </div>
        </div>
        <div className="ws-section-body" style={{ padding: '12px 16px 16px' }}>
          {quadrantLoading && !quadrantHasLoaded ? (
            <LoadingState label="正在加载贡献分布..." />
          ) : scatterData.length > 0 ? (
            viewMode === 'single' ? (
              <SingleChart key="single" data={scatterData} yLabel={yLabel} quadX={quadX} quadY={quadY} highlightedLogins={highlightedLogins} height={700} />
            ) : (
              <div className="ws-bento-2col">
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
              <Empty description="暂无数据 — 先执行同步采集" />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

type SortRule = { field: string; order: 'asc' | 'desc' }

const sortableColumns: { key: string; label: string }[] = [
  { key: 'pr_count', label: 'PR 数' },
  { key: 'merged_pr_count', label: '合并 PR' },
  { key: 'pending_pr_count', label: '开放 PR' },
  { key: 'code_additions', label: '代码增加' },
  { key: 'code_deletions', label: '代码删除' },
  { key: 'review_count', label: 'Review 数' },
  { key: 'approval_count', label: 'Approval 数' },
  { key: 'login', label: '用户名' },
]

function RankingTab({ loading: _, selectedRepo }: { loading: boolean; selectedRepo: string | undefined }) {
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

  const fetchRanking = useCallback(async (page: number, size: number) => {
    const seq = ++fetchSeqRef.current
    setRankingLoading(true)
    setRankingError(null)
    try {
      const sortField = sortRules.length > 0 ? sortRules[0].field : 'contribution_score'
      const sortDir = sortRules.length > 0 ? sortRules[0].order : 'desc'
      const data = await getRanking(roleType, size, {
        repo_name: selectedRepo || null,
        sort_by: sortField,
        sort_order: sortDir,
        offset: (page - 1) * size,
        quadrant: quadrantFilter || undefined,
        // 排行榜不再使用 Y 轴判定
        days: rankingDays,
        search: debouncedSearch || undefined,
        sort_rules: sortRules,
      })
      if (seq !== fetchSeqRef.current) return
      setRankings(data.rankings)
      setRankingTotal(data.total)
      setRankingSyncedAt(data.last_synced_at || null)
      setHasLoadedOnce(true)
    } catch {
      if (seq !== fetchSeqRef.current) return
      setRankingError('排行榜加载失败，请稍后重试')
    } finally {
      if (seq === fetchSeqRef.current) {
        setRankingLoading(false)
        setHasLoadedOnce(true)
      }
    }
  }, [roleType, selectedRepo, sortRules, quadrantFilter, rankingDays, debouncedSearch])

  useEffect(() => {
    fetchRanking(pagination.current, pagination.pageSize)
  }, [fetchRanking, pagination.current, pagination.pageSize])

  // 异步加载 stats 和 settings（不阻塞排行榜表格）
  useEffect(() => {
    let cancelled = false
    const loadStats = async () => {
      try {
        const [_roleStats] = await Promise.all([
          getRoleStats({ repo_name: selectedRepo || undefined, days: rankingDays }),
          getContributorBoardSettings().catch(() => null),
        ])
        if (!cancelled) {
          setRoleStats(_roleStats)
          // settings 加载仅用于显示权重/配置面板，排行榜 Y 轴已固定为 error_score
        }
      } catch { /* ignore */ }
    }
    loadStats()
    return () => { cancelled = true }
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

  const rankingColumns = [
    {
      title: '排名',
      dataIndex: 'rank',
      key: 'rank',
      width: 70,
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
      width: 200,
      render: (login: string, record: RankingItem) => (
        <Space direction="vertical" size={0}>
          <Space size={4}>
            <Avatar src={record.avatar_url} size="small" icon={<GithubOutlined />} />
            <a onClick={() => navigateToDetail(navigate, login, 'ranking', selectedRepo)} style={{ cursor: 'pointer' }}>
              {login}
            </a>
            {record.is_bot && <Tag color="purple" style={{ marginLeft: 4, fontSize: 11 }}>Bot</Tag>}
          </Space>
          {record.primary_email && (
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)', paddingLeft: 28 }}>{record.primary_email}</span>
          )}
        </Space>
      ),
    },
    {
      title: '公司',
      dataIndex: 'company',
      key: 'company',
      width: 80,
      render: (company: string | null) => company ? <Tag color="blue">{company}</Tag> : <span style={{ color: 'var(--text-tertiary)' }}>—</span>,
    },
    {
      title: '工号',
      dataIndex: 'employee_id',
      key: 'employee_id',
      width: 100,
      render: (id: string | null) => id ? <Tag color="cyan">{id}</Tag> : '-',
    },
    {
      title: '分数',
      dataIndex: 'score',
      key: 'score',
      width: 100,
      align: 'right' as const,
      onCell: tabularCell,
      render: (score: number) => <Text strong>{score.toFixed(1)}</Text>,
    },
    {
      title: '合并 PR',
      dataIndex: 'merged_pr_count',
      key: 'merged_pr_count',
      width: 100,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => <Tag color="green">{val}</Tag>,
    },
    {
      title: '开放 PR',
      dataIndex: 'pending_pr_count',
      key: 'pending_pr_count',
      width: 100,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => val > 0 ? <Tag color="orange">{val}</Tag> : '-',
    },
    {
      title: 'Commits',
      dataIndex: 'commit_count',
      key: 'commit_count',
      width: 90,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => val > 0 ? <Tag color="geekblue">{val}</Tag> : '-',
    },
    {
      title: '代码增加',
      dataIndex: 'code_additions',
      key: 'code_additions',
      width: 110,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => <Text style={{ color: 'var(--status-success)' }}>+{val}</Text>,
    },
    {
      title: '代码删除',
      dataIndex: 'code_deletions',
      key: 'code_deletions',
      width: 110,
      align: 'right' as const,
      onCell: tabularCell,
      render: (val: number) => <Text style={{ color: 'var(--status-danger)' }}>-{val}</Text>,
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
      width: 90,
      render: (q: string | null) => q ? <Tag color={quadrantTagColors[q] || 'default'}>{quadrantLabels[q] || q}</Tag> : '-',
    },
    {
      title: '角色',
      dataIndex: 'role_label',
      key: 'role_label',
      width: 80,
      render: (r: string | null) => r ? <Tag color={roleColors[r]}>{roleLabels[r] || r}</Tag> : '-',
    },
  ]

  const sortRuleLabels = sortRules.map(r =>
    `${sortableColumns.find(c => c.key === r.field)?.label ?? r.field} ${r.order === 'asc' ? '↑' : '↓'}`
  ).join(' → ')

  return (
    <div className="ws-stack">
      <div
        className="ws-command-bar ws-command-bar--subtle"
        role="toolbar"
        aria-label="排行榜筛选与操作"
      >
        <div className="ws-command-bar__start">
          <div role="group" aria-label="榜单角色" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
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
          <div role="group" aria-label="活跃窗口" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>活跃窗口:</span>
            <Select
              aria-label="活跃窗口"
              value={rankingDays}
              onChange={(v) => { setRankingDays(v); setPagination(p => ({ ...p, current: 1 })) }}
              style={{ width: 120 }}
              options={[
                { label: '近 7 天', value: 7 },
                { label: '近 30 天', value: 30 },
                { label: '近 60 天', value: 60 },
                { label: '近 90 天', value: 90 },
                { label: '近 180 天', value: 180 },
                { label: '近 365 天', value: 365 },
                { label: '全部时间', value: 3650 },
              ]}
            />
          </div>
          <span className="ws-command-bar__divider" role="separator" aria-orientation="vertical" aria-hidden="true" />
          <div role="group" aria-label="象限筛选" style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>象限筛选:</span>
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
                        background: `color-mix(in srgb, ${quadrantCssColors[q]} 14%, transparent)`,
                        color: quadrantCssColors[q],
                      }
                    : {
                        borderColor: `color-mix(in srgb, ${quadrantCssColors[q]} 38%, transparent)`,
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
          <Tag color="blue" style={{ margin: 0 }}>
            数据截至 {rankingSyncedAt ? fromTimezoneNow(rankingSyncedAt) : '未知'}
          </Tag>
          <Button
            icon={<ReloadOutlined spin={rankingLoading && hasLoadedOnce} />}
            onClick={() => { fetchRanking(pagination.current, pagination.pageSize) }}
          >
            刷新数据
          </Button>
          <Button icon={<DownloadOutlined />} loading={exportingCsv} onClick={handleExportCSV}>
            导出CSV
          </Button>
        </div>
      </div>

      <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="排行榜核心统计">
        <Statistic
          title="贡献者（作者）人数"
          value={roleStats?.developer_count ?? 0}
          valueStyle={{ color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="评审人人数"
          value={roleStats?.reviewer_count ?? 0}
          valueStyle={{ color: 'var(--brand-500)', fontVariantNumeric: 'tabular-nums' }}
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
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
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
                  <div style={{ maxWidth: 360 }}>
                    分数与分层按累计贡献计算；代码行只统计 merged PR；Review 为提交次数；Approval 为历史 APPROVED 次数；开放 PR 为当前仍 Open 的 PR；活跃窗口只筛选期间有活动的贡献者
                  </div>
                }
              >
                <button
                  type="button"
                  aria-label="查看排行榜统计口径说明"
                  aria-expanded={methodologyOpen}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minInlineSize: 24,
                    minBlockSize: 24,
                    padding: 0,
                    border: 0,
                    background: 'transparent',
                    color: 'var(--text-tertiary)',
                    cursor: 'pointer',
                    borderRadius: 4,
                  }}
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
              style={{ width: 200 }}
              prefix={<SearchOutlined />}
            />
            <Button
              icon={<SortAscendingOutlined />}
              onClick={handleAddSortRule}
              style={sortRules.length > 0 ? { borderColor: 'var(--brand-600)', color: 'var(--brand-600)' } : undefined}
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
            <div style={{ padding: '12px 16px 0' }}>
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
                columns={rankingColumns}
                dataSource={displayData}
                rowKey="login"
                loading={false}
                scroll={{ x: 'max-content' }}
                pagination={{
                  current: pagination.current,
                  pageSize: pagination.pageSize,
                  total: rankingTotal,
                  pageSizeOptions: [10, 20, 50],
                  showSizeChanger: true,
                  showTotal: (total) => `共 ${total} 条`,
                  showQuickJumper: true,
                  onChange: (page, size) => {
                    setPagination({ current: page, pageSize: size })
                  },
                }}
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
            <Select options={sortableColumns.map(c => ({ label: c.label, value: c.key }))} />
          </Form.Item>
          <Form.Item name="order" label="排序方式" initialValue="desc">
            <Radio.Group>
              <Radio value="desc">降序 ↓</Radio>
              <Radio value="asc">升序 ↑</Radio>
            </Radio.Group>
          </Form.Item>
        </Form>

        {sortRules.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <Text strong>当前排序规则：</Text>
            <div style={{ marginTop: 8 }}>
              {sortRules.map((rule, idx) => (
                <Tag
                  key={idx}
                  closable
                  onClose={() => handleRemoveSortRule(idx)}
                  style={{ marginBottom: 4, fontSize: 13 }}
                >
                  {idx + 1}. {sortableColumns.find(c => c.key === rule.field)?.label ?? rule.field} {rule.order === 'asc' ? '↑ 升序' : '↓ 降序'}
                </Tag>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*                            设置 Tab                                */
/* ------------------------------------------------------------------ */

function CronModal({ open, cron, onChange, onClose }: {
  open: boolean
  cron: string
  onChange: (cron: string) => void
  onClose: () => void
}) {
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

  const presetCardStyle = (val: string) => ({
    padding: '8px 14px',
    borderRadius: 8,
    border: `1.5px solid ${val === selectedPreset ? 'var(--brand-600)' : 'var(--border-subtle)'}`,
    background: val === selectedPreset ? 'var(--brand-50)' : 'var(--surface-subtle)',
    color: val === selectedPreset ? 'var(--brand-600)' : 'var(--text-secondary)',
    fontWeight: val === selectedPreset ? 600 : 400,
    cursor: 'pointer',
    textAlign: 'center' as const,
    fontSize: 13,
    transition: 'border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease',
    userSelect: 'none' as const,
  })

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
        description={<Text code style={{ fontSize: 11 }}>{cron}</Text>}
        type="info"
        showIcon
        style={{ marginBottom: 16, fontSize: 13 }}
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
                  <div key={group.title} style={{ marginBottom: 14 }}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>{group.title}</Text>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {group.items.map(p => (
                        <div
                          key={p.value}
                          style={presetCardStyle(p.value)}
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
                <Text type="secondary" style={{ display: 'block', marginBottom: 16, fontSize: 13 }}>
                  每天在固定时间执行全量同步
                </Text>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'center' }}>
                  <Select
                    value={customHour}
                    onChange={v => setCustomHour(v)}
                    style={{ width: 100 }}
                    options={Array.from({ length: 24 }, (_, i) => ({ label: `${i.toString().padStart(2, '0')}`, value: i }))}
                  />
                  <Text style={{ fontSize: 20, fontWeight: 600 }}>:</Text>
                  <Select
                    value={customMinute}
                    onChange={v => setCustomMinute(v)}
                    style={{ width: 100 }}
                    options={[{ label: '00', value: 0 }, { label: '15', value: 15 }, { label: '30', value: 30 }, { label: '45', value: 45 }]}
                  />
                </div>
                <div style={{ textAlign: 'center', marginTop: 12 }}>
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
                <Text type="secondary" style={{ display: 'block', marginBottom: 12, fontSize: 13 }}>
                  选择星期几，设定执行时间
                </Text>
                <div style={{ display: 'flex', gap: 6, justifyContent: 'center', marginBottom: 16 }}>
                  {weekDayLabels.map((label, idx) => (
                    <div
                      key={idx}
                      onClick={() => toggleWeekDay(idx)}
                      style={{
                        width: 32, height: 32, borderRadius: '50%',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        fontSize: 12, cursor: 'pointer', userSelect: 'none',
                        border: `1.5px solid ${weekDays.includes(idx) ? 'var(--brand-600)' : 'var(--border-subtle)'}`,
                        background: weekDays.includes(idx) ? 'var(--brand-50)' : 'var(--surface-subtle)',
                        color: weekDays.includes(idx) ? 'var(--brand-600)' : 'var(--text-tertiary)',
                        fontWeight: weekDays.includes(idx) ? 600 : 400,
                        transition: 'border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease',
                      }}
                    >
                      {label.slice(1)}
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'center' }}>
                  <Select
                    value={customHour}
                    onChange={v => setCustomHour(v)}
                    style={{ width: 100 }}
                    options={Array.from({ length: 24 }, (_, i) => ({ label: `${i.toString().padStart(2, '0')}`, value: i }))}
                  />
                  <Text style={{ fontSize: 20, fontWeight: 600 }}>:</Text>
                  <Select
                    value={customMinute}
                    onChange={v => setCustomMinute(v)}
                    style={{ width: 100 }}
                    options={[{ label: '00', value: 0 }, { label: '15', value: 15 }, { label: '30', value: 30 }, { label: '45', value: 45 }]}
                  />
                </div>
                <div style={{ textAlign: 'center', marginTop: 12 }}>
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
    loadLlmProviders().then()
  }, [])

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
            <div style={{ maxHeight: '60vh', overflowY: 'auto' }}>
              {isMarkdown ? (
                <MarkdownRenderer content={aiAnalysis} />
              ) : (
                <Paragraph style={{ whiteSpace: 'pre-wrap', fontSize: 13, marginBottom: 0 }}>{aiAnalysis}</Paragraph>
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

  const handleShareReport = async (reportId: number, shareToken?: string | null) => {
    try {
      let token = shareToken
      if (!token) {
        const detail = await getAIReportDetail(reportId)
        token = detail.share_token
      }
      if (!token) {
        message.error('无法生成分享链接')
        return
      }
      const url = `${window.location.origin}/share/contributor/${token}`
      await navigator.clipboard.writeText(url)
      message.success('分享链接已复制')
    } catch {
      message.error('分享链接生成失败')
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

  const handleConfirmSaveWeights = async () => {
    try {
      setSavingWeights(true)
      const applyImmediately = applyMode === 'apply'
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

  if (loading) return <LoadingState />

  return (
    <Spin tip="加载中" spinning={calculating}>
      <Title level={4} style={{ marginBottom: 16 }}>
        <SettingOutlined style={{ marginRight: 8, color: 'var(--brand-600)' }} />
        贡献者分析设置
      </Title>

      <Tabs activeKey={activeSubTab} onChange={setActiveSubTab}>
        {/* Tab 1: 当前权重 */}
        <Tabs.TabPane tab="当前权重" key="current">
          <Row gutter={[16, 16]} align="stretch">
            <Col xs={24} md={12}>
              <Card title="生效版本信息" size="small" style={{ height: '100%' }}>
                {activeVersion ? (
                  <Descriptions column={1} size="small" bordered>
                    <Descriptions.Item label="版本">{activeVersion.version}</Descriptions.Item>
                    <Descriptions.Item label="确定方式">
                       <Tag color={METHOD_CONFIG[activeVersion.method]?.color || 'default'}>
                         {METHOD_CONFIG[activeVersion.method]?.emoji || ''} {METHOD_CONFIG[activeVersion.method]?.label || activeVersion.method}
                      </Tag>
                    </Descriptions.Item>
                    <Descriptions.Item label="置信度">
                      {activeVersion.confidence_score ? (
                        <Progress percent={Math.round(activeVersion.confidence_score * 100)} size="small"
                          strokeColor={p.brand} trailColor={p.grid} />
                      ) : <Text type="secondary">暂无</Text>}
                    </Descriptions.Item>
                    <Descriptions.Item label="操作人">{activeVersion.activated_by || '暂无'}</Descriptions.Item>
                    <Descriptions.Item label="生效时间">{formatTimezone(activeVersion.activated_at)}</Descriptions.Item>
                    <Descriptions.Item label="说明">{activeVersion.description || '暂无'}</Descriptions.Item>
                  </Descriptions>
                ) : (
                  <Empty description="暂无生效版本" style={{ padding: '48px 0' }} />
                )}
              </Card>
             </Col>
              <Col xs={24} md={12}>
               <Card title="权重配置" size="small" style={{ height: '100%' }}
                 styles={{ body: { height: 'calc(100% - 39px)', overflowY: 'auto' } }}>
                 {activeVersion ? (() => {
                    const entries = Object.entries(activeVersion.weights)
                      .map(([k, v]) => [k, v as number] as [string, number])
                      .sort((a, b) => b[1] - a[1])
                    const maxVal = Math.max(...entries.map(([, v]) => Math.abs(v)), 0)
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {entries.map(([key, value]) => (
                          <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <Text style={{ width: 84, flexShrink: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                              {WEIGHT_LABELS[key as keyof typeof WEIGHT_LABELS] || LEGACY_WEIGHT_LABELS[key] || key}
                            </Text>
                            <div style={{ flex: 1, background: 'var(--surface-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 4, height: 8, overflow: 'hidden' }}>
                              <div style={{ width: `${maxVal > 0 ? (Math.abs(value) / maxVal) * 100 : 0}%`, background: 'var(--brand-600)', height: '100%', borderRadius: 4 }} />
                            </div>
                            <Text style={{ width: 56, textAlign: 'right', flexShrink: 0, fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>
                              {typeof value === 'number' ? `${(value * 100).toFixed(1)}%` : value}
                            </Text>
                          </div>
                        ))}
                      </div>
                    )
                  })() : <Empty style={{ padding: '48px 0' }} />}
               </Card>
             </Col>
           </Row>

          <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
            <Col span={12}>
              <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
                <Space wrap>
                  <Button type="primary" onClick={handleAutoWeights} loading={calculating}>
                    自动算权
                  </Button>
                  <Button onClick={handleAIWeightsClick} loading={aiCalculating} style={{ background: 'var(--brand-50)', borderColor: 'var(--brand-200)', color: 'var(--brand-600)' }}>
                    AI 评权
                  </Button>
                  <Button onClick={handleRecalculate} danger ghost>
                    仅重算分数
                  </Button>
                  <Button onClick={handleGenerateAIReportClick} loading={aiReporting} type="primary">
                    📑 AI 综合报告
                  </Button>
                </Space>
                <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-tertiary)' }}>
                  自动算权基于熵权法，AI 评权调用大模型分析数据分布，AI 综合报告生成多周期决策分析
                </div>
              </Card>
            </Col>
            <Col span={12}>
              <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
                <Space wrap>
                  <Text strong>当前版本</Text>
                  <Tag color="green">{activeVersion?.version || 'N/A'}</Tag>
                  {activeVersion && <Tag color={METHOD_CONFIG[activeVersion.method]?.color}>{METHOD_CONFIG[activeVersion.method]?.emoji} {METHOD_CONFIG[activeVersion.method]?.label}</Tag>}
                </Space>
                <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-tertiary)' }}>
                  {activeVersion?.activated_at ? `生效于 ${activeVersion.activated_at.slice(0, 10)}` : '尚未生效'}
                </div>
              </Card>
            </Col>
          </Row>

            {settings && (
              <Card title="手动调整权重" extra={<Text type="secondary" style={{ fontSize: 12 }}>* 量纲：绝对分值（0-100 分制），所有维度建议合计≈100</Text>} size="small" style={{ marginTop: 16 }}>
               <Row gutter={[16, 16]}>
                 {WEIGHT_DIMENSIONS.map(dw => (
                   <Col span={12} key={dw.key}>
                     <div style={{ marginBottom: 4 }}>
                       <Text style={{ fontWeight: 500 }}>{dw.label}权重</Text>
                       <Text strong style={{ marginLeft: 8, fontSize: 14, fontVariantNumeric: 'tabular-nums' }}>
                         {manualWeights[dw.key]?.toFixed(2) ?? settings.scoring_weights[dw.key]}
                       </Text>
                     </div>
                     <Slider value={manualWeights[dw.key] ?? settings.scoring_weights[dw.key]} min={dw.min} max={dw.max} step={dw.step}
                       onChange={v => setManualWeights(prev => ({ ...prev, [dw.key]: v }))}
                       tooltip={{ formatter: (val) => `${val}` }} />
                   </Col>
                 ))}
               </Row>
               <div style={{ marginTop: 12, textAlign: 'center' }}>
                 <Button type="primary" onClick={handleSaveWeights}>
                   保存修改 — 创建新版本
                 </Button>
                 <Text style={{ marginLeft: 16, color: 'var(--text-tertiary)', fontSize: 12 }}>
                   保存后将创建新的手动权重版本（草稿），可在版本历史中应用生效
                 </Text>
               </div>
             </Card>
            )}

          <Modal
            title="确认保存权重"
            open={applyMode !== null}
            onCancel={() => setApplyMode(null)}
            footer={[
              <Button key="draft" onClick={() => { setApplyMode('draft'); handleConfirmSaveWeights(); }}>仅创建（草稿）</Button>,
              <Button key="apply" type="primary" onClick={() => { setApplyMode('apply'); handleConfirmSaveWeights(); }} loading={savingWeights}>
                立即应用
              </Button>,
            ]}>
            <div style={{ marginBottom: 12 }}>
              <Radio.Group value={applyMode} onChange={e => setApplyMode(e.target.value)}>
                <Radio.Button value="draft">仅创建 — 新版本保存为草稿，不立即生效</Radio.Button>
                <Radio.Button value="apply">立即应用 — 新版本立即生效，自动重算所有分数</Radio.Button>
              </Radio.Group>
            </div>
            {applyMode === 'draft' ? (
              <Alert message="仅创建" description="新版本将保存为草稿状态，不会立即生效。您可以在「版本历史」Tab 中对比和应用。" type="info" showIcon />
            ) : (
              <Alert message="立即应用" description="新版本将立即成为生效版本，当前版本将被归档。系统将自动重算所有贡献者的分数并生成快照。" type="warning" showIcon />
            )}
          </Modal>

          {/* 模型选择弹窗 */}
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
                  // 下拉值格式为 'provider::model'，解析后分别作为 provider/model 传给后端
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
            <div style={{ marginBottom: 16 }}>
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
                style={{ width: '100%' }}
                placeholder="选择模型（留空使用默认激活模型）"
                value={selectedModel || undefined}
                onChange={v => setSelectedModel(v || null)}
                allowClear
              >
                {llmProviders.filter(p => p.enabled && p.api_key_configured).map((p, idx) => (
                  <Select.Option key={`${p.provider}-${idx}`} value={`${p.provider}::${p.default_model}`}>
                    <Space>
                      <Tag color={p.is_active ? 'gold' : 'blue'}>
                        {p.display_name}
                      </Tag>
                      <Text type="secondary">{p.default_model}</Text>
                      {p.is_active && <Tag color="gold">默认</Tag>}
                    </Space>
                  </Select.Option>
                ))}
              </Select>
            )}
            {llmProviders.filter(p => p.enabled && p.api_key_configured).length === 0 && llmProviders.length > 0 && (
              <Alert
                message="没有已启用且配置 API Key 的模型"
                description="所有已配置的模型都未启用或未配置 API Key，请先在「系统配置 → LLM 配置」中完善配置。"
                type="error"
                showIcon
                style={{ marginTop: 12 }}
              />
            )}
          </Modal>
        </Tabs.TabPane>

        {/* Tab 2: 版本历史 */}
        <Tabs.TabPane tab="版本历史" key="versions">
          <Card size="small" style={{ marginBottom: 16 }} styles={{ body: { padding: '12px 16px' } }}>
            <Space wrap>
              <Text type="secondary">基准版本</Text>
              <Select value={selectedForCompare} placeholder="请选择基准版本" allowClear style={{ width: 200 }}
                onChange={v => setSelectedForCompare(v)}>
                {versions.map(v => <Select.Option key={v.id} value={v.id}>{v.version}（{METHOD_CONFIG[v.method]?.label || v.method}）</Select.Option>)}
              </Select>
              <Text type="secondary" style={{ marginLeft: 8 }}>对比版本</Text>
              <Select value={comparingVersion} placeholder="请选择对比版本" allowClear style={{ width: 200 }}
                onChange={v => setComparingVersion(v)}>
                {versions.map(v => <Select.Option key={v.id} value={v.id}>{v.version}（{METHOD_CONFIG[v.method]?.label || v.method}）</Select.Option>)}
              </Select>
              <Button type="primary" onClick={handleCompare}>开始对比</Button>
            </Space>
          </Card>

          {compareResult && (
            <Card title={`对比: ${compareResult.version_a.version} vs ${compareResult.version_b.version}`} size="small" style={{ marginBottom: 16 }}
              extra={<Button size="small" onClick={() => setCompareResult(null)}>关闭</Button>}>
              <Descriptions column={4} size="small" bordered>
                  {Object.entries(compareResult.weight_diff).map(([key, diff]) => (
                    <Descriptions.Item key={key} label={WEIGHT_LABELS[key as keyof typeof WEIGHT_LABELS] || key}>
                      {diff.from} → {diff.to} ({diff.change_pct > 0 ? '+' : ''}{diff.change_pct.toFixed(1)}%)
                    </Descriptions.Item>
                  ))}
              </Descriptions>
              {compareResult.score_impact?.quadrant_changes && compareResult.score_impact.quadrant_changes.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <Text strong>象限变动 ({compareResult.score_impact.quadrant_changes.length} 人):</Text>
                  <div style={{ marginTop: 4 }}>
                    {compareResult.score_impact.quadrant_changes.map((c, i: number) => (
                      <Tag key={i}>{c.login}: {c.from} → {c.to}</Tag>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          )}

          {versions.length === 0 ? (
            <Empty description="暂无版本记录" style={{ padding: '48px 0' }} />
          ) : (
            <>
            <style>{`
              .cb-version-actions .ant-btn { transition: color .18s ease, background-color .18s ease, border-color .18s ease, transform .18s ease, box-shadow .18s ease; }
              .cb-version-actions .cb-apply-btn:hover {
                color: var(--brand-700) !important;
                background: var(--brand-100) !important;
                border-color: var(--brand-200) !important;
                transform: translateY(-1px);
                box-shadow: var(--shadow-card);
              }
              .cb-version-actions .cb-apply-btn:active {
                transform: translateY(0) scale(.98);
                box-shadow: none;
              }
              .cb-version-actions .ant-btn-link {
                border-radius: 6px !important;
                padding-inline: 6px;
                background: transparent;
              }
              .cb-version-actions .ant-btn-link:hover,
              .cb-version-actions .ant-btn-link:focus {
                color: var(--brand-600) !important;
                background: color-mix(in srgb, var(--brand-600) 10%, transparent) !important;
                border-color: transparent !important;
              }
              .cb-version-actions .ant-btn-link:active { transform: scale(.96); }
            `}</style>
            <Timeline
              style={{ maxWidth: '100%', paddingTop: 4 }}
              items={versions.map(v => ({
                color: v.status === 'active' ? 'green' : 'gray',
                children: (
                  <Card size="small" style={{ width: '100%' }} styles={{ body: { padding: '14px 18px' } }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
                      <Space wrap size={8}>
                        <Text strong style={{ fontSize: 15 }}>{v.version}</Text>
                        <Tag color={v.status === 'active' ? 'green' : v.status === 'draft' ? 'orange' : 'default'}>
                          {v.status === 'active' ? '生效中' : v.status === 'draft' ? '草稿' : '已归档'}
                        </Tag>
                        <Tag color={METHOD_CONFIG[v.method]?.color || 'default'}>
                          {METHOD_CONFIG[v.method]?.emoji || ''} {METHOD_CONFIG[v.method]?.label || v.method}
                        </Tag>
                        {v.confidence_score != null && <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>置信度 {v.confidence_score.toFixed(2)}</Text>}
                      </Space>
                      <Space size="small" className="cb-version-actions">
                        {v.status !== 'active' && (
                          <Button size="small" className="cb-apply-btn" onClick={() => handleRollback(v.id)} loading={applying === v.id}
                            style={{ color: 'var(--brand-600)', background: 'var(--brand-50)', borderColor: 'var(--brand-200)', fontWeight: 500 }}>
                            {v.status === 'draft' ? '应用' : '回滚'}
                          </Button>
                        )}
                        <Button size="small" type="link" onClick={() => handleExportByVersion(v.id, 'pdf')}>导出 PDF</Button>
                        <Button size="small" type="link" onClick={() => generateScoreSnapshot(v.id).then(r => { if (r) { message.success('快照生成成功'); loadAll(); } })}>生成快照</Button>
                      </Space>
                    </div>
                    <div style={{ marginTop: 8, color: 'var(--text-tertiary)', fontSize: 13 }}>
                      创建人：{v.created_by || '系统'}
                      <span style={{ margin: '0 8px' }}>·</span>
                      创建时间：{formatTimezone(v.created_at) || '暂无'}
                      {v.description && (
                        <>
                          <span style={{ margin: '0 8px' }}>·</span>
                          说明：{v.description}
                        </>
                      )}
                    </div>
                    {v.ai_response ? (() => {
                      const isMarkdown = /\n|^- |###|\*\*/.test(v.ai_response)
                      const preview = v.ai_response.slice(0, 80)
                      const hasMore = v.ai_response.length > 80
                      return (
                        <div style={{ marginTop: 10, padding: '10px 14px', background: 'var(--surface-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 6, fontSize: 12 }}>
                          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                            <Text strong style={{ fontSize: 12 }}>AI 分析</Text>
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: 0, fontSize: 12 }}
                              onClick={() => {
                                Modal.info({
                                  title: `AI 分析 — ${v.version}`,
                                  width: 720,
                                  content: (
                                    <div style={{ maxHeight: '60vh', overflowY: 'auto' }}>
                                      {isMarkdown ? (
                                        <MarkdownRenderer content={v.ai_response!} />
                                      ) : (
                                        <Paragraph style={{ whiteSpace: 'pre-wrap', fontSize: 13, marginBottom: 0 }}>{v.ai_response}</Paragraph>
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
                          </Space>
                          <div style={{ marginTop: 4, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                            {preview}{hasMore ? '…' : ''}
                          </div>
                        </div>
                      )
                    })() : null}
                  </Card>
                ),
              }))}
            />
            </>
          )}
        </Tabs.TabPane>

        {/* Tab 3: 分数快照 */}
        <Tabs.TabPane tab="分数快照" key="snapshots">
          <Card size="small" title="快照记录"
            extra={<Button size="small" onClick={() => activeVersion && handleExportByVersion(activeVersion.id, 'pdf')} loading={exporting}>导出 PDF（当前版本）</Button>}
            styles={{ body: { paddingTop: 8 } }}>
            <Table
              dataSource={snapshots}
              rowKey="id"
              size="middle"
              scroll={{ x: 'max-content' }}
              locale={{ emptyText: <Empty description="暂无快照记录" /> }}
              pagination={{ pageSize: 10, showSizeChanger: true, showTotal: t => `共 ${t} 条` }}
              columns={[
                { title: '快照时间', width: 190, render: (r: ScoreSnapshot) => formatTimezone(r.created_at) || r.snapshot_date || '暂无' },
                { title: '所属版本', width: 120, render: (r: ScoreSnapshot) => versions.find(v => v.id === r.version_id)?.version || '暂无' },
                { title: '贡献者数', dataIndex: 'contributor_count', width: 110, align: 'right' as const, onCell: tabularCell, render: (v: number) => <Text strong>{v ?? 0}</Text> },
                { title: '分数均值', width: 110, align: 'right' as const, onCell: tabularCell, render: (r: ScoreSnapshot) => r.statistics?.score_mean != null ? <Text strong>{r.statistics.score_mean.toFixed(1)}</Text> : <Text type="secondary">暂无</Text> },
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
          </Card>
          {selectedSnapshot && (
            <Card title={`快照 ${selectedSnapshot.snapshot_date}`} size="small" style={{ marginTop: 16 }}
              extra={<Button size="small" onClick={() => setSelectedSnapshot(null)}>关闭</Button>}>
              <Descriptions column={3} size="small" bordered>
                <Descriptions.Item label="贡献者数">{selectedSnapshot.contributor_count}</Descriptions.Item>
                <Descriptions.Item label="分数均值">
                  {selectedSnapshot.statistics?.score_mean?.toFixed(1)}
                </Descriptions.Item>
                <Descriptions.Item label="四象限分布">
                  {selectedSnapshot.statistics?.quadrant_distribution &&
                    Object.entries(selectedSnapshot.statistics.quadrant_distribution as Record<string, number>).map(([k, v]) => (
                      <Tag key={k} color={quadrantTagColors[k] || 'default'}>
                        {quadrantLabels[k] || k}: {v}
                      </Tag>
                    ))
                  }
                </Descriptions.Item>
              </Descriptions>
              <Divider />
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
            </Card>
          )}
        </Tabs.TabPane>

        {/* Tab 4: 审计日志 */}
        <Tabs.TabPane tab="审计日志" key="audit">
          <Card size="small" title="操作审计" styles={{ body: { paddingTop: 8 } }}>
            <Table
              dataSource={audits}
              rowKey="id"
              size="middle"
              scroll={{ x: 'max-content' }}
              locale={{ emptyText: <Empty description="暂无审计记录" /> }}
              pagination={{ pageSize: 10, showSizeChanger: true, showTotal: t => `共 ${t} 条` }}
              expandable={{
                rowExpandable: (r: ScoreUpdateAudit) => !!(r.weight_diff && Object.keys(r.weight_diff).length),
                expandedRowRender: (r: ScoreUpdateAudit) => {
                  const entries = Object.entries(r.weight_diff || {})
                  return (
                    <div style={{ background: 'var(--surface-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '14px 16px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                        <Text strong style={{ fontSize: 13 }}>权重变动明细</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>共 {entries.length} 个维度</Text>
                      </div>
                      <Row gutter={[16, 12]}>
                        {entries.map(([key, d]) => {
                          const change = Number(d.change) * 100
                          const up = change > 0.001
                          const down = change < -0.001
                          return (
                            <Col xs={24} sm={12} key={key}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, background: 'var(--surface-raised)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '8px 12px' }}>
                                <Text style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{WEIGHT_LABELS[key as keyof typeof WEIGHT_LABELS] || LEGACY_WEIGHT_LABELS[key] || key}</Text>
                                <Space size={8} style={{ fontVariantNumeric: 'tabular-nums' }}>
                                  <Text type="secondary" style={{ fontSize: 12 }}>{Number(d.from).toFixed(1)}%</Text>
                                  <span style={{ color: 'var(--text-tertiary)' }}>→</span>
                                  <Text style={{ fontSize: 12 }}>{Number(d.to).toFixed(1)}%</Text>
                                  <Tag color={up ? 'red' : down ? 'green' : 'default'} style={{ marginInlineEnd: 0, minWidth: 58, textAlign: 'center' }}>
                                    {up ? '+' : ''}{change.toFixed(1)}%
                                  </Tag>
                                </Space>
                              </div>
                            </Col>
                          )
                        })}
                      </Row>
                    </div>
                  )
                },
              }}
              columns={[
                { title: '操作', dataIndex: 'action', width: 130, render: (a: string) => {
                    const map: Record<string, {color: string, label: string}> = {
                      'create_version': {color: 'blue', label: '创建版本'},
                      'apply_version': {color: 'green', label: '应用版本'},
                      'rollback_version': {color: 'orange', label: '回滚版本'},
                      'generate_snapshot': {color: 'purple', label: '生成快照'},
                    }
                    const info = map[a] || {color: 'default', label: a}
                    return <Tag color={info.color}>{info.label}</Tag>
                  }},
                { title: '操作人', dataIndex: 'created_by', width: 120, render: (v: string | null) => v || <Text type="secondary">系统</Text> },
                { title: '详情', dataIndex: 'summary', ellipsis: true, render: (v: string | null, r: ScoreUpdateAudit) => v || <Text type="secondary">版本 {versions.find(x => x.id === r.version_id)?.version || r.version_id || '暂无'} 的操作记录</Text> },
                {
                  title: '最大变动',
                  dataIndex: 'max_weight_shift',
                  width: 110,
                  align: 'right' as const,
                  onCell: tabularCell,
                  render: (v: number | null) => v != null
                    ? <Tag color={v > 30 ? 'red' : v > 15 ? 'orange' : 'green'}>{v.toFixed(1)}%</Tag>
                    : <Text type="secondary">暂无</Text>,
                },
                { title: '时间', dataIndex: 'created_at', render: (v: string) => formatTimezone(v) || '暂无', width: 180 },
              ]}
            />
          </Card>
        </Tabs.TabPane>

        {/* Tab 5: AI 综合报告 */}
        <Tabs.TabPane tab="AI 综合报告" key="ai-report">
          <Card style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <Text strong>生成 AI 综合分析报告</Text>
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  基于多周期四象限数据，调用大模型生成团队健康度分析和决策建议
                </div>
              </div>
              <Space>
                <Button icon={<FilePdfOutlined style={{ color: 'var(--brand-600)' }} />} onClick={() => setComprehensivePdfOpen(true)}>
                  导出综合 PDF
                </Button>
                <Button type="primary" onClick={handleGenerateAIReportClick} loading={aiReporting}>
                  生成新报告
                </Button>
              </Space>
            </div>
          </Card>

          <Spin spinning={reportLoading}>
            {selectedReport ? (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <Button size="small" onClick={() => setSelectedReport(null)}>
                    ← 返回列表
                  </Button>
                  <Space>
                    <Button size="small" icon={<FilePdfOutlined />} onClick={() => handleExportReportPdf(selectedReport.id)}>
                      导出 PDF
                    </Button>
                    <Button size="small" icon={<ShareAltOutlined />} onClick={() => handleShareReport(selectedReport.id, selectedReport.share_token)}>
                      复制分享链接
                    </Button>
                  </Space>
                </div>

                {selectedReport.quality_status === 'degraded' && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    message="报告为降级生成"
                    description={
                      `模型输出未通过完整性校验，本报告由统计快照确定性生成，结论仅作参考。` +
                      (selectedReport.quality_issues?.length
                        ? ` 质量问题：${selectedReport.quality_issues.join('、')}`
                        : '')
                    }
                  />
                )}

                <Descriptions bordered column={3} size="small" style={{ marginBottom: 16 }}>
                  <Descriptions.Item label="报告名称">
                    <Text strong>{selectedReport.report_name}</Text>
                  </Descriptions.Item>
                  <Descriptions.Item label="报告类型">
                    <Tag>{selectedReport.report_type || 'adhoc'}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="模型">
                    <Tag color="purple">{selectedReport.llm_model || 'N/A'}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="置信度">
                    {selectedReport.confidence_overall != null ? (
                      <Progress percent={Math.round(selectedReport.confidence_overall * 100)} size="small" />
                    ) : <Text type="secondary">N/A</Text>}
                  </Descriptions.Item>
                  <Descriptions.Item label="操作人">
                    {selectedReport.generated_by || 'N/A'}
                  </Descriptions.Item>
                  <Descriptions.Item label="生成时间">
                    {formatTimezone(selectedReport.generated_at) || 'N/A'}
                  </Descriptions.Item>
                </Descriptions>

                {/* 风险管理 + Executive Summary */}
                <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
                  {selectedReport.risk_level && (
                    <Tag color={selectedReport.risk_level === 'low' ? 'green' : selectedReport.risk_level === 'medium' ? 'orange' : 'red'}
                      style={{ fontSize: 14, padding: '4px 12px' }}>
                      风险等级: {selectedReport.risk_level === 'low' ? '低' : selectedReport.risk_level === 'medium' ? '中' : '高'}
                    </Tag>
                  )}
                  {selectedReport.confidence_overall != null && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Text type="secondary" style={{ fontSize: 13 }}>置信度</Text>
                      <Progress percent={Math.round(selectedReport.confidence_overall * 100)} size="small" style={{ width: 80 }} />
                    </div>
                  )}
                </div>

                {selectedReport.executive_summary && (
                  <Alert
                    message="Executive Summary"
                    description={selectedReport.executive_summary}
                    type="info"
                    showIcon
                    style={{ marginBottom: 16 }}
                  />
                )}

                {/* 5 维结构化分析卡片 */}
                {(() => {
                  const dimensions: Array<{ key: string; title: string; icon: React.ReactNode; color: string; tagColor: string; data?: AIAnalysisDimension | null }> = [
                    { key: 'team_health', title: '团队健康度', icon: <HeartOutlined />, color: 'var(--brand-600)', tagColor: 'processing', data: selectedReport.team_health },
                    { key: 'core_contributors', title: '核心贡献者', icon: <TeamOutlined />, color: 'var(--status-success)', tagColor: 'success', data: selectedReport.core_contributors },
                    { key: 'new_contributors', title: '新晋贡献者', icon: <RocketOutlined />, color: 'var(--brand-500)', tagColor: 'blue', data: selectedReport.new_contributors },
                    { key: 'improvement_areas', title: '改进方向', icon: <WarningOutlined />, color: 'var(--status-warning)', tagColor: 'warning', data: selectedReport.improvement_areas },
                  ]
                  const visibleDims = dimensions.filter(d => d.data?.content)
                  return visibleDims.length > 0 ? (
                    <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
                      {visibleDims.map(dim => (
                        <Col xs={24} md={12} key={dim.key}>
                          <Card size="small" style={{ height: '100%', borderTop: `3px solid ${dim.color}` }}
                            title={<span style={{ color: dim.color }}><Space>{dim.icon}{dim.title}</Space></span>}>
                            {dim.data!.metrics && Object.keys(dim.data!.metrics).length > 0 && (
                              <div style={{ marginBottom: 10, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                {Object.entries(dim.data!.metrics).map(([mk, mv]) => (
                                  <Tag key={mk} color={dim.tagColor} style={{ borderRadius: 4, fontVariantNumeric: 'tabular-nums' }}>
                                    {mk}: <Text strong style={{ fontSize: 13 }}>{typeof mv === 'number' ? mv : String(mv)}</Text>
                                  </Tag>
                                ))}
                              </div>
                            )}
                            <MarkdownRenderer content={dim.data!.content} maxHeight={200} />
                          </Card>
                        </Col>
                      ))}
                    </Row>
                  ) : null
                })()}

                {/* Top 贡献者表格 */}
                {selectedReport.top_contributors && selectedReport.top_contributors.length > 0 && (
                  <Card title={<span><TrophyOutlined /> Top {selectedReport.top_contributors.length} 贡献者明细</span>} size="small" style={{ marginBottom: 16 }}>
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
                            <span style={{ fontWeight: 'bold', color: idx < 3 ? 'var(--status-warning)' : 'var(--text-tertiary)' }}>#{idx + 1}</span>
                          ),
                        },
                        { title: '用户', dataIndex: 'login', width: 150, render: (v: string) => <Text strong>{v}</Text> },
                        {
                          title: '分数', dataIndex: 'score', width: 80, align: 'right' as const, onCell: tabularCell,
                          render: (v: number) => <Text strong style={{ color: v >= 70 ? 'var(--status-success)' : v >= 40 ? 'var(--brand-600)' : 'var(--status-warning)' }}>{v}</Text>,
                        },
                        {
                          title: '较上期', dataIndex: 'score_change', width: 110, align: 'right' as const, onCell: tabularCell,
                          render: (v: number | null, r: AITopContributor) => {
                            if (v == null) return <Text type="secondary">-</Text>
                            const rank = (r as AITopContributor & { rank_change?: number | null }).rank_change
                            return (
                              <Space direction="vertical" size={0}>
                                <Text style={{ color: v > 0 ? 'var(--status-success)' : v < 0 ? 'var(--status-danger)' : 'var(--text-tertiary)', fontSize: 12 }}>
                                  {v > 0 ? '+' : ''}{v.toFixed(2)} 分
                                </Text>
                                {rank != null && rank !== 0 && (
                                  <Text type="secondary" style={{ fontSize: 11 }}>
                                    排名 {rank > 0 ? `↑${rank}` : `↓${Math.abs(rank)}`}
                                  </Text>
                                )}
                              </Space>
                            )
                          },
                        },
                        {
                          title: '象限', dataIndex: 'quadrant', width: 100,
                          render: (q: string) => q ? <Tag color={quadrantTagColors[q] || 'default'}>{quadrantLabels[q] || q}</Tag> : '-',
                        },
                        { title: 'PR', dataIndex: 'pr_merged', width: 60, align: 'right' as const, onCell: tabularCell, render: (v: number | null) => v ?? '-' },
                        { title: '提交', dataIndex: 'commit_count', width: 60, align: 'right' as const, onCell: tabularCell, render: (v: number | null) => v ?? '-' },
                        { title: 'AI 客观评价', dataIndex: 'evaluation', ellipsis: true },
                      ]}
                    />
                  </Card>
                )}

                {/* 四象限分析（兼容旧数据 / LLM 额外返回） */}
                {selectedReport.quadrant_analysis && (() => {
                  const qa = selectedReport.quadrant_analysis
                  const rows = qa.quadrants ? Object.entries(qa.quadrants).map(([k, v]) => (
                    { key: k, quadrant: quadrantLabels[k] || k, count: v as number, pct: qa.total ? `${((v as number) / qa.total * 100).toFixed(1)}%` : '-' }
                  )) : []
                  const trends: Array<{ period: string; distribution: Record<string, number> }> = qa.trends || []
                  return (
                    <Card title="四象限分析" size="small" style={{ marginBottom: 16 }}>
                      {qa.summary && <MarkdownRenderer content={qa.summary} />}
                      {rows.length > 0 && (
                        <Table
                          dataSource={rows}
                          rowKey="key"
                          size="small"
                          scroll={{ x: 'max-content' }}
                          pagination={false}
                          style={{ marginTop: 12 }}
                          columns={[
                            { title: '象限', dataIndex: 'quadrant', render: (v: string, r) => <Tag color={quadrantTagColors[r.key] || 'default'}>{v}</Tag> },
                            { title: '人数', dataIndex: 'count', align: 'right' as const, onCell: tabularCell },
                            { title: '占比', dataIndex: 'pct', align: 'right' as const, onCell: tabularCell },
                          ]}
                        />
                      )}
                      {trends.length > 1 && (
                        <div style={{ marginTop: 12 }}>
                          <Text strong style={{ fontSize: 13 }}>趋势变化</Text>
                          {trends.map((t, i) => {
                            const total = Object.values(t.distribution).reduce((a: number, b: number) => a + (b || 0), 0)
                            return (
                              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8, fontSize: 12 }}>
                                <Text type="secondary" style={{ width: 90, flexShrink: 0 }}>{t.period}</Text>
                                <div style={{ flex: 1, display: 'flex', gap: 3 }}>
                                  {Object.entries(t.distribution).map(([qkey, v]) => {
                                    const pct = total ? (v / total * 100) : 0
                                    return (
                                      <div key={qkey} title={`${quadrantLabels[qkey] || qkey}: ${v} (${pct.toFixed(1)}%)`} style={{ flex: pct ? Math.max(pct, 4) : 0.5, height: 18, background: quadrantCssColors[qkey] || 'var(--border-strong)', borderRadius: 2, minWidth: 4 }} />
                                    )
                                  })}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </Card>
                  )
                })()}

                {/* 决策建议 */}
                {selectedReport.recommendations && selectedReport.recommendations.length > 0 && (
                  <Card title="决策建议" size="small">
                    {selectedReport.recommendations.map((rec, i) => {
                      const text = typeof rec === 'string' ? rec : (rec?.description || rec?.title || JSON.stringify(rec))
                      const isMarkdown = /\n|^- |\*\*|###/.test(text)
                      return (
                        <div key={i} style={{ padding: '10px 14px', background: 'var(--brand-50)', border: '1px solid color-mix(in srgb, var(--brand-600) 20%, transparent)', borderRadius: 6, marginBottom: 10, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                          <div style={{
                            width: 24, height: 24, borderRadius: '50%',
                            background: 'color-mix(in srgb, var(--brand-600) 16%, transparent)',
                            border: '1px solid color-mix(in srgb, var(--brand-600) 32%, transparent)',
                            color: 'var(--brand-600)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: 12, fontWeight: 'bold', flexShrink: 0
                          }}>{i + 1}</div>
                          <div style={{ flex: 1 }}>
                            {isMarkdown ? (
                              <MarkdownRenderer content={text} />
                            ) : (
                              <Text style={{ fontSize: 13 }}>{text}</Text>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </Card>
                )}

                {/* Markdown 完整报告正文（放在最后） */}
                {selectedReport.report_content && (
                  <Card title="完整报告正文" size="small" style={{ marginTop: 16 }}>
                    <MarkdownRenderer content={selectedReport.report_content} maxHeight={800} />
                  </Card>
                )}
              </div>
            ) : (
              <Table
                dataSource={aiReports}
                rowKey="id"
                size="small"
                scroll={{ x: 'max-content' }}
                pagination={{ pageSize: 10 }}
                columns={[
                  { title: '报告名称', dataIndex: 'report_name', width: 200 },
                  { title: '类型', dataIndex: 'report_type', width: 100 },
                  {
                    title: '置信度',
                    dataIndex: 'confidence_overall',
                    width: 120,
                    render: (v: number | null) => v != null
                      ? <Progress percent={Math.round(v * 100)} size="small" />
                      : '-',
                  },
                  { title: '模型', dataIndex: 'llm_model', width: 120 },
                  { title: '操作人', dataIndex: 'generated_by', width: 100 },
                  { title: '生成时间', render: (_: unknown, r: AIReportListItem) => formatTimezone(r.generated_at), width: 180 },
                  {
                    title: '操作',
                    render: (_: unknown, r: AIReportListItem) => (
                      <Space size={4}>
                        <Button size="small" type="link" onClick={() => handleLoadReportDetail(r.id)}>查看</Button>
                        <Button size="small" type="link" onClick={() => handleExportReportPdf(r.id)}>导出 PDF</Button>
                        <Button size="small" type="link" onClick={() => handleShareReport(r.id)}>分享</Button>
                      </Space>
                    ),
                    width: 220,
                  },
                ]}
              />
            )}
          </Spin>

          {/* 综合 PDF 导出 Modal */}
          <Modal
            title={<span><FilePdfOutlined style={{ color: 'var(--brand-600)', marginRight: 6 }} />导出综合 PDF 报告</span>}
            open={comprehensivePdfOpen}
            onOk={handleExportComprehensivePdf}
            confirmLoading={comprehensivePdfExporting}
            onCancel={() => setComprehensivePdfOpen(false)}
            okText="导出"
            cancelText="取消"
            width={480}
          >
            <div style={{ padding: '8px 0' }}>
              <div style={{ marginBottom: 16 }}>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>时间范围（可选）</Text>
                <DatePicker.RangePicker
                  value={pdfPeriodRange}
                  onChange={(range) => setPdfPeriodRange(range as [dayjs.Dayjs | null, dayjs.Dayjs | null] | null)}
                  style={{ width: '100%' }}
                  placeholder={['开始日期', '结束日期']}
                />
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 4 }}>留空表示全量数据</div>
              </div>
              <div style={{ marginBottom: 16 }}>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>Top N</Text>
                <InputNumber
                  value={pdfTopN}
                  onChange={(v) => setPdfTopN(v ?? 10)}
                  min={1}
                  max={50}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>象限筛选（可选，逗号分隔）</Text>
                <Input
                  value={pdfQuadrantFilter}
                  onChange={(e) => setPdfQuadrantFilter(e.target.value)}
                  placeholder="如 INCENTIVE,ENCOURAGE；留空表示全部"
                />
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 4 }}>
                  可选值: INCENTIVE / ENCOURAGE / IMPROVE / REPLACE
                </div>
              </div>
            </div>
          </Modal>
        </Tabs.TabPane>
      </Tabs>
    </Spin>
  )
}

/* ------------------------------------------------------------------ */
/*                          贡献者详情页                              */
/* ------------------------------------------------------------------ */

function ContributorDetailPage() {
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
  }, [login])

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

  const scoreTrendYAxes = useMemo(() => [{ name: '分数 / 次数' }, { name: '代码行数' }], [])

  const scoreTrendSeries = useMemo(() => [
    { name: '贡献分数', dataKey: 'contribution_score', color: p.success, yAxisIndex: 0 },
    { name: '出错分数', dataKey: 'error_score', color: p.danger, yAxisIndex: 0 },
    { name: '检视次数', dataKey: 'review_count', color: p.brand, yAxisIndex: 0 },
    { name: 'PR合并数', dataKey: 'merged_pr_count', color: p.series[2], yAxisIndex: 0 },
    { name: '代码行数', dataKey: 'code_additions', color: p.warning, yAxisIndex: 1 },
  ], [p])

  if (loading) return <LoadingState />

  if (!detail) {
    return <div style={{ padding: '48px 0', textAlign: 'center' }}><Empty description={`未找到贡献者: ${login}`} /></div>
  }

  return (
    <div>
      <Row gutter={[16, 0]} style={{ marginBottom: 16 }}>
        <Col span={22}>
          <Button onClick={() => {
            const params = new URLSearchParams()
            if (referrerTab && referrerTab !== 'quadrant') params.set('tab', referrerTab)
            if (referrerRepo) params.set('repo', referrerRepo)
            navigate(`/contributor-board${params.toString() ? '?' + params.toString() : ''}`)
          }} style={{ marginBottom: 8 }}>← 返回看板</Button>
        </Col>
      </Row>

      <Card title={<Space><Avatar src={detail.avatar_url} size="large" icon={<GithubOutlined />} /> {detail.login} {detail.is_bot && <Tag color="purple">Bot</Tag>} {detail.company && <Tag color="blue">{detail.company}</Tag>}</Space>}>
        <Descriptions bordered column={2}>
          <Descriptions.Item label="姓名">{detail.name || '-'}</Descriptions.Item>
          <Descriptions.Item label="邮箱">{detail.emails?.[0] || detail.email || '-'}</Descriptions.Item>
          <Descriptions.Item label="首次贡献">{formatTimezone(detail.first_contribution_at, 'YYYY-MM-DD')}</Descriptions.Item>
          <Descriptions.Item label="最近贡献">{formatTimezone(detail.last_contribution_at, 'YYYY-MM-DD')}</Descriptions.Item>
          <Descriptions.Item label="工号">{detail.employee_id ? <Tag color="cyan">{detail.employee_id}</Tag> : '-'}</Descriptions.Item>
          <Descriptions.Item label="类型">{detail.is_community ? <Tag color="blue">社区贡献者</Tag> : <Tag color="green">内部开发者</Tag>}{detail.is_bot && <Tag color="purple" style={{ marginLeft: 8 }}>机器人</Tag>}</Descriptions.Item>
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
          <Descriptions.Item label="象限">{detail.quadrant ? <Tag color={quadrantTagColors[detail.quadrant] || 'default'}>{quadrantLabels[detail.quadrant] || detail.quadrant}</Tag> : '-'}</Descriptions.Item>
        </Descriptions>
      </Card>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={6}>
          <Card style={{ height: '100%' }}>
            <Statistic title="合并 PR" value={detail.merged_pr_count} valueStyle={{ color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }} />
          </Card>
        </Col>
        <Col span={6}>
          <Card style={{ height: '100%' }}>
            <Statistic title="开放 PR" value={detail.pending_pr_count} valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
          </Card>
        </Col>
        <Col span={6}>
          <Card style={{ height: '100%' }}>
            <Statistic title="代码添加" value={detail.code_additions} suffix="行" valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
          </Card>
        </Col>
        <Col span={6}>
          <Card style={{ height: '100%' }}>
            <Statistic title="代码删除" value={detail.code_deletions} suffix="行" valueStyle={{ color: 'var(--status-danger)', fontVariantNumeric: 'tabular-nums' }} />
          </Card>
        </Col>
        <Col span={6}>
          <Card style={{ height: '100%' }}>
            <Statistic title="Review 数" value={detail.review_count} valueStyle={{ color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }} />
          </Card>
        </Col>
        <Col span={6}>
          <Card style={{ height: '100%' }}>
            <Statistic title="贡献分数" value={detail.contribution_score.toFixed(1)} valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
          </Card>
        </Col>
      </Row>

      {(detail.ci_failure_count || detail.first_review_hours_avg != null || detail.merge_hours_avg != null || detail.ci_duration_hours_avg != null) && (
        <Card size="small" title={<><ClockCircleOutlined style={{ marginRight: 6, color: 'var(--brand-600)' }} />PR 效率（来自 PR 流水线）</>} style={{ marginTop: 16, borderRadius: 12 }} styles={{ body: { padding: '16px 20px' } }}>
          <Row gutter={[16, 16]}>
            {detail.ci_failure_count != null && (
              <Col span={6}>
                <Statistic title="CI 失败" value={detail.ci_failure_count} suffix="次" valueStyle={{ color: detail.ci_failure_count > 0 ? 'var(--status-danger)' : 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
              </Col>
            )}
            {detail.first_review_hours_avg != null && (
              <Col span={6}>
                <Statistic title="首次 Review 响应" value={detail.first_review_hours_avg} suffix="h" precision={1} valueStyle={{ color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }} />
              </Col>
            )}
            {detail.merge_hours_avg != null && (
              <Col span={6}>
                <Statistic title="平均合并时长" value={detail.merge_hours_avg} suffix="h" precision={1} valueStyle={{ color: 'var(--brand-500)', fontVariantNumeric: 'tabular-nums' }} />
              </Col>
            )}
            {detail.ci_duration_hours_avg != null && (
              <Col span={6}>
                <Statistic title="CI 执行时长" value={detail.ci_duration_hours_avg} suffix="h" precision={2} valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
              </Col>
            )}
          </Row>
        </Card>
      )}

      {policy && policy.policies.length > 0 && (
        <>
          {/* ── 自动化策略面板 ── */}
          <Card
            style={{
              marginTop: 16,
              borderRadius: 12,
              borderTop: '3px solid var(--brand-600)',
              overflow: 'hidden',
            }}
            title={
              <Space>
                <RocketOutlined style={{ color: 'var(--brand-600)', fontSize: 18 }} />
                <span style={{ fontWeight: 600, fontSize: 15 }}>自动化策略中心</span>
                <Tag
                  color={
                    policy.has_critical ? 'error' : policy.has_warning ? 'warning' : 'success'
                  }
                  style={{ fontWeight: 500 }}
                >
                  {policy.has_critical ? '需立即关注' : policy.has_warning ? '有待改进' : '运行良好'}
                </Tag>
              </Space>
            }
            extra={
              <Space size="small">
                <Tag color="blue" style={{ border: 'none' }}>
                  自动 {policy.auto_count}
                </Tag>
                <Tag color="purple" style={{ border: 'none' }}>
                  建议 {policy.suggestion_count}
                </Tag>
                {policy.alert_count > 0 && (
                  <Tag color="red" style={{ border: 'none' }}>
                    告警 {policy.alert_count}
                  </Tag>
                )}
              </Space>
            }
          >
            <Space direction="vertical" style={{ width: '100%' }} size="middle">
              {/* 告警区域 */}
              {policy.policies.filter(item => item.execution === 'alert').length > 0 && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--status-danger)', marginBottom: 6 }}>
                    <CloseCircleOutlined /> 需关注 ({policy.alert_count})
                  </div>
                  <Row gutter={[16, 12]}>
                    {policy.policies.filter(item => item.execution === 'alert').map((item, i) => (
                      <Col span={12} key={`alert-${i}`}>
                        <div style={{
                          padding: '8px 12px', borderRadius: 6,
                          background: 'color-mix(in srgb, var(--status-danger) 12%, transparent)',
                          border: '1px solid color-mix(in srgb, var(--status-danger) 28%, transparent)',
                        }}>
                          <Space size={4} style={{ fontSize: 12 }}>
                            <CloseCircleOutlined style={{ color: 'var(--status-danger)' }} />
                            <span style={{ fontWeight: 500, flex: 1 }}>{item.description}</span>
                            <Tag color="error" style={{ fontSize: 10, lineHeight: '16px' }}>{item.impact_level}</Tag>
                          </Space>
                          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 4, paddingLeft: 18 }}>{item.reason}</div>
                        </div>
                      </Col>
                    ))}
                  </Row>
                </div>
              )}

              {/* 自动执行区域 */}
              {policy.policies.filter(item => item.execution === 'auto').length > 0 && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--status-success)', marginBottom: 6 }}>
                    <CheckCircleOutlined /> 已自动执行 ({policy.auto_count})
                  </div>
                  <Row gutter={[16, 12]}>
                    {policy.policies.filter(item => item.execution === 'auto').map((item, i) => (
                      <Col span={12} key={`auto-${i}`}>
                        <div style={{
                          padding: '8px 12px', borderRadius: 6,
                          background: 'color-mix(in srgb, var(--status-success) 12%, transparent)',
                          border: '1px solid color-mix(in srgb, var(--status-success) 28%, transparent)',
                        }}>
                          <Space size={4} style={{ fontSize: 12 }}>
                            <CheckCircleOutlined style={{ color: 'var(--status-success)' }} />
                            <span style={{ fontWeight: 500, flex: 1 }}>{item.description}</span>
                            <Tag color="success" style={{ fontSize: 10, lineHeight: '16px' }}>自动</Tag>
                          </Space>
                          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 4, paddingLeft: 18 }}>{item.reason}</div>
                        </div>
                      </Col>
                    ))}
                  </Row>
                </div>
              )}

              {/* 建议执行区域 */}
              {policy.policies.filter(item => item.execution === 'suggestion').length > 0 && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--brand-600)', marginBottom: 6 }}>
                    <FlagOutlined /> 推荐建议 ({policy.suggestion_count})
                  </div>
                  <Row gutter={[16, 12]}>
                    {policy.policies.filter(item => item.execution === 'suggestion').map((item, i) => (
                      <Col span={12} key={`sug-${i}`}>
                        <div style={{
                          padding: '8px 12px', borderRadius: 6,
                          background: 'color-mix(in srgb, var(--brand-600) 12%, transparent)',
                          border: '1px solid color-mix(in srgb, var(--brand-600) 28%, transparent)',
                        }}>
                          <Space size={4} style={{ fontSize: 12 }}>
                            <StarOutlined style={{ color: 'var(--brand-600)' }} />
                            <span style={{ fontWeight: 500, flex: 1 }}>{item.description}</span>
                            <Tag color={
                              item.impact_level === '高' ? 'error' : item.impact_level === '中' ? 'warning' : 'default'
                            } style={{ fontSize: 10, lineHeight: '16px' }}>{item.impact_level}</Tag>
                            <Tag color="processing" style={{ fontSize: 10, lineHeight: '16px' }}>建议</Tag>
                          </Space>
                          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 4, paddingLeft: 18 }}>{item.reason}</div>
                        </div>
                      </Col>
                    ))}
                  </Row>
                </div>
              )}

              {/* 兜底 info */}
              {policy.policies.filter(item => !['alert', 'auto', 'suggestion'].includes(item.execution)).length > 0 && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--brand-500)', marginBottom: 6 }}>
                    <CheckCircleOutlined /> 其他
                  </div>
                  <Row gutter={[16, 12]}>
                    {policy.policies.filter(item => !['alert', 'auto', 'suggestion'].includes(item.execution)).map((item, i) => (
                      <Col span={12} key={`other-${i}`}>
                        <div style={{
                          padding: '8px 12px', borderRadius: 6,
                          background: 'color-mix(in srgb, var(--brand-500) 12%, transparent)',
                          border: '1px solid color-mix(in srgb, var(--brand-500) 28%, transparent)',
                        }}>
                          <Space size={4} style={{ fontSize: 12 }}>
                            <CheckCircleOutlined style={{ color: 'var(--brand-500)' }} />
                            <span style={{ fontWeight: 500, flex: 1 }}>{item.description}</span>
                            <Tag color="blue" style={{ fontSize: 10, lineHeight: '16px' }}>信息</Tag>
                          </Space>
                          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 4, paddingLeft: 18 }}>{item.reason}</div>
                        </div>
                      </Col>
                    ))}
                  </Row>
                </div>
              )}
            </Space>
          </Card>
        </>
      )}

      <Divider />

      <Row gutter={[16, 16]}>
        <Col span={12}>
          <Card title="提交量趋势">
            <div style={{ height: 350 }}>
              {trend?.commit_trend && trend.commit_trend.length > 0 ? (
                <EChartsBarChart data={trend.commit_trend} />
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                  <Empty description="暂无趋势数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>

        <Col span={12}>
          <Card title="Review 趋势">
            <div style={{ height: 350 }}>
              {trend?.review_trend && trend.review_trend.length > 0 ? (
                <EChartsLineChart
                  data={trend.review_trend}
                  series={reviewTrendSeries}
                />
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                  <Empty description="暂无趋势数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>

        <Col span={24}>
          <Card title="多维分数趋势">
            <div style={{ height: 350 }}>
              {trend?.score_trend && trend.score_trend.length > 0 ? (
                <EChartsLineChart
                  data={trend.score_trend}
                  yAxes={scoreTrendYAxes}
                  series={scoreTrendSeries}
                />
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                  <Empty description="暂无趋势数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>
      </Row>

      {/* ===== 贡献活动热力图 ===== */}
      <Card
        title="贡献活动热力图"
        extra={<Button size="small" onClick={loadHeatmap} loading={heatmapLoading}>刷新</Button>}
        style={{ marginTop: 16 }}
      >
        <div style={{ height: 260 }}>
          {heatmap?.heatmap_data && heatmap.heatmap_data.length > 0 ? (
            <ContributorHeatmapChart data={heatmap.heatmap_data} />
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
              <Empty description="暂无热力图数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
            </div>
          )}
        </div>
      </Card>

      {/* ===== 模块分布 + 提交类型分布 ===== */}
      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={12}>
          <Card
            title="模块贡献分布"
            extra={<Button size="small" onClick={loadDistribution} loading={distLoading}>刷新</Button>}
          >
            <div style={{ height: 350 }}>
              {distribution?.modules && distribution.modules.length > 0 ? (
                <EChartsPieChart
                  data={distribution.modules.map(m => ({
                    name: m.module,
                    value: m.commit_count,
                  }))}
                />
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                  <Empty description="暂无模块分布数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>

        <Col span={12}>
          <Card title="提交类型分布">
            <div style={{ height: 350 }}>
              {distribution?.type_distribution && distribution.type_distribution.length > 0 ? (
                <CommitTypeBarChart data={distribution.type_distribution} />
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                  <Empty description="暂无类型分布数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                </div>
              )}
            </div>
          </Card>
        </Col>
      </Row>

      {/* ===== 贡献时间线 ===== */}
      <Card
        title="最近提交活动 (Timeline)"
        extra={<Button size="small" onClick={loadTimeline} loading={timelineLoading}>刷新</Button>}
        style={{ marginTop: 16 }}
      >
        {timeline?.commits && timeline.commits.length > 0 ? (
          <Timeline
            mode="left"
            items={timeline.commits.map(c => ({
              color: classificationColors[c.classification] || 'gray',
              children: (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <Tag color={classificationColors[c.classification] || 'default'}>
                      {classificationLabels[c.classification] || c.classification}
                    </Tag>
                    {c.module && <Tag>{c.module}</Tag>}
                    <Text code style={{ fontSize: 12 }}>{c.commit_hash.slice(0, 8)}</Text>
                  </div>
                  <Text strong>{c.message}</Text>
                  <div style={{ marginTop: 4 }}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {c.committed_at
                        ? `${formatTimezone(c.committed_at, 'YYYY-MM-DD HH:mm')} · `
                        : ''}
                      {c.files_changed > 0 && `${c.files_changed} files · `}
                      +{c.code_additions}/-{c.code_deletions}
                    </Text>
                  </div>
                </div>
              ),
            }))}
          />
        ) : (
          <Empty description="暂无时间线数据" image={Empty.PRESENTED_IMAGE_SIMPLE} style={{ padding: '48px 0' }} />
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
  const p = useChartPalette()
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
  }, [stopPoll])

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

  const cardStyle = {
    background: 'var(--surface-raised)',
    borderRadius: 12,
    boxShadow: 'var(--shadow-card)',
    border: '1px solid var(--border-subtle)',
    height: '100%',
  }

  const itemCards = [
    {
      title: <><CloudUploadOutlined style={{ marginRight: 6, color: 'var(--brand-600)' }} />同步模式</>,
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
      title: <><CalendarOutlined style={{ marginRight: 6, color: 'var(--status-success)' }} />{syncMode === 'incremental' ? '起始日期' : syncMode === 'full' ? '说明' : '时间范围'}</>,
      children: syncMode === 'full' ? (
        <Alert message="从 2024-01-01 开始拉取所有 PR 数据，耗时较长" type="info" showIcon style={{ fontSize: 13 }} />
      ) : syncMode === 'incremental' ? (
        <DatePicker
          value={singleDate}
          onChange={setSingleDate}
          placeholder="选择起始日期"
          style={{ width: 220 }}
          disabledDate={(current) => current && current > dayjs().endOf('day')}
        />
      ) : (
        <RangePicker
          value={dateRange}
          onChange={(dates) => setDateRange(dates as [dayjs.Dayjs, dayjs.Dayjs] | null)}
          placeholder={['起始日期', '截止日期']}
          style={{ width: 340 }}
        />
      ),
    },
    {
      title: <><GithubOutlined style={{ marginRight: 6, color: 'var(--brand-500)' }} />目标仓库</>,
      extra: (
        <Space>
          <Button
            danger
            icon={<DeleteOutlined />}
            loading={clearing}
            disabled={isRunning}
            onClick={handleClearData}
          >
            清除并重置
          </Button>
          <Button
            icon={<ClockCircleOutlined />}
            loading={backfilling}
            disabled={isRunning}
            onClick={handleDailyBackfill}
          >
            补录日度明细
          </Button>
          <Button
            type="primary"
            icon={<CloudUploadOutlined />}
            loading={syncLoading && !currentRecord}
            disabled={isRunning}
            onClick={handleSync}
          >
            {isRunning ? '同步中' : '开始'}
          </Button>
        </Space>
      ),
      children: (
        <Select
          allowClear
          placeholder="选择仓库（留空则同步全部）"
          value={targetRepo}
          onChange={setTargetRepo}
          style={{ width: '100%' }}
          options={repos.map(r => ({ label: r, value: r }))}
          suffixIcon={<SearchOutlined />}
        />
      ),
    },
  ]

  return (
    <div>
      <Row gutter={[16, 16]}>
        {itemCards.map((card, i) => (
          <Col xs={24} md={8} key={i}>
            <Card size="small" title={card.title} extra={card.extra} style={cardStyle} styles={{ body: { padding: '16px 20px' } }}>
              {card.children}
            </Card>
          </Col>
        ))}
      </Row>

      {(currentRecord && (currentRecord.status === 'running' || currentRecord.status === 'pending')) && (
        <Card size="small" style={{ ...cardStyle, height: undefined, marginTop: 16 }} styles={{ body: { padding: '16px 20px' } }}
          extra={
            <Button danger size="small" icon={<StopOutlined />} loading={cancelling} onClick={handleCancel}>
              终止同步
            </Button>
          }>
          <Space style={{ marginBottom: 6 }}>
            {currentRecord.status === 'running'
              ? <Tag color="processing"><ClockCircleOutlined /> 执行中</Tag>
              : <Tag color="default"><ClockCircleOutlined /> 等待中</Tag>}
            {currentRecord.contributors_synced > 0 && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {currentRecord.contributors_synced} 贡献者 · {currentRecord.commits_classified} 提交
              </Text>
            )}
          </Space>
          <Progress
            percent={Math.round(syncProgress)}
            status="active"
            strokeColor={{ '0%': p.brand, '100%': p.success }}
            size="small"
          />
          {syncProgressMsg && (
            <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 4 }}>{syncProgressMsg}</Text>
          )}
        </Card>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*                        同步记录历史 Tab                              */
/* ------------------------------------------------------------------ */

function SyncHistoryTab() {
  const [retryingId, setRetryingId] = useState<number | null>(null)
  const [records, setRecords] = useState<SyncRecord[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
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
      width: 120,
      render: (_: unknown, r: SyncRecord) => (
        <div>
          <Progress percent={Math.round(r.progress_percent)} size="small"
            status={r.status === 'failed' ? 'exception' : r.status === 'cancelled' ? 'normal' : r.status === 'completed' ? 'success' : r.status === 'partial' ? 'normal' : 'active'} />
          {r.progress_message && <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{r.progress_message}</div>}
        </div>
      ),
    },
    {
      title: 'PR数',
      dataIndex: 'total_prs_scanned',
      key: 'total_prs_scanned',
      width: 70,
      align: 'right' as const,
      onCell: tabularCell,
      render: (v: number) => v || '-',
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
      render: (_: unknown, r: SyncRecord) => r.duration_seconds > 0 ? `${(r.duration_seconds / 60).toFixed(1)}min` : '-',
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
              <Tag color="blue" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }} onClick={() => setDetailRecord(r)}>
                <EyeOutlined /> 错误
              </Tag>
            )}
            {(r.status === 'running' || r.status === 'pending') && (
              <Tag color="red" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }} onClick={() => handleCancel(r.id)}>
                <DeleteOutlined /> 终止
              </Tag>
            )}
            {(r.status === 'failed' || r.status === 'partial') && (
              <Tag color="orange" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }} onClick={() => handleRetry(r)}>
                <ReloadOutlined /> 重试
              </Tag>
            )}
          </Space>
        )
      },
    },
  ]

  return (
    <div>
      {/* 统计卡片 */}
      {summary && (
        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="总同步次数" value={summary.total_syncs} suffix="次" valueStyle={{ color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="成功次数" value={summary.completed_count} suffix="次" valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="失败次数" value={summary.failed_count} suffix="次" valueStyle={{ color: summary.failed_count > 0 ? 'var(--status-danger)' : 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="已取消" value={summary.cancelled_count} suffix="次" valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="正在运行" value={summary.running_count} suffix="个" valueStyle={{ color: summary.running_count > 0 ? 'var(--status-warning)' : 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="最近成功扫描 PR" value={summary.total_prs_scanned} precision={0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="当前贡献者" value={summary.total_contributors} precision={0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="当前提交总数" value={summary.total_commits} precision={0} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small" style={{ height: '100%' }} styles={{ body: { padding: '12px 16px' } }}>
              <Statistic title="上次同步" value={summary.last_sync_at ? fromTimezoneNow(summary.last_sync_at) : '无记录'} valueStyle={{ fontSize: 13, color: ['completed', 'partial'].includes(summary.last_sync_status || '') ? 'var(--status-success)' : 'var(--text-tertiary)' }} />
            </Card>
          </Col>
        </Row>
      )}

      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <Space wrap align="center">
          <Select
            placeholder="选择仓库"
            allowClear
            showSearch
            style={{ width: 200 }}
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
            style={{ width: 140 }}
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
        <Button onClick={() => { loadHistory(); loadSummary() }} icon={<ReloadOutlined />}>刷新</Button>
      </div>
      {total === 0 && !loading && (
        <Empty
          description="暂无同步记录，请先执行数据同步以采集贡献者数据"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          style={{ padding: '48px 0' }}
        />
      )}
      {total > 0 && (
        <Table
          columns={columns}
          dataSource={records}
          loading={loading}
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
            <Descriptions bordered size="small" column={2}>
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
                {detailRecord.total_prs_scanned || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="创建时间">
                {formatTimezone(detailRecord.created_at)}
              </Descriptions.Item>
              <Descriptions.Item label="开始时间">
                {formatTimezone(detailRecord.started_at)}
              </Descriptions.Item>
              <Descriptions.Item label="完成时间">
                {formatTimezone(detailRecord.completed_at)}
              </Descriptions.Item>
              <Descriptions.Item label="耗时">
                {detailRecord.duration_seconds > 0 ? `${(detailRecord.duration_seconds / 60).toFixed(1)} min` : '-'}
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
                <Progress percent={Math.round(detailRecord.progress_percent)} size="small"
                  status={detailRecord.status === 'failed' ? 'exception' : detailRecord.status === 'cancelled' ? 'normal' : detailRecord.status === 'completed' ? 'success' : detailRecord.status === 'partial' ? 'normal' : 'active'} />
              </Descriptions.Item>
            </Descriptions>

            {(() => {
              const errors = typeof detailRecord.errors === 'string' ? (detailRecord.errors ? JSON.parse(detailRecord.errors) : []) : (detailRecord.errors || [])
              if (errors.length > 0) {
                return (
                  <div style={{ marginTop: 16 }}>
                    <Text strong>错误信息 ({errors.length})：</Text>
                    <div style={{ marginTop: 8 }}>
                      {errors.map((err: string, i: number) => (
                        <Alert key={i} message={err} type="error" showIcon style={{ marginBottom: 4 }} />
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
  const [scheduleForm] = Form.useForm()
  const [schedule, setSchedule] = useState<ContributorSyncScheduleConfig | null>(null)
  const [scheduleLoading, setScheduleLoading] = useState(true)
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
        if (!cancelled) setScheduleLoading(false)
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

  const cardStyle = {
    background: 'var(--surface-raised)',
    borderRadius: 12,
    boxShadow: 'var(--shadow-card)',
    border: '1px solid var(--border-subtle)',
  }

  const cronToText = (expr: string) => {
    const p = expr.split(' ')
    if (p.length !== 5) return expr
    const [min, hour, day, , dow] = p
    if (dow !== '*') {
      const dayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
      const days = dow.split(',').map(n => parseInt(n)).map(n => dayNames[n] || n).join('、')
      return `每周${days} ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
    }
    if (day !== '*') return `每月${day}日 ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
    return `每天 ${parseInt(hour)}:${parseInt(min).toString().padStart(2, '0')}`
  }

  return (
    <Spin spinning={scheduleLoading}>
      <Form form={scheduleForm} style={{ marginBottom: 0 }}>
        <Form.Item
          name="scheduled_full_cron"
          hidden
          rules={[{ required: true, message: '请设置全量同步时间' }]}
        >
          <Input />
        </Form.Item>
        <Card size="small" style={cardStyle} styles={{ body: { padding: '24px 32px' } }}
          title={
            <Space>
              <ClockCircleOutlined style={{ color: 'var(--brand-600)', fontSize: 18 }} />
              <span style={{ fontWeight: 600 }}>定时同步设置</span>
            </Space>
          }
          extra={
            <Space>
              <Form.Item name="scheduled_enabled" valuePropName="checked" style={{ marginBottom: 0 }}>
                <Switch size="small" checkedChildren="开" unCheckedChildren="关" />
              </Form.Item>
              <Text type="secondary" style={{ fontSize: 12 }}>启用定时</Text>
            </Space>
          }
        >
          <Descriptions bordered size="small" column={1}
            style={{ marginBottom: 0 }}
          >
            <Descriptions.Item label={
              <Space><RocketOutlined style={{ color: 'var(--status-warning)' }} /><span>每日校准时间</span></Space>
            }>
              <Space>
                <Tag color="blue" style={{ padding: '4px 12px', fontSize: 13 }}>{cronToText(watchedFullCron)}</Tag>
                <Text type="secondary" style={{ fontSize: 11 }}>{watchedFullCron}</Text>
                <Button type="link" size="small" onClick={() => setCronModalOpen(true)}>修改</Button>
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label={
              <Space><ReloadOutlined style={{ color: 'var(--brand-500)' }} /><span>增量同步间隔</span></Space>
            }>
              <Space>
                <Form.Item name="scheduled_incremental_interval" style={{ marginBottom: 0, display: 'inline-block' }}>
                  <InputNumber min={30} max={1440} step={30} style={{ width: 140 }} addonAfter="分钟" />
                </Form.Item>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  当前 {(schedule?.incremental_interval_minutes ?? 360) / 60} 小时
                </Text>
              </Space>
            </Descriptions.Item>
          </Descriptions>

          <Divider style={{ margin: '16px 0' }} />

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              每日校准与增量同步都只采集新增数据；需要重建全部画像时，请在手动同步中执行“全量”
            </Text>
            <Button type="primary" loading={scheduleSaving} onClick={handleScheduleSave}>
              保存设置
            </Button>
          </div>
        </Card>
      </Form>

      <CronModal
        open={cronModalOpen}
        cron={watchedFullCron}
        onChange={(newCron) => {
          scheduleForm.setFieldValue('scheduled_full_cron', newCron)
        }}
        onClose={() => setCronModalOpen(false)}
      />
    </Spin>
  )
}

/* ------------------------------------------------------------------ */
/*                          数据同步 Tab（含子Tab）                    */
/* ------------------------------------------------------------------ */

function SyncTab({ selectedRepo }: { selectedRepo?: string }) {
  return (
    <Card size="small" variant="borderless" style={{ borderRadius: 12 }} styles={{ body: { padding: 0 } }}>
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
        ]}
      />
    </Card>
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

   const loadRepos = async () => {
    try {
      const data = await getReposList()
      setRepos(data.repos ?? [])
    } catch { /* ignore */ }
  }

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
    loadRepos()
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

    const tabItems = [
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
   ]

    return (
     <div className="stripe-project-page ws-container-scope ws-stack">
        <div
          className="stripe-page-header"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px 16px',
            marginBottom: 0,
          }}
        >
          <div>
            <Title level={3} className="stripe-page-title">
              <GithubOutlined className="stripe-page-icon" />
              贡献者与提交分析
            </Title>
            <Text className="stripe-page-description">
              贡献者与提交分析
            </Text>
          </div>
          {repos.length > 0 && (
            <Select
              allowClear
              aria-label="选择仓库"
              placeholder="选择仓库（影响所有 Tab）"
              value={selectedRepo}
              onChange={setSelectedRepo}
              style={{ width: 260 }}
              options={repos.map(r => ({ label: r, value: r }))}
              suffixIcon={<SearchOutlined />}
            />
          )}
        </div>

        {repos.length === 0 && (
          <Result
            status="warning"
            title="暂无贡献者数据"
            subTitle="首次使用请先执行全量数据同步，采集 GitHub PR/提交数据后即可使用分析功能"
            extra={<Button type="primary" onClick={() => { setActiveTab('sync'); setSelectedRepo(undefined) }}>前往数据同步</Button>}
            style={{ padding: '40px 0' }}
          />
        )}

       <Tabs
        activeKey={activeTab}
        items={tabItems}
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
  const chartRef = useRef<echarts.ECharts | null>(null)
  const p = useChartPalette()

  useEffect(() => {
    if (!ref.current) return
    chartRef.current = echarts.init(ref.current)
    const dates = data.map(d => d.date)
    const values = data.map(d => d.merged_pr_count)
    chartRef.current.setOption({
      tooltip: {
        trigger: 'axis',
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        textStyle: { color: p.text },
      },
      grid: { left: 40, right: 20, top: 30, bottom: 30 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 11, color: p.textTertiary },
      },
      yAxis: {
        type: 'value',
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: p.textTertiary },
        splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
      },
      series: [{ type: 'bar', data: values, itemStyle: { color: p.brand, borderRadius: [4, 4, 0, 0] } }],
    })
    const onResize = () => chartRef.current?.resize()
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); chartRef.current?.dispose(); chartRef.current = null }
  }, [data, p])

  return <div ref={ref} style={{ width: '100%', height: '100%' }} />
}

function EChartsLineChart<T extends { date: string }>({ data, series, yAxes }: {
  data: T[]
  series: Array<{ name: string; dataKey: string; color: string; yAxisIndex?: number }>
  yAxes?: Array<{ name?: string }>
}) {
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const p = useChartPalette()

  useEffect(() => {
    if (!ref.current) return
    chartRef.current = echarts.init(ref.current)
    const dates = data.map(d => d.date)
    const hasRightAxis = series.some(s => (s.yAxisIndex ?? 0) === 1)
    chartRef.current.setOption({
      tooltip: {
        trigger: 'axis',
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        textStyle: { color: p.text },
      },
      legend: { data: series.map(s => s.name), top: 0, textStyle: { fontSize: 11, color: p.textSecondary } },
      grid: { left: 48, right: hasRightAxis ? 56 : 20, top: hasRightAxis ? 45 : 35, bottom: 30 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 11, color: p.textTertiary },
      },
      yAxis: hasRightAxis
        ? [
            {
              type: 'value' as const,
              name: yAxes?.[0]?.name,
              nameTextStyle: { color: p.textTertiary },
              axisLine: { lineStyle: { color: p.axis } },
              axisLabel: { color: p.textTertiary },
              splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
            },
            {
              type: 'value' as const,
              name: yAxes?.[1]?.name,
              nameTextStyle: { color: p.textTertiary },
              position: 'right' as const,
              axisLine: { lineStyle: { color: p.axis } },
              axisLabel: { color: p.textTertiary },
              splitLine: { show: false },
            },
          ]
        : {
            type: 'value' as const,
            axisLine: { show: false },
            axisLabel: { color: p.textTertiary },
            splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
          },
      series: series.map(s => ({
        name: s.name,
        type: 'line' as const,
        ...(hasRightAxis ? { yAxisIndex: s.yAxisIndex ?? 0 } : {}),
        data: data.map(d => Number((d as Record<string, unknown>)[s.dataKey] ?? 0)),
        smooth: true,
        lineStyle: { color: s.color },
        itemStyle: { color: s.color },
      })),
    })
    const onResize = () => chartRef.current?.resize()
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); chartRef.current?.dispose(); chartRef.current = null }
  }, [data, series, yAxes, p])

  return <div ref={ref} style={{ width: '100%', height: '100%' }} />
}

function EChartsPieChart({ data }: { data: Array<{ name: string; value: number }> }) {
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const p = useChartPalette()

  useEffect(() => {
    if (!ref.current) return
    chartRef.current = echarts.init(ref.current)
    chartRef.current.setOption({
      color: p.series,
      tooltip: {
        trigger: 'item',
        formatter: '{b}: {c} ({d}%)',
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        textStyle: { color: p.text },
      },
      legend: { orient: 'vertical', right: 10, top: 'center', textStyle: { fontSize: 11, color: p.textSecondary } },
      series: [{
        type: 'pie' as const,
        radius: ['35%', '65%'],
        center: ['40%', '50%'],
        data,
        label: { fontSize: 11, color: p.textSecondary },
      }],
    })
    const onResize = () => chartRef.current?.resize()
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); chartRef.current?.dispose(); chartRef.current = null }
  }, [data, p])

  return <div ref={ref} style={{ width: '100%', height: '100%' }} />
}

function CommitTypeBarChart({ data }: { data: Array<{ commit_type: string; count: number }> }) {
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const p = useChartPalette()

  useEffect(() => {
    if (!ref.current) return
    chartRef.current = echarts.init(ref.current)
    const sorted = [...data].sort((a, b) => b.count - a.count)
    chartRef.current.setOption({
      tooltip: {
        trigger: 'axis',
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        textStyle: { color: p.text },
      },
      grid: { left: 80, right: 20, top: 20, bottom: 30 },
      xAxis: {
        type: 'value',
        axisLine: { show: false },
        axisLabel: { color: p.textTertiary },
        splitLine: { lineStyle: { type: 'dashed', color: p.grid } },
      },
      yAxis: {
        type: 'category',
        data: sorted.map(d => d.commit_type),
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 11, color: p.textTertiary },
      },
      series: [{
        type: 'bar' as const,
        data: sorted.map(d => d.count),
        itemStyle: { color: p.brand, borderRadius: [0, 4, 4, 0] },
        label: { show: true, position: 'right' as const, fontSize: 11, color: p.textSecondary },
      }],
    })
    const onResize = () => chartRef.current?.resize()
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); chartRef.current?.dispose(); chartRef.current = null }
  }, [data, p])

  return <div ref={ref} style={{ width: '100%', height: '100%' }} />
}

const HEATMAP_WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

function ContributorHeatmapChart({ data }: { data: Array<{ date: string; commit_count: number; weekDay: number }> }) {
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const p = useChartPalette()

  useEffect(() => {
    if (!ref.current || !data.length) return
    chartRef.current = echarts.init(ref.current)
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

    chartRef.current.setOption({
      tooltip: {
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        textStyle: { color: p.text },
        formatter: (params: { value: [number, number, number]; name?: string }) => {
          const [weekIdx, wd, cnt] = params.value
          const dateLabel = params.name || `第 ${weekIdx + 1} 周`
          const dayLabel = HEATMAP_WEEKDAY_LABELS[wd] ?? ''
          return `${dateLabel} (${dayLabel})<br/>贡献 ${cnt} 次`
        },
      },
      grid: { left: 46, right: 20, top: 20, bottom: 48 },
      xAxis: {
        type: 'category',
        data: weekLabels,
        splitArea: { show: false },
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 10, color: p.textTertiary },
      },
      yAxis: {
        type: 'category' as const,
        data: HEATMAP_WEEKDAY_LABELS,
        inverse: true,
        splitArea: { show: false },
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 10, color: p.textTertiary },
      },
      visualMap: {
        min: 0,
        max: maxVal,
        dimension: 2,
        calculable: true,
        orient: 'horizontal' as const,
        left: 'center',
        bottom: 0,
        textStyle: { fontSize: 10, color: p.textTertiary },
        inRange: {
          color: p.isDark
            ? [p.grid, p.brandSoft, p.brand, p.info]
            : [p.grid, p.brandSoft, p.info, p.brand],
        },
      },
      series: [{
        type: 'heatmap' as const,
        data: heatData,
        label: { show: false },
        itemStyle: {
          borderColor: p.grid,
          borderWidth: 1,
          borderRadius: 2,
        },
      }],
    })
    const onResize = () => chartRef.current?.resize()
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); chartRef.current?.dispose(); chartRef.current = null }
  }, [data, p])

  return <div ref={ref} style={{ width: '100%', height: '100%' }} />
}

export { ContributorDetailPage }
export default ContributorBoard
