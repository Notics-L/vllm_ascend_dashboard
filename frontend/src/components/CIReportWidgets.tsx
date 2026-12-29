import { useMemo, useState, type ReactNode } from 'react'
import {
  Badge,
  Button,
  Col,
  Empty,
  Row,
  Segmented,
  Tooltip,
  Typography,
} from 'antd'
import {
  ArrowLeftOutlined,
  QuestionCircleOutlined,
  RightOutlined,
} from '@ant-design/icons'
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { EChartsOption } from 'echarts'
import type { CIResult, ComprehensiveReport } from '../services/ci'
import { useChartPalette, type ChartPalette } from '../utils/chartPalette'
import { EChartBox } from './charts/EChartBox'
import { SegmentedRatioBar } from './charts/primitives'
import CIBuildDurationChart from './CIBuildDurationChart'
import {
  formatDuration,
  truncateText,
  type DimTab,
  type DistTab,
  type TrendMode,
} from './ciReportHelpers'

const { Text } = Typography

function getCategoryColor(category: string, p: ChartPalette): string {
  const map: Record<string, string> = {
    代码问题: p.danger,
    环境问题: p.warning,
    版本配套问题: p.merged,
    用例问题: p.series[1],
    workflow执行问题: p.brand,
    超时问题: p.info,
    基础设施问题: p.info,
    未能分类: p.neutral,
    未分类: p.neutral,
  }
  return map[category] || p.neutral
}

interface CustomTooltipProps {
  active?: boolean
  payload?: Array<{
    name?: string
    value?: number
    color?: string
    dataKey?: string
    payload?: Record<string, unknown>
  }>
  label?: string
  unit?: string
}

export function ReportTooltip({ active, payload, label, unit = '' }: CustomTooltipProps) {
  if (!active || !payload?.length) return null
  return (
    <div className="ci-report-tooltip">
      <div className="ci-report-tooltip-title">{label}</div>
      {payload.map((item) => {
        const suffix = unit || (item.dataKey === 'success_rate' || item.dataKey === 'case_pass_rate' ? '%' : '')
        return (
          <div key={item.dataKey || item.name} className="ci-report-tooltip-row">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="ci-report-funnel-dot" style={{ background: item.color || 'var(--brand-600)' }} />
              {item.name}
            </span>
            <strong>{item.value ?? 0}{suffix}</strong>
          </div>
        )
      })}
    </div>
  )
}

