import type { FailureAnalysis } from '../services/failureAnalysis'
import type { CIJob } from '../services/ci'
import { responseErrorText } from '../utils/requestError'
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import { Card, Table, Tag, Button, Space, Typography, Descriptions, Divider, Alert, Tooltip, Switch, Result, message } from 'antd'
import { useMemo, useState } from 'react'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ArrowLeftOutlined,
  GithubOutlined,
  UserOutlined,
  EyeOutlined,
  FileSearchOutlined,
  RobotOutlined,
  HistoryOutlined,
} from '@ant-design/icons'
import { useDailyFailureProblemCategories, useJobsByRun, useRunDetail } from '../hooks/useCI'
import { useJobOwners } from '../hooks/useJobOwners'
import { useFailureAnalysisList, useAnalyzeFailedJob } from '../hooks/useFailureAnalysis'
import { usePermissions } from '../hooks/usePermissions'
import { ERROR_CATEGORY_MAP } from '../services/failureAnalysis'
import {
  buildProblemCategoryMetaMap,
  DEFAULT_PROBLEM_CATEGORY_ITEMS,
  resolveAnalysisCategoryDisplay,
} from './dailyFailureHelpers'
import { FailureAnalysisDetailModal } from '../components/FailureAnalysisDetailModal'
import dayjs from 'dayjs'
import duration from 'dayjs/plugin/duration'
import relativeTime from 'dayjs/plugin/relativeTime'
import 'dayjs/locale/zh-cn'
import { formatTimezone, fromTimezoneNow } from '../utils/timezone'
import { renderStatusTag, renderConclusionTag, formatDuration, renderHardwareTag } from '../utils/ciRenderers'
import { JobHistoryWorkspace } from '../components/JobHistoryWorkspace'

dayjs.extend(duration)
dayjs.extend(relativeTime)
dayjs.locale('zh-cn')

const { Title, Text } = Typography

const HEX_TO_PRESET_TAG: Record<string, string> = {
  '#15be53': 'success',
  '#52c41a': 'success',
  '#1890ff': 'processing',
  '#ff4d4f': 'error',
  '#faad14': 'warning',
  '#64748b': 'default',
  '#64748d': 'default',
  '#8c8c8c': 'default',
}
const toPresetTagColor = (color: string) => HEX_TO_PRESET_TAG[color.toLowerCase()] ?? color

