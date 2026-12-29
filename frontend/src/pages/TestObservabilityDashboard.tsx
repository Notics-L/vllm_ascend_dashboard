import { memo, useCallback, useMemo, useState, useTransition } from 'react'
import {
  App, Table, Space, Typography, Tabs, Tag, Button, Modal, Input, Select, Tooltip, Empty, InputNumber, Form, Checkbox, Switch,
} from 'antd'
import type { TableProps } from 'antd'
import { responseErrorText } from '../utils/requestError'
import {
  BugOutlined, CheckCircleOutlined, WarningOutlined, ClockCircleOutlined,
  SyncOutlined, DashboardOutlined, EditOutlined,
  PercentageOutlined, TableOutlined, ExclamationCircleOutlined, FieldTimeOutlined,
} from '@ant-design/icons'
import {
  BulletTrack,
  ScoreArcStrip,
  SegmentedRatioBar,
  InlineSparkline,
  type BulletTone,
  type ScoreArcItem,
  type SegmentedRatioSegment,
  type SparklineTone,
} from '../components/charts/primitives'
import { useTestOverview, useTestCases, useFlakyCases, useFailureBreakdown, useOwnerMatrix, useModuleHealth, useTriggerSync, useTestSuites, useFilterOptions, useUpdateCase, useTriggerCoverageSync } from '../hooks/useTestBoard'
import { usePermissions } from '../hooks/usePermissions'
import type { TestCaseItem, FlakyCaseDetail, OwnerMatrixItem, ModuleHealthItem, TestSuiteItem } from '../services/testBoard'
import TestCaseFeatureMatrixTab from '../components/TestCaseFeatureMatrixTab'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import UTCoverageTab from '../components/coverage/UTCoverageTab'
import E2ECoverageTab from '../components/coverage/E2ECoverageTab'
import NightlyGanttTab from '../components/NightlyGanttTab'
import './TestObservabilityDashboard.css'

const { Text } = Typography

const MemoTestCaseFeatureMatrixTab = memo(TestCaseFeatureMatrixTab)
const MemoUTCoverageTab = memo(UTCoverageTab)
const MemoE2ECoverageTab = memo(E2ECoverageTab)
const MemoNightlyGanttTab = memo(NightlyGanttTab)

const TAB_ITEMS = [
  { key: 'overview', label: <Space><DashboardOutlined /><span>概览</span></Space> },
  { key: 'cases', label: <Space><CheckCircleOutlined /><span>用例</span></Space> },
  { key: 'flaky', label: <Space><WarningOutlined /><span>Flaky 检测</span></Space> },
  { key: 'failures', label: <Space><BugOutlined /><span>失败分类</span></Space> },
  { key: 'case-matrix', label: <Space><TableOutlined /><span>测试用例</span></Space> },
  { key: 'ut-coverage', label: <Space><PercentageOutlined /><span>UT 覆盖率</span></Space> },
  { key: 'e2e-coverage', label: <Space><PercentageOutlined /><span>E2E 覆盖率</span></Space> },
  { key: 'nightly_gantt', label: <Space><FieldTimeOutlined /><span>执行甘特图</span></Space> },
]

function getHealthColor(level: string | null): string {
  if (level === 'A') return 'var(--success-ink, var(--status-success))'
  if (level === 'B') return 'var(--brand-700, var(--brand-600))'
  if (level === 'C') return 'var(--warning-ink, var(--status-warning))'
  if (level === 'D') return 'var(--danger-ink, var(--status-danger))'
  return 'var(--text-tertiary)'
}

function getResultMeta(result: string | null): { label: string; glyph: string; toneClass: string } {
  if (result === 'passed') return { label: '通过', glyph: '✓', toneClass: 'is-passed' }
  if (result === 'failed') return { label: '失败', glyph: '×', toneClass: 'is-failed' }
  if (result === 'error') return { label: '错误', glyph: '!', toneClass: 'is-error' }
  if (result === 'skipped') return { label: '跳过', glyph: '–', toneClass: 'is-skipped' }
  return { label: result || '未知', glyph: '?', toneClass: 'is-other' }
}

function renderRecentResultChips(results: string[]) {
  const capped = results.slice(0, 10)
  if (capped.length === 0) return <Text type="secondary">—</Text>
  const summary = capped.map((r, idx) => `#${idx + 1} ${getResultMeta(r).label}`).join(' · ')
  return (
    <Tooltip title={`最近 ${capped.length} 次结果（最新在前）：${summary}`}>
      <div className="test-result-chips" aria-label={`最近 ${capped.length} 次结果`}>
        {capped.map((r, idx) => {
          const meta = getResultMeta(r)
          return (
            <span
              key={`${idx}-${r}`}
              className={`test-result-chip ${meta.toneClass}`}
              aria-label={meta.label}
            >
              {meta.glyph}
            </span>
          )
        })}
      </div>
    </Tooltip>
  )
}

function getResultTag(result: string | null, key?: number) {
  if (result === 'passed') return <Tag key={key} color="success">通过</Tag>
  if (result === 'failed') return <Tag key={key} color="error">失败</Tag>
  if (result === 'error') return <Tag key={key} color="warning">错误</Tag>
  if (result === 'skipped') return <Tag key={key} color="default">跳过</Tag>
  return <Tag key={key}>{result || '未知'}</Tag>
}

function getGranularityTag(granularity: string) {
  if (granularity === 'function_level') return <Tag color="green">函数级</Tag>
  if (granularity === 'file_level') return <Tag color="blue">文件级</Tag>
  if (granularity === 'step_level') return <Tag color="orange">步骤级</Tag>
  return <Tag>{granularity}</Tag>
}

function formatLastRun(lastRunAt: string | null, staleDays: number = 7) {
  if (!lastRunAt) return <Text type="secondary">从未运行</Text>
  const dt = new Date(lastRunAt)
  const now = new Date()
  const diffMs = now.getTime() - dt.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const isStale = diffDays > staleDays
  const formatted = dt.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  const relText = diffDays === 0 ? '今天' : diffDays === 1 ? '昨天' : diffDays < 30 ? `${diffDays}天前` : diffDays < 365 ? `${Math.floor(diffDays / 30)}月前` : `${Math.floor(diffDays / 365)}年前`
  return (
    <Tooltip title={formatted}>
      <Space size={4}>
        <span style={{ color: isStale ? 'var(--text-tertiary)' : undefined }}>{relText}</span>
        {isStale && <Tag color="default">已退出</Tag>}
      </Space>
    </Tooltip>
  )
}

const CASE_SORT_FIELD_MAP: Record<string, string> = {
  health_score: 'health_score',
  last_run_at: 'last_run',
  lifetime_runs: 'lifetime_runs',
  lifetime_failures: 'lifetime_failures',
  effective_issues_found: 'effective_issues_found',
  effective_suspected_test_issue_count: 'effective_suspected_test_issue_count',
}

