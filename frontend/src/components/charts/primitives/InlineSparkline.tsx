import { useId, type CSSProperties } from 'react'
import './primitives.css'
import { roundCoord, type SparklineTone } from './types'

export interface InlineSparklineProps {
  /** Primary numeric series in chronological order. */
  values: number[]
  /** Optional comparison series rendered as a dashed reference line on the same Y domain. */
  compareValues?: number[]
  /** Semantic tone (default `'brand'`). */
  tone?: SparklineTone
  /** SVG width in px (default 76). */
  width?: number
  /** SVG height in px (default 26). */
  height?: number
  /** Render a subtle translucent area wash beneath the primary stroke (default `true`). */
  filled?: boolean
  /** Render a crisp dot on the latest data point (default `true`). */
  showEndDot?: boolean
  /** Accessible label for screen readers (when omitted, treated as decorative). */
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

interface Point {
  x: number
  y: number
}

const PAD_X = 3
const PAD_Y = 3.5

function buildPoints(
  series: number[],
  svgWidth: number,
  svgHeight: number,
  domainMin: number,
  domainMax: number,
): Point[] {
  const validEntries: Array<{ idx: number; val: number }> = []
  series.forEach((val, idx) => {
    if (Number.isFinite(val)) validEntries.push({ idx, val })
  })
  if (validEntries.length === 0) return []

  const innerW = Math.max(1, svgWidth - PAD_X * 2)
  const innerH = Math.max(1, svgHeight - PAD_Y * 2)
  const span = domainMax - domainMin
  const denomX = Math.max(1, series.length - 1)

  return validEntries.map(({ idx, val }) => {
    const x = series.length <= 1 ? svgWidth - PAD_X : PAD_X + (idx / denomX) * innerW
    const y =
      span <= 0
        ? svgHeight / 2
        : PAD_Y + (1 - (val - domainMin) / span) * innerH
    return { x: roundCoord(x), y: roundCoord(y) }
  })
}

function toLinePath(points: Point[]): string {
  return points
    .map((pt, index) => `${index === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
    .join(' ')
}

function toAreaPath(points: Point[], bottomY: number): string {
  if (points.length < 2) return ''
  const first = points[0]
  const last = points[points.length - 1]
  return `${toLinePath(points)} L ${last.x} ${roundCoord(bottomY)} L ${first.x} ${roundCoord(bottomY)} Z`
}

export function InlineSparkline({
  values,
  compareValues,
  tone = 'brand',
  width = 76,
  height = 26,
  filled = true,
  showEndDot = true,
  ariaLabel,
  className,
  style,
}: InlineSparklineProps) {
  const reactId = useId()
  const gradId = `viz-spark-${reactId.replace(/:/g, '')}`

  const svgWidth = Number.isFinite(width) && width > 0 ? Math.round(width) : 76
  const svgHeight = Number.isFinite(height) && height > 0 ? Math.round(height) : 26

  const allFinite = [
    ...values.filter(Number.isFinite),
    ...(compareValues ?? []).filter(Number.isFinite),
  ]

  const isEmpty = allFinite.length === 0
  const domainMin = isEmpty ? 0 : Math.min(...allFinite)
  const domainMax = isEmpty ? 1 : Math.max(...allFinite)

  const primaryPoints = buildPoints(values, svgWidth, svgHeight, domainMin, domainMax)
  const comparePoints = compareValues
    ? buildPoints(compareValues, svgWidth, svgHeight, domainMin, domainMax)
    : []

  const bottomY = svgHeight - PAD_Y
  const primaryLine = primaryPoints.length >= 2 ? toLinePath(primaryPoints) : null
  const primaryArea = filled && primaryPoints.length >= 2 ? toAreaPath(primaryPoints, bottomY) : null
  const compareLine = comparePoints.length >= 2 ? toLinePath(comparePoints) : null
  const lastPoint = primaryPoints.length > 0 ? primaryPoints[primaryPoints.length - 1] : null

  return (
    <svg
      className={className ? `viz-sparkline ${className}` : 'viz-sparkline'}
      data-viz-tone={tone}
      width={svgWidth}
      height={svgHeight}
      viewBox={`0 0 ${svgWidth} ${svgHeight}`}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      style={style}
    >
      {primaryArea ? (
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.01" />
          </linearGradient>
        </defs>
      ) : null}

      {isEmpty ? (
        <line
          className="viz-sparkline__baseline"
          x1={PAD_X}
          y1={roundCoord(svgHeight / 2)}
          x2={svgWidth - PAD_X}
          y2={roundCoord(svgHeight / 2)}
        />
      ) : (
        <>
          {compareLine ? <path className="viz-sparkline__compare" d={compareLine} /> : null}
          {primaryArea ? <path d={primaryArea} fill={`url(#${gradId})`} /> : null}
          {primaryLine ? <path className="viz-sparkline__line" d={primaryLine} /> : null}
          {showEndDot && lastPoint ? (
            <circle className="viz-sparkline__dot" cx={lastPoint.x} cy={lastPoint.y} r={2.5} />
          ) : null}
        </>
      )}
    </svg>
  )
}
