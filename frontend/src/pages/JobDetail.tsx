import { errorText, responseErrorText } from '../utils/requestError'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import { Card, Button, Space, Typography, Tag, Descriptions, Timeline, Empty, Alert, message } from 'antd'
import { LoadingState } from '../components/LoadingFeedback'
import { QueryFailure } from '../components/QueryFailure'
import { getAnalysisProgressSummary } from '../components/CIAnalysisProgress'
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ClockCircleOutlined,
  SyncOutlined,
  GithubOutlined,
  RobotOutlined,
  FileSearchOutlined,
} from '@ant-design/icons'
import { useEffect, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useDailyFailureProblemCategories, useJobDetail } from '../hooks/useCI'
import { useJobOwners } from '../hooks/useJobOwners'
import { usePermissions } from '../hooks/usePermissions'
import { useJobFailureAnalysis, useFailureAnalysisReport, useAnalyzeFailedJob } from '../hooks/useFailureAnalysis'
import { getAnalysisStatusInfo } from '../services/failureAnalysis'
import {
  buildProblemCategoryMetaMap,
  DEFAULT_PROBLEM_CATEGORY_ITEMS,
  resolveAnalysisCategoryDisplay,
} from './dailyFailureHelpers'
import { formatTimezone } from '../utils/timezone'
import { renderStatusTag, renderConclusionTag, formatDuration, renderHardwareTag } from '../utils/ciRenderers'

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

const renderStepStatus = (status: string, conclusion: string | null) => {
  if (status === 'completed') {
    if (conclusion === 'success') {
      return <Tag color="success" icon={<CheckCircleOutlined />}>成功</Tag>
    } else if (conclusion === 'failure') {
      return <Tag color="error" icon={<CloseCircleOutlined />}>失败</Tag>
    } else if (conclusion === 'skipped') {
      return <Tag color="default">跳过</Tag>
    }
    return <Tag color="warning">{conclusion || '-'}</Tag>
  } else if (status === 'in_progress') {
    return <Tag color="processing" icon={<SyncOutlined spin />}>进行中</Tag>
  } else if (status === 'queued') {
    return <Tag color="default" icon={<ClockCircleOutlined />}>等待中</Tag>
  }
  return <Tag color="default">{status}</Tag>
}

