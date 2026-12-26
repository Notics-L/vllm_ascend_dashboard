import { useEffect, useRef, useState } from 'react'
import { Alert, App, Button } from 'antd'
import { GithubOutlined } from '@ant-design/icons'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { completeGitHubOAuthCallback } from '../services/auth'
import { serviceUnavailable } from '../services/api'
import { responseErrorText } from '../utils/requestError'
import { LoadingState } from '../components/LoadingFeedback'
import AuthShell from './AuthShell'

function GitHubCallback() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { message } = App.useApp()
  const [errorMessage, setErrorMessage] = useState('')
  const [hasSession] = useState(() => Boolean(localStorage.getItem('access_token')))
  const handledRef = useRef(false)

  useEffect(() => {
    if (handledRef.current) return
    handledRef.current = true

    const oauthError = searchParams.get('error')
    if (oauthError) {
      setErrorMessage(
        oauthError === 'access_denied'
          ? '你已取消 GitHub 授权。'
          : searchParams.get('error_description') || `GitHub 授权失败（${oauthError}）`,
      )
      return
    }

    const code = searchParams.get('code')?.trim() || ''
    const state = searchParams.get('state')?.trim() || ''
    if (!code || !state) {
      setErrorMessage('回调参数不完整，请重新发起 GitHub 登录。')
      return
    }

    const run = async () => {
      try {
        const result = await completeGitHubOAuthCallback({ code, state })
        const target =
          result.next_path &&
          result.next_path.startsWith('/') &&
          !result.next_path.startsWith('//') &&
          !result.next_path.includes('\\')
            ? result.next_path
            : '/'

        if (result.mode === 'bind') {
          await queryClient.invalidateQueries({ queryKey: ['current-user'] })
          await queryClient.invalidateQueries({ queryKey: ['users'] })
          message.success(
            result.github_login
              ? `已成功绑定 GitHub 账号 @${result.github_login}`
              : '已成功绑定 GitHub 账号',
          )
          navigate(target, { replace: true })
          return
        }

        if (!result.access_token || !result.refresh_token) {
          setErrorMessage('登录凭据返回不完整，请重试。')
          return
        }
        localStorage.setItem('access_token', result.access_token)
        localStorage.setItem('refresh_token', result.refresh_token)
        localStorage.removeItem('user_info')
        queryClient.clear()
        if (result.created) {
          message.success('已通过 GitHub 自动创建账号并登录')
        }
        navigate(target, { replace: true })
      } catch (error) {
        setErrorMessage(
          serviceUnavailable(error)
            ? '暂时无法连接认证服务，请稍后重试。'
            : responseErrorText(error) || 'GitHub 身份校验失败，请重试。',
        )
      }
    }

    void run()
  }, [message, navigate, queryClient, searchParams])

  return (
    <AuthShell title="GitHub 身份验证">
      {errorMessage ? (
        <div className="oauth-callback-state">
          <Alert
            type="error"
            showIcon
            message="GitHub 验证未完成"
            description={errorMessage}
          />
          <div className="oauth-callback-actions">
            <Button
              type="primary"
              size="large"
              icon={<GithubOutlined />}
              onClick={() => navigate(hasSession ? '/' : '/login', { replace: true })}
              block
            >
              {hasSession ? '返回看板' : '返回登录页'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="oauth-callback-state">
          <LoadingState label="正在完成 GitHub 身份校验…" layout="section" />
        </div>
      )}
    </AuthShell>
  )
}

export default GitHubCallback
