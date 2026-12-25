import './LoadingFeedback.css'

/** Ant Spin supplies its size and positioning via className. Keep the stroke
 * on the inner SVG so rotating it cannot change the parent layout. */
export function LoadingRing({ className, percent }: { className?: string; percent?: number }) {
  const progress = percent == null ? null : Math.max(0, Math.min(100, percent))
  return (
    <span
      aria-hidden="true"
      className={`loading-ring${className ? ` ${className}` : ''}`}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
        focusable="false" className={progress == null ? 'loading-ring-turn' : undefined}>
        <circle cx="12" cy="12" r="9.5" opacity=".17" />
        <circle cx="12" cy="12" r="9.5" pathLength="100" strokeLinecap="round"
          transform="rotate(-90 12 12)" strokeDasharray={`${progress ?? 67} 100`} />
      </svg>
    </span>
  )
}

interface LoadingStateProps {
  label?: string
  detail?: string
  layout?: 'page' | 'section' | 'inline'
}

/** Standalone Spin does not render its tip. Keep long-task copy in the DOM
 * and reserve space before the delayed visual feedback appears. */
export function LoadingState({ label, detail, layout = 'section' }: LoadingStateProps) {
  return (
    <div className={layout === 'page' ? 'route-loading-state' : `loading-state-${layout}`}>
      <div className="loading-state-content" role="status" aria-label={label ? undefined : '正在加载'}>
        <LoadingRing />
        {label && <span>{label}</span>}
        {detail && <span className="loading-state-detail">{detail}</span>}
      </div>
    </div>
  )
}

/** For content already on screen. The containing region owns aria-busy. */
export function RefreshProgress({ label = '正在刷新' }: { label?: string }) {
  return <div className="refresh-progress" role="status" aria-label={label} />
}
