import api from './api'

export interface MonitorTarget {
  id: number
  release_workflow_id: number
  repo_owner: string
  repo_name: string
  workflow_name: string
  workflow_path: string
  workflow_type: string
  enabled: boolean
  target_kind: 'build' | 'smoke'
  parent_target_id: number | null
  image_target: string | null
  required_for_archive: boolean
  schedule_cron: string | null
  timezone: string
  grace_minutes: number
  lookback_days: number
  notify_emails: string[]
  notify_on_failure: boolean
  notify_on_missing: boolean
  notify_on_stuck: boolean
  notify_window_enabled: boolean
  notify_window_start: string
  notify_window_end: string
  stuck_threshold_minutes: number
  cooldown_minutes: number
  auto_retry_enabled: boolean
  auto_retry_max_attempts: number
  auto_retry_delay_minutes: number
  last_checked_at: string | null
  last_check_success_at: string | null
  last_check_error: string | null
  open_alert_count: number
  latest_run: {
    github_run_id: number
    status: string | null
    event: string | null
    branch: string | null
    created_at: string | null
    wall_duration: number | null
    url: string | null
  } | null
}

export interface MonitorCandidate {
  id: number
  repo_owner: string
  repo_name: string
  workflow_id: number
  workflow_name: string
  workflow_path: string
  workflow_type: string
  enabled: boolean
  already_monitored: boolean
}

export interface MonitorAlert {
  id: number
  target_id: number
  release_workflow_id: number
  repo_owner: string
  repo_name: string
  workflow_name: string
  github_run_id: number | null
  alert_type: 'failure' | 'missing' | 'stuck'
  severity: string
  status: 'open' | 'acknowledged' | 'resolved'
  title: string
  message: string | null
  run_url: string | null
  branch: string | null
  event: string | null
  first_detected_at: string | null
  last_detected_at: string | null
  resolved_at: string | null
  resolved_by: string | null
  notified_at: string | null
  last_notified_at: string | null
  notification_success: boolean | null
  notification_error: string | null
  details: Record<string, unknown> | null
}

export interface AlertFailedStep {
  name: string
  number: number | null
  status: string
  duration: number
}

export interface AlertFailedJob {
  name: string
  target: string | null
  os: string | null
  phase: string | null
  architecture: string | null
  status: string | null
  url: string | null
  failed_steps: AlertFailedStep[]
}

export interface AlertDetail extends MonitorAlert {
  job_summary: Record<string, number>
  failed_jobs: AlertFailedJob[]
  run: {
    github_run_id: number
    status: string | null
    event: string | null
    branch: string | null
    commit_sha: string | null
    created_at: string | null
    completed_at: string | null
    wall_duration: number | null
    num_jobs: number
    url: string | null
  } | null
}

export interface MonitorOverview {
  days_back: number
  targets_total: number
  targets_enabled: number
  runs_total: number
  failed_runs: number
  alerts_total: number
  open_alerts: number
  unresolved_alerts: number
  by_type: Record<string, number>
  by_status: Record<string, number>
  monitor_health: {
    last_checked_at: string | null
    last_success_at: string | null
    targets_with_error: number
  }
  target_health: MonitorTarget[]
  recent_alerts: MonitorAlert[]
}

export interface TargetPayload {
  release_workflow_id: number
  enabled?: boolean
  target_kind?: 'build' | 'smoke'
  parent_target_id?: number | null
  image_target?: string | null
  required_for_archive?: boolean
  schedule_cron?: string | null
  timezone?: string
  grace_minutes?: number
  lookback_days?: number
  notify_emails?: string[]
  notify_on_failure?: boolean
  notify_on_missing?: boolean
  notify_on_stuck?: boolean
  notify_window_enabled?: boolean
  notify_window_start?: string
  notify_window_end?: string
  stuck_threshold_minutes?: number
  cooldown_minutes?: number
  auto_retry_enabled?: boolean
  auto_retry_max_attempts?: number
  auto_retry_delay_minutes?: number
}

