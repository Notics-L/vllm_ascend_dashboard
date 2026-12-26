import { Component, ErrorInfo, ReactNode } from 'react'
import { Button, Result, Space } from 'antd'
import { appUrl } from '../utils/basePath'

interface Props {
  children: ReactNode
  resetKey?: string | number
  compact?: boolean
  homeHref?: string
  onReset?: () => void
  onGoHome?: () => void
}

interface State {
  hasError: boolean
  error: Error | null
  errorInfo: ErrorInfo | null
}

class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    errorInfo: null,
  }

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null }
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo)
    this.setState({ errorInfo })
  }

  public componentDidUpdate(prevProps: Props) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null, errorInfo: null })
    }
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null, errorInfo: null })
    this.props.onReset?.()
  }

  private handleGoHome = () => {
    this.setState({ hasError: false, error: null, errorInfo: null })
    this.props.onGoHome?.()
  }

  public render() {
    if (this.state.hasError) {
      const { compact = false, homeHref, onGoHome } = this.props
      const resolvedHomeHref = homeHref ?? appUrl('/')

      return (
        <div
          style={
            compact
              ? {
                  padding: '24px 16px',
                  display: 'flex',
                  justifyContent: 'center',
                }
              : {
                  minHeight: '100vh',
                  padding: 24,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'var(--surface-canvas)',
                  color: 'var(--text-primary)',
                }
          }
        >
          <div
            style={{
              width: '100%',
              maxWidth: 560,
              borderRadius: 16,
              background: 'var(--surface-raised)',
              border: '1px solid var(--border-subtle)',
              boxShadow: 'var(--shadow-card)',
              color: 'var(--text-primary)',
            }}
          >
            <Result
              status="error"
              title={<span style={{ color: 'var(--text-primary)' }}>页面发生错误</span>}
              subTitle={
                <span style={{ color: 'var(--text-secondary)' }}>
                  抱歉，页面渲染出现异常。您可以尝试重新加载当前视图或返回首页。
                </span>
              }
              extra={
                <Space size={12}>
                  <Button type="primary" onClick={this.handleReset}>
                    重试
                  </Button>
                  {onGoHome ? (
                    <Button
                      onClick={this.handleGoHome}
                      style={{
                        color: 'var(--text-primary)',
                        background: 'var(--surface-subtle)',
                        borderColor: 'var(--border-strong)',
                      }}
                    >
                      返回首页
                    </Button>
                  ) : (
                    <Button
                      href={resolvedHomeHref}
                      style={{
                        color: 'var(--text-primary)',
                        background: 'var(--surface-subtle)',
                        borderColor: 'var(--border-strong)',
                      }}
                    >
                      返回首页
                    </Button>
                  )}
                </Space>
              }
            />
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

export default ErrorBoundary
