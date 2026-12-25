import type { ReactNode } from 'react'
import {
  Badge,
  Button,
  Card,
  Col,
  Empty,
  Progress,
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
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { CIResult, ComprehensiveReport } from '../services/ci'
import CIBuildDurationChart from './CIBuildDurationChart'
import {
  CATEGORY_COLORS,
  formatDuration,
  type DimTab,
  type DistTab,
  type TrendMode,
} from './ciReportHelpers'

const { Text } = Typography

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
              <span className="ci-report-funnel-dot" style={{ background: item.color || '#1677ff' }} />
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
          <span className="ci-report-funnel-dot" style={{ background: '#1677ff' }} />
          非 CI 合计
        </span>
        <strong>{total} 条</strong>
      </div>
      {catRows.length > 0 && (
        <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: 5, marginTop: 4 }}>
          {catRows.map(({ cat, value }) => (
            <div key={cat} className="ci-report-tooltip-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span className="ci-report-funnel-dot" style={{ background: CATEGORY_COLORS[cat] || '#64748b' }} />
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
  const wfTotal = summary?.total_runs ?? 0
  const wfPassed = summary?.passed_runs ?? 0
  const wfFailed = summary?.failed_runs ?? 0
  const wfRunning = summary?.running_runs ?? 0
  const wfSuccessRate = summary?.success_rate ?? 0
  const wfPassPct = wfTotal > 0 ? Math.round((wfPassed / wfTotal) * 100) : 0
  const wfFailPct = wfTotal > 0 ? Math.round((wfFailed / wfTotal) * 100) : 0
  const wfRunPct = wfTotal > 0 ? Math.max(0, 100 - wfPassPct - wfFailPct) : 0

  const caseExecuted = caseStats?.executed ?? ((caseStats?.passed ?? 0) + (caseStats?.failed ?? 0))
  const casePassed = caseStats?.passed ?? 0
  const caseFailed = caseStats?.failed ?? 0
  const casePassRate = caseStats?.pass_rate ?? 0
  const casePassPct = caseExecuted > 0 ? Math.round((casePassed / caseExecuted) * 100) : 0
  const caseFailPct = caseExecuted > 0 ? Math.max(0, 100 - casePassPct) : 0
  const trackedRunsCount = caseStats?.tracked_runs ?? 0

  const evalSummary = summary?.evaluation_summary
  const evalCounted = evalSummary?.counted ?? 0
  const evalAccurate = evalSummary?.accurate ?? 0
  const evalInaccurate = evalSummary?.inaccurate ?? 0
  const evalUnlocated = evalSummary?.unlocated ?? 0
  const evalPending = evalSummary?.pending ?? 0
  const evalAccuracyRate = evalSummary?.accuracy_rate ?? null
  const evalAccPct = evalCounted > 0 ? Math.round((evalAccurate / evalCounted) * 100) : 0
  const evalInaccPct = evalCounted > 0 ? Math.round((evalInaccurate / evalCounted) * 100) : 0
  const evalUnlocPct = evalCounted > 0 ? Math.max(0, 100 - evalAccPct - evalInaccPct) : 0

  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} md={8}>
        <Card className="ci-report-kpi-card" bordered={false}>
          <div className="ci-report-kpi-head">
            <span>Workflow 成功率</span>
            <small>共 {wfTotal.toLocaleString('zh-CN')} 次运行</small>
          </div>
          <div className="ci-report-kpi-main">
            <div
              className="ci-report-kpi-value"
              style={{ color: wfSuccessRate >= 85 ? '#10b981' : wfSuccessRate >= 65 ? '#f59e0b' : '#ef4444' }}
            >
              {wfTotal > 0 ? `${wfSuccessRate}%` : '—'}
            </div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              均耗 {formatDuration(summary?.avg_duration_seconds)}
            </Text>
          </div>
          <div className="ci-report-split-bar" title={`成功 ${wfPassed} / 失败 ${wfFailed} / 进行中 ${wfRunning}`}>
            {wfPassPct > 0 && <div style={{ width: `${wfPassPct}%`, background: '#10b981' }} />}
            {wfFailPct > 0 && <div style={{ width: `${wfFailPct}%`, background: '#ef4444' }} />}
            {wfRunPct > 0 && <div style={{ width: `${wfRunPct}%`, background: '#f59e0b' }} />}
          </div>
          <div className="ci-report-kpi-footer">
            <Badge color="#10b981" text={`成功 ${wfPassed}`} />
            <Badge color="#ef4444" text={`失败 ${wfFailed}`} />
            {wfRunning > 0 && <Badge color="#f59e0b" text={`运行中 ${wfRunning}`} />}
            <span style={{ marginLeft: 'auto' }}>P90 {formatDuration(summary?.p90_duration_seconds)}</span>
          </div>
        </Card>
      </Col>

      <Col xs={24} md={8}>
        <Card className="ci-report-kpi-card" bordered={false}>
          <div className="ci-report-kpi-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              用例执行通过率
              <Tooltip title="仅统计开启失败跟踪的流水线中成功与失败的用例，跳过的用例以及仅收集不跟踪的流水线（如镜像构建）不参与统计">
                <QuestionCircleOutlined style={{ color: '#94a3b8', fontSize: 12 }} />
              </Tooltip>
            </span>
            <small>共 {caseExecuted.toLocaleString('zh-CN')} 例</small>
          </div>
          <div className="ci-report-kpi-main">
            <div
              className="ci-report-kpi-value"
              style={{ color: caseExecuted === 0 ? '#94a3b8' : casePassRate >= 90 ? '#10b981' : casePassRate >= 75 ? '#f59e0b' : '#ef4444' }}
            >
              {caseExecuted > 0 ? `${casePassRate}%` : '—'}
            </div>
            {trackedRunsCount > 0 && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                跟踪流水线 {trackedRunsCount} 次
              </Text>
            )}
          </div>
          <div className="ci-report-split-bar" title={`成功 ${casePassed} / 失败 ${caseFailed}`}>
            {casePassPct > 0 && <div style={{ width: `${casePassPct}%`, background: '#10b981' }} />}
            {caseFailPct > 0 && <div style={{ width: `${caseFailPct}%`, background: '#ef4444' }} />}
          </div>
          <div className="ci-report-kpi-footer">
            <Badge color="#10b981" text={`成功 ${casePassed}`} />
            <Badge color="#ef4444" text={`失败 ${caseFailed}`} />
          </div>
        </Card>
      </Col>

      <Col xs={24} md={8}>
        <Card className="ci-report-kpi-card" bordered={false}>
          <div className="ci-report-kpi-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              Agent 分析准确率
              <Tooltip title="口径来自「Agent 评价」：代码问题需分类与具体 PR 均准确才计正确；未能分类、未定位到 PR 或分析失败自动计为失败">
                <QuestionCircleOutlined style={{ color: '#94a3b8', fontSize: 12 }} />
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
                  ? '#94a3b8'
                  : evalAccuracyRate >= 80
                    ? '#10b981'
                    : evalAccuracyRate >= 60
                      ? '#1677ff'
                      : '#f59e0b',
              }}
            >
              {evalAccuracyRate !== null ? `${evalAccuracyRate}%` : '—'}
            </div>
            {evalPending > 0 && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                待评价 {evalPending} 条
              </Text>
            )}
          </div>
          <div
            className="ci-report-split-bar"
            title={`准确 ${evalAccurate} / 不准确 ${evalInaccurate} / 未定位失败 ${evalUnlocated}`}
          >
            {evalAccPct > 0 && <div style={{ width: `${evalAccPct}%`, background: '#10b981' }} />}
            {evalInaccPct > 0 && <div style={{ width: `${evalInaccPct}%`, background: '#ef4444' }} />}
            {evalUnlocPct > 0 && <div style={{ width: `${evalUnlocPct}%`, background: '#f59e0b' }} />}
          </div>
          <div className="ci-report-kpi-footer">
            <Badge color="#10b981" text={`准确 ${evalAccurate}`} />
            <Badge color="#ef4444" text={`不准确 ${evalInaccurate}`} />
            <Badge color="#f59e0b" text={`未定位 ${evalUnlocated}`} />
          </div>
        </Card>
      </Col>
    </Row>
  )
}