export interface TargetRun {
  id: number
  github_run_id: number
  run_attempt: number
  is_rerun: boolean
  status: string | null
  event: string | null
  branch: string | null
  commit_sha: string | null
  created_at: string | null
  completed_at: string | null
  wall_duration: number | null
  num_jobs: number
  job_summary?: Record<string, number>
  url: string | null
  analysis?: RunAnalysis | null
  is_presmoke?: boolean
  publication_status?: string
  retry_events?: RetryEvent[]
}

export interface RetryEvent {
  id: number
  from_attempt: number
  to_attempt: number | null
  trigger_type: 'auto' | 'manual' | 'external' | string
  status: string
  requested_by: string | null
  error: string | null
  created_at: string | null
  updated_at: string | null
}

export interface RunAttempt {
  attempt: number
  status: string | null
  conclusion: string | null
  created_at: string | null
  started_at: string | null
  completed_at: string | null
  url: string | null
  is_current: boolean
  analysis?: RunAnalysis | null
  trigger_type?: string | null
  retry_status?: string | null
  requested_by?: string | null
  retry_error?: string | null
}

export interface RunAttempts {
  github_run_id: number
  current_attempt: number
  is_rerun: boolean
  items: RunAttempt[]
}

export interface RunAnalysisResult {
  headline: string
  root_cause: string
  category: string
  failed_job: string
  failed_step: string
  error_signal: string
  evidence: string[]
  suggestions: string[]
  confidence: 'high' | 'medium' | 'low' | string
  structured?: boolean
}

export interface RunAnalysis {
  id: number
  target_id: number
  github_run_id: number
  run_attempt: number
  status: 'pending' | 'analyzing' | 'completed' | 'failed'
  result: RunAnalysisResult | null
  error: string | null
  provider: string | null
  model: string | null
  triggered_by: string | null
  created_at: string | null
  updated_at: string | null
}

export interface GithubStatus {
  ok: boolean
  mode: 'authenticated' | 'anonymous' | 'none' | 'token_invalid'
  remaining?: number | null
  message: string
}

export interface MonitorPublicationImage {
  chip: string
  os: string
  layer: string
  repositories: string[]
  tag: string
  digest: string
  commits: Record<string, string | null>
  stable_tag?: string | null
  stable_refs?: string[]
  sources?: ImageSource[]
  presmoke_published?: boolean
}

export interface ImageSource {
  key: string
  label: string
  visibility: 'public' | 'internal'
  address: string
  pull_command: string
  tag: string
}

export interface RunPublication {
  status: 'pending' | 'published' | 'unavailable' | 'skipped' | string
  is_presmoke?: boolean
  source_branch: string | null
  report_url: string | null
  images: MonitorPublicationImage[]
  error: string | null
  run_attempt: number
  fetched_at: string | null
}

export interface LineageSmokeRun {
  target_id: number
  release_workflow_id: number
  workflow_name: string
  image_target: string | null
  required: boolean
  status: string | null
  success: boolean
  image_bound?: boolean
  matched?: boolean
  image_tag?: string | null
  image_unique_tag?: string | null
  image_ref?: string | null
  image_refs?: string[]
  image_digest?: string | null
  image_chip?: string | null
  image_os?: string | null
  image_layer?: string | null
  github_run_id: number | null
  run_attempt: number | null
  created_at: string | null
  url: string | null
}

export interface LineageBatch {
  archive_date: string
  branch: string
  build_run: {
    github_run_id: number
    run_attempt: number
    status: string | null
    display_title: string | null
    commit_sha: string | null
    created_at: string | null
    completed_at: string | null
    url: string | null
  }
  publication: RunPublication | null
  smoke_runs: LineageSmokeRun[]
  all_green: boolean
  archived: boolean
  archive_id: number | null
  failure_summary?: BuildFailureSummary | null
  analysis?: RunAnalysis | null
}

