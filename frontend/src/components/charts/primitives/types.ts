export type VizTone =
  | 'brand'
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'merged'
  | 'neutral'

export type ScoreItemTone = Exclude<VizTone, 'neutral'>

export type BulletTone = ScoreItemTone | 'auto'

export type WhiskerTone = 'brand' | 'success' | 'warning' | 'danger'

export type SparklineTone = 'brand' | 'success' | 'warning' | 'danger' | 'info'

export type GeometricStatus =
  | 'verified'
  | 'supported'
  | 'partial'
  | 'experimental'
  | 'unsupported'
  | 'conflict'
  | 'untested'
  | 'empty'

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

export function roundCoord(value: number): number {
  return Math.round(value * 100) / 100
}

export function resolveScoreTone(
  score: number | null | undefined,
  max: number,
  thresholds: [number, number],
): VizTone {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return 'neutral'
  }
  const safeMax = max > 0 && Number.isFinite(max) ? max : 100
  const low = Math.min(thresholds[0], thresholds[1])
  const high = Math.max(thresholds[0], thresholds[1])
  const clamped = clamp(score, 0, safeMax)
  if (clamped < low) return 'danger'
  if (clamped < high) return 'warning'
  return 'success'
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 100 || Number.isInteger(value)) {
    return Math.round(value).toString()
  }
  return Number(value.toFixed(1)).toString()
}

/**
 * Picks crisp foreground ink (`#ffffff` vs `#0f172a`) for concrete hex / rgb()
 * fills so inline percentage labels meet WCAG contrast in both Light & realDark.
 * Falls back to `var(--on-accent, #ffffff)` for CSS custom property fills.
 */
export function pickContrastInk(color: string): string {
  const rgb = parseConcreteRgb(color)
  if (!rgb) return 'var(--on-accent, #ffffff)'
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return luminance > 0.32 ? '#0f172a' : '#ffffff'
}

function parseConcreteRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim()
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const expanded = hex.slice(0, 3).split('').map((ch) => ch + ch).join('')
      const n = Number.parseInt(expanded, 16)
      return Number.isNaN(n) ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    }
    if (hex.length === 6 || hex.length === 8) {
      const n = Number.parseInt(hex.slice(0, 6), 16)
      return Number.isNaN(n) ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    }
    return null
  }
  const match = trimmed.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i)
  if (!match) return null
  return [
    clamp(Number.parseFloat(match[1]), 0, 255),
    clamp(Number.parseFloat(match[2]), 0, 255),
    clamp(Number.parseFloat(match[3]), 0, 255),
  ]
}
