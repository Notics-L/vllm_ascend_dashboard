import type { EChartsOption } from 'echarts'
import type { DailyOverviewData } from '../../../types/dailyPipeline'
import type { ChartPalette } from '../../../utils/chartPalette'

const axisText = (p: ChartPalette) => ({ color: p.textTertiary, fontSize: 12 })

function withAlpha(color: string, alpha: number): string {
  const m = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(color)
  if (m) return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})`
  if (color.startsWith('#') && (color.length === 7 || color.length === 4)) {
    const hex = color.length === 4
      ? `${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`
      : color.slice(1)
    const r = Number.parseInt(hex.slice(0, 2), 16)
    const g = Number.parseInt(hex.slice(2, 4), 16)
    const b = Number.parseInt(hex.slice(4, 6), 16)
    return `rgba(${r}, ${g}, ${b}, ${alpha})`
  }
  return color
}

const tooltipBase = (p: ChartPalette) => ({
  backgroundColor: p.tooltipBg,
  borderColor: p.tooltipBorder,
  borderWidth: 1,
  textStyle: { color: p.text, fontSize: 12 },
})

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const shanghaiAxisParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function formatShanghaiAxisDateTime(timestampMs: number): { datePart: string; timePart: string } | null {
  const parts = shanghaiAxisParts.formatToParts(new Date(timestampMs))
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value
  const month = get('month')
  const day = get('day')
  const hour = get('hour')
  const minute = get('minute')
  if (!month || !day || !hour || !minute) return null
  return { datePart: `${month}-${day}`, timePart: `${hour}:${minute}` }
}

export const getOverviewCategoryColors = (p: ChartPalette): Record<string, string> => ({
  代码问题: p.danger,
  环境问题: p.warning,
  版本配套问题: p.merged,
  用例问题: p.series[1],
  workflow执行问题: p.brand,
  超时问题: p.info,
  基础设施问题: p.info,
  未能分类: p.neutral,
  未分类: p.neutral,
  其他: p.neutral,
})

export const getRunSeries = (p: ChartPalette) => [
  { key: 'success', label: '成功', color: p.success },
  { key: 'failed', label: '失败', color: p.danger },
  { key: 'running', label: '排队或执行中', color: p.warning },
  { key: 'other', label: '取消或跳过', color: p.neutral },
] as const

export const getProcessingSeries = (p: ChartPalette) => [
  { key: 'resolved', label: '已解决', color: p.success },
  { key: 'unresolved', label: '未解决', color: p.danger },
  { key: 'running', label: '待处理或处理中', color: p.warning },
  { key: 'ended', label: '已结束', color: p.neutral },
] as const

export interface FailureCategorySlice {
  name: string
  count: number
  sharePercent: number
}

/** Sort failure categories descending and cap donut slices at <= 6 by folding long tails into "其他". */
export function buildFailureCategorySlices(
  categories: DailyOverviewData['categories'] | undefined,
  totalFailed?: number,
): FailureCategorySlice[] {
  const sorted = [...(categories ?? [])]
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  if (sorted.length === 0) return []

  const folded = sorted.length > 6
    ? [
      ...sorted.slice(0, 5),
      {
        name: '其他',
        count: sorted.slice(5).reduce((sum, item) => sum + item.count, 0),
      },
    ]
    : sorted

  const denom = totalFailed && totalFailed > 0
    ? totalFailed
    : folded.reduce((sum, item) => sum + item.count, 0)

  return folded.map((item) => ({
    name: item.name,
    count: item.count,
    sharePercent: denom > 0 ? Math.round((item.count / denom) * 100) : 0,
  }))
}

function resolveRateToneColor(rate: number | null, p: ChartPalette): string {
  if (rate === null) return p.brand
  if (rate >= 80) return p.success
  if (rate >= 60) return p.warning
  return p.danger
}

export function overviewMini(data: DailyOverviewData, mode: 'count' | 'rate', p: ChartPalette): EChartsOption {
  const rateColor = resolveRateToneColor(data.summary.successRate, p)
  return {
    animationDuration: 200,
    grid: { left: 5, right: 5, top: 4, bottom: 2 },
    xAxis: { type: 'category', show: false, boundaryGap: mode === 'count', data: data.trend.map((point) => point.date) },
    yAxis: { type: 'value', show: false, min: 0, max: mode === 'rate' ? 100 : undefined },
    tooltip: {
      ...tooltipBase(p),
      trigger: 'axis',
      axisPointer: { type: 'none' },
      valueFormatter: (value) => (value == null ? '—' : mode === 'rate' ? `${value}%` : String(value)),
    },
    series: mode === 'count'
      ? [{
        name: '执行次数',
        type: 'bar',
        barMaxWidth: 10,
        itemStyle: { color: p.info, borderRadius: [2, 2, 0, 0] },
        data: data.trend.map((point) => point.success + point.failed + point.running + point.other),
      }]
      : [{
        name: '成功率',
        type: 'line',
        symbolSize: 5,
        itemStyle: { color: rateColor },
        lineStyle: { width: 2, color: rateColor },
        areaStyle: { color: withAlpha(rateColor, p.isDark ? 0.24 : 0.14) },
        data: data.trend.map((point) => point.successRate),
      }],
  }
}

export function overviewTrend(
  data: DailyOverviewData,
  mode: 'combined' | 'count' | 'rate',
  p: ChartPalette,
): EChartsOption {
  const textStyle = axisText(p)
  const runSeries = getRunSeries(p)
  const animation = !prefersReducedMotion()
  const dates = data.trend.map((point) => point.date.slice(5))

  const slaMarkLine = {
    silent: true,
    symbol: ['none', 'none'] as [string, string],
    lineStyle: { color: p.successInk, type: 'dashed' as const, width: 1.2 },
    label: {
      show: true,
      position: 'insideEndTop' as const,
      formatter: 'SLA 80%',
      color: p.successInk,
      fontSize: 11,
      fontWeight: 500,
    },
    data: [{ yAxis: 80 }],
  }

  if (mode === 'combined') {
    const hasRate = data.trend.some((point) => point.successRate !== null)
    return {
      animation,
      animationDuration: 250,
      textStyle,
      tooltip: {
        ...tooltipBase(p),
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
      },
      grid: { top: 20, left: 44, right: hasRate ? 48 : 16, bottom: 28 },
      xAxis: {
        type: 'category',
        boundaryGap: true,
        data: dates,
        axisLine: { lineStyle: { color: p.axis } },
        axisTick: { show: false },
        axisLabel: { ...textStyle, hideOverlap: true, margin: 12 },
      },
      yAxis: hasRate
        ? [
          {
            type: 'value' as const,
            minInterval: 1,
            min: 0,
            axisLabel: { ...textStyle, formatter: '{value}' },
            splitLine: { lineStyle: { color: p.grid, type: 'dashed' as const } },
          },
          {
            type: 'value' as const,
            min: 0,
            max: 100,
            interval: 25,
            axisLabel: { ...textStyle, formatter: '{value}%' },
            splitLine: { show: false },
          },
        ]
        : {
          type: 'value' as const,
          minInterval: 1,
          min: 0,
          axisLabel: { ...textStyle, formatter: '{value}' },
          splitLine: { lineStyle: { color: p.grid, type: 'dashed' as const } },
        },
      series: [
        ...runSeries.map((item) => ({
          name: item.label,
          type: 'bar' as const,
          stack: 'runs',
          yAxisIndex: 0,
          barMaxWidth: 26,
          itemStyle: { color: item.color },
          tooltip: {
            valueFormatter: (value: unknown) => (value == null ? '—' : `${String(value)} 次`),
          },
          data: data.trend.map((point) => point[item.key]),
        })),
        ...(hasRate
          ? [{
            name: '成功率',
            type: 'line' as const,
            yAxisIndex: 1,
            z: 6,
            symbol: 'circle',
            symbolSize: 6,
            itemStyle: { color: p.brand, borderColor: p.surface, borderWidth: 1.5 },
            lineStyle: { width: 2.2, color: p.brand },
            tooltip: {
              valueFormatter: (value: unknown) => (value == null ? '—' : `${String(value)}%`),
            },
            markLine: slaMarkLine,
            data: data.trend.map((point) => point.successRate),
          }]
          : []),
      ],
    }
  }

  return {
    animation,
    animationDuration: 250,
    textStyle,
    tooltip: {
      ...tooltipBase(p),
      trigger: 'axis',
      axisPointer: { type: mode === 'count' ? 'shadow' : 'line' },
      valueFormatter: (value) => (value == null ? '—' : mode === 'rate' ? `${value}%` : String(value)),
    },
    grid: { top: 16, left: 50, right: 16, bottom: 30 },
    xAxis: {
      type: 'category',
      boundaryGap: true,
      data: dates,
      axisLine: { lineStyle: { color: p.axis } },
      axisTick: { show: false },
      axisLabel: { ...textStyle, hideOverlap: true, margin: 12 },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      min: 0,
      max: mode === 'rate' ? 100 : undefined,
      axisLabel: { ...textStyle, formatter: mode === 'rate' ? '{value}%' : '{value}' },
      splitLine: { lineStyle: { color: p.grid, type: 'dashed' } },
    },
    series: mode === 'count'
      ? runSeries.map((item) => ({
        name: item.label,
        type: 'bar' as const,
        stack: 'runs',
        barMaxWidth: 28,
        itemStyle: { color: item.color },
        data: data.trend.map((point) => point[item.key]),
      }))
      : [{
        name: '成功率',
        type: 'line' as const,
        symbolSize: 6,
        itemStyle: { color: p.brand },
        lineStyle: { width: 2 },
        areaStyle: { color: withAlpha(p.brand, p.isDark ? 0.24 : 0.16) },
        markLine: slaMarkLine,
        data: data.trend.map((point) => point.successRate),
      }],
  }
}

/** Carbon / Spectrum S2 Thin-Ring Donut (<= 6 slices) with center KPI total for failure composition. */
export function overviewCategories(
  data: DailyOverviewData,
  p: ChartPalette,
  activeName?: string | null,
): EChartsOption {
  const categoryColors = getOverviewCategoryColors(p)
  const slices = buildFailureCategorySlices(data.categories, data.summary.failedCases)
  const total = data.summary.failedCases > 0
    ? data.summary.failedCases
    : slices.reduce((sum, item) => sum + item.count, 0)
  const activeSlice = activeName ? slices.find((item) => item.name === activeName) : undefined

  return {
    animation: !prefersReducedMotion(),
    animationDuration: 250,
    title: {
      left: 'center',
      top: 'center',
      text: activeSlice ? `${activeSlice.sharePercent}%` : total.toLocaleString('zh-CN'),
      subtext: activeSlice ? activeSlice.name : '失败用例',
      itemGap: 4,
      textStyle: {
        color: p.text,
        fontSize: 22,
        fontWeight: 600,
      },
      subtextStyle: {
        color: p.textTertiary,
        fontSize: 12,
      },
    },
    tooltip: {
      ...tooltipBase(p),
      trigger: 'item',
      confine: true,
      formatter: (params: unknown) => {
        const item = params as { name?: string; value?: number; color?: string }
        const val = typeof item.value === 'number' ? item.value : 0
        const pct = total > 0 ? Math.round((val / total) * 100) : 0
        const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${item.color ?? p.neutral};margin-right:6px;"></span>`
        return `<div>${dot}<strong>${item.name ?? ''}</strong></div><div style="margin-top:2px;">${val.toLocaleString('zh-CN')} 例（占 ${pct}%）</div>`
      },
    },
    series: [{
      name: '失败用例分类',
      type: 'pie',
      radius: ['62%', '84%'],
      center: ['50%', '50%'],
      avoidLabelOverlap: false,
      padAngle: 2,
      itemStyle: {
        borderRadius: 4,
        borderColor: p.surface,
        borderWidth: 2,
      },
      label: { show: false },
      labelLine: { show: false },
      emphasis: {
        scale: true,
        scaleSize: 4,
      },
      data: slices.map((item) => {
        const isDimmed = Boolean(activeName && activeName !== item.name)
        return {
          name: item.name,
          value: item.count,
          itemStyle: {
            color: categoryColors[item.name] ?? p.neutral,
            opacity: isDimmed ? 0.25 : 1,
          },
        }
      }),
    }],
  }
}

