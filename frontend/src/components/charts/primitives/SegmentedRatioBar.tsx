import { useState, type CSSProperties } from 'react'
import './primitives.css'
import { pickContrastInk } from './types'

export interface SegmentedRatioSegment {
  key: string
  label: string
  value: number
  color: string
  tone?: string
  title?: string
}

export interface SegmentedRatioBarProps {
  /** Segments to display; strictly renders ONLY segments with `value > 0`. */
  segments: SegmentedRatioSegment[]
  /** Bar height in px (default 22). */
  height?: number
  /** Minimum visual slice width in px for tiny positive slices (default 6). */
  minSlicePx?: number
  /** Minimum share (%) required to print an inline `%` label (default 12). */
  inlineLabelMinPct?: number
  /** Controlled highlighted segment key; non-matching siblings dim. */
  activeKey?: string | null
  /** Hover/focus callback for synchronized legend/card interaction. */
  onHover?: (key: string | null) => void
  /** Drill-down click handler. */
  onSelect?: (key: string) => void
  /** Accessible label for the ratio bar. */
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

export function SegmentedRatioBar({
  segments,
  height = 22,
  minSlicePx = 6,
  inlineLabelMinPct = 12,
  activeKey,
  onHover,
  onSelect,
  ariaLabel = '占比分布条',
  className,
  style,
}: SegmentedRatioBarProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const effectiveActive = activeKey !== undefined ? activeKey : hoveredKey

  const positiveSegments = segments.filter(
    (segment) => Number.isFinite(segment.value) && segment.value > 0,
  )
  const barHeight = Number.isFinite(height) && height > 0 ? height : 22
  const sliceFloor = Number.isFinite(minSlicePx) && minSlicePx >= 0 ? minSlicePx : 6

  if (positiveSegments.length === 0) {
    return (
      <div
        className={className ? `viz-ratio-bar viz-ratio-bar--empty ${className}` : 'viz-ratio-bar viz-ratio-bar--empty'}
        style={{ height: barHeight, ...style }}
        role="img"
        aria-label={`${ariaLabel}（暂无数据）`}
      />
    )
  }

  const total = positiveSegments.reduce((sum, segment) => sum + segment.value, 0)

  const handleEnter = (key: string) => {
    if (activeKey === undefined) setHoveredKey(key)
    onHover?.(key)
  }

  const handleLeave = () => {
    if (activeKey === undefined) setHoveredKey(null)
    onHover?.(null)
  }

  return (
    <div
      className={className ? `viz-ratio-bar ${className}` : 'viz-ratio-bar'}
      style={{ height: barHeight, ...style }}
      role="group"
      aria-label={ariaLabel}
    >
      {positiveSegments.map((segment) => {
        const pct = (segment.value / total) * 100
        const showInlinePct = pct >= inlineLabelMinPct
        const isActive = effectiveActive === segment.key
        const isDimmed = effectiveActive !== null && effectiveActive !== segment.key
        const segClass = [
          'viz-ratio-bar__segment',
          isActive ? 'is-active' : '',
          isDimmed ? 'is-dimmed' : '',
        ]
          .filter(Boolean)
          .join(' ')

        const pctFormatted = pct >= 10 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`
        const tooltipText =
          segment.title ?? `${segment.label}: ${segment.value.toLocaleString()} (${pct.toFixed(1)}%)`

        const segmentStyle: CSSProperties = {
          flexGrow: segment.value,
          flexShrink: 1,
          flexBasis: 0,
          minWidth: sliceFloor,
          backgroundColor: segment.color,
          color: pickContrastInk(segment.color),
        }

        const content = showInlinePct ? (
          <span className="viz-ratio-bar__pct">{pctFormatted}</span>
        ) : null

        if (onSelect) {
          return (
            <button
              key={segment.key}
              type="button"
              className={segClass}
              style={segmentStyle}
              data-segment-key={segment.key}
              data-tone={segment.tone}
              title={tooltipText}
              aria-label={tooltipText}
              onMouseEnter={() => handleEnter(segment.key)}
              onMouseLeave={handleLeave}
              onFocus={() => handleEnter(segment.key)}
              onBlur={handleLeave}
              onClick={() => onSelect(segment.key)}
            >
              {content}
            </button>
          )
        }

        return (
          <div
            key={segment.key}
            className={segClass}
            style={segmentStyle}
            data-segment-key={segment.key}
            data-tone={segment.tone}
            title={tooltipText}
            aria-label={tooltipText}
            tabIndex={onHover ? 0 : undefined}
            onMouseEnter={() => handleEnter(segment.key)}
            onMouseLeave={handleLeave}
            onFocus={onHover ? () => handleEnter(segment.key) : undefined}
            onBlur={onHover ? handleLeave : undefined}
          >
            {content}
          </div>
        )
      })}
    </div>
  )
}
