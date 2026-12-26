import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Card, Empty, Segmented, Spin, Typography } from 'antd'
import {
  Bar,
  BarChart,
  Area,
  ComposedChart,
  CartesianGrid,
  Cell,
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
  buildDailyDurationOverview,
  buildDurationAxis,
  buildRunDurationPoints,
  type BuildRunDurationPoint,
  type BuildDailyDurationPoint,
} from '../utils/ciBuildStats'

const { Text, Title } = Typography

type ChartMode = 'runs' | 'overview'

interface CIBuildDurationChartProps {
  runs: CIResult[]
  loading: boolean
  embedded?: boolean
  toolbarExtra?: ReactNode
  toolbarRightExtra?: ReactNode
  modeStorageKey?: string
}

function formatDuration(minutes: number): string {
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    const remainder = Math.round(minutes % 60)
    return remainder ? `${hours}小时${remainder}分钟` : `${hours}小时`
  }
  return `${Math.round(minutes)}分钟`
}

function formatDurationAxis(minutes: number): string {
  return `${Math.round(minutes / 60)}h`
}

function BuildRunTooltip({
  active,
  payload,
  runById,
  palette,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: BuildRunDurationPoint }>
  runById?: Map<number, CIResult>
  palette: ChartPalette
}) {
  const point = payload?.[0]?.payload
  if (!active || !point) return null

  const status = point.failed ? 'Failed' : 'Passed'
  const statusColor = point.failed ? 'var(--status-danger)' : 'var(--status-success)'
  const rawRun = runById?.get(point.id)

  return (
    <div style={{ ...chartTooltipStyle(palette), minWidth: 260, padding: '14px 16px' }}>
      <div style={{ color: statusColor, fontWeight: 600, marginBottom: 8 }}>{status}</div>
      {rawRun?.workflow_name && (
        <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginBottom: 6 }}>
          {rawRun.workflow_name}
          {rawRun.branch ? ` · ${rawRun.branch}` : ''}
        </div>
      )}
      <div style={{ color: 'var(--text-secondary)', marginBottom: 6, fontVariantNumeric: 'tabular-nums' }}>{point.tooltipLabel}</div>
      <div style={{ color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>Workflow duration：{formatDuration(point.durationMinutes)}</div>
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
  const runById = useMemo(() => new Map(runs.map((run) => [run.run_id, run])), [runs])
  const runPoints = useMemo(() => buildRunDurationPoints(runs), [runs])
  const overviewPoints = useMemo(() => buildDailyDurationOverview(runPoints), [runPoints])
  const chartData = mode === 'runs' ? runPoints : overviewPoints
  const runAxis = useMemo(
    () => buildDurationAxis(Math.max(0, ...runPoints.map((point) => point.durationMinutes))),
    [runPoints],
  )
  const overviewAxis = useMemo(
    () => buildDurationAxis(Math.max(0, ...overviewPoints.map((point) => point.p90))),
    [overviewPoints],
  )
  const firstDate = runPoints[0]?.dateLabel
  const lastDate = runPoints[runPoints.length - 1]?.dateLabel

  const chartBody = chartData.length === 0 ? (
    <Empty
      description="暂无 Workflow 时长数据"
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      style={{ padding: '48px 0', margin: 0 }}
    />
  ) : (
    <ResponsiveContainer width="100%" height={embedded ? 252 : 360}>
      {mode === 'runs' ? (
        <BarChart data={runPoints} barCategoryGap={0}>
          <CartesianGrid stroke={p.grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="timestamp" minTickGap={55} tick={{ fontSize: 12, fill: p.textTertiary }} axisLine={{ stroke: p.axis }} tickLine={false} />
          <YAxis domain={[0, runAxis.maxMinutes]} ticks={runAxis.ticks} tickFormatter={formatDurationAxis} width={52} allowDataOverflow tick={{ fill: p.textTertiary }} axisLine={false} tickLine={false} />
          <Tooltip cursor={{ fill: p.brandSoft }} content={<BuildRunTooltip runById={runById} palette={p} />} />
          <Bar dataKey="durationMinutes" name="Workflow duration" minPointSize={2}>
            {runPoints.map((point) => (
              <Cell key={point.id} fill={point.failed ? p.danger : p.success} />
            ))}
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
              {firstDate && lastDate
                ? `${firstDate} — ${lastDate} · ${runPoints.length} workflows`
                : '暂无 Workflow 时长数据'}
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
            {firstDate && lastDate
              ? `${firstDate} — ${lastDate} · ${runPoints.length} workflows`
              : '暂无 Workflow 时长数据'}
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
