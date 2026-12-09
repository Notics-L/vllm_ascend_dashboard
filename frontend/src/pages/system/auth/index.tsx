import {
  CheckOutlined,
  CopyOutlined,
  GithubOutlined,
  MailOutlined,
  QuestionCircleOutlined,
  SendOutlined,
} from '@ant-design/icons';
import { PageContainer, ProCard } from '@ant-design/pro-components';
import {
  App,
  Badge,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
} from 'antd';
import { createStyles } from 'antd-style';
import { useEffect, useState } from 'react';
import {
  type EmailAuthSettings,
  type EmailSenderMode,
  type GitHubOAuthSettings,
  getAuthSettings,
  sendTestEmail,
  updateEmailAuthSettings,
  updateGitHubAuthSettings,
} from '@/services/systemSettings';
import { createModuleI18n } from '@/utils/i18n';

const i18n = createModuleI18n('system/auth');

const FORM_LABEL_WIDTH = '150px';

const useStyles = createStyles(({ token }) => ({
  formWrap: {
    maxWidth: 640,
    paddingTop: 12,
  },
  cardFooter: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 8,
    marginTop: 24,
    paddingTop: 16,
    borderTop: `1px solid ${token.colorBorderSecondary}`,
  },
  copyBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '4px 10px',
    borderRadius: 6,
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
  },
  copyCode: {
    fontFamily:
      'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    fontSize: 12.5,
    color: token.colorText,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  consoleHint: {
    padding: '8px 12px',
    borderRadius: 6,
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
    fontSize: 13,
    color: token.colorTextSecondary,
  },
}));