export interface BuildFailureJob {
  name: string
  target?: string | null
  os?: string | null
  phase?: string | null
  architecture?: string | null
  status: string | null
  url: string | null
  failed_steps: Array<{
    name: string
    number?: number | null
    status?: string | null
    duration?: number | null
  }>
}

export interface BuildFailureSummary {
  status: string | null
  message: string
  failed_jobs: BuildFailureJob[]
  job_summary: Record<string, number>
}

export interface LineageGroup {
  build_target_id: number
  release_workflow_id: number
  repo_owner: string
  repo_name: string
  workflow_name: string
  workflow_path: string
  children: Array<{
    target_id: number
    workflow_name: string
    image_target: string | null
    required: boolean
  }>
  batches: LineageBatch[]
}

export interface ArchiveRecord {
  id: number
  archive_date: string | null
  branch: string
  build_target_id: number
  repo_owner: string
  repo_name: string
  build_workflow_name: string
  build_release_workflow_id: number
  build_run_id: number
  build_run_attempt: number
  build_commit_sha: string | null
  build_run_url: string | null
  image_tag: string | null
  report_url: string | null
  images: MonitorPublicationImage[]
  smoke_summary: LineageSmokeRun[]
  archived_at: string | null
}

export interface ImageBuildHistoryItem {
  group: LineageGroup
  batch: LineageBatch
}

export const getGithubStatus = async (): Promise<GithubStatus> => {
  const { data } = await api.get<GithubStatus>('/image-build-monitor/github-status')
  return data
}

export const getOverview = async (daysBack = 7): Promise<MonitorOverview> => {
  const { data } = await api.get<MonitorOverview>('/image-build-monitor/overview', {
    params: { days_back: daysBack },
  })
  return data
}

export const listTargets = async (): Promise<MonitorTarget[]> => {
  const { data } = await api.get<{ items: MonitorTarget[] }>('/image-build-monitor/targets')
  return data.items
}

export const listCandidates = async (): Promise<MonitorCandidate[]> => {
  const { data } = await api.get<{ items: MonitorCandidate[] }>('/image-build-monitor/candidates')
  return data.items
}

export const createTarget = async (payload: TargetPayload): Promise<{ id: number }> => {
  const { data } = await api.post('/image-build-monitor/targets', payload)
  return data
}

export const updateTarget = async (id: number, payload: TargetPayload): Promise<void> => {
  await api.put(`/image-build-monitor/targets/${id}`, payload)
}

export const deleteTarget = async (id: number): Promise<void> => {
  await api.delete(`/image-build-monitor/targets/${id}`)
}

export interface TargetRunsPage {
  items: TargetRun[]
  total: number
  page: number
  page_size: number
  branches: string[]
}

export interface TargetRunsQuery {
  branch?: string
  page?: number
  page_size?: number
}

export const getTargetRuns = async (
  id: number,
  params: TargetRunsQuery = {},
): Promise<TargetRunsPage> => {
  const { data } = await api.get<TargetRunsPage>(`/image-build-monitor/targets/${id}/runs`, {
    params: { page: params.page ?? 1, page_size: params.page_size ?? 20, branch: params.branch },
  })
  return data
}

export const getRunAttempts = async (
  id: number,
  githubRunId: number,
): Promise<RunAttempts> => {
  const { data } = await api.get<RunAttempts>(
    `/image-build-monitor/targets/${id}/runs/${githubRunId}/attempts`,
  )
  return data
}

export const getRunAnalysis = async (
  targetId: number,
  githubRunId: number,
  runAttempt: number,
): Promise<RunAnalysis | null> => {
  const { data } = await api.get<{ analysis: RunAnalysis | null }>(
    `/image-build-monitor/targets/${targetId}/runs/${githubRunId}/attempts/${runAttempt}/analysis`,
  )
  return data.analysis ?? null
}