/** Vertical stacked columns per test suite with top total & resolution-rate callout. */
export function overviewProcessing(data: DailyOverviewData, p: ChartPalette): EChartsOption {
  const textStyle = axisText(p)
  const processingSeries = getProcessingSeries(p)
  const totals = data.processing.map((row) => {
    const total = row.resolved + row.unresolved + row.running + row.ended
    const resolvedPct = total > 0 ? Math.round((row.resolved / total) * 100) : 0
    return { total, resolvedPct }
  })
  const maxTotal = Math.max(1, ...totals.map((item) => item.total))

  return {
    animation: !prefersReducedMotion(),
    animationDuration: 250,
    textStyle,
    tooltip: {
      ...tooltipBase(p),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
    },
    grid: { top: 28, left: 40, right: 16, bottom: 26 },
    xAxis: {
      type: 'category',
      data: data.processing.map((item) => item.type),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: p.axis } },
      axisLabel: { color: p.textSecondary, fontSize: 12, fontWeight: 500, margin: 10 },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      min: 0,
      max: Math.ceil(maxTotal * 1.18),
      axisLabel: textStyle,
      splitLine: { lineStyle: { color: p.grid, type: 'dashed' } },
    },
    series: [
      ...processingSeries.map((item) => ({
        name: item.label,
        type: 'bar' as const,
        stack: 'processing',
        barMaxWidth: 42,
        itemStyle: { color: item.color },
        data: data.processing.map((row) => row[item.key]),
      })),
      {
        name: '汇总标注',
        type: 'scatter' as const,
        silent: true,
        symbolSize: 0,
        tooltip: { show: false },
        z: 10,
        label: {
          show: true,
          position: 'top' as const,
          distance: 6,
          color: p.textSecondary,
          fontSize: 11,
          fontWeight: 500,
          formatter: (params: unknown) => {
            const idx = (params as { dataIndex?: number }).dataIndex ?? 0
            const stat = totals[idx]
            if (!stat || stat.total === 0) return '0'
            return `${stat.total} 例 · 已解决 ${stat.resolvedPct}%`
          },
        },
        data: totals.map((item) => item.total),
      },
    ],
  }
}

