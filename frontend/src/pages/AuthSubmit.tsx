import { ArrowRightOutlined, CheckOutlined } from '@ant-design/icons'
import { LoadingRing } from '../components/LoadingFeedback'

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
  return (
    <button
      className="login-submit-button"
      type="submit"
      disabled={loading || success}
      aria-busy={loading}
      aria-live="polite"
    >
      <span>{children}</span>
      {icon}
    </button>
  )
}
