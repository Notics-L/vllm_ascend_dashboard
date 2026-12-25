import { lazy, Suspense, type ReactNode } from 'react'
import { ArrowRightOutlined } from '@ant-design/icons'
import { Statistic, type StatisticProps } from 'antd'
import './MetricTile.css'

const GlassCard = lazy(() =>
  import('./liquid-glass/glass-card').catch(() => ({ default: () => <></> })),
)

type MetricTileProps = Pick<StatisticProps, 'value' | 'precision' | 'suffix'> & {
  label: ReactNode
  icon?: ReactNode
  tone?: 'blue' | 'indigo' | 'slate' | 'warning' | 'danger' | 'success'
  action?: { label: string; onClick: () => void }
}

export default function MetricTile({ label, icon, tone = 'blue', action, ...stat }: MetricTileProps) {
  return (
    <div className={`metric-tile metric-tile--${tone}`}>
      {icon && (
        <>
          <Suspense fallback={null}>
            <GlassCard className="metric-lens" material="tinted" surface="liquid" aria-hidden="true" />
          </Suspense>
          <span className="metric-symbol" aria-hidden="true">{icon}</span>
        </>
      )}
      <Statistic title={label} {...stat} />
      {action && (
        <button className="metric-drill" type="button" aria-label={action.label} onClick={action.onClick}>
          <ArrowRightOutlined rotate={-45} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
