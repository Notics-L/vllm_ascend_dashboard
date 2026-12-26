import { useEffect, useState } from 'react'
import { Form, Input } from 'antd'
import { GithubOutlined, LockOutlined, UserOutlined } from '@ant-design/icons'
import AuthSubmit from './AuthSubmit'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  authorizeGitHubLogin,
  getGitHubOAuthStatus,
  login,
  type LoginRequest,
} from '../services/auth'
import { serviceUnavailable } from '../services/api'
import { responseErrorText } from '../utils/requestError'
import AuthShell from './AuthShell'

const loginLabels = { idle: '登录', pending: '正在登录…', success: '登录成功' }

function Login() {
  const navigate = useNavigate()
  const { state } = useLocation()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<keyof typeof loginLabels>('idle')
  const [githubPending, setGithubPending] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const from = state?.from
  const destination = typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !from.includes('\\')
    ? from
    : '/'

  const githubOAuthQuery = useQuery({
    queryKey: ['github-oauth-status'],
    queryFn: getGitHubOAuthStatus,
    staleTime: 60_000,
    retry: false,
  })
  const githubEnabled = Boolean(githubOAuthQuery.data?.enabled)

  useEffect(() => {
    if (status !== 'success') return
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300
    const timer = window.setTimeout(() => navigate(destination, { replace: true }), delay)
    return () => window.clearTimeout(timer)
  }, [status, destination, navigate])

  const onFinish = async (values: LoginRequest) => {
    if (status !== 'idle' || githubPending) return
    setStatus('pending')
    setErrorMessage('')
    try {
      const response = await login({ ...values, username: values.username.trim() })
      localStorage.setItem('access_token', response.access_token)
      localStorage.setItem('refresh_token', response.refresh_token)
      // ProtectedRoute checks /auth/me. Never reuse data from the previous account.
      localStorage.removeItem('user_info')
      queryClient.clear()
      setStatus('success')
    } catch (error) {
      setStatus('idle')
      setErrorMessage(serviceUnavailable(error)
        ? '暂时无法连接登录服务，请稍后重试'
        : responseErrorText(error) || '登录失败，请稍后重试')
    }
  }

  const handleGitHubLogin = async () => {
    if (status !== 'idle' || githubPending) return
    setGithubPending(true)
    setErrorMessage('')
    try {
      const redirectUri = `${window.location.origin}/auth/github/callback`
      const { authorize_url } = await authorizeGitHubLogin({
        redirect_uri: redirectUri,
        next_path: destination,
      })
      window.location.assign(authorize_url)
    } catch (error) {
      setGithubPending(false)
      setErrorMessage(
        serviceUnavailable(error)
          ? '暂时无法连接认证服务，请稍后重试'
          : responseErrorText(error) || '发起 GitHub 登录失败，请稍后重试',
      )
    }
  }

  return (
    <AuthShell title="登录社区看板">
      <Form<LoginRequest>
        name="login"
        onFinish={onFinish}
        onValuesChange={() => setErrorMessage('')}
        size="large"
        layout="vertical"
        requiredMark={false}
      >
        <Form.Item name="username" label="用户名" rules={[{ required: true, whitespace: true, message: '请输入用户名' }]}>
          <Input prefix={<UserOutlined />} placeholder="请输入用户名" autoComplete="username" />
        </Form.Item>
        <div className="login-password-slot">
          <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password prefix={<LockOutlined />} placeholder="请输入密码" autoComplete="current-password" />
          </Form.Item>
          {errorMessage && <p role="alert" className="login-error">{errorMessage}</p>}
        </div>
        <Form.Item className="login-submit-item">
          <AuthSubmit
            loading={status === 'pending'}
            success={status === 'success'}
            showArrow={false}
          >
            {loginLabels[status]}
          </AuthSubmit>
        </Form.Item>
      </Form>
      {githubEnabled && (
        <>
          <div className="login-oauth-divider" role="separator" aria-label="其他登录方式">
            <span>或</span>
          </div>
          <button
            type="button"
            className="login-github-button"
            disabled={githubPending || status !== 'idle'}
            onClick={() => void handleGitHubLogin()}
          >
            <GithubOutlined aria-hidden="true" />
            <span>{githubPending ? '正在跳转 GitHub…' : '使用 GitHub 账号登录'}</span>
          </button>
        </>
      )}
      <div className="login-register-row">
        还没有账号？<Link to="/register" state={{ from: destination }}>注册账号</Link>
      </div>
    </AuthShell>
  )
}

export default Login
