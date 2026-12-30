import { isAxiosError } from 'axios'
import { getListBoard, getListMetrics, getListOverview, listFilters } from './prPipelineLegacy'
import api, { longTimeoutApiClient } from './api'

export interface PullRequestResponse {
  id: number
  pr_number: number
  owner: string
  repo: string
  title: string
  author: string
  author_avatar_url: string | null
  html_url: string | null
  state: string
  is_draft: boolean
  labels: string[]
  head_branch: string | null
  head_sha: string | null
  base_branch: string | null
  additions: number
  deletions: number
  changed_files: number
  pipeline_stage: string | null
  review_status: string | null
  reviewers: { login: string; avatar_url: string; state: string }[]
  ci_status: string | null
  ci_workflow_run_id: number | null
  first_review_at: string | null
  first_approved_at: string | null
  ci_started_at: string | null
  ci_completed_at: string | null
  merged_at: string | null
  closed_at: string | null
  created_at: string
  updated_at: string | null
  data: unknown
  planned_npu: number
  allocated_npu: number
  npu_demand: number
  pending_npu_jobs: number
  time_to_first_review_hours: number | null
  time_to_merge_hours: number | null
  time_to_ci_hours: number | null
  ci_duration_hours: number | null
  time_to_approval_hours: number | null
}

export interface PRPipelineOverview {
  open_count: number
  merged_count: number
  closed_count: number
  draft_count: number
  backlog_index: number
  backlog_level: string
  merge_rate: number
  avg_time_to_first_review_hours: number | null
  avg_time_to_merge_hours: number | null
  pipeline_stage_distribution: {
    submitted: number
    reviewing: number
    approved: number
    ci_running: number
    ci_passed: number
    ci_failed: number
    merging: number
    merged: number
    closed: number
  }
  recent_opened_count: number
  recent_merged_count: number
  last_sync_at: string | null
}

export interface PRPipelinePercentileMetric {
  p50: number | null
  p90: number | null
  avg: number | null
  count: number
}

export interface PRPipelineMetrics {
  first_response_hours: PRPipelinePercentileMetric
  review_to_approval_hours: PRPipelinePercentileMetric
  ci_duration_hours: PRPipelinePercentileMetric
  merge_hours: PRPipelinePercentileMetric
  total_cycle_hours: PRPipelinePercentileMetric
  merge_rate: number
  backlog_index: number
  survival_distribution: {
    day: number
    hours_threshold: number
    cumulative_percent: number
    count: number
  }[]
  slowest_prs: {
    pr_number: number
    title: string
    author: string
    author_avatar_url: string | null
    html_url: string | null
    hours: number
  }[]
}

export interface PRPipelineContributor {
  username: string
  avatar_url: string | null
  emails: string[]
  primary_email: string | null
  avatar_base64: string | null
  type: string
  company: string | null
  pr_count: number
  review_count: number
  lines_added: number
  lines_removed: number
  avg_first_response_hours: number | null
  merged_count: number
}

export interface PRPipelineContributorsResponse {
  total: number
  items: PRPipelineContributor[]
}

export interface PRPipelineKanban {
  submitted: PullRequestResponse[]
  reviewing: PullRequestResponse[]
  approved: PullRequestResponse[]
  ci_running: PullRequestResponse[]
  ci_passed: PullRequestResponse[]
  ci_failed: PullRequestResponse[]
  merging: PullRequestResponse[]
  merged: PullRequestResponse[]
  closed: PullRequestResponse[]
}

export interface PRPipelineListResponse {
  total: number
  items: PullRequestResponse[]
  page: number
  page_size: number
}

export interface PRPipelineTrendPoint {
  date: string
  opened: number
  merged: number
  closed: number
  open_total: number
}

export interface PRPipelineTrendsResponse {
  trends: PRPipelineTrendPoint[]
  period_days: number
}

export type PRScope = {
  base_branch?: string[]
  legacy?: true
} & (
  | { start_date: string; end_date: string; all_time?: never }
  | { all_time: true; start_date?: never; end_date?: never }
)

