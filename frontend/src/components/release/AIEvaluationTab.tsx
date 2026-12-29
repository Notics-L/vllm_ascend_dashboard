/**
 * AI 评估 Tab 页面
 * 包含评估触发区、最新评估仪表盘、历史评估列表
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dayjs, { type Dayjs } from 'dayjs'
import { formatTimezone } from '@/utils/timezone'
import { errorText, responseErrorText } from '@/utils/requestError'
import {
  Alert,
  Button,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import {
  ClockCircleOutlined,
  CodeOutlined,
  DownloadOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons'

import {
  triggerEvaluation,
  listEvaluations,
  getLatestEvaluation,
  getEvaluationDetail,
  getEvaluationTrend,
  getThirdPartyBranches,
  getThirdPartyModuleOverview,
  deleteDemoSeedEvaluations,
  trustLevelLabel,
  type AIEvaluationSummary,
  type AIEvaluation,
  type AIEvaluationTrendPoint,
  type ThirdPartyModuleOverview,
  type Workflow,
} from '../../services/releaseManagement'
import { usePermissions } from '../../hooks/usePermissions'
import { useChartPalette, type ChartPalette } from '../../utils/chartPalette'
import { EChartBox, type EChartsOption } from '../charts/EChartBox'
import {
  ScoreArcStrip,
  SegmentedRatioBar,
  type ScoreArcItem,
  type SegmentedRatioSegment,
} from '../charts/primitives'
import { getLLMProviders, type LLMProvider } from '../../services/dailySummary'
import { LoadingRing, LoadingState, RefreshProgress } from '../LoadingFeedback'
import './AIEvaluationTab.css'

const { Text, Paragraph } = Typography
const { RangePicker } = DatePicker
const { Option } = Select

const EVAL_POLL_INTERVAL_MS = 3000
const EVAL_MAX_POLL_ATTEMPTS = 60

function scoreTextColor(score: number | null): string {
  if (score === null) return 'var(--text-tertiary)'
  if (score >= 80) return 'var(--status-success)'
  if (score >= 60) return 'var(--status-warning)'
  return 'var(--status-danger)'
}

const DIMENSION_ORDER = ['success', 'stability', 'trend', 'compliance', 'coverage'] as const

const DIMENSION_META: Record<string, { label: string; max: number }> = {
  success: { label: '成功率', max: 30 },
  stability: { label: '稳定性', max: 25 },
  trend: { label: '趋势', max: 20 },
  compliance: { label: '合规性', max: 15 },
  coverage: { label: '覆盖率', max: 10 },
}

const GOVERNANCE_SUBTAB_LABELS: Record<string, string> = {
  overview: '治理总览',
  branch: '分支提前预检',
  inspection: '发布件体检',
  trend: '健康趋势',
  governance: '基线治理',
  'dependency-governance': '依赖治理',
}

function inferGovernanceTarget(
  targetTab: string | undefined,
  text: string,
): { key: string; label: string } | null {
  const explicit = targetTab ? String(targetTab).trim() : ''
  if (explicit && GOVERNANCE_SUBTAB_LABELS[explicit]) {
    return { key: explicit, label: GOVERNANCE_SUBTAB_LABELS[explicit] }
  }
  if (/依赖|基线|版本|CANN|组件|升级/.test(text)) {
    return { key: 'dependency-governance', label: GOVERNANCE_SUBTAB_LABELS['dependency-governance'] }
  }
  if (/预检|规则|兼容|阻断|门禁/.test(text)) {
    return { key: 'branch', label: GOVERNANCE_SUBTAB_LABELS.branch }
  }
  if (/镜像|体积|快照|体检/.test(text)) {
    return { key: 'inspection', label: GOVERNANCE_SUBTAB_LABELS.inspection }
  }
  if (/耗时|趋势|失败|构建/.test(text)) {
    return { key: 'trend', label: GOVERNANCE_SUBTAB_LABELS.trend }
  }
  return null
}

function scoreChartColor(score: number | null, p: ChartPalette): string {
  if (score === null) return p.neutral
  if (score >= 80) return p.success
  if (score >= 60) return p.warning
  return p.danger
}

function trustLevelPreset(level: string | null | undefined): string {
  const l = (level || 'low').toLowerCase()
  if (l === 'high') return 'success'
  if (l === 'medium') return 'warning'
  return 'error'
}

interface CompareSummaryRow {
  metric: string
  first: string
  second: string
  diff: string
}

function parseEvaluationReport(evaluation: AIEvaluation): Record<string, unknown> {
  if (!evaluation.report_content) return {}
  try {
    const parsed = JSON.parse(evaluation.report_content)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function buildCompareSummary(
  first: AIEvaluation,
  second: AIEvaluation,
): {
  rows: CompareSummaryRow[]
  addedFindings: string[]
  removedFindings: string[]
  addedRisks: string[]
  removedRisks: string[]
  addedRecommendations: string[]
  removedRecommendations: string[]
} {
  const firstReport = parseEvaluationReport(first)
  const secondReport = parseEvaluationReport(second)
  const firstBreakdown = (firstReport.algorithm_breakdown || {}) as Record<string, number>
  const secondBreakdown = (secondReport.algorithm_breakdown || {}) as Record<string, number>
  const numericRow = (
    metric: string,
    a: number | null | undefined,
    b: number | null | undefined,
    unit = '',
  ): CompareSummaryRow => {
    const av = a ?? null
    const bv = b ?? null
    return {
      metric,
      first: av == null ? '—' : `${av}${unit}`,
      second: bv == null ? '—' : `${bv}${unit}`,
      diff: av == null || bv == null
        ? '—'
        : `${bv - av > 0 ? '+' : ''}${Number((bv - av).toFixed(1))}${unit}`,
    }
  }
  const textRow = (metric: string, a: string, b: string): CompareSummaryRow => ({
    metric,
    first: a,
    second: b,
    diff: a === b ? '一致' : '不同',
  })
  const rows: CompareSummaryRow[] = [
    numericRow('可信度评分', first.trust_score, second.trust_score),
    numericRow('覆盖次数', first.run_count, second.run_count),
    textRow('可上线', first.production_ready ? '是' : '否', second.production_ready ? '是' : '否'),
    textRow('评估模型', first.llm_model || '—', second.llm_model || '—'),
    textRow(
      '评估周期',
      `${first.period_start || '—'} ~ ${first.period_end || '—'}`,
      `${second.period_start || '—'} ~ ${second.period_end || '—'}`,
    ),
    textRow('分支', first.branch || '未区分分支', second.branch || '未区分分支'),
    numericRow('成功率维度', firstBreakdown.success, secondBreakdown.success),
    numericRow('稳定性维度', firstBreakdown.stability, secondBreakdown.stability),
    numericRow('覆盖率维度', firstBreakdown.coverage, secondBreakdown.coverage),
    numericRow('合规性维度', firstBreakdown.compliance, secondBreakdown.compliance),
    numericRow('趋势维度', firstBreakdown.trend, secondBreakdown.trend),
    numericRow('核心发现数', first.findings?.length, second.findings?.length),
    numericRow('风险因子数', first.risk_factors?.length, second.risk_factors?.length),
    numericRow('改进建议数', first.recommendations?.length, second.recommendations?.length),
    numericRow('数据质量问题数', first.data_quality_issues?.length, second.data_quality_issues?.length),
  ]
  const firstTitles = new Set((first.findings || []).map((item) => item.title))
  const secondTitles = new Set((second.findings || []).map((item) => item.title))
  const firstRiskNames = new Set((first.risk_factors || []).map((item) => item.name))
  const secondRiskNames = new Set((second.risk_factors || []).map((item) => item.name))
  const firstRecTitles = new Set((first.recommendations || []).map((item) => item.title))
  const secondRecTitles = new Set((second.recommendations || []).map((item) => item.title))
  return {
    rows,
    addedFindings: (second.findings || [])
      .map((item) => item.title)
      .filter((title) => !firstTitles.has(title)),
    removedFindings: (first.findings || [])
      .map((item) => item.title)
      .filter((title) => !secondTitles.has(title)),
    addedRisks: (second.risk_factors || [])
      .map((item) => item.name)
      .filter((name) => !firstRiskNames.has(name)),
    removedRisks: (first.risk_factors || [])
      .map((item) => item.name)
      .filter((name) => !secondRiskNames.has(name)),
    addedRecommendations: (second.recommendations || [])
      .map((item) => item.title)
      .filter((title) => !firstRecTitles.has(title)),
    removedRecommendations: (first.recommendations || [])
      .map((item) => item.title)
      .filter((title) => !secondRecTitles.has(title)),
  }
}

/* ===================== 评估趋势图 ===================== */

