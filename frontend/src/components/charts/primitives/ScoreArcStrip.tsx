import type { CSSProperties } from 'react'
import './primitives.css'
import { BulletTrack } from './BulletTrack'
import {
  clamp,
  formatCompactNumber,
  resolveScoreTone,
  roundCoord,
  type ScoreItemTone,
} from './types'

export interface ScoreArcItem {
  key: string
  label: string
  score: number
  max?: number
  weight?: number
  target?: number
  deltaLabel?: string
  tone?: ScoreItemTone
}

export interface ScoreArcStripProps {
  /** Overall score; `null` renders a calm empty `—` state. */
  score: number | null
  /** Score ceiling (default 100). */
  max?: number
  /** Outer SVG width in px (default 124; recommended 112–140). */
  size?: number
  /** Optional compact caption below the numeral inside the arc. */
  subtitle?: string
  /** Optional grade badge rendered below the arc (e.g. `A`, `高可信`). */
  grade?: string
  /** Optional delta chip rendered beside the grade (e.g. `+2.4`). */
  delta?: string
  /** `[low, high]` threshold markers (default `[60, 80]`). */
  thresholds?: [number, number]
  /** Optional weighted/threshold breakdown rows. */
  items?: ScoreArcItem[]
  /** `'horizontal'` bento layout (default) or `'vertical'` compact stack. */
  layout?: 'horizontal' | 'vertical'
  /** Accessible label for the score meter. */
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

const VIEW_WIDTH = 120
const VIEW_HEIGHT = 104
const CENTER_X = 60
const CENTER_Y = 58
const RADIUS = 45
const STROKE_WIDTH = 8
const START_DEG = 160
const SWEEP_DEG = 220

function polarToCartesian(cx: number, cy: number, radius: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180
  return {
    x: roundCoord(cx + radius * Math.cos(rad)),
    y: roundCoord(cy + radius * Math.sin(rad)),
  }
}

function describeArc(cx: number, cy: number, radius: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(cx, cy, radius, startDeg)
  const end = polarToCartesian(cx, cy, radius, endDeg)
  const sweep = endDeg - startDeg
  const largeArc = sweep > 180 ? 1 : 0
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x} ${end.y}`
}

const TRACK_PATH = describeArc(CENTER_X, CENTER_Y, RADIUS, START_DEG, START_DEG + SWEEP_DEG)

export function ScoreArcStrip({
  score,
  max = 100,
  size = 124,
  subtitle,
  grade,
  delta,
  thresholds,
  items,
  layout = 'horizontal',
  ariaLabel,
  className,
  style,
}: ScoreArcStripProps) {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 100
  const resolvedThresholds: [number, number] = thresholds ?? [
    roundCoord(safeMax * 0.6),
    roundCoord(safeMax * 0.8),
  ]
  const hasScore = score !== null && Number.isFinite(score)
  const clampedScore = hasScore ? clamp(score, 0, safeMax) : 0
  const ratio = hasScore ? clampedScore / safeMax : 0
  const arcTone = resolveScoreTone(score, safeMax, resolvedThresholds)

  const clampedSize = Number.isFinite(size) && size > 0 ? size : 124
  const svgHeight = Math.round((clampedSize * VIEW_HEIGHT) / VIEW_WIDTH)
  const progressPath =
    ratio > 0.001
      ? describeArc(CENTER_X, CENTER_Y, RADIUS, START_DEG, START_DEG + ratio * SWEEP_DEG)
      : null

  const tickMarks = resolvedThresholds
    .filter((t) => Number.isFinite(t) && t > 0 && t < safeMax)
    .map((t) => {
      const deg = START_DEG + (t / safeMax) * SWEEP_DEG
      const inner = polarToCartesian(CENTER_X, CENTER_Y, RADIUS + STROKE_WIDTH / 2 + 1.5, deg)
      const outer = polarToCartesian(CENTER_X, CENTER_Y, RADIUS + STROKE_WIDTH / 2 + 5, deg)
      return { value: t, inner, outer }
    })

  const rootClass = [
    'viz-score-arc',
    layout === 'vertical' ? 'viz-score-arc--vertical' : 'viz-score-arc--horizontal',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const accessibleName = ariaLabel ?? subtitle ?? '综合评分'
  const scoreDisplay = hasScore ? formatCompactNumber(score) : '—'

  return (
    <div className={rootClass} style={style}>
      <div
        className="viz-score-arc__dial"
        data-viz-tone={arcTone}
        role="meter"
        aria-label={accessibleName}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={hasScore ? roundCoord(clampedScore) : undefined}
        aria-valuetext={hasScore ? `${scoreDisplay} / ${safeMax}${grade ? ` (${grade})` : ''}` : '暂无评分'}
      >
        <svg
          className="viz-score-arc__svg"
          width={clampedSize}
          height={svgHeight}
          viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
          aria-hidden="true"
        >
          <path
            className="viz-score-arc__track"
            d={TRACK_PATH}
            strokeWidth={STROKE_WIDTH}
          />
          {tickMarks.map((tick) => (
            <line
              key={tick.value}
              className="viz-score-arc__tick"
              x1={tick.inner.x}
              y1={tick.inner.y}
              x2={tick.outer.x}
              y2={tick.outer.y}
            />
          ))}
          {progressPath ? (
            <path
              className="viz-score-arc__progress"
              d={progressPath}
              strokeWidth={STROKE_WIDTH}
            />
          ) : null}
          <text
            className="viz-score-arc__value"
            x={CENTER_X}
            y={subtitle ? CENTER_Y + 4 : CENTER_Y + 8}
            textAnchor="middle"
          >
            {scoreDisplay}
          </text>
          {subtitle ? (
            <text
              className="viz-score-arc__subtitle"
              x={CENTER_X}
              y={CENTER_Y + 21}
              textAnchor="middle"
            >
              {subtitle}
            </text>
          ) : null}
        </svg>
        {grade || delta ? (
          <div className="viz-score-arc__badges">
            {grade ? <span className="viz-score-arc__grade">{grade}</span> : null}
            {delta ? <span className="viz-score-arc__delta">{delta}</span> : null}
          </div>
        ) : null}
      </div>

      {items && items.length > 0 ? (
        <div className="viz-score-arc__items">
          {items.map((item) => {
            const itemMax = item.max !== undefined && Number.isFinite(item.max) && item.max > 0 ? item.max : safeMax
            const itemThresholds: [number, number] = [
              roundCoord((resolvedThresholds[0] / safeMax) * itemMax),
              roundCoord((resolvedThresholds[1] / safeMax) * itemMax),
            ]
            const itemTone = item.tone ?? resolveScoreTone(item.score, itemMax, itemThresholds)
            const bulletTone = itemTone === 'neutral' ? 'brand' : itemTone
            const weightText =
              item.weight !== undefined && Number.isFinite(item.weight)
                ? `${formatCompactNumber(item.weight <= 1 && item.weight > 0 ? item.weight * 100 : item.weight)}%`
                : null

            return (
              <div key={item.key} className="viz-score-arc__item">
                <div className="viz-score-arc__item-head">
                  <span className="viz-score-arc__item-label-group">
                    <span className="viz-score-arc__item-label" title={item.label}>
                      {item.label}
                    </span>
                    {weightText ? (
                      <span className="viz-score-arc__item-weight">{weightText}</span>
                    ) : null}
                  </span>
                  <span className="viz-score-arc__item-values">
                    <span className="viz-score-arc__item-score">
                      {formatCompactNumber(item.score)}
                    </span>
                    {item.deltaLabel ? (
                      <span className="viz-score-arc__item-delta">{item.deltaLabel}</span>
                    ) : null}
                  </span>
                </div>
                <BulletTrack
                  value={item.score}
                  max={itemMax}
                  target={item.target}
                  ticks={item.target === undefined ? itemThresholds : undefined}
                  tone={bulletTone}
                  height={6}
                  ariaLabel={`${item.label} ${formatCompactNumber(item.score)} / ${itemMax}`}
                />
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