export const startRunAnalysis = async (
  targetId: number,
  githubRunId: number,
  runAttempt: number,
  force = false,
): Promise<RunAnalysis> => {
  const { data } = await api.post<{ analysis: RunAnalysis }>(
    `/image-build-monitor/targets/${targetId}/runs/${githubRunId}/attempts/${runAttempt}/analysis`,
    undefined,
    { params: { force } },
  )
  return data.analysis
}

export const refreshTargetRuns = async (
  id: number,
  params: TargetRunsQuery = {},
): Promise<TargetRunsPage & { synced_runs: number }> => {
  const { data } = await api.post(`/image-build-monitor/targets/${id}/refresh`, undefined, {
    params: { page: params.page ?? 1, page_size: params.page_size ?? 20, branch: params.branch },
  })
  return data
}

export const getRunPublication = async (
  targetId: number,
  githubRunId: number,
  force = false,
): Promise<RunPublication | null> => {
  const { data } = await api.get<{ publication: RunPublication | null }>(
    `/image-build-monitor/targets/${targetId}/runs/${githubRunId}/publication`,
    { params: { force } },
  )
  return data.publication
}

export const getLineage = async (daysBack = 14): Promise<{ items: LineageGroup[] }> => {
  const { data } = await api.get<{ items: LineageGroup[] }>('/image-build-monitor/lineage', {
    params: { days_back: daysBack },
  })
  return data
}

export const listArchives = async (params?: {
  page?: number
  page_size?: number
}): Promise<{ total: number; page: number; page_size: number; items: ArchiveRecord[] }> => {
  const { data } = await api.get('/image-build-monitor/archives', { params })
  return data
}

export const getImageBuildHistory = async (params?: {
  page?: number
  page_size?: number
  days_back?: number
  archive_date?: string
  branch?: string
  search?: string
}): Promise<{
  total: number
  page: number
  page_size: number
  items: ImageBuildHistoryItem[]
  branches?: string[]
  dates?: string[]
}> => {
  const { data } = await api.get('/image-build-monitor/history', { params })
  return data
}

export const previewTestEmail = async (payload: {
  target_id?: number
}): Promise<{ subject: string; html: string; window: string }> => {
  const { data } = await api.post('/image-build-monitor/test-email/preview', payload)
  return data
}

export const listAlerts = async (params?: {
  status?: string
  alert_type?: string
  release_workflow_id?: number
  start_time?: string
  end_time?: string
  page?: number
  page_size?: number
}): Promise<{ total: number; page: number; page_size: number; items: MonitorAlert[] }> => {
  const { data } = await api.get('/image-build-monitor/alerts', { params })
  return data
}

export const getAlertDetail = async (id: number): Promise<AlertDetail> => {
  const { data } = await api.get<AlertDetail>(`/image-build-monitor/alerts/${id}/detail`)
  return data
}

export const ackAlert = async (id: number): Promise<void> => {
  await api.post(`/image-build-monitor/alerts/${id}/ack`)
}

export const resolveAlert = async (id: number): Promise<void> => {
  await api.post(`/image-build-monitor/alerts/${id}/resolve`)
}

export const renotifyAlert = async (id: number): Promise<void> => {
  await api.post(`/image-build-monitor/alerts/${id}/renotify`)
}

export const runCheck = async (): Promise<{
  created: number
  notified: number
  resolved: number
  targets: number
  synced_runs?: number
  archives_created?: number
  errors?: string[]
}> => {
  const { data } = await api.post('/image-build-monitor/check')
  return data
}

export const sendTestEmail = async (payload: {
  recipients: string[]
  target_id?: number
}): Promise<{
  success: boolean
  recipients: string[]
  error: string | null
  subject: string
}> => {
  const { data } = await api.post('/image-build-monitor/test-email', payload)
  return data
}