export interface HardwareDistributionEntry {
  hardware: string
  enabled: number
  disabled: number
  count: number
  sharePercent: number
}

export function buildHardwareDistribution(
  hardware: DailyOverviewData['hardware'] | undefined,
): HardwareDistributionEntry[] {
  const sorted = [...(hardware ?? [])]
    .map((item) => ({ ...item, count: item.enabled + item.disabled }))
    .sort((a, b) => b.count - a.count || a.hardware.localeCompare(b.hardware))
  const total = sorted.reduce((sum, item) => sum + item.count, 0)
  return sorted.map((item) => ({
    ...item,
    sharePercent: total > 0 ? (item.count / total) * 100 : 0,
  }))
}

export interface RunDurationSample {
  id: string
  seconds: number
  startedAt?: string | null
  result?: string
}

function resolveRunOutcomeColor(result: string | undefined, p: ChartPalette): string {
  if (result === '成功') return p.success
  if (result === '失败') return p.danger
  if (result === '执行中' || result === '排队中') return p.warning
  if (result === '已取消' || result === '已跳过' || result === '未获取') return p.neutral
  return p.brand
}

/** Format run start time as a compact 2-line axis tick ("12-25\n06:02") so 11-digit IDs never clip. */
export function formatRunAxisLabel(sample: Pick<RunDurationSample, 'id' | 'startedAt'>): string {
  if (sample.startedAt) {
    const parsed = Date.parse(sample.startedAt)
    if (Number.isFinite(parsed)) {
      const formatted = formatShanghaiAxisDateTime(parsed)
      if (formatted) return `${formatted.datePart}\n${formatted.timePart}`
    }
  }
  const cleanId = String(sample.id)
  return cleanId.length > 6 ? `#…${cleanId.slice(-4)}` : `#${cleanId}`
}

