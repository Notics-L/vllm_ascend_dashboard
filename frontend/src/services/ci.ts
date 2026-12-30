import api from './api'
import { longTimeoutApiClient } from './api'

// ============ Types ============

export interface CIRunJobStats {
  total: number
  executed: number
  skipped: number
  success: number
  failure: number
  in_progress: number
  cancelled: number
}

export interface CIResult {
  id: number
  workflow_name: string
  run_id: number
  run_number?: number
  job_name: string | null
  status: string
  conclusion: string | null
  event?: string | null
  branch?: string | null
  head_sha?: string | null
  hardware: string | null
  started_at: string | null
  completed_at: string | null
  duration_seconds: number | null
  job_stats?: CIRunJobStats | null
  created_at: string
  github_html_url?: string
}

export type WorkflowStatusCategory = 'PR' | 'Daily' | 'scheduled' | 'Weekly' | 'Image' | 'Other'

/**
 * 内部硬编码的 Workflow 分类展示名映射（仅用于前端展示层转换）：
 * - 后端 `/ci/workflow-status` 接口、筛选参数（`categories=scheduled`）及浏览器 `localStorage`
 *   均继续保留原始规范键值 `'scheduled'`，以兼容既有规则、接口调用与本地缓存；
 * - 展示给用户时硬编码将 `'scheduled'` 转换为 `'Nightly'`（其余分类保持原名）。
 */
export const WORKFLOW_STATUS_CATEGORY_LABELS: Record<WorkflowStatusCategory, string> = {
  PR: 'PR',
  Daily: 'Daily',
  scheduled: 'Nightly',
  Weekly: 'Weekly',
  Image: 'Image',
  Other: 'Other',
}

/**
 * 将后端 Workflow 分类原始值转换为前端展示文案（硬编码内部转换：`scheduled` -> `Nightly`）。
 */
export function getWorkflowStatusCategoryLabel(category: WorkflowStatusCategory | string): string {
  return WORKFLOW_STATUS_CATEGORY_LABELS[category as WorkflowStatusCategory] ?? category
}

export interface WorkflowCaseStats {
  total: number
  success: number
  failure: number
  in_progress: number
  skipped: number
}

export interface WorkflowStatusRun {
  run_id: number
  workflow_name: string
  display_name: string
  category: WorkflowStatusCategory
  branch?: string | null
  pr_number: number | null
  pr_url: string | null
  status: string
  conclusion: string | null
  hardware?: string | null
  duration_seconds?: number | null
  tracked?: boolean
  created_at: string | null
  html_url: string | null
  cases: WorkflowCaseStats | null
  deleted_at?: string | null
  deleted_by?: string | null
}

export interface WorkflowStatusDeletedPageResponse {
  items: WorkflowStatusRun[]
  total: number
  page: number
  page_size: number
}

export interface WorkflowStatusSummary {
  total: number
  success: number
  failure: number
  running: number
}

export interface WorkflowStatusPageResponse {
  items: WorkflowStatusRun[]
  total: number
  page: number
  page_size: number
  stats: WorkflowStatusSummary
  filter_enabled?: boolean
  enabled_rule_count?: number
}

export interface WorkflowBranchWorkflowSummary {
  workflow_key: string
  workflow_name: string
  display_name: string
  rule_display_name?: string | null
  latest_run: WorkflowStatusRun
  runs: WorkflowStatusRun[]
  total_runs: number
  success_runs: number
  failure_runs: number
  running_runs: number
}

export interface WorkflowBranchCard {
  branch: string
  is_custom_branch: boolean
  workflows: WorkflowBranchWorkflowSummary[]
  total_workflows: number
  success_workflows: number
  failure_workflows: number
  running_workflows: number
  latest_created_at: string | null
}

export interface WorkflowStatusBranchCardsResponse {
  cards: WorkflowBranchCard[]
  aggregation_rule_count: number
  total_branches: number
  total_workflows: number
  total_runs: number
}

export interface WorkflowBranchArchiveItem {
  workflow_key: string
  workflow_name: string
  display_name: string
  run_id: number
  status: string | null
  conclusion: string | null
  created_at: string | null
  html_url: string | null
  cases?: WorkflowCaseStats | null
  is_replaced?: boolean
}

export interface WorkflowBranchArchiveCreatePayload {
  branch: string
  is_custom_branch: boolean
  title?: string | null
  note?: string | null
  items: WorkflowBranchArchiveItem[]
}

export interface WorkflowBranchArchiveRecord {
  id: number
  branch: string
  is_custom_branch: boolean
  title: string | null
  note: string | null
  total_workflows: number
  success_workflows: number
  failure_workflows: number
  running_workflows: number
  items: WorkflowBranchArchiveItem[]
  archived_by: string | null
  archived_at: string
}

export interface WorkflowBranchArchiveListResponse {
  items: WorkflowBranchArchiveRecord[]
  total: number
  page: number
  page_size: number
  branches: string[]
}

export interface ActiveRunsRefreshResult {
  checked: number
  updated: number
  skipped: number
  failures_inserted: number
  failures_deleted: number
  throttled: boolean
}

export interface CIJob {
  id: number
  job_id: number
  run_id: number
  workflow_name: string
  job_name: string
  status: string
  conclusion: string | null
  hardware: string | null
  runner_name: string | null
  started_at: string | null
  completed_at: string | null
  duration_seconds: number | null
  runner_labels?: string[]
  steps_summary?: StepSummary[]
  steps_data?: StepSummary[]
  vllm_ascend_commit?: string | null
  vllm_ascend_commit_date?: string | null
  vllm_ascend_commit_message?: string | null
  version_evidence_status?: string | null
  model_fo?: string | null
  created_at: string
  github_job_url?: string
}

export interface StepSummary {
  name: string
  status: string
  conclusion: string | null
  number: number
}

export interface ComparisonField {
  field: string
  start: unknown
  end: unknown
  changed: boolean | null
  availability?: 'available' | 'unknown'
  source: string
}

