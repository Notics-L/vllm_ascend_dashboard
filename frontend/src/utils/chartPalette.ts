import { useSyncExternalStore, type CSSProperties } from 'react'

/**
 * Theme-aware chart palette resolved from the workspace CSS tokens.
 *
 * Canvas (ECharts) and SVG (Recharts) charts cannot consume `var(--token)` /
 * `color-mix()` reliably, so tokens are resolved to concrete `rgb()/rgba()`
 * strings here and re-resolved whenever the workspace theme or accent changes.
 */
export interface ChartPalette {
  isDark: boolean
  /** Ordered categorical series colors (brand first, then harmonized hues). */
  series: string[]
  brand: string
  brandSoft: string
  success: string
  warning: string
  danger: string
  info: string
  neutral: string
  /** Gridlines / split lines. */
  grid: string
  /** Axis lines & ticks. */
  axis: string
  text: string
  textSecondary: string
  textTertiary: string
  surface: string
  tooltipBg: string
  tooltipBorder: string
}

const LIGHT_HUES = ['#0f8b8d', '#7a5af8', '#d9822b', '#c2417a', '#3b7d4f', '#5b6b85']
const DARK_HUES = ['#4fd1c5', '#a996ff', '#f6ad55', '#f38bb8', '#7fd49a', '#9fb0cc']

let probe: HTMLSpanElement | null = null
let ctx: CanvasRenderingContext2D | null = null

function resolveColor(expr: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback
  try {
    if (!probe || !probe.isConnected) {
      probe = document.createElement('span')
      probe.setAttribute('aria-hidden', 'true')
      probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;'
      document.body.appendChild(probe)
    }
    probe.style.color = fallback
    probe.style.color = expr
    const computed = getComputedStyle(probe).color
    if (!ctx) {
      const canvas = document.createElement('canvas')
      canvas.width = 1
      canvas.height = 1
      ctx = canvas.getContext('2d', { willReadFrequently: true })
    }
    if (!ctx) return computed || fallback
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = fallback
    ctx.fillStyle = computed
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
    return a >= 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`
  } catch {
    return fallback
  }
}

function build(): ChartPalette {
  const isDark = typeof document !== 'undefined'
    && document.documentElement.dataset.workspaceTheme === 'realDark'
  const t = (expr: string, fallback: string) => resolveColor(expr, fallback)
  const brand = t('var(--brand-600)', isDark ? '#6ea8ff' : '#1163d8')
  const success = t('var(--status-success)', isDark ? '#5addbb' : '#107451')
  const warning = t('var(--status-warning)', isDark ? '#ffbf71' : '#a85a06')
  const danger = t('var(--status-danger)', isDark ? '#ff8995' : '#c53748')
  const textTertiary = t('var(--text-tertiary)', isDark ? '#a1b2cf' : '#64748d')
  const surface = t('var(--surface-raised)', isDark ? '#1d293e' : '#ffffff')
  const hues = (isDark ? DARK_HUES : LIGHT_HUES)
  return {
    isDark,
    series: [brand, ...hues],
    brand,
    brandSoft: t('color-mix(in srgb, var(--brand-600) 18%, transparent)', 'rgba(17, 99, 216, 0.18)'),
    success,
    warning,
    danger,
    info: t('var(--brand-500)', isDark ? '#8dbbff' : '#3484f2'),
    neutral: textTertiary,
    grid: t('color-mix(in srgb, var(--border-subtle) 80%, transparent)', isDark ? 'rgba(255,255,255,0.08)' : '#e3e9f1'),
    axis: t('var(--border-strong)', isDark ? 'rgba(255,255,255,0.22)' : '#cbd5e1'),
    text: t('var(--text-primary)', isDark ? '#f0f5ff' : '#0f172a'),
    textSecondary: t('var(--text-secondary)', isDark ? '#c4d2e8' : '#415575'),
    textTertiary,
    surface,
    tooltipBg: surface,
    tooltipBorder: t('var(--border-subtle)', isDark ? 'rgba(255,255,255,0.11)' : '#e3e9f1'),
  }
}

const paletteCache = new Map<string, ChartPalette>()
let cached: ChartPalette | null = null
let cachedKey = ''
let observedKey = ''
let pendingRafId: number | null = null

function themeKey() {
  if (typeof document === 'undefined') return ''
  const root = document.documentElement
  const workspaceTheme = root.dataset.workspaceTheme ?? ''
  const accent = root.style.getPropertyValue('--accent-base').trim()
  return `${workspaceTheme}|${accent}`
}

function getOrBuildPalette(key: string): ChartPalette {
  const existing = paletteCache.get(key)
  if (existing) return existing
  const built = build()
  paletteCache.set(key, built)
  return built
}

const listeners = new Set<() => void>()
let observer: MutationObserver | null = null

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!observer && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    observedKey = themeKey()
    observer = new MutationObserver(() => {
      // Ignore unrelated inline style mutations on <html> when neither theme nor accent changed.
      if (themeKey() === observedKey) return
      if (pendingRafId !== null) return
      // Wait a frame so stylesheet-driven tokens have settled.
      pendingRafId = requestAnimationFrame(() => {
        pendingRafId = null
        const settledKey = themeKey()
        if (settledKey === observedKey) return
        observedKey = settledKey
        cached = getOrBuildPalette(settledKey)
        cachedKey = settledKey
        listeners.forEach(fn => fn())
      })
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-workspace-theme', 'style'] })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      if (pendingRafId !== null) {
        cancelAnimationFrame(pendingRafId)
        pendingRafId = null
      }
      if (observer) {
        observer.disconnect()
        observer = null
      }
    }
  }
}

export function getChartPalette(): ChartPalette {
  const key = themeKey()
  if (!cached || key !== cachedKey) {
    cached = getOrBuildPalette(key)
    cachedKey = key
  }
  return cached
}

/** React hook: returns the resolved palette and re-renders on theme/accent changes. */
export function useChartPalette(): ChartPalette {
  return useSyncExternalStore(subscribe, getChartPalette, getChartPalette)
}

/** Shared Recharts tooltip `contentStyle` derived from a palette. */
export function chartTooltipStyle(p: ChartPalette): CSSProperties {
  return {
    background: p.tooltipBg,
    border: `1px solid ${p.tooltipBorder}`,
    borderRadius: 10,
    boxShadow: p.isDark ? '0 10px 28px rgba(3, 8, 20, 0.45)' : '0 10px 28px rgba(15, 23, 42, 0.10)',
    color: p.text,
  }
}
