import { errorText, responseErrorText } from '../utils/requestError'
import type { KeyboardEvent, ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert, Button, Card, Form, Input, InputNumber, Modal, Space, Spin, Switch, Tag,
} from 'antd'
import {
  ArrowDownOutlined, BarChartOutlined, CheckCircleOutlined, CloseCircleOutlined,
  ExperimentOutlined, HistoryOutlined, InboxOutlined, MailOutlined,
  MessageOutlined, NotificationOutlined, PhoneOutlined, SendOutlined, SettingOutlined, TeamOutlined,
} from '@ant-design/icons'
import { useSmtpConfig, useUpdateSmtpConfig } from '../hooks/useSmtpConfig'
import type { SmtpConfigUpdate, SmtpTestResult } from '../services/smtpConfig'
import { testSmtpConnection } from '../services/smtpConfig'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { useSmsConfig, useVoiceConfig } from '../hooks/useNotifications'
import ContactsPanel from '../components/notifications/ContactsPanel'
import DeliveriesPanel from '../components/notifications/DeliveriesPanel'
import SmsPanel from '../components/notifications/SmsPanel'
import VoicePanel from '../components/notifications/VoicePanel'
import PolicyPanel from '../components/notifications/PolicyPanel'
import MetricsPanel from '../components/notifications/MetricsPanel'
import InboxPanel from '../components/notifications/InboxPanel'
import { PanelHeader, SectionCard } from '../components/notifications/ui'
import './NotificationCenter.css'

type NotificationTabKey =
  | 'email'
  | 'sms'
  | 'voice'
  | 'policy'
  | 'contacts'
  | 'metrics'
  | 'deliveries'
  | 'mock-inbox'

interface NavItem {
  key: NotificationTabKey
  label: string
  icon: ReactNode
  status?: { ok: boolean; text: string }
}

interface NavGroup {
  id: string
  title: string
  items: NavItem[]
}