/** Chronological vertical lollipop duration chart with horizontal average reference line. */
export function overviewRunDurations(
  samples: RunDurationSample[],
  formatDuration: (seconds: number) => string,
  p: ChartPalette,
): EChartsOption {
  const textStyle = axisText(p)
  const formatMinutes = (minutes: number) => formatDuration(Math.round(minutes * 60))
  const avgMinutes = samples.length
    ? samples.reduce((sum, item) => sum + item.seconds, 0) / samples.length / 60
    : 0
  const maxMinutes = samples.length
    ? Math.max(...samples.map((item) => item.seconds / 60), avgMinutes)
    : 0
  const useHoursAxis = maxMinutes >= 120
  const yMax = maxMinutes > 0 ? Math.ceil(maxMinutes * 1.18) : 60

  return {
    animation: !prefersReducedMotion(),
    animationDuration: 250,
    textStyle,
    tooltip: {
      ...tooltipBase(p),
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: p.grid, type: 'dashed' } },
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params]
        const first = list[0] as { dataIndex?: number } | undefined
        if (!first || typeof first.dataIndex !== 'number') return ''
        const sample = samples[first.dataIndex]
        if (!sample) return ''
        const parsedStart = sample.startedAt ? Date.parse(sample.startedAt) : Number.NaN
        const formattedStart = Number.isFinite(parsedStart) ? formatShanghaiAxisDateTime(parsedStart) : null
        const timeStr = formattedStart ? `${formattedStart.datePart} ${formattedStart.timePart}` : null
        const color = resolveRunOutcomeColor(sample.result, p)
        const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-right:6px;"></span>`
        const statusText = sample.result ? ` · ${sample.result}` : ''
        const metaLine = timeStr
          ? `<div style="color:${p.textTertiary};font-size:11px;margin-top:2px;">开始：${timeStr} · Run #${sample.id}</div>`
          : `<div style="color:${p.textTertiary};font-size:11px;margin-top:2px;">Run #${sample.id}</div>`
        return [
          `<div>${dot}<strong>${formatDuration(sample.seconds)}</strong>${statusText}</div>`,
          metaLine,
        ].join('')
      },
    },
    grid: { top: 32, left: 54, right: 24, bottom: 42 },
    xAxis: {
      type: 'category',
      data: samples.map((item) => formatRunAxisLabel(item)),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: p.axis } },
      axisLabel: {
        ...textStyle,
        lineHeight: 15,
        margin: 10,
      },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: yMax,
      axisLabel: {
        ...textStyle,
        formatter: (value: number) => {
          if (value === 0) return '0'
          if (useHoursAxis) {
            const hrs = value / 60
            return Number.isInteger(hrs) ? `${hrs}h` : `${hrs.toFixed(1)}h`
          }
          return `${Math.round(value)}m`
        },
      },
      splitLine: { lineStyle: { color: p.grid, type: 'dashed' } },
    },
    series: [
      {
        name: '耗时柱杆',
        type: 'bar',
        barWidth: 4,
        z: 2,
        tooltip: { show: false },
        data: samples.map((item) => ({
          value: item.seconds / 60,
          itemStyle: {
            color: withAlpha(resolveRunOutcomeColor(item.result, p), p.isDark ? 0.55 : 0.45),
            borderRadius: [2, 2, 0, 0],
          },
        })),
      },
      {
        name: '耗时',
        type: 'scatter',
        symbolSize: 12,
        z: 5,
        label: {
          show: true,
          position: 'top',
          distance: 8,
          color: p.text,
          fontSize: 12,
          fontWeight: 500,
          formatter: ({ value }) => (typeof value === 'number' ? formatMinutes(value) : '—'),
        },
        markLine: samples.length > 0
          ? {
            silent: true,
            symbol: ['none', 'none'] as [string, string],
            lineStyle: { color: p.brand, type: 'dashed' as const, width: 1.5 },
            label: {
              show: true,
              position: 'insideEndTop' as const,
              formatter: `均值 ${formatMinutes(avgMinutes)}`,
              color: p.brand,
              fontSize: 11,
              fontWeight: 600,
              backgroundColor: p.surface,
              padding: [2, 6],
              borderRadius: 3,
            },
            data: [{ yAxis: avgMinutes }],
          }
          : undefined,
        data: samples.map((item) => ({
          value: item.seconds / 60,
          itemStyle: {
            color: resolveRunOutcomeColor(item.result, p),
            borderColor: p.surface,
            borderWidth: 2,
          },
        })),
      },
    ],
  }
}