const SUITE_COLUMNS = [
  { title: '套件', dataIndex: 'suite_name', key: 'suite_name', width: 200, ellipsis: true },
  { title: '硬件', dataIndex: 'hardware', key: 'hardware', width: 80, render: (hw: string | null) => hw ? <Tag>{hw}</Tag> : '—' },
  { title: '用例数', dataIndex: 'total_cases', key: 'total_cases', width: 80, align: 'right' as const },
  { title: '通过率', dataIndex: 'pass_rate', key: 'pass_rate', width: 80, align: 'right' as const, render: (r: number | null) => r != null ? `${Math.round(r * 100)}%` : '—' },
  { title: '健康分', dataIndex: 'health_score', key: 'health_score', width: 80, align: 'right' as const, render: (s: number | null, record: TestSuiteItem) => <span style={{ color: getHealthColor(record.health_level), fontWeight: 600 }}>{s != null ? Math.round(s) : '—'}</span> },
  { title: 'Flaky', dataIndex: 'flaky_cases', key: 'flaky_cases', width: 80, align: 'right' as const, render: (c: number) => c > 0 ? <Tag color="volcano">{c}</Tag> : '0' },
]

const FLAKY_COLUMNS = [
  {
    title: '用例名称',
    dataIndex: 'test_name',
    key: 'test_name',
    width: 240,
    fixed: 'left' as const,
    ellipsis: true,
  },
  {
    title: '套件',
    dataIndex: 'test_suite',
    key: 'test_suite',
    width: 150,
    ellipsis: true,
  },
  {
    title: '翻转率',
    dataIndex: 'flip_rate',
    key: 'flip_rate',
    width: 136,
    sorter: true,
    render: (rate: number) => {
      const pct = Math.round(rate * 100)
      const tone: BulletTone = rate > 0.25 ? 'danger' : rate > 0.1 ? 'warning' : 'brand'
      const inkColor =
        rate > 0.25
          ? 'var(--danger-ink, var(--status-danger))'
          : rate > 0.1
            ? 'var(--warning-ink, var(--status-warning))'
            : 'var(--text-secondary)'
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <BulletTrack
            value={pct}
            max={100}
            ticks={[10, 25]}
            tone={tone}
            height={7}
            ariaLabel={`翻转率 ${pct}%`}
          />
          <span
            style={{
              minWidth: 34,
              textAlign: 'right',
              fontSize: 12,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
              color: inkColor,
            }}
          >
            {pct}%
          </span>
        </div>
      )
    },
  },
  {
    title: '翻转次数',
    dataIndex: 'flip_count',
    key: 'flip_count',
    width: 90,
    align: 'right' as const,
  },
  {
    title: '总运行',
    dataIndex: 'total_runs',
    key: 'total_runs',
    width: 90,
    align: 'right' as const,
  },
  {
    title: '最近结果',
    dataIndex: 'recent_results',
    key: 'recent_results',
    width: 268,
    render: (results: string[]) => renderRecentResultChips(results),
  },
  {
    title: '建议',
    dataIndex: 'suggested_action',
    key: 'suggested_action',
    width: 100,
    render: (action: string) => {
      if (action === '紧急修复') return <Tag color="red">{action}</Tag>
      if (action === '需要治理') return <Tag color="orange">{action}</Tag>
      return <Tag color="blue">{action}</Tag>
    },
  },
  {
    title: '负责人',
    dataIndex: 'owner',
    key: 'owner',
    width: 100,
    ellipsis: true,
    render: (owner: string | null) => owner || <Text type="secondary">—</Text>,
  },
]

const OWNER_COLUMNS = [
  {
    title: '负责人',
    dataIndex: 'owner',
    key: 'owner',
    width: 120,
    render: (owner: string | null) => owner || '未分配',
  },
  {
    title: '模块',
    dataIndex: 'modules',
    key: 'modules',
    width: 200,
    render: (mods: string[]) => <Space size={[4, 4]} wrap>{mods.map(m => <Tag key={m}>{m}</Tag>)}</Space>,
  },
  {
    title: '用例数',
    dataIndex: 'total_cases',
    key: 'total_cases',
    width: 80,
    align: 'right' as const,
  },
  {
    title: '7天通过率',
    dataIndex: 'pass_rate_7d',
    key: 'pass_rate_7d',
    width: 100,
    align: 'right' as const,
    render: (rate: number | null) => rate != null ? `${Math.round(rate * 100)}%` : '—',
  },
  {
    title: 'Flaky',
    dataIndex: 'flaky_cases',
    key: 'flaky_cases',
    width: 80,
    align: 'right' as const,
    render: (count: number) => count > 0 ? <Tag color="volcano">{count}</Tag> : <Tag>0</Tag>,
  },
  {
    title: '待修复',
    dataIndex: 'pending_failures',
    key: 'pending_failures',
    width: 80,
    align: 'right' as const,
    render: (count: number) => count > 0 ? <Tag color="error">{count}</Tag> : <Tag>0</Tag>,
  },
]

const MODULE_COLUMNS = [
  {
    title: '模块',
    dataIndex: 'module_name',
    key: 'module_name',
    width: 150,
    ellipsis: true,
  },
  {
    title: '负责人',
    dataIndex: 'owner',
    key: 'owner',
    width: 120,
    render: (owner: string | null) => owner || '未分配',
  },
  {
    title: '用例数',
    dataIndex: 'total_cases',
    key: 'total_cases',
    width: 80,
    align: 'right' as const,
  },
  {
    title: '7天通过率',
    dataIndex: 'pass_rate_7d',
    key: 'pass_rate_7d',
    width: 100,
    align: 'right' as const,
    render: (rate: number | null) => rate != null ? `${Math.round(rate * 100)}%` : '—',
  },
  {
    title: '健康分',
    dataIndex: 'health_score',
    key: 'health_score',
    width: 80,
    align: 'right' as const,
    render: (score: number | null, record: ModuleHealthItem) => (
      <span style={{ color: getHealthColor(record.health_level), fontWeight: 600 }}>
        {score != null ? Math.round(score) : '—'}
      </span>
    ),
  },
  {
    title: 'Flaky',
    dataIndex: 'flaky_count',
    key: 'flaky_count',
    width: 80,
    align: 'right' as const,
    render: (count: number) => count > 0 ? <Tag color="volcano">{count}</Tag> : '0',
  },
  {
    title: '待修复',
    dataIndex: 'pending_failures',
    key: 'pending_failures',
    width: 80,
    align: 'right' as const,
    render: (count: number) => count > 0 ? <Tag color="error">{count}</Tag> : '0',
  },
]

const RESULT_META: Record<
  string,
  { label: string; tagColor: string; toneClass: string; color: string; tone: string }
> = {
  passed: {
    label: '通过',
    tagColor: 'success',
    toneClass: 'is-passed',
    color: 'var(--success-fill)',
    tone: 'success',
  },
  failed: {
    label: '失败',
    tagColor: 'error',
    toneClass: 'is-failed',
    color: 'var(--danger-fill)',
    tone: 'danger',
  },
  error: {
    label: '错误',
    tagColor: 'warning',
    toneClass: 'is-error',
    color: 'var(--warning-fill)',
    tone: 'warning',
  },
  skipped: {
    label: '跳过',
    tagColor: 'default',
    toneClass: 'is-skipped',
    color: 'var(--neutral-fill)',
    tone: 'neutral',
  },
}

const RESULT_ORDER = ['passed', 'failed', 'error', 'skipped']

function resolveThresholdKpiTone(value: number | null): {
  itemClass: string
  sparkTone: SparklineTone
} {
  if (value === null || !Number.isFinite(value)) {
    return { itemClass: 'ws-kpi-item--quiet', sparkTone: 'brand' }
  }
  if (value >= 80) return { itemClass: 'ws-kpi-item--success', sparkTone: 'success' }
  if (value >= 60) return { itemClass: 'ws-kpi-item--warning', sparkTone: 'warning' }
  return { itemClass: 'ws-kpi-item--danger', sparkTone: 'danger' }
}

