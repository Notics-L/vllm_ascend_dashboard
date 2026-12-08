import { LockOutlined, UserOutlined } from '@ant-design/icons';
import { Link, useIntl } from '@umijs/max';
import { Alert, App, Button, Form, Input } from 'antd';
import { type FC, useEffect, useState } from 'react';
import {
  type AuthProviders,
  authErrorMessage,
  getAuthProviders,
  getGitHubLoginUrl,
  login,
} from '@/services/auth';
import AuthLayout from '../components/AuthLayout';

const OAUTH_ERROR_KEYS: Record<string, string> = {
  'auth.github_state_invalid': 'auth.login.oauthError.stateInvalid',
  'auth.github_login_failed': 'auth.login.oauthError.loginFailed',
  'auth.github_unavailable': 'auth.login.oauthError.unavailable',
  'auth.github_not_configured': 'auth.login.oauthError.notConfigured',
  'auth.account_disabled': 'auth.login.oauthError.accountDisabled',
};

const getSafeRedirectUrl = (redirect: string | null): string => {
  if (!redirect?.startsWith('/') || redirect.startsWith('//')) return '/';
  try {
    const parsed = new URL(redirect, window.location.origin);
    if (parsed.origin !== window.location.origin) return '/';
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
};

const Login: FC = () => {
  const [loginError, setLoginError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [providers, setProviders] = useState<AuthProviders>({
    email_register: false,
    github_oauth: false,
  });
  const { message } = App.useApp();
  const intl = useIntl();

  const searchParams = new URLSearchParams(window.location.search);
  const redirect = searchParams.get('redirect');

  useEffect(() => {
    const oauthError = searchParams.get('oauth_error');
    if (oauthError) {
      const msgKey =
        OAUTH_ERROR_KEYS[oauthError] ?? 'auth.login.oauthError.loginFailed';
      setLoginError(intl.formatMessage({ id: msgKey }));
    }
    getAuthProviders()
      .then(setProviders)
      .catch(() => {});
  }, []);

  const handleFinish = async (values: {
    username: string;
    password: string;
  }) => {
    setLoginError(undefined);
    setSubmitting(true);
    try {
      await login(values);
      message.success(
        intl.formatMessage({
          id: 'pages.login.success',
          defaultMessage: '登录成功！',
        }),
      );
      window.location.assign(getSafeRedirectUrl(redirect));
    } catch (error) {
      setLoginError(
        authErrorMessage(error) ??
          intl.formatMessage({
            id: 'pages.login.failure',
            defaultMessage: '登录失败，请重试！',
          }),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      pageTitle={intl.formatMessage({ id: 'auth.login.title' })}
      subtitle={intl.formatMessage({ id: 'auth.login.subtitle' })}
      showGitHub={providers.github_oauth}
      onGitHubClick={() => window.location.assign(getGitHubLoginUrl(redirect))}
      footerLink={
        providers.email_register ? (
          <Link to="/user/register">
            {intl.formatMessage({ id: 'auth.login.registerLink' })}
          </Link>
        ) : undefined
      }
    >
      {loginError && (
        <Alert
          style={{ marginBottom: 20 }}
          title={loginError}
          type="error"
          showIcon
        />
      )}
      <Form
        layout="vertical"
        size="large"
        requiredMark={false}
        onFinish={handleFinish}
      >
        <Form.Item
          name="username"
          style={{ marginBottom: 16 }}
          rules={[
            {
              required: true,
              message: intl.formatMessage({
                id: 'auth.login.identifierRequired',
              }),
            },
          ]}
        >
          <Input
            prefix={<UserOutlined style={{ color: '#bfbfbf' }} />}
            placeholder={intl.formatMessage({
              id: 'auth.login.identifierPlaceholder',
            })}
            autoComplete="username"
          />
        </Form.Item>

        <Form.Item
          name="password"
          style={{ marginBottom: 22 }}
          rules={[
            {
              required: true,
              message: intl.formatMessage({
                id: 'auth.login.passwordRequired',
              }),
            },
          ]}
        >
          <Input.Password
            prefix={<LockOutlined style={{ color: '#bfbfbf' }} />}
            placeholder={intl.formatMessage({
              id: 'auth.login.passwordPlaceholder',
            })}
            autoComplete="current-password"
          />
        </Form.Item>

        <Form.Item style={{ marginBottom: 0 }}>
          <Button
            type="primary"
            htmlType="submit"
            block
            loading={submitting}
            style={{ height: 42, borderRadius: 8, fontWeight: 500 }}
          >
            {intl.formatMessage({ id: 'auth.login.submit' })}
          </Button>
        </Form.Item>
      </Form>
    </AuthLayout>
  );
};

export default Login;