export interface FailureStageEvidence {
  last_successful_step: string | null
  first_failed_step: string | null
  direct_error: string | null
  source: string
}

export interface JobFailureSummary {
  summary: string | null
  failed_step: string | null
  source: 'github_log' | 'steps' | 'success'
  reason?: string | null
}

export interface JobLogRootCause {
  job_id: number
  run_id: number
  status: 'analyzing' | 'completed' | 'failed'
  summary: string | null
  log_excerpt: string | null
  llm_provider: string | null
  llm_model: string | null
  generation_time_seconds: number | null
  error_message: string | null
  created_at: string | null
  updated_at: string | null
}

export interface CIJobComparison {
  start: { started_at: string | null; conclusion: string | null; duration_seconds: number | null; vllm_ascend_commit?: string | null; vllm_ascend_commit_date?: string | null; vllm_ascend_commit_message?: string | null; version_evidence_status?: string | null }
  end: { started_at: string | null; conclusion: string | null; duration_seconds: number | null; vllm_ascend_commit?: string | null; vllm_ascend_commit_date?: string | null; vllm_ascend_commit_message?: string | null; version_evidence_status?: string | null }
  pr_changes: {
    source: string
    precision: 'candidate_only' | 'commit_range' | 'job_file_intersection'
    compare_url: string | null
    error?: string | null
    items: Array<{
      number: number | null
      sha?: string
      title: string
      author: string | null
      url: string | null
      commit_url?: string | null
      matched_files?: string[]
      merged_at?: string | null
      net_status?: 'effective' | 'fully_reverted' | 'revert_commit'
    }>
    effective_prs?: CIJobComparison['pr_changes']['items']
    reverted_prs?: CIJobComparison['pr_changes']['items']
    revert_prs?: CIJobComparison['pr_changes']['items']
    revert_commits?: Array<{ sha: string; target_sha: string | null; revert_pr?: number | null; reverted_pr: number; title: string; url?: string; original_in_window?: boolean; revert_in_window?: boolean; cancellation_status?: 'cancelled' | 'not_cancelled' }>
    partial?: boolean
  }
  version_differences: ComparisonField[]
  failure_stage_difference: { start: FailureStageEvidence; end: FailureStageEvidence }
  test_difference: { status: 'unknown' | 'available'; summary: string; source: string }
  configuration_differences: ComparisonField[]
  warnings: string[]
}

export interface CIJobPerformanceMetric {
  job_id: number
  run_id: number
  started_at: string | null
  conclusion: string | null
  github_job_url: string
  case_name: string
  metric_type: 'ott' | 'accuracy'
  value: number | null
  baseline: number | null
  threshold_ratio?: number | null
  threshold_tolerance?: number | null
  reason?: string | null
  unit: string
  source_step: 'run_pytest' | 'stream_logs'
  source_excerpt: string
}

export interface CIJobPerformanceTrends {
  items: CIJobPerformanceMetric[]
  unavailable: Array<{ job_id: number; reason: string }>
}

export interface CIStats {
  total_runs: number
  passed_runs: number
  failed_runs: number
  other_runs: number
  success_rate: number
  avg_duration_seconds: number | null
  last_7_days: {
    runs: number
    success_rate: number
    avg_duration_seconds: number | null
  } | null
}

export interface CITrend {
  date: string
  total_runs: number
  success_runs: number
  success_rate: number
  avg_duration_seconds: number | null
  max_duration_seconds: number | null
}

export interface CISyncResponse {
  success: boolean
  message: string
  collected_count?: number
}

export interface WorkflowStatusSyncResponse {
  success: boolean
  already_running: boolean
  task_id: number | null
  message: string
}

export interface SyncStatus {
  scheduler_running: boolean
  jobs: Array<{
    id: string
    name: string
    next_run_time: string | null
  }>
  error?: string
}

export interface SyncProgress {
  status: string
  task_id?: number | null
  checkpoint?: Record<string, unknown> | null
  progress_percentage: number
  total_workflows: number
  completed_workflows: number
  current_workflow: string | null
  total_collected: number
  workflow_details: Record<string, {
    collected: number
    status: string
    updated_at: string
  }>
  error_message: string | null
  started_at: string | null
  completed_at: string | null
  elapsed_seconds: number | null
}

// ============ API Functions ============

/**
 * 获取 workflow 列表
 */
export const getWorkflows = async (): Promise<string[]> => {
  const response = await api.get<string[]>('/ci/workflows')
  return response.data
}

/**
 * 获取 CI 运行列表
 */
export const getRuns = async (params?: {
  workflow_name?: string
  status?: string
  hardware?: string
  start_time?: string
  end_time?: string
  limit?: number
}): Promise<CIResult[]> => {
  const response = await api.get<CIResult[]>('/ci/runs', { params })
  return response.data
}

/**
 * 按 run_id 获取单个 CI 运行详情（兼容尚未重启的旧后端回退）
 */
export const getRunById = async (runId: number): Promise<CIResult | null> => {
  try {
    const response = await api.get<CIResult>(`/ci/runs/${runId}`)
    return response.data
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    if (status === 404 || status === 405) {
      const runs = await getRuns({ limit: 500 })
      return runs.find(r => r.run_id === runId) ?? null
    }
    throw error
  }
}

/**
 * 获取 Workflow Status 统一列表（CI Run + 镜像构建 Run）
 */
export const getWorkflowStatusRuns = async (params?: {
  start_time?: string
  end_time?: string
  categories?: string
  hardware?: string
  branch?: string
  tracked_only?: boolean
  include_cases?: boolean
  page?: number
  page_size?: number
}): Promise<WorkflowStatusPageResponse> => {
  const response = await api.get<WorkflowStatusPageResponse>('/ci/workflow-status', { params })
  return response.data
}

/**
 * 获取 Workflow Status 按分支聚合的 scheduled 卡片数据
 */
