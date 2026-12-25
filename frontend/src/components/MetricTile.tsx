import type { ReactNode } from 'react'
import { ArrowRightOutlined } from '@ant-design/icons'
import { Statistic, type StatisticProps } from 'antd'
import './MetricTile.css'

type MetricTileProps = Pick<StatisticProps, 'value' | 'precision' | 'suffix'> & {
  label: ReactNode
  icon?: ReactNode
  tone?: 'blue' | 'indigo' | 'slate' | 'warning' | 'danger' | 'success'
  action?: { label: string; onClick: () => void }
  className?: string
}

export default function MetricTile({ label, icon, tone = 'blue', action, className, ...stat }: MetricTileProps) {
  const classes = [
    'metric-tile',
    `metric-tile--${tone}`,
    action ? 'metric-tile--interactive' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={classes}>
      {icon && (
        <>
          <span className="metric-lens" aria-hidden="true" />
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