function EvaluationTrendChart({
  points,
  secondaryPoints = [],
  secondaryLabel,
  onPointClick,
}: {
  points: AIEvaluationTrendPoint[]
  secondaryPoints?: AIEvaluationTrendPoint[]
  secondaryLabel?: string
  onPointClick?: (point: AIEvaluationTrendPoint) => void
}) {
  const p = useChartPalette()

  const { keys, primaryMap, secondaryMap, option } = useMemo<{
    keys: string[]
    primaryMap: Map<string, AIEvaluationTrendPoint>
    secondaryMap: Map<string, AIEvaluationTrendPoint>
    option: EChartsOption
  }>(() => {
    const keyOf = (item: AIEvaluationTrendPoint) => item.generated_at || `#${item.id}`
    const pMap = new Map(points.map((item) => [keyOf(item), item]))
    const sMap = new Map(secondaryPoints.map((item) => [keyOf(item), item]))
    const sortedKeys = Array.from(new Set([
      ...points.map(keyOf),
      ...secondaryPoints.map(keyOf),
    ])).sort()
    const labels = sortedKeys.map((key) =>
      key.startsWith('#') ? key : formatTimezone(key, 'MM-DD HH:mm'),
    )
    const chartOption: EChartsOption = {
      tooltip: {
        trigger: 'axis',
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: p.text, fontSize: 12 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params]
          const first = list[0] as { dataIndex?: number; name?: string } | undefined
          const key = sortedKeys[first?.dataIndex ?? -1]
          const formatPoint = (point: AIEvaluationTrendPoint | undefined) => point
            ? [
                `${point.branch ? `${point.branch} ` : ''}评分 ${point.trust_score ?? '—'}`,
                `等级 ${trustLevelLabel(point.trust_level)} · 可上线 ${point.production_ready ? '是' : '否'}`,
                `覆盖 ${point.run_count} 次 · 模型 ${point.llm_model || '—'}`,
              ].join('<br/>')
            : ''
          const primary = key ? pMap.get(key) : undefined
          const secondary = key ? sMap.get(key) : undefined
          if (!primary && !secondary) return String(first?.name || '')
          return [
            `<strong>${primary?.generated_at ? formatTimezone(primary.generated_at) : first?.name || ''}</strong>`,
            primary ? `<span style="color:${p.brand}">${formatPoint(primary)}</span>` : '',
            secondary ? `<span style="color:${p.info}">${secondaryLabel || secondary.branch || '对比分支'}：${formatPoint(secondary)}</span>` : '',
          ].filter(Boolean).join('<br/>')
        },
      },
      grid: { left: 48, right: 24, top: 36, bottom: 36 },
      xAxis: {
        type: 'category',
        data: labels,
        axisLabel: { fontSize: 11, color: p.textTertiary },
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        axisLabel: { fontSize: 11, color: p.textTertiary },
        splitLine: { lineStyle: { color: p.grid, type: 'dashed' } },
      },
      series: [{
        type: 'line' as const,
        name: '可信度评分',
        smooth: false,
        connectNulls: true,
        data: sortedKeys.map((key) => {
          const item = pMap.get(key)
          return {
            value: item?.trust_score ?? null,
            itemStyle: { color: scoreChartColor(item?.trust_score ?? null, p) },
          }
        }),
        lineStyle: { width: 2, color: p.brand },
        symbolSize: 7,
        markLine: {
          silent: true,
          symbol: 'none',
          data: [
            {
              yAxis: 80,
              lineStyle: { type: 'dashed' as const, color: p.success, width: 1 },
              label: { formatter: '80 分 (优)', position: 'insideEndTop' as const, fontSize: 10, color: p.successInk },
            },
            {
              yAxis: 60,
              lineStyle: { type: 'dashed' as const, color: p.warning, width: 1 },
              label: { formatter: '60 分 (及格)', position: 'insideEndTop' as const, fontSize: 10, color: p.warningInk },
            },
          ],
        },
      }, ...(secondaryPoints.length > 0 ? [{
        type: 'line' as const,
        name: secondaryLabel || '对比分支',
        smooth: false,
        connectNulls: true,
        data: sortedKeys.map((key) => {
          const item = sMap.get(key)
          return {
            value: item?.trust_score ?? null,
            itemStyle: { color: scoreChartColor(item?.trust_score ?? null, p) },
          }
        }),
        lineStyle: { width: 2, color: p.info, type: 'dashed' as const },
        symbolSize: 6,
      }] : [])],
      legend: {
        show: secondaryPoints.length > 0,
        top: 0,
        textStyle: { fontSize: 11, color: p.textSecondary },
      },
    }
    return { keys: sortedKeys, primaryMap: pMap, secondaryMap: sMap, option: chartOption }
  }, [points, secondaryPoints, secondaryLabel, p])

  const onEvents = useMemo(() => ({
    click: (params: unknown) => {
      const data = params as { dataIndex?: number; seriesIndex?: number }
      if (data.dataIndex == null) return
      const key = keys[data.dataIndex]
      if (!key) return
      const point = data.seriesIndex === 1 ? secondaryMap.get(key) : primaryMap.get(key)
      if (point) onPointClick?.(point)
    },
  }), [keys, primaryMap, secondaryMap, onPointClick])

  if (points.length === 0) {
    return (
      <div className="ws-empty-state">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无评估趋势数据" />
      </div>
    )
  }
  return (
    <EChartBox
      option={option}
      height={280}
      onEvents={onEvents}
      ariaLabel="AI 评估可信度评分趋势图"
    />
  )
}

interface TriggerFormValues {
  evaluation_type: string
  date_range: [Dayjs | null, Dayjs | null] | null
  model_name: string | undefined
}

function TriggerFormSelector({
  onTrigger, triggerLoading, defaultRange, evaluationType, onEvaluationTypeChange, disabled,
}: {
  onTrigger: (v: TriggerFormValues) => void
  triggerLoading: boolean
  defaultRange: [Dayjs | null, Dayjs | null]
  evaluationType: string
  onEvaluationTypeChange: (value: string) => void
  disabled?: boolean
}) {
  const [dateRange, setDateRange] = useState<[Dayjs | null, Dayjs | null] | null>(defaultRange ?? null)
  const [modelName, setModelName] = useState<string | undefined>(undefined)
  const [llmProviders, setLlmProviders] = useState<LLMProvider[]>([])

  useEffect(() => {
    getLLMProviders().then(setLlmProviders).catch(() => setLlmProviders([]))
  }, [])

  const enabledProviders = llmProviders.filter(p => p.enabled && p.api_key_configured)

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
      <Space wrap size={12}>
        <Select value={evaluationType} onChange={onEvaluationTypeChange} style={{ width: 160 }}>
          <Option value="trustworthiness">可信度评估</Option>
          <Option value="release_readiness">发布就绪评估</Option>
        </Select>
        <RangePicker value={dateRange} onChange={setDateRange} style={{ width: 260 }} />
        <Select
          value={modelName}
          onChange={(v) => setModelName(v)}
          allowClear
          style={{ width: 220 }}
          placeholder="默认 LLM 模型（可选）"
        >
          {enabledProviders.map(p => (
            <Option key={p.provider} value={p.default_model}>
              {p.display_name} ({p.default_model})
            </Option>
          ))}
        </Select>
      </Space>
      <Button
        type="primary"
        icon={<PlayCircleOutlined />}
        loading={triggerLoading}
        disabled={disabled}
        onClick={() => onTrigger({
          evaluation_type: evaluationType,
          date_range: dateRange,
          model_name: modelName,
        })}
      >
        触发评估
      </Button>
    </div>
  )
}

/* ===================== 最新评估展示区 ===================== */

/* Parse data summary text into structured items */
function parseDataSummary(text: string): Array<{ key: string; value: string }> {
  const items: Array<{ key: string; value: string }> = []
  text.split('\n').forEach((line) => {
    const match = line.match(/^([^:：]+)[:：](.+)$/)
    if (match) {
      items.push({ key: match[1].trim(), value: match[2].trim() })
    }
  })
  return items
}

function formatJsonReport(content: string | null | undefined): string {
  if (!content) return ''
  try {
    return JSON.stringify(JSON.parse(content), null, 2)
  } catch {
    return content
  }
}