export const getWorkflowStatusBranchCards = async (params?: {
  start_time?: string
  end_time?: string
  branch?: string
  max_runs_per_workflow?: number
}): Promise<WorkflowStatusBranchCardsResponse> => {
  const response = await api.get<WorkflowStatusBranchCardsResponse>('/ci/workflow-status/branch-cards', { params })
  return response.data
}

export const createWorkflowBranchArchive = async (
  payload: WorkflowBranchArchiveCreatePayload,
): Promise<WorkflowBranchArchiveRecord> => {
  const response = await api.post<WorkflowBranchArchiveRecord>('/ci/workflow-status/branch-archives', payload)
  return response.data
}

export const listWorkflowBranchArchives = async (params?: {
  branch?: string
  keyword?: string
  page?: number
  page_size?: number
}): Promise<WorkflowBranchArchiveListResponse> => {
  const response = await api.get<WorkflowBranchArchiveListResponse>('/ci/workflow-status/branch-archives', { params })
  return response.data
}

export const deleteWorkflowBranchArchive = async (archiveId: number): Promise<{ deleted: boolean; id: number }> => {
  const response = await api.delete<{ deleted: boolean; id: number }>(`/ci/workflow-status/branch-archives/${archiveId}`)
  return response.data
}

/**
 * 实时刷新单个 CI Run 的状态与用例统计
 */
export const refreshWorkflowRun = async (runId: number): Promise<WorkflowStatusRun> => {
  const response = await api.get<WorkflowStatusRun>(`/ci/runs/${runId}/live-status`)
  return response.data
}

export interface RerunFailedJobsResponse {
  success: boolean
  run_id: number
  repository: string
  workflow: string
  status_code?: number | null
  action_log_id?: number | null
  run_url?: string | null
  message: string
}

/**
 * 联动 Actions 模块重跑指定 CI Run 的失败用例，并在 Actions 操作日志留痕
 */
export const rerunWorkflowRunFailedJobs = async (runId: number): Promise<RerunFailedJobsResponse> => {
  const response = await api.post<RerunFailedJobsResponse>(`/ci/runs/${runId}/rerun-failed-jobs`)
  return response.data
}

/**
 * 批量刷新已采集的非成功活跃 Run（不做新 Run 采集，已成功 Run 直接跳过）
 */
export const refreshActiveWorkflowRuns = async (limit = 20): Promise<ActiveRunsRefreshResult> => {
  const response = await api.post<ActiveRunsRefreshResult>('/ci/workflow-status/refresh-active', null, {
    params: { limit },
  })
  return response.data
}

/**
 * 批量标记删除 Workflow Status 运行记录（软删除，并级联标记关联失败追踪）
 */
export const deleteWorkflowStatusRuns = async (runIds: number[]): Promise<{
  deleted_runs: number
  deleted_jobs: number
  deleted_failures: number
}> => {
  const response = await api.post<{
    deleted_runs: number
    deleted_jobs: number
    deleted_failures: number
  }>('/ci/workflow-status/delete', { run_ids: runIds })
  return response.data
}

/**
 * 分页查询已标记删除的 Workflow Status 运行记录（回收站）
 */
export const getDeletedWorkflowStatusRuns = async (params?: {
  keyword?: string
  page?: number
  page_size?: number
}): Promise<WorkflowStatusDeletedPageResponse> => {
  const response = await api.get<WorkflowStatusDeletedPageResponse>('/ci/workflow-status/deleted', {
    params,
  })
  return response.data
}

/**
 * 恢复已标记删除的 Workflow Status 运行记录
 */
export const restoreWorkflowStatusRuns = async (
  runIds: number[],
  restoreFailures = true,
): Promise<{
  restored_runs: number
  restored_failures: number
}> => {
  const response = await api.post<{
    restored_runs: number
    restored_failures: number
  }>('/ci/workflow-status/restore', {
    run_ids: runIds,
    restore_failures: restoreFailures,
  })
  return response.data
}

/**
 * 批量标记删除每日失败追踪记录（软删除，需管理员权限）
 */
export const deleteDailyFailures = async (ids: number[]): Promise<{
  deleted: number
  message: string
}> => {
  const response = await api.post<{
    deleted: number
    message: string
  }>('/ci/daily-failures/delete', { ids })
  return response.data
}

/**
 * 分页查询已标记删除的每日失败追踪记录（回收站）
 */
export const getDeletedDailyFailures = async (params?: {
  keyword?: string
  page?: number
  page_size?: number
}): Promise<DailyFailureDeletedPageResponse> => {
  const response = await api.get<DailyFailureDeletedPageResponse>('/ci/daily-failures/deleted', {
    params,
  })
  return response.data
}

/**
 * 恢复已标记删除的每日失败追踪记录
 */
export const restoreDailyFailures = async (ids: number[]): Promise<{
  restored: number
  skipped_deleted_run: number
  message: string
}> => {
  const response = await api.post<{
    restored: number
    skipped_deleted_run: number
    message: string
  }>('/ci/daily-failures/restore', { ids })
  return response.data
}

/**
 * 获取 CI 统计数据
 */
export const getStats = async (params?: {
  workflow_name?: string
  hardware?: string
  start_time?: string
  end_time?: string
}): Promise<CIStats> => {
  const response = await api.get<CIStats>('/ci/stats', { params })
  return response.data
}

/**
 * 获取 CI 趋势数据
 */
export const getTrends = async (params: {
  days?: number
  workflow_name?: string
  hardware?: string
}): Promise<CITrend[]> => {
  const response = await api.get<CITrend[]>('/ci/trends', { params })
  return response.data
}

/**
 * 获取指定 workflow run 的所有 jobs
 */
export const getJobsByRun = async (runId: number): Promise<CIJob[]> => {
  const response = await api.get<CIJob[]>(`/ci/runs/${runId}/jobs`)
  return response.data
}

export const getJobs = async (params?: {
  days?: number
  workflow_name?: string
  search?: string
  status?: string
  conclusion?: string
  hardware?: string
  limit?: number
}): Promise<CIJob[]> => {
  const response = await api.get<CIJob[]>('/ci/jobs', { params })
  return response.data
}

