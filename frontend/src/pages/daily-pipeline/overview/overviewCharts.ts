import type { EChartsOption } from 'echarts'
import type { DailyOverviewData } from '../../../types/dailyPipeline'
import type { ChartPalette } from '../../../utils/chartPalette'

const axisText = (p: ChartPalette) => ({ color: p.textTertiary, fontSize: 12 })

function withAlpha(color: string, alpha: number): string {
  const m = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(color)
  if (m) return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})`
  return color
}

const tooltipBase = (p: ChartPalette) => ({
  backgroundColor: p.tooltipBg,
  borderColor: p.tooltipBorder,
  borderWidth: 1,
  textStyle: { color: p.text, fontSize: 12 },
})

export const getOverviewCategoryColors = (p: ChartPalette): Record<string, string> => ({
  代码问题: p.brand,
  版本配套问题: p.series[2],
  环境问题: p.series[1],
  未分类: p.neutral,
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

export function overviewMini(data: DailyOverviewData, mode: 'count' | 'rate', p: ChartPalette): EChartsOption {
  return {
    animationDuration: 200, grid: { left: 5, right: 5, top: 4, bottom: 2 },
    xAxis: { type: 'category', show: false, boundaryGap: mode === 'count', data: data.trend.map((point) => point.date) },
    yAxis: { type: 'value', show: false, min: 0, max: mode === 'rate' ? 100 : undefined },
    tooltip: { ...tooltipBase(p), trigger: 'axis', axisPointer: { type: 'none' },
      valueFormatter: (value) => value == null ? '—' : mode === 'rate' ? `${value}%` : String(value) },
    series: mode === 'count' ? [{ name: '执行次数', type: 'bar', barMaxWidth: 10, itemStyle: { color: p.info, borderRadius: [2, 2, 0, 0] }, data: data.trend.map((point) => point.success + point.failed + point.running + point.other) }] :
      [{ name: '成功率', type: 'line', symbolSize: 5, itemStyle: { color: p.success }, lineStyle: { width: 2 }, areaStyle: { color: withAlpha(p.success, p.isDark ? 0.24 : 0.16) }, data: data.trend.map((point) => point.successRate) }],
  }
}

export function overviewTrend(data: DailyOverviewData, mode: 'count' | 'rate', p: ChartPalette): EChartsOption {
  const textStyle = axisText(p)
  const runSeries = getRunSeries(p)
  return {
    animationDuration: 250, textStyle,
    tooltip: { ...tooltipBase(p), trigger: 'axis', axisPointer: { type: mode === 'count' ? 'shadow' : 'line' },
      valueFormatter: (value) => value == null ? '—' : mode === 'rate' ? `${value}%` : String(value) },
    grid: { top: 16, left: 50, right: 16, bottom: 30 },
    xAxis: { type: 'category', boundaryGap: true, data: data.trend.map((point) => point.date.slice(5)),
      axisLine: { lineStyle: { color: p.axis } }, axisTick: { show: false }, axisLabel: { ...textStyle, hideOverlap: true, margin: 12 } },
    yAxis: { type: 'value', minInterval: 1, min: 0, max: mode === 'rate' ? 100 : undefined,
      axisLabel: { ...textStyle, formatter: mode === 'rate' ? '{value}%' : '{value}' }, splitLine: { lineStyle: { color: p.grid, type: 'dashed' } } },
    series: mode === 'count'
      ? runSeries.map((item) => ({ name: item.label, type: 'bar', stack: 'runs', barMaxWidth: 28,
        itemStyle: { color: item.color }, data: data.trend.map((point) => point[item.key]) }))
      : [{ name: '成功率', type: 'line', symbolSize: 6, itemStyle: { color: p.brand }, lineStyle: { width: 2 },
        areaStyle: { color: withAlpha(p.brand, p.isDark ? 0.24 : 0.16) }, data: data.trend.map((point) => point.successRate) }],
  }
}

export function overviewCategories(data: DailyOverviewData, p: ChartPalette): EChartsOption {
  const textStyle = axisText(p)
  const categoryColors = getOverviewCategoryColors(p)
  return {
    animationDuration: 250, textStyle,
    tooltip: { ...tooltipBase(p), trigger: 'item', formatter: '{b}：{c}（{d}%）' },
    title: { text: String(data.summary.failedCases), subtext: '失败用例', left: 'center', top: '35%', itemGap: 6,
      textStyle: { color: p.text, fontSize: 30, fontWeight: 500 }, subtextStyle: textStyle },
    series: [{ type: 'pie', radius: ['60%', '77%'], center: ['50%', '49%'], label: { show: false },
      itemStyle: { borderColor: p.surface, borderWidth: 3, borderRadius: 4 }, emphasis: { scaleSize: 3 },
      data: data.categories.map((item) => ({ name: item.name, value: item.count, itemStyle: { color: categoryColors[item.name] ?? p.neutral } })) }],
  }
}

export function overviewProcessing(data: DailyOverviewData, p: ChartPalette): EChartsOption {
  const textStyle = axisText(p)
  const processingSeries = getProcessingSeries(p)
  return {
    animationDuration: 250, textStyle,
    tooltip: { ...tooltipBase(p), trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { top: 10, left: 66, right: 12, bottom: 24 },
    xAxis: { type: 'value', minInterval: 1, axisLabel: textStyle, splitLine: { lineStyle: { color: p.grid, type: 'dashed' } } },
    yAxis: { type: 'category', inverse: true, data: data.processing.map((item) => item.type),
      axisTick: { show: false }, axisLine: { show: false }, axisLabel: textStyle },
    series: processingSeries.map((item) => ({ name: item.label, type: 'bar', stack: 'processing', barMaxWidth: 18,
      itemStyle: { color: item.color }, data: data.processing.map((row) => row[item.key]) })),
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

export function overviewRunDurations(
  samples: { id: string; seconds: number }[],
  formatDuration: (seconds: number) => string,
  p: ChartPalette,
): EChartsOption {
  const textStyle = axisText(p)
  const formatMinutes = (minutes: number) => formatDuration(Math.round(minutes * 60))

  return {
    animationDuration: 250, textStyle,
    tooltip: { ...tooltipBase(p), trigger: 'axis', axisPointer: { type: 'shadow' },
      valueFormatter: (value) => typeof value === 'number' ? formatMinutes(value) : '—' },
    grid: { top: 8, left: 0, right: 72, bottom: 0, containLabel: true },
    xAxis: { type: 'value', minInterval: 1, min: 0, axisLabel: { ...textStyle, formatter: '{value} 分' },
      splitLine: { lineStyle: { color: p.grid, type: 'dashed' } } },
    yAxis: { type: 'category', inverse: true, data: samples.map((item) => item.id),
      axisTick: { show: false }, axisLine: { show: false }, axisLabel: textStyle },
    series: [{
      name: '耗时', type: 'bar', barMaxWidth: 18,
      itemStyle: { color: p.brand, borderRadius: [0, 4, 4, 0] },
      label: { show: true, position: 'right', distance: 8, color: p.text,
        formatter: ({ value }) => typeof value === 'number' ? formatMinutes(value) : '—' },
      data: samples.map((item) => item.seconds / 60),
    }],
  }
}