function WorkflowDetail() {
  const { runId } = useParams<{ runId: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const trimmedRunId = runId?.trim() ?? ''
  const parsedRunId = /^\d+$/.test(trimmedRunId) ? Number(trimmedRunId) : Number.NaN
  const isValidRunId = Number.isSafeInteger(parsedRunId) && parsedRunId > 0
  const runIdNum = isValidRunId ? parsedRunId : null
  const requestedReturn = (location.state as { returnTo?: unknown } | null)?.returnTo
  const returnTo = typeof requestedReturn === 'string' && requestedReturn.startsWith('/')
    ? requestedReturn
    : '/ci/workflow-status'
  const hasCustomReturn = typeof requestedReturn === 'string' && requestedReturn.startsWith('/')

  const [conclusionFilter, setConclusionFilter] = useState<string[]>([])
  const [showSkipped, setShowSkipped] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null)
  const [selectedAnalysis, setSelectedAnalysis] = useState<FailureAnalysis | null>(null)
  const historyJobIds = (() => {
    const raw = searchParams.get('historyJobIds') || searchParams.get('historyJobId') || ''
    return raw
      .split(',')
      .map(value => Number(value))
      .filter(value => Number.isInteger(value) && value > 0)
  })()

  const toggleJobHistory = (jobId: number) => {
    const next = new URLSearchParams(searchParams)
    const selected = new Set(historyJobIds)
    if (selected.has(jobId)) selected.delete(jobId)
    else selected.add(jobId)
    next.delete('historyJobId')
    if (selected.size > 0) next.set('historyJobIds', [...selected].join(','))
    else next.delete('historyJobIds')
    setSearchParams(next, { replace: true })
  }

  const { data: jobs, isLoading: jobsLoading } = useJobsByRun(runIdNum)
  const { data: currentRun, isLoading: runLoading } = useRunDetail(runIdNum)
  const can = usePermissions()
  const canReadOwners = can('config.ci.read')
  const canReadReport = can('ci.failure.report')
  const canAnalyze = canReadReport && can('ci.failure.analyze')
  const { data: jobOwners } = useJobOwners(undefined, canReadOwners)
  const { data: problemCategoriesData } = useDailyFailureProblemCategories(can('ci.failure.read'))
  const categoryMetaMap = useMemo(
    () => buildProblemCategoryMetaMap(problemCategoriesData?.items ?? DEFAULT_PROBLEM_CATEGORY_ITEMS),
    [problemCategoriesData?.items],
  )
  const analyzeMutation = useAnalyzeFailedJob()

  const resolvedWorkflowName = currentRun?.workflow_name ?? jobs?.[0]?.workflow_name
  const allJobsCompletedSuccess = Boolean(
    jobs && jobs.length > 0 && jobs.every(
      job =>
        job.status === 'completed'
        && (job.conclusion === 'success' || job.conclusion === 'skipped'),
    ),
  )
  const shouldPollAnalysis = canReadReport && isValidRunId && !jobsLoading && !allJobsCompletedSuccess
  const { data: analysisData } = useFailureAnalysisList(
    { days_back: 30, workflow_name: resolvedWorkflowName },
    shouldPollAnalysis,
    // Keep this page in sync with both manual and scheduler-triggered
    // analyses. Scheduler work can be queued before its analysis row exists.
    // Stop polling once all jobs in this run have completed successfully.
    { pollIntervalMs: shouldPollAnalysis ? 5000 : undefined },
  )

  const ownerMap = new Map<string, { owner: string; display_name?: string | null }>()
  if (canReadOwners) jobOwners?.forEach(owner => {
    const key = `${owner.workflow_name}-${owner.job_name}`
    ownerMap.set(key, { owner: owner.owner, display_name: owner.display_name })
  })

  const analysisMap = new Map<number, FailureAnalysis>()
  if (canReadReport && analysisData?.items) {
    for (const item of analysisData.items) {
      analysisMap.set(item.job_id, item)
    }
  }


  const handleViewAnalysis = (jobId: number) => {
    const analysis = analysisMap.get(jobId)
    setSelectedJobId(jobId)
    setSelectedAnalysis(analysis || null)
    setModalOpen(true)
  }

  const handleQuickAnalyze = (jobId: number) => {
    if (!canAnalyze) return
    analyzeMutation.mutate(
      { jobId, force: true },
      {
        onSuccess: (data) => {
          message.success('分析已开始，请稍候...')
          // 自动打开弹窗，展示分析进度
          setSelectedJobId(jobId)
          setSelectedAnalysis(data)
          setModalOpen(true)
        },
        onError: (error) => {
          const detail = responseErrorText(error) || error?.message || '分析启动失败'
          message.error(detail)
        },
      }
    )
  }

  const columns = [
    {
      title: 'Job 名称',
      dataIndex: 'job_name',
      key: 'job_name',
      width: 250,
      ellipsis: true,
      render: (text: string, record: CIJob) => {
        const ownerKey = `${record.workflow_name}-${record.job_name}`
        const ownerInfo = ownerMap.get(ownerKey)
        return (
          <Tooltip
            title={
              <div>
                <div><strong>Job:</strong> {text}</div>
                {ownerInfo?.display_name && <div><strong>显示名:</strong> {ownerInfo.display_name}</div>}
                {record.runner_name && <div><strong>Runner:</strong> {record.runner_name}</div>}
              </div>
            }
            placement="topLeft"
          >
            <div style={{ maxWidth: 230 }}>
              <Space direction="vertical" size={0}>
                <Text strong ellipsis>{text}</Text>
                {ownerInfo?.display_name && (
                  <Text type="secondary" style={{ fontSize: 12 }} ellipsis>
                    {ownerInfo.display_name}
                  </Text>
                )}
                {record.runner_name && (
                  <Text type="secondary" style={{ fontSize: 12 }} ellipsis>
                    Runner: {record.runner_name}
                  </Text>
                )}
              </Space>
            </div>
          </Tooltip>
        )
      },
    },
    {
      title: '硬件',
      dataIndex: 'hardware',
      key: 'hardware',
      render: renderHardwareTag,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: renderStatusTag,
    },
    {
      title: '结果',
      dataIndex: 'conclusion',
      key: 'conclusion',
      filters: [
        { text: '成功', value: 'success' },
        { text: '失败', value: 'failure' },
        { text: '取消', value: 'cancelled' },
        { text: '已跳过', value: 'skipped' },
        { text: '进行中', value: 'in_progress' },
        { text: '等待中', value: 'queued' },
        { text: '其他', value: 'other' },
      ],
      filteredValue: conclusionFilter,
      onFilter: (value: boolean | React.Key, record: CIJob) => {
        if (value === 'other') {
          return !['success', 'failure', 'cancelled', 'skipped', 'in_progress', 'queued'].includes(record.conclusion ?? '')
        }
        return record.conclusion === value
      },
      render: renderConclusionTag,
    },
    {
      title: '时长',
      dataIndex: 'duration_seconds',
      key: 'duration_seconds',
      render: formatDuration,
    },
    {
      title: '开始时间',
      dataIndex: 'started_at',
      key: 'started_at',
      render: (startedAt: string | null) => {
        if (!startedAt) return '-'
        return (
          <Space direction="vertical" size={0}>
            <Text>{formatTimezone(startedAt)}</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {fromTimezoneNow(startedAt)}
            </Text>
          </Space>
        )
      },
    },
    {
      title: 'Steps',
      key: 'steps',
      render: (_: unknown, record: CIJob) => {
        if (!record.steps_summary || record.steps_summary.length === 0) return '-'
        const successCount = record.steps_summary.filter((s) => s.conclusion === 'success').length
        const failureCount = record.steps_summary.filter((s) => s.conclusion === 'failure').length
        const skippedCount = record.steps_summary.filter((s) => s.conclusion === 'skipped').length

        return (
          <Space size="small">
            {successCount > 0 && (
              <Tag color="success" icon={<CheckCircleOutlined />}>{successCount}</Tag>
            )}
            {failureCount > 0 && (
              <Tag color="error" icon={<CloseCircleOutlined />}>{failureCount}</Tag>
            )}
            {skippedCount > 0 && (
              <Tag color="default">{skippedCount}</Tag>
            )}
          </Space>
        )
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 260,
      render: (_: unknown, record: CIJob) => {
        const analysis = analysisMap.get(record.job_id)
        const isFailed = record.conclusion === 'failure' || record.conclusion === 'cancelled'
        return (
          <Space>
            <Button
              type="link"
              icon={<EyeOutlined />}
              onClick={() => navigate(`/ci/jobs/${record.job_id}`, {
                state: { returnTo: `${location.pathname}${location.search}` },
              })}
              style={{ padding: 0 }}
            >
              详情
            </Button>
            <Button
              type="link"
              icon={<HistoryOutlined />}
              onClick={() => toggleJobHistory(record.job_id)}
              style={{ padding: 0 }}
            >
              {historyJobIds.includes(record.job_id) ? '收起历史' : '查看历史'}
            </Button>
            {isFailed && canReadReport && (
              analysis ? (
                <Tooltip
                  title={
                    analysis.analysis_status === 'failed'
                      ? (
                        <span>
                          {analysis.error_message || '点击查看失败原因'}
                          <br />
                          尝试次数：{analysis.attempts ?? '-'}
                          {analysis.next_retry_at
                            ? `；下次重试：${new Date(analysis.next_retry_at).toLocaleString()}`
                            : '；不会自动重试或已达上限'}
                        </span>
                      )
                      : ''
                  }
                >
                  <Button
                    type="link"
                    danger={analysis.analysis_status === 'failed'}
                    icon={<FileSearchOutlined />}
                    onClick={() => handleViewAnalysis(record.job_id)}
                    style={{ padding: 0 }}
                  >
                    {analysis.analysis_status === 'failed'
                      ? `分析失败${analysis.error_category
                        ? `·${ERROR_CATEGORY_MAP[analysis.error_category]?.label || analysis.error_category}`
                        : ''}`
                      : analysis.analysis_status === 'analyzing'
                        ? '分析中'
                        : '分析报告'}
                  </Button>
                </Tooltip>
              ) : canAnalyze ? (
                <Button
                  type="link"
                  icon={<RobotOutlined />}
                  loading={analyzeMutation.isPending && analyzeMutation.variables?.jobId === record.job_id}
                  onClick={() => handleQuickAnalyze(record.job_id)}
                  style={{ padding: 0 }}
                >
                  分析
                </Button>
              ) : null
            )}
          </Space>
        )
      },
    },
    {
      title: '问题分类',
      key: 'problem_category',
      hidden: !canReadReport,
      width: 100,
      render: (_: unknown, record: CIJob) => {
        const analysis = analysisMap.get(record.job_id)
        const catInfo = resolveAnalysisCategoryDisplay(analysis, categoryMetaMap, 'default').primary
        if (!catInfo) return '-'
        return <Tag color={toPresetTagColor(catInfo.color)}>{catInfo.label}</Tag>
      },
    },
    {
      title: '根因摘要',
      key: 'root_cause_summary',
      hidden: !canReadReport,
      width: 180,
      ellipsis: true,
      render: (_: unknown, record: CIJob) => {
        const analysis = analysisMap.get(record.job_id)
        if (!analysis?.root_cause_summary) return '-'
        return (
          <Tooltip title={analysis.root_cause_summary}>
            <Text ellipsis style={{ maxWidth: 160 }}>{analysis.root_cause_summary}</Text>
          </Tooltip>
        )
      },
    },
    {
      title: '改进建议',
      key: 'improvement_measures_summary',
      hidden: !canReadReport,
      width: 180,
      ellipsis: true,
      render: (_: unknown, record: CIJob) => {
        const analysis = analysisMap.get(record.job_id)
        if (!analysis?.improvement_measures_summary) return '-'
        return (
          <Tooltip title={analysis.improvement_measures_summary}>
            <Text ellipsis style={{ maxWidth: 160 }}>{analysis.improvement_measures_summary}</Text>
          </Tooltip>
        )
      },
    },
    {
      title: '责任人',
      key: 'owner',
      hidden: !canReadOwners,
      render: (_: unknown, record: CIJob) => {
        const ownerKey = `${record.workflow_name}-${record.job_name}`
        const ownerInfo = ownerMap.get(ownerKey)
        if (!ownerInfo) return '-'
        return (
          <Space>
            <UserOutlined />
            <Text>{ownerInfo.owner}</Text>
          </Space>
        )
      },
    },
  ]

  const stats = {
    total: jobs?.length || 0,
    executed: jobs?.filter(j => j.conclusion && j.conclusion !== 'skipped').length || 0,
    skipped: jobs?.filter(j => j.conclusion === 'skipped').length || 0,
    success: jobs?.filter(j => j.conclusion === 'success').length || 0,
    failure: jobs?.filter(j => j.conclusion === 'failure').length || 0,
    inProgress: jobs?.filter(j => j.status === 'in_progress').length || 0,
    cancelled: jobs?.filter(j => j.conclusion === 'cancelled').length || 0,
  }

  const visibleJobs = showSkipped
    ? jobs || []
    : (jobs || []).filter(job => job.conclusion !== 'skipped')

  if (!isValidRunId) {
    return (
      <div className="stripe-page-container" style={{ padding: '48px 24px' }}>
        <Result
          status="warning"
          title="无效的 Run ID"
          subTitle={`参数 "${runId ?? ''}" 不是有效的 Workflow Run ID，请检查链接或返回列表。`}
          extra={
            <Button type="primary" icon={<ArrowLeftOutlined />} onClick={() => navigate(returnTo)}>
              {hasCustomReturn ? '返回' : '返回 Workflow 状态'}
            </Button>
          }
        />
      </div>
    )
  }

  return (
    <div className="stripe-page-container">
      <Space style={{ marginBottom: 16 }}>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(returnTo)}>
          {hasCustomReturn ? '返回' : '返回 Workflow 状态'}
        </Button>
        {currentRun?.github_html_url && (
          <Button
            icon={<GithubOutlined />}
            href={currentRun.github_html_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            在 GitHub 上查看
          </Button>
        )}
      </Space>

      <Title level={2} style={{ marginBottom: 24 }}>
        Workflow 运行详情 {runIdNum ? `(#${runIdNum})` : ''}
      </Title>

      {!currentRun && !runLoading && !jobsLoading && (
        <Alert
          message="未找到 Workflow 运行记录"
          description={`数据库中找不到 run_id: ${runIdNum} 的记录，请确认 ID 是否正确，或先同步数据。`}
          type="warning"
          showIcon
          style={{ marginBottom: 24 }}
          action={
            <Button size="small" onClick={() => navigate(returnTo)}>
              {hasCustomReturn ? '返回' : '返回 Workflow 状态'}
            </Button>
          }
        />
      )}

      {currentRun && jobs && jobs.length === 0 && !jobsLoading && (
        <Alert
          message="暂无 Jobs 数据"
          description="该 Workflow 运行记录没有关联的 Jobs，可能是 GitHub API 未返回数据或该运行已被取消。"
          type="info"
          showIcon
          style={{ marginBottom: 24 }}
        />
      )}

      {jobs && stats.skipped > 0 && (
        <Alert
          message={`此 Run 共 ${stats.total} 个 Jobs，实际执行 ${stats.executed} 个，已跳过 ${stats.skipped} 个`}
          description="这里展示的是 GitHub Actions 的 Job，不等同于测试用例数量；测试用例数需要从测试报告或构建产物中解析。列表默认隐藏已跳过的 Job。"
          type="info"
          showIcon
          style={{ marginBottom: 24 }}
        />
      )}

      {currentRun && (
        <Card style={{ marginBottom: 24 }}>
          <Descriptions column={4} bordered>
            <Descriptions.Item label="Workflow">{currentRun.workflow_name}</Descriptions.Item>
            <Descriptions.Item label="Run ID">
              <Space size={4}>
                #{currentRun.run_id}
                {currentRun.github_html_url && (
                  <a
                    href={currentRun.github_html_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="在 GitHub 上查看"
                  >
                    <GithubOutlined />
                  </a>
                )}
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label="Run Number">#{currentRun.run_number || '-'}</Descriptions.Item>
            <Descriptions.Item label="事件类型">{currentRun.event || '-'}</Descriptions.Item>
            <Descriptions.Item label="分支">{currentRun.branch || '-'}</Descriptions.Item>
            <Descriptions.Item label="Commit SHA">
              {currentRun.head_sha ? (
                <Text code style={{ fontSize: 12 }}>{currentRun.head_sha.substring(0, 7)}</Text>
              ) : '-'}
            </Descriptions.Item>
            <Descriptions.Item label="硬件">
              {currentRun.hardware ? (
                <Tag color={currentRun.hardware === 'A2' ? 'success' : 'processing'}>
                  {currentRun.hardware}
                </Tag>
              ) : '-'}
            </Descriptions.Item>
            <Descriptions.Item label="状态">
              {renderStatusTag(currentRun.status)}
            </Descriptions.Item>
          </Descriptions>
        </Card>
      )}

      <Card style={{ marginBottom: 24 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-around', gap: 16, width: '100%' }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 24, fontWeight: 'bold', fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)' }}>{stats.total}</div>
            <div style={{ color: 'var(--text-tertiary)' }}>总 Jobs（含跳过）</div>
          </div>
          <Divider type="vertical" style={{ height: 40 }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 24, fontWeight: 'bold', fontVariantNumeric: 'tabular-nums', color: 'var(--brand-600)' }}>{stats.executed}</div>
            <div style={{ color: 'var(--text-tertiary)' }}>实际执行</div>
          </div>
          <Divider type="vertical" style={{ height: 40 }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 24, fontWeight: 'bold', fontVariantNumeric: 'tabular-nums', color: 'var(--text-tertiary)' }}>{stats.skipped}</div>
            <div style={{ color: 'var(--text-tertiary)' }}>已跳过</div>
          </div>
          <Divider type="vertical" style={{ height: 40 }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 24, fontWeight: 'bold', fontVariantNumeric: 'tabular-nums', color: 'var(--status-success)' }}>{stats.success}</div>
            <div style={{ color: 'var(--text-tertiary)' }}>成功</div>
          </div>
          <Divider type="vertical" style={{ height: 40 }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 24, fontWeight: 'bold', fontVariantNumeric: 'tabular-nums', color: 'var(--status-danger)' }}>{stats.failure}</div>
            <div style={{ color: 'var(--text-tertiary)' }}>失败</div>
          </div>
          <Divider type="vertical" style={{ height: 40 }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 24, fontWeight: 'bold', fontVariantNumeric: 'tabular-nums', color: 'var(--brand-600)' }}>{stats.inProgress}</div>
            <div style={{ color: 'var(--text-tertiary)' }}>进行中</div>
          </div>
          <Divider type="vertical" style={{ height: 40 }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 24, fontWeight: 'bold', fontVariantNumeric: 'tabular-nums', color: 'var(--status-warning)' }}>{stats.cancelled}</div>
            <div style={{ color: 'var(--text-tertiary)' }}>已取消</div>
          </div>
        </div>
      </Card>

      <Card
        title="Jobs 列表"
        extra={
          <Space>
            <Text type="secondary">显示已跳过 Jobs</Text>
            <Switch checked={showSkipped} onChange={setShowSkipped} />
          </Space>
        }
      >
        <Table
          columns={columns}
          dataSource={visibleJobs}
          loading={jobsLoading}
          rowKey="job_id"
          pagination={{
            pageSize: 20,
            showSizeChanger: false,
          }}
          scroll={{ x: 'max-content' }}
          expandable={{
            expandedRowKeys: historyJobIds,
            expandedRowRender: (record) => (
              <JobHistoryWorkspace job={record} workflowName={resolvedWorkflowName} />
            ),
            rowExpandable: (record) => historyJobIds.includes(record.job_id),
            showExpandColumn: false,
          }}
          onChange={(_, filters) => {
            if (filters.conclusion) {
              const selected = filters.conclusion as string[]
              setConclusionFilter(selected)
              if (selected.includes('skipped')) {
                setShowSkipped(true)
              }
            } else {
              setConclusionFilter([])
            }
          }}
        />
      </Card>

      {canReadReport && (
        <FailureAnalysisDetailModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          jobId={selectedJobId}
          existingAnalysis={selectedAnalysis}
        />
      )}
    </div>
  )
}

export default WorkflowDetail
