import {
  LockOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Link, useIntl } from '@umijs/max';
import { Alert, App, Button, Col, Form, Input, Result, Row, Spin } from 'antd';
import { type FC, useEffect, useState } from 'react';
import {
  type AuthProviders,
  authErrorMessage,
  getAuthProviders,
  getGitHubLoginUrl,
  registerByEmail,
  sendRegisterCode,
} from '@/services/auth';
import AuthLayout from '../components/AuthLayout';

const Register: FC = () => {
  const [form] = Form.useForm();
  const intl = useIntl();
  const [registerError, setRegisterError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [providers, setProviders] = useState<AuthProviders>({
    email_register: false,
    github_oauth: false,
  });
  const { message } = App.useApp();

  useEffect(() => {
    getAuthProviders()
      .then(setProviders)
      .catch(() => {})
      .finally(() => setProvidersLoaded(true));
  }, []);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  const handleSendCode = async () => {
    setRegisterError(undefined);
    let email: string;
    try {
      const values = await form.validateFields(['email']);
      email = values.email;
    } catch {
      return;
    }
    setSendingCode(true);
    try {
      const tip = await sendRegisterCode(email);
      message.success(
        tip || intl.formatMessage({ id: 'auth.register.codeSent' }),
      );
      setCountdown(60);
    } catch (error) {
      setRegisterError(
        authErrorMessage(error) ??
          intl.formatMessage({ id: 'auth.register.codeFailed' }),
      );
    } finally {
      setSendingCode(false);
    }
  };

  const handleFinish = async (values: {
    username: string;
    email: string;
    code: string;
    password: string;
  }) => {
    setRegisterError(undefined);
    setSubmitting(true);
    try {
      await registerByEmail({
        username: values.username,
        email: values.email,
        code: values.code,
        password: values.password,
      });
      message.success(intl.formatMessage({ id: 'auth.register.success' }));
      window.location.assign('/home');
    } catch (error) {
      setRegisterError(
        authErrorMessage(error) ??
          intl.formatMessage({ id: 'auth.register.failed' }),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      pageTitle={intl.formatMessage({ id: 'auth.register.title' })}
      subtitle={intl.formatMessage({ id: 'auth.register.subtitle' })}
      showGitHub={providers.github_oauth}
      onGitHubClick={() => window.location.assign(getGitHubLoginUrl('/home'))}
      footerLink={
        <Link to="/user/login">
          {intl.formatMessage({ id: 'auth.register.backToLogin' })}
        </Link>
      }
    >
      {!providersLoaded ? (
        <div style={{ textAlign: 'center', padding: '32px 0' }}>
          <Spin />
        </div>
      ) : !providers.email_register ? (
        <Result
          status="info"
          title={intl.formatMessage({ id: 'auth.register.disabledTitle' })}
          subTitle={intl.formatMessage({
            id: 'auth.register.disabledSubtitle',
          })}
          style={{ padding: '8px 0' }}
          extra={
            <Link to="/user/login">
              <Button type="primary">
                {intl.formatMessage({ id: 'auth.register.backToLogin' })}
              </Button>
            </Link>
          }
        />
      ) : (
        <>
          {registerError && (
            <Alert
              style={{ marginBottom: 18 }}
              title={registerError}
              type="error"
              showIcon
            />
          )}
          <Form
            form={form}
            layout="vertical"
            size="large"
            requiredMark={false}
            onFinish={handleFinish}
          >
            <Form.Item
              name="username"
              style={{ marginBottom: 14 }}
              rules={[
                {
                  required: true,
                  message: intl.formatMessage({
                    id: 'auth.register.usernameRequired',
                  }),
                },
                {
                  max: 64,
                  message: intl.formatMessage({
                    id: 'auth.register.usernameMax',
                  }),
                },
              ]}
            >
              <Input
                prefix={<UserOutlined style={{ color: '#bfbfbf' }} />}
                placeholder={intl.formatMessage({
                  id: 'auth.register.usernamePlaceholder',
                })}
                autoComplete="username"
              />
            </Form.Item>

            <Form.Item
              name="email"
              style={{ marginBottom: 14 }}
              rules={[
                {
                  required: true,
                  message: intl.formatMessage({
                    id: 'auth.register.emailRequired',
                  }),
                },
                {
                  type: 'email',
                  message: intl.formatMessage({
                    id: 'auth.register.emailInvalid',
                  }),
                },
              ]}
            >
              <Input
                prefix={<MailOutlined style={{ color: '#bfbfbf' }} />}
                placeholder={intl.formatMessage({
                  id: 'auth.register.emailPlaceholder',
                })}
                autoComplete="email"
              />
            </Form.Item>

            <Form.Item style={{ marginBottom: 14 }}>
              <Row gutter={8}>
                <Col span={14}>
                  <Form.Item
                    name="code"
                    noStyle
                    rules={[
                      {
                        required: true,
                        message: intl.formatMessage({
                          id: 'auth.register.codeRequired',
                        }),
                      },
                      {
                        len: 6,
                        message: intl.formatMessage({
                          id: 'auth.register.codeLen',
                        }),
                      },
                    ]}
                  >
                    <Input
                      prefix={
                        <SafetyCertificateOutlined
                          style={{ color: '#bfbfbf' }}
                        />
                      }
                      placeholder={intl.formatMessage({
                        id: 'auth.register.codePlaceholder',
                      })}
                      maxLength={6}
                    />
                  </Form.Item>
                </Col>
                <Col span={10}>
                  <Button
                    block
                    loading={sendingCode}
                    disabled={countdown > 0}
                    onClick={handleSendCode}
                  >
                    {countdown > 0
                      ? `${countdown}s`
                      : intl.formatMessage({ id: 'auth.register.getCode' })}
                  </Button>
                </Col>
              </Row>
            </Form.Item>

            <Form.Item
              name="password"
              style={{ marginBottom: 14 }}
              rules={[
                {
                  required: true,
                  message: intl.formatMessage({
                    id: 'auth.register.passwordRequired',
                  }),
                },
                {
                  min: 8,
                  message: intl.formatMessage({
                    id: 'auth.register.passwordMin',
                  }),
                },
              ]}
            >
              <Input.Password
                prefix={<LockOutlined style={{ color: '#bfbfbf' }} />}
                placeholder={intl.formatMessage({
                  id: 'auth.register.passwordPlaceholder',
                })}
                autoComplete="new-password"
              />
            </Form.Item>

            <Form.Item
              name="confirm_password"
              style={{ marginBottom: 20 }}
              dependencies={['password']}
              rules={[
                {
                  required: true,
                  message: intl.formatMessage({
                    id: 'auth.register.confirmPasswordRequired',
                  }),
                },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    if (!value || getFieldValue('password') === value) {
                      return Promise.resolve();
                    }
                    return Promise.reject(
                      new Error(
                        intl.formatMessage({
                          id: 'auth.register.passwordMismatch',
                        }),
                      ),
                    );
                  },
                }),
              ]}
            >
              <Input.Password
                prefix={<LockOutlined style={{ color: '#bfbfbf' }} />}
                placeholder={intl.formatMessage({
                  id: 'auth.register.confirmPasswordPlaceholder',
                })}
                autoComplete="new-password"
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
                {intl.formatMessage({ id: 'auth.register.submit' })}
              </Button>
            </Form.Item>
          </Form>
        </>
      )}
    </AuthLayout>
  );
};

export default Register;
