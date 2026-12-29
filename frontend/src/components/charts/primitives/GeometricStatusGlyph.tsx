import type { CSSProperties } from 'react'
import './primitives.css'
import type { GeometricStatus } from './types'

export interface GeometricStatusGlyphProps {
  /** Dual-encoded status (distinct shape + Ascend Tech semantic color). */
  status: GeometricStatus
  /** Renders a crisp 4px amber corner dog-ear indicating an attached footnote. */
  hasNote?: boolean
  /** Optional visible text label beside the glyph. */
  label?: string
  /** SVG size in px (default 14). */
  size?: number
  /** Accessible label override. */
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

const DEFAULT_STATUS_LABELS: Record<GeometricStatus, string> = {
  verified: '已验证',
  supported: '支持',
  partial: '部分支持',
  experimental: '实验性',
  unsupported: '不支持',
  conflict: '冲突',
  untested: '未测试',
  empty: '无数据',
}

function renderStatusMark(status: GeometricStatus) {
  switch (status) {
    case 'verified':
      return (
        <>
          <circle
            cx="8"
            cy="8"
            r="7"
            fill="none"
            stroke="var(--success-fill)"
            strokeOpacity="0.38"
            strokeWidth="1.25"
          />
          <circle cx="8" cy="8" r="5" fill="var(--success-fill)" />
          <path
            d="M5.6 8.1 L7.2 9.7 L10.6 6.2"
            fill="none"
            stroke="var(--surface-raised)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )
    case 'supported':
      return (
        <>
          <circle cx="8" cy="8" r="5.6" fill="var(--success-fill)" />
          <path
            d="M5.4 8.1 L7.2 9.9 L10.8 6.1"
            fill="none"
            stroke="var(--surface-raised)"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )
    case 'partial':
      return (
        <>
          <circle
            cx="8"
            cy="8"
            r="5.5"
            fill="none"
            stroke="var(--warning-fill)"
            strokeWidth="1.5"
          />
          <path d="M8 2.5 A5.5 5.5 0 0 0 8 13.5 Z" fill="var(--warning-fill)" />
        </>
      )
    case 'experimental':
      return (
        <>
          <polygon
            points="8,2 14,8 8,14 2,8"
            fill="color-mix(in oklab, var(--info-fill) 18%, transparent)"
            stroke="var(--info-fill)"
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
          <circle cx="8" cy="8" r="1.8" fill="var(--info-fill)" />
        </>
      )
    case 'unsupported':
      return (
        <>
          <circle
            cx="8"
            cy="8"
            r="5.5"
            fill="color-mix(in oklab, var(--danger-fill) 12%, transparent)"
            stroke="var(--danger-fill)"
            strokeWidth="1.4"
          />
          <path
            d="M5.7 5.7 L10.3 10.3 M10.3 5.7 L5.7 10.3"
            fill="none"
            stroke="var(--danger-fill)"
            strokeWidth="1.65"
            strokeLinecap="round"
          />
        </>
      )
    case 'conflict':
      return (
        <>
          <polygon
            points="8,2.2 14.1,13 1.9,13"
            fill="color-mix(in oklab, var(--danger-fill) 15%, transparent)"
            stroke="var(--danger-fill)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <line
            x1="8"
            y1="6"
            x2="8"
            y2="9.4"
            stroke="var(--danger-fill)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="8" cy="11.3" r="0.85" fill="var(--danger-fill)" />
        </>
      )
    case 'untested':
      return (
        <circle
          cx="8"
          cy="8"
          r="5.25"
          fill="none"
          stroke="var(--neutral-fill)"
          strokeWidth="1.4"
          strokeDasharray="2.4 2"
        />
      )
    case 'empty':
      return (
        <line
          x1="4.5"
          y1="8"
          x2="11.5"
          y2="8"
          stroke="var(--text-tertiary)"
          strokeOpacity="0.65"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )
  }
}

export function GeometricStatusGlyph({
  status,
  hasNote = false,
  label,
  size = 14,
  ariaLabel,
  className,
  style,
}: GeometricStatusGlyphProps) {
  const glyphSize = Number.isFinite(size) && size > 0 ? Math.round(size) : 14
  const baseLabel = ariaLabel ?? label ?? DEFAULT_STATUS_LABELS[status]
  const fullAriaLabel = hasNote ? `${baseLabel}（含说明）` : baseLabel

  return (
    <span
      className={className ? `viz-status-glyph ${className}` : 'viz-status-glyph'}
      data-status={status}
      data-has-note={hasNote ? 'true' : undefined}
      role="img"
      aria-label={fullAriaLabel}
      style={style}
    >
      <span
        className="viz-status-glyph__icon"
        style={{ width: glyphSize, height: glyphSize }}
      >
        <svg
          className="viz-status-glyph__svg"
          width={glyphSize}
          height={glyphSize}
          viewBox="0 0 16 16"
          aria-hidden="true"
        >
          {renderStatusMark(status)}
        </svg>
        {hasNote ? <span className="viz-status-glyph__dogear" aria-hidden="true" /> : null}
      </span>
      {label ? <span className="viz-status-glyph__label">{label}</span> : null}
    </span>
  )
}