export const getJobComparison = async (startJobId: number, endJobId: number): Promise<CIJobComparison> => {
  const response = await api.get<CIJobComparison>('/ci/job-comparison', {
    params: { start_job_id: startJobId, end_job_id: endJobId },
  })
  return response.data
}

export const getJobPerformanceTrends = async (jobIds: number[]): Promise<CIJobPerformanceTrends> => {
  const response = await api.get<CIJobPerformanceTrends>('/ci/job-performance-trends', {
    params: { job_ids: jobIds },
    paramsSerializer: { indexes: null },
  })
  return response.data
}

export const refreshRunVersionSnapshot = async (runId: number) => {
  const response = await api.post(`/ci/runs/${runId}/version-snapshot/refresh`)
  return response.data
}

export const getJobFailureSummary = async (jobId: number): Promise<JobFailureSummary> => {
  const response = await api.get<JobFailureSummary>(`/ci/jobs/${jobId}/failure-summary`)
  return response.data
}

export const getJobLogRootCause = async (jobId: number): Promise<JobLogRootCause | null> => {
  const response = await api.get<JobLogRootCause | null>(`/ci/jobs/${jobId}/log-root-cause`)
  return response.data
}

export const createJobLogRootCause = async (jobId: number, regenerate = false): Promise<JobLogRootCause> => {
  const response = await longTimeoutApiClient.post<JobLogRootCause>(
    `/ci/jobs/${jobId}/log-root-cause`,
    undefined,
    { params: { regenerate } },
  )
  return response.data
}

/**
 * 获取 job 详情
 */
export const getJobDetail = async (jobId: number): Promise<CIJob> => {
  const response = await api.get<CIJob>(`/ci/jobs/${jobId}`)
  return response.data
}

/**
 * 手动触发数据同步
 */
export const triggerSync = async (): Promise<CISyncResponse> => {
  const response = await api.post<CISyncResponse>('/ci/sync')
  return response.data
}

/**
 * Workflow 状态页：按关注配置立即触发采集入库
 */
export const triggerWorkflowStatusSync = async (): Promise<WorkflowStatusSyncResponse> => {
  const response = await api.post<WorkflowStatusSyncResponse>('/ci/workflow-status/sync')
  return response.data
}

/**
 * 获取同步任务状态
 */
export const getSyncStatus = async (): Promise<SyncStatus> => {
  const response = await api.get<SyncStatus>('/ci/sync/status')
  return response.data
}

/**
 * 获取同步进度详情
 */
export const getSyncProgress = async (taskId?: number): Promise<SyncProgress> => {
  const response = await api.get<SyncProgress>('/ci/sync/progress', {
    params: taskId ? { task_id: taskId } : undefined,
  })
  return response.data
}

// ============ Daily Failure Tracking ============

export interface DailyFailureJob {
  id: number
  job_id: number
  run_id: number
  run_created_at?: string | null
  report_date?: string | null
  source_branch?: string | null
  workflow_name: string
  job_name: string
  conclusion: string | null
  started_at: string | null
  completed_at: string | null
  duration_seconds: number | null
  hardware: string | null
  owner: string | null
  owner_email: string | null
  display_name: string | null
  test_model: string | null
  model_fo: string | null
  deployment_type: string | null
  processing_time: string | null
  closure_time: string | null
  processing_status: string
  problem_category: string | null
  related_pr: string | null
  notes: string | null
  updated_by: string | null
  status_updated_at: string | null
  github_job_url: string | null
  // 扩展失败追踪字段
  branch?: string | null
  test_yaml?: string | null
  progress?: string | null
  problem_description?: string | null
  is_ci_issue?: boolean | null
  ai_analysis_report?: string | null
  dts_ticket?: string | null
  owner_group_pl?: string | null
  tags?: string[] | string | null
  helper?: string | null
  consecutive_failure_days?: number | null
  introduced_pr?: string | null
  fixed_pr?: string | null
  deleted_at?: string | null
  deleted_by?: string | null
  run_deleted?: boolean
}

export interface DailyFailureDeletedPageResponse {
  items: DailyFailureJob[]
  total: number
  page: number
  page_size: number
}

export interface DailyFailureProblemCategoryItem {
  id?: string
  name: string
  color: string
  enabled: boolean
}

export interface DailyFailureProblemCategoriesResponse {
  items: DailyFailureProblemCategoryItem[]
  updated_at: string | null
  renamed_records?: number
}

export interface DailyFailureStats {
  date: string
  total_failed_jobs: number
  cancelled: number
  unprocessed: number
  processing: number
  fixed: number
  closed: number
}

export interface DailyFailureListResponse {
  date: string
  stats: DailyFailureStats
  jobs: DailyFailureJob[]
}

export interface DailyFailureUpdateRequest {
  processing_status?: string
  owner?: string | null
  problem_category?: string | null
  problem_description?: string | null
  is_ci_issue?: boolean | null
  dts_ticket?: string | null
  introduced_pr?: string | null
  fixed_pr?: string | null
  related_pr?: string | null
  notes?: string | null
  processing_time?: string | null
  closure_time?: string | null
}

export type DailyFailureBatchUpdateRequest = Partial<DailyFailureUpdateRequest>

export interface DailyFailureQueryParams {
  start_date?: string
  end_date?: string
  workflow_name?: string
  processing_status?: string
  notes_search?: string
}

export interface DailyFailureFilterOptions {
  branches: string[]
  hardwares: string[]
  model_fos: string[]
  owners: string[]
}

export interface DailyFailurePageResponse {
  items: DailyFailureJob[]
  total: number
  page: number
  page_size: number
  filter_options: DailyFailureFilterOptions
}

export interface DailyFailurePageQueryParams {
  start_date?: string
  end_date?: string
  branches?: string[]
  keyword?: string
  run_id?: string
  hardwares?: string[]
  model_fos?: string[]
  owners?: string[]
  is_ci_issue?: 'yes' | 'no' | 'unset'
  problem_categories?: string[]
  page?: number
  page_size?: number
}

