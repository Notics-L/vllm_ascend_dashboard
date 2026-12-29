import { theme } from 'antd'
import { useMemo } from 'react'

/**
 * Shared chart look for the 质量 / 资源 / 管理 pages (Recharts + ECharts).
 * Colors are derived from the live AntD token so they follow the selected
 * accent color and the Light / realDark workspace theme.
 */
/* Unified Ascend Tech categorical palette (mirrors docs/current/color-design-spec.md & utils/chartPalette.ts) */
export const LIGHT_SERIES = ['#1668dc', '#0d9488', '#4f6bed', '#d97b00', '#e02e3d', '#1496e6', '#64748b'] as const
export const DARK_SERIES = ['#5da0ff', '#2dd4bf', '#7c9bff', '#fbbf24', '#fb6473', '#38bdf8', '#94a3b8'] as const

export interface ChartTheme {
  isDark: boolean
  /** Brand accent (follows the user's palette choice). */
  primary: string
  /** Soft brand fill for areas / bars backgrounds. */
  primarySoft: string
  success: string
  warning: string
  danger: string
  /** Info / in-progress fill decoupled from user brand accent. */
  info: string
  /** Merged / archived fill. */
  merged: string
  /** Neutral series color aligned with --neutral-fill (skipped / cancelled / other). */
  neutral: string
  /** Categorical palette: brand first, then calm harmonised hues. */
  series: string[]
  text: string
  textSecondary: string
  axisLine: string
  grid: string
  tooltipBg: string
  tooltipBorder: string
  surface: string
}

export function useChartTheme(): ChartTheme {
  const { token } = theme.useToken()
  // darkAlgorithm produces a light text color; use that as the theme probe.
  const isDark = isLightColor(token.colorText)
  return useMemo(() => {
    const base = isDark ? DARK_SERIES : LIGHT_SERIES
    return {
      isDark,
      primary: token.colorPrimary,
      primarySoft: token.colorPrimaryBg,
      success: token.colorSuccess,
      warning: token.colorWarning,
      danger: token.colorError,
      info: isDark ? '#38bdf8' : '#1496e6',
      merged: isDark ? '#7c9bff' : '#4f6bed',
      neutral: isDark ? '#94a3b8' : '#64748b',
      series: [token.colorPrimary, ...base.slice(1)],
      text: token.colorText,
      textSecondary: token.colorTextSecondary,
      axisLine: token.colorBorder,
      grid: token.colorSplit,
      tooltipBg: token.colorBgElevated,
      tooltipBorder: token.colorBorderSecondary,
      surface: token.colorBgContainer,
    }
  }, [isDark, token])
}

/** Props for a Recharts `<Tooltip>` that match the workspace surface. */
export function rechartsTooltipProps(t: ChartTheme) {
  return {
    contentStyle: {
      background: t.tooltipBg,
      border: `1px solid ${t.tooltipBorder}`,
      borderRadius: 10,
      boxShadow: t.isDark ? '0 10px 28px rgba(0, 0, 0, 0.4)' : '0 10px 28px rgba(18, 35, 63, 0.1)',
      color: t.text,
    },
    labelStyle: { color: t.text },
    itemStyle: { color: t.textSecondary },
    cursor: { fill: t.isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(18, 35, 63, 0.04)' },
  }
}

/** Shared Recharts axis / grid props. */
export function rechartsAxisProps(t: ChartTheme) {
  return {
    tick: { fill: t.textSecondary },
    axisLine: { stroke: t.axisLine },
    tickLine: false as const,
  }
}

export function rechartsGridProps(t: ChartTheme) {
  return { stroke: t.grid, strokeDasharray: '3 4', vertical: false }
}

/** Base ECharts option fragments (merge into your option). */
export function echartsBase(t: ChartTheme) {
  return {
    color: t.series,
    textStyle: { color: t.textSecondary },
    tooltip: {
      backgroundColor: t.tooltipBg,
      borderColor: t.tooltipBorder,
      borderWidth: 1,
      textStyle: { color: t.text },
      extraCssText: `border-radius: 10px; box-shadow: ${t.isDark ? '0 10px 28px rgba(0,0,0,.4)' : '0 10px 28px rgba(18,35,63,.1)'};`,
    },
    legend: { textStyle: { color: t.textSecondary }, icon: 'roundRect', itemWidth: 10, itemHeight: 10 },
  }
}

export function echartsAxis(t: ChartTheme) {
  return {
    axisLine: { lineStyle: { color: t.axisLine } },
    axisTick: { show: false },
    axisLabel: { color: t.textSecondary },
    splitLine: { lineStyle: { color: t.grid, type: 'dashed' as const } },
  }
}

function isLightColor(color: string): boolean {
  const rgb = parseColor(color)
  if (!rgb) return false
  const [r, g, b] = rgb
  return (r * 299 + g * 587 + b * 114) / 1000 > 140
}

function parseColor(color: string): [number, number, number] | null {
  const value = color.trim()
  if (value.startsWith('#')) {
    const hex = value.slice(1)
    const full = hex.length === 3 || hex.length === 4 ? hex.slice(0, 3).split('').map(c => c + c).join('') : hex.slice(0, 6)
    const n = Number.parseInt(full, 16)
    return Number.isNaN(n) ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const match = value.match(/rgba?\(([^)]+)\)/)
  if (!match) return null
  const [r, g, b] = match[1].split(',').map(part => Number.parseFloat(part))
  return [r, g, b]
}