export function CIReportTrendCard({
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
  return (
    <Card
      className="ci-report-chart-card"
      bordered={false}
      title="每日质量与失败趋势"
      extra={(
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
            { label: 'Workflow 运行情况', value: 'duration' },
            { label: '失败与 CI 归因', value: 'failures' },
            { label: '通过率走势', value: 'pass_rate' },
          ]}
        />
      )}
    >
      {trendMode === 'duration' ? (
        <CIBuildDurationChart
          runs={durationRuns}
          loading={durationLoading}
          embedded
          toolbarExtra={durationToolbarExtra}
          toolbarRightExtra={durationToolbarRightExtra}
          modeStorageKey="ci-report-duration-view-mode"
        />
      ) : trendData.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" style={{ margin: '56px 0' }} />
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
              <span style={{ color: '#cbd5e1' }}>|</span>
              <span>非 CI 问题 · 具体分类走势</span>
            </div>
            {activeNonCiCategories.length > 1 && (
              <Text type="secondary" style={{ fontSize: 11.5 }}>
                点击下方分类可单独聚焦
              </Text>
            )}
          </div>
          {activeNonCiCategories.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前时间窗暂无非 CI 问题分类数据" style={{ margin: '44px 0' }} />
          ) : (
            <>
              <div style={{ height: 222 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={trendData} margin={{ top: 10, right: 20, left: -12, bottom: 2 }}>
                    <defs>
                      {activeNonCiCategories.map((cat, idx) => {
                        const color = CATEGORY_COLORS[cat] || '#64748b'
                        return (
                          <linearGradient key={cat} id={`ciGradNonCiCat${idx}`} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor={color} stopOpacity={0.2} />
                            <stop offset="95%" stopColor={color} stopOpacity={0.01} />
                          </linearGradient>
                        )
                      })}
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#eef2f6" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} tickLine={false} axisLine={{ stroke: '#e2e8f0' }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#64748b' }} tickLine={false} axisLine={false} />
                    <RechartsTooltip content={<NonCiCategoryTrendTooltip categories={activeNonCiCategories} />} />
                    {activeNonCiCategories.map((cat, idx) => {
                      const color = CATEGORY_COLORS[cat] || '#64748b'
                      const dimmed = focusedNonCiCat !== null && focusedNonCiCat !== cat
                      return (
                        <Area
                          key={cat}
                          type="monotone"
                          dataKey={`nonci_${cat}`}
                          name={cat}
                          stroke={color}
                          strokeWidth={dimmed ? 1.2 : 2.1}
                          strokeOpacity={dimmed ? 0.2 : 1}
                          fill={`url(#ciGradNonCiCat${idx})`}
                          fillOpacity={dimmed ? 0.08 : 1}
                          activeDot={dimmed ? false : { r: 4.5 }}
                        />
                      )
                    })}
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <div className="ci-report-trend-legend">
                {activeNonCiCategories.map((cat) => {
                  const color = CATEGORY_COLORS[cat] || '#64748b'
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
              <AreaChart data={trendData} margin={{ top: 10, right: 20, left: -12, bottom: 2 }}>
                <defs>
                  <linearGradient id="ciGradTotal" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#ef4444" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#ef4444" stopOpacity={0.01} />
                  </linearGradient>
                  <linearGradient id="ciGradNonCi" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#1677ff" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="#1677ff" stopOpacity={0.01} />
                  </linearGradient>
                  <linearGradient id="ciGradCi" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#eef2f6" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} tickLine={false} axisLine={{ stroke: '#e2e8f0' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#64748b' }} tickLine={false} axisLine={false} />
                <RechartsTooltip content={<ReportTooltip unit=" 条" />} />
                <Area type="monotone" dataKey="failure_total" name="失败总数" stroke="#ef4444" strokeWidth={2.2} fill="url(#ciGradTotal)" activeDot={{ r: 5 }} />
                <Area
                  type="monotone"
                  dataKey="failure_non_ci"
                  name="非 CI 问题"
                  stroke="#1677ff"
                  strokeWidth={2}
                  fill="url(#ciGradNonCi)"
                  style={{ cursor: 'pointer' }}
                  onClick={() => {
                    setNonCiDrill(true)
                    setFocusedNonCiCat(null)
                  }}
                  activeDot={{
                    r: 5,
                    style: { cursor: 'pointer' },
                    onClick: () => {
                      setNonCiDrill(true)
                      setFocusedNonCiCat(null)
                    },
                  }}
                />
                <Area type="monotone" dataKey="failure_ci_issue" name="CI 问题" stroke="#f59e0b" strokeWidth={2} fill="url(#ciGradCi)" activeDot={{ r: 4 }} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="ci-report-trend-legend">
            <span className="ci-report-trend-legend-item" style={{ color: '#ef4444' }}>
              <span className="ci-report-dim-legend-dot" style={{ background: '#ef4444' }} />
              失败总数
            </span>
            <Tooltip title="点击查看非 CI 问题的具体分类走势">
              <span
                role="button"
                tabIndex={0}
                className="ci-report-trend-legend-item is-clickable"
                style={{ color: '#1677ff' }}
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
                <span className="ci-report-dim-legend-dot" style={{ background: '#1677ff' }} />
                非 CI 问题
                <RightOutlined style={{ fontSize: 10, marginLeft: -1 }} />
              </span>
            </Tooltip>
            <span className="ci-report-trend-legend-item" style={{ color: '#f59e0b' }}>
              <span className="ci-report-dim-legend-dot" style={{ background: '#f59e0b' }} />
              CI 问题
            </span>
          </div>
        </div>
      ) : (
        <div style={{ height: 276 }}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={trendData} margin={{ top: 10, right: 20, left: -10, bottom: 2 }}>
              <defs>
                <linearGradient id="ciGradCaseRate" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.22} />
                  <stop offset="95%" stopColor="#10b981" stopOpacity={0.01} />
                </linearGradient>
                <linearGradient id="ciGradWfRate" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#1677ff" stopOpacity={0.18} />
                  <stop offset="95%" stopColor="#1677ff" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#eef2f6" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} tickLine={false} axisLine={{ stroke: '#e2e8f0' }} />
              <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} tick={{ fontSize: 12, fill: '#64748b' }} tickLine={false} axisLine={false} />
              <RechartsTooltip content={<ReportTooltip unit="%" />} />
              <Legend iconType="circle" wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
              <Area type="monotone" dataKey="case_pass_rate" name="用例通过率" stroke="#10b981" strokeWidth={2.2} fill="url(#ciGradCaseRate)" activeDot={{ r: 5 }} />
              <Area type="monotone" dataKey="success_rate" name="Workflow 成功率" stroke="#1677ff" strokeWidth={2} fill="url(#ciGradWfRate)" activeDot={{ r: 4 }} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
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
  const dimBarSize = activeDimData.length <= 3 ? 22 : activeDimData.length <= 5 ? 20 : 18
  const dimYAxisPadding = activeDimData.length <= 2 ? 42 : activeDimData.length === 3 ? 26 : 8
  const caseBarSize = caseRankData.length <= 4 ? 20 : caseRankData.length <= 7 ? 17 : 15
  const caseYAxisPadding = caseRankData.length <= 3 ? 32 : caseRankData.length <= 6 ? 14 : 4

  const distItems: Array<{ name: string; value: number; color: string }> = distTab === 'category'
    ? categoryEntries.map(([name, value]) => ({
      name,
      value,
      color: CATEGORY_COLORS[name] || '#64748b',
    }))
    : [
      { name: '非 CI 问题', value: ciNo, color: '#1677ff' },
      { name: 'CI 问题', value: ciYes, color: '#f59e0b' },
      { name: '待判定', value: ciUnset, color: '#cbd5e1' },
    ].filter((item) => item.value > 0)

  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} xl={9}>
        <Card
          className="ci-report-chart-card"
          bordered={false}
          title={distTab === 'category' ? '问题分类分布' : 'CI 问题占比'}
          extra={(
            <Segmented
              size="small"
              value={distTab}
              onChange={(v) => setDistTab(v as DistTab)}
              options={[
                { label: '问题分类', value: 'category' },
                { label: 'CI 占比', value: 'ci' },
              ]}
            />
          )}
        >
          {distItems.length === 0 ? (
            <div style={{ height: 344, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={distTab === 'category' ? '暂无分类数据' : '暂无失败归因数据'}
              />
            </div>
          ) : (
            <Row align="middle" gutter={12} style={{ height: 344 }}>
              <Col span={10} style={{ height: 244 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={distItems}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={50}
                      outerRadius={78}
                      paddingAngle={distItems.length > 1 ? 2.5 : 0}
                      stroke="none"
                    >
                      {distItems.map((item) => (
                        <Cell key={item.name} fill={item.color} />
                      ))}
                    </Pie>
                    <RechartsTooltip formatter={(v: number) => [`${v} 条`, '失败']} />
                  </PieChart>
                </ResponsiveContainer>
              </Col>
              <Col span={14}>
                <div className="ci-report-dist-list">
                  {distItems.map((item) => {
                    const pct = totalFailed ? Math.round((item.value / totalFailed) * 100) : 0
                    return (
                      <div key={item.name} className="ci-report-dist-row">
                        <div className="ci-report-dist-meta">
                          <span className="ci-report-dist-name">
                            <span className="ci-report-funnel-dot" style={{ background: item.color }} />
                            <span>{item.name}</span>
                          </span>
                          <span className="ci-report-dist-count">{item.value} 次 ({pct}%)</span>
                        </div>
                        <Progress percent={pct} showInfo={false} size="small" strokeColor={item.color} trailColor="#f1f5f9" />
                      </div>
                    )
                  })}
                </div>
              </Col>
            </Row>
          )}
        </Card>
      </Col>

      <Col xs={24} lg={12} xl={7}>
        <Card
          className="ci-report-chart-card"
          bordered={false}
          title={dimTab === 'hardware' ? '覆盖机型分布' : dimTab === 'branch' ? '来源分支分布' : '模型 FO 分布'}
          extra={(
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
          )}
        >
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
                      <CartesianGrid strokeDasharray="3 3" stroke="#eef2f6" horizontal={false} />
                      <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={dimTab === 'branch' ? 104 : 74}
                        padding={{ top: dimYAxisPadding, bottom: dimYAxisPadding }}
                        tick={{ fontSize: 12, fill: '#334155' }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <RechartsTooltip content={<ReportTooltip unit=" 条" />} />
                      <Bar dataKey="non_ci" stackId="dim" name="非 CI 问题" fill="#1677ff" barSize={dimBarSize} />
                      <Bar dataKey="ci_issue" stackId="dim" name="CI 问题" fill="#f59e0b" barSize={dimBarSize} />
                      <Bar dataKey="unset" stackId="dim" name="待判定" fill="#cbd5e1" radius={[0, 4, 4, 0]} barSize={dimBarSize} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="ci-report-dim-legend">
                <span className="ci-report-dim-legend-item" style={{ color: '#1677ff' }}>
                  <span className="ci-report-dim-legend-dot" style={{ background: '#1677ff' }} />
                  非 CI 问题
                </span>
                <span className="ci-report-dim-legend-item" style={{ color: '#f59e0b' }}>
                  <span className="ci-report-dim-legend-dot" style={{ background: '#f59e0b' }} />
                  CI 问题
                </span>
                <span className="ci-report-dim-legend-item" style={{ color: '#94a3b8' }}>
                  <span className="ci-report-dim-legend-dot" style={{ background: '#cbd5e1' }} />
                  待判定
                </span>
              </div>
            </div>
          )}
        </Card>
      </Col>

      <Col xs={24} lg={12} xl={8}>
        <Card className="ci-report-chart-card" bordered={false} title="高频失败用例 Top 10">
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
                    margin={{ top: 6, right: 20, left: 2, bottom: 2 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#eef2f6" horizontal={false} />
                    <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={162}
                      padding={{ top: caseYAxisPadding, bottom: caseYAxisPadding }}
                      tick={{ fontSize: 11.5, fill: '#334155' }}
                      tickLine={false}
                      axisLine={false}
                    />
                    <RechartsTooltip content={<CaseRankTooltip />} />
                    <Bar dataKey="count" radius={[0, 5, 5, 0]} barSize={caseBarSize}>
                      {caseRankData.map((item) => (
                        <Cell key={item.fullName} fill={item.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </Card>
      </Col>
    </Row>
  )
}
