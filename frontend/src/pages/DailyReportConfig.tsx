import { useState } from 'react'
import { Link } from 'react-router-dom'
import { QueryFailure } from '../components/QueryFailure'
import {
  Card, Form, Input, Switch, Button, Space, Tag, Table,
  Alert, Descriptions, Modal, Typography, Divider, Spin, Empty, Row, Col,
  Tooltip, Badge, Select,
} from 'antd'
import {
  MailOutlined, SendOutlined, SettingOutlined, HistoryOutlined,
  CheckCircleOutlined, CloseCircleOutlined, ClockCircleOutlined, InfoCircleOutlined
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import {
  useReportConfig, useUpdateReportConfig,
  useReportHistory, useLatestReport, useGenerateReportDraft, useSendReportDraft,
} from '../hooks/useDailyReport'
import type { DailyReportConfigUpdate, DailyReportHistoryItem } from '../services/dailyReport'
import { getReportDraftPreview } from '../services/dailyReport'
import { usePermissions } from '../hooks/usePermissions'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import './DailyReportConfig.tsx.css'

const { Text } = Typography

const reportStatusLabel = (status: string) => ({
  generating: '生成中',
  draft: '草稿待确认',
  sending: '发送中',
  sent: '已发送',
  failed: '失败',
}[status] || status)

function DailyReportConfigPage() {
  const can = usePermissions()
  const canGenerate = can('digest.generate')

  const configQuery = useReportConfig()
  const { data: config, isLoading: configLoading } = configQuery
  const updateConfig = useUpdateReportConfig()
  const generateDraft = useGenerateReportDraft()
  const sendDraft = useSendReportDraft()
  const historyQuery = useReportHistory(20, 0)
  const { data: historyData, isLoading: historyLoading } = historyQuery
  const latestQuery = useLatestReport()
  const { data: latestData, isLoading: latestLoading } = latestQuery

  const [configForm] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const [triggering, setTriggering] = useState(false)
  const [triggerResult, setTriggerResult] = useState<{ success: boolean; message: string } | null>(null)
  const [triggerDate, setTriggerDate] = useState<string>('')
  const [emailPreviewHtml, setEmailPreviewHtml] = useState('')
  const [emailPreviewOpen, setEmailPreviewOpen] = useState(false)
  const [emailPreviewLoading, setEmailPreviewLoading] = useState(false)

  const handlePreviewDraft = async (reportId: number) => {
    setEmailPreviewLoading(true)
    try {
      setEmailPreviewHtml(await getReportDraftPreview(reportId))
      setEmailPreviewOpen(true)
    } catch (err: unknown) {
      Modal.error({ title: '预览失败', content: err instanceof Error ? err.message : '无法生成最终邮件预览' })
    } finally {
      setEmailPreviewLoading(false)
    }
  }

  const handleGenerateDraft = async () => {
    setTriggering(true)
    setTriggerResult(null)
    try {
      const result = await generateDraft.mutateAsync(triggerDate || undefined)
      setTriggerResult({ success: result.success, message: result.message })
      if (result.success) Modal.success({ title: '草稿已生成', content: '请检查最新报告，确认内容后再发送。' })
    } catch (err: unknown) {
      setTriggerResult({ success: false, message: err instanceof Error ? err.message : '生成草稿失败' })
    } finally {
      setTriggering(false)
    }
  }

  const handleSendDraft = (reportId: number) => {
    Modal.confirm({
      title: '确认发送这份日报？',
      content: '邮件将使用当前预览内容，不会重新调用 AI 生成。',
      okText: '确认发送',
      cancelText: '继续检查',
      onOk: async () => {
        const result = await sendDraft.mutateAsync(reportId)
        if (!result.success) throw new Error(result.message)
      },
    })
  }

  const handleSaveConfig = async () => {
    try {
      const values = await configForm.validateFields()
      setSaving(true)
      const update: DailyReportConfigUpdate = {}
      if (values.report_recipients !== config?.report_recipients) update.report_recipients = values.report_recipients
      if (values.report_cc_recipients !== config?.report_cc_recipients) update.report_cc_recipients = values.report_cc_recipients
      if (values.report_subject_template !== config?.report_subject_template) update.report_subject_template = values.report_subject_template
      if (values.report_schedule_hour !== config?.report_schedule_hour) update.report_schedule_hour = values.report_schedule_hour
      if (values.report_schedule_minute !== config?.report_schedule_minute) update.report_schedule_minute = values.report_schedule_minute
      if (values.report_enabled !== config?.report_enabled) update.report_enabled = values.report_enabled

      if (Object.keys(update).length === 0) {
        Modal.info({ title: '无变更', content: '配置没有变化，无需保存' })
        setSaving(false)
        return
      }

      await updateConfig.mutateAsync(update)
      Modal.success({ title: '保存成功', content: '报告配置已更新' })
    } catch {
      Modal.error({ title: '保存失败', content: '请检查网络连接后重试。' })
    } finally {
      setSaving(false)
    }
  }

  const renderSummaryCard = (label: string, value: string | number, className = '') => (
    <div className={`report-summary-card ${className}`}>
      <div className="value">{value}</div>
      <div className="label">{label}</div>
    </div>
  )

  const renderLatestReport = () => {
    if (latestLoading) {
      return (
        <Card className="stripe-card report-latest-card" title={<Space><HistoryOutlined />最新报告详情</Space>} size="small">
          <div className="report-state-box">
            <Spin />
          </div>
        </Card>
      )
    }
    if (latestQuery.isError && !latestData) return null
    if (!latestData || ('message' in latestData && latestData.message)) {
      return (
        <Card className="stripe-card report-latest-card" title={<Space><HistoryOutlined />最新报告详情</Space>} size="small">
          <div className="report-state-box">
            <Empty description="暂无报告记录" />
          </div>
        </Card>
      )
    }
    const report = latestData as Exclude<typeof latestData, { message: string; data: null }>
    const ci = report.ci_summary as Record<string, unknown> || {}
    const model = report.model_summary as Record<string, unknown> || {}
    const gh = report.github_summary as Record<string, unknown> || {}
    const ciTotal = Number(ci.total_runs) || 0
    const ciSuccess = Number(ci.success_runs) || 0
    const ciFailure = Number(ci.failure_runs) || 0
    const ciRate = Number(ci.success_rate) || 0
    const modelTotal = Number(model.total_reports) || 0
    const modelPass = Number(model.pass_count) || 0
    const modelFail = Number(model.fail_count) || 0
    const modelRate = Number(model.pass_rate) || 0

    return (
      <Card className="stripe-card report-latest-card" title={<Space><HistoryOutlined />最新报告详情</Space>} size="small">
        <Descriptions column={{ xs: 1, sm: 2 }} size="small" bordered className="report-detail-descriptions">
          <Descriptions.Item label="报告日期">{report.report_date}</Descriptions.Item>
          <Descriptions.Item label="状态">
            <Tag color={report.status === 'sent' ? 'green' : report.status === 'failed' ? 'red' : 'orange'}>
              {reportStatusLabel(report.status)}
            </Tag>
          </Descriptions.Item>
        </Descriptions>
        <Divider orientation="left" plain>CI 概况</Divider>
        <div className="report-summary-grid">
          {renderSummaryCard('总运行数', ciTotal)}
          {renderSummaryCard('通过', ciSuccess, ciSuccess > 0 ? 'success' : '')}
          {renderSummaryCard('失败', ciFailure, ciFailure > 0 ? 'danger' : '')}
          {renderSummaryCard(
            '通过率',
            ciTotal > 0 ? `${ciRate.toFixed(1)}%` : '—',
            ciTotal === 0 ? '' : ciRate >= 90 ? 'success' : ciRate >= 70 ? 'warning' : 'danger',
          )}
        </div>
        <Divider orientation="left" plain>模型验证</Divider>
        <div className="report-summary-grid">
          {renderSummaryCard('报告数', modelTotal)}
          {renderSummaryCard('Pass', modelPass, modelPass > 0 ? 'success' : '')}
          {renderSummaryCard('Fail', modelFail, modelFail > 0 ? 'danger' : '')}
          {renderSummaryCard(
            '通过率',
            modelTotal > 0 ? `${modelRate.toFixed(1)}%` : '—',
            modelTotal === 0 ? '' : modelRate >= 90 ? 'success' : modelRate >= 70 ? 'warning' : 'danger',
          )}
        </div>
        <Divider orientation="left" plain>GitHub 活动</Divider>
        <div className="report-summary-grid">
          {renderSummaryCard('PR', gh.pr_count as number || 0)}
          {renderSummaryCard('Issue', gh.issue_count as number || 0)}
          {renderSummaryCard('Commit', gh.commit_count as number || 0)}
          {can('digest.preview') && renderSummaryCard('AI 概要', (gh.ai_summary_snippet || report.ai_report_content) ? '有' : '无', (gh.ai_summary_snippet || report.ai_report_content) ? 'success' : '')}
        </div>
        {can('digest.preview') && report.ai_report_content && (
          <div className="report-markdown-section">
            <div className="report-markdown-header">
              📊 LLM 运行报告
            </div>
            <div className="report-markdown-body">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {report.ai_report_content}
              </ReactMarkdown>
            </div>
          </div>
        )}
      </Card>
    )
  }

  const historyColumns: ColumnsType<DailyReportHistoryItem> = [
    {
      title: '报告日期',
      dataIndex: 'report_date',
      key: 'report_date',
      width: 120,
      sorter: (a, b) => a.report_date.localeCompare(b.report_date),
      defaultSortOrder: 'descend',
    },
    {
      title: '主题',
      dataIndex: 'subject',
      key: 'subject',
      ellipsis: true,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status: string) => (
        <Space size={6} className="report-status-cell">
          <span className={`report-status-dot ${status}`} />
          <Tag color={status === 'sent' ? 'green' : status === 'failed' ? 'red' : 'orange'}>
            {reportStatusLabel(status)}
          </Tag>
        </Space>
      ),
    },
    {
      title: '收件人',
      dataIndex: 'recipients',
      key: 'recipients',
      ellipsis: true,
      width: 200,
    },
    {
      title: '发送时间',
      dataIndex: 'sent_at',
      key: 'sent_at',
      width: 180,
      render: (v: string | null) => v ? dayjs(v).format('YYYY-MM-DD HH:mm:ss') : '-',
    },
    {
      title: '错误信息',
      dataIndex: 'error_message',
      key: 'error_message',
      ellipsis: true,
      render: (v: string | null) => v ? <Text type="danger" ellipsis>{v}</Text> : '-',
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 180,
      render: (v: string) => dayjs(v).format('YYYY-MM-DD HH:mm:ss'),
    },
  ]

  return (
    <div className="stripe-page-container daily-report-page">
      {configQuery.isError && (
        <QueryFailure subject="日报配置" hasData={!!config} retrying={configQuery.isFetching} onRetry={configQuery.refetch} />
      )}
      {latestQuery.isError && (
        <QueryFailure subject="最新报告" hasData={!!latestData} retrying={latestQuery.isFetching} onRetry={latestQuery.refetch} />
      )}

      <section
        className={`report-overview${canGenerate ? ' report-overview--with-action' : ''}`}
        aria-label="日报运行状态"
        aria-busy={configLoading || latestLoading}
      >
        <div className="report-overview-item">
          <span className="report-overview-icon"><ClockCircleOutlined /></span>
          <div>
            <small>计划发送</small>
            <strong>{!config ? '—' : config.report_enabled
              ? `${String(config.report_schedule_hour).padStart(2, '0')}:${String(config.report_schedule_minute).padStart(2, '0')}`
              : '未启用'}</strong>
            {config?.report_enabled && <em>每天 · 北京时间</em>}
          </div>
        </div>
        <div className="report-overview-item">
          <span className="report-overview-icon"><MailOutlined /></span>
          <div>
            <small>收件范围</small>
            <strong>{config ? `${config.recipient_count ?? config.report_recipients?.split(',').filter(address => address.trim()).length ?? 0} 人` : '—'}</strong>
            {config && <em>{(config.cc_count ?? config.report_cc_recipients) ? '包含抄送人' : '无抄送'}</em>}
          </div>
        </div>
        <div className="report-overview-item">
          <span className="report-overview-icon"><HistoryOutlined /></span>
          <div>
            <small>最新报告</small>
            <strong>{!latestData ? '—' : 'message' in latestData ? '暂无记录' : reportStatusLabel(latestData.status)}</strong>
            {(can('digest.preview') || can('digest.send')) && latestData && !('message' in latestData) && <em>{latestData.report_date}</em>}
          </div>
        </div>
        {canGenerate && (
          <div className="report-overview-action">
            <Tooltip title="生成草稿，不会立即发送邮件">
              <Button
                type="primary"
                icon={<SendOutlined />}
                loading={triggering}
                onClick={handleGenerateDraft}
                className="stripe-btn-primary"
              >
                生成日报草稿
              </Button>
            </Tooltip>
          </div>
        )}
      </section>

      {triggerResult && (
        <Alert
          type={triggerResult.success ? 'success' : 'error'}
          showIcon
          icon={triggerResult.success ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
          message={triggerResult.message}
          closable
          onClose={() => setTriggerResult(null)}
          style={{ marginBottom: 16 }}
        />
      )}

      {can('digest.edit') && (configLoading || !!config) && (
        <Card
          className="stripe-card report-config-section"
          title={<Space><SettingOutlined />邮件推送配置</Space>}
          loading={configLoading}
        >
          <Form
            form={configForm}
            layout="vertical"
            initialValues={config || {}}
            onFinish={handleSaveConfig}
            className="report-config-form"
          >
            <Alert
              type="info"
              showIcon
              icon={<InfoCircleOutlined />}
              message={
                <span>
                  通知服务配置已提取至独立页面，邮件通道供每日报告和告警规则共用。
                  <Link to="/admin/notifications" className="report-inline-link">前往配置</Link>
                </span>
              }
              className="report-config-callout"
            />

            <Divider orientation="left" plain>发送时间</Divider>
            <Row gutter={[20, 0]}>
              <Col xs={24} sm={12} md={8}>
                <Form.Item label="定时发送" help="每天定时发送日报的时间">
                  <Space align="center">
                    <Form.Item name="report_schedule_hour" noStyle>
                      <Select style={{ width: 84 }}
                        options={Array.from({length:24},(_,i)=>({value:i, label:String(i).padStart(2,'0')}))}
                      />
                    </Form.Item>
                    <span className="report-time-sep">:</span>
                    <Form.Item name="report_schedule_minute" noStyle>
                      <Select style={{ width: 84 }}
                        options={Array.from({length:12},(_,i)=>({value:i*5, label:String(i*5).padStart(2,'0')}))}
                      />
                    </Form.Item>
                  </Space>
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item label="启用状态" name="report_enabled" valuePropName="checked">
                  <Switch checkedChildren="开" unCheckedChildren="关" />
                </Form.Item>
              </Col>
            </Row>

            <Divider orientation="left" plain>邮件内容</Divider>
            <Row gutter={[20, 0]}>
              <Col xs={24} md={12}>
                <Form.Item label="收件人" name="report_recipients" rules={[{ required: true, message: '请输入收件人' }]}>
                  <Input placeholder="admin1@example.com, admin2@example.com" />
                </Form.Item>
                <div className="smtp-password-hint report-field-hint"><InfoCircleOutlined /> 多个收件人用逗号分隔</div>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item label="抄送" name="report_cc_recipients">
                  <Input placeholder="cc1@example.com, cc2@example.com" />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item label="邮件主题模板" name="report_subject_template">
                  <Input placeholder="vLLM Ascend 运行报告 - {date}" />
                </Form.Item>
                <div className="smtp-password-hint report-field-hint"><InfoCircleOutlined /> {'{date}'} 会替换为报告日期</div>
              </Col>
            </Row>

            <Divider className="report-form-actions-divider" />
            <Space className="report-form-actions">
              <Button type="primary" htmlType="submit" loading={saving} icon={<SettingOutlined />}>
                保存配置
              </Button>
              <Button onClick={() => configForm.resetFields()}>
                重置
              </Button>
            </Space>
          </Form>
        </Card>
      )}

      <Row gutter={[20, 20]} className="report-workspace">
        <Col xs={24} xl={14}>
          <Card
            className="stripe-card report-history-card"
            title={<Space><HistoryOutlined />发送历史</Space>}
            extra={<Badge count={historyData?.total || 0} className="report-history-badge" />}
          >
            {historyQuery.isError && (
              <QueryFailure subject="发送历史" hasData={!!historyData} onRetry={historyQuery.refetch} retrying={historyQuery.isFetching} />
            )}
            {(!historyQuery.isError || historyData) && <Table
              className="report-history-table"
              scroll={{ x: 1120 }}
              dataSource={historyData?.items || []}
              columns={historyColumns}
              rowKey="id"
              loading={historyLoading}
              size="small"
              pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (t) => `共 ${t} 条` }}
            />}
          </Card>
        </Col>
          <Col xs={24} xl={10}>
            <Space direction="vertical" style={{ width: '100%' }} size={16}>
              {canGenerate && (<Card className="stripe-card report-trigger-card" title={<Space><SendOutlined />手动触发</Space>} size="small">
                <Form layout="inline" className="report-trigger-form">
                  <Form.Item label="报告日期" className="report-trigger-date-item">
                    <Input
                      placeholder="留空则默认昨天，格式 YYYY-MM-DD"
                      value={triggerDate}
                      onChange={(e) => setTriggerDate(e.target.value)}
                    />
                  </Form.Item>
                  <Form.Item className="report-trigger-action-item">
                    <Button
                      type="primary"
                      icon={<SendOutlined />}
                      loading={triggering}
                      onClick={handleGenerateDraft}
                    >
                      生成草稿
                    </Button>
                  </Form.Item>
                </Form>
                <div className="smtp-password-hint report-trigger-hint">
                  <InfoCircleOutlined /> 先生成草稿并检查内容，确认后才会发送邮件
                </div>
              </Card>)}
              {latestData && !('message' in latestData) && latestData.status === 'draft' && (
                <Alert
                  type="warning"
                  showIcon
                  message="草稿等待确认"
                  description="请检查下方数据和 AI 内容。发送时会使用当前预览，不会重新生成正文。"
                  action={<Space wrap>
                    {can('digest.preview') && (<Button loading={emailPreviewLoading} onClick={() => handlePreviewDraft(latestData.id)}>预览最终邮件</Button>)}
                    {can('digest.send') && (<Button type="primary" icon={<SendOutlined />} loading={sendDraft.isPending} onClick={() => handleSendDraft(latestData.id)}>确认并发送</Button>)}
                  </Space>}
                />
              )}
              {renderLatestReport()}
            </Space>
          </Col>
      </Row>
      <Modal
        title="最终邮件预览"
        open={emailPreviewOpen}
        onCancel={() => setEmailPreviewOpen(false)}
        footer={null}
        width={820}
        destroyOnClose
      >
        <iframe
          title="最终邮件预览"
          srcDoc={emailPreviewHtml}
          sandbox=""
          className="report-email-preview-frame"
        />
      </Modal>
    </div>
  )
}

export default DailyReportConfigPage
