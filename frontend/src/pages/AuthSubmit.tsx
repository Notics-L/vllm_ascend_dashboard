import { lazy, Suspense } from 'react'
import { ArrowRightOutlined, CheckOutlined } from '@ant-design/icons'
import { LoadingRing } from '../components/LoadingFeedback'

// Load the Liquid Glass UI renderer separately. Keep a usable native submit
// button even if its chunk is unavailable.
const GlassButton = lazy(() =>
  import('../components/liquid-glass/glass-button').catch(() => ({ default: PlainSubmit })),
)

type SubmitProps = { children?: React.ReactNode; icon?: React.ReactNode; disabled?: boolean }

function PlainSubmit({ children, icon, disabled }: SubmitProps) {
  return (
    <button className="login-submit-button" type="submit" disabled={disabled} aria-busy={disabled}>
      {children}
      {icon}
    </button>
  )
}

export default function AuthSubmit({
  loading,
  success = false,
  showArrow = true,
  children,
}: {
  loading: boolean
  success?: boolean
  showArrow?: boolean
  children: string
}) {
  const icon = loading ? <LoadingRing /> : success ? <CheckOutlined /> : showArrow && <ArrowRightOutlined />
  const props = { children, disabled: loading || success, icon }
  return (
    <Suspense fallback={<PlainSubmit {...props} />}>
      <GlassButton
        {...props}
        type="submit"
        aria-busy={loading}
        aria-live="polite"
        tempo="quick"
        size="lg"
        pull={false}
        surface="liquid"
        material="tinted"
        className="login-submit-button"
      />
    </Suspense>
  )
}