function LatestEvaluationPanel({
  evaluation, reloadKey, compact, loading = false, workflows = [], onOpenSubtab,
}: {
  evaluation: AIEvaluation | null
  reloadKey: number
  compact?: boolean
  loading?: boolean
  workflows?: Workflow[]
  onOpenSubtab?: (key: string) => void
}) {
  const chartPalette = useChartPalette()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detail, setDetail] = useState<AIEvaluation | null>(null)
  const [jsonVisible, setJsonVisible] = useState(false)
  const [jsonContent, setJsonContent] = useState('')
  const [hoveredWeightKey, setHoveredWeightKey] = useState<string | null>(null)

  useEffect(() => {
    if (!evaluation?.id) {
      setDetail(null)
      setJsonContent('')
      setDetailLoading(false)
      return
    }
    if (evaluation.report_content) {
      setDetail(evaluation)
      setJsonContent(formatJsonReport(evaluation.report_content))
      setDetailLoading(false)
      return
    }

    let cancelled = false
    setDetail(null)
    setJsonContent('')
    setDetailLoading(true)
    getEvaluationDetail(evaluation.id)
      .then((data) => {
        if (cancelled) return
        setDetail(data)
        setJsonContent(formatJsonReport(data.report_content))
      })
      .catch(() => {
        if (!cancelled) message.error('加载评估详情失败')
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })

    return () => { cancelled = true }
  }, [evaluation, reloadKey])

  const ev = detail && evaluation?.id && detail.id === evaluation.id ? detail : evaluation

  if (!ev || !ev.id) {
    const emptyBody = loading ? (
      <LoadingState label="正在加载最新评估…" layout="section" />
    ) : (
      <div className="ws-empty-state">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无评估数据，请先触发一次评估"
        />
      </div>
    )
    return compact ? (
      <div>{emptyBody}</div>
    ) : (
      <section className="ws-section-card">{emptyBody}</section>
    )
  }

  const score = ev.trust_score
  const workflowName = workflows.find((item) => item.id === ev.workflow_id)?.workflow_name
    || `工作流 #${ev.workflow_id}`

  /* Parse algorithm breakdown */
  let breakdown: Record<string, number> | null = null
  let dataSummaryText: string | null = null
  let complianceBasis: Record<string, unknown> | null = null
  let productionReadyReason: string | null = null
  if (ev.report_content) {
    try {
      const rpt = JSON.parse(ev.report_content)
      if (rpt.algorithm_breakdown && typeof rpt.algorithm_breakdown === 'object') {
        breakdown = rpt.algorithm_breakdown
      }
      if (rpt.data_summary) {
        dataSummaryText = rpt.data_summary
      }
      if (rpt.compliance_basis && typeof rpt.compliance_basis === 'object') {
        complianceBasis = rpt.compliance_basis
      }
      if (rpt.production_ready_reason) {
        productionReadyReason = String(rpt.production_ready_reason)
      }
    } catch { /* ignore */ }
  }

  const summaryItems = dataSummaryText ? parseDataSummary(dataSummaryText) : []
  const orderedBreakdownKeys = breakdown
    ? [
        ...DIMENSION_ORDER.filter((key) => Object.prototype.hasOwnProperty.call(breakdown, key)),
        ...Object.keys(breakdown).filter((key) => !DIMENSION_ORDER.includes(key as (typeof DIMENSION_ORDER)[number])),
      ]
    : []
  const dimensionStats = orderedBreakdownKeys.map((key) => {
    const value = Number(breakdown?.[key] ?? 0)
    const meta = DIMENSION_META[key]
    const max = meta?.max ?? 100
    const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0
    const deduction = Number(Math.max(0, max - value).toFixed(1))
    return {
      key,
      label: meta?.label || key,
      value,
      max,
      ratio,
      deduction,
    }
  })
  const scoreArcItems: ScoreArcItem[] = dimensionStats.map((item) => ({
    key: item.key,
    label: item.label,
    score: item.value,
    max: item.max,
    weight: item.max,
    deltaLabel: item.deduction > 0 ? `/ ${item.max} (-${item.deduction}分)` : `/ ${item.max} (满分)`,
  }))
  const weightPalette = [
    chartPalette.brand,
    chartPalette.series[1] || chartPalette.info,
    chartPalette.merged,
    chartPalette.info,
    chartPalette.neutral,
  ]
  const weightRibbonSegments: SegmentedRatioSegment[] = dimensionStats.map((item, idx) => ({
    key: item.key,
    label: item.label,
    value: item.max,
    color: weightPalette[idx % weightPalette.length],
    title: `${item.label}：权重 ${item.max}% · 实得 ${item.value}/${item.max} 分${item.deduction > 0 ? `（扣 ${item.deduction} 分）` : '（满分）'}`,
  }))
  const totalWeightPts = dimensionStats.reduce((sum, item) => sum + item.max, 0)
  const strengthLabels = dimensionStats
    .filter((item) => item.ratio >= 0.8)
    .map((item) => item.label)
  const weakLabels = dimensionStats
    .filter((item) => item.ratio < 0.6)
    .sort((a, b) => a.ratio - b.ratio)
    .map((item) => item.label)
  const topRisk = ev.risk_factors?.[0]
  const topRecommendation = ev.recommendations?.[0]
  const insightCount = [
    ev.findings?.length > 0,
    ev.risk_factors?.length > 0,
    ev.recommendations?.length > 0,
  ].filter(Boolean).length
  const sectionClass = compact ? 'release-inner-section' : 'ws-section-card ws-section-card--flush'
  const paneClass = compact ? 'release-split-pane release-split-pane--compact' : 'release-split-pane'

  return (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={loading || detailLoading}>
      {(loading || detailLoading) && <RefreshProgress label="正在加载评估详情" />}

      {/* Score + Summary — single L1 panel with hairline vertical split */}
      <section className={sectionClass} aria-label="可信度评分与评估概要">
        <div className="release-split-grid release-split-grid--overview">
          <div className={paneClass}>
            <div className="release-inner-section__header">
              <h3 className="release-inner-section__title">可信度评分</h3>
            </div>
            <ScoreArcStrip
              score={score}
              max={100}
              size={140}
              subtitle="可信度评分"
              grade={trustLevelLabel(ev.trust_level)}
              thresholds={[60, 80]}
              items={scoreArcItems.length > 0 ? scoreArcItems : undefined}
              layout="vertical"
              ariaLabel="可信度评分与五维算法拆解"
            />
            <Space style={{ marginTop: 10, justifyContent: 'center', display: 'flex', flexWrap: 'wrap', width: '100%' }}>
              <Tag color={trustLevelPreset(ev.trust_level)} style={{ fontSize: 13, padding: '2px 10px' }}>
                {trustLevelLabel(ev.trust_level)}
              </Tag>
              {ev.production_ready ? (
                <Tag color="success" style={{ fontSize: 13, padding: '2px 10px' }}>
                  可上线
                </Tag>
              ) : (
                <Tag color="error" style={{ fontSize: 13, padding: '2px 10px' }}>
                  不建议上线
                </Tag>
              )}
              {ev.llm_model === 'algorithm_only' && (
                <Tag color="default" style={{ fontSize: 12 }}>仅算法评分</Tag>
              )}
            </Space>
            {weightRibbonSegments.length > 0 && (
              <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--hairline, var(--border-subtle))' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 6, gap: 8 }}>
                  <Text strong style={{ fontSize: 12 }}>
                    维度权重比例（满分 {totalWeightPts} 分）
                  </Text>
                  <Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                    实得 {score ?? '—'} / {totalWeightPts}
                  </Text>
                </div>
                <SegmentedRatioBar
                  segments={weightRibbonSegments}
                  height={20}
                  activeKey={hoveredWeightKey}
                  onHover={setHoveredWeightKey}
                  ariaLabel="五维评分 100 分权重构成条"
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px', marginTop: 8 }}>
                  {dimensionStats.map((item, idx) => {
                    const isDimmed = hoveredWeightKey !== null && hoveredWeightKey !== item.key
                    return (
                      <span
                        key={item.key}
                        onMouseEnter={() => setHoveredWeightKey(item.key)}
                        onMouseLeave={() => setHoveredWeightKey(null)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 11,
                          color: 'var(--text-secondary)',
                          fontVariantNumeric: 'tabular-nums',
                          opacity: isDimmed ? 0.35 : 1,
                          transition: 'opacity 120ms ease',
                          cursor: 'default',
                        }}
                      >
                        <span
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: 2,
                            background: weightPalette[idx % weightPalette.length],
                            flex: 'none',
                          }}
                        />
                        <span>{item.label}</span>
                        <span style={{ color: 'var(--text-tertiary)' }}>{item.max}%</span>
                      </span>
                    )
                  })}
                </div>
                {complianceBasis && (
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
                    合规性依据：{String(complianceBasis.note || '')}
                    {complianceBasis.preflights
                      ? `（预检 ${String(complianceBasis.preflights)} 次：通过 ${String(complianceBasis.pass || 0)} / 告警 ${String(complianceBasis.warn || 0)} / 阻断 ${String(complianceBasis.block || 0)}）`
                      : ''}
                  </Text>
                )}
              </div>
            )}
          </div>
          <div className={paneClass}>
            <div className="release-inner-section__header">
              <h3 className="release-inner-section__title">评估概要</h3>
              {ev.report_content ? (
                <Button size="small" icon={<CodeOutlined />} onClick={() => setJsonVisible(true)}>
                  查看 JSON 详情
                </Button>
              ) : null}
            </div>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="评估类型">
                {{
                  trustworthiness: '可信度评估',
                  release_readiness: '发布就绪评估',
                  production_ready: '生产就绪评估',
                  trend: '趋势评估',
                }[ev.evaluation_type] || ev.evaluation_type}
              </Descriptions.Item>
              <Descriptions.Item label="工作流">{workflowName}</Descriptions.Item>
              <Descriptions.Item label="分支">{ev.branch || '未区分分支'}</Descriptions.Item>
              <Descriptions.Item label="覆盖次数">
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{ev.run_count} 次</span>
              </Descriptions.Item>
              <Descriptions.Item label="评估周期">
                {ev.period_start || ev.period_end
                  ? `${ev.period_start || '—'} ~ ${ev.period_end || '—'}`
                  : '未限定周期'}
              </Descriptions.Item>
              <Descriptions.Item label="评估模型">
                {ev.llm_model === 'algorithm_only' ? '仅算法评分' : (ev.llm_model || '-')}
              </Descriptions.Item>
              <Descriptions.Item label="生成时间">
                {formatTimezone(ev.generated_at)}
              </Descriptions.Item>
              <Descriptions.Item label="生成人">{ev.generated_by || '—'}</Descriptions.Item>
            </Descriptions>
            {ev.llm_model === 'algorithm_only' && (
              <Alert
                type="info"
                showIcon
                style={{ marginTop: 10 }}
                message="当前结果仅基于算法评分生成，未调用 LLM 综合分析"
              />
            )}
            {productionReadyReason && (
              <Paragraph
                style={{
                  marginTop: 8,
                  marginBottom: 0,
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                }}
              >
                生产就绪依据：{productionReadyReason}
              </Paragraph>
            )}
            {ev.executive_summary && (
              <Paragraph
                style={{
                  marginTop: 12,
                  marginBottom: 0,
                  padding: '6px 12px',
                  borderInlineStart: '2px solid var(--hairline, var(--border-subtle))',
                  color: 'var(--text-primary)',
                }}
                ellipsis={{ rows: 4, expandable: true, symbol: '展开' }}
              >
                {ev.executive_summary}
              </Paragraph>
            )}
            {(strengthLabels.length > 0
              || weakLabels.length > 0
              || topRisk
              || topRecommendation) && (
              <div style={{ marginTop: 12 }}>
                <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                  结论要点
                </Text>
                <Space wrap size={[8, 8]}>
                  {strengthLabels.length > 0 && (
                    <Tag color="success">优势维度：{strengthLabels.join('、')}</Tag>
                  )}
                  {weakLabels.length > 0 && (
                    <Tag color="warning">需关注维度：{weakLabels.join('、')}</Tag>
                  )}
                  {topRisk && (
                    <Tag color="error">首要风险：{topRisk.name}</Tag>
                  )}
                  {topRecommendation && (
                    <Tag color="blue">
                      首要建议：{topRecommendation.priority ? `[${topRecommendation.priority}] ` : ''}
                      {topRecommendation.title}
                    </Tag>
                  )}
                </Space>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Data Summary (plus compliance basis fallback when breakdown is absent) */}
      {(summaryItems.length > 0 || (!breakdown && complianceBasis)) && (
        <section className={sectionClass} aria-label="数据摘要">
          <div className="release-split-grid release-split-grid--1">
            <div className={paneClass}>
              <div className="release-inner-section__header">
                <h3 className="release-inner-section__title">数据摘要</h3>
              </div>
              {summaryItems.length > 0 && (
                <Descriptions column={compact ? 1 : 2} size="small" bordered>
                  {summaryItems.map((item) => (
                    <Descriptions.Item key={item.key} label={item.key}>
                      <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{item.value}</Text>
                    </Descriptions.Item>
                  ))}
                </Descriptions>
              )}
              {!breakdown && complianceBasis && (
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: summaryItems.length > 0 ? 8 : 0 }}>
                  合规性依据：{String(complianceBasis.note || '')}
                  {complianceBasis.preflights
                    ? `（预检 ${String(complianceBasis.preflights)} 次：通过 ${String(complianceBasis.pass || 0)} / 告警 ${String(complianceBasis.warn || 0)} / 阻断 ${String(complianceBasis.block || 0)}）`
                    : ''}
                </Text>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Findings + Risks + Recommendations + Data quality issues — single L1 panel */}
      {(insightCount > 0 || (ev.data_quality_issues?.length ?? 0) > 0) && (
        <section className={sectionClass} aria-label="评估洞察与改进建议">
          {insightCount > 0 && (
            <div className={`release-split-grid release-split-grid--${insightCount}`}>
              {ev.findings?.length > 0 && (
                <div className={paneClass}>
                  <div className="release-inner-section__header">
                    <h3 className="release-inner-section__title">核心发现（{ev.findings.length}）</h3>
                  </div>
                  {ev.findings.map((f) => (
                    <div key={f.id} className="release-hairline-row">
                      <Space>
                        <Tag color={
                          f.severity === 'high' ? 'error' :
                          f.severity === 'medium' ? 'warning' : 'default'
                        }>
                          {f.severity === 'high' ? '高' : f.severity === 'medium' ? '中' : '低'}
                        </Tag>
                        <Text strong>{f.title}</Text>
                      </Space>
                      <Paragraph style={{ marginTop: 4, marginBottom: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
                        {f.description}
                      </Paragraph>
                    </div>
                  ))}
                </div>
              )}

              {ev.risk_factors?.length > 0 && (
                <div className={paneClass}>
                  <div className="release-inner-section__header">
                    <h3 className="release-inner-section__title">风险因子（{ev.risk_factors.length}）</h3>
                  </div>
                  {ev.risk_factors.map((r, i) => (
                    <div key={i} className="release-hairline-row">
                      <Text strong style={{ display: 'block' }}>{r.name}</Text>
                      <Text type="secondary" style={{ fontSize: 12 }}>{r.description}</Text>
                      <div>
                        <Tag color="warning" style={{ marginTop: 4 }}>影响: {r.impact}</Tag>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {ev.recommendations?.length > 0 && (
                <div className={paneClass}>
                  <div className="release-inner-section__header">
                    <h3 className="release-inner-section__title">改进建议（{ev.recommendations.length}）</h3>
                  </div>
                  {ev.recommendations.map((r, i) => {
                    const target = inferGovernanceTarget(
                      r.target_tab,
                      `${r.title} ${r.description}`,
                    )
                    return (
                      <div key={i} className="release-hairline-row">
                        <Space>
                          <Tag color={
                            r.priority === 'high' ? 'error' :
                            r.priority === 'medium' ? 'warning' : 'processing'
                          }>
                            {r.priority}
                          </Tag>
                          <Text strong>{r.title}</Text>
                        </Space>
                        <Paragraph style={{ marginTop: 2, marginBottom: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
                          {r.description}
                        </Paragraph>
                        {target && onOpenSubtab && (
                          <Button
                            size="small"
                            type="link"
                            style={{ paddingInline: 0, marginTop: 2 }}
                            onClick={() => onOpenSubtab(target.key)}
                          >
                            前往{target.label}
                          </Button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {ev.data_quality_issues?.length > 0 && (
            <div className={insightCount > 0 ? 'release-split-footer' : paneClass}>
              <div className="release-inner-section__header">
                <h3 className="release-inner-section__title">数据质量问题（{ev.data_quality_issues.length}）</h3>
              </div>
              <Space wrap>
                {ev.data_quality_issues.map((issue, i) => (
                  <Tag key={i} color="warning" style={{ fontSize: 12 }}>{issue}</Tag>
                ))}
              </Space>
            </div>
          )}
        </section>
      )}

      {/* JSON Raw Detail Modal */}
      <Modal
        title="完整报告 (JSON)"
        open={jsonVisible}
        onCancel={() => setJsonVisible(false)}
        footer={null}
        width={800}
      >
        <pre className="release-code-block" style={{ maxHeight: 600 }}>
          {jsonContent}
        </pre>
      </Modal>
    </div>
  )
}

/* ===================== 历史评估列表 ===================== */

function HistoryTable({
  workflowId, branch, evaluationType, reloadKey, workflows, onOpenSubtab,
}: {
  workflowId: number | null
  branch: string | null
  evaluationType: string
  onEvalClick: (ev: AIEvaluationSummary) => void
  reloadKey: number
  workflows: Workflow[]
  onOpenSubtab?: (key: string) => void
}) {
  const [loading, setLoading] = useState(false)
  const [evaluations, setEvaluations] = useState<AIEvaluationSummary[]>([])
  const [total, setTotal] = useState(0)
  const [pageState, setPageState] = useState<{ workflowId: number | null; branch: string | null; evaluationType: string; page: number }>({
    workflowId,
    branch,
    evaluationType,
    page: 1,
  })
  const [pageSize, setPageSize] = useState(20)
  const [dateRangeFilter, setDateRangeFilter] = useState<[Dayjs | null, Dayjs | null] | null>(null)
  const [trustFilter, setTrustFilter] = useState<string | undefined>()
  const [minScore, setMinScore] = useState<number | null>(null)
  const [maxScore, setMaxScore] = useState<number | null>(null)
  const [exporting, setExporting] = useState(false)
  const canClearDemo = usePermissions()('release.maintain')
  const [cleaningDemo, setCleaningDemo] = useState(false)
  const [viewingEv, setViewingEv] = useState<AIEvaluationSummary | null>(null)
  const [viewLoading, setViewLoading] = useState(false)
  const [viewDetail, setViewDetail] = useState<AIEvaluation | null>(null)
  const [jsonModalVisible, setJsonModalVisible] = useState(false)
  const [jsonText, setJsonText] = useState('')
  const [drawerKey, setDrawerKey] = useState(0)
  const [selectedEvalKeys, setSelectedEvalKeys] = useState<number[]>([])
  const [compareOpen, setCompareOpen] = useState(false)
  const [compareLoading, setCompareLoading] = useState(false)
  const [compareData, setCompareData] = useState<AIEvaluation[]>([])
  const [compareSummary, setCompareSummary] = useState<ReturnType<typeof buildCompareSummary> | null>(null)
  const requestIdRef = useRef(0)

  const page = pageState.workflowId === workflowId
    && pageState.branch === branch
    && pageState.evaluationType === evaluationType
    ? pageState.page
    : 1
  const setPage = useCallback((nextPage: number) => {
    setPageState({ workflowId, branch, evaluationType, page: nextPage })
  }, [workflowId, branch, evaluationType])

  const loadData = useCallback(async () => {
    const reqId = ++requestIdRef.current
    setLoading(true)
    try {
      const result = await listEvaluations(workflowId, page, pageSize, {
        branch: branch || undefined,
        evaluation_type: evaluationType,
        trust_level: trustFilter,
        min_score: minScore ?? undefined,
        max_score: maxScore ?? undefined,
        start_date: dateRangeFilter?.[0]?.format('YYYY-MM-DD'),
        end_date: dateRangeFilter?.[1]?.format('YYYY-MM-DD'),
      })
      if (requestIdRef.current !== reqId) return
      setEvaluations(result.evaluations)
      setTotal(result.total)
    } catch {
      if (requestIdRef.current === reqId) {
        message.error('加载评估列表失败')
      }
    } finally {
      if (requestIdRef.current === reqId) {
        setLoading(false)
      }
    }
  }, [
    workflowId,
    branch,
    page,
    pageSize,
    evaluationType,
    dateRangeFilter,
    trustFilter,
    minScore,
    maxScore,
  ])

  useEffect(() => {
    void loadData()
  }, [loadData, reloadKey])

  useEffect(() => {
    setSelectedEvalKeys([])
  }, [workflowId, branch, evaluationType])

  const handleViewReport = async (record: AIEvaluationSummary) => {
    setViewingEv(record)
    setViewLoading(true)
    setViewDetail(null)
    try {
      const d = await getEvaluationDetail(record.id)
      setViewDetail(d)
      setDrawerKey((k) => k + 1)
      setViewLoading(false)
      setViewingEv(null)
    } catch {
      message.error('加载评估详情失败')
      setViewLoading(false)
    }
  }

  const handleViewJson = async (record: AIEvaluationSummary) => {
    try {
      const d = await getEvaluationDetail(record.id)
      if (d.report_content) {
        setJsonText(formatJsonReport(d.report_content))
        setJsonModalVisible(true)
      } else {
        message.info('该评估没有完整报告')
      }
    } catch {
      message.error('加载评估详情失败')
    }
  }

  const handleExportHistory = async () => {
    setExporting(true)
    try {
      const rows: AIEvaluationSummary[] = []
      let pageNo = 1
      let total = 0
      for (let i = 0; i < 20; i += 1) {
        const result = await listEvaluations(workflowId, pageNo, 100, {
          branch: branch || undefined,
          evaluation_type: evaluationType,
          trust_level: trustFilter,
          min_score: minScore ?? undefined,
          max_score: maxScore ?? undefined,
          start_date: dateRangeFilter?.[0]?.format('YYYY-MM-DD'),
          end_date: dateRangeFilter?.[1]?.format('YYYY-MM-DD'),
        })
        rows.push(...result.evaluations)
        total = result.total
        if (rows.length >= total || result.evaluations.length < 100) break
        pageNo += 1
      }
      const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`
      const csvRows: unknown[][] = [
        [
          'ID',
          '评估类型',
          '工作流',
          '分支',
          '评估周期开始',
          '评估周期结束',
          '可信度评分',
          '信任等级',
          '可上线',
          '覆盖次数',
          '模型',
          '生成人',
          '生成时间',
        ],
        ...rows.map((row) => [
          row.id,
          row.evaluation_type === 'release_readiness' ? '发布就绪评估' : '可信度评估',
          workflows.find((item) => item.id === row.workflow_id)?.workflow_name || `#${row.workflow_id}`,
          row.branch || '未区分分支',
          row.period_start || '',
          row.period_end || '',
          row.trust_score ?? '',
          row.trust_level || '',
          row.production_ready ? '是' : '否',
          row.run_count,
          row.llm_model || '',
          row.generated_by || '',
          row.generated_at || '',
        ]),
      ]
      const csv = csvRows.map((row) => row.map(escape).join(',')).join('\n')
      const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `ai_evaluations_${evaluationType}_${new Date().toISOString().slice(0, 10)}.csv`
      link.click()
      URL.revokeObjectURL(url)
      message.success(`已导出 ${rows.length} 条评估记录`)
    } catch {
      message.error('导出评估历史失败')
    } finally {
      setExporting(false)
    }
  }

  const handleCompare = async () => {
    if (selectedEvalKeys.length !== 2) return
    setCompareLoading(true)
    try {
      const [first, second] = await Promise.all(
        selectedEvalKeys.map((id) => getEvaluationDetail(id)),
      )
      setCompareData([first, second])
      setCompareSummary(buildCompareSummary(first, second))
      setCompareOpen(true)
    } catch {
      message.error('加载对比评估详情失败')
    } finally {
      setCompareLoading(false)
    }
  }

  const handleExportCompare = () => {
    if (compareData.length !== 2 || !compareSummary) return
    const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`
    const rows: unknown[][] = [
      ['评估结果对比', `A=#${compareData[0].id}`, `B=#${compareData[1].id}`],
      ['指标', '评估 A', '评估 B', '差异'],
      ...compareSummary.rows.map((row) => [row.metric, row.first, row.second, row.diff]),
      [],
      ['新增发现', compareSummary.addedFindings.join('；')],
      ['减少发现', compareSummary.removedFindings.join('；')],
      ['新增风险', compareSummary.addedRisks.join('；')],
      ['减少风险', compareSummary.removedRisks.join('；')],
      ['新增建议', compareSummary.addedRecommendations.join('；')],
      ['减少建议', compareSummary.removedRecommendations.join('；')],
    ]
    const csv = rows.map((row) => row.map(escape).join(',')).join('\n')
    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `ai_evaluation_compare_${compareData[0].id}_${compareData[1].id}.csv`
    link.click()
    URL.revokeObjectURL(url)
    message.success('已导出评估对比结果')
  }

  const handleCleanupDemo = async () => {
    if (!canClearDemo || cleaningDemo) return
    setCleaningDemo(true)
    try {
      const result = await deleteDemoSeedEvaluations()
      message.success(`已清理 ${result.deleted} 条演示评估数据`)
      setSelectedEvalKeys([])
      await loadData()
    } catch (error) {
      message.error(responseErrorText(error) || '清理演示数据失败')
    } finally {
      setCleaningDemo(false)
    }
  }

  const columns = [
    {
      title: 'ID',
      dataIndex: 'id',
      width: 50,
      align: 'right' as const,
      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
    },
    {
      title: '评估类型',
      dataIndex: 'evaluation_type',
      width: 120,
      render: (v: string) => v === 'trustworthiness' ? '可信度评估' : '发布就绪评估',
    },
    {
      title: '工作流',
      dataIndex: 'workflow_id',
      width: 180,
      ellipsis: true,
      render: (v: number) => workflows.find((item) => item.id === v)?.workflow_name || `#${v}`,
    },
    {
      title: '分支',
      dataIndex: 'branch',
      width: 120,
      ellipsis: true,
      render: (v: string | null) => v || '未区分分支',
    },
    {
      title: '评估周期',
      key: 'period',
      width: 190,
      render: (_: unknown, record: AIEvaluationSummary) => (
        record.period_start || record.period_end
          ? `${record.period_start || '—'} ~ ${record.period_end || '—'}`
          : '未限定'
      ),
    },
    {
      title: '可信度评分',
      dataIndex: 'trust_score',
      width: 90,
      align: 'right' as const,
      render: (s: number | null) => (
        <Text strong style={{ color: scoreTextColor(s), fontVariantNumeric: 'tabular-nums' }}>
          {s ?? '-'}
        </Text>
      ),
    },
    {
      title: '信任等级',
      dataIndex: 'trust_level',
      width: 70,
      render: (v: string | null) => (
        <Tag color={trustLevelPreset(v)}>
          {trustLevelLabel(v)}
        </Tag>
      ),
    },
    {
      title: '可上线',
      dataIndex: 'production_ready',
      width: 60,
      render: (v: boolean) => v ? <Tag color="success">是</Tag> : <Tag color="error">否</Tag>,
    },
    {
      title: '覆盖次数',
      dataIndex: 'run_count',
      width: 70,
      align: 'right' as const,
      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
    },
    { title: '模型', dataIndex: 'llm_model', width: 90, ellipsis: true },
    { title: '生成人', dataIndex: 'generated_by', width: 100, ellipsis: true },
    {
      title: '生成时间',
      dataIndex: 'generated_at',
      width: 160,
      render: (v: string | null) => formatTimezone(v),
    },
    {
      title: '操作',
      key: 'action',
      width: 140,
      render: (_: unknown, record: AIEvaluationSummary) => (
        <Space size="small">
          <Button
            type="link"
            size="small"
            icon={<EyeOutlined />}
            loading={viewLoading && viewingEv?.id === record.id}
            onClick={() => { void handleViewReport(record) }}
          >
            查看
          </Button>
          <Button
            type="link"
            size="small"
            icon={<CodeOutlined />}
            onClick={() => { void handleViewJson(record) }}
          >
            JSON
          </Button>
        </Space>
      ),
    },
  ]

  return (
    <>
      <section className="ws-section-card ws-section-card--flush release-table-card" aria-label="历史评估">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">
              <ClockCircleOutlined />
              <span>历史评估 ({total})</span>
            </h2>
          </div>
          <div className="ws-section-actions">
            <Tag color="blue">
              {evaluationType === 'release_readiness' ? '发布就绪评估' : '可信度评估'}
            </Tag>
            <Select
              allowClear
              placeholder="信任等级"
              value={trustFilter}
              onChange={(value) => {
                setTrustFilter(value)
                setPage(1)
              }}
              style={{ width: 110 }}
              options={[
                { value: 'high', label: '高' },
                { value: 'medium', label: '中' },
                { value: 'low', label: '低' },
              ]}
            />
            <InputNumber
              min={0}
              max={100}
              placeholder="最低分"
              value={minScore}
              onChange={(value) => {
                setMinScore(value)
                setPage(1)
              }}
              style={{ width: 88 }}
            />
            <InputNumber
              min={0}
              max={100}
              placeholder="最高分"
              value={maxScore}
              onChange={(value) => {
                setMaxScore(value)
                setPage(1)
              }}
              style={{ width: 88 }}
            />
            <RangePicker
              value={dateRangeFilter}
              onChange={(value) => {
                setDateRangeFilter(value)
                setPage(1)
              }}
              style={{ width: 260 }}
            />
            <Button
              icon={<DownloadOutlined />}
              loading={exporting}
              onClick={() => void handleExportHistory()}
            >
              导出 CSV
            </Button>
            <Button
              icon={<EyeOutlined />}
              loading={compareLoading}
              disabled={selectedEvalKeys.length !== 2}
              onClick={() => void handleCompare()}
            >
              对比所选（{selectedEvalKeys.length}/2）
            </Button>
            <Button icon={<ReloadOutlined />} onClick={() => { void loadData() }}>
              刷新
            </Button>
            {canClearDemo && (
              <Popconfirm
                title="删除所有 generated_by=demo-seed 的评估记录？"
                okText="清理"
                cancelText="取消"
                onConfirm={handleCleanupDemo}
              >
                <Button danger loading={cleaningDemo}>
                  清理演示数据
                </Button>
              </Popconfirm>
            )}
          </div>
        </div>
        <div className="ws-section-body">
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="历史评估表">
            <Table
              dataSource={evaluations}
              rowKey="id"
              size="small"
              loading={loading}
              scroll={{ x: 'max-content' }}
              rowSelection={{
                selectedRowKeys: selectedEvalKeys,
                onChange: (keys) => {
                  setSelectedEvalKeys((keys as number[]).slice(-2))
                },
                getCheckboxProps: (record) => ({
                  disabled: selectedEvalKeys.length >= 2 && !selectedEvalKeys.includes(record.id),
                }),
              }}
              pagination={{
                current: page,
                pageSize,
                total,
                showSizeChanger: true,
                showTotal: (t) => `共 ${t} 条`,
                onChange: (p, ps) => {
                  setPage(ps !== pageSize ? 1 : p)
                  if (ps !== pageSize) setPageSize(ps)
                },
              }}
              columns={columns}
            />
          </div>
        </div>
      </section>

      {/* View report drawer */}
      <Drawer
        title="评估报告详情"
        className="release-eval-drawer"
        open={!!viewDetail}
        onClose={() => setViewDetail(null)}
        width="min(1320px, calc(100vw - 32px))"
        destroyOnHidden
      >
        {viewDetail && (
          <LatestEvaluationPanel
            evaluation={viewDetail}
            reloadKey={drawerKey}
            workflows={workflows}
            onOpenSubtab={onOpenSubtab}
            compact
          />
        )}
      </Drawer>

      {/* JSON Modal */}
      <Modal
        title="完整报告 (JSON)"
        open={jsonModalVisible}
        onCancel={() => setJsonModalVisible(false)}
        footer={null}
        width={800}
      >
        <pre className="release-code-block" style={{ maxHeight: 600 }}>
          {jsonText}
        </pre>
      </Modal>

      <Modal
        title="评估结果对比"
        open={compareOpen}
        onCancel={() => setCompareOpen(false)}
        footer={
          <Button icon={<DownloadOutlined />} onClick={handleExportCompare}>
            导出对比 CSV
          </Button>
        }
        width={1280}
        styles={{ body: { maxHeight: '74vh', overflowY: 'auto' } }}
      >
        {compareData.length === 2 && (
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <Space wrap>
              <Tag color="blue">#{compareData[0].id}</Tag>
              <Tag color="purple">#{compareData[1].id}</Tag>
              <Text>
                评分差值：
                {compareData[0].trust_score != null && compareData[1].trust_score != null
                  ? `${(compareData[1].trust_score - compareData[0].trust_score).toFixed(1)}`
                  : '—'}
              </Text>
              <Text>
                覆盖次数差值：
                {compareData[1].run_count - compareData[0].run_count}
              </Text>
            </Space>
            {compareSummary && (
              <>
                <Table
                  size="small"
                  pagination={false}
                  rowKey="metric"
                  dataSource={compareSummary.rows}
                  scroll={{ x: 'max-content' }}
                  columns={[
                    { title: '指标', dataIndex: 'metric', width: 160 },
                    { title: '评估 A', dataIndex: 'first', width: 240 },
                    { title: '评估 B', dataIndex: 'second', width: 240 },
                    {
                      title: '差异',
                      dataIndex: 'diff',
                      width: 120,
                      render: (value: string) => (
                        <Tag color={value === '一致' || value === '+0' ? 'default' : value === '不同' ? 'orange' : 'blue'}>
                          {value}
                        </Tag>
                      ),
                    },
                  ]}
                />
                {(compareSummary.addedFindings.length > 0
                  || compareSummary.removedFindings.length > 0
                  || compareSummary.addedRisks.length > 0
                  || compareSummary.removedRisks.length > 0
                  || compareSummary.addedRecommendations.length > 0
                  || compareSummary.removedRecommendations.length > 0) && (
                  <Space direction="vertical" size={4}>
                    {compareSummary.addedFindings.length > 0 && (
                      <Text style={{ fontSize: 12 }}>
                        <Tag color="green">新增发现</Tag>
                        {compareSummary.addedFindings.join('；')}
                      </Text>
                    )}
                    {compareSummary.removedFindings.length > 0 && (
                      <Text style={{ fontSize: 12 }}>
                        <Tag color="red">减少发现</Tag>
                        {compareSummary.removedFindings.join('；')}
                      </Text>
                    )}
                    {compareSummary.addedRisks.length > 0 && (
                      <Text style={{ fontSize: 12 }}>
                        <Tag color="orange">新增风险</Tag>
                        {compareSummary.addedRisks.join('；')}
                      </Text>
                    )}
                    {compareSummary.removedRisks.length > 0 && (
                      <Text style={{ fontSize: 12 }}>
                        <Tag color="green">减少风险</Tag>
                        {compareSummary.removedRisks.join('；')}
                      </Text>
                    )}
                    {compareSummary.addedRecommendations.length > 0 && (
                      <Text style={{ fontSize: 12 }}>
                        <Tag color="blue">新增建议</Tag>
                        {compareSummary.addedRecommendations.join('；')}
                      </Text>
                    )}
                    {compareSummary.removedRecommendations.length > 0 && (
                      <Text style={{ fontSize: 12 }}>
                        <Tag>减少建议</Tag>
                        {compareSummary.removedRecommendations.join('；')}
                      </Text>
                    )}
                  </Space>
                )}
              </>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              {compareData.map((item) => (
                <div key={item.id}>
                  <Text strong style={{ display: 'block', marginBottom: 8 }}>
                    #{item.id} · {item.evaluation_type === 'release_readiness' ? '发布就绪评估' : '可信度评估'}
                  </Text>
                  <LatestEvaluationPanel
                    evaluation={item}
                    reloadKey={0}
                    workflows={workflows}
                    onOpenSubtab={onOpenSubtab}
                    compact
                  />
                </div>
              ))}
            </div>
          </Space>
        )}
      </Modal>
    </>
  )
}

/* ===================== 主组件 ===================== */

interface AIEvaluationTabProps {
  selectedIds: number[] | null
  workflows: Workflow[]
  selectedWorkflowId?: number | null
  onWorkflowChange?: (id: number | null) => void
  selectedBranch?: string | null
  onBranchChange?: (branch: string | null) => void
  onOpenSubtab?: (key: string) => void
}

interface PendingEvaluationTask {
  taskId: string | number
  workflowId: number
  branch: string | null
  previousEvalId: number | null
  previousGeneratedAt: string | null
  targetEvalId: number | null
  evaluationType: string
}

export default function AIEvaluationTab({
  selectedIds,
  workflows,
  selectedWorkflowId,
  onWorkflowChange,
  selectedBranch,
  onBranchChange,
  onOpenSubtab,
}: AIEvaluationTabProps) {
  const [latest, setLatest] = useState<AIEvaluation | null>(null)
  const [latestLoading, setLatestLoading] = useState(false)
  const [latestError, setLatestError] = useState<string | null>(null)
  const [dataOverview, setDataOverview] = useState<ThirdPartyModuleOverview | null>(null)
  const [branchOptions, setBranchOptions] = useState<string[]>([])
  const [trendPoints, setTrendPoints] = useState<AIEvaluationTrendPoint[]>([])
  const [secondaryTrendPoints, setSecondaryTrendPoints] = useState<AIEvaluationTrendPoint[]>([])
  const [trendLoading, setTrendLoading] = useState(false)
  const [trendDays, setTrendDays] = useState(90)
  const [compareBranch, setCompareBranch] = useState<string | undefined>()
  const [trendDetail, setTrendDetail] = useState<AIEvaluation | null>(null)
  const [trendDetailOpen, setTrendDetailOpen] = useState(false)
  const [trendDetailLoading, setTrendDetailLoading] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [triggerLoading, setTriggerLoading] = useState(false)
  const [pendingTask, setPendingTask] = useState<PendingEvaluationTask | null>(null)
  const [internalWorkflowId, setInternalWorkflowId] = useState<number | null>(selectedIds?.[0] ?? null)
  const [evalType, setEvalType] = useState('trustworthiness')
  const latestRequestIdRef = useRef(0)
  const aiWorkflowId = selectedWorkflowId !== undefined
    ? selectedWorkflowId
    : internalWorkflowId

  const setAiWorkflowId = (id: number | undefined) => {
    const next = id ?? null
    if (onWorkflowChange) onWorkflowChange(next)
    else setInternalWorkflowId(next)
  }

  // Sync with external selection when it changes
  useEffect(() => {
    if (selectedWorkflowId === undefined) {
      setInternalWorkflowId(selectedIds?.[0] ?? null)
    }
  }, [selectedIds, selectedWorkflowId])

  const loadLatest = useCallback(async (
    targetWorkflowId: number | null = aiWorkflowId,
    targetType: string = evalType,
    targetBranch: string | null = selectedBranch ?? null,
  ) => {
    const reqId = ++latestRequestIdRef.current
    setLatestLoading(true)
    setLatestError(null)
    try {
      const data = await getLatestEvaluation(targetWorkflowId, targetType, targetBranch)
      if (latestRequestIdRef.current !== reqId) return null
      setLatest(data ?? null)
      return data ?? null
    } catch (err) {
      if (latestRequestIdRef.current === reqId) {
        setLatestError(responseErrorText(err) || errorText(err) || '加载最新评估失败，请稍后重试')
      }
      return undefined
    } finally {
      if (latestRequestIdRef.current === reqId) {
        setLatestLoading(false)
      }
    }
  }, [aiWorkflowId, evalType, selectedBranch])

  useEffect(() => {
    setLatest(null)
    setLatestError(null)
    void loadLatest(aiWorkflowId, evalType, selectedBranch ?? null)
  }, [aiWorkflowId, evalType, selectedBranch, loadLatest])

  const loadDataOverview = useCallback(async () => {
    if (!aiWorkflowId) {
      setDataOverview(null)
      return
    }
    try {
      setDataOverview(await getThirdPartyModuleOverview(aiWorkflowId, selectedBranch || undefined, 30))
    } catch {
      setDataOverview(null)
    }
  }, [aiWorkflowId, selectedBranch])

  useEffect(() => {
    void loadDataOverview()
  }, [loadDataOverview, reloadKey])

  useEffect(() => {
    if (!aiWorkflowId) {
      setBranchOptions([])
      return
    }
    let cancelled = false
    getThirdPartyBranches(aiWorkflowId)
      .then((result) => {
        if (cancelled) return
        setBranchOptions((result.branches || []).map((item) => item.name))
      })
      .catch(() => {
        if (!cancelled) setBranchOptions([])
      })
    return () => { cancelled = true }
  }, [aiWorkflowId])

  const loadTrend = useCallback(async () => {
    if (!aiWorkflowId) {
      setTrendPoints([])
      setSecondaryTrendPoints([])
      return
    }
    setTrendLoading(true)
    try {
      const [primary, secondary] = await Promise.all([
        getEvaluationTrend(
          aiWorkflowId,
          selectedBranch ?? null,
          evalType,
          trendDays,
        ),
        compareBranch
          ? getEvaluationTrend(
            aiWorkflowId,
            compareBranch,
            evalType,
            trendDays,
          )
          : Promise.resolve({ points: [] }),
      ])
      setTrendPoints(primary.points || [])
      setSecondaryTrendPoints(secondary.points || [])
    } catch {
      setTrendPoints([])
      setSecondaryTrendPoints([])
    } finally {
      setTrendLoading(false)
    }
  }, [aiWorkflowId, selectedBranch, evalType, trendDays, compareBranch])

  useEffect(() => {
    void loadTrend()
  }, [loadTrend, reloadKey])

  useEffect(() => {
    if (compareBranch && selectedBranch && compareBranch === selectedBranch) {
      setCompareBranch(undefined)
    }
  }, [compareBranch, selectedBranch])

  const handleTrendPointClick = useCallback(async (point: AIEvaluationTrendPoint) => {
    setTrendDetailOpen(true)
    setTrendDetail(null)
    setTrendDetailLoading(true)
    try {
      setTrendDetail(await getEvaluationDetail(point.id))
    } catch {
      setTrendDetailOpen(false)
      message.error('加载评估详情失败')
    } finally {
      setTrendDetailLoading(false)
    }
  }, [])

  const handleTrendChartClick = useCallback((point: AIEvaluationTrendPoint) => {
    void handleTrendPointClick(point)
  }, [handleTrendPointClick])

  // Poll cleanly while an async evaluation is running; pause when tab hidden, stop on completion/unmount.
  useEffect(() => {
    if (!pendingTask) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempts = 0

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }

    const scheduleNext = () => {
      if (cancelled || document.visibilityState === 'hidden') return
      clearTimer()
      timer = setTimeout(() => { void pollOnce() }, EVAL_POLL_INTERVAL_MS)
    }

    const pollOnce = async () => {
      if (cancelled || document.visibilityState === 'hidden') return
      attempts += 1
      const data = await loadLatest(
        pendingTask.workflowId,
        pendingTask.evaluationType,
        pendingTask.branch,
      )
      if (cancelled) return

      const isCompleted = Boolean(
        data
        && data.trust_score != null
        && (
          (pendingTask.targetEvalId != null && data.id === pendingTask.targetEvalId)
          || data.id !== pendingTask.previousEvalId
          || data.generated_at !== pendingTask.previousGeneratedAt
        ),
      )

      if (isCompleted) {
        setPendingTask(null)
        setReloadKey((k) => k + 1)
        message.success('AI 评估已完成')
        return
      }

      if (attempts >= EVAL_MAX_POLL_ATTEMPTS) {
        setPendingTask(null)
        message.info('评估仍在后台运行，请稍后手动刷新查看最新结果')
        return
      }

      scheduleNext()
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollOnce()
      } else {
        clearTimer()
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    scheduleNext()

    return () => {
      cancelled = true
      clearTimer()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [pendingTask, loadLatest])

  const handleTrigger = async (v: TriggerFormValues) => {
    const workflowId = aiWorkflowId
    const branch = selectedBranch ?? null
    if (!workflowId) { message.warning('请先在上下文区选择工作流'); return }
    const periodStart = v.date_range?.[0]?.toISOString() ?? null
    const periodEnd = v.date_range?.[1]?.toISOString() ?? null
    const prevEvalId = latest?.workflow_id === workflowId
      && (latest.branch ?? null) === branch
      ? latest.id
      : null
    const prevGeneratedAt = latest?.workflow_id === workflowId
      && (latest.branch ?? null) === branch
      ? latest.generated_at
      : null

    setTriggerLoading(true)
    try {
      const result = await triggerEvaluation(
        workflowId,
        v.evaluation_type,
        periodStart,
        periodEnd,
        v.model_name || null,
        branch,
      )
      const isPendingAsync = result?.trust_score == null
        || result?.status === 'pending'
        || result?.status === 'running'

      if (isPendingAsync) {
        message.success(`评估已提交 (任务 ${result?.task_id ?? '-'})，正在后台计算并自动刷新结果`)
        setPendingTask({
          taskId: result?.task_id ?? '-',
          workflowId,
          branch,
          previousEvalId: prevEvalId,
          previousGeneratedAt: prevGeneratedAt,
          targetEvalId: typeof result?.evaluation_id === 'number' ? result.evaluation_id : null,
          evaluationType: v.evaluation_type,
        })
      } else {
        message.success(
          `评估已完成 (任务 ${result.task_id}) · 可信度: ${result.trust_score}`,
        )
        setPendingTask(null)
        setReloadKey((k) => k + 1)
        await loadLatest(workflowId, v.evaluation_type, branch)
      }
    } catch (err) {
      message.error(responseErrorText(err) || errorText(err) || '触发评估失败')
    } finally {
      setTriggerLoading(false)
    }
  }

  return (
    <div className="ws-stack">
      <section className="ws-command-bar tp-context-bar" aria-label="AI 评估上下文">
        <div className="ws-command-bar__start">
          <div className="tp-context-field">
            <Text strong>工作流</Text>
            <Select
              value={aiWorkflowId ?? undefined}
              onChange={(value) => setAiWorkflowId(value)}
              className="tp-wf-select"
              placeholder="选择工作流"
              showSearch
              popupMatchSelectWidth={false}
              filterOption={(input, option) =>
                String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())
              }
              options={workflows.map((workflow) => ({
                value: workflow.id,
                label: `${workflow.workflow_name}${workflow.workflow_path ? ` · ${workflow.workflow_path}` : ''}`,
                name: workflow.workflow_name,
                path: workflow.workflow_path,
              }))}
              optionRender={(option) => {
                const data = option.data as { name?: string; path?: string }
                return (
                  <div>
                    <div>{data.name || option.label}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      {data.path || ''}
                    </div>
                  </div>
                )
              }}
            />
          </div>
          <div className="tp-context-field">
            <Text strong>分支</Text>
            <Select
              value={selectedBranch ?? undefined}
              onChange={(value) => onBranchChange?.(value ?? null)}
              allowClear
              showSearch
              placeholder="全部分支"
              style={{ width: 180 }}
              options={branchOptions.map((name) => ({ value: name, label: name }))}
            />
          </div>
          <Text type="secondary" className="tp-meta-text">
            AI 评估基于所选工作流和分支的构建记录；未选择分支时汇总全部分支
          </Text>
        </div>
      </section>

      <section className="ws-section-card ws-section-card--compact" aria-label="评估数据来源">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">评估数据来源</h3>
          </div>
          <div className="ws-section-actions">
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadDataOverview()}>
              刷新数据状态
            </Button>
          </div>
        </div>
        <div className="ws-section-body">
          {!aiWorkflowId ? (
            <Text type="secondary">请先选择工作流查看数据来源状态</Text>
          ) : (
            <>
              <Space wrap size={16}>
                <Tag color={dataOverview?.latest_sync?.status === 'completed' ? 'success' : 'default'}>
                  最近同步：{dataOverview?.latest_sync
                    ? `${dataOverview.latest_sync.status || '-'} · ${formatTimezone(dataOverview.latest_sync.completed_at || dataOverview.latest_sync.started_at)}`
                    : '暂无'}
                </Tag>
                <Tag color="blue">
                  近 30 天构建：{dataOverview?.health.total_runs ?? 0} 次
                </Tag>
                <Tag color="green">
                  成功率：{dataOverview?.health.success_rate == null
                    ? '—'
                    : `${(dataOverview.health.success_rate * 100).toFixed(1)}%`}
                </Tag>
                <Tag>
                  快照完整度：{dataOverview?.latest_snapshot?.completeness != null
                    ? `${Math.round(dataOverview.latest_snapshot.completeness * 100)}%`
                    : '—'}
                </Tag>
                <Tag>
                  最新构建：{formatTimezone(dataOverview?.latest_run?.created_at)}
                </Tag>
              </Space>
              <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
                AI 评估基于所选工作流和分支的构建记录生成；未选择分支时汇总全部分支。若最近同步时间较早或快照不完整，建议先同步数据后再触发评估。
              </Text>
            </>
          )}
        </div>
      </section>

      {/* Trigger Area */}
      <section className="ws-section-card" aria-label="触发评估">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">触发评估</h2>
          </div>
        </div>
        <div className="ws-section-body">
          <TriggerFormSelector
            onTrigger={(v) => { void handleTrigger(v) }}
            triggerLoading={triggerLoading}
            disabled={triggerLoading || Boolean(pendingTask)}
            evaluationType={evalType}
            onEvaluationTypeChange={setEvalType}
            defaultRange={[dayjs().subtract(30, 'day'), dayjs()]}
          />
        </div>
      </section>

      {(triggerLoading || pendingTask) && (
        <Alert
          type="info"
          showIcon
          message={
            <Space size={8}>
              <LoadingRing />
              <span>
                {triggerLoading
                  ? '正在执行 AI 评估，请稍候...'
                  : `评估任务 ${pendingTask?.taskId} 正在后台运行，页面将自动刷新结果...`}
              </span>
            </Space>
          }
          action={
            pendingTask ? (
              <Space size="small">
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => { void loadLatest(pendingTask.workflowId, pendingTask.evaluationType) }}
                >
                  立即刷新
                </Button>
                <Button size="small" onClick={() => setPendingTask(null)}>
                  停止跟踪
                </Button>
              </Space>
            ) : undefined
          }
        />
      )}

      <section className="ws-section-card ws-section-card--compact" aria-label="评分趋势">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              评分趋势{selectedBranch ? `（${selectedBranch}）` : '（全部分支）'}
            </h3>
          </div>
          <div className="ws-section-actions">
            <Select
              size="small"
              allowClear
              showSearch
              placeholder="对比分支（可选）"
              value={compareBranch}
              onChange={setCompareBranch}
              disabled={branchOptions.length === 0}
              style={{ width: 150 }}
              options={branchOptions
                .filter((name) => name !== selectedBranch)
                .map((name) => ({
                  value: name,
                  label: `对比 ${name}`,
                  disabled: Boolean(selectedBranch) && name === selectedBranch,
                }))}
            />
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
            <Text type="secondary" style={{ fontSize: 12 }}>
              {evalType === 'release_readiness' ? '发布就绪评估' : '可信度评估'}
            </Text>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadTrend()}>
              刷新
            </Button>
          </div>
        </div>
        <div className="ws-section-body" style={{ position: 'relative' }}>
          {trendLoading && <RefreshProgress label="正在加载评分趋势" />}
          <EvaluationTrendChart
            points={trendPoints}
            secondaryPoints={secondaryTrendPoints}
            secondaryLabel={compareBranch}
            onPointClick={handleTrendChartClick}
          />
        </div>
      </section>

      {latestError && (
        <Alert
          type="error"
          showIcon
          message="加载最新评估失败"
          description={latestError}
          action={
            <Button size="small" onClick={() => { void loadLatest(aiWorkflowId) }}>
              重试
            </Button>
          }
        />
      )}

      {/* Latest Evaluation */}
      <LatestEvaluationPanel
        evaluation={latest}
        reloadKey={reloadKey}
        loading={latestLoading}
        workflows={workflows}
        onOpenSubtab={onOpenSubtab}
      />

      <Drawer
        title="评估报告详情"
        className="release-eval-drawer"
        open={trendDetailOpen}
        onClose={() => setTrendDetailOpen(false)}
        width="min(1320px, calc(100vw - 32px))"
      >
        <LatestEvaluationPanel
          evaluation={trendDetail}
          reloadKey={0}
          loading={trendDetailLoading}
          workflows={workflows}
          onOpenSubtab={onOpenSubtab}
          compact
        />
      </Drawer>

      {/* History Table */}
      <HistoryTable
        workflowId={aiWorkflowId}
        branch={selectedBranch ?? null}
        evaluationType={evalType}
        onEvalClick={() => {}}
        reloadKey={reloadKey}
        workflows={workflows}
        onOpenSubtab={onOpenSubtab}
      />
    </div>
  )
}