function JobDetail() {
  const { jobId } = useParams<{ jobId: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const trimmedJobId = jobId?.trim() ?? ''
  const parsedJobId = /^\d+$/.test(trimmedJobId) ? Number(trimmedJobId) : Number.NaN
  const jobIdNum = Number.isSafeInteger(parsedJobId) && parsedJobId > 0 ? parsedJobId : null
  const requestedReturn = (location.state as { returnTo?: unknown } | null)?.returnTo
  const returnTo = typeof requestedReturn === 'string' && requestedReturn.startsWith('/')
    ? requestedReturn
    : null

  const can = usePermissions()
  const canReadOwners = can('config.ci.read')
  const canReadReport = can('ci.failure.report')
  const canAnalyze = canReadReport && can('ci.failure.analyze')
  const { data: job, isLoading, refetch } = useJobDetail(jobIdNum)
  const { data: jobOwners } = useJobOwners(undefined, canReadOwners)
  const analysisQuery = useJobFailureAnalysis(canReadReport ? jobIdNum : null)
  const analysis = analysisQuery.data
  const reportQuery = useFailureAnalysisReport(
    canReadReport && analysis?.analysis_status === 'completed' ? analysis.id : null
  )
  const reportData = reportQuery.data
  const analyzeMutation = useAnalyzeFailedJob()

  const [showFullReport, setShowFullReport] = useState(false)

  const ownerInfo = jobOwners?.find(
    (o) => o.workflow_name === job?.workflow_name && o.job_name === job?.job_name
  )
  const displayName = canReadOwners ? ownerInfo?.display_name : undefined

  useEffect(() => {
    if (analyzeMutation.isSuccess && analyzeMutation.data) {
      message.success('分析已提交，请等待完成...')
      refetch()
    }
  }, [analyzeMutation.isSuccess, analyzeMutation.data, refetch])

  useEffect(() => {
    if (analyzeMutation.isError) {
      const errorMsg = responseErrorText(analyzeMutation.error) ||
        errorText(analyzeMutation.error) || '分析失败，请稍后重试'
      message.error(errorMsg)
    }
  }, [analyzeMutation.isError, analyzeMutation.error])

  const handleRefresh = async () => {
    try {
      await refetch()
      message.success('数据已刷新')
    } catch (error) {
      message.error('刷新失败')
    }
  }

  const handleAnalyze = () => {
    if (!canAnalyze || !jobIdNum) return
    analyzeMutation.mutate({ jobId: jobIdNum, force: true })
  }

  const isFailed = job?.conclusion === 'failure' || job?.conclusion === 'cancelled'

  const { data: problemCategoriesData } = useDailyFailureProblemCategories(can('ci.failure.read'))
  const categoryMetaMap = useMemo(
    () => buildProblemCategoryMetaMap(problemCategoriesData?.items ?? DEFAULT_PROBLEM_CATEGORY_ITEMS),
    [problemCategoriesData?.items],
  )
  const statusInfo = analysis ? getAnalysisStatusInfo(analysis) : null

  const categoryInfo = useMemo(
    () => resolveAnalysisCategoryDisplay(analysis, categoryMetaMap, 'default').primary,
    [analysis, categoryMetaMap],
  )

  if (isLoading) {
    return (
      <LoadingState label="正在加载 Job 详情…" />
    )
  }

  if (!job) {
    return (
      <div style={{ padding: 24 }}>
        <Alert
          message="Job 不存在"
          description="找不到该 Job 的信息"
          type="error"
          showIcon
        />
        <Button style={{ marginTop: 16 }} onClick={() => navigate(returnTo ?? '/ci/workflow-status')}>
          {returnTo ? '返回' : '返回 Workflow 状态'}
        </Button>
      </div>
    )
  }

  return (
    <div className="stripe-page-container">
      <Space style={{ marginBottom: 16 }}>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(returnTo ?? `/ci/runs/${job.run_id}`)}>
          {returnTo ? '返回' : '返回 Workflow 详情'}
        </Button>
        {job.github_job_url && (
          <Button
            icon={<GithubOutlined />}
            href={job.github_job_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            在 GitHub 上查看
          </Button>
        )}
        <Button icon={<SyncOutlined />} onClick={handleRefresh}>
          刷新
        </Button>
      </Space>

      <Title level={2} style={{ marginBottom: 24 }}>
        Job 详情
      </Title>

      <Card style={{ marginBottom: 24 }}>
        <Descriptions column={4} bordered>
          <Descriptions.Item label="Job 名称" span={2}>
            <Space direction="vertical" size={0}>
              <Text strong>{job.job_name}</Text>
              {displayName && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {displayName}
                </Text>
              )}
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label="Job ID">#{job.job_id}</Descriptions.Item>
          
          <Descriptions.Item label="Workflow">{job.workflow_name}</Descriptions.Item>
          <Descriptions.Item label="Run ID">#{job.run_id}</Descriptions.Item>
          <Descriptions.Item label="硬件">
            {renderHardwareTag(job.hardware)}
          </Descriptions.Item>
          <Descriptions.Item label="Runner">
            {job.runner_name || (job.runner_labels && job.runner_labels.length > 0 ? job.runner_labels.join(', ') : '-')}
          </Descriptions.Item>
          {job.model_fo ? (
            <Descriptions.Item label="模型 FO">{job.model_fo}</Descriptions.Item>
          ) : null}

          <Descriptions.Item label="状态">
            {renderStatusTag(job.status)}
          </Descriptions.Item>
          <Descriptions.Item label="结果">
            {renderConclusionTag(job.conclusion)}
          </Descriptions.Item>
          <Descriptions.Item label="时长">
            {formatDuration(job.duration_seconds)}
          </Descriptions.Item>

          <Descriptions.Item label="开始时间">
            {job.started_at ? formatTimezone(job.started_at) : '-'}
          </Descriptions.Item>
          <Descriptions.Item label="完成时间">
            {job.completed_at ? formatTimezone(job.completed_at) : '-'}
          </Descriptions.Item>
          <Descriptions.Item label="创建时间">
            {formatTimezone(job.created_at)}
          </Descriptions.Item>
        </Descriptions>
      </Card>

      {job.runner_labels && job.runner_labels.length > 0 && (
        <Card title="Runner 标签" style={{ marginBottom: 24 }}>
          <Space wrap>
            {job.runner_labels.map((label: string, index: number) => (
              <Tag key={index} color="blue">{label}</Tag>
            ))}
          </Space>
        </Card>
      )}

      {isFailed && canReadReport && (
        <Card
          title={
            <Space>
              <FileSearchOutlined />
              <span>失败智能诊断</span>
              {statusInfo && <Tag color={toPresetTagColor(statusInfo.color)}>{statusInfo.label}</Tag>}
              {categoryInfo && <Tag color={toPresetTagColor(categoryInfo.color)}>{categoryInfo.label}</Tag>
              }
            </Space>
          }
          style={{ marginBottom: 24 }}
          extra={
            canAnalyze && !analysisQuery.isLoading && !analysisQuery.isError && analysis?.analysis_status !== 'analyzing' ? (
              <Space>
                <Button
                  icon={<RobotOutlined />}
                  loading={analyzeMutation.isPending}
                  onClick={handleAnalyze}
                  type="primary"
                  size="small"
                >
                  {analyzeMutation.isPending ? '提交中…' : analysis ? '重新分析' : '开始分析'}
                </Button>
              </Space>
            ) : null
          }
        >
          {analysisQuery.isLoading ? (
            <LoadingState label="正在加载分析记录…" />
          ) : analysisQuery.isError && !analysis ? (
            <QueryFailure subject="分析记录" error={analysisQuery.error} retrying={analysisQuery.isFetching} onRetry={analysisQuery.refetch} />
          ) : !analysis ? (
            <Empty
              description={analyzeMutation.isPending ? '正在提交分析任务…' : '暂无分析记录'}
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              style={{ padding: '48px 0', margin: 0 }}
            />
          ) : (
            <div>
              <Descriptions column={2} bordered size="small">
                <Descriptions.Item label="问题分类">
                  {categoryInfo ? (
                    <Tag color={toPresetTagColor(categoryInfo.color)}>{categoryInfo.label}</Tag>
                  ) : '-'}
                </Descriptions.Item>
                <Descriptions.Item label="分析状态">
                  {statusInfo ? (
                    <Tag color={toPresetTagColor(statusInfo.color)}>{statusInfo.label}</Tag>
                  ) : '-'}
                </Descriptions.Item>
                <Descriptions.Item label="根因摘要" span={2}>
                  {analysis.root_cause_summary || '-'}
                </Descriptions.Item>
                <Descriptions.Item label="改进建议" span={2}>
                  {analysis.improvement_measures_summary || '-'}
                </Descriptions.Item>
                {analysis.llm_provider && (
                  <Descriptions.Item label="LLM">
                    {analysis.llm_provider}/{analysis.llm_model || '-'}
                  </Descriptions.Item>
                )}
                {analysis.generation_time_seconds && (
                  <Descriptions.Item label="耗时">
                    {analysis.generation_time_seconds.toFixed(1)}s
                  </Descriptions.Item>
                )}
                {analysis.reused_analysis_id && (
                  <Descriptions.Item label="复用分析" span={2}>
                    <Text type="secondary">复用分析 #{analysis.reused_analysis_id}（相同失败指纹）</Text>
                  </Descriptions.Item>
                )}
                {analysis.error_message && (
                  <Descriptions.Item label="错误信息" span={2}>
                    <Text type="danger">{analysis.error_message}</Text>
                  </Descriptions.Item>
                )}
              </Descriptions>

              {analysis.analysis_status === 'completed' && reportData?.content && (
                <div style={{ marginTop: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <Text strong>详细分析报告</Text>
                    <Button
                      size="small"
                      type="link"
                      onClick={() => setShowFullReport(!showFullReport)}
                    >
                      {showFullReport ? '收起' : '展开完整报告'}
                    </Button>
                  </div>
                  {showFullReport && (
                    <div style={{ padding: 16, background: 'var(--surface-subtle)', border: '1px solid var(--border-subtle)', color: 'var(--text-primary)', borderRadius: 8, maxHeight: '500px', overflowY: 'auto' }}>
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                          table: ({ node: _node, ...props }) => (
                            <div style={{ overflowX: 'auto', marginBottom: 16 }}>
                              <table style={{ borderCollapse: 'collapse', width: '100%' }} {...props} />
                            </div>
                          ),
                          th: ({ node: _node, ...props }) => (
                            <th style={{ border: '1px solid var(--border-subtle)', padding: '8px 12px', background: 'var(--surface-raised)', color: 'var(--text-primary)', textAlign: 'left' }} {...props} />
                          ),
                          td: ({ node: _node, ...props }) => (
                            <td style={{ border: '1px solid var(--border-subtle)', padding: '8px 12px', color: 'var(--text-secondary)', verticalAlign: 'top' }} {...props} />
                          ),
                        }}
                      >
                        {reportData.content}
                      </ReactMarkdown>
                    </div>
                  )}
                </div>
              )}

              {reportQuery.isLoading && <LoadingState label="正在加载分析报告…" />}
              {reportQuery.isError && !reportData && (
                <QueryFailure subject="分析报告" error={reportQuery.error} onRetry={reportQuery.refetch} retrying={reportQuery.isFetching} />
              )}

              {analysis.analysis_status === 'analyzing' && (
                <LoadingState label={getAnalysisProgressSummary(analysis).label} detail="每 3 秒自动刷新进度。" />
              )}

              {analysis.analysis_status === 'failed' && (
                <Alert
                  message="分析失败"
                  description={
                    analysis.error_message
                    || (canAnalyze ? '请点击重新分析按钮重试' : '如需重新分析，请联系有分析权限的成员')
                  }
                  type="error"
                  showIcon
                  style={{ marginTop: 16 }}
                />
              )}
            </div>
          )}
        </Card>
      )}

      <Card title="Steps 详情" style={{ marginBottom: 24 }}>
        {job.steps_data && job.steps_data.length > 0 ? (
          <Timeline
            items={job.steps_data.map((step, index: number) => {
              const isFailure = step.conclusion === 'failure'
              
              return {
                key: index,
                color: isFailure ? 'red' : step.conclusion === 'success' ? 'green' : 'gray',
                children: (
                  <div style={{ padding: '12px 0' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <Space>
                        <Text strong>Step {step.number}: {step.name}</Text>
                        {isFailure && (
                          <Tag color="error" icon={<CloseCircleOutlined />}>失败</Tag>
                        )}
                      </Space>
                      {renderStepStatus(step.status, step.conclusion)}
                    </div>
                    
                    {isFailure && (
                      <Alert
                        message={
                          <Space>
                            <span>此步骤失败，请查看 GitHub 日志获取详细信息</span>
                            <Button
                              type="link"
                              size="small"
                              icon={<GithubOutlined />}
                              href={job.github_job_url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              在 GitHub 上查看日志
                            </Button>
                          </Space>
                        }
                        type="error"
                        showIcon
                        style={{ marginTop: 8 }}
                        icon={<CloseCircleOutlined style={{ color: 'var(--status-danger)' }} />}
                      />
                    )}
                  </div>
                ),
              }
            })}
          />
        ) : (
          <Empty description="暂无 Steps 信息" style={{ padding: '48px 0', margin: 0 }} />
        )}
      </Card>
    </div>
  )
}

export default JobDetail
