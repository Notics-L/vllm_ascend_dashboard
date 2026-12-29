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
  /** Ordered categorical series colors (brand first, then harmonized Ascend Tech hues). */
  series: string[]
  brand: string
  brandSoft: string
  success: string
  successInk: string
  warning: string
  warningInk: string
  danger: string
  dangerInk: string
  merged: string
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

const LIGHT_HUES = ['#0d9488', '#4f6bed', '#d97b00', '#e02e3d', '#1496e6', '#64748b']
const DARK_HUES = ['#2dd4bf', '#7c9bff', '#fbbf24', '#fb6473', '#38bdf8', '#94a3b8']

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
  const brand = t('var(--brand-600)', isDark ? '#5da0ff' : '#1668dc')
  const success = t('var(--success-fill)', isDark ? '#34d399' : '#0e9f64')
  const successInk = t('var(--success-ink)', isDark ? '#6ee7b7' : '#0a784b')
  const warning = t('var(--warning-fill)', isDark ? '#fbbf24' : '#d97b00')
  const warningInk = t('var(--warning-ink)', isDark ? '#fcd34d' : '#a65300')
  const danger = t('var(--danger-fill)', isDark ? '#fb6473' : '#e02e3d')
  const dangerInk = t('var(--danger-ink)', isDark ? '#fda4af' : '#b91c2b')
  const merged = t('var(--merged-fill)', isDark ? '#7c9bff' : '#4f6bed')
  const textTertiary = t('var(--text-tertiary)', isDark ? '#93a6c4' : '#64748b')
  const surface = t('var(--surface-raised)', isDark ? '#192538' : '#ffffff')
  const hues = (isDark ? DARK_HUES : LIGHT_HUES)
  return {
    isDark,
    series: [brand, ...hues],
    brand,
    brandSoft: t('color-mix(in oklab, var(--brand-600) 18%, transparent)', 'rgba(22, 104, 220, 0.18)'),
    success,
    successInk,
    warning,
    warningInk,
    danger,
    dangerInk,
    merged,
    info: t('var(--info-fill)', isDark ? '#38bdf8' : '#1496e6'),
    neutral: t('var(--neutral-fill)', isDark ? '#94a3b8' : '#64748b'),
    grid: t('color-mix(in oklab, var(--border-subtle) 80%, transparent)', isDark ? 'rgba(255,255,255,0.08)' : '#e2e9f2'),
    axis: t('var(--border-strong)', isDark ? 'rgba(255,255,255,0.22)' : '#cbd5e1'),
    text: t('var(--text-primary)', isDark ? '#eef4ff' : '#12233f'),
    textSecondary: t('var(--text-secondary)', isDark ? '#c1cfe5' : '#415575'),
    textTertiary,
    surface,
    tooltipBg: surface,
    tooltipBorder: t('var(--border-subtle)', isDark ? 'rgba(255,255,255,0.11)' : '#e2e9f2'),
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
