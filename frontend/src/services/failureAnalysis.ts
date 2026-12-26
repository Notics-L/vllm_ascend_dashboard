import api, { longTimeoutApiClient } from './api'

export interface FailureAnalysis {
  id: number
  job_id: number
  run_id: number
  workflow_name: string
  job_name: string
  failure_date: string
  failure_fingerprint: string | null
  reused_analysis_id: number | null
  problem_category: string | null
  root_cause_summary: string | null
  improvement_measures_summary: string | null
  report_file_path: string | null
  llm_provider: string | null
  llm_model: string | null
  prompt_tokens: number | null
  completion_tokens: number | null
  generation_time_seconds: number | null
  analysis_status: string
  analysis_phase: string | null
  evidence_ledger: Record<string, unknown> | null
  validation_result: Record<string, unknown> | null
  agent_trace: Array<Record<string, unknown>> | null
  agent_steps: number | null
  error_message: string | null
  error_category: string | null
  error_phase: string | null
  error_detail: string | null
  attempts: number | null
  next_retry_at: string | null
  quality_status: string | null
  quality_issues: string[] | null
  report_source: string | null
  phase_durations: Record<string, number> | null
  triggered_by: string | null
  share_token: string | null
  created_at: string | null
  updated_at: string | null
}

export interface FailureAnalysisListResponse {
  total: number
  items: FailureAnalysis[]
}

export interface FailureAnalysisKnowledgeGraphNode {
  id: string
  type: string
  label: string
  title?: string | null
  subtitle?: string | null
  status?: string | null
  confidence?: string | null
  data?: Record<string, unknown> | null
}

export interface FailureAnalysisKnowledgeGraphEdge {
  id: string
  source: string
  target: string
  label: string
  type: string
  data?: Record<string, unknown> | null
}

export interface FailureAnalysisKnowledgeGraph {
  analysis_id: number
  generated_at: string
  nodes: FailureAnalysisKnowledgeGraphNode[]
  edges: FailureAnalysisKnowledgeGraphEdge[]
  stats: Record<string, number>
}

export const listFailureAnalyses = async (params?: {
  problem_category?: string
  analysis_status?: string
  workflow_name?: string
  days_back?: number
  job_ids?: number[]
  page?: number
  page_size?: number
}): Promise<FailureAnalysisListResponse> => {
  const query = new URLSearchParams()
  if (params?.problem_category) query.set('problem_category', params.problem_category)
  if (params?.analysis_status) query.set('analysis_status', params.analysis_status)
  if (params?.workflow_name) query.set('workflow_name', params.workflow_name)
  if (params?.days_back !== undefined) query.set('days_back', String(params.days_back))
  params?.job_ids?.forEach((id) => {
    if (Number.isFinite(id) && id > 0) query.append('job_ids', String(id))
  })
  if (params?.page) query.set('page', String(params.page))
  if (params?.page_size) query.set('page_size', String(params.page_size))
  const qs = query.toString()
  const response = await api.get<FailureAnalysisListResponse>(
    qs ? `/ci/failure-analysis/list?${qs}` : '/ci/failure-analysis/list',
  )
  return response.data
}

export const getFailureAnalysis = async (analysisId: number): Promise<FailureAnalysis> => {
  const response = await api.get<FailureAnalysis>(`/ci/failure-analysis/${analysisId}`)
  return response.data
}

export interface FailureAnalysisDiagnostics {
  analysis_id: number
  job_id: number
  analysis_status: string
  analysis_phase: string | null
  error: {
    category: string
    phase: string
    recoverable: boolean
    user_message: string
    detail: string
    suggested_action: string
  } | null
  attempts: number | null
  next_retry_at: string | null
  quality_status: string | null
  quality_issues: string[]
  report_source: string | null
  phase_durations: Record<string, number>
  agent_steps: number | null
  verdict: string | null
  trace_summary: Array<{
    phase?: string | null
    step?: number | null
    tool?: string | null
    status?: string | null
    error?: string | null
  }>
}

export const getFailureAnalysisDiagnostics = async (analysisId: number): Promise<FailureAnalysisDiagnostics> => {
  const response = await api.get<FailureAnalysisDiagnostics>(`/ci/failure-analysis/${analysisId}/diagnostics`)
  return response.data
}

export const getFailureAnalysisReport = async (analysisId: number): Promise<{ content: string; analysis_id: number }> => {
  const response = await api.get<{ content: string; analysis_id: number }>(`/ci/failure-analysis/${analysisId}/report`)
  return response.data
}

export const getFailureAnalysisKnowledgeGraph = async (analysisId: number): Promise<FailureAnalysisKnowledgeGraph> => {
  const response = await api.get<FailureAnalysisKnowledgeGraph>(`/ci/failure-analysis/${analysisId}/knowledge-graph`)
  return response.data
}

