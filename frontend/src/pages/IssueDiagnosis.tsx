import { useState, useCallback, useEffect } from 'react'
import {
  Empty,
  Form,
  Select,
  Input,
  Button,
  Space,
  Alert,
  Typography,
  Upload,
  Tabs,
  Divider,
  Table,
  Tag,
  Modal,
  Checkbox,
  Statistic,
  message,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  RobotOutlined,
  CopyOutlined,
  DownloadOutlined,
  SearchOutlined,
  UploadOutlined,
  FileTextOutlined,
  HeartOutlined,
  EyeOutlined,
  StopOutlined,
  ReloadOutlined,
} from '@ant-design/icons'
import MarkdownRenderer from '../components/MarkdownRenderer'
import StreamMarkdownRenderer from '../components/StreamMarkdownRenderer'
import './IssueDiagnosis.css'
import { copyTextToClipboard, useIssueDiagnosis } from '../hooks/useIssueDiagnosis'
import {
  getDiagnosisHistory,
  getDiagnosisStats,
  getDiagnosisDetail,
  toggleDiagnosisLike,
  type DiagnosisHistoryItem,
  type DiagnosisStats,
} from '../services/issueDiagnosis'

const { Title, Text } = Typography

const TYPE_TAG_MAP: Record<string, { color: string; label: string }> = {
  pr_pipeline: { color: 'purple', label: 'PR流水线' },
  ci_job: { color: 'blue', label: 'Nightly Job' },
  manual: { color: 'default', label: '手动' },
}

function formatDuration(seconds: number | null | undefined) {
  if (seconds == null) return '-'
  return `${seconds.toFixed(1)}s`
}

function formatSuccessRate(rate: number | null | undefined) {
  if (rate == null) return '0%'
  const pct = rate > 1 ? rate : rate * 100
  return `${pct.toFixed(1)}%`
}

