import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Card, Empty, Segmented, Spin, Typography } from 'antd'
import {
  Bar,
  BarChart,
  Area,
  ComposedChart,
  CartesianGrid,
  Cell,
  LabelList,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import type { CIResult } from '../services/ci'
import { chartTooltipStyle, useChartPalette, type ChartPalette } from '../utils/chartPalette'
import {
  aggregateDailyFailedRunPoints,
  buildDailyDurationOverview,
  buildDurationAxis,
  buildRunDurationPoints,
  type AggregatedRunDurationPoint,
  type BuildDailyDurationPoint,
} from '../utils/ciBuildStats'

const { Text, Title } = Typography

type ChartMode = 'runs' | 'overview'

const MAX_TOOLTIP_RUN_DETAILS = 6

interface CIBuildDurationChartProps {
  runs: CIResult[]
  loading: boolean
  embedded?: boolean
  toolbarExtra?: ReactNode
  toolbarRightExtra?: ReactNode
  modeStorageKey?: string
}

function formatDuration(minutes: number): string {
  const totalMinutes = Math.round(minutes)
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60)
    const remainder = totalMinutes % 60
    return remainder ? `${hours}小时${remainder}分钟` : `${hours}小时`
  }
  return `${totalMinutes}分钟`
}

function formatDurationAxis(minutes: number): string {
  return `${Math.round(minutes / 60)}h`
}

export function BuildRunTooltip({
  active,
  payload,
  palette,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: AggregatedRunDurationPoint }>
  palette: ChartPalette
}) {
  const point = payload?.[0]?.payload
  if (!active || !point) return null

  const isAggregatedFailure = point.failed && point.runCount > 1
  const status = point.failed ? 'Failed' : 'Passed'
  const statusColor = point.failed ? 'var(--status-danger)' : 'var(--status-success)'
  const hasMultipleBranches = point.branches.length > 1
  const branchSummary = hasMultipleBranches
    ? `${point.branches.length} 个分支`
    : point.branch
  const visibleRuns = isAggregatedFailure
    ? point.runs.slice(0, MAX_TOOLTIP_RUN_DETAILS)
    : []
  const hiddenRunCount = isAggregatedFailure
    ? Math.max(0, point.runs.length - visibleRuns.length)
    : 0

  return (
    <div
      style={{
        ...chartTooltipStyle(palette),
        minWidth: isAggregatedFailure ? 280 : 260,
        padding: '14px 16px',
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 8,
        }}
      >
        <span style={{ color: statusColor, fontWeight: 600 }}>{status}</span>
        {isAggregatedFailure && (
          <span
            style={{
              color: statusColor,
              fontSize: 12,
              fontWeight: 600,
              background: palette.isDark ? 'rgba(248, 113, 113, 0.16)' : 'rgba(239, 68, 68, 0.1)',
              padding: '1px 8px',
              borderRadius: 999,
            }}
          >
            按日聚合 · {point.runCount} 次失败
          </span>
        )}
      </div>
      {point.workflowName && (
        <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginBottom: 6 }}>
          {point.workflowName}
          {branchSummary ? ` · ${branchSummary}` : ''}
        </div>
      )}
      <div style={{ color: 'var(--text-secondary)', marginBottom: 6 }}>
        {isAggregatedFailure ? point.dateKey.replace(/-/g, '/') : point.tooltipLabel}
      </div>
      <div style={{ color: 'var(--text-secondary)' }}>
        {isAggregatedFailure ? '累计耗时：' : 'Workflow duration：'}
        {isAggregatedFailure ? (
          <strong style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
            {formatDuration(point.durationMinutes)}
          </strong>
        ) : (
          formatDuration(point.durationMinutes)
        )}
      </div>
      {isAggregatedFailure && (
        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            marginTop: 10,
            paddingTop: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            fontSize: 12,
          }}
        >
          {visibleRuns.map((run, index) => (
            <div
              key={run.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                color: 'var(--text-secondary)',
              }}
            >
              <span>
                <span style={{ color: 'var(--text-tertiary)', marginRight: 6 }}>#{index + 1}</span>
                {run.timeLabel}
                {hasMultipleBranches && run.branch ? ` · ${run.branch}` : ''}
              </span>
              <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                {formatDuration(run.durationMinutes)}
              </span>
            </div>
          ))}
          {hiddenRunCount > 0 && (
            <div style={{ color: 'var(--text-tertiary)', marginTop: 2 }}>
              … 另有 {hiddenRunCount} 次失败记录
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function BuildOverviewTooltip({
  active,
  payload,
  palette,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: BuildDailyDurationPoint }>
  palette: ChartPalette
}) {
  const point = payload?.[0]?.payload
  if (!active || !point) return null

  const date = new Date(`${point.dateKey}T00:00:00`)
  const dateLabel = date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })

  return (
    <div style={{ ...chartTooltipStyle(palette), minWidth: 260, padding: '14px 16px', fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ color: 'var(--text-primary)', fontWeight: 600, marginBottom: 12 }}>{dateLabel}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '8px 20px' }}>
        <span style={{ color: 'var(--text-tertiary)' }}>Typical (P50)</span>
        <strong style={{ color: palette.brand }}>{formatDuration(point.p50)}</strong>
        <span style={{ color: 'var(--text-tertiary)' }}>High (P90)</span>
        <strong style={{ color: palette.warning }}>{formatDuration(point.p90)}</strong>
        <span style={{ color: 'var(--text-tertiary)' }}>Peak</span>
        <strong style={{ color: palette.series[2] }}>{formatDuration(point.peak)}</strong>
      </div>
      <div style={{ borderTop: '1px solid var(--border-subtle)', marginTop: 12, paddingTop: 10, display: 'flex', gap: 16 }}>
        <strong style={{ color: 'var(--status-success)' }}>{point.passed} passed</strong>
        <strong style={{ color: 'var(--status-danger)' }}>{point.failed} failed</strong>
        <strong style={{ color: 'var(--text-secondary)', marginLeft: 'auto' }}>{Math.round(point.passRate)}%</strong>
      </div>
    </div>
  )
}

