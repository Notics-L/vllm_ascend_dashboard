import { lazy, Suspense, type ReactNode } from 'react'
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

function Fallback({ children, icon, ...props }: ActionProps) {
  return <button type="button" {...props}>{icon}{children}</button>
}

const LiquidAction = lazy(async () => {
  const module = await import('./liquid-glass/glass-button').catch(() => null)
  if (!module) return { default: Fallback }
  const { GlassButton } = module
  return {
    default: (props: ActionProps) => (
      <GlassButton {...props} type="button" tempo="quick" material="tinted" surface="liquid" iconPosition="start" pull={false} />
    ),
  }
})

export default function GlassAction({ className = '', ...props }: ActionProps) {
  const action = { ...props, className: `glass-action ${className}` }
  return (
    <Suspense fallback={<Fallback {...action} />}>
      <LiquidAction {...action} />
    </Suspense>
  )
}