/**
 * 服务端筛选与分页获取每日失败追踪列表
 */
export const getDailyFailuresPage = async (
  params?: DailyFailurePageQueryParams,
): Promise<DailyFailurePageResponse> => {
  const query = new URLSearchParams()
  if (params?.start_date) query.set('start_date', params.start_date)
  if (params?.end_date) query.set('end_date', params.end_date)
  params?.branches?.forEach((v) => {
    if (v) query.append('branches', v)
  })
  if (params?.keyword?.trim()) query.set('keyword', params.keyword.trim())
  if (params?.run_id?.trim()) query.set('run_id', params.run_id.trim())
  params?.hardwares?.forEach((v) => {
    if (v) query.append('hardwares', v)
  })
  params?.model_fos?.forEach((v) => {
    if (v) query.append('model_fos', v)
  })
  params?.owners?.forEach((v) => {
    if (v) query.append('owners', v)
  })
  if (params?.is_ci_issue) query.set('is_ci_issue', params.is_ci_issue)
  params?.problem_categories?.forEach((v) => {
    if (v) query.append('problem_categories', v)
  })
  if (params?.page) query.set('page', String(params.page))
  if (params?.page_size) query.set('page_size', String(params.page_size))
  const qs = query.toString()
  const response = await api.get<DailyFailurePageResponse>(
    qs ? `/ci/daily-failures/paginated?${qs}` : '/ci/daily-failures/paginated',
  )
  return response.data
}

/**
 * 获取每日失败 Job 列表（按天分组）
 * 不传日期范围则返回全部数据
 */
export const getDailyFailures = async (
  params?: DailyFailureQueryParams
): Promise<DailyFailureListResponse[]> => {
  const response = await api.get<DailyFailureListResponse[]>('/ci/daily-failures', { params })
  return response.data
}

/**
 * 按当前筛选条件导出全部每日失败追踪记录。
 */
export const exportDailyFailures = async (
  params?: DailyFailureQueryParams
): Promise<Blob> => {
  const response = await api.get<Blob>('/ci/daily-failures/export', {
    params,
    responseType: 'blob',
  })
  return response.data
}

/**
 * 更新失败 Job 的责任人、处理状态和处理信息
 */
export const updateFailureStatus = async (
  jobDbId: number,
  data: DailyFailureUpdateRequest
): Promise<DailyFailureJob> => {
  const response = await api.put<DailyFailureJob>(`/ci/daily-failures/${jobDbId}/status`, data)
  return response.data
}

export const batchUpdateFailureStatus = async (
  ids: number[],
  data: DailyFailureBatchUpdateRequest
): Promise<{ message: string; count: number }> => {
  const response = await api.put<{ message: string; count: number }>(
    `/ci/daily-failures/batch-status?${ids.map(id => `ids=${id}`).join('&')}`,
    data
  )
  return response.data
}

export const getDailyFailureProblemCategories = async (): Promise<DailyFailureProblemCategoriesResponse> => {
  const response = await api.get<DailyFailureProblemCategoriesResponse>('/ci/daily-failures/problem-categories')
  return response.data
}

export const updateDailyFailureProblemCategories = async (
  items: DailyFailureProblemCategoryItem[],
): Promise<DailyFailureProblemCategoriesResponse> => {
  const response = await api.put<DailyFailureProblemCategoriesResponse>(
    '/ci/daily-failures/problem-categories',
    { items },
  )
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
  ids: number[]
): Promise<BatchAnalyzeDailyFailuresResponse> => {
  const response = await api.post<BatchAnalyzeDailyFailuresResponse>(
    `/ci/daily-failures/batch-analyze?${ids.map(id => `ids=${id}`).join('&')}`
  )
  return response.data
}

// ============ Nightly Test Case Management ============

export interface NightlyConfigCaseItem {
  key: string
  workflow: string
  hardware: string
  section: string
  section_label: string
  deployment: string
  name: string
  model_path: string
  models?: string[]
  runner_os: string
  run_on_recipe: boolean
  size: number
  model_fo: string
  pl?: string
}

export interface NightlyConfigCasesResponse {
  repository: string
  branch: string
  config_path: string
  github_url: string
  source: string
  fetched_at?: string
  synced_at?: string | null
  branches: string[]
  coverage_options?: string[]
  page?: number
  page_size?: number
  total: number
  items: NightlyConfigCaseItem[]
}

export const getNightlyConfigCases = async (params?: {
  branch?: string
  coverage?: string
  keyword?: string
  page?: number
  page_size?: number
}): Promise<NightlyConfigCasesResponse> => {
  const response = await api.get<NightlyConfigCasesResponse>('/ci/nightly-config-cases', { params })
  return response.data
}

export const syncNightlyConfigCases = async (params?: {
  branch?: string
}): Promise<NightlyConfigCasesResponse> => {
  const response = await api.post<NightlyConfigCasesResponse>('/ci/nightly-config-cases/sync', undefined, { params })
  return response.data
}

export const updateNightlyConfigCaseModelFo = async (payload: {
  name: string
  model_path?: string
  section?: string
  branch?: string
  model_fo: string
}): Promise<{ name: string; model_fo: string }> => {
  const response = await api.put<{ name: string; model_fo: string }>(
    '/ci/nightly-config-cases/model-fo',
    payload,
  )
  return response.data
}

export const updateNightlyConfigCasePl = async (payload: {
  name: string
  model_path?: string
  section?: string
  branch?: string
  pl: string
}): Promise<{ name: string; pl: string }> => {
  const response = await api.put<{ name: string; pl: string }>(
    '/ci/nightly-config-cases/pl',
    payload,
  )
  return response.data
}

export interface NightlyConfigImportResult {
  total_rows: number
  updated_cases: number
  updated_fo: number
  updated_pl: number
  unchanged: number
  unmatched_count: number
  unmatched_names: string[]
}