function CIBuildDurationChart({
  runs,
  loading,
  embedded = false,
  toolbarExtra,
  toolbarRightExtra,
  modeStorageKey,
}: CIBuildDurationChartProps) {
  const p = useChartPalette()
  const [mode, setMode] = useState<ChartMode>(() => {
    if (!modeStorageKey || typeof window === 'undefined') return 'runs'
    return window.localStorage.getItem(modeStorageKey) === 'overview' ? 'overview' : 'runs'
  })
  useEffect(() => {
    if (!modeStorageKey || typeof window === 'undefined') return
    try {
      window.localStorage.setItem(modeStorageKey, mode)
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [mode, modeStorageKey])
  const runPoints = useMemo(() => buildRunDurationPoints(runs), [runs])
  const displayRunPoints = useMemo(() => aggregateDailyFailedRunPoints(runPoints), [runPoints])
  const overviewPoints = useMemo(() => buildDailyDurationOverview(runPoints), [runPoints])
  const chartData = mode === 'runs' ? displayRunPoints : overviewPoints
  const runAxis = useMemo(
    () => buildDurationAxis(Math.max(0, ...displayRunPoints.map((point) => point.durationMinutes))),
    [displayRunPoints],
  )
  const overviewAxis = useMemo(
    () => buildDurationAxis(Math.max(0, ...overviewPoints.map((point) => point.p90))),
    [overviewPoints],
  )
  const firstDate = runPoints[0]?.dateLabel
  const lastDate = runPoints[runPoints.length - 1]?.dateLabel
  const hasMergedFailures = displayRunPoints.length < runPoints.length
  const showAggregatedBadge = displayRunPoints.length <= 60
  const summaryText = firstDate && lastDate
    ? mode === 'runs' && hasMergedFailures
      ? `${firstDate} — ${lastDate} · ${runPoints.length} workflows（同日失败已聚合为 ${displayRunPoints.length} 项）`
      : `${firstDate} — ${lastDate} · ${runPoints.length} workflows`
    : '暂无 Workflow 时长数据'

  const chartBody = chartData.length === 0 ? (
    <Empty
      description="暂无 Workflow 时长数据"
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      style={{ padding: '48px 0', margin: 0 }}
    />
  ) : (
    <ResponsiveContainer width="100%" height={embedded ? 252 : 360}>
      {mode === 'runs' ? (
        <BarChart data={displayRunPoints} barCategoryGap={0} margin={{ top: 14, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={p.grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="timestamp" minTickGap={55} tick={{ fontSize: 12, fill: p.textTertiary }} axisLine={{ stroke: p.axis }} tickLine={false} />
          <YAxis domain={[0, runAxis.maxMinutes]} ticks={runAxis.ticks} tickFormatter={formatDurationAxis} width={52} allowDataOverflow tick={{ fill: p.textTertiary }} axisLine={false} tickLine={false} />
          <Tooltip cursor={{ fill: p.brandSoft }} content={<BuildRunTooltip palette={p} />} />
          <Bar dataKey="durationMinutes" name="Workflow duration" minPointSize={2}>
            {displayRunPoints.map((point) => (
              <Cell key={point.key} fill={point.failed ? p.danger : p.success} />
            ))}
            {showAggregatedBadge && (
              <LabelList
                dataKey="runCount"
                position="top"
                formatter={(value: unknown) => {
                  const count = Number(value)
                  return count > 1 ? `×${count}` : ''
                }}
                style={{ fontSize: 10, fontWeight: 600, fill: p.danger }}
              />
            )}
          </Bar>
        </BarChart>
      ) : (
        <ComposedChart data={overviewPoints}>
          <CartesianGrid stroke={p.grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="dateLabel" minTickGap={30} tick={{ fontSize: 12, fill: p.textTertiary }} axisLine={{ stroke: p.axis }} tickLine={false} />
          <YAxis yAxisId="duration" domain={[0, overviewAxis.maxMinutes]} ticks={overviewAxis.ticks} tickFormatter={formatDurationAxis} width={52} allowDataOverflow tick={{ fill: p.textTertiary }} axisLine={false} tickLine={false} />
          <YAxis yAxisId="rate" orientation="right" domain={[0, 100]} tickFormatter={(value: number) => `${value}%`} width={50} tick={{ fill: p.textTertiary }} axisLine={false} tickLine={false} />
          <Tooltip content={<BuildOverviewTooltip palette={p} />} />
          <Legend wrapperStyle={{ color: p.textSecondary }} />
          <Area type="monotone" yAxisId="duration" dataKey="p50" stackId="duration-range" name="Typical (P50)" stroke="none" fill="transparent" legendType="none" />
          <Area type="monotone" yAxisId="duration" dataKey="p50ToP90" stackId="duration-range" name="P50–P90 range" stroke="none" fill={p.brand} fillOpacity={p.isDark ? 0.22 : 0.14} />
          <Line type="monotone" yAxisId="duration" dataKey="p50" name="Typical (P50)" stroke={p.brand} strokeWidth={3} dot={false} activeDot={{ r: 4, fill: p.brand, stroke: p.surface, strokeWidth: 2 }} />
          <Line type="monotone" yAxisId="duration" dataKey="p90" name="High (P90)" stroke={p.warning} strokeWidth={2} dot={false} activeDot={{ r: 4, fill: p.warning, stroke: p.surface, strokeWidth: 2 }} />
          <Line type="monotone" yAxisId="rate" dataKey="passRate" name="Pass rate" stroke={p.success} strokeWidth={2} strokeDasharray="6 5" dot={false} activeDot={{ r: 4, fill: p.success, stroke: p.surface, strokeWidth: 2 }} />
        </ComposedChart>
      )}
    </ResponsiveContainer>
  )

  if (embedded) {
    return (
      <Spin spinning={loading}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px 16px', marginBottom: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 14px' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {summaryText}
            </Text>
            {toolbarExtra}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {toolbarRightExtra}
            <Segmented
              size="small"
              value={mode}
              onChange={(value) => setMode(value as ChartMode)}
              options={[{ label: 'Runs', value: 'runs' }, { label: 'Overview', value: 'overview' }]}
            />
          </div>
        </div>
        {chartBody}
      </Spin>
    )
  }

  return (
    <Card
      loading={loading}
      style={{ marginBottom: 24 }}
      styles={{ body: { paddingTop: 20 } }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, marginBottom: 20 }}>
        <div>
          <Title level={4} style={{ margin: 0 }}>Workflow Duration</Title>
          <Text type="secondary">
            {summaryText}
          </Text>
        </div>
        <Segmented
          value={mode}
          onChange={(value) => setMode(value as ChartMode)}
          options={[{ label: 'Runs', value: 'runs' }, { label: 'Overview', value: 'overview' }]}
        />
      </div>

      {chartBody}
    </Card>
  )
}

export default CIBuildDurationChart