export type PRListParams = {
  scope?: PRScope
  date_from?: string
  state?: string
  pipeline_stage?: string
  author?: string
  review_status?: string
  ci_status?: string
  is_draft?: boolean
  label?: string
  search?: string
  sort_by?: string
  sort_order?: string
  page?: number
  page_size?: number
}

async function readPipeline<T>(path: string, params: object, signal: AbortSignal): Promise<T> {
  // FastAPI accepts repeated base_branch keys. Keep slashes and commas in branch names intact.
  const timeout = AbortSignal.timeout(15_000)
  const response = await api.get<T>(`/pr-pipeline/${path}`, {
    params,
    paramsSerializer: { indexes: null },
    signal: AbortSignal.any([signal, timeout]),
  })
  return response.data
}

export async function getBranches(signal: AbortSignal) {
  try {
    const branches = await readPipeline<string[]>('branches', {}, signal)
    return { branches, legacy: false }
  } catch (error) {
    // Older servers route /branches to /{pr_number}. Never downgrade on an auth or network error.
    if (!isAxiosError(error) || ![404, 422].includes(error.response?.status ?? 0)) throw error
    const recent = await readPipeline<PRPipelineListResponse>('list', { page_size: 20 }, signal)
    const branches = recent.items.flatMap(pr => pr.base_branch ? [pr.base_branch] : [])
    return { branches, legacy: true }
  }
}

const readList = (params: object, signal: AbortSignal) =>
  readPipeline<PRPipelineListResponse>('list', params, signal)

export const getOverview = async (scope: PRScope, signal: AbortSignal) =>
  scope.legacy && (!scope.all_time || scope.base_branch?.length)
    ? getListOverview(readList, scope, signal)
    : readPipeline<PRPipelineOverview>('overview', scope.legacy ? {} : scope, signal)

export const getKanban = async (
  signal: AbortSignal,
  state: string,
  includeDraft: boolean,
  limitPerStage: number,
) => {
  const board = await readPipeline<PRPipelineKanban>('kanban', {
    state, include_draft: includeDraft, limit_per_stage: limitPerStage,
  }, signal)
  // Older APIs could return an empty board for "all" or for non-drafts.
  if ((includeDraft && state !== 'all') || Object.values(board).some(items => items.length)) return board
  return getListBoard(readList, signal, state, includeDraft, limitPerStage)
}

export const getList = ({ scope, ...params }: PRListParams, signal: AbortSignal) => {
  const selection = scope?.legacy ? listFilters(scope) : scope
  return readList({ ...params, ...selection }, signal)
}

export const getMetrics = async (scope: PRScope, signal: AbortSignal) =>
  scope.legacy
    ? getListMetrics(readList, child => readPipeline<PRPipelineMetrics>('metrics', { days: 365 }, child), scope, signal)
    : readPipeline<PRPipelineMetrics>('metrics', scope, signal)

export const getContributors = (
  days: number,
  signal: AbortSignal,
  type: string,
  skip: number,
  limit: number,
  company?: string,
  sortBy?: string,
) => readPipeline<PRPipelineContributorsResponse>('contributors', {
  days, type, skip, limit, company, sort_by: sortBy,
}, signal)

export const getTrends = (scope: PRScope, signal: AbortSignal) =>
  readPipeline<PRPipelineTrendsResponse>('trends', scope, signal)

export const historicalSyncPRPipeline = async (
  phases?: string[],
  monthsBack?: number
): Promise<{ message: string }> => {
  const response = await longTimeoutApiClient.post<{ message: string }>('/pr-pipeline/historical-sync', {
    phases,
    months_back: monthsBack,
  })
  return response.data
}

export const getPRDetail = async (prNumber: number): Promise<PullRequestResponse> => {
  const response = await api.get<PullRequestResponse>(`/pr-pipeline/${prNumber}`)
  return response.data
}

export interface PRDiagnosisResult {
  pr_number: number
  report: string
  model: string
  provider: string
  duration_seconds: number
  tokens: number
  history_id?: number
}

export async function diagnosePR(prNumber: number): Promise<PRDiagnosisResult> {
  const { data } = await longTimeoutApiClient.post(`/pr-pipeline/${prNumber}/diagnose`)
  return data
}
