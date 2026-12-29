import type { CSSProperties } from 'react'
import './primitives.css'
import { clamp, formatCompactNumber, roundCoord, type WhiskerTone } from './types'

export interface RangeWhiskerProps {
  /** Lower bound of the item's range. */
  min: number
  /** Central value (median / mean / P50). */
  mid: number
  /** Upper bound of the item's range (P90 / max). */
  max: number
  /** Shared minimum across sibling rows (defaults to `min`). */
  domainMin?: number
  /** Shared maximum across sibling rows (defaults to `max`). */
  domainMax?: number
  /** Custom numeric formatter (default compact number). */
  format?: (value: number) => string
  /** Semantic tone (default `'brand'`). */
  tone?: WhiskerTone
  /** SVG width in px (default 120). */
  width?: number
  /** Render compact `min / mid / max` tabular labels beneath the whisker (default `true`). */
  showLabels?: boolean
  /** Accessible label override. */
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

const SVG_HEIGHT = 18
const MID_Y = 9
const PAD_X = 6

export function RangeWhisker({
  min,
  mid,
  max,
  domainMin,
  domainMax,
  format = formatCompactNumber,
  tone = 'brand',
  width = 120,
  showLabels = true,
  ariaLabel,
  className,
  style,
}: RangeWhiskerProps) {
  const safeMin = Number.isFinite(min) ? min : 0
  const safeMax = Number.isFinite(max) ? max : safeMin
  const lo = Math.min(safeMin, safeMax)
  const hi = Math.max(safeMin, safeMax)
  const center = clamp(Number.isFinite(mid) ? mid : (lo + hi) / 2, lo, hi)

  const rawDomainMin = domainMin !== undefined && Number.isFinite(domainMin) ? Math.min(domainMin, lo) : lo
  const rawDomainMax = domainMax !== undefined && Number.isFinite(domainMax) ? Math.max(domainMax, hi) : hi
  const span = rawDomainMax - rawDomainMin

  const svgWidth = Number.isFinite(width) && width >= 40 ? Math.round(width) : 120
  const innerWidth = Math.max(1, svgWidth - PAD_X * 2)

  const toX = (value: number) => {
    if (span <= 0) return roundCoord(svgWidth / 2)
    return roundCoord(PAD_X + ((clamp(value, rawDomainMin, rawDomainMax) - rawDomainMin) / span) * innerWidth)
  }

  const xLo = toX(lo)
  const xMid = toX(center)
  const xHi = toX(hi)

  const minLabel = format(lo)
  const midLabel = format(center)
  const maxLabel = format(hi)
  const summaryTitle = `最小 ${minLabel} · 中位/均值 ${midLabel} · 最大 ${maxLabel}`

  return (
    <div
      className={className ? `viz-whisker ${className}` : 'viz-whisker'}
      data-viz-tone={tone}
      style={{ width: svgWidth, ...style }}
      title={summaryTitle}
      role="img"
      aria-label={ariaLabel ?? summaryTitle}
    >
      <svg
        className="viz-whisker__svg"
        width={svgWidth}
        height={SVG_HEIGHT}
        viewBox={`0 0 ${svgWidth} ${SVG_HEIGHT}`}
        aria-hidden="true"
      >
        <line
          className="viz-whisker__rail"
          x1={PAD_X}
          y1={MID_Y}
          x2={svgWidth - PAD_X}
          y2={MID_Y}
        />
        {xHi > xLo ? (
          <line
            className="viz-whisker__span"
            x1={xLo}
            y1={MID_Y}
            x2={xHi}
            y2={MID_Y}
          />
        ) : null}
        <line className="viz-whisker__cap" x1={xLo} y1={5.5} x2={xLo} y2={12.5} />
        <line className="viz-whisker__cap" x1={xHi} y1={5.5} x2={xHi} y2={12.5} />
        <circle className="viz-whisker__mid" cx={xMid} cy={MID_Y} r={3.5} />
      </svg>
      {showLabels ? (
        <div className="viz-whisker__labels">
          <span className="viz-whisker__label-bound">{minLabel}</span>
          <span className="viz-whisker__label-mid">{midLabel}</span>
          <span className="viz-whisker__label-bound">{maxLabel}</span>
        </div>
      ) : null}
    </div>
  )
}
