import type { CSSProperties } from 'react'
import './primitives.css'
import { clamp, roundCoord, type BulletTone, type VizTone } from './types'

export interface BulletTrackProps {
  /** Primary metric value. */
  value: number
  /** Scale maximum / capacity ceiling (default 100). */
  max?: number
  /** Optional target / SLA reference line in the same unit as `value`. */
  target?: number
  /** Optional subtle reference ticks along the `0..max` track (e.g. `[60, 80]`). */
  ticks?: number[]
  /** Explicit overflow beyond `max` (e.g. queued jobs/cards past 100% capacity). */
  overhang?: number
  /** Compact badge label for overhang (e.g. `+14q`). */
  overhangLabel?: string
  /** Semantic tone; `'auto'` resolves via overhang / target / 60-80 thresholds. Default `'brand'`. */
  tone?: BulletTone
  /** Track height in px (default 8). */
  height?: number
  /** Optional visible label above the track. */
  label?: string
  /** Accessible label for screen readers. */
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

function resolveBulletTone(
  tone: BulletTone,
  value: number,
  safeMax: number,
  target: number | undefined,
  effectiveOverhang: number,
): VizTone {
  if (tone !== 'auto') return tone
  if (effectiveOverhang > 0) return 'danger'
  if (target !== undefined && Number.isFinite(target) && target > 0) {
    if (value >= target) return 'success'
    if (value >= target * 0.75) return 'warning'
    return 'danger'
  }
  const pct = (clamp(value, 0, safeMax) / safeMax) * 100
  if (pct >= 80) return 'success'
  if (pct >= 60) return 'warning'
  return 'danger'
}

export function BulletTrack({
  value,
  max = 100,
  target,
  ticks,
  overhang,
  overhangLabel,
  tone = 'brand',
  height = 8,
  label,
  ariaLabel,
  className,
  style,
}: BulletTrackProps) {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 100
  const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0
  const explicitOverhang = overhang !== undefined && Number.isFinite(overhang) ? Math.max(0, overhang) : 0
  const implicitOverhang = Math.max(0, safeValue - safeMax)
  const effectiveOverhang = explicitOverhang > 0 ? explicitOverhang : implicitOverhang
  const hasOverhang = effectiveOverhang > 0

  const fillPct = roundCoord((clamp(safeValue, 0, safeMax) / safeMax) * 100)
  const targetPct =
    target !== undefined && Number.isFinite(target) && target >= 0
      ? roundCoord((clamp(target, 0, safeMax) / safeMax) * 100)
      : null

  const validTicks = (ticks ?? [])
    .filter((t) => Number.isFinite(t) && t > 0 && t < safeMax)
    .map((t) => ({ value: t, pct: roundCoord((t / safeMax) * 100) }))

  const resolvedTone = resolveBulletTone(tone, safeValue, safeMax, target, effectiveOverhang)
  const trackHeight = Number.isFinite(height) && height > 0 ? height : 8
  const overhangFlex = hasOverhang ? roundCoord(clamp(effectiveOverhang / safeMax, 0.1, 0.38)) : 0
  const accessibleName = ariaLabel ?? label ?? '阈值进度条'
  const valueText = hasOverhang
    ? `${safeValue} / ${safeMax} (${overhangLabel ?? `+${effectiveOverhang}`})`
    : `${safeValue} / ${safeMax}`

  return (
    <div
      className={className ? `viz-bullet ${className}` : 'viz-bullet'}
      data-viz-tone={resolvedTone}
      style={style}
    >
      {label ? <span className="viz-bullet__label">{label}</span> : null}
      <div className="viz-bullet__row">
        <div
          className={hasOverhang ? 'viz-bullet__shell viz-bullet__shell--overhang' : 'viz-bullet__shell'}
          role="meter"
          aria-label={accessibleName}
          aria-valuemin={0}
          aria-valuemax={safeMax}
          aria-valuenow={roundCoord(safeValue)}
          aria-valuetext={valueText}
        >
          <div className="viz-bullet__track" style={{ height: trackHeight }}>
            {validTicks.map((tick) => (
              <span
                key={tick.value}
                className="viz-bullet__tick"
                style={{ left: `${tick.pct}%` }}
                aria-hidden="true"
              />
            ))}
            {fillPct > 0 ? (
              <span
                className="viz-bullet__fill"
                style={{ width: `${fillPct}%` }}
                aria-hidden="true"
              />
            ) : null}
            {targetPct !== null ? (
              <span
                className="viz-bullet__target"
                style={{ left: `${targetPct}%` }}
                title={`目标 ${target}`}
                aria-hidden="true"
              />
            ) : null}
          </div>
          {hasOverhang ? (
            <>
              <span className="viz-bullet__cap-divider" aria-hidden="true" />
              <span
                className="viz-bullet__overhang"
                style={{ flex: `${overhangFlex} 0 0`, height: trackHeight }}
                title={overhangLabel ? `超出容量 ${overhangLabel}` : `超出容量 +${effectiveOverhang}`}
                aria-hidden="true"
              />
            </>
          ) : null}
        </div>
        {hasOverhang && overhangLabel ? (
          <span className="viz-bullet__overhang-label">{overhangLabel}</span>
        ) : null}
      </div>
    </div>
  )
}