function SmtpConfigPage() {
  const { data: currentUser } = useCurrentUser()
  const isSuperAdmin = currentUser?.role === 'super_admin'
  const isAdmin = currentUser?.role === 'admin' || isSuperAdmin

  const { data: config, isLoading } = useSmtpConfig()
  const { data: smsConfig } = useSmsConfig()
  const { data: voiceConfig } = useVoiceConfig()
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<SmtpTestResult | null>(null)
  const updateConfig = useUpdateSmtpConfig()

  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const [activeTab, setActiveTab] = useState<NotificationTabKey>('email')
  const tabRefs = useRef<Partial<Record<NotificationTabKey, HTMLButtonElement | null>>>({})

  const emailReady = Boolean(config?.smtp_host)
  const smsReady = Boolean(smsConfig?.enabled)
  const voiceReady = Boolean(voiceConfig?.enabled)
  const readyCount = [emailReady, smsReady, voiceReady].filter(Boolean).length

  const navGroups = useMemo<NavGroup[]>(() => [
    {
      id: 'channels',
      title: '通知通道',
      items: [
        { key: 'email', label: '邮件', icon: <MailOutlined />, status: { ok: emailReady, text: emailReady ? '已配置' : '未配置' } },
        { key: 'sms', label: '短信', icon: <MessageOutlined />, status: { ok: smsReady, text: smsReady ? '已启用' : '未启用' } },
        { key: 'voice', label: '语音电话', icon: <PhoneOutlined />, status: { ok: voiceReady, text: voiceReady ? '已启用' : '未启用' } },
      ],
    },
    {
      id: 'rules',
      title: '策略与对象',
      items: [
        { key: 'policy', label: '通知策略', icon: <SettingOutlined /> },
        { key: 'contacts', label: '联系人', icon: <TeamOutlined /> },
      ],
    },
    {
      id: 'audit',
      title: '监控与审计',
      items: [
        { key: 'metrics', label: '运营指标', icon: <BarChartOutlined /> },
        { key: 'deliveries', label: '发送记录', icon: <HistoryOutlined /> },
        { key: 'mock-inbox', label: '收件箱', icon: <InboxOutlined /> },
      ],
    },
  ], [emailReady, smsReady, voiceReady])

  const flatNavKeys = useMemo(
    () => navGroups.flatMap((group) => group.items.map((item) => item.key)),
    [navGroups],
  )

  const handleNavKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = flatNavKeys.indexOf(activeTab)
    if (currentIndex === -1) return
    let nextIndex = -1
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % flatNavKeys.length
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + flatNavKeys.length) % flatNavKeys.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = flatNavKeys.length - 1
    }
    if (nextIndex !== -1) {
      event.preventDefault()
      const nextKey = flatNavKeys[nextIndex]
      setActiveTab(nextKey)
      tabRefs.current[nextKey]?.focus()
    }
  }, [activeTab, flatNavKeys])

  useEffect(() => {
    if (config) {
      form.setFieldsValue({
        smtp_host: config.smtp_host,
        smtp_port: config.smtp_port,
        smtp_username: config.smtp_username,
        smtp_use_tls: config.smtp_use_tls,
        from_email: config.from_email,
      })
    }
  }, [config, form])

  const handleSave = async () => {
    const values = await form.validateFields()
    setSaving(true)
    try {
      const update: SmtpConfigUpdate = {}
      if (values.smtp_host !== config?.smtp_host) update.smtp_host = values.smtp_host
      if (values.smtp_port !== config?.smtp_port) update.smtp_port = values.smtp_port
      if (values.smtp_username !== config?.smtp_username) update.smtp_username = values.smtp_username
      if (values.smtp_password) update.smtp_password = values.smtp_password
      if (values.smtp_use_tls !== config?.smtp_use_tls) update.smtp_use_tls = values.smtp_use_tls
      if (values.from_email !== config?.from_email) update.from_email = values.from_email

      if (Object.keys(update).length === 0) {
        Modal.info({ title: '无变更', content: '配置没有变化，无需保存' })
        return
      }
      await updateConfig.mutateAsync(update)
      Modal.success({ title: '保存成功', content: 'SMTP 配置已更新' })
      form.setFieldValue('smtp_password', '')
    } catch (e) {
      const msg = responseErrorText(e) || errorText(e) || '未知错误'
      Modal.error({ title: '保存失败', content: msg })
    } finally {
      setSaving(false)
    }
  }

  if (!isAdmin) {
    return (
      <Card>
        <Alert type="error" message="权限不足" description="仅管理员可访问通知服务" showIcon />
      </Card>
    )
  }

  return (
    <div className="notification-center ws-container-scope ws-stack">
      <div className="nc-page-header">
        <div>
          <h1 className="nc-page-title">
            <span className="nc-page-icon"><NotificationOutlined /></span>
            通知服务
          </h1>
          <div className="nc-page-subtitle">
            统一管理邮件、短信、语音电话、联系人与通知策略。告警按语音 → 短信 → 邮件降级，所有发送与 IVR 操作均可追溯。
          </div>
        </div>
        <div className="nc-status-strip">
          <Tag
            bordered={false}
            color={readyCount === 3 ? 'success' : readyCount > 0 ? 'processing' : 'warning'}
            style={{ borderRadius: 12, paddingInline: 10 }}
          >
            通道就绪 {readyCount} / 3
          </Tag>
        </div>
      </div>

      <div className="ws-master-detail ws-master-detail--compact nc-workspace">
        <aside className="ws-master-detail__rail ws-master-detail__rail--sticky">
          <nav className="ws-section-card ws-section-card--compact nc-nav-card" aria-label="通知服务导航">
            <div
              className="nc-nav-groups"
              role="tablist"
              aria-orientation="vertical"
              onKeyDown={handleNavKeyDown}
            >
              {navGroups.map((group) => (
                <div key={group.id} className="nc-nav-group">
                  <div className="nc-nav-group-title">{group.title}</div>
                  <div className="nc-nav-list">
                    {group.items.map((item) => {
                      const selected = activeTab === item.key
                      return (
                        <button
                          key={item.key}
                          ref={(node) => { tabRefs.current[item.key] = node }}
                          type="button"
                          role="tab"
                          id={`nc-tab-${item.key}`}
                          aria-selected={selected}
                          aria-controls="nc-tabpanel"
                          tabIndex={selected ? 0 : -1}
                          className={`nc-nav-item${selected ? ' is-active' : ''}`}
                          onClick={() => setActiveTab(item.key)}
                        >
                          <span className="nc-nav-item-main">
                            <span className="nc-nav-item-icon" aria-hidden="true">{item.icon}</span>
                            <span className="nc-nav-item-label">{item.label}</span>
                          </span>
                          {item.status && (
                            <span
                              className={`nc-nav-dot${item.status.ok ? ' is-ready' : ''}`}
                              title={`${item.label}：${item.status.text}`}
                              aria-label={item.status.text}
                            />
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </nav>
        </aside>

        <div
          id="nc-tabpanel"
          role="tabpanel"
          aria-labelledby={`nc-tab-${activeTab}`}
          className="ws-master-detail__main nc-detail-main"
        >
          {activeTab === 'email' && (
            <Card className="nc-panel nc-email-panel" styles={{ body: { padding: 20 } }}>
              <PanelHeader
                icon={<MailOutlined />}
                title="邮件通道"
                description="SMTP 配置供每日运行报告和告警通知共用，修改后立即生效。"
                actions={isSuperAdmin ? (
                  <>
                    <Button
                      icon={<ExperimentOutlined />}
                      loading={testing}
                      onClick={async () => {
                        const formValues = form.getFieldsValue()
                        if (!formValues.smtp_host && !config?.smtp_host) {
                          Modal.warning({ title: '请先填写并保存 SMTP 主机' })
                          return
                        }
                        setTesting(true)
                        setTestResult(null)
                        try {
                          if (!config?.smtp_host || formValues.smtp_host !== config.smtp_host
                            || formValues.smtp_port !== config.smtp_port
                            || formValues.smtp_username !== config.smtp_username
                            || formValues.from_email !== config.from_email
                            || formValues.smtp_password) {
                            await handleSave()
                          }
                          const result = await testSmtpConnection()
                          setTestResult(result)
                        } finally {
                          setTesting(false)
                        }
                      }}
                    >
                      测试连通性
                    </Button>
                    <Button type="primary" icon={<SendOutlined />} loading={saving} onClick={handleSave}>
                      保存配置
                    </Button>
                  </>
                ) : undefined}
              />

              {!isSuperAdmin && (
                <Alert type="warning" message="仅超级管理员可修改 SMTP 配置" showIcon className="nc-callout nc-callout-full" />
              )}

              {isLoading ? (
                <div className="nc-loading-state">
                  <Spin />
                </div>
              ) : (
                <div className="ws-bento-8-4 ws-bento-align-start nc-email-bento">
                  <div className="nc-email-forms">
                    <Form form={form} layout="vertical" disabled={!isSuperAdmin}>
                      <SectionCard
                        icon={<MailOutlined />}
                        title="连接参数"
                        description="SMTP 服务地址、端口与认证信息。"
                      >
                        <div className="nc-form-grid">
                          <div className="nc-col-8">
                            <Form.Item name="smtp_host" label="服务器地址" rules={[{ required: true, message: '请输入 SMTP 地址' }]} style={{ marginBottom: 14 }}>
                              <Input placeholder="smtp.example.com" />
                            </Form.Item>
                          </div>
                          <div className="nc-col-4">
                            <Form.Item name="smtp_port" label="端口" rules={[{ required: true }]} style={{ marginBottom: 14 }}>
                              <InputNumber min={1} max={65535} style={{ width: '100%' }} />
                            </Form.Item>
                          </div>
                          <div className="nc-col-6">
                            <Form.Item name="smtp_username" label="用户名" style={{ marginBottom: 0 }}>
                              <Input placeholder="noreply@example.com" />
                            </Form.Item>
                          </div>
                          <div className="nc-col-6">
                            <Form.Item
                              name="smtp_password"
                              label={<Space size={6}><span>密码</span>{config?.smtp_password_set && <Tag bordered={false} color="green" style={{ marginInlineEnd: 0 }}>已设置</Tag>}</Space>}
                              extra="留空则不修改"
                              style={{ marginBottom: 0 }}
                            >
                              <Input.Password
                                visibilityToggle
                                placeholder={config?.smtp_password_set ? '已设置，留空则不修改' : '输入 SMTP 密码'}
                              />
                            </Form.Item>
                          </div>
                        </div>
                      </SectionCard>
                      <SectionCard
                        icon={<SendOutlined />}
                        title="发件身份"
                        description="对外展示的发件人地址与传输加密方式。"
                        tone="purple"
                      >
                        <div className="nc-form-grid">
                          <div className="nc-col-8">
                            <Form.Item name="from_email" label="发件人邮箱" rules={[{ type: 'email', message: '请输入有效邮箱' }]} style={{ marginBottom: 0 }}>
                              <Input placeholder="dashboard@vllm-ascend.local" />
                            </Form.Item>
                          </div>
                          <div className="nc-col-4">
                            <Form.Item name="smtp_use_tls" label="TLS 加密" valuePropName="checked" style={{ marginBottom: 0 }}>
                              <Switch checkedChildren="开启" unCheckedChildren="关闭" />
                            </Form.Item>
                          </div>
                        </div>
                      </SectionCard>
                    </Form>
                  </div>

                  <div className="ws-stack ws-stack--sm nc-email-aside">
                    <section className="ws-section-card ws-section-card--subtle ws-section-card--compact nc-diag-card">
                      <div className="ws-section-header">
                        <div className="ws-section-header__copy">
                          <h3 className="ws-section-title">通道状态与连通性</h3>
                        </div>
                        <div className="ws-section-actions">
                          <Tag bordered={false} color={emailReady ? 'success' : 'warning'} style={{ marginInlineEnd: 0 }}>
                            {emailReady ? '已配置' : '未配置'}
                          </Tag>
                        </div>
                      </div>
                      <div className="ws-section-body nc-diag-body">
                        <dl className="nc-diag-dl">
                          <div className="nc-diag-row">
                            <dt>SMTP 服务</dt>
                            <dd>{emailReady ? `${config?.smtp_host}:${config?.smtp_port}` : '尚未配置'}</dd>
                          </div>
                          <div className="nc-diag-row">
                            <dt>认证账号</dt>
                            <dd>{config?.smtp_username || '无认证'}</dd>
                          </div>
                          <div className="nc-diag-row">
                            <dt>传输加密</dt>
                            <dd>{config?.smtp_use_tls ? 'TLS 已开启' : '未开启 TLS'}</dd>
                          </div>
                          <div className="nc-diag-row">
                            <dt>发件地址</dt>
                            <dd>{config?.from_email || '未设置'}</dd>
                          </div>
                        </dl>

                        {testing && (
                          <div className="nc-diag-pending">
                            <Spin size="small" />
                            <span>正在执行 SMTP 连通性诊断...</span>
                          </div>
                        )}

                        {testResult && (
                          <div className={`nc-diag-trace ${testResult.success ? 'is-ok' : 'is-fail'}`}>
                            <div className="nc-diag-trace-head">
                              <span className="nc-diag-trace-title">
                                {testResult.success ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
                                <span>{testResult.success ? '连通性测试通过' : '连通性测试失败'}</span>
                              </span>
                              <Button type="text" size="small" onClick={() => setTestResult(null)}>
                                清除
                              </Button>
                            </div>
                            <ol className="nc-diag-steps">
                              {testResult.steps.map((step, index) => (
                                <li key={index}>{step}</li>
                              ))}
                            </ol>
                          </div>
                        )}

                        {!testing && !testResult && (
                          <div className="nc-diag-hint">
                            {emailReady
                              ? '可点击右上角「测试连通性」逐步验证网络连接、TLS 握手与认证状态。'
                              : '请先完善左侧 SMTP 服务地址与认证信息并保存，以启用邮件通知。'}
                          </div>
                        )}
                      </div>
                    </section>

                    <section className="ws-section-card ws-section-card--subtle ws-section-card--compact nc-degradation-card">
                      <div className="ws-section-header">
                        <div className="ws-section-header__copy">
                          <h3 className="ws-section-title">告警降级链路</h3>
                          <p className="ws-section-subtitle">紧急告警按优先级自动逐级降级送达</p>
                        </div>
                      </div>
                      <div className="ws-section-body">
                        <div className="nc-chain">
                          <button
                            type="button"
                            className="nc-chain-node"
                            onClick={() => setActiveTab('voice')}
                          >
                            <span className="nc-chain-node-main">
                              <span className="nc-chain-badge">1</span>
                              <PhoneOutlined />
                              <span>语音电话</span>
                            </span>
                            <Tag bordered={false} color={voiceReady ? 'success' : 'default'} style={{ marginInlineEnd: 0 }}>
                              {voiceReady ? '已启用' : '未启用'}
                            </Tag>
                          </button>

                          <div className="nc-chain-arrow" aria-hidden="true">
                            <ArrowDownOutlined />
                            <span>未接听 / 静默 / 未启用时降级</span>
                          </div>

                          <button
                            type="button"
                            className="nc-chain-node"
                            onClick={() => setActiveTab('sms')}
                          >
                            <span className="nc-chain-node-main">
                              <span className="nc-chain-badge">2</span>
                              <MessageOutlined />
                              <span>短信</span>
                            </span>
                            <Tag bordered={false} color={smsReady ? 'success' : 'default'} style={{ marginInlineEnd: 0 }}>
                              {smsReady ? '已启用' : '未启用'}
                            </Tag>
                          </button>

                          <div className="nc-chain-arrow" aria-hidden="true">
                            <ArrowDownOutlined />
                            <span>最终兜底送达</span>
                          </div>

                          <div className="nc-chain-node is-current">
                            <span className="nc-chain-node-main">
                              <span className="nc-chain-badge">3</span>
                              <MailOutlined />
                              <span>邮件</span>
                            </span>
                            <Tag bordered={false} color={emailReady ? 'success' : 'warning'} style={{ marginInlineEnd: 0 }}>
                              {emailReady ? '已配置' : '未配置'}
                            </Tag>
                          </div>
                        </div>
                      </div>
                    </section>
                  </div>
                </div>
              )}
            </Card>
          )}
          {activeTab === 'contacts' && <ContactsPanel />}
          {activeTab === 'deliveries' && <DeliveriesPanel />}
          {activeTab === 'policy' && <PolicyPanel />}
          {activeTab === 'metrics' && <MetricsPanel />}
          {activeTab === 'sms' && <SmsPanel />}
          {activeTab === 'voice' && <VoicePanel />}
          {activeTab === 'mock-inbox' && <InboxPanel />}
        </div>
      </div>
    </div>
  )
}

export default SmtpConfigPage
