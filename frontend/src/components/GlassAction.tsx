import type { ReactNode } from 'react'
import './GlassAction.css'

type ActionProps = {
  children: string
  icon: ReactNode
  onClick: () => void
  disabled?: boolean
  className?: string
  'aria-label'?: string
  'aria-busy'?: boolean
}

export default function GlassAction({ children, icon, className = '', ...props }: ActionProps) {
  return (
    <button type="button" {...props} className={`glass-action ${className}`.trim()}>
      {icon}
      <span>{children}</span>
    </button>
  )
}