function IssueDiagnosis() {
  const {
    dataSourceType,
    prNumber,
    selectedJobId,
    userPrompt,
    logContent,
    isStreaming,
    streamRunId,
    streamContent,
    conversation,
    followUpQuestion,
    followUpAllowed,
    failedFollowUp,
    meta,
    summary,
    error,
    historyId,
    isLiked,
    ciJobOptions,
    loadingJobs,
    handleDataSourceTypeChange,
    setPrNumber,
    setSelectedJobId,
    setUserPrompt,
    setLogContent,
    setFollowUpQuestion,
    handleStartDiagnosis,
    handleStopDiagnosis,
    handleFollowUp,
    handleRetryFollowUp,
    handleCopy,
    handleExport,
    handleReset,
    handleLogFileUpload,
    handleLike,
    clearError,
    clearFailedFollowUp,
  } = useIssueDiagnosis()

  const hasDiagnosisOutput = Boolean(streamContent || conversation.some(item => item.content.trim()))

  const [activeTab, setActiveTab] = useState('diagnosis')
  const [historyList, setHistoryList] = useState<DiagnosisHistoryItem[]>([])
  const [historyTotal, setHistoryTotal] = useState(0)
  const [historyPage, setHistoryPage] = useState(1)
  const [historyStats, setHistoryStats] = useState<DiagnosisStats | null>(null)
  const [historyFilter, setHistoryFilter] = useState<string>('')
  const [likedOnly, setLikedOnly] = useState(false)
  const [reportModal, setReportModal] = useState<{ visible: boolean; content: string; title: string }>({ visible: false, content: '', title: '' })
  const [historyLoading, setHistoryLoading] = useState(false)

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true)
    try {
      const [listRes, stats] = await Promise.all([
        getDiagnosisHistory({
          page: historyPage,
          page_size: 20,
          diagnosis_type: historyFilter || undefined,
          liked_only: likedOnly,
        }),
        getDiagnosisStats(),
      ])
      setHistoryList(listRes.items)
      setHistoryTotal(listRes.total)
      setHistoryStats(stats)
    } catch {
      message.error('加载历史记录失败')
    } finally {
      setHistoryLoading(false)
    }
  }, [historyPage, historyFilter, likedOnly])

  useEffect(() => {
    if (activeTab === 'history') loadHistory()
  }, [activeTab, loadHistory])

  const handleToggleLike = useCallback(async (id: number) => {
    try {
      const res = await toggleDiagnosisLike(id)
      setHistoryList(prev => prev.map(item => item.id === id ? { ...item, is_liked: res.is_liked, like_count: res.like_count } : item))
      setHistoryStats(prev => prev ? { ...prev, liked_count: prev.liked_count + (res.is_liked ? 1 : -1) } : prev)
    } catch {
      message.error('操作失败')
    }
  }, [])

  const handleViewReport = useCallback(async (item: DiagnosisHistoryItem) => {
    try {
      message.loading({ content: '加载报告中...', key: 'report', duration: 0 })
      const detail = await getDiagnosisDetail(item.id)
      message.destroy('report')
      setReportModal({
        visible: true,
        content: detail.report_content,
        title: `${TYPE_TAG_MAP[item.diagnosis_type]?.label || item.diagnosis_type} - ${item.target_label || item.target_id}`,
      })
    } catch {
      message.destroy('report')
      message.error('加载报告失败')
    }
  }, [])

  const closeReportModal = useCallback(() => {
    setReportModal(prev => ({ ...prev, visible: false }))
  }, [])

  const handleCopyReportModal = useCallback(async () => {
    if (!reportModal.content.trim()) {
      message.warning('暂无可复制的报告内容')
      return
    }
    const ok = await copyTextToClipboard(reportModal.content)
    if (ok) {
      message.success('已复制报告内容')
    } else {
      message.error('复制失败，请手动选中复制')
    }
  }, [reportModal.content])

  const columns: ColumnsType<DiagnosisHistoryItem> = [
    {
      title: '类型',
      dataIndex: 'diagnosis_type',
      key: 'diagnosis_type',
      width: 120,
      render: (type: string) => {
        const info = TYPE_TAG_MAP[type] || { color: 'default', label: type }
        return <Tag color={info.color}>{info.label}</Tag>
      },
    },
    {
      title: '问题标识',
      key: 'target',
      render: (_: unknown, record: DiagnosisHistoryItem) => (
        <span>{record.target_label || record.target_id}</span>
      ),
    },
    {
      title: '定位人',
      dataIndex: 'username',
      key: 'username',
      width: 100,
    },
    {
      title: '定位时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 180,
      render: (val: string) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{new Date(val).toLocaleString()}</span>,
    },
    {
      title: '耗时',
      dataIndex: 'duration_seconds',
      key: 'duration_seconds',
      width: 100,
      align: 'right',
      render: (val: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatDuration(val)}</span>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status: string) => (
        <Tag color={status === 'success' ? 'success' : 'error'}>
          {status === 'success' ? '成功' : '失败'}
        </Tag>
      ),
    },
    {
      title: '点赞',
      key: 'like',
      width: 100,
      render: (_: unknown, record: DiagnosisHistoryItem) => (
        <Space>
          <Button
            type="text"
            size="small"
            aria-label={record.is_liked ? '取消点赞' : '点赞'}
            icon={<HeartOutlined style={{ color: record.is_liked ? 'var(--status-danger)' : undefined }} />}
            onClick={() => handleToggleLike(record.id)}
          />
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{record.like_count}</span>
        </Space>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 120,
      render: (_: unknown, record: DiagnosisHistoryItem) => (
        <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => handleViewReport(record)}>
          查看报告
        </Button>
      ),
    },
  ]

  return (
    <div className="stripe-ci-page diagnosis-page ws-container-scope ws-stack">
      <div className="stripe-page-header">
        <Title level={3} className="stripe-page-title">
          <SearchOutlined className="stripe-page-icon" />
          问题自动定位
        </Title>
        <Text className="stripe-page-description">
          输入 PR 编号或选择 Nightly Job，AI 智能分析问题根因并给出改进建议
        </Text>
      </div>

      <Tabs
        className="workspace-tabs diagnosis-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'diagnosis',
            label: '问题诊断',
            children: (
              <div className="ws-master-detail ws-master-detail--wide diagnosis-workbench">
                <aside className="ws-master-detail__rail ws-master-detail__rail--sticky">
                  <section className="ws-section-card diagnosis-config-card">
                    <div className="ws-section-header">
                      <div className="ws-section-header__copy">
                        <h3 className="ws-section-title">诊断配置</h3>
                        <p className="ws-section-subtitle">选择数据来源并补充上下文提示词或日志</p>
                      </div>
                    </div>

                    <div className="ws-section-body">
                      <Form layout="vertical">
                        <Form.Item label="诊断类型">
                          <Select
                            aria-label="诊断类型"
                            value={dataSourceType}
                            onChange={handleDataSourceTypeChange}
                            options={[
                              { label: 'PR 流水线诊断', value: 'pr_pipeline' },
                              { label: 'Nightly Job 失败诊断', value: 'ci_job' },
                              { label: '手动输入', value: 'manual' },
                            ]}
                          />
                        </Form.Item>

                        {dataSourceType === 'pr_pipeline' && (
                          <Form.Item label="PR 编号">
                            <Input
                              type="number"
                              aria-label="PR 编号"
                              value={prNumber ?? ''}
                              onChange={(e) => setPrNumber(e.target.value ? Number(e.target.value) : null)}
                              placeholder="请输入 PR 编号，如 154"
                              size="large"
                            />
                          </Form.Item>
                        )}

                        {dataSourceType === 'ci_job' && (
                          <Form.Item label="选择 Nightly Job">
                            <Select
                              aria-label="选择 Nightly Job"
                              value={selectedJobId}
                              onChange={setSelectedJobId}
                              loading={loadingJobs}
                              placeholder="请选择一个失败的 Job"
                              showSearch
                              optionFilterProp="label"
                              options={ciJobOptions.map(j => ({
                                value: j.job_id,
                                label: `#${j.job_id} ${j.workflow_name} - ${j.job_name}`,
                              }))}
                            />
                          </Form.Item>
                        )}

                        <Divider orientation="left" style={{ marginTop: 8, marginBottom: 12 }}>
                          <Space size={4}>
                            <FileTextOutlined />
                            <span style={{ fontSize: 13 }}>提示词与日志</span>
                          </Space>
                        </Divider>

                        <Tabs
                          type="card"
                          size="small"
                          items={[
                            {
                              key: 'prompt',
                              label: '提示词',
                              children: (
                                <Input.TextArea
                                  aria-label="补充提示词"
                                  value={userPrompt}
                                  onChange={(e) => setUserPrompt(e.target.value)}
                                  placeholder="输入补充提示词，描述你遇到的问题或你想了解的方向..."
                                  rows={6}
                                  maxLength={4000}
                                  showCount
                                />
                              ),
                            },
                            {
                              key: 'log',
                              label: '日志提交',
                              children: (
                                <Space direction="vertical" style={{ width: '100%' }} size="middle">
                                  <Upload
                                    accept=".log,.txt,.json,.yaml,.yml,.xml,.csv"
                                    maxCount={1}
                                    showUploadList={false}
                                    beforeUpload={handleLogFileUpload}
                                  >
                                    <Button icon={<UploadOutlined />} block>
                                      上传日志文件
                                    </Button>
                                  </Upload>
                                  <Input.TextArea
                                    value={logContent}
                                    onChange={(e) => setLogContent(e.target.value)}
                                    placeholder="或直接粘贴日志内容..."
                                    rows={6}
                                    maxLength={50000}
                                    showCount
                                  />
                                  {logContent && (
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      已输入 {logContent.length} 字符
                                    </Text>
                                  )}
                                </Space>
                              ),
                            },
                          ]}
                        />

                        <Form.Item style={{ marginTop: 16, marginBottom: 0 }}>
                          {isStreaming ? (
                            <Button
                              danger
                              type="primary"
                              icon={<StopOutlined />}
                              onClick={handleStopDiagnosis}
                              block
                              size="large"
                            >
                              停止生成
                            </Button>
                          ) : (
                            <Button
                              type="primary"
                              icon={<RobotOutlined />}
                              onClick={handleStartDiagnosis}
                              block
                              size="large"
                            >
                              开始诊断
                            </Button>
                          )}
                        </Form.Item>
                      </Form>

                      {error && (
                        <Alert
                          message="诊断失败"
                          description={error}
                          type="error"
                          showIcon
                          closable
                          onClose={clearError}
                          style={{ marginTop: 12 }}
                        />
                      )}
                    </div>
                  </section>
                </aside>

                <div className="ws-master-detail__main">
                  <section className="ws-section-card diagnosis-result-card">
                    <div className="ws-section-header">
                      <div className="ws-section-header__copy">
                        <h3 className="ws-section-title">
                          <RobotOutlined className="diagnosis-result-icon" />
                          <span>AI 分析结果</span>
                          {isStreaming && (
                            <Tag color="processing" bordered={false} style={{ marginInlineEnd: 0 }}>
                              生成中
                            </Tag>
                          )}
                        </h3>
                      </div>
                      <div className="ws-section-actions">
                        {hasDiagnosisOutput && (
                          <>
                            <Button icon={<CopyOutlined />} size="small" onClick={() => { void handleCopy() }}>
                              复制
                            </Button>
                            <Button icon={<DownloadOutlined />} size="small" onClick={handleExport}>
                              导出
                            </Button>
                            <Button size="small" onClick={handleReset}>
                              重置
                            </Button>
                          </>
                        )}
                        {isStreaming ? (
                          <Button
                            danger
                            type="primary"
                            icon={<StopOutlined />}
                            onClick={handleStopDiagnosis}
                            size="small"
                          >
                            停止生成
                          </Button>
                        ) : historyId && hasDiagnosisOutput ? (
                          <Button
                            type={isLiked ? 'primary' : 'default'}
                            icon={<HeartOutlined />}
                            onClick={handleLike}
                            size="small"
                          >
                            {isLiked ? '已赞' : '点赞'}
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    <div className="ws-section-body diagnosis-result-body">
                      <div className="diagnosis-output">
                        {!hasDiagnosisOutput && !isStreaming && !meta && !summary ? (
                          <div className="ws-empty-state diagnosis-idle-empty">
                            <span className="diagnosis-idle-badge" aria-hidden="true">
                              <RobotOutlined />
                            </span>
                            <div className="diagnosis-idle-title">准备就绪，等待发起诊断</div>
                            <div className="diagnosis-idle-desc">
                              在左侧选择 PR 流水线、Nightly Job 或手动粘贴报错日志，点击「开始诊断」即可实时流式输出根因分析与修复建议。
                            </div>
                            <div className="diagnosis-idle-steps" aria-hidden="true">
                              <Tag bordered={false}>1. 选择问题来源</Tag>
                              <Tag bordered={false}>2. 补充提示词或日志</Tag>
                              <Tag bordered={false}>3. 实时流式定位与追问</Tag>
                            </div>
                          </div>
                        ) : (
                          <StreamMarkdownRenderer
                            content={streamContent}
                            messages={conversation}
                            isStreaming={isStreaming}
                            meta={meta}
                            summary={summary}
                            runId={streamRunId}
                          />
                        )}
                      </div>
                    </div>

                    {((failedFollowUp && !isStreaming) || hasDiagnosisOutput) && (
                      <div className="ws-section-footer diagnosis-result-footer">
                        <div className="diagnosis-footer-inner">
                          {failedFollowUp && !isStreaming && (
                            <Alert
                              type="error"
                              showIcon
                              closable
                              onClose={clearFailedFollowUp}
                              message="追问发送失败"
                              description={
                                <div>
                                  <div>{failedFollowUp.error}</div>
                                  <Text type="secondary" style={{ fontSize: 12 }}>
                                    待重试追问：{failedFollowUp.question}
                                  </Text>
                                </div>
                              }
                              action={
                                <Button
                                  size="small"
                                  type="primary"
                                  danger
                                  icon={<ReloadOutlined />}
                                  onClick={handleRetryFollowUp}
                                >
                                  重试
                                </Button>
                              }
                            />
                          )}
                          {hasDiagnosisOutput && (
                            <Space.Compact className="diagnosis-followup-composer" style={{ width: '100%' }}>
                              <Input.TextArea
                                aria-label="继续追问"
                                value={followUpQuestion}
                                onChange={event => setFollowUpQuestion(event.target.value)}
                                onPressEnter={event => {
                                  if (!event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                                    event.preventDefault()
                                    handleFollowUp()
                                  }
                                }}
                                placeholder={followUpAllowed
                                  ? '继续追问 AI 分析结果，Enter 发送，Shift+Enter 换行'
                                  : '当前会话已达到追问上限，请开始新的诊断'}
                                autoSize={{ minRows: 2, maxRows: 5 }}
                                disabled={isStreaming || !followUpAllowed}
                              />
                              <Button
                                type="primary"
                                onClick={handleFollowUp}
                                loading={isStreaming}
                                disabled={isStreaming || !followUpAllowed || !followUpQuestion.trim()}
                              >
                                追问
                              </Button>
                            </Space.Compact>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                </div>
              </div>
            ),
          },
          {
            key: 'history',
            label: '历史记录',
            children: (
              <div className="ws-stack">
                <div className="ws-kpi-band ws-kpi-band--cols-5 diagnosis-history-kpi-band">
                  <Statistic title="总诊断数" value={historyStats?.total ?? 0} />
                  <Statistic title="成功率" value={formatSuccessRate(historyStats?.success_rate)} />
                  <Statistic title="点赞数" value={historyStats?.liked_count ?? 0} />
                  <Statistic title="PR 诊断" value={historyStats?.pr_pipeline_count ?? 0} />
                  <Statistic title="Job 诊断" value={historyStats?.ci_job_count ?? 0} />
                </div>

                <div className="ws-command-bar ws-command-bar--subtle">
                  <div className="ws-command-bar__start">
                    <Select
                      aria-label="历史记录诊断类型"
                      value={historyFilter}
                      onChange={(val: string) => { setHistoryFilter(val); setHistoryPage(1) }}
                      style={{ width: 160 }}
                      options={[
                        { label: '全部', value: '' },
                        { label: 'PR流水线', value: 'pr_pipeline' },
                        { label: 'Nightly Job', value: 'ci_job' },
                        { label: '手动', value: 'manual' },
                      ]}
                    />
                    <Checkbox
                      checked={likedOnly}
                      onChange={(e) => { setLikedOnly(e.target.checked); setHistoryPage(1) }}
                    >
                      仅看点赞
                    </Checkbox>
                  </div>
                  <div className="ws-command-bar__end">
                    {(historyFilter || likedOnly) && (
                      <Button
                        size="small"
                        onClick={() => {
                          setHistoryFilter('')
                          setLikedOnly(false)
                          setHistoryPage(1)
                        }}
                      >
                        重置筛选
                      </Button>
                    )}
                    <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                      共 {historyTotal} 条
                    </Tag>
                  </div>
                </div>

                <section className="ws-section-card ws-section-card--flush">
                  <div className="ws-section-body">
                    <div className="ws-table-scroll" tabIndex={0} aria-label="诊断历史记录表格">
                      <Table
                        dataSource={historyList}
                        scroll={{ x: 920 }}
                        columns={columns}
                        loading={historyLoading}
                        rowKey="id"
                        locale={{
                          emptyText: <Empty className="diagnosis-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无诊断历史记录" />,
                        }}
                        pagination={{
                          current: historyPage,
                          total: historyTotal,
                          pageSize: 20,
                          onChange: (page) => setHistoryPage(page),
                          showTotal: (t) => `共 ${t} 条`,
                        }}
                      />
                    </div>
                  </div>
                </section>
              </div>
            ),
          },
        ]}
      />

      <Modal
        title={reportModal.title}
        open={reportModal.visible}
        onCancel={closeReportModal}
        footer={[
          <Button key="copy" icon={<CopyOutlined />} onClick={() => { void handleCopyReportModal() }}>
            复制报告
          </Button>,
          <Button key="close" onClick={closeReportModal}>
            关闭
          </Button>,
        ]}
        width={900}
      >
        <div className="diagnosis-modal-report">
          <MarkdownRenderer content={reportModal.content} />
        </div>
      </Modal>
    </div>
  )
}

export default IssueDiagnosis