export function NonCiCategoryTrendTooltip({
  active,
  payload,
  label,
  categories,
}: CustomTooltipProps & { categories: string[] }) {
  const p = useChartPalette()
  if (!active || !payload?.length) return null
  const raw = payload[0]?.payload as {
    failure_non_ci?: number
    non_ci_category_counts?: Record<string, number>
  } | undefined
  if (!raw) return null
  const total = raw.failure_non_ci ?? 0
  const counts = raw.non_ci_category_counts ?? {}
  const catRows = categories
    .map((cat) => ({ cat, value: counts[cat] ?? 0 }))
    .filter((item) => item.value > 0)
  return (
    <div className="ci-report-tooltip">
      <div className="ci-report-tooltip-title">{label} · 非 CI 问题</div>
      <div className="ci-report-tooltip-row">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span className="ci-report-funnel-dot" style={{ background: p.brand }} />
          非 CI 合计
        </span>
        <strong>{total} 条</strong>
      </div>
      {catRows.length > 0 && (
        <div style={{ borderTop: '1px solid var(--hairline, var(--border-subtle))', paddingTop: 5, marginTop: 4 }}>
          {catRows.map(({ cat, value }) => (
            <div key={cat} className="ci-report-tooltip-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span className="ci-report-funnel-dot" style={{ background: getCategoryColor(cat, p) }} />
                {cat}
              </span>
              <strong>{value} 条</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function CaseRankTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload?.length) return null
  const raw = payload[0]?.payload as {
    fullName?: string
    count?: number
    category?: string
    hardware?: string
    model_fo?: string
  } | undefined
  if (!raw) return null
  return (
    <div className="ci-report-tooltip">
      <div className="ci-report-tooltip-title">{raw.fullName}</div>
      <div className="ci-report-tooltip-row"><span>失败次数</span><strong>{raw.count} 次</strong></div>
      <div className="ci-report-tooltip-row"><span>主要分类</span><strong>{raw.category}</strong></div>
      <div className="ci-report-tooltip-row"><span>覆盖机型</span><span>{raw.hardware}</span></div>
      <div className="ci-report-tooltip-row"><span>模型 FO</span><span>{raw.model_fo}</span></div>
    </div>
  )
}

export function CIReportKpiRow({
  summary,
  caseStats,
}: {
  summary: ComprehensiveReport['summary'] | undefined
  caseStats: ComprehensiveReport['case_stats'] | undefined
}) {
  const p = useChartPalette()
  const wfTotal = summary?.total_runs ?? 0
  const wfPassed = summary?.passed_runs ?? 0
  const wfFailed = summary?.failed_runs ?? 0
  const wfRunning = summary?.running_runs ?? 0
  const wfOther = (summary?.skipped_runs ?? 0) + (summary?.other_runs ?? 0)
  const wfSuccessRate = summary?.success_rate ?? 0

  const caseExecuted = caseStats?.executed ?? ((caseStats?.passed ?? 0) + (caseStats?.failed ?? 0))
  const casePassed = caseStats?.passed ?? 0
  const caseFailed = caseStats?.failed ?? 0
  const casePassRate = caseStats?.pass_rate ?? 0
  const trackedRunsCount = caseStats?.tracked_runs ?? 0

  const evalSummary = summary?.evaluation_summary
  const evalCounted = evalSummary?.counted ?? 0
  const evalAccurate = evalSummary?.accurate ?? 0
  const evalInaccurate = evalSummary?.inaccurate ?? 0
  const evalUnlocated = evalSummary?.unlocated ?? 0
  const evalPending = evalSummary?.pending ?? 0
  const evalAccuracyRate = evalSummary?.accuracy_rate ?? null

  return (
    <div className="ws-kpi-band ws-kpi-band--cols-3" aria-label="CI 综合报告核心指标">
      <div className="ws-kpi-item" style={{ justifyContent: 'space-between', gap: 10, padding: '16px 20px' }}>
        <div className="ci-report-kpi-head">
          <span>Workflow 成功率</span>
          <small>共 {wfTotal.toLocaleString('zh-CN')} 次运行</small>
        </div>
        <div className="ci-report-kpi-main">
          <div
            className="ci-report-kpi-value"
            style={{ color: wfTotal === 0 ? 'var(--text-tertiary)' : wfSuccessRate >= 85 ? 'var(--status-success)' : wfSuccessRate >= 65 ? 'var(--status-warning)' : 'var(--status-danger)' }}
          >
            {wfTotal > 0 ? `${wfSuccessRate}%` : '—'}
          </div>
          <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            均耗 {formatDuration(summary?.avg_duration_seconds)}
          </Text>
        </div>
        <SegmentedRatioBar
          height={8}
          minSlicePx={4}
          inlineLabelMinPct={101}
          ariaLabel={`Workflow 运行状态分布：成功 ${wfPassed}，失败 ${wfFailed}，运行中 ${wfRunning}`}
          segments={[
            { key: 'passed', label: '成功', value: wfPassed, color: p.success, tone: 'success' },
            { key: 'failed', label: '失败', value: wfFailed, color: p.danger, tone: 'danger' },
            { key: 'running', label: '运行中', value: wfRunning, color: p.warning, tone: 'warning' },
            { key: 'other', label: '跳过/其他', value: wfOther, color: p.neutral, tone: 'neutral' },
          ]}
        />
        <div className="ci-report-kpi-footer">
          <Badge color="var(--status-success)" text={`成功 ${wfPassed}`} />
          <Badge color="var(--status-danger)" text={`失败 ${wfFailed}`} />
          {wfRunning > 0 && <Badge color="var(--status-warning)" text={`运行中 ${wfRunning}`} />}
          <span style={{ marginLeft: 'auto' }}>P90 {formatDuration(summary?.p90_duration_seconds)}</span>
        </div>
      </div>

      <div className="ws-kpi-item" style={{ justifyContent: 'space-between', gap: 10, padding: '16px 20px' }}>
        <div className="ci-report-kpi-head">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            用例执行通过率
            <Tooltip title="仅统计开启失败跟踪的流水线中成功与失败的用例，跳过的用例以及仅收集不跟踪的流水线（如镜像构建）不参与统计">
              <QuestionCircleOutlined style={{ color: 'var(--text-tertiary)', fontSize: 12 }} />
            </Tooltip>
          </span>
          <small>共 {caseExecuted.toLocaleString('zh-CN')} 例</small>
        </div>
        <div className="ci-report-kpi-main">
          <div
            className="ci-report-kpi-value"
            style={{ color: caseExecuted === 0 ? 'var(--text-tertiary)' : casePassRate >= 90 ? 'var(--status-success)' : casePassRate >= 75 ? 'var(--status-warning)' : 'var(--status-danger)' }}
          >
            {caseExecuted > 0 ? `${casePassRate}%` : '—'}
          </div>
          {trackedRunsCount > 0 && (
            <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              跟踪流水线 {trackedRunsCount} 次
            </Text>
          )}
        </div>
        <SegmentedRatioBar
          height={8}
          minSlicePx={4}
          inlineLabelMinPct={101}
          ariaLabel={`用例执行分布：成功 ${casePassed}，失败 ${caseFailed}`}
          segments={[
            { key: 'passed', label: '成功', value: casePassed, color: p.success, tone: 'success' },
            { key: 'failed', label: '失败', value: caseFailed, color: p.danger, tone: 'danger' },
          ]}
        />
        <div className="ci-report-kpi-footer">
          <Badge color="var(--status-success)" text={`成功 ${casePassed}`} />
          <Badge color="var(--status-danger)" text={`失败 ${caseFailed}`} />
        </div>
      </div>

      <div className="ws-kpi-item" style={{ justifyContent: 'space-between', gap: 10, padding: '16px 20px' }}>
        <div className="ci-report-kpi-head">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            Agent 分析准确率
            <Tooltip title="口径来自「Agent 评价」：代码问题需分类与具体 PR 均准确才计正确；未能分类、未定位到 PR 或分析失败自动计为失败">
              <QuestionCircleOutlined style={{ color: 'var(--text-tertiary)', fontSize: 12 }} />
            </Tooltip>
          </span>
          <small>
            {evalCounted > 0 ? `准确 ${evalAccurate} / ${evalCounted}` : '暂无评价'}
          </small>
        </div>
        <div className="ci-report-kpi-main">
          <div
            className="ci-report-kpi-value"
            style={{
              color: evalAccuracyRate === null
                ? 'var(--text-tertiary)'
                : evalAccuracyRate >= 80
                  ? 'var(--status-success)'
                  : evalAccuracyRate >= 60
                    ? 'var(--brand-text, var(--brand-700))'
                    : 'var(--status-warning)',
            }}
          >
            {evalAccuracyRate !== null ? `${evalAccuracyRate}%` : '—'}
          </div>
          {evalPending > 0 && (
            <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              待评价 {evalPending} 条
            </Text>
          )}
        </div>
        <SegmentedRatioBar
          height={8}
          minSlicePx={4}
          inlineLabelMinPct={101}
          ariaLabel={`Agent 分析评价分布：准确 ${evalAccurate}，不准确 ${evalInaccurate}，未定位 ${evalUnlocated}`}
          segments={[
            { key: 'accurate', label: '准确', value: evalAccurate, color: p.success, tone: 'success' },
            { key: 'inaccurate', label: '不准确', value: evalInaccurate, color: p.danger, tone: 'danger' },
            { key: 'unlocated', label: '未定位', value: evalUnlocated, color: p.warning, tone: 'warning' },
          ]}
        />
        <div className="ci-report-kpi-footer">
          <Badge color="var(--status-success)" text={`准确 ${evalAccurate}`} />
          <Badge color="var(--status-danger)" text={`不准确 ${evalInaccurate}`} />
          <Badge color="var(--status-warning)" text={`未定位 ${evalUnlocated}`} />
        </div>
      </div>
    </div>
  )
}

export function CIReportTrendCard({
  canViewWorkflows = false,
  trendMode,
  setTrendMode,
  nonCiDrill,
  setNonCiDrill,
  focusedNonCiCat,
  setFocusedNonCiCat,
  activeNonCiCategories,
  trendData,
  durationRuns = [],
  durationLoading = false,
  durationToolbarExtra,
  durationToolbarRightExtra,
}: {
  canViewWorkflows?: boolean
  trendMode: TrendMode
  setTrendMode: (mode: TrendMode) => void
  nonCiDrill: boolean
  setNonCiDrill: (v: boolean) => void
  focusedNonCiCat: string | null
  setFocusedNonCiCat: React.Dispatch<React.SetStateAction<string | null>>
  activeNonCiCategories: string[]
  trendData: Array<Record<string, unknown>>
  durationRuns?: CIResult[]
  durationLoading?: boolean
  durationToolbarExtra?: ReactNode
  durationToolbarRightExtra?: ReactNode
}) {
  const p = useChartPalette()
  return (
    <section className="ws-section-card">
      <header className="ws-section-header">
        <h3 className="ws-section-title">每日质量与失败趋势</h3>
        <div className="ws-section-actions">
          <Segmented
            size="small"
            value={trendMode}
            onChange={(v) => {
              const next = v as TrendMode
              setTrendMode(next)
              if (next !== 'failures') {
                setNonCiDrill(false)
                setFocusedNonCiCat(null)
              }
            }}
            options={[
              ...(canViewWorkflows ? [{ label: 'Workflow 运行情况', value: 'duration' }] : []),
              { label: '失败与 CI 归因', value: 'failures' },
              { label: '通过率走势', value: 'pass_rate' },
            ]}
          />
        </div>
      </header>
      <div className="ws-section-body" style={{ display: 'flex', flexDirection: 'column' }}>
      {canViewWorkflows && trendMode === 'duration' ? (
        <CIBuildDurationChart
          runs={durationRuns}
          loading={durationLoading}
          embedded
          toolbarExtra={durationToolbarExtra}
          toolbarRightExtra={durationToolbarRightExtra}
          modeStorageKey="ci-report-duration-view-mode"
        />
      ) : trendData.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" style={{ padding: '48px 0', margin: 0 }} />
      ) : trendMode === 'failures' && nonCiDrill ? (
        <div>
          <div className="ci-report-trend-drill-bar">
            <div className="ci-report-trend-drill-left">
              <Button
                size="small"
                type="link"
                icon={<ArrowLeftOutlined />}
                style={{ padding: 0, height: 'auto', fontSize: 12.5 }}
                onClick={() => {
                  setNonCiDrill(false)
                  setFocusedNonCiCat(null)
                }}
              >
                返回失败与 CI 归因
              </Button>
              <span style={{ color: 'var(--border-strong)' }}>|</span>
              <span>非 CI 问题 · 具体分类走势</span>
            </div>
            {activeNonCiCategories.length > 1 && (
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                点击下方分类可单独聚焦
              </Text>
            )}
          </div>
          {activeNonCiCategories.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前时间窗暂无非 CI 问题分类数据" style={{ padding: '48px 0', margin: 0 }} />
          ) : (
            <>
              <div style={{ height: 222 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={trendData} margin={{ top: 10, right: 20, left: -12, bottom: 2 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={p.grid} vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={{ stroke: p.axis }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={false} />
                    <RechartsTooltip cursor={{ fill: p.brandSoft }} content={<NonCiCategoryTrendTooltip categories={activeNonCiCategories} />} />
                    {activeNonCiCategories.map((cat, idx) => {
                      const color = getCategoryColor(cat, p)
                      const dimmed = focusedNonCiCat !== null && focusedNonCiCat !== cat
                      const isTopBar = idx === activeNonCiCategories.length - 1
                      return (
                        <Bar
                          key={cat}
                          dataKey={`nonci_${cat}`}
                          name={cat}
                          stackId="nonci_attr"
                          fill={color}
                          fillOpacity={dimmed ? 0.18 : 0.9}
                          stroke={p.surface}
                          strokeWidth={1}
                          radius={isTopBar ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                          maxBarSize={28}
                          isAnimationActive={false}
                        />
                      )
                    })}
                    <Line
                      type="monotone"
                      dataKey="failure_non_ci"
                      name="非 CI 合计"
                      stroke={p.textSecondary}
                      strokeWidth={1.8}
                      strokeDasharray="4 3"
                      dot={{ r: 2.5, fill: p.textSecondary, stroke: p.surface, strokeWidth: 1 }}
                      activeDot={{ r: 4.5 }}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <div className="ci-report-trend-legend">
                {activeNonCiCategories.map((cat) => {
                  const color = getCategoryColor(cat, p)
                  const muted = focusedNonCiCat !== null && focusedNonCiCat !== cat
                  return (
                    <span
                      key={cat}
                      role="button"
                      tabIndex={0}
                      className={`ci-report-trend-legend-item is-toggleable${muted ? ' is-muted' : ''}`}
                      style={{ color }}
                      onClick={() => setFocusedNonCiCat((prev) => (prev === cat ? null : cat))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setFocusedNonCiCat((prev) => (prev === cat ? null : cat))
                        }
                      }}
                    >
                      <span className="ci-report-dim-legend-dot" style={{ background: color }} />
                      {cat}
                    </span>
                  )
                })}
              </div>
            </>
          )}
        </div>
      ) : trendMode === 'failures' ? (
        <div>
          <div style={{ height: 244 }}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={trendData} margin={{ top: 10, right: 20, left: -12, bottom: 2 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={p.grid} vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={{ stroke: p.axis }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={false} />
                <RechartsTooltip cursor={{ fill: p.brandSoft }} content={<ReportTooltip unit=" 条" />} />
                <Bar
                  dataKey="failure_non_ci"
                  name="非 CI 问题"
                  stackId="failure_attr"
                  fill={p.brand}
                  fillOpacity={0.88}
                  stroke={p.surface}
                  strokeWidth={1}
                  maxBarSize={28}
                  style={{ cursor: 'pointer' }}
                  isAnimationActive={false}
                  onClick={() => {
                    setNonCiDrill(true)
                    setFocusedNonCiCat(null)
                  }}
                />
                <Bar
                  dataKey="failure_ci_issue"
                  name="CI 问题"
                  stackId="failure_attr"
                  fill={p.warning}
                  fillOpacity={0.88}
                  stroke={p.surface}
                  strokeWidth={1}
                  maxBarSize={28}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="failure_unset"
                  name="待判定"
                  stackId="failure_attr"
                  fill={p.neutral}
                  fillOpacity={0.78}
                  stroke={p.surface}
                  strokeWidth={1}
                  radius={[3, 3, 0, 0]}
                  maxBarSize={28}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="failure_total"
                  name="失败总数"
                  stroke={p.danger}
                  strokeWidth={2.2}
                  dot={{ r: 2.5, fill: p.danger, stroke: p.surface, strokeWidth: 1.2 }}
                  activeDot={{ r: 5, fill: p.danger, stroke: p.surface, strokeWidth: 1.5 }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="ci-report-trend-legend">
            <span className="ci-report-trend-legend-item" style={{ color: p.danger }}>
              <span className="ci-report-dim-legend-dot" style={{ background: p.danger }} />
              失败总数
            </span>
            <Tooltip title="点击查看非 CI 问题的具体分类走势">
              <span
                role="button"
                tabIndex={0}
                className="ci-report-trend-legend-item is-clickable"
                style={{ color: p.brand }}
                onClick={() => {
                  setNonCiDrill(true)
                  setFocusedNonCiCat(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setNonCiDrill(true)
                    setFocusedNonCiCat(null)
                  }
                }}
              >
                <span className="ci-report-dim-legend-dot" style={{ background: p.brand }} />
                非 CI 问题
                <RightOutlined style={{ fontSize: 10, marginLeft: -1 }} />
              </span>
            </Tooltip>
            <span className="ci-report-trend-legend-item" style={{ color: p.warning }}>
              <span className="ci-report-dim-legend-dot" style={{ background: p.warning }} />
              CI 问题
            </span>
            <span className="ci-report-trend-legend-item" style={{ color: p.neutral }}>
              <span className="ci-report-dim-legend-dot" style={{ background: p.neutral }} />
              待判定
            </span>
          </div>
        </div>
      ) : (
        <div style={{ height: 276 }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={trendData} margin={{ top: 10, right: 20, left: -10, bottom: 2 }}>
              <defs>
                <linearGradient id="ciGradCaseRate" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={p.success} stopOpacity={p.isDark ? 0.24 : 0.16} />
                  <stop offset="95%" stopColor={p.success} stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke={p.grid} vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={{ stroke: p.axis }} />
              <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={false} />
              <RechartsTooltip content={<ReportTooltip unit="%" />} />
              <Legend iconType="circle" wrapperStyle={{ fontSize: 12, paddingTop: 8, color: p.textSecondary }} />
              <Area type="monotone" dataKey="case_pass_rate" name="用例通过率" stroke={p.success} strokeWidth={2.2} fill="url(#ciGradCaseRate)" activeDot={{ r: 5 }} isAnimationActive={false} />
              <Line type="monotone" dataKey="success_rate" name="Workflow 成功率" stroke={p.brand} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
      </div>
    </section>
  )
}

export function CIReportBreakdownRow({
  distTab,
  setDistTab,
  dimTab,
  setDimTab,
  totalFailed,
  categoryEntries,
  ciNo,
  ciYes,
  ciUnset,
  activeDimData,
  caseRankData,
}: {
  distTab: DistTab
  setDistTab: (tab: DistTab) => void
  dimTab: DimTab
  setDimTab: (tab: DimTab) => void
  totalFailed: number
  categoryEntries: Array<[string, number]>
  ciNo: number
  ciYes: number
  ciUnset: number
  activeDimData: Array<{ name: string; non_ci: number; ci_issue: number; unset: number; total: number }>
  caseRankData: Array<{
    name: string
    fullName: string
    count: number
    category: string
    hardware: string
    model_fo: string
    color: string
  }>
}) {
  const p = useChartPalette()
  const [hoveredDistKey, setHoveredDistKey] = useState<string | null>(null)
  const dimBarSize = activeDimData.length <= 3 ? 22 : activeDimData.length <= 5 ? 20 : 18
  const dimYAxisPadding = activeDimData.length <= 2 ? 42 : activeDimData.length === 3 ? 26 : 8
  const caseBarSize = caseRankData.length <= 4 ? 20 : caseRankData.length <= 7 ? 17 : 15
  const caseYAxisPadding = caseRankData.length <= 3 ? 32 : caseRankData.length <= 6 ? 14 : 4

  const distItems = useMemo(() => {
    const raw: Array<{ name: string; value: number; color: string }> = (
      distTab === 'category'
        ? categoryEntries
          .filter(([, value]) => value > 0)
          .map(([name, value]) => ({
            name,
            value,
            color: getCategoryColor(name, p),
          }))
        : [
          { name: '非 CI 问题', value: ciNo, color: p.brand },
          { name: 'CI 问题', value: ciYes, color: p.warning },
          { name: '待判定', value: ciUnset, color: p.neutral },
        ].filter((item) => item.value > 0)
    ).sort((a, b) => b.value - a.value)

    if (raw.length <= 6) return raw
    return [
      ...raw.slice(0, 5),
      {
        name: '其他',
        value: raw.slice(5).reduce((sum, item) => sum + item.value, 0),
        color: p.neutral,
      },
    ]
  }, [distTab, categoryEntries, ciNo, ciYes, ciUnset, p])

  const distSum = distItems.reduce((sum, item) => sum + item.value, 0)
  const distDenom = totalFailed > 0 ? totalFailed : distSum
  const topDist = distItems[0]

  const distDonutOption = useMemo<EChartsOption>(() => {
    const activeItem = hoveredDistKey ? distItems.find((item) => item.name === hoveredDistKey) : undefined
    const activePct = activeItem && distDenom > 0 ? Math.round((activeItem.value / distDenom) * 100) : null
    return {
      animation: false,
      title: {
        left: 'center',
        top: 'center',
        text: activeItem && activePct !== null ? `${activePct}%` : distDenom.toLocaleString('zh-CN'),
        subtext: activeItem ? activeItem.name : '失败条数',
        itemGap: 4,
        textStyle: { color: p.text, fontSize: 22, fontWeight: 600 },
        subtextStyle: { color: p.textTertiary, fontSize: 12 },
      },
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: p.text, fontSize: 12 },
        formatter: (raw: unknown) => {
          const item = raw as { name?: string; value?: number; color?: string }
          const val = typeof item.value === 'number' ? item.value : 0
          const pct = distDenom > 0 ? Math.round((val / distDenom) * 100) : 0
          const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${item.color ?? p.neutral};margin-right:6px;"></span>`
          return `<div>${dot}<strong>${item.name ?? ''}</strong></div><div style="margin-top:2px;">${val.toLocaleString('zh-CN')} 次（占 ${pct}%）</div>`
        },
      },
      series: [{
        name: distTab === 'category' ? '问题分类分布' : 'CI 问题占比',
        type: 'pie',
        radius: ['62%', '84%'],
        center: ['50%', '50%'],
        padAngle: 2,
        avoidLabelOverlap: false,
        itemStyle: { borderRadius: 4, borderColor: p.surface, borderWidth: 2 },
        label: { show: false },
        labelLine: { show: false },
        emphasis: { scale: true, scaleSize: 4 },
        data: distItems.map((item) => ({
          name: item.name,
          value: item.value,
          itemStyle: {
            color: item.color,
            opacity: hoveredDistKey && hoveredDistKey !== item.name ? 0.25 : 1,
          },
        })),
      }],
    }
  }, [distItems, distDenom, distTab, hoveredDistKey, p])

  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} xl={9}>
        <section className="ws-section-card" style={{ height: '100%' }}>
          <header className="ws-section-header">
            <h3 className="ws-section-title">{distTab === 'category' ? '问题分类分布' : 'CI 问题占比'}</h3>
            <div className="ws-section-actions">
              <Segmented
                size="small"
                value={distTab}
                onChange={(v) => {
                  setHoveredDistKey(null)
                  setDistTab(v as DistTab)
                }}
                options={[
                  { label: '问题分类', value: 'category' },
                  { label: 'CI 占比', value: 'ci' },
                ]}
              />
            </div>
          </header>
          <div className="ws-section-body" style={{ display: 'flex', flexDirection: 'column' }}>
          {distItems.length === 0 ? (
            <div style={{ height: 344, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={distTab === 'category' ? '暂无分类数据' : '暂无失败归因数据'}
              />
            </div>
          ) : (
            <div style={{ minHeight: 344, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  共 <strong style={{ fontSize: 18, color: 'var(--text-primary)', fontWeight: 650 }}>{distDenom.toLocaleString('zh-CN')}</strong> 条失败
                </span>
                {topDist && (
                  <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {`首要：${topDist.name}（${distDenom ? Math.round((topDist.value / distDenom) * 100) : 0}%）`}
                  </span>
                )}
              </div>

              <EChartBox
                option={distDonutOption}
                height={186}
                ariaLabel={distTab === 'category' ? '问题分类占比环形图' : 'CI 问题归因占比环形图'}
              />

              <div className="ci-report-dist-list" style={{ flex: 1 }}>
                {distItems.map((item) => {
                  const pct = distDenom ? Math.round((item.value / distDenom) * 100) : 0
                  const isActive = hoveredDistKey === item.name
                  const isDimmed = hoveredDistKey !== null && !isActive
                  return (
                    <div
                      key={item.name}
                      tabIndex={0}
                      className={`ci-report-dist-row${isActive ? ' is-active' : ''}`}
                      style={{
                        opacity: isDimmed ? 0.35 : 1,
                        transition: 'opacity 140ms ease, background-color 140ms ease',
                      }}
                      onMouseEnter={() => setHoveredDistKey(item.name)}
                      onMouseLeave={() => setHoveredDistKey(null)}
                      onFocus={() => setHoveredDistKey(item.name)}
                      onBlur={() => setHoveredDistKey(null)}
                    >
                      <div className="ci-report-dist-meta">
                        <span className="ci-report-dist-name">
                          <span className="ci-report-funnel-dot" style={{ background: item.color }} />
                          <span>{item.name}</span>
                        </span>
                        <span className="ci-report-dist-count">
                          {item.value.toLocaleString('zh-CN')} 次 ({pct}%)
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
          </div>
        </section>
      </Col>

      <Col xs={24} lg={12} xl={7}>
        <section className="ws-section-card" style={{ height: '100%' }}>
          <header className="ws-section-header">
            <h3 className="ws-section-title">
              {dimTab === 'hardware' ? '覆盖机型分布' : dimTab === 'branch' ? '来源分支分布' : '模型 FO 分布'}
            </h3>
            <div className="ws-section-actions">
              <Segmented
                size="small"
                value={dimTab}
                onChange={(v) => setDimTab(v as DimTab)}
                options={[
                  { label: '机型', value: 'hardware' },
                  { label: '分支', value: 'branch' },
                  { label: '模型 FO', value: 'fo' },
                ]}
              />
            </div>
          </header>
          <div className="ws-section-body" style={{ display: 'flex', flexDirection: 'column' }}>
          {activeDimData.length === 0 ? (
            <div style={{ height: 344, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
            </div>
          ) : (
            <div className="ci-report-dim-chart-wrap" style={{ height: 344 }}>
              <div style={{ position: 'relative', flex: 1, width: '100%' }}>
                <div style={{ position: 'absolute', inset: 0 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={activeDimData}
                      layout="vertical"
                      margin={{ top: 6, right: 18, left: 2, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke={p.grid} horizontal={false} />
                      <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: p.textTertiary }} tickLine={false} axisLine={false} />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={dimTab === 'branch' ? 104 : 74}
                        padding={{ top: dimYAxisPadding, bottom: dimYAxisPadding }}
                        tick={{ fontSize: 12, fill: p.textSecondary }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <RechartsTooltip cursor={{ fill: p.brandSoft }} content={<ReportTooltip unit=" 条" />} />
                      <Bar dataKey="non_ci" stackId="dim" name="非 CI 问题" fill={p.brand} barSize={dimBarSize} />
                      <Bar dataKey="ci_issue" stackId="dim" name="CI 问题" fill={p.warning} barSize={dimBarSize} />
                      <Bar dataKey="unset" stackId="dim" name="待判定" fill={p.neutral} radius={[0, 4, 4, 0]} barSize={dimBarSize} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="ci-report-dim-legend">
                <span className="ci-report-dim-legend-item" style={{ color: p.brand }}>
                  <span className="ci-report-dim-legend-dot" style={{ background: p.brand }} />
                  非 CI 问题
                </span>
                <span className="ci-report-dim-legend-item" style={{ color: p.warning }}>
                  <span className="ci-report-dim-legend-dot" style={{ background: p.warning }} />
                  CI 问题
                </span>
                <span className="ci-report-dim-legend-item" style={{ color: p.neutral }}>
                  <span className="ci-report-dim-legend-dot" style={{ background: p.neutral }} />
                  待判定
                </span>
              </div>
            </div>
          )}
          </div>
        </section>
      </Col>

      <Col xs={24} lg={12} xl={8}>
        <section className="ws-section-card" style={{ height: '100%' }}>
          <header className="ws-section-header">
            <h3 className="ws-section-title">高频失败用例 Top 10</h3>
          </header>
          <div className="ws-section-body" style={{ display: 'flex', flexDirection: 'column' }}>
          {caseRankData.length === 0 ? (
            <div style={{ height: 344, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无失败用例" />
            </div>
          ) : (
            <div style={{ position: 'relative', height: 344, width: '100%' }}>
              <div style={{ position: 'absolute', inset: 0 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={caseRankData}
                    layout="vertical"
                    margin={{ top: 6, right: 16, left: 4, bottom: 2 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={p.grid} horizontal={false} />
                    <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: p.textTertiary }} tickLine={false} axisLine={false} />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={184}
                      padding={{ top: caseYAxisPadding, bottom: caseYAxisPadding }}
                      tick={{ fontSize: 11.5, fill: p.textSecondary }}
                      tickFormatter={(value: string) => truncateText(String(value), 20)}
                      tickLine={false}
                      axisLine={false}
                    />
                    <RechartsTooltip cursor={{ fill: p.brandSoft }} content={<CaseRankTooltip />} />
                    <Bar dataKey="count" radius={[0, 5, 5, 0]} barSize={caseBarSize}>
                      {caseRankData.map((item) => (
                        <Cell key={item.fullName} fill={getCategoryColor(item.category, p)} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
          </div>
        </section>
      </Col>
    </Row>
  )
}