interface TabActiveProps {
  active: boolean
}

const OverviewTab = memo(function OverviewTab({ active }: TabActiveProps) {
  const { data: overview, isLoading: overviewLoading, isFetching: overviewFetching } = useTestOverview(7, active)
  const { data: suites, isLoading: suitesLoading, isFetching: suitesFetching } = useTestSuites(active)
  const [activeResultKey, setActiveResultKey] = useState<string | null>(null)

  const healthItems = useMemo<ScoreArcItem[]>(() => {
    const hs = overview?.health_score
    if (!hs) return []
    return [
      { key: 'pass_rate', label: '通过率', score: Math.round((hs.pass_rate ?? 0) * 100), max: 100, target: 80, deltaLabel: '%' },
      { key: 'stability', label: '稳定性', score: Math.round((hs.stability ?? 0) * 100), max: 100, target: 80, deltaLabel: '%' },
      { key: 'reliability', label: '可靠性', score: Math.round((hs.reliability ?? 0) * 100), max: 100, target: 80, deltaLabel: '%' },
      { key: 'timeliness', label: '时效性', score: Math.round((hs.timeliness ?? 0) * 100), max: 100, target: 80, deltaLabel: '%' },
      {
        key: 'coverage',
        label: '覆盖率',
        score: Math.round((hs.coverage ?? 0) * 100),
        max: 100,
        target: 80,
        deltaLabel: hs.coverage == null ? '暂无' : '%',
      },
    ]
  }, [overview?.health_score])

  const healthTrendValues = useMemo(
    () => (overview?.health_trend ?? []).map((pt) => pt.score).filter(Number.isFinite),
    [overview?.health_trend],
  )

  const passRateTrendValues = useMemo(
    () => (overview?.pass_rate_trend ?? []).map((pt) => Math.round(pt.rate * 1000) / 10).filter(Number.isFinite),
    [overview?.pass_rate_trend],
  )

  const healthDeltaLabel = useMemo(() => {
    if (healthTrendValues.length < 2) return undefined
    const diff = healthTrendValues[healthTrendValues.length - 1] - healthTrendValues[0]
    if (!Number.isFinite(diff) || Math.abs(diff) < 0.05) return undefined
    return `${diff > 0 ? '+' : ''}${diff.toFixed(1)}`
  }, [healthTrendValues])

  const resultDistribution = useMemo(() => {
    const raw = overview?.result_distribution
    if (!raw) {
      return {
        entries: [] as Array<{
          key: string
          label: string
          count: number
          pct: number
          tagColor: string
          toneClass: string
          color: string
          tone: string
        }>,
        segments: [] as SegmentedRatioSegment[],
        total: 0,
      }
    }
    const keys = Object.keys(raw).sort((a, b) => {
      const ia = RESULT_ORDER.indexOf(a)
      const ib = RESULT_ORDER.indexOf(b)
      if (ia !== -1 && ib !== -1) return ia - ib
      if (ia !== -1) return -1
      if (ib !== -1) return 1
      return a.localeCompare(b)
    })
    const total = keys.reduce((acc, k) => acc + (raw[k] ?? 0), 0)
    const entries = keys.map((key) => {
      const count = raw[key] ?? 0
      const meta = RESULT_META[key] ?? {
        label: key,
        tagColor: 'processing',
        toneClass: 'is-other',
        color: 'var(--info-fill)',
        tone: 'info',
      }
      const pct = total > 0 ? Math.round((count / total) * 100) : 0
      return {
        key,
        label: meta.label,
        count,
        pct,
        tagColor: meta.tagColor,
        toneClass: meta.toneClass,
        color: meta.color,
        tone: meta.tone,
      }
    })
    const segments: SegmentedRatioSegment[] = entries
      .filter((item) => item.count > 0)
      .map((item) => ({
        key: item.key,
        label: item.label,
        value: item.count,
        color: item.color,
        tone: item.tone,
        title: `${item.label} (${item.key}): ${item.count.toLocaleString()} (${total > 0 ? ((item.count / total) * 100).toFixed(1) : '0.0'}%)`,
      }))
    return { entries, segments, total }
  }, [overview?.result_distribution])

  const overallScore = overview?.health_score?.overall != null ? Math.round(overview.health_score.overall) : null
  const passRatePct = overview?.pass_rate_7d != null ? Math.round(overview.pass_rate_7d * 100) : null
  const flakyCount = overview?.flaky_case_count ?? 0
  const attentionCount = overview?.attention_case_count ?? 0
  const staleCount = overview?.stale_case_count ?? 0
  const healthKpiTone = resolveThresholdKpiTone(overallScore)
  const passRateKpiTone = resolveThresholdKpiTone(passRatePct)

  return (
    <div className="ws-stack">
      {overviewLoading && !overview ? (
        <section className="ws-section-card">
          <LoadingState layout="section" label="正在加载测试概览" />
        </section>
      ) : (
        <div
          className="ws-kpi-band ws-kpi-band--cols-7 test-overview-kpi-band"
          aria-busy={overviewFetching}
        >
          {overviewFetching && <RefreshProgress label="正在刷新测试概览" />}
          <div className={`ws-kpi-item ${healthKpiTone.itemClass}`}>
            <span className="ws-kpi-label">
              <span className="ws-kpi-dot" aria-hidden="true" />
              健康评分
            </span>
            <div className="test-kpi-value-row">
              <span className="ws-kpi-value">
                {overallScore ?? '—'}
                <span className="test-kpi-suffix">/ {overview?.health_score?.level || '-'}</span>
              </span>
              {healthTrendValues.length >= 2 && (
                <InlineSparkline
                  values={healthTrendValues}
                  tone={healthKpiTone.sparkTone}
                  width={60}
                  height={22}
                  ariaLabel="近 7 天健康评分趋势"
                />
              )}
            </div>
          </div>

          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">
              <CheckCircleOutlined aria-hidden="true" />
              总用例
            </span>
            <span className="ws-kpi-value">{(overview?.total_cases ?? 0).toLocaleString()}</span>
          </div>

          <div className={`ws-kpi-item ${passRateKpiTone.itemClass}`}>
            <span className="ws-kpi-label">
              <span className="ws-kpi-dot" aria-hidden="true" />
              7天通过率
            </span>
            <div className="test-kpi-value-row">
              <span className="ws-kpi-value">
                {passRatePct ?? 0}
                <span className="test-kpi-suffix">%</span>
              </span>
              {passRateTrendValues.length >= 2 && (
                <InlineSparkline
                  values={passRateTrendValues}
                  tone={passRateKpiTone.sparkTone}
                  width={60}
                  height={22}
                  ariaLabel="近 7 天通过率趋势"
                />
              )}
            </div>
          </div>

          <div className={`ws-kpi-item ${flakyCount > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--quiet'}`}>
            <span className="ws-kpi-label">
              <WarningOutlined aria-hidden="true" />
              Flaky用例
            </span>
            <span className="ws-kpi-value">{flakyCount.toLocaleString()}</span>
          </div>

          <div className={`ws-kpi-item ${attentionCount > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'}`}>
            <span className="ws-kpi-label">
              <BugOutlined aria-hidden="true" />
              需关注
            </span>
            <span className="ws-kpi-value">{attentionCount.toLocaleString()}</span>
          </div>

          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">
              <ClockCircleOutlined aria-hidden="true" />
              P50时长
            </span>
            <span className="ws-kpi-value">
              {overview?.avg_duration_p50 != null ? Math.round(overview.avg_duration_p50) : 0}
              <span className="test-kpi-suffix">秒</span>
            </span>
          </div>

          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">
              <ExclamationCircleOutlined aria-hidden="true" />
              <Tooltip title={`超过 ${overview?.stale_days ?? 7} 天未运行、已标记为"已退出"并从监控中隐藏的用例数`}>
                <span>已退出用例（隐藏）</span>
              </Tooltip>
            </span>
            <span className="ws-kpi-value">{staleCount.toLocaleString()}</span>
          </div>
        </div>
      )}

      <div className="ws-bento-5-7 ws-bento-align-start">
        <section className="ws-section-card test-health-card" aria-busy={overviewFetching}>
          {overviewFetching && overview && <RefreshProgress label="正在刷新健康度评估" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <Tooltip title="其中「覆盖率」为负责人覆盖率（已分配 owner 的用例占比），测试代码覆盖率见「UT 覆盖率 / E2E 覆盖率」Tab">
                  <span>健康度评估</span>
                </Tooltip>
              </h3>
              <p className="ws-section-subtitle">五维健康门禁（目标 ≥ 80%）与近 7 天执行结果分布</p>
            </div>
            {overview?.health_score?.level && (
              <div className="ws-section-actions">
                <Tag
                  bordered={false}
                  style={{
                    color: getHealthColor(overview.health_score.level),
                    marginInlineEnd: 0,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  等级 {overview.health_score.level} · {Math.round(overview.health_score.overall)}
                </Tag>
              </div>
            )}
          </div>

          <div className="ws-section-body test-health-body">
            {overviewLoading && !overview ? (
              <LoadingState layout="section" label="正在加载健康度数据" />
            ) : healthItems.length > 0 ? (
              <ScoreArcStrip
                score={overview?.health_score?.overall != null ? Math.round(overview.health_score.overall) : null}
                max={100}
                size={126}
                subtitle="综合健康分"
                grade={overview?.health_score?.level ? `等级 ${overview.health_score.level}` : undefined}
                delta={healthDeltaLabel}
                thresholds={[60, 80]}
                items={healthItems}
                layout="horizontal"
                ariaLabel="测试健康度五维门禁评估"
              />
            ) : (
              <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无健康度数据" />
            )}

            <div className="test-result-dist">
              <div className="test-result-dist-head">
                <span className="test-result-dist-title">结果分布</span>
                {resultDistribution.total > 0 && (
                  <span className="test-result-dist-total">共 {resultDistribution.total.toLocaleString()} 次</span>
                )}
              </div>
              {resultDistribution.entries.length > 0 ? (
                <>
                  {resultDistribution.total > 0 && (
                    <SegmentedRatioBar
                      segments={resultDistribution.segments}
                      height={22}
                      minSlicePx={6}
                      inlineLabelMinPct={12}
                      activeKey={activeResultKey}
                      onHover={setActiveResultKey}
                      ariaLabel="测试执行结果比例条"
                    />
                  )}
                  <div className="test-result-legend" role="list" aria-label="测试执行结果图例">
                    {resultDistribution.entries.map((item) => {
                      const isDimmed = activeResultKey !== null && activeResultKey !== item.key
                      return (
                        <span
                          key={item.key}
                          role="listitem"
                          className={`test-result-legend-pill ${item.toneClass}${isDimmed ? ' is-dimmed' : ''}`}
                          onMouseEnter={() => item.count > 0 && setActiveResultKey(item.key)}
                          onMouseLeave={() => setActiveResultKey(null)}
                        >
                          <span className="test-result-legend-dot" style={{ backgroundColor: item.color }} aria-hidden="true" />
                          <span>{item.label}</span>
                          <strong>{item.count.toLocaleString()}</strong>
                          {resultDistribution.total > 0 && (
                            <span className="test-result-legend-pct">({item.pct}%)</span>
                          )}
                        </span>
                      )
                    })}
                  </div>
                </>
              ) : (
                <Text type="secondary">暂无结果分布数据</Text>
              )}
            </div>
          </div>
        </section>

        <section className="ws-section-card ws-section-card--flush test-suites-card" aria-busy={suitesFetching}>
          {suitesFetching && !suitesLoading && <RefreshProgress label="正在刷新套件分布" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">套件分布</h3>
              <p className="ws-section-subtitle">各测试套件用例规模、通过率、健康分与 Flaky 统计</p>
            </div>
            {suites?.length ? (
              <div className="ws-section-actions">
                <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                  {suites.length} 个套件
                </Tag>
              </div>
            ) : null}
          </div>
          <div className="ws-section-body">
            {suitesLoading && !suites ? (
              <LoadingState layout="section" label="正在加载套件分布" />
            ) : suites?.length ? (
              <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="套件分布表格">
                <Table
                  dataSource={suites}
                  rowKey={(r: TestSuiteItem) => `${r.suite_name}-${r.hardware}`}
                  pagination={false}
                  columns={SUITE_COLUMNS}
                  scroll={{ x: 600 }}
                />
              </div>
            ) : (
              <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无套件数据" />
            )}
          </div>
        </section>
      </div>
    </div>
  )
})

const CasesTab = memo(function CasesTab({ active }: TabActiveProps) {
  const { message } = App.useApp()
  const { data: overview } = useTestOverview(7, false)
  const canEdit = usePermissions()('test.edit')

  const updateCaseMutation = useUpdateCase()

  const [casePage, setCasePage] = useState(1)
  const [caseFilters, setCaseFilters] = useState<Record<string, string | undefined>>({})
  const [includeStale, setIncludeStale] = useState(false)
  const [caseSortKey, setCaseSortKey] = useState<string | undefined>(undefined)
  const [caseSortOrder, setCaseSortOrder] = useState<'ascend' | 'descend' | undefined>(undefined)
  const { data: casesData, isLoading: casesLoading, isFetching: casesFetching } = useTestCases({
    ...caseFilters,
    sort: caseSortKey && caseSortOrder ? (CASE_SORT_FIELD_MAP[caseSortKey] ?? caseSortKey) : undefined,
    order: caseSortOrder ? (caseSortOrder === 'ascend' ? 'asc' : 'desc') : undefined,
    include_stale: includeStale,
    page: casePage,
    per_page: 20,
  }, active)
  const { data: filterOptions } = useFilterOptions(active)

  const handleFilterChange = useCallback((key: string, value: string | undefined) => {
    setCaseFilters(prev => ({ ...prev, [key]: value }))
    setCasePage(1)
  }, [])

  const hasActiveFilters = useMemo(
    () => Object.values(caseFilters).some(v => v !== undefined && v !== '') || includeStale,
    [caseFilters, includeStale],
  )

  const handleResetFilters = useCallback(() => {
    setCaseFilters({})
    setIncludeStale(false)
    setCasePage(1)
  }, [])

  const handleCasesTableChange = useCallback<NonNullable<TableProps<TestCaseItem>['onChange']>>((pag, _filters, sorter, extra) => {
    if (extra.action === 'sort') {
      const singleSorter = Array.isArray(sorter) ? sorter[0] : sorter
      const nextKey = singleSorter?.order ? String(singleSorter.columnKey ?? singleSorter.field ?? '') : undefined
      const nextOrder = singleSorter?.order ?? undefined
      setCaseSortKey(nextKey)
      setCaseSortOrder(nextOrder)
      setCasePage(1)
    } else if (extra.action === 'paginate' && pag.current) {
      setCasePage(pag.current)
    }
  }, [])

  const [editingCase, setEditingCase] = useState<TestCaseItem | null>(null)
  const [editForm] = Form.useForm()

  const staleDays = overview?.stale_days ?? 7

  const openEditModal = useCallback((record: TestCaseItem) => {
    setEditingCase(record)
    editForm.setFieldsValue({
      issues_found: record.effective_issues_found ?? 0,
      suspected_test_issue_count: record.effective_suspected_test_issue_count ?? 0,
      is_flaky: record.is_flaky,
      is_flaky_manual: record.is_flaky_manual,
      owner: record.owner ?? '',
      owner_email: record.owner_email ?? '',
      use_auto_issues: false,
    })
  }, [editForm])

  const caseColumns = useMemo(() => [
    {
      title: '用例名称',
      dataIndex: 'test_name',
      key: 'test_name',
      width: 240,
      fixed: 'left' as const,
      ellipsis: true,
      render: (name: string, record: TestCaseItem) => (
        <Space size={4}>
          {record.github_url ? (
            <a href={record.github_url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 500 }}>
              {name}
            </a>
          ) : (
            <span style={{ fontWeight: 500 }}>{name}</span>
          )}
          {record.is_flaky && <Tag color="volcano">Flaky</Tag>}
          {record.is_retired && <Tag color="default">已退出</Tag>}
        </Space>
      ),
    },
    {
      title: '套件',
      dataIndex: 'test_suite',
      key: 'test_suite',
      width: 150,
      ellipsis: true,
    },
    {
      title: '归类',
      dataIndex: 'category',
      key: 'category',
      width: 100,
      render: (category: string | null) => {
        if (!category) return '-'
        const colors: Record<string, string> = {
          nightly: 'blue',
          weekly: 'purple',
          'e2e-full': 'cyan',
          other: 'default',
        }
        return <Tag color={colors[category] || 'default'}>{category}</Tag>
      },
    },
    {
      title: '硬件',
      dataIndex: 'hardware',
      key: 'hardware',
      width: 80,
      render: (hw: string | null) => hw ? <Tag>{hw}</Tag> : '-',
    },
    {
      title: '健康分',
      dataIndex: 'health_score',
      key: 'health_score',
      width: 80,
      align: 'right' as const,
      sorter: true,
      sortOrder: caseSortKey === 'health_score' ? caseSortOrder ?? null : null,
      render: (score: number | null, record: TestCaseItem) => (
        <Tooltip title={`等级: ${record.health_level || '-'}`}>
          <span style={{ color: getHealthColor(record.health_level), fontWeight: 600 }}>
            {score != null ? Math.round(score) : '—'}
          </span>
        </Tooltip>
      ),
    },
    {
      title: '通过率',
      dataIndex: 'pass_rate_7d',
      key: 'pass_rate_7d',
      width: 80,
      align: 'right' as const,
      render: (rate: number | null) => rate != null ? `${Math.round(rate * 100)}%` : '—',
    },
    {
      title: 'Flaky率',
      dataIndex: 'flaky_rate',
      key: 'flaky_rate',
      width: 80,
      align: 'right' as const,
      render: (rate: number) => rate > 0 ? <span style={{ color: 'var(--status-danger)' }}>{Math.round(rate * 100)}%</span> : '0%',
    },
    {
      title: '粒度',
      dataIndex: 'data_granularity',
      key: 'data_granularity',
      width: 80,
      render: getGranularityTag,
    },
    {
      title: '最近结果',
      dataIndex: 'last_result',
      key: 'last_result',
      width: 100,
      render: (result: string | null) => getResultTag(result),
    },
    {
      title: '最近运行时间',
      dataIndex: 'last_run_at',
      key: 'last_run_at',
      width: 130,
      sorter: true,
      sortOrder: caseSortKey === 'last_run_at' ? caseSortOrder ?? null : null,
      render: (lastRunAt: string | null) => formatLastRun(lastRunAt, staleDays),
    },
    {
      title: '最近成功耗时',
      dataIndex: 'last_pass_duration_seconds',
      key: 'last_pass_duration_seconds',
      width: 110,
      align: 'right' as const,
      render: (seconds: number | null) => {
        if (seconds == null) return <Text type="secondary">—</Text>
        if (seconds < 60) return `${Math.round(seconds)}s`
        if (seconds < 3600) return `${Math.round(seconds / 60)}m`
        return `${(seconds / 3600).toFixed(1)}h`
      },
    },
    {
      title: <Tooltip title="全生命周期累计（自用例上线以来），区别于 30 天滑动窗口的通过率">执行次数</Tooltip>,
      dataIndex: 'lifetime_runs',
      key: 'lifetime_runs',
      width: 90,
      align: 'right' as const,
      sorter: true,
      sortOrder: caseSortKey === 'lifetime_runs' ? caseSortOrder ?? null : null,
      render: (runs: number, record: TestCaseItem) => (
        <Tooltip title={record.first_seen_at ? `上线时间：${new Date(record.first_seen_at).toLocaleString()}` : '上线时间未知'}>
          <span>{runs ?? 0}</span>
        </Tooltip>
      ),
    },
    {
      title: '失败次数',
      dataIndex: 'lifetime_failures',
      key: 'lifetime_failures',
      width: 90,
      align: 'right' as const,
      sorter: true,
      sortOrder: caseSortKey === 'lifetime_failures' ? caseSortOrder ?? null : null,
      render: (failures: number, record: TestCaseItem) => {
        const total = record.lifetime_runs || 0
        const failRate = total > 0 ? (failures || 0) / total : 0
        return (
          <Tooltip title={total > 0 ? `失败率：${(failRate * 100).toFixed(1)}%` : '无数据'}>
            <span style={{ color: (failures || 0) > 0 ? 'var(--status-danger)' : undefined }}>{failures ?? 0}</span>
          </Tooltip>
        )
      },
    },
    {
      title: <Tooltip title="自动从 CI 流水线失败记录关联 BugFix PR 推导；人工设置后以人工值为准">发现问题数</Tooltip>,
      dataIndex: 'effective_issues_found',
      key: 'effective_issues_found',
      width: 110,
      align: 'right' as const,
      sorter: true,
      sortOrder: caseSortKey === 'effective_issues_found' ? caseSortOrder ?? null : null,
      render: (count: number, record: TestCaseItem) => {
        const n = count ?? 0
        const isAuto = !record.issues_found_override
        return (
          <Tooltip title={isAuto ? `自动推导（auto=${record.auto_issues_found ?? 0}），人工设置后可覆盖` : '人工维护值'}>
            {n > 0 ? <Tag color="red">{n}</Tag> : <Text type="secondary">0</Text>}
            {isAuto && record.auto_issues_found > 0 && <Text type="secondary" style={{ fontSize: 10 }}> 自动</Text>}
          </Tooltip>
        )
      },
    },
    {
      title: '疑似用例问题',
      dataIndex: 'effective_suspected_test_issue_count',
      key: 'effective_suspected_test_issue_count',
      width: 120,
      align: 'right' as const,
      sorter: true,
      sortOrder: caseSortKey === 'effective_suspected_test_issue_count' ? caseSortOrder ?? null : null,
      render: (count: number) => {
        const n = count ?? 0
        return n > 0 ? <Tag color="orange">{n}</Tag> : <Text type="secondary">0</Text>
      },
    },
    {
      title: 'Flaky 标记',
      dataIndex: 'is_flaky',
      key: 'is_flaky',
      width: 100,
      render: (flaky: boolean, record: TestCaseItem) => (
        <Space size={4}>
          {flaky ? <Tag color="volcano">Flaky</Tag> : <Tag>稳定</Tag>}
          {record.is_flaky_manual && <Tooltip title="人工维护，自动检测已锁定"><Tag color="gold">人工</Tag></Tooltip>}
        </Space>
      ),
    },
    {
      title: '负责人',
      dataIndex: 'owner',
      key: 'owner',
      width: 100,
      render: (owner: string | null) => owner || <Text type="secondary">未分配</Text>,
    },
    ...(canEdit ? [{
      title: '操作',
      key: 'action',
      width: 80,
      fixed: 'right' as const,
      render: (_: unknown, record: TestCaseItem) => (
        <Button
          type="link"
          size="small"
          icon={<EditOutlined />}
          onClick={() => openEditModal(record)}
        >
          维护
        </Button>
      ),
    }] : []),
  ], [caseSortKey, caseSortOrder, canEdit, openEditModal, staleDays])

  return (
    <div className="ws-stack">
      <div className="ws-command-bar ws-command-bar--subtle">
        <div className="ws-command-bar__start">
          <Select
            placeholder="类型"
            allowClear
            style={{ width: 120 }}
            value={caseFilters.test_type}
            onChange={(v) => handleFilterChange('test_type', v)}
            options={(filterOptions?.test_types || []).map((v: string) => ({ label: v, value: v }))}
          />
          <Select
            placeholder="套件"
            allowClear
            style={{ width: 150 }}
            value={caseFilters.suite_name}
            onChange={(v) => handleFilterChange('suite_name', v)}
            options={(filterOptions?.suites || []).map((v: string) => ({ label: v, value: v }))}
          />
          <Select
            placeholder="硬件"
            allowClear
            style={{ width: 100 }}
            value={caseFilters.hardware}
            onChange={(v) => handleFilterChange('hardware', v)}
            options={(filterOptions?.hardwares || []).map((v: string) => ({ label: v, value: v }))}
          />
          <Select
            placeholder="结果"
            allowClear
            style={{ width: 100 }}
            value={caseFilters.result}
            onChange={(v) => handleFilterChange('result', v)}
            options={[
              { label: '通过', value: 'passed' },
              { label: '失败', value: 'failed' },
              { label: '跳过', value: 'skipped' },
            ]}
          />
          <Select
            placeholder="健康等级"
            allowClear
            style={{ width: 100 }}
            value={caseFilters.health_level}
            onChange={(v) => handleFilterChange('health_level', v)}
            options={[
              { label: 'A (≥90)', value: 'A' },
              { label: 'B (≥75)', value: 'B' },
              { label: 'C (≥60)', value: 'C' },
              { label: 'D (<60)', value: 'D' },
            ]}
          />
        </div>
        <div className="ws-command-bar__end">
          <Tooltip title={`超过 ${staleDays} 天未运行的用例标记为"已退出"，默认隐藏、不统计、不暴露失败数；开启后可查看全部用例`}>
            <Space size={6}>
              <Switch size="small" checked={includeStale} onChange={(v) => { setIncludeStale(v); setCasePage(1) }} />
              <Text type="secondary" style={{ fontSize: 13 }}>
                显示已退出用例{!includeStale && overview?.stale_case_count ? ` (${overview.stale_case_count})` : ''}
              </Text>
            </Space>
          </Tooltip>
          {hasActiveFilters && (
            <>
              <span className="ws-command-bar__divider" aria-hidden="true" />
              <Button size="small" onClick={handleResetFilters}>
                重置筛选
              </Button>
            </>
          )}
        </div>
      </div>

      <section className="ws-section-card ws-section-card--flush" aria-busy={casesFetching}>
        {casesFetching && !casesLoading && <RefreshProgress label="正在刷新测试用例" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">测试用例列表</h3>
          </div>
          {casesData?.total != null && (
            <div className="ws-section-actions">
              <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                共 {casesData.total} 条
              </Tag>
            </div>
          )}
        </div>
        <div className="ws-section-body">
          {casesLoading && !casesData ? (
            <LoadingState layout="section" label="正在加载测试用例" />
          ) : (
            <div className={casesFetching ? 'ws-table-scroll ws-stale' : 'ws-table-scroll'} role="region" tabIndex={0} aria-label="测试用例列表">
              <Table
                dataSource={casesData?.items || []}
                rowKey="id"
                columns={caseColumns}
                onChange={handleCasesTableChange}
                pagination={{
                  current: casePage,
                  total: casesData?.total || 0,
                  pageSize: 20,
                  showTotal: (total) => `共 ${total} 条`,
                }}
                scroll={{ x: 1830 }}
              />
            </div>
          )}
        </div>
      </section>

      <Modal
        title={editingCase ? `维护用例元数据：${editingCase.test_name}` : '维护用例元数据'}
        open={canEdit && !!editingCase}
        onCancel={() => { setEditingCase(null); editForm.resetFields() }}
        okText="保存"
        cancelText="取消"
        confirmLoading={updateCaseMutation.isPending}
        onOk={async () => {
          if (!canEdit || !editingCase) return
          try {
            const values = await editForm.validateFields()
            const payload: Record<string, unknown> = {}
            if (values.use_auto_issues) {
              payload.use_auto_issues = true
            }
            if (values.issues_found !== (editingCase.effective_issues_found ?? 0)) {
              payload.issues_found = values.issues_found
            }
            if (values.suspected_test_issue_count !== (editingCase.effective_suspected_test_issue_count ?? 0)) {
              payload.suspected_test_issue_count = values.suspected_test_issue_count
            }
            if (values.is_flaky !== editingCase.is_flaky) {
              payload.is_flaky = values.is_flaky
            }
            if (values.is_flaky_manual !== editingCase.is_flaky_manual) {
              payload.is_flaky_manual = values.is_flaky_manual
            }
            if ((values.owner ?? '') !== (editingCase.owner ?? '')) {
              payload.owner = values.owner
            }
            if ((values.owner_email ?? '') !== (editingCase.owner_email ?? '')) {
              payload.owner_email = values.owner_email
            }
            if (Object.keys(payload).length === 0) {
              setEditingCase(null)
              return
            }
            await updateCaseMutation.mutateAsync({ caseId: editingCase.id, payload })
            message.success('保存成功')
            setEditingCase(null)
            editForm.resetFields()
          } catch {
            // 校验失败或请求失败，保持弹窗
          }
        }}
        width={520}
      >
        {editingCase && (
          <Form form={editForm} layout="vertical">
            {editingCase.issues_found_override && (
              <Form.Item name="use_auto_issues" valuePropName="checked" tooltip="勾选后将清除人工覆盖标记，恢复由 CI 流水线+PR 数据自动推导">
                <Checkbox>恢复自动推导（清除人工值，使用 auto={editingCase.auto_issues_found ?? 0}）</Checkbox>
              </Form.Item>
            )}
            <Form.Item name="issues_found" label="发现问题数" tooltip="该用例发现的真实产品问题数量；保存后将以人工值为准（自动推导值不再覆盖）">
              <InputNumber min={0} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="suspected_test_issue_count" label="疑似用例问题次数" tooltip="该用例被怀疑为用例自身问题（非产品问题）的次数">
              <InputNumber min={0} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="is_flaky" label="Flaky 标记" tooltip="标记为 Flaky 时自动锁定人工维护；标记为稳定不会改变锁定状态">
              <Select
                options={[
                  { label: '标记为 Flaky', value: true },
                  { label: '标记为稳定', value: false },
                ]}
                onChange={(value: boolean) => {
                  if (value === true) {
                    editForm.setFieldValue('is_flaky_manual', true)
                  }
                }}
              />
            </Form.Item>
            <Form.Item name="is_flaky_manual" label="锁定为人工维护" tooltip="开启后，自动检测将不再覆盖 Flaky 标记；关闭则恢复自动检测">
              <Select
                options={[
                  { label: '人工维护（锁定）', value: true },
                  { label: '自动检测', value: false },
                ]}
              />
            </Form.Item>
            <Form.Item name="owner" label="负责人">
              <Input placeholder="负责人姓名" allowClear maxLength={100} />
            </Form.Item>
            <Form.Item name="owner_email" label="负责人邮箱" rules={[{ type: 'email', message: '邮箱格式不正确' }]}>
              <Input placeholder="负责人邮箱（可选）" allowClear maxLength={200} />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </div>
  )
})

const FlakyTab = memo(function FlakyTab({ active }: TabActiveProps) {
  const [flakyPage, setFlakyPage] = useState(1)
  const [flakySortKey, setFlakySortKey] = useState<string | undefined>(undefined)
  const [flakySortOrder, setFlakySortOrder] = useState<'ascend' | 'descend' | undefined>(undefined)
  const { data: flakyData, isLoading: flakyLoading, isFetching: flakyFetching } = useFlakyCases({
    sort: flakySortKey && flakySortOrder ? flakySortKey : undefined,
    order: flakySortOrder ? (flakySortOrder === 'ascend' ? 'asc' : 'desc') : undefined,
    page: flakyPage,
    per_page: 20,
  }, active)

  const flakyColumns = useMemo(
    () =>
      FLAKY_COLUMNS.map(col =>
        col.sorter
          ? { ...col, sortOrder: flakySortKey === col.key ? flakySortOrder ?? null : null }
          : col,
      ),
    [flakySortKey, flakySortOrder],
  )

  const handleFlakyTableChange = useCallback<NonNullable<TableProps<FlakyCaseDetail>['onChange']>>((pag, _filters, sorter, extra) => {
    if (extra.action === 'sort') {
      const singleSorter = Array.isArray(sorter) ? sorter[0] : sorter
      const nextKey = singleSorter?.order ? String(singleSorter.columnKey ?? singleSorter.field ?? '') : undefined
      const nextOrder = singleSorter?.order ?? undefined
      setFlakySortKey(nextKey)
      setFlakySortOrder(nextOrder)
      setFlakyPage(1)
    } else if (extra.action === 'paginate' && pag.current) {
      setFlakyPage(pag.current)
    }
  }, [])

  return (
    <section className="ws-section-card ws-section-card--flush" aria-busy={flakyFetching}>
      {flakyFetching && !flakyLoading && <RefreshProgress label="正在刷新 Flaky 用例" />}
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <h3 className="ws-section-title">Flaky 用例</h3>
        </div>
        {flakyData?.total != null && (
          <div className="ws-section-actions">
            <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
              共 {flakyData.total} 条
            </Tag>
          </div>
        )}
      </div>
      <div className="ws-section-body">
        {flakyLoading && !flakyData ? (
          <LoadingState layout="section" label="正在加载 Flaky 用例" />
        ) : (
          <div className={flakyFetching ? 'ws-table-scroll ws-stale' : 'ws-table-scroll'} role="region" tabIndex={0} aria-label="Flaky 用例列表">
            <Table
              dataSource={flakyData?.items || []}
              rowKey={(r: FlakyCaseDetail) => r.test_name}
              columns={flakyColumns}
              onChange={handleFlakyTableChange}
              pagination={{
                current: flakyPage,
                total: flakyData?.total || 0,
                pageSize: 20,
                showTotal: (total) => `共 ${total} 条`,
              }}
              scroll={{ x: 1146 }}
            />
          </div>
        )}
      </div>
    </section>
  )
})

const FailuresTab = memo(function FailuresTab({ active }: TabActiveProps) {
  const { data: breakdown, isLoading: breakdownLoading, isFetching: breakdownFetching } = useFailureBreakdown({ days: 30 }, active)
  const { data: owners, isLoading: ownersLoading, isFetching: ownersFetching } = useOwnerMatrix(active)
  const { data: modules, isLoading: modulesLoading, isFetching: modulesFetching } = useModuleHealth(active)

  return (
    <div className="ws-stack">
      <div className="ws-stack ws-stack--sm">
        <div className="ws-section-header ws-section-header--plain">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">失败分类概览</h3>
            <p className="ws-section-subtitle">近 30 天测试失败归因分布与噪音评估</p>
          </div>
        </div>
        {breakdownLoading && !breakdown ? (
          <section className="ws-section-card">
            <LoadingState layout="section" label="正在加载失败分类" />
          </section>
        ) : breakdown ? (
          <div className="ws-kpi-band ws-kpi-band--cols-4 test-failures-kpi-band" aria-busy={breakdownFetching}>
            {breakdownFetching && <RefreshProgress label="正在刷新失败分类" />}
            <div className={`ws-kpi-item ${breakdown.product_bug > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--quiet'}`}>
              <span className="ws-kpi-label">开发代码Bug</span>
              <span className="ws-kpi-value">
                {breakdown.product_bug}
                <span className="test-kpi-suffix"> ({Math.round(breakdown.product_bug_ratio * 100)}%)</span>
              </span>
            </div>
            <div className={`ws-kpi-item ${breakdown.infrastructure > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'}`}>
              <span className="ws-kpi-label">基础设施</span>
              <span className="ws-kpi-value">
                {breakdown.infrastructure}
                <span className="test-kpi-suffix"> ({Math.round(breakdown.infrastructure_ratio * 100)}%)</span>
              </span>
            </div>
            <div className="ws-kpi-item ws-kpi-item--quiet">
              <span className="ws-kpi-label">测试Bug</span>
              <span className="ws-kpi-value">{breakdown.test_bug}</span>
            </div>
            <div className={`ws-kpi-item ${breakdown.noise_ratio > 0.5 ? 'ws-kpi-item--danger' : 'ws-kpi-item--quiet'}`}>
              <span className="ws-kpi-label">噪音率</span>
              <span className="ws-kpi-value">
                {Math.round(breakdown.noise_ratio * 100)}
                <span className="test-kpi-suffix">%</span>
              </span>
            </div>
          </div>
        ) : (
          <section className="ws-section-card">
            <div className="ws-section-body">
              <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
            </div>
          </section>
        )}
      </div>

      <div className="ws-bento-2col ws-bento-align-start">
        <section className="ws-section-card ws-section-card--flush" aria-busy={ownersFetching}>
          {ownersFetching && !ownersLoading && <RefreshProgress label="正在刷新责任矩阵" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">责任矩阵</h3>
              <p className="ws-section-subtitle">按负责人汇总负责模块、7 天通过率与待修复项</p>
            </div>
            {owners?.length ? (
              <div className="ws-section-actions">
                <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                  {owners.length} 位负责人
                </Tag>
              </div>
            ) : null}
          </div>
          <div className="ws-section-body">
            {ownersLoading && !owners ? (
              <LoadingState layout="section" label="正在加载责任矩阵" />
            ) : (
              <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="责任矩阵表格">
                <Table
                  dataSource={owners || []}
                  rowKey={(r: OwnerMatrixItem) => r.owner || 'unassigned'}
                  columns={OWNER_COLUMNS}
                  pagination={false}
                  scroll={{ x: 660 }}
                />
              </div>
            )}
          </div>
        </section>

        <section className="ws-section-card ws-section-card--flush" aria-busy={modulesFetching}>
          {modulesFetching && !modulesLoading && <RefreshProgress label="正在刷新模块健康度" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">模块健康度</h3>
              <p className="ws-section-subtitle">按业务模块评估通过率、健康分与 Flaky 积压</p>
            </div>
            {modules?.length ? (
              <div className="ws-section-actions">
                <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                  {modules.length} 个模块
                </Tag>
              </div>
            ) : null}
          </div>
          <div className="ws-section-body">
            {modulesLoading && !modules ? (
              <LoadingState layout="section" label="正在加载模块健康度" />
            ) : (
              <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="模块健康度表格">
                <Table
                  dataSource={modules || []}
                  rowKey={(r: ModuleHealthItem) => r.module_name}
                  columns={MODULE_COLUMNS}
                  pagination={false}
                  scroll={{ x: 690 }}
                />
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
})

function TestObservabilityDashboard() {
  const { message, modal } = App.useApp()
  const canSync = usePermissions()('test.sync')

  const [activeTab, setActiveTab] = useState('overview')
  const [renderedTab, setRenderedTab] = useState('overview')
  const [visitedTabs, setVisitedTabs] = useState<string[]>(['overview'])
  const [, startTransition] = useTransition()
  const syncMutation = useTriggerSync()
  const coverageSyncMutation = useTriggerCoverageSync()

  const handleTabChange = useCallback((nextKey: string) => {
    setActiveTab(nextKey)
    startTransition(() => {
      setVisitedTabs(prev => (prev.includes(nextKey) ? prev : [...prev, nextKey]))
      setRenderedTab(nextKey)
    })
  }, [])

  const handleSync = () => {
    if (!canSync) return
    modal.confirm({
      title: '同步测试数据',
      content: '确定要从 CI 结果解析最近 7 天的测试数据吗？',
      okText: '确认',
      cancelText: '取消',
      onOk: () => {
        syncMutation.mutate({ days_back: 7, force: false }, {
          onSuccess: (data) => {
            if (data?.error) {
              message.error(data.error)
              return
            }
            message.success(data?.message || '同步完成')
          },
          onError: (err) => message.error(responseErrorText(err) || '同步失败'),
        })
      },
    })
  }

  return (
    <div className="stripe-test-board-page ws-container-scope ws-stack">
      {/* Decouple tab indicator updates from heavy panel mounts so the glass ink-bar glides immediately. */}
      <Tabs
        className="workspace-tabs test-board-tabs"
        activeKey={activeTab}
        onChange={handleTabChange}
        items={TAB_ITEMS}
        tabBarExtraContent={(
          <Space wrap>
            <Tooltip title={!canSync ? '需要测试同步权限' : undefined}>
              <span>
                <Button
                  icon={<SyncOutlined />}
                  loading={syncMutation.isPending}
                  disabled={!canSync}
                  onClick={handleSync}
                >
                  同步测试数据
                </Button>
              </span>
            </Tooltip>
            <Tooltip title={!canSync ? '需要测试同步权限' : undefined}>
              <span>
                <Button
                  icon={<PercentageOutlined />}
                  loading={coverageSyncMutation.isPending}
                  disabled={!canSync}
                  onClick={() => {
                    if (!canSync) return
                    coverageSyncMutation.mutate('all', {
                      onSuccess: (result) => {
                        if (result?.error) {
                          message.error(result.error)
                          return
                        }
                        message.success(result?.message || '覆盖率同步已提交')
                      },
                      onError: (err) => message.error(responseErrorText(err) || '覆盖率同步提交失败'),
                    })
                  }}
                >
                  同步 UT 覆盖率
                </Button>
              </span>
            </Tooltip>
          </Space>
        )}
      />

      <div className="test-board-panels">
        {visitedTabs.includes('overview') && (
          <div
            role="tabpanel"
            className={renderedTab === 'overview' ? 'test-board-pane is-active' : 'test-board-pane'}
            hidden={renderedTab !== 'overview'}
          >
            <OverviewTab active={renderedTab === 'overview'} />
          </div>
        )}
        {visitedTabs.includes('cases') && (
          <div
            role="tabpanel"
            className={renderedTab === 'cases' ? 'test-board-pane is-active' : 'test-board-pane'}
            hidden={renderedTab !== 'cases'}
          >
            <CasesTab active={renderedTab === 'cases'} />
          </div>
        )}
        {visitedTabs.includes('flaky') && (
          <div
            role="tabpanel"
            className={renderedTab === 'flaky' ? 'test-board-pane is-active' : 'test-board-pane'}
            hidden={renderedTab !== 'flaky'}
          >
            <FlakyTab active={renderedTab === 'flaky'} />
          </div>
        )}
        {visitedTabs.includes('failures') && (
          <div
            role="tabpanel"
            className={renderedTab === 'failures' ? 'test-board-pane is-active' : 'test-board-pane'}
            hidden={renderedTab !== 'failures'}
          >
            <FailuresTab active={renderedTab === 'failures'} />
          </div>
        )}
        {visitedTabs.includes('case-matrix') && (
          <div
            role="tabpanel"
            className={renderedTab === 'case-matrix' ? 'test-board-pane is-active' : 'test-board-pane'}
            hidden={renderedTab !== 'case-matrix'}
          >
            <MemoTestCaseFeatureMatrixTab />
          </div>
        )}
        {visitedTabs.includes('ut-coverage') && (
          <div
            role="tabpanel"
            className={renderedTab === 'ut-coverage' ? 'test-board-pane is-active' : 'test-board-pane'}
            hidden={renderedTab !== 'ut-coverage'}
          >
            <MemoUTCoverageTab active={renderedTab === 'ut-coverage'} />
          </div>
        )}
        {visitedTabs.includes('e2e-coverage') && (
          <div
            role="tabpanel"
            className={renderedTab === 'e2e-coverage' ? 'test-board-pane is-active' : 'test-board-pane'}
            hidden={renderedTab !== 'e2e-coverage'}
          >
            <MemoE2ECoverageTab active={renderedTab === 'e2e-coverage'} />
          </div>
        )}
        {visitedTabs.includes('nightly_gantt') && (
          <div
            role="tabpanel"
            className={renderedTab === 'nightly_gantt' ? 'test-board-pane is-active' : 'test-board-pane'}
            hidden={renderedTab !== 'nightly_gantt'}
          >
            <MemoNightlyGanttTab />
          </div>
        )}
      </div>
    </div>
  )
}

export default TestObservabilityDashboard