export default function AuthSettingsPage() {
  const { styles } = useStyles();
  const { message } = App.useApp();
  const { t } = i18n.useI18n();

  const [emailForm] = Form.useForm();
  const [githubForm] = Form.useForm();
  const [testEmailForm] = Form.useForm();

  const [activeTab, setActiveTab] = useState<'email' | 'github'>('email');
  const [loading, setLoading] = useState(true);
  const [savingEmail, setSavingEmail] = useState(false);
  const [savingGitHub, setSavingGitHub] = useState(false);
  const [emailMeta, setEmailMeta] = useState<EmailAuthSettings | null>(null);
  const [githubMeta, setGitHubMeta] = useState<GitHubOAuthSettings | null>(
    null,
  );
  const [testModalOpen, setTestModalOpen] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [copied, setCopied] = useState(false);

  const senderMode: EmailSenderMode =
    Form.useWatch('sender_mode', emailForm) ?? 'smtp';
  const emailEnabled: boolean = Form.useWatch('enabled', emailForm) ?? false;
  const githubEnabled: boolean = Form.useWatch('enabled', githubForm) ?? false;

  const defaultCallbackUrl = `${window.location.origin}/api/v1/auth/github/callback`;

  useEffect(() => {
    getAuthSettings()
      .then((data) => {
        setEmailMeta(data.email);
        setGitHubMeta(data.github);
        emailForm.setFieldsValue({
          enabled: data.email.enabled,
          sender_mode: data.email.sender_mode,
          smtp_host: data.email.smtp_host ?? '',
          smtp_port: data.email.smtp_port ?? 587,
          smtp_username: data.email.smtp_username ?? '',
          smtp_password: '',
          smtp_from: data.email.smtp_from ?? '',
          smtp_use_tls: data.email.smtp_use_tls ?? true,
        });
        githubForm.setFieldsValue({
          enabled: data.github.enabled,
          client_id: data.github.client_id ?? '',
          client_secret: '',
          redirect_uri: data.github.redirect_uri ?? '',
        });
      })
      .finally(() => setLoading(false));
  }, [emailForm, githubForm]);

  const handleSaveEmail = async (values: {
    enabled: boolean;
    sender_mode: EmailSenderMode;
    smtp_host?: string;
    smtp_port: number;
    smtp_username?: string;
    smtp_password?: string;
    smtp_from?: string;
    smtp_use_tls: boolean;
  }) => {
    setSavingEmail(true);
    try {
      const updated = await updateEmailAuthSettings({
        ...values,
        smtp_password: values.smtp_password?.trim() || undefined,
      });
      setEmailMeta(updated);
      emailForm.setFieldValue('smtp_password', '');
      message.success(t('authSettings.email.saved'));
    } finally {
      setSavingEmail(false);
    }
  };

  const handleSaveGitHub = async (values: {
    enabled: boolean;
    client_id?: string;
    client_secret?: string;
    redirect_uri?: string;
  }) => {
    setSavingGitHub(true);
    try {
      const updated = await updateGitHubAuthSettings({
        ...values,
        client_secret: values.client_secret?.trim() || undefined,
      });
      setGitHubMeta(updated);
      githubForm.setFieldValue('client_secret', '');
      message.success(t('authSettings.github.saved'));
    } finally {
      setSavingGitHub(false);
    }
  };

  const handleCopyCallback = async () => {
    try {
      await navigator.clipboard.writeText(defaultCallbackUrl);
      setCopied(true);
      message.success(t('common.copied'));
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      message.warning(t('common.copyFailed'));
    }
  };

  const handleSendTest = async () => {
    const { to_email } = await testEmailForm.validateFields();
    setSendingTest(true);
    try {
      const tip = await sendTestEmail(to_email);
      message.success(tip || t('authSettings.email.testSent'));
      setTestModalOpen(false);
      testEmailForm.resetFields();
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <PageContainer title={false}>
      <Spin spinning={loading}>
        <ProCard
          tabs={{
            activeKey: activeTab,
            onChange: (key) => setActiveTab(key as 'email' | 'github'),
            items: [
              {
                key: 'email',
                label: (
                  <Space size={6}>
                    <MailOutlined />
                    <span>{t('authSettings.tab.email')}</span>
                    <Badge status={emailMeta?.enabled ? 'success' : 'default'} />
                  </Space>
                ),
                children: (
                  <>
                  <div className={styles.formWrap}>
                    <Form
                      form={emailForm}
                      layout="horizontal"
                      labelCol={{ flex: FORM_LABEL_WIDTH }}
                      wrapperCol={{ flex: 1 }}
                      labelAlign="right"
                      requiredMark={false}
                      onFinish={handleSaveEmail}
                      initialValues={{
                        enabled: false,
                        sender_mode: 'smtp',
                        smtp_port: 587,
                        smtp_use_tls: true,
                      }}
                    >
                      <Form.Item
                        label={t('authSettings.email.senderMode')}
                        name="sender_mode"
                      >
                        <Segmented<EmailSenderMode>
                          options={[
                            {
                              label: t('authSettings.email.mode.smtp'),
                              value: 'smtp',
                            },
                            {
                              label: t('authSettings.email.mode.console'),
                              value: 'console',
                            },
                          ]}
                        />
                      </Form.Item>

                      {senderMode === 'console' ? (
                        <Form.Item label={t('authSettings.email.consoleLabel')}>
                          <div className={styles.consoleHint}>
                            {t('authSettings.email.consoleHint')}
                          </div>
                        </Form.Item>
                      ) : (
                        <>
                          <Form.Item
                            label={t('authSettings.email.smtpHost')}
                            name="smtp_host"
                            rules={
                              emailEnabled
                                ? [
                                    {
                                      required: true,
                                      message: t(
                                        'authSettings.email.smtpHostRequired',
                                      ),
                                    },
                                  ]
                                : []
                            }
                          >
                            <Input placeholder="smtp.example.com" />
                          </Form.Item>

                          <Form.Item
                            label={t('authSettings.email.smtpPort')}
                            name="smtp_port"
                            rules={[
                              {
                                required: true,
                                message: t(
                                  'authSettings.email.smtpPortRequired',
                                ),
                              },
                            ]}
                          >
                            <InputNumber
                              min={1}
                              max={65535}
                              style={{ width: 140 }}
                            />
                          </Form.Item>

                          <Form.Item
                            label={t('authSettings.email.starttls')}
                            name="smtp_use_tls"
                            valuePropName="checked"
                          >
                            <Switch />
                          </Form.Item>

                          <Form.Item
                            label={t('authSettings.email.smtpUsername')}
                            name="smtp_username"
                            rules={
                              emailEnabled
                                ? [
                                    {
                                      required: true,
                                      message: t(
                                        'authSettings.email.smtpUsernameRequired',
                                      ),
                                    },
                                  ]
                                : []
                            }
                          >
                            <Input placeholder="noreply@example.com" />
                          </Form.Item>

                          <Form.Item
                            label={t('authSettings.email.smtpPassword')}
                          >
                            <Form.Item name="smtp_password" noStyle>
                              <Input.Password
                                autoComplete="new-password"
                                placeholder={
                                  emailMeta?.has_smtp_password
                                    ? t('authSettings.email.smtpPasswordKeep')
                                    : t(
                                        'authSettings.email.smtpPasswordPlaceholder',
                                      )
                                }
                              />
                            </Form.Item>
                            {emailMeta?.has_smtp_password && (
                              <Tag
                                color="success"
                                bordered={false}
                                style={{ marginTop: 6 }}
                              >
                                {t('authSettings.savedTag')}
                              </Tag>
                            )}
                          </Form.Item>

                          <Form.Item
                            label={t('authSettings.email.smtpFrom')}
                            name="smtp_from"
                          >
                            <Input
                              placeholder={t(
                                'authSettings.email.smtpFromPlaceholder',
                              )}
                            />
                          </Form.Item>
                        </>
                      )}

                      <Form.Item
                        label={t('authSettings.email.enable')}
                        name="enabled"
                        valuePropName="checked"
                        style={{ marginBottom: 0 }}
                      >
                        <Switch />
                      </Form.Item>
                    </Form>
                  </div>
                  <div className={styles.cardFooter}>
                    <Button
                      type="primary"
                      loading={savingEmail}
                      onClick={() => emailForm.submit()}
                    >
                      {t('common.save')}
                    </Button>
                    <Button
                      icon={<SendOutlined />}
                      onClick={() => setTestModalOpen(true)}
                    >
                      {t('authSettings.email.sendTest')}
                    </Button>
                  </div>
                </>
                ),
              },
              {
                key: 'github',
                label: (
                  <Space size={6}>
                    <GithubOutlined />
                    <span>{t('authSettings.tab.github')}</span>
                    <Badge status={githubMeta?.enabled ? 'success' : 'default'} />
                  </Space>
                ),
                children: (
                  <>
                  <div className={styles.formWrap}>
                    <Form
                      form={githubForm}
                      layout="horizontal"
                      labelCol={{ flex: FORM_LABEL_WIDTH }}
                      wrapperCol={{ flex: 1 }}
                      labelAlign="right"
                      requiredMark={false}
                      onFinish={handleSaveGitHub}
                      initialValues={{ enabled: false }}
                    >
                      <Form.Item
                        label={
                          <Space size={4}>
                            <span>{t('authSettings.github.callback')}</span>
                            <Tooltip
                              title={t('authSettings.github.callbackTooltip')}
                            >
                              <QuestionCircleOutlined
                                style={{ color: '#8c8c8c' }}
                              />
                            </Tooltip>
                          </Space>
                        }
                      >
                        <div className={styles.copyBar}>
                          <span className={styles.copyCode}>
                            {defaultCallbackUrl}
                          </span>
                          <Button
                            size="small"
                            type="text"
                            icon={copied ? <CheckOutlined /> : <CopyOutlined />}
                            onClick={handleCopyCallback}
                          >
                            {copied ? t('common.copied') : t('common.copy')}
                          </Button>
                        </div>
                      </Form.Item>

                      <Form.Item
                        label={t('authSettings.github.clientId')}
                        name="client_id"
                        rules={
                          githubEnabled
                            ? [
                                {
                                  required: true,
                                  message: t(
                                    'authSettings.github.clientIdRequired',
                                  ),
                                },
                              ]
                            : []
                        }
                      >
                        <Input placeholder="Ov23li..." />
                      </Form.Item>

                      <Form.Item label={t('authSettings.github.clientSecret')}>
                        <Form.Item
                          name="client_secret"
                          noStyle
                          rules={
                            githubEnabled && !githubMeta?.has_client_secret
                              ? [
                                  {
                                    required: true,
                                    message: t(
                                      'authSettings.github.clientSecretRequired',
                                    ),
                                  },
                                ]
                              : []
                          }
                        >
                          <Input.Password
                            autoComplete="new-password"
                            placeholder={
                              githubMeta?.has_client_secret
                                ? t('authSettings.github.clientSecretKeep')
                                : t(
                                    'authSettings.github.clientSecretPlaceholder',
                                  )
                            }
                          />
                        </Form.Item>
                        {githubMeta?.has_client_secret && (
                          <Tag
                            color="success"
                            bordered={false}
                            style={{ marginTop: 6 }}
                          >
                            {t('authSettings.savedTag')}
                          </Tag>
                        )}
                      </Form.Item>

                      <Form.Item
                        label={t('authSettings.github.customCallback')}
                        name="redirect_uri"
                      >
                        <Input
                          placeholder={t(
                            'authSettings.github.customCallbackPlaceholder',
                          )}
                        />
                      </Form.Item>

                      <Form.Item
                        label={t('authSettings.github.enable')}
                        name="enabled"
                        valuePropName="checked"
                        style={{ marginBottom: 0 }}
                      >
                        <Switch />
                      </Form.Item>
                    </Form>
                  </div>
                  <div className={styles.cardFooter}>
                    <Button
                      type="primary"
                      loading={savingGitHub}
                      onClick={() => githubForm.submit()}
                    >
                      {t('common.save')}
                    </Button>
                  </div>
                </>
                ),
              },
            ],
          }}
        />
      </Spin>

      <Modal
        title={t('authSettings.email.testTitle')}
        width={400}
        open={testModalOpen}
        onCancel={() => setTestModalOpen(false)}
        onOk={handleSendTest}
        confirmLoading={sendingTest}
        okText={t('authSettings.email.testSend')}
        cancelText={t('common.cancel')}
        destroyOnHidden
      >
        <Form form={testEmailForm} layout="vertical" style={{ marginTop: 12 }}>
          <Form.Item
            name="to_email"
            label={t('authSettings.email.testToLabel')}
            rules={[
              {
                required: true,
                message: t('authSettings.email.testToRequired'),
              },
              {
                type: 'email',
                message: t('auth.register.emailInvalid'),
              },
            ]}
          >
            <Input placeholder="name@example.com" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