export const exportNightlyConfigCases = async (params?: {
  branch?: string
  coverage?: string
  keyword?: string
}): Promise<{ blob: Blob; filename: string; rowCount: number }> => {
  const response = await api.get<Blob>('/ci/nightly-config-cases/export', {
    params,
    responseType: 'blob',
  })
  const disposition = String(response.headers['content-disposition'] || '')
  const match = disposition.match(/filename="?([^";]+)"?/i)
  const fallbackName = `nightly_cases_${(params?.branch || 'all').replace(/[^a-zA-Z0-9._-]+/g, '_')}.xlsx`
  const rowCount = Number(response.headers['x-export-row-count'] || 0)
  return {
    blob: response.data,
    filename: match?.[1] || fallbackName,
    rowCount,
  }
}

export const importNightlyConfigCases = async (
  file: File,
): Promise<NightlyConfigImportResult> => {
  const formData = new FormData()
  formData.append('file', file)
  const response = await api.post<NightlyConfigImportResult>(
    '/ci/nightly-config-cases/import',
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } },
  )
  return response.data
}

export interface NightlyTestCase {
  id: number
  run_on_recipe: boolean
  report_date: string | null
  source_branch: string
  workflow_name: string
  job_name: string
  display_name: string | null
  test_model: string | null
  model_fo: string | null
  owner: string | null
  deployment_type: string | null
  notes: string | null
  enabled: boolean
  created_at: string
  updated_at: string | null
}

export interface NightlyTestCaseCreate {
  run_on_recipe?: boolean
  report_date?: string | null
  source_branch?: string | null
  workflow_name: string
  job_name: string
  display_name?: string | null
  test_model?: string | null
  model_fo?: string | null
  owner?: string | null
  deployment_type?: string | null
  notes?: string | null
  enabled?: boolean
}

export interface NightlyTestCaseUpdate {
  run_on_recipe?: boolean
  report_date?: string | null
  source_branch?: string | null
  workflow_name?: string | null
  job_name?: string | null
  display_name?: string | null
  test_model?: string | null
  model_fo?: string | null
  owner?: string | null
  deployment_type?: string | null
  notes?: string | null
  enabled?: boolean | null
}

export const getNightlyTestCases = async (params?: {
  report_date?: string
  start_date?: string
  end_date?: string
  source_branch?: string
  workflow_name?: string
  enabled?: boolean
}): Promise<NightlyTestCase[]> => {
  const response = await api.get<NightlyTestCase[]>('/ci/nightly-test-cases', { params })
  return response.data
}

export const exportNightlyTestCases = async (params?: {
  report_date?: string
  start_date?: string
  end_date?: string
  source_branch?: string
  workflow_name?: string
  enabled?: boolean
}): Promise<Blob> => {
  const response = await api.get<Blob>('/ci/nightly-test-cases/export', {
    params,
    responseType: 'blob',
  })
  return response.data
}

export const exportNightlyTestCaseRuns = async (params: {
  format: 'json' | 'xlsx'
  scope: 'filtered' | 'all'
  start_date?: string
  end_date?: string
  source_branch?: string
  workflow_names?: string[]
}): Promise<Blob> => {
  const query = new URLSearchParams()
  query.set('format', params.format)
  query.set('scope', params.scope)
  if (params.start_date) query.set('start_date', params.start_date)
  if (params.end_date) query.set('end_date', params.end_date)
  if (params.source_branch) query.set('source_branch', params.source_branch)
  params.workflow_names?.forEach((name) => query.append('workflow_names', name))
  const response = await api.get<Blob>(`/ci/nightly-test-cases/run-export?${query.toString()}`, {
    responseType: 'blob',
  })
  return response.data
}

export const createNightlyTestCase = async (data: NightlyTestCaseCreate): Promise<NightlyTestCase> => {
  const response = await api.post<NightlyTestCase>('/ci/nightly-test-cases', data)
  return response.data
}

export const updateNightlyTestCase = async (id: number, data: NightlyTestCaseUpdate): Promise<NightlyTestCase> => {
  const response = await api.put<NightlyTestCase>(`/ci/nightly-test-cases/${id}`, data)
  return response.data
}

export const deleteNightlyTestCase = async (id: number): Promise<void> => {
  await api.delete(`/ci/nightly-test-cases/${id}`)
}

// ============ ModelFoMaster（模型-FO 映射主库）============

export interface ModelFoMaster {
  id: number
  suite: string
  node_type: string
  test_yaml: string
  model_name: string
  coverage_hardware: string | null
  model_fo: string | null
  enabled: boolean
  created_at: string
  updated_at: string | null
}

export interface ModelFoMasterCreate {
  suite: string
  node_type: string
  test_yaml: string
  model_name: string
  coverage_hardware?: string | null
  model_fo?: string | null
  enabled?: boolean
}

export interface ModelFoMasterUpdate {
  suite?: string | null
  node_type?: string | null
  test_yaml?: string | null
  model_name?: string | null
  coverage_hardware?: string | null
  model_fo?: string | null
  enabled?: boolean | null
}

export interface ModelFoMasterImportRowError {
  row: number
  reason: string
}

export interface ModelFoMasterImportResult {
  imported: number
  skipped: number
  errors: ModelFoMasterImportRowError[]
  total_rows: number
}

export const getModelFoMasters = async (params?: {
  suite?: string
  node_type?: string
  model_name?: string
  test_yaml?: string
  only_enabled?: boolean
  limit?: number
}): Promise<ModelFoMaster[]> => {
  const response = await api.get<ModelFoMaster[]>('/ci/model-fo-mappings', { params })
  return response.data
}

export const createModelFoMaster = async (data: ModelFoMasterCreate): Promise<ModelFoMaster> => {
  const response = await api.post<ModelFoMaster>('/ci/model-fo-mappings', data)
  return response.data
}