export const getJobFailureAnalysis = async (jobId: number): Promise<FailureAnalysis | null> => {
  const response = await api.get<FailureAnalysis | null>(`/ci/jobs/${jobId}/failure-analysis`)
  return response.data
}

export const analyzeFailedJob = async (jobId: number, force: boolean = false): Promise<FailureAnalysis> => {
  const response = await longTimeoutApiClient.post<FailureAnalysis>(`/ci/failure-analysis/analyze/${jobId}`, null, {
    params: { force },
  })
  return response.data
}

export const analyzeBatch = async (daysBack: number = 7): Promise<{ success: boolean; message: string; count: number; skipped?: number; failed?: Array<{ job_id: number; error: string }> }> => {
  const response = await longTimeoutApiClient.post<{ success: boolean; message: string; count: number; skipped?: number; failed?: Array<{ job_id: number; error: string }> }>('/ci/failure-analysis/analyze-batch', null, {
    params: { days_back: daysBack },
  })
  return response.data
}

export interface BatchAnalyzeDailyFailuresResponse {
  success: boolean
  selected: number
  queued: number
  analyzing: number
  completed: number
  skipped: number
  errors: string[]
}

export const batchAnalyzeDailyFailures = async (
  ids: number[],
): Promise<BatchAnalyzeDailyFailuresResponse> => {
  const searchParams = new URLSearchParams()
  ids.forEach((id) => searchParams.append('ids', String(id)))
  const response = await longTimeoutApiClient.post<BatchAnalyzeDailyFailuresResponse>(
    `/ci/daily-failures/batch-analyze?${searchParams.toString()}`,
  )
  return response.data
}

export const cancelAnalysis = async (jobId: number): Promise<{ success: boolean; message: string }> => {
  const response = await api.post<{ success: boolean; message: string }>(`/ci/failure-analysis/cancel/${jobId}`)
  return response.data
}

export const PROBLEM_CATEGORY_MAP: Record<string, { color: string; label: string }> = {
  '代码问题': { color: 'blue', label: '代码问题' },
  '版本配套问题': { color: 'purple', label: '版本配套问题' },
  '环境问题': { color: 'orange', label: '环境问题' },
  '用例问题': { color: 'cyan', label: '用例问题' },
  'workflow执行问题': { color: 'magenta', label: 'workflow执行问题' },
  '未能分类': { color: 'default', label: '未能分类' },
  // 历史记录兼容
  '证据不足': { color: 'default', label: '未能分类' },
  '基础设施': { color: '#faad14', label: '基础设施' },
  '测试用例': { color: '#1890ff', label: '测试用例' },
  '开发代码': { color: '#ff4d4f', label: '开发代码' },
  '其他': { color: '#64748b', label: '其他' },
}

export const ERROR_CATEGORY_MAP: Record<string, { color: string; label: string }> = {
  network: { color: '#1890ff', label: '网络异常' },
  timeout: { color: '#faad14', label: '分析超时' },
  rate_limit: { color: '#faad14', label: '接口限流' },
  model_error: { color: '#ff4d4f', label: '模型错误' },
  config_error: { color: '#ff4d4f', label: '配置错误' },
  tool_error: { color: '#fa8c16', label: '工具失败' },
  evidence_insufficient: { color: '#8c8c8c', label: '证据不足' },
  report_parse_failed: { color: '#722ed1', label: '报告解析失败' },
  cancelled: { color: '#faad14', label: '已取消' },
  unknown: { color: '#64748b', label: '未知错误' },
}

export const ANALYSIS_STATUS_MAP: Record<string, { color: string; label: string }> = {
  pending: { color: '#64748b', label: '待分析' },
  queued: { color: '#64748b', label: '排队中' },
  analyzing: { color: '#1890ff', label: '分析中' },
  completed: { color: '#15be53', label: '已完成' },
  reused: { color: '#8c8c8c', label: '复用分析' },
  failed: { color: '#ff4d4f', label: '分析失败' },
  cancelled: { color: '#faad14', label: '已取消' },
}

/** Queued work is reported as analyzing until a worker claims it.
 * A terminal status always takes precedence over a retained phase. */
export function getAnalysisStatusInfo(analysis: Pick<FailureAnalysis, 'analysis_status' | 'analysis_phase'>) {
  const { analysis_status: status, analysis_phase: phase } = analysis
  if (phase === 'queued' && (status === 'analyzing' || status === 'pending')) return ANALYSIS_STATUS_MAP.queued
  return ANALYSIS_STATUS_MAP[status] ?? { color: 'default', label: status }
}