export const updateModelFoMaster = async (id: number, data: ModelFoMasterUpdate): Promise<ModelFoMaster> => {
  const response = await api.put<ModelFoMaster>(`/ci/model-fo-mappings/${id}`, data)
  return response.data
}

export const deleteModelFoMaster = async (id: number): Promise<void> => {
  await api.delete(`/ci/model-fo-mappings/${id}`)
}

export const importModelFoMasters = async (file: File): Promise<ModelFoMasterImportResult> => {
  const form = new FormData()
  form.append('file', file)
  const response = await api.post<ModelFoMasterImportResult>('/ci/model-fo-mappings/import', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return response.data
}

export const downloadModelFoMasterTemplate = async (): Promise<Blob> => {
  const response = await api.get<Blob>('/ci/model-fo-mappings/import-template', {
    responseType: 'blob',
  })
  return response.data
}

export const getModelFoMasterSuites = async (): Promise<string[]> => {
  const response = await api.get<string[]>('/ci/model-fo-mappings/distinct-suites')
  return response.data
}

// ============ Nightly Gantt ============

export interface NightlyGanttItem {
  phase: string
  name: string
  raw_name: string
  created_bj: string
  start_bj: string
  end_bj: string
  created_ms: number
  start_ms: number
  end_ms: number
  queued_ms: number
  duration: string
  duration_seconds: number
  status: 'ok' | 'err' | 'cancelled'
  conclusion: string | null
  job_id: number | null
  job_url: string | null
}

export interface NightlyGanttKpi {
  total: number
  ok: number
  err: number
  cancelled: number
  ok_rate: number
  err_rate: number
  cancel_rate: number
  span_ms: number
  phase_counts: Record<string, number>
}

export interface NightlyGanttRunMeta {
  status: string | null
  conclusion: string | null
  started_at: string | null
  completed_at: string | null
  duration_seconds: number | null
  html_url: string | null
}

export interface NightlyGanttResponse {
  run_number: number
  run_id: number
  hardware: string
  workflow_file: string
  workflow_display: string
  run_meta: NightlyGanttRunMeta
  kpi: NightlyGanttKpi
  rows: NightlyGanttItem[]
  phases: Record<string, NightlyGanttItem[]>
}

export const getNightlyGantt = async (
  runNumber: number,
  hardware: string = 'a3',
): Promise<NightlyGanttResponse> => {
  const response = await api.get<NightlyGanttResponse>(
    `/ci/nightly-gantt/${runNumber}`,
    { params: { hardware } },
  )
  return response.data
}

// ============ CI 每日综合报错报告（失败详情为核心，支持 PDF / Excel 导出）===========

export interface ComprehensiveReportWindow {
  start_beijing: string
  end_beijing: string
  start_date: string
  end_date: string
  all_time?: boolean
  hardware: string | null
  branch: string | null
  generated_at: string
}

export interface ComprehensiveReportFoItem {
  fo: string
  total: number
  ci_issue: number
  non_ci: number
  unset: number
}

export interface ComprehensiveReportDimensionBreakdown {
  name: string
  total: number
  ci_issue: number
  non_ci: number
  unset: number
}

export interface ComprehensiveReportCaseRank {
  name: string
  count: number
  category: string
  hardware: string
  model_fo: string
}

export interface ComprehensiveReportCandidatePr {
  url: string
  pr_number: number | null
  title: string
  confidence: string
}

export interface ComprehensiveReportCulpritPr {
  url: string
  pr_number: number | null
  title: string
  confidence: string
  confirmed: boolean
  count: number
  cases: string[]
}

export interface ComprehensiveReportEvaluationSummary {
  total_records: number
  counted: number
  accurate: number
  inaccurate: number
  unlocated: number
  pending: number
  accuracy_rate: number | null
  classification_rated: number
  classification_accuracy: number | null
  localization_rated: number
  localization_accuracy: number | null
}

export interface ComprehensiveReportSummary {
  total_runs: number
  passed_runs: number
  failed_runs: number
  running_runs?: number
  skipped_runs: number
  other_runs: number
  success_rate: number
  workflow_by_category?: Record<string, number>
  total_failed: number
  failure_by_category: Record<string, number>
  failure_by_branch: Record<string, number>
  failure_by_hardware: Record<string, number>
  failure_by_model: Record<string, number>
  failure_by_fo?: Record<string, number>
  fo_breakdown?: ComprehensiveReportFoItem[]
  hardware_breakdown?: ComprehensiveReportDimensionBreakdown[]
  branch_breakdown?: ComprehensiveReportDimensionBreakdown[]
  case_ranking?: ComprehensiveReportCaseRank[]
  ci_issue_distribution?: Record<string, number>
  top_culprit_prs?: ComprehensiveReportCulpritPr[]
  processing_distribution: Record<string, number>
  analysis_distribution: Record<string, number>
  unprocessed_failures: number
  processing_failures?: number
  closed_failures?: number
  cancelled_failures?: number
  closure_rate?: number
  ai_analyzed_count?: number
  ai_coverage_rate?: number
  top_failure_category: string | null
  top_failure_category_count: number
  evaluation_summary?: ComprehensiveReportEvaluationSummary | null
  avg_duration_seconds: number | null
  p90_duration_seconds: number | null
  max_duration_seconds: number | null
  case_total: number
  case_executed?: number
  case_pass_rate: number
}

export interface ComprehensiveReportFailure {
  id: number | null
  report_date: string
  report_datetime: string
  raw_log_lines?: string[] | null
  analysis_status?: string | null
  analysis_id?: number | null
  analysis_phase?: string | null
  failed_step?: string | null
  failed_steps?: string[] | null
  conclusion_zh?: string
  source_branch: string
  workflow_name: string
  job_name: string
  case_name?: string
  run_id: number
  job_id: number | null
  /** 若该行已按最新重跑结果更新，记录被替代的旧 run_id */
  rerun_of_run_id?: number | null
  /** 若该用例在后续其他轮次中已通过，记录恢复的 run_id */
  recovered_by_run_id?: number | null
  display_name: string | null
  test_model: string | null
  model_name?: string | null
  test_yaml?: string | null
  model_fo: string | null
  deployment_type: string | null
  hardware: string
  owner: string | null
  conclusion: string | null
  started_at: string
  completed_at: string
  duration_seconds: number | null
  duration_text: string
  problem_category: string | null
  secondary_categories?: string[]
  is_ci_issue?: 'yes' | 'no' | null
  ci_issue_reason?: string | null
  reached_test_step?: boolean | null
  headline?: string | null
  pr_verdict?: string | null
  culprit_pr_url?: string | null
  candidate_prs?: ComprehensiveReportCandidatePr[]
  error_line: string | null
  problem_line: string
  root_cause_summary: string | null
  improvement_measures: string | null
  related_pr: string | null
  processing_status: string
  notes: string | null
  github_url: string | null
  error_brief?: string | null
  /** 树形子行（antd Tree Table children） */
  children?: ComprehensiveReportFailure[]
}

export interface ComprehensiveReportRun {
  run_id: number
  run_number?: number
  workflow_name: string
  display_title?: string
  category?: string
  branch: string
  hardware: string
  event: string
  status?: string
  conclusion: string | null
  result: string
  started_at: string
  completed_at: string
  duration_seconds: number | null
  duration_text: string
  github_url: string | null
}

export interface ComprehensiveReportTrend {
  date: string
  label: string
  total: number
  passed: number
  failed: number
  success_rate: number
  case_pass_rate?: number
  failure_total?: number
  failure_ci_issue?: number
  failure_non_ci?: number
  failure_unset?: number
  category_counts?: Record<string, number>
  non_ci_category_counts?: Record<string, number>
}

export interface ComprehensiveReport {
  all_green: boolean
  window: ComprehensiveReportWindow
  summary: ComprehensiveReportSummary
  runs: ComprehensiveReportRun[]
  failures: ComprehensiveReportFailure[]
  slowest_failed_jobs: ComprehensiveReportFailure[]
  case_stats: {
    total: number
    executed?: number
    passed: number
    failed: number
    skipped: number
    running?: number
    tracked_runs?: number
    pass_rate: number
  }
  trends: ComprehensiveReportTrend[]
  filter_options?: {
    hardwares: string[]
    branches: string[]
  }
  charts?: Record<string, string>
  /** collect-raw-logs 端点返回的抓取统计（targets/collected/skipped_no_token）。 */
  _raw_log_stats?: { targets: number; collected: number; skipped_no_token?: boolean }
}

export function buildComprehensiveReportQueryString(params?: {
  start?: string | null
  end?: string | null
  allTime?: boolean
  hardware?: string | null
  branch?: string | null
  collectRawLogs?: boolean
}): string {
  const query = new URLSearchParams()
  if (params?.allTime) {
    query.set('all_time', 'true')
  } else {
    if (params?.start) query.set('start', params.start)
    if (params?.end) query.set('end', params.end)
  }
  if (params?.hardware && params.hardware !== 'all') query.set('hardware', params.hardware)
  if (params?.branch && params.branch !== 'all') query.set('branch', params.branch)
  if (params?.collectRawLogs) query.set('collect_raw_logs', 'true')
  const qs = query.toString()
  return qs ? `?${qs}` : ''
}

export const getComprehensiveReport = async (params?: {
  start?: string | null
  end?: string | null
  allTime?: boolean
  hardware?: string | null
  branch?: string | null
  collectRawLogs?: boolean
}): Promise<ComprehensiveReport> => {
  const response = await api.get<ComprehensiveReport>(
    `/ci/reports/comprehensive${buildComprehensiveReportQueryString(params)}`,
    { timeout: params?.collectRawLogs ? 300000 : 90000 },
  )
  return response.data
}

/** 自动抓取 GitHub 原始日志并解析报错线索，返回增强后的完整报告。 */
export const collectComprehensiveRawLogs = async (params?: {
  start?: string | null
  end?: string | null
  allTime?: boolean
  hardware?: string | null
  branch?: string | null
}): Promise<ComprehensiveReport> => {
  const response = await api.post<ComprehensiveReport>(
    `/ci/reports/comprehensive/collect-raw-logs${buildComprehensiveReportQueryString(params)}`,
    undefined,
    { timeout: 180000 },
  )
  return response.data
}

export interface AutoAnalyzeResult {
  triggered: number
  skipped: number
  total_failures: number
  errors: string[]
  triggered_jobs?: number[]
}

/** 对「结论=失败 且尚无 AI 分析」的失败用例自动入队 AI 分析（异步执行）。 */
export const autoAnalyzeComprehensiveReport = async (params?: {
  start?: string | null
  end?: string | null
  allTime?: boolean
  hardware?: string | null
  branch?: string | null
}): Promise<AutoAnalyzeResult> => {
  const response = await api.post<AutoAnalyzeResult>(
    `/ci/reports/comprehensive/auto-analyze${buildComprehensiveReportQueryString(params)}`,
    undefined,
    { timeout: 120000 },
  )
  return response.data
}

// PDF/Excel 导出：Blob + 从 Content-Disposition 解析文件名
export const downloadComprehensiveReport = async (format: 'pdf' | 'excel', params?: {
  start?: string | null
  end?: string | null
  allTime?: boolean
  hardware?: string | null
  branch?: string | null
  collectRawLogs?: boolean
}): Promise<void> => {
  const qs = buildComprehensiveReportQueryString(params)
  const ext = format === 'pdf' ? 'pdf' : 'xlsx'
  const response = await api.get<Blob>(`/ci/reports/comprehensive/export.${ext}${qs}`, {
    responseType: 'blob',
    timeout: 300000,
  })
  const blob = response.data
  const disposition: string = response.headers?.['content-disposition'] ?? ''
  const match = disposition.match(/filename="?([^";]+)"?/i)
  const filename = match?.[1] || `ci_daily_report.${ext}`
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
