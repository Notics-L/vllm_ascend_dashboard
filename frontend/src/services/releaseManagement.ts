import api from './api'

// ============ Types ============

export interface Workflow {
  id: number
  repo_owner: string
  repo_name: string
  workflow_id: number
  workflow_name: string
  workflow_path: string
  workflow_type: string
  enabled: boolean
  last_sync_at: string | null
  created_at: string | null
}

export interface BuildRun {
  id: number
  workflow_id: number
  github_run_id: number
  status: string
  event: string
  branch: string
  commit_sha: string
  created_at: string
  started_at: string
  completed_at: string
  wait_duration: number
  exec_duration: number
  wall_duration: number
  duration_inconsistent?: boolean
  num_jobs: number
  conclusion_summary: Record<string, number>
}

export interface BuildGroup {
  id: number
  run_id: number
  group_name: string
  target: string
  os_name: string
  phase: string
  status: string
  total_duration: number
  runner_name: string
  architecture: string
  sub_job_name: string
  steps: StepData[]
}

export interface StepData {
  name: string
  number: number
  status: string
  duration: number
}

export interface OverviewStats {
  total: number
  successful: number
  failed: number
  cancelled: number
  success_rate: number
  avg_exec: number
  min_exec: number
  max_exec: number
  cv_exec: number
  avg_wait: number
  max_wait: number
  avg_wall: number
  max_wall: number
  abnormal_count: number
  long_wait_count: number
}

export interface OverviewData {
  stats: OverviewStats
  timeline: TimelinePoint[]
  phase_data: PhaseData[]
  target_data: TargetData[]
  arch_data: ArchData[]
  step_data: StepSummary[]
  run_breakdown: RunBreakdown[]
}

export interface TimelinePoint {
  date: string
  date_full: string
  created: string
  run_id: number
  status: string
  wait: number
  exec: number
  wall: number
  jobs: number
  duration_inconsistent?: boolean
}

export interface PhaseData {
  name: string
  count: number
  avg: number
  total: number
  max: number
}

export interface TargetData {
  name: string
  count: number
  avg: number
  min: number
  max: number
  total: number
}

export interface ArchData {
  name: string
  count: number
  avg: number
  total: number
}

export interface StepSummary {
  name: string
  count: number
  avg: number
  total: number
  max: number
}

export interface RunBreakdown {
  run_id: number
  date: string
  status: string
  wait: number
  exec: number
  wall: number
  jobs: number
  duration_inconsistent?: boolean
}

export interface ConfigCheckResult {
  github_configured: boolean
  github_owner: string
  github_repo: string
  llm_configured: boolean
  llm_providers: LLMProvider[]
}

export interface LLMProvider {
  id: number
  provider: string
  display_name: string
  is_active: boolean
  default_model: string
}

export interface ThirdPartyComponent {
  component_name: string
  component_category: string
  versions: { version: string; usage_count: number }[]
  latest_version: string
  latest_used_at?: string | null
  baseline_status?: 'compliant' | 'violation' | 'no_baseline'
}

export interface PreflightMetrics {
  workflow_id: number
  window_days: number
  total_preflights: number
  matched_runs: number
  evaluated: number
  true_positive: number
  false_positive: number
  false_negative: number
  true_negative: number
  precision: number | null
  recall: number | null
  accuracy: number | null
  daily: Array<{
    date: string
    evaluated: number
    true_positive: number
    false_positive: number
    false_negative: number
    true_negative: number
    precision: number | null
    recall: number | null
    accuracy: number | null
  }>
}

export interface ReleaseRuntimeConfig {
  webhook_async: boolean
}

export interface UpstreamMatrixEntry {
  component: string
  version: string
  requires: Record<string, string>
}

export interface ReleaseExemption {
  id: string
  scope_type: 'global' | 'workflow' | 'commit' | 'pr'
  scope_value: string
  reason: string
  approved_by: string
  rule?: string
  created_at: string
  expires_at: string
  active: boolean
}

export interface AutoBaseline {
  component_name: string
  component_category?: string | null
  version: string
  ratio: number
  runs: number
  total_runs: number
  promoted: boolean
}

export interface ThirdPartyBaseline {
  id: number
  component_name: string
  component_category: string
  approved_versions: string[]
  min_version: string | null
  max_version: string | null
  notes: string | null
  is_active: boolean
  updated_at: string | null
}

export interface ThirdPartyBaselineImportRow {
  row: number
  component_name: string
  component_category: string | null
  approved_versions: string[]
  min_version: string | null
  max_version: string | null
  notes: string | null
  is_active: boolean
  exists: boolean
  existing: ThirdPartyBaseline | null
  errors: string[]
  action?: 'skip' | 'update' | 'merge'
}

export interface ThirdPartyBaselineImportPreview {
  rows: ThirdPartyBaselineImportRow[]
  total: number
  new_count: number
  existing_count: number
  error_count: number
}

export interface ThirdPartyBaselineImportResult {
  created: number
  updated: number
  merged: number
  skipped: number
  failed: number
}

export interface ThirdPartyVersionHistory {
  version: string
  raw_version?: string
  run_id: number
  branch: string | null
  commit_sha?: string
  status?: string
  used_at: string
  image_size_bytes?: number | null
  wall_duration?: number | null
  exec_duration?: number | null
  anomaly?: boolean
  anomaly_metrics?: string[]
  internal_run_id?: number
}

export interface ComplianceCheckResult {
  run_id: number
  compliant: Array<{ component: string; version: string; normalized_version?: string; status: string }>
  violations: Array<{ component: string; version: string; normalized_version?: string; expected: string[] | null; min_version: string | null; max_version: string | null }>
  unknown?: Array<{ component: string; version: string; normalized_version?: string; status: string }>
  compliance_rate: number
  baseline_coverage?: number
}

export interface ThirdPartyRunItem {
  id: number
  workflow_id: number
  workflow_name: string
  github_run_id: number
  status: string
  branch: string | null
  commit_sha: string
  created_at: string | null
  component_count: number
  exec_duration?: number | null
  wall_duration?: number | null
}

export interface ThirdPartySnapshotSource {
  source_type: string
  source_file: string | null
  source_line: string | null
  source_ref?: string | null
  commit_sha?: string | null
  confidence?: number | null
  collected_at?: string | null
}

export interface ThirdPartyPhaseDetail {
  raw_version: string
  public_version: string | null
  local_version: string | null
  variant: string
  conflict_status: string
}

export interface ThirdPartyPhaseSummary {
  phase: string
  label: string
  revision: number
  completeness: number
  generated_at: string | null
}

export interface ThirdPartySnapshotComponent {
  component_name: string
  component_version: string
  raw_version?: string
  artifact?: string | null
  normalized_version?: string
  public_version?: string | null
  local_version?: string | null
  variant?: string | null
  variants?: string[]
  device_model?: string | null
  phase?: string
  phases?: string[]
  phase_details?: Record<string, ThirdPartyPhaseDetail>
  version_conflict?: boolean
  detected_versions?: string[]
  component_category: string | null
  source_line: string | null
  source_type?: string | null
  source_file?: string | null
  version_constraint?: string | null
  repository_url: string | null
  baseline_status: 'compliant' | 'violation' | 'no_baseline'
  approved_versions: string[]
  stage_conflict?: boolean
  declared_version?: string | null
  resolved_version?: string | null
  baseline_source?: 'manual' | 'auto_green' | null
  baseline_level?: 'hard' | 'soft' | null
  baseline_confidence?: number | null
  primary_reason?: string | null
  confidence?: number | null
  parse_ok?: boolean
  parse_note?: string | null
  sources?: ThirdPartySnapshotSource[]
  size_bytes?: number | null
  download_count?: number | null
  download_count_at?: string | null
}

export interface ThirdPartySnapshot {
  run_id: number
  github_run_id: number
  workflow_id: number
  status: string
  branch: string | null
  commit_sha: string | null
  created_at: string | null
  data_source?: 'snapshot' | 'legacy'
  phases?: ThirdPartyPhaseSummary[]
  phase_summary?: Record<string, { total: number; conflicts: number; completeness: number; revision: number; generated_at: string | null }>
  conflicts?: Array<{ component: string; status: string; phases: string[]; versions: string[]; variants: string[] }>
  components: ThirdPartySnapshotComponent[]
  components_by_category: Record<string, ThirdPartySnapshotComponent[]>
  source_files?: string[]
  source_types?: string[]
  category_order: string[]
  category_labels: Record<string, string>
  total_components: number
}

export interface ThirdPartyDiffItem {
  component_name: string
  device_model?: string | null
  previous_version: string | null
  current_version: string | null
  raw_previous_version?: string | null
  raw_current_version?: string | null
  previous_variant?: string | null
  current_variant?: string | null
  change_type: 'unchanged' | 'added' | 'removed' | 'changed' | 'variant_changed'
}

export interface ThirdPartyRunDiff {
  current_run: {
    run_id: number
    github_run_id: number
    branch: string | null
    commit_sha: string | null
    created_at: string | null
  }
  previous_run: {
    run_id: number
    github_run_id: number
    branch: string | null
    commit_sha: string | null
    created_at: string | null
  } | null
  components: ThirdPartySnapshotComponent[]
  diffs: ThirdPartyDiffItem[]
  changed_count: number
  unchanged_count: number
}

export interface CompatRule {
  id: number
  rule_name: string
  repo_owner?: string | null
  repo_name?: string | null
  left_component: string
  left_constraint: string | null
  right_component: string
  right_constraint: string | null
  relation: 'requires' | 'conflicts' | 'tested_with' | 'resolves_to'
  env_constraints: Record<string, string | string[]>
  severity: 'block' | 'warn' | 'info'
  status: 'draft' | 'active' | 'deprecated'
  source: string
  source_ref: string | null
  confidence: number
  effective_from: string | null
  effective_to: string | null
  notes: string | null
  created_by: string | null
  updated_by: string | null
  created_at: string | null
  updated_at: string | null
}

export interface CompatRuleConflict {
  type: string
  rule_id?: number | null
  rule_name?: string | null
  message: string
}

export interface CompatRuleListResult {
  items: CompatRule[]
  total: number
  page: number
  page_size: number
}

export interface CompatRuleMutationResult {
  rule: CompatRule
  conflicts: CompatRuleConflict[]
}

export interface CompatRuleSummary {
  total: number
  by_status: Record<string, number>
  by_source: Record<string, number>
  by_severity: Record<string, number>
}

export interface RuleCandidate {
  id: number
  rule_name: string
  candidate_hash: string
  left_component: string
  right_component: string
  relation: string
  left_constraint?: string | null
  right_constraint?: string | null
  env_constraints?: Record<string, unknown> | null
  severity: string
  confidence?: number | null
  support: number
  left_count: number
  consistency?: number | null
  evidence: Record<string, unknown>
  status: 'pending' | 'accepted' | 'rejected'
  source: string
  accepted_rule_id?: number | null
  created_at?: string | null
  updated_at?: string | null
}

export interface CompatRuleImportRow {
  row: number | null
  rule_name: string
  left_component: string
  left_constraint: string | null
  right_component: string
  right_constraint: string | null
  relation: string
  severity: string
  status: string
  source: string
  source_ref?: string | null
  confidence?: number
  effective_from?: string | null
  effective_to?: string | null
  env_constraints?: Record<string, string | string[]>
  notes?: string | null
  errors: string[]
  conflicts: CompatRuleConflict[]
  exists: boolean
  existing_id?: number | null
  action: 'create' | 'update' | 'skip' | 'merge'
  [key: string]: unknown
}

export interface CompatRuleImportPreview {
  rows: CompatRuleImportRow[]
  total: number
  new_count: number
  existing_count: number
  error_count: number
}

export interface CompatRuleImportResult {
  created: number
  updated: number
  merged: number
  skipped: number
  failed: number
  errors: Array<{ row: number | null; rule_name?: string; errors: string[] }>
}

export type PreflightStatus = 'pass' | 'warn' | 'block'

export interface CompatFinding {
  id?: number | null
  snapshot_id?: number | null
  phase?: string | null
  phases?: string[]
  rule_id?: number | null
  rule_name?: string | null
  left_component?: string | null
  right_component?: string | null
  status: 'pass' | 'violation' | 'warning' | 'unknown' | 'not_applicable'
  severity: 'block' | 'warn' | 'info'
  confidence?: number | null
  message?: string | null
  evidence?: Record<string, unknown>
  created_at?: string | null
}

export interface PreflightPhaseSummary {
  status: PreflightStatus
  block_count?: number
  warn_count?: number
  info_count?: number
  pass_count?: number
  [key: string]: unknown
}

export interface PreflightPhaseResult {
  phase: string
  snapshot_id: number
  summary: PreflightPhaseSummary
  env_context: Record<string, unknown>
}

export interface PreflightResult {
  id: number
  workflow_id: number
  run_id: number | null
  commit_sha: string
  branch: string | null
  pr_number: number | null
  status: PreflightStatus
  block_count: number
  warn_count: number
  info_count: number
  pass_count: number
  phase_summary: Record<string, PreflightPhaseSummary>
  env_context: Record<string, unknown>
  created_by: string | null
  created_at: string | null
  findings?: CompatFinding[]
  phase_results?: PreflightPhaseResult[]
}

export interface PreflightRunRequest {
  run_id?: number
  workflow_id?: number
  commit_sha?: string
  pr_number?: number
  env_context?: Record<string, unknown>
}

export interface GateConfig {
  id: number
  repo_owner?: string | null
  repo_name?: string | null
  workflow_id: number | null
  branch_pattern: string
  mode: 'off' | 'warn' | 'block'
  min_confidence: number
  exempt_labels: string[]
  block_finding_types?: string[]
  notes?: string | null
  created_by?: string | null
  updated_by?: string | null
  created_at?: string | null
  updated_at?: string | null
}

export interface GateDecisionDetail {
  decision: 'pass' | 'warn' | 'block' | 'skipped' | 'error'
  mode: 'off' | 'warn' | 'block'
  exempted: boolean
  exemption_source?: string | null
  reason?: string | null
  blocked_findings: Array<Record<string, unknown>>
  downgraded_findings: Array<Record<string, unknown>>
}

export interface GateDecision {
  id: number
  preflight_id: number
  workflow_id: number
  run_id?: number | null
  commit_sha: string
  pr_number?: number | null
  mode: string
  decision: string
  exempted: boolean
  exemption_source?: string | null
  reason?: string | null
  details?: Record<string, unknown>
  github_check_run_id?: number | null
  github_comment_id?: number | null
  created_at?: string | null
}

export interface RuntimeSignal {
  id: number
  run_id: number
  snapshot_id?: number | null
  preflight_id?: number | null
  finding_id?: number | null
  signal_type: string
  component_name?: string | null
  matched_line?: string | null
  line_hash: string
  predicted: boolean
  created_at?: string | null
}

export interface RuntimeSignalSummary {
  total: number
  predicted: number
  by_type: Record<string, number>
  by_component: Record<string, number>
}

export interface AttributionFinding {
  id: number
  run_id: number
  snapshot_id?: number | null
  rule_id?: number | null
  component_name?: string | null
  verdict: 'confirmed' | 'likely' | 'candidate' | 'insufficient'
  confidence?: number | null
  candidate_commits: Array<Record<string, unknown>>
  candidate_prs: Array<Record<string, unknown>>
  authors: string[]
  reviewers: string[]
  evidence: Record<string, unknown>
  counter_evidence: string[]
  verdict_reason?: string | null
  generated_at?: string | null
  created_at?: string | null
}

export interface LLMAnalysisContent {
  summary: string
  root_cause: string
  confidence: number
  evidence_sufficiency: 'sufficient' | 'partial' | 'insufficient'
  supporting_evidence: string[]
  counter_evidence: string[]
  recommendations: Array<{ action: string; priority: string; rationale?: string }>
  missing_evidence: string[]
  disclaimer: string
}

export interface LLMAnalysis {
  id: number
  attribution_id: number
  run_id: number
  kind: string
  provider?: string | null
  model?: string | null
  content: LLMAnalysisContent
  prompt_hash?: string | null
  status: string
  error?: string | null
  created_by?: string | null
  created_at?: string | null
}

export interface GateEvaluateResult {
  preflight: PreflightResult
  config: GateConfig
  labels: string[]
  decision: GateDecisionDetail
}

export interface ThirdPartyDependencyNode {
  id?: number
  name: string
  version: string | null
  version_constraint: string | null
  parent_name: string | null
  parent_path: string | null
  path: string
  depth: number
  is_root: boolean
  status: 'resolved' | 'unresolved' | string
  extras: string[]
  requires_python: string | null
  summary: string | null
  size_bytes?: number | null
  download_count?: number | null
  download_count_at?: string | null
  children: ThirdPartyDependencyNode[]
}

export interface ThirdPartyDependencyTree {
  run_id: number
  resolved_at: string | null
  node_count: number
  max_depth: number
  source?: 'lockfile' | 'pypi' | string
  roots: ThirdPartyDependencyNode[]
  nodes: ThirdPartyDependencyNode[]
}

export interface ThirdPartyDependencyDiffItem {
  path: string
  name: string
  depth: number
  parent_path: string | null
  previous_version: string | null
  current_version: string | null
  previous_constraint: string | null
  current_constraint: string | null
  previous_variant?: string | null
  current_variant?: string | null
  change_type: 'unchanged' | 'added' | 'removed' | 'changed' | 'variant_changed'
}

export interface ThirdPartyDependencyTreeDiff {
  current_run: { run_id: number; resolved_at: string | null; node_count: number }
  previous_run: {
    run_id: number
    github_run_id: number
    branch: string | null
    commit_sha: string
    resolved_at: string | null
    node_count: number | null
    available: boolean
  } | null
  diffs: ThirdPartyDependencyDiffItem[]
  changed_count: number
  unchanged_count: number
  added_count: number
  removed_count: number
  changed_versions_count: number
  has_previous: boolean
}

export interface AIEvaluationSummary {
  id: number
  workflow_id: number
  evaluation_type: string
  period_start: string | null
  period_end: string | null
  run_count: number
  trust_score: number | null
  trust_level: string | null
  production_ready: boolean
  llm_model: string | null
  generated_by: string | null
  generated_at: string | null
}

export interface AIEvaluation extends AIEvaluationSummary {
  executive_summary: string | null
  findings: AIFinding[]
  recommendations: AIRecommendation[]
  risk_factors: AIRiskFactor[]
  data_quality_issues: string[]
  report_content: string | null
}



export interface AIFinding {
  id: string
  title: string
  description: string
  severity: 'high' | 'medium' | 'low'
}

export interface AIRecommendation {
  title: string
  description: string
  priority: string
}

export interface AIRiskFactor {
  name: string
  description: string
  impact: string
}

export interface SyncTask {
  id: number
  workflow_id: number
  workflow_name: string
  task_type: string
  trigger_source: string
  status: string
  progress: number
  progress_message: string | null
  total_items: number
  processed_items: number
  collected_items: number
  days_back: number
  max_runs: number
  duration_seconds: number
  error_message: string | null
  errors_json: unknown
  started_at: string | null
  completed_at: string | null
  created_at: string | null
}

export interface SyncSummary {
  total_syncs: number
  completed_count: number
  failed_count: number
  running_count: number
  total_collected: number
  last_sync_at: string | null
  last_sync_status: string | null
}

export interface SyncTasksResult {
  tasks: SyncTask[]
  total: number
}

export interface DurationTrendPoint {
  period: string
  count: number
  success_count: number
  success_rate: number
  avg_duration: number
  min_duration: number
  max_duration: number
}

export interface WorkflowComparison {
  workflow_id: number
  workflow_name: string
  stats: OverviewStats
}

export interface ComparisonResult {
  comparisons: WorkflowComparison[]
  days_back: number
}

// ============ API Calls ============

export const getConfigCheck = async () => {
  const response = await api.get<ConfigCheckResult>('/release-management/config-check')
  return response.data
}

export const listWorkflows = async (enabledOnly = true) => {
  const response = await api.get<Workflow[]>('/release-management/workflows', {
    params: { enabled_only: enabledOnly },
  })
  return response.data
}

export const discoverWorkflows = async (owner: string, repo: string) => {
  const response = await api.post('/release-management/workflows/discover', null, {
    params: { owner, repo },
  })
  return response.data
}

export const toggleWorkflow = async (workflowId: number, enabled: boolean) => {
  const response = await api.put('/release-management/workflows/${workflowId}/toggle', null, {
    params: { enabled },
  })
  return response.data
}

export const triggerSync = async (workflowId: number, daysBack = 30, maxRuns = 100,
  syncMode = 'incremental', sinceDate?: string, untilDate?: string) => {
  const params: Record<string, unknown> = { workflow_id: workflowId, days_back: daysBack, max_runs: maxRuns, sync_mode: syncMode }
  if (sinceDate) params.since_date = sinceDate
  if (untilDate) params.until_date = untilDate
  const response = await api.post('/release-management/sync', null, { params })
  return response.data
}

export const getSyncTask = async (taskId: number) => {
  const response = await api.get<SyncTask>(`/release-management/sync/task-by-id/${taskId}`)
  return response.data
}

export const getSyncTasks = async (workflowId: number | null = null, status: string | null = null, limit = 20, offset = 0) => {
  const params: Record<string, unknown> = { limit, offset }
  if (workflowId) params.workflow_id = workflowId
  if (status) params.status = status
  const response = await api.get<SyncTasksResult>('/release-management/sync/tasks', { params })
  return response.data
}

export const getSyncSummary = async () => {
  const response = await api.get<SyncSummary>('/release-management/sync/summary')
  return response.data
}

export const retrySync = async (taskId: number) => {
  const response = await api.post(`/release-management/sync/retry/${taskId}`)
  return response.data
}

export const cancelSync = async (taskId: number) => {
  const response = await api.post(`/release-management/sync/cancel/${taskId}`)
  return response.data
}

export const archiveSyncTask = async (taskId: number) => {
  const response = await api.get(`/release-management/sync/archive/${taskId}`)
  return response.data
}

export const exportSyncExcel = async (taskId: number): Promise<Blob> => {
  const response = await api.get(`/release-management/sync/excel/${taskId}`, {
    responseType: 'blob' as const,
  })
  return response.data as Blob
}

export const exportSyncPdf = async (taskId: number): Promise<Blob> => {
  const response = await api.post(`/release-management/sync/pdf/${taskId}`, undefined, {
    responseType: 'blob' as const,
  })
  return response.data as Blob
}

export const getOverview = async (workflowIds: number[] | null, daysBack = 30) => {
  const response = await api.get<OverviewData>('/release-management/overview', {
    params: {
      workflow_ids: workflowIds ? workflowIds.join(',') : undefined,
      days_back: daysBack,
    },
  })
  return response.data
}

export const getRuns = async (
  workflowIds: number[] | null,
  status: string | null = null,
  branch: string | null = null,
  page = 1,
  pageSize = 50,
) => {
  const params: Record<string, unknown> = { page, page_size: pageSize }
  if (workflowIds) params.workflow_ids = workflowIds.join(',')
  if (status) params.status = status
  if (branch) params.branch = branch
  const response = await api.get('/release-management/runs', { params })
  return response.data
}

export const getRunDetail = async (runId: number) => {
  const response = await api.get<{ run: BuildRun; groups: BuildGroup[] }>(
    `/release-management/runs/${runId}`,
  )
  return response.data
}

export const getDurationTrend = async (
  workflowIds: number[] | null,
  daysBack = 30,
  aggregate: 'day' | 'week' = 'day',
) => {
  const params: Record<string, unknown> = { days_back: daysBack, aggregate }
  if (workflowIds) params.workflow_ids = workflowIds.join(',')
  const response = await api.get<DurationTrendPoint[]>('/release-management/trends/duration', {
    params,
  })
  return response.data
}

export const getThirdPartyOverview = async (
  workflowIds: number[] | null,
  runId?: number,
) => {
  const params: Record<string, unknown> = {}
  if (workflowIds) params.workflow_ids = workflowIds.join(',')
  if (runId) params.run_id = runId
  const response = await api.get<ThirdPartyComponent[]>('/release-management/third-party', {
    params,
  })
  return response.data
}

export const getVersionHistory = async (
  componentName: string,
  limit = 50,
  branch?: string,
  workflowId?: number,
) => {
  const params: Record<string, unknown> = { component_name: componentName, limit }
  if (branch) params.branch = branch
  if (workflowId) params.workflow_id = workflowId
  const response = await api.get<ThirdPartyVersionHistory[]>('/release-management/third-party/version-history', {
    params,
  })
  return response.data
}

export const getBaselines = async () => {
  const response = await api.get<ThirdPartyBaseline[]>('/release-management/third-party/baselines')
  return response.data
}

export const getPreflightMetrics = async (workflowId: number, days = 30) => {
  const response = await api.get<PreflightMetrics>(
    '/release-management/third-party/preflight-metrics',
    { params: { workflow_id: workflowId, days } },
  )
  return response.data
}

export const getReleaseRuntimeConfig = async () => {
  const response = await api.get<ReleaseRuntimeConfig>(
    '/release-management/runtime-config',
  )
  return response.data
}

export const updateReleaseRuntimeConfig = async (
  payload: Partial<ReleaseRuntimeConfig>,
) => {
  const response = await api.put<ReleaseRuntimeConfig>(
    '/release-management/runtime-config',
    payload,
  )
  return response.data
}

export const getUpstreamMatrix = async () => {
  const response = await api.get<{ entries: UpstreamMatrixEntry[] }>(
    '/release-management/upstream-matrix',
  )
  return response.data
}

export const updateUpstreamMatrix = async (entries: UpstreamMatrixEntry[]) => {
  const response = await api.put<{ entries: UpstreamMatrixEntry[] }>(
    '/release-management/upstream-matrix',
    { entries },
  )
  return response.data
}

export const syncUpstreamMatrix = async (
  payload: { owner?: string; repo?: string; path?: string; ref?: string } = {},
) => {
  const response = await api.post<{ entries: UpstreamMatrixEntry[] }>(
    '/release-management/upstream-matrix/sync',
    payload,
  )
  return response.data
}

export const getReleaseExemptions = async () => {
  const response = await api.get<ReleaseExemption[]>('/release-management/exemptions')
  return response.data
}

export const createReleaseExemption = async (payload: {
  scope_type: string
  scope_value?: string
  reason?: string
  rule?: string
  days?: number
}) => {
  const response = await api.post<ReleaseExemption>(
    '/release-management/exemptions',
    payload,
  )
  return response.data
}

export const revokeReleaseExemption = async (id: string) => {
  const response = await api.delete<{ revoked: boolean }>(
    `/release-management/exemptions/${id}`,
  )
  return response.data
}

export const getAutoBaselines = async (workflowId: number) => {
  const response = await api.get<AutoBaseline[]>(
    '/release-management/third-party/baselines/auto',
    { params: { workflow_id: workflowId } },
  )
  return response.data
}

export const createOrUpdateBaseline = async (
  data: Partial<ThirdPartyBaseline> & { component_name: string; workflow_id?: number },
) => {
  const response = await api.post('/release-management/third-party/baselines', data)
  return response.data
}

export const exportBaselines = async (template = false): Promise<Blob> => {
  const response = await api.get('/release-management/third-party/baselines/export', {
    params: { template },
    responseType: 'blob' as const,
  })
  return response.data as Blob
}

export const previewBaselineImport = async (
  file: File,
): Promise<ThirdPartyBaselineImportPreview> => {
  const form = new FormData()
  form.append('file', file)
  const response = await api.post<ThirdPartyBaselineImportPreview>(
    '/release-management/third-party/baselines/import/preview',
    form,
    { headers: { 'Content-Type': 'multipart/form-data' } },
  )
  return response.data
}

export const commitBaselineImport = async (
  rows: ThirdPartyBaselineImportRow[],
  defaultAction: 'skip' | 'update' | 'merge',
): Promise<ThirdPartyBaselineImportResult> => {
  const response = await api.post<ThirdPartyBaselineImportResult>(
    '/release-management/third-party/baselines/import/commit',
    { rows, default_action: defaultAction },
  )
  return response.data
}

export const deleteBaseline = async (baselineId: number) => {
  const response = await api.delete(`/release-management/third-party/baselines/${baselineId}`)
  return response.data
}

export const getComplianceCheck = async (runId: number) => {
  const response = await api.get<ComplianceCheckResult>('/release-management/third-party/compliance', {
    params: { run_id: runId },
  })
  return response.data
}

export const getThirdPartyRuns = async (workflowId?: number, limit = 50, branch?: string) => {
  const params: Record<string, unknown> = { limit }
  if (workflowId) params.workflow_id = workflowId
  if (branch) params.branch = branch
  const response = await api.get<ThirdPartyRunItem[]>('/release-management/third-party/runs', { params })
  return response.data
}

export interface ThirdPartyBranchInfo {
  name: string
  sha: string | null
}

export interface ThirdPartyBranchList {
  branches: ThirdPartyBranchInfo[]
  source: string
  error: string | null
}

export interface ThirdPartyPrPreflightBrief {
  id: number
  status: string
  summary: { status?: string; block?: number; warn?: number; info?: number; pass?: number }
  findings: Array<{
    left_component?: string | null
    right_component?: string | null
    severity?: string
    status?: string
    message?: string | null
    rule_name?: string | null
    confidence?: number | null
    phases?: string[]
    evidence?: Record<string, unknown>
  }>
  created_at: string | null
}

export interface ThirdPartyPrCandidate {
  number: number
  title: string
  state: string
  url?: string | null
  author?: string | null
  base_branch?: string | null
  head_branch?: string | null
  target_sha?: string | null
  target_short_sha?: string | null
  commit_url?: string | null
  updated_at?: string | null
  merged_at?: string | null
  snapshots: number
  preflight?: ThirdPartyPrPreflightBrief | null
  collected?: number
  notified?: boolean
  check_run_id?: number | null
  error?: string | null
}

export interface ThirdPartyBranchPreflightResult {
  workflow_id: number
  workflow_name?: string
  branch: string
  source?: 'github' | 'observed' | string | null
  head: {
    sha: string
    short_sha: string
    message?: string | null
    date?: string | null
    url?: string | null
  } | null
  head_is_observed: boolean
  observed_run: {
    id: number
    github_run_id: number
    status: string
    branch: string | null
    commit_sha: string
    created_at: string | null
    image_size_bytes?: number | null
    wall_duration?: number | null
    exec_duration?: number | null
  } | null
  snapshots: number
  collected?: number
  preflight: {
    id: number
    commit_sha: string
    status: string
    summary: { status?: string; block?: number; warn?: number; info?: number; pass?: number }
    findings: Array<{
      left_component?: string | null
      right_component?: string | null
      status?: string
      severity?: string
      message?: string | null
      rule_name?: string | null
      confidence?: number | null
      phases?: string[]
      evidence?: Record<string, unknown>
    }>
    created_at: string | null
  } | null
  notice?: string | null
  pr_candidates?: ThirdPartyPrCandidate[]
  error: string | null
}

export const getThirdPartyBranches = async (workflowId: number) => {
  const response = await api.get<ThirdPartyBranchList>('/release-management/third-party/branches', {
    params: { workflow_id: workflowId },
  })
  return response.data
}

export const getThirdPartyBranchOverview = async (workflowId: number, branch: string) => {
  const response = await api.get<ThirdPartyBranchPreflightResult>(
    '/release-management/third-party/branch-overview',
    { params: { workflow_id: workflowId, branch } },
  )
  return response.data
}

export const scanThirdPartyBranchPrs = async (
  workflowId: number,
  branch: string,
  includeMerged = false,
  mergedDays = 1,
  notify = false,
  createCheck = false,
) => {
  const response = await api.post<{
    workflow_id: number
    branch: string
    candidates: ThirdPartyPrCandidate[]
    error: string | null
  }>('/release-management/third-party/branch-pr-scan', null, {
    params: {
      workflow_id: workflowId,
      branch,
      include_merged: includeMerged,
      merged_days: mergedDays,
      notify,
      create_check: createCheck,
    },
  })
  return response.data
}

export const runThirdPartyBranchPreflight = async (workflowId: number, branch: string, refresh = false) => {
  const response = await api.post<ThirdPartyBranchPreflightResult>('/release-management/third-party/branch-preflight', null, {
    params: { workflow_id: workflowId, branch, refresh },
  })
  return response.data
}

export interface MetricTrendPoint {
  date: string
  run_id: number
  github_run_id: number
  value: number | null
  anomaly: boolean
  baseline?: number | null
  threshold?: number | null
  wait?: number | null
  exec?: number | null
}

export interface MetricsTrendResult {
  workflow_id: number
  branch: string | null
  days: number
  image_size: MetricTrendPoint[]
  duration: MetricTrendPoint[]
  dependency_size: MetricTrendPoint[]
  top_dependencies?: Array<{ name: string; version: string | null; size_bytes: number | null }>
  top_downloads?: Array<{ name: string; version: string | null; download_count: number | null }>
  build_status?: Array<{
    date: string
    success: number
    failure: number
    other: number
    total: number
    run_ids?: number[]
  }>
  preflight_trend?: Array<{
    date: string
    preflights: number
    pass: number
    warn: number
    block: number
    block_findings: number
    warn_findings: number
    info_findings: number
  }>
  summary?: {
    total_runs: number
    success_runs: number
    failure_runs: number
    success_rate: number | null
    avg_duration_seconds: number | null
    latest_image_size: number | null
    latest_duration_seconds: number | null
    preflights: number
    preflight_block: number
    preflight_warn: number
    latest_preflight_status: string | null
    duration_inconsistent_runs?: number
    last_duration_repair?: {
      repaired: number
      failed: number
      skipped: number
      candidates: number
      finished_at?: string | null
      workflow_id?: number | null
    } | null
  }
  risk_top_rules?: Array<{ name: string; block: number; warn: number; total: number }>
  risk_top_components?: Array<{ name: string; block: number; warn: number; total: number }>
  risk_trend_rules?: Array<{
    name: string
    points: Array<{ date: string; block: number; warn: number }>
  }>
  risk_trend_components?: Array<{
    name: string
    points: Array<{ date: string; block: number; warn: number }>
  }>
  attribution_summary?: {
    total: number
    by_verdict: Array<{ verdict: string; count: number; sample_run_id?: number }>
    top_components: Array<{
      component: string
      count: number
      max_confidence: number
      sample_run_id?: number
    }>
  }
  attribution_trend?: Array<{
    date: string
    confirmed: number
    likely: number
    candidate: number
    insufficient: number
    other: number
    total: number
    sample_run_id?: number | null
  }>
  component_change_top?: Array<{
    component: string
    changes: number
    distinct_versions: number
    latest_version: string
  }>
  component_size_change_top?: Array<{
    component: string
    changes: number
    latest_size_bytes: number | null
    latest_version: string | null
  }>
  event_breakdown?: Array<{
    event: string
    total: number
    success: number
    failure: number
    success_rate: number | null
    avg_duration_seconds: number | null
    avg_image_size: number | null
  }>
  combined_risk_runs?: Array<{
    run_id: number
    github_run_id: number
    date: string
    anomaly_metrics: string[]
    preflight_status: string
  }>
  anomalies: Array<{
    run_id: number
    github_run_id: number
    date: string
    metric: string
    actual: number | null
    baseline: number | null
    mad?: number | null
    threshold?: number | null
    samples?: number | null
  }>
}

export const getThirdPartyMetricsTrend = async (
  workflowId: number,
  branch?: string,
  days = 30,
  status?: string,
  event?: string,
  offsetDays = 0,
) => {
  const params: Record<string, unknown> = { workflow_id: workflowId, days }
  if (branch) params.branch = branch
  if (status) params.status = status
  if (event) params.event = event
  if (offsetDays) params.offset_days = offsetDays
  const response = await api.get<MetricsTrendResult>('/release-management/third-party/metrics-trend', { params })
  return response.data
}

export const repairReleaseDurations = async (params: {
  workflow_id?: number
  days?: number
  limit?: number
  only_inconsistent?: boolean
} = {}) => {
  const response = await api.post<{
    repaired: number
    failed: number
    skipped: number
    candidates: number
    error?: string | null
  }>('/release-management/repair-durations', null, { params })
  return response.data
}

export interface PackageTrendResult {
  package: string
  display_name: string
  granularity: 'month' | 'year'
  downloads: Array<{ period: string; downloads: number }>
  sizes: Array<{ date: string; version: string | null; size_bytes: number }>
  note?: string | null
}

export const getThirdPartyPackageTrend = async (
  componentName: string,
  granularity: 'month' | 'year' = 'month',
  branch?: string,
) => {
  const params: Record<string, unknown> = {
    component_name: componentName,
    granularity,
  }
  if (branch) params.branch = branch
  const response = await api.get<PackageTrendResult>(
    '/release-management/third-party/package-trend',
    { params },
  )
  return response.data
}

export const enrichThirdPartyDependencyMetrics = async (runId: number) => {
  const response = await api.post<{ updated: number; total: number }>(
    `/release-management/third-party/dependency-tree/${runId}/enrich-metrics`,
  )
  return response.data
}

export const getThirdPartyRunSnapshot = async (runId: number) => {
  const response = await api.get<ThirdPartySnapshot>(`/release-management/third-party/run-snapshot/${runId}`)
  return response.data
}

export const getThirdPartyRunDiff = async (runId: number) => {
  const response = await api.get<ThirdPartyRunDiff>(`/release-management/third-party/run-diff/${runId}`)
  return response.data
}

export const redetectThirdParty = async (runId: number) => {
  const response = await api.post<{
    run_id: number
    detected: number
    preflight_status?: string | null
  }>(
    `/release-management/third-party/redetect/${runId}`,
  )
  return response.data
}

export const getDependencyTree = async (runId: number) => {
  const response = await api.get<ThirdPartyDependencyTree>(
    `/release-management/third-party/dependency-tree/${runId}`,
  )
  return response.data
}

export const resolveDependencyTree = async (
  runId: number,
  maxDepth = 3,
  maxNodes = 250,
) => {
  const response = await api.post<ThirdPartyDependencyTree>(
    `/release-management/third-party/dependency-tree/${runId}/resolve`,
    null,
    { params: { max_depth: maxDepth, max_nodes: maxNodes } },
  )
  return response.data
}

export const getDependencyTreeDiff = async (runId: number, resolvePrevious = true) => {
  const response = await api.get<ThirdPartyDependencyTreeDiff>(
    `/release-management/third-party/dependency-tree/${runId}/diff`,
    { params: { resolve_previous: resolvePrevious } },
  )
  return response.data
}

export const triggerEvaluation = async (
  workflowId: number,
  evaluationType = 'trustworthiness',
  periodStart: string | null = null,
  periodEnd: string | null = null,
  modelName: string | null = null,
) => {
  const response = await api.post('/release-management/evaluate', null, {
    params: {
      workflow_id: workflowId,
      evaluation_type: evaluationType,
      period_start: periodStart,
      period_end: periodEnd,
      model_name: modelName,
    },
  })
  return response.data
}

export const listEvaluations = async (
  workflowId: number | null = null,
  page = 1,
  pageSize = 20,
  filters?: {
    evaluation_type?: string
    start_date?: string
    end_date?: string
  },
) => {
  const params: Record<string, unknown> = { page, page_size: pageSize }
  if (workflowId) params.workflow_id = workflowId
  if (filters?.evaluation_type) params.evaluation_type = filters.evaluation_type
  if (filters?.start_date) params.start_date = filters.start_date
  if (filters?.end_date) params.end_date = filters.end_date
  const response = await api.get<{ evaluations: AIEvaluationSummary[]; total: number; page: number; page_size: number }>(
    '/release-management/evaluations',
    { params },
  )
  return response.data
}

export const getLatestEvaluation = async (workflowId: number | null = null) => {
  const params: Record<string, unknown> = {}
  if (workflowId) params.workflow_id = workflowId
  const response = await api.get<AIEvaluation>('/release-management/evaluations/latest', {
    params,
  })
  return response.data
}

export const getEvaluationDetail = async (evaluationId: number) => {
  const response = await api.get<AIEvaluation>(
    `/release-management/evaluations/${evaluationId}`,
  )
  return response.data
}

export const exportPdf = async (workflowIds: number[] | null, daysBack = 30) => {
  const params: Record<string, unknown> = { days_back: daysBack }
  if (workflowIds) params.workflow_ids = workflowIds.join(',')
  const response = await api.post('/release-management/export/pdf', null, {
    params,
    responseType: 'blob',
  })
  return response.data
}

export const exportExcel = async (workflowIds: number[] | null, daysBack = 30) => {
  const params: Record<string, unknown> = { days_back: daysBack }
  if (workflowIds) params.workflow_ids = workflowIds.join(',')
  const response = await api.post('/release-management/export/excel', null, {
    params,
    responseType: 'blob',
  })
  return response.data
}

// ============ Utility ============

export function fmtDuration(sec: number): string {
  if (!sec || sec < 0) return '0s'
  if (sec < 60) return `${Math.round(sec)}s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  if (m < 60) return s > 0 ? `${m}m${s}s` : `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h${m % 60}m`
}

export function getStatusColor(status: string): string {
  const s = status.toLowerCase()
  if (s === 'success') return '#52c41a'
  if (s === 'failure') return '#ff4d4f'
  if (s === 'cancelled') return '#faad14'
  if (s === 'skipped') return '#d9d9d9'
  return '#1890ff'
}

export function getTrustLevelColor(level: string): string {
  const l = level.toLowerCase()
  if (l === 'high') return '#52c41a'
  if (l === 'medium') return '#faad14'
  return '#ff4d4f'
}

export function trustScoreColor(score: number | null): string {
  if (score === null) return '#8c8c8c'
  if (score >= 80) return '#52c41a'
  if (score >= 60) return '#faad14'
  return '#ff4d4f'
}

export const getComparison = async (workflowIds: number[], daysBack = 30) => {
  const response = await api.get<ComparisonResult>('/release-management/comparison', {
    params: { workflow_ids: workflowIds.join(','), days_back: daysBack },
  })
  return response.data
}

export function trustLevelLabel(level: string | null): string {
  switch (level) {
    case 'high': return '高'
    case 'medium': return '中'
    case 'low': return '低'
    default: return level || 'N/A'
  }
}

// ==================== 配套关系规则库 ====================

export const getCompatRules = async (params: Record<string, unknown> = {}) => {
  const response = await api.get<CompatRuleListResult>('/release-management/compat/rules', { params })
  return response.data
}

export const getCompatRuleSummary = async () => {
  const response = await api.get<CompatRuleSummary>('/release-management/compat/rules/summary')
  return response.data
}

export const mineRuleCandidates = async (
  data: { workflow_id?: number; days?: number; min_support?: number } = {},
): Promise<RuleCandidate[]> => {
  const response = await api.post<RuleCandidate[]>(
    '/release-management/compat/rules/mine',
    data,
  )
  return response.data
}

export const listRuleCandidates = async (
  status?: string,
  limit = 100,
): Promise<RuleCandidate[]> => {
  const response = await api.get<RuleCandidate[]>(
    '/release-management/compat/rules/candidates',
    { params: { ...(status ? { status } : {}), limit } },
  )
  return response.data
}

export const acceptRuleCandidate = async (
  id: number,
): Promise<{ candidate: RuleCandidate; rule: CompatRule; conflicts: unknown[] }> => {
  const response = await api.post(`/release-management/compat/rules/candidates/${id}/accept`)
  return response.data
}

export const rejectRuleCandidate = async (id: number): Promise<RuleCandidate> => {
  const response = await api.post<RuleCandidate>(
    `/release-management/compat/rules/candidates/${id}/reject`,
  )
  return response.data
}

export const createCompatRule = async (data: Partial<CompatRule>) => {
  const response = await api.post<CompatRuleMutationResult>('/release-management/compat/rules', data)
  return response.data
}

export const updateCompatRule = async (id: number, data: Partial<CompatRule>) => {
  const response = await api.put<CompatRuleMutationResult>(`/release-management/compat/rules/${id}`, data)
  return response.data
}

export const activateCompatRule = async (id: number) => {
  const response = await api.post<CompatRule>(`/release-management/compat/rules/${id}/activate`)
  return response.data
}

export const deprecateCompatRule = async (id: number) => {
  const response = await api.post<CompatRule>(`/release-management/compat/rules/${id}/deprecate`)
  return response.data
}

export const downloadCompatRuleTemplate = async (): Promise<Blob> => {
  const response = await api.get('/release-management/compat/rules/template', {
    responseType: 'blob' as const,
  })
  return response.data as Blob
}

export const previewCompatRuleImport = async (file: File): Promise<CompatRuleImportPreview> => {
  const form = new FormData()
  form.append('file', file)
  const response = await api.post<CompatRuleImportPreview>(
    '/release-management/compat/rules/import/preview',
    form,
    { headers: { 'Content-Type': 'multipart/form-data' } },
  )
  return response.data
}

export const commitCompatRuleImport = async (
  rows: CompatRuleImportRow[],
  defaultAction: 'skip' | 'update' | 'merge' = 'merge',
): Promise<CompatRuleImportResult> => {
  const response = await api.post<CompatRuleImportResult>(
    '/release-management/compat/rules/import/commit',
    { rows, default_action: defaultAction },
  )
  return response.data
}

// ==================== 配套预检 ====================

export const runPreflight = async (data: PreflightRunRequest): Promise<PreflightResult> => {
  const response = await api.post<PreflightResult>('/release-management/preflight', data)
  return response.data
}

export const listPreflights = async (
  params: { commit_sha?: string; run_id?: number; workflow_id?: number; limit?: number } = {},
): Promise<PreflightResult[]> => {
  const response = await api.get<PreflightResult[]>('/release-management/preflight', { params })
  return response.data
}

export const getPreflight = async (id: number): Promise<PreflightResult> => {
  const response = await api.get<PreflightResult>(`/release-management/preflight/${id}`)
  return response.data
}

export const getRunCompatFindings = async (runId: number): Promise<CompatFinding[]> => {
  const response = await api.get<CompatFinding[]>(`/release-management/runs/${runId}/compat-findings`)
  return response.data
}

export const getSnapshotCompatFindings = async (snapshotId: number): Promise<CompatFinding[]> => {
  const response = await api.get<CompatFinding[]>(
    `/release-management/snapshots/${snapshotId}/compat-findings`,
  )
  return response.data
}

// ==================== 配套门禁 ====================

export const getGateConfigs = async (
  workflowId?: number,
  repoOwner?: string,
  repoName?: string,
): Promise<GateConfig[]> => {
  const params: Record<string, unknown> = {}
  if (workflowId !== undefined) params.workflow_id = workflowId
  if (repoOwner) params.repo_owner = repoOwner
  if (repoName) params.repo_name = repoName
  const response = await api.get<GateConfig[]>('/release-management/gate/config', { params })
  return response.data
}

export const upsertGateConfig = async (data: Partial<GateConfig>): Promise<GateConfig> => {
  const response = await api.put<GateConfig>('/release-management/gate/config', data)
  return response.data
}

export const evaluateGate = async (data: {
  preflight_id: number
  labels?: string[]
}): Promise<GateEvaluateResult> => {
  const response = await api.post<GateEvaluateResult>('/release-management/gate/evaluate', data)
  return response.data
}

export const applyGate = async (data: {
  preflight_id: number
  writeback?: boolean
  labels?: string[]
}): Promise<GateDecision> => {
  const response = await api.post<GateDecision>('/release-management/gate/apply', data)
  return response.data
}

export const listGateDecisions = async (
  params: {
    commit_sha?: string
    pr_number?: number
    run_id?: number
    workflow_id?: number
    limit?: number
  } = {},
): Promise<GateDecision[]> => {
  const response = await api.get<GateDecision[]>('/release-management/gate/decisions', { params })
  return response.data
}

// ==================== 失败溯源 ====================

export const getRunAttribution = async (runId: number): Promise<AttributionFinding[]> => {
  const response = await api.get<AttributionFinding[]>(
    `/release-management/runs/${runId}/attribution`,
  )
  return response.data
}

export const recomputeAttribution = async (
  runId: number,
  data: { include_github?: boolean; log_text?: string } = {},
): Promise<AttributionFinding[]> => {
  const response = await api.post<AttributionFinding[]>(
    `/release-management/runs/${runId}/attribution/recompute`,
    data,
  )
  return response.data
}

export const getAttributionDetail = async (id: number): Promise<AttributionFinding> => {
  const response = await api.get<AttributionFinding>(`/release-management/attribution/${id}`)
  return response.data
}

export const explainAttribution = async (
  id: number,
  data: { model?: string } = {},
): Promise<LLMAnalysis> => {
  const response = await api.post<LLMAnalysis>(
    `/release-management/attribution/${id}/explain`,
    data,
  )
  return response.data
}

export const getAttributionExplanation = async (id: number): Promise<LLMAnalysis> => {
  const response = await api.get<LLMAnalysis>(`/release-management/attribution/${id}/explain`)
  return response.data
}

// ==================== 运行期信号 ====================

export const getRuntimeSignals = async (runId: number): Promise<RuntimeSignal[]> => {
  const response = await api.get<RuntimeSignal[]>(
    `/release-management/runs/${runId}/runtime-signals`,
  )
  return response.data
}

export const recomputeRuntimeSignals = async (
  runId: number,
  data: { log_text?: string; log_texts?: string[] },
): Promise<RuntimeSignal[]> => {
  const response = await api.post<RuntimeSignal[]>(
    `/release-management/runs/${runId}/runtime-signals/recompute`,
    data,
  )
  return response.data
}

// ==================== 依赖治理 ====================

export interface DependencyGovernanceRow {
  component_name: string
  component_category?: string | null
  approved_versions: string[]
  min_version?: string | null
  max_version?: string | null
  baseline_active?: boolean | null
  notes?: string | null
  declared_constraints: Array<{
    version_constraint?: string
    raw_version?: string | null
    public_version?: string | null
    is_pinned?: boolean
    source_files?: string[]
  }>
  resolved_versions: string[]
  status: string
  reasons: string[]
  related_findings?: Array<{
    rule_name?: string | null
    severity?: string | null
    status?: string | null
    message?: string | null
    left_component?: string | null
    right_component?: string | null
    confidence?: number | null
    evidence?: Record<string, unknown>
  }>
}

export interface DependencyGovernanceResult {
  workflow_id: number
  branch?: string | null
  days: number
  matrix: DependencyGovernanceRow[]
  upgrade_candidates: Array<{
    component_name: string
    current_versions: string[]
    min_version?: string | null
    max_version?: string | null
    approved_versions: string[]
    reason: string
    suggested_action: string
    related_findings?: DependencyGovernanceRow['related_findings']
  }>
  exemptions: Array<{
    id: string
    scope_type: string
    scope_value: string
    reason: string
    approved_by: string
    rule?: string
    created_at?: string
    expires_at?: string
    active?: boolean
  }>
  baseline_history?: Array<{
    id: string
    component_name: string
    changed_by: string
    changed_at: string
    changed_fields: string[]
    before?: Record<string, unknown> | null
    after?: Record<string, unknown> | null
    approval?: {
      request_id?: string
      requested_by?: string
      requested_at?: string
      reviewed_by?: string
      reviewed_at?: string
      review_note?: string | null
      decision?: string
    } | null
  }>
  pending_baseline_approvals?: Array<{
    id: string
    component_name: string
    payload: {
      component_name: string
      component_category?: string | null
      approved_versions?: string[]
      min_version?: string | null
      max_version?: string | null
      notes?: string | null
      is_active?: boolean
      workflow_id?: number | null
    }
    requested_by: string
    requested_at: string
    status: string
    reviewed_by?: string | null
    reviewed_at?: string | null
    review_note?: string | null
  }>
  latest_declared?: {
    commit_sha?: string
    generated_at?: string | null
  } | null
  latest_resolved?: {
    commit_sha?: string
    generated_at?: string | null
  } | null
  latest_preflight?: {
    id: number
    status: string
    commit_sha?: string
    created_at?: string | null
    findings_count: number
  } | null
  python_version_findings?: DependencyGovernanceRow['related_findings']
}

export const getDependencyGovernance = async (
  workflowId: number,
  branch?: string,
  days = 90,
): Promise<DependencyGovernanceResult> => {
  const response = await api.get<DependencyGovernanceResult>(
    '/release-management/third-party/dependency-governance',
    { params: { workflow_id: workflowId, branch, days } },
  )
  return response.data
}

export const backfillPythonConstraints = async (params: {
  workflow_id?: number
  days?: number
  limit?: number
} = {}) => {
  const response = await api.post<{
    candidates: number
    updated: number
    recomputed: number
    skipped: number
    failed: number
    error?: string | null
  }>('/release-management/third-party/backfill-python-constraints', null, {
    params,
  })
  return response.data
}

export const exportDependencyGovernance = async (params: {
  workflow_id: number
  branch?: string
  days?: number
  format: 'xlsx' | 'pdf'
}): Promise<Blob> => {
  const response = await api.get('/release-management/third-party/dependency-governance/export', {
    params,
    responseType: 'blob' as const,
  })
  return response.data as Blob
}

export const rollbackBaselineHistory = async (historyId: string) => {
  const response = await api.post(
    `/release-management/third-party/baseline-history/${historyId}/rollback`,
  )
  return response.data
}

export const createBaselineApproval = async (data: {
  component_name: string
  component_category?: string | null
  approved_versions: string[]
  min_version?: string | null
  max_version?: string | null
  notes?: string | null
  is_active: boolean
  workflow_id?: number
}) => {
  const response = await api.post(
    '/release-management/third-party/baseline-approvals',
    data,
  )
  return response.data
}

export const approveBaselineApproval = async (
  requestId: string,
  reviewNote?: string,
) => {
  const response = await api.post(
    `/release-management/third-party/baseline-approvals/${requestId}/approve`,
    { review_note: reviewNote || null },
  )
  return response.data
}

export const rejectBaselineApproval = async (
  requestId: string,
  reviewNote?: string,
) => {
  const response = await api.post(
    `/release-management/third-party/baseline-approvals/${requestId}/reject`,
    { review_note: reviewNote || null },
  )
  return response.data
}

export interface BaselineSubscription {
  id: string
  component_name?: string | null
  workflow_id?: number | null
  emails: string[]
  created_by?: string
  created_at?: string
}

export const getBaselineSubscriptions = async (): Promise<BaselineSubscription[]> => {
  const response = await api.get<BaselineSubscription[]>(
    '/release-management/third-party/baseline-subscriptions',
  )
  return response.data
}

export const createBaselineSubscription = async (data: {
  component_name?: string | null
  workflow_id?: number | null
  emails: string[]
}): Promise<BaselineSubscription> => {
  const response = await api.post<BaselineSubscription>(
    '/release-management/third-party/baseline-subscriptions',
    data,
  )
  return response.data
}

export const deleteBaselineSubscription = async (id: string) => {
  const response = await api.delete(
    `/release-management/third-party/baseline-subscriptions/${id}`,
  )
  return response.data
}

export const archiveDependencyGovernance = async (params: {
  workflow_id: number
  branch?: string
  days?: number
  format?: 'xlsx' | 'pdf'
}) => {
  const response = await api.post<{
    path: string
    filename: string
    size_bytes: number
    format: string
  }>('/release-management/third-party/dependency-governance/archive', null, {
    params,
  })
  return response.data
}

export interface ThirdPartyModuleOverview {
  workflow_id: number
  workflow_name: string
  branch?: string | null
  days: number
  generated_at: string
  health: {
    total_runs: number
    success_runs: number
    failure_runs: number
    success_rate: number | null
    avg_duration_seconds: number | null
    latest_image_size: number | null
    latest_duration_seconds: number | null
    duration_inconsistent_runs: number
    preflights: number
    preflight_pass: number
    preflight_warn: number
    preflight_block: number
  }
  latest_run?: {
    id: number
    github_run_id: number
    status: string
    branch?: string | null
    commit_sha?: string | null
    created_at?: string | null
    image_size_bytes?: number | null
  } | null
  latest_preflight?: {
    id: number
    status: string
    commit_sha?: string
    created_at?: string | null
    findings_count: number
  } | null
  latest_snapshot?: {
    commit_sha?: string
    phase?: string
    generated_at?: string | null
    completeness?: number | null
  } | null
  latest_sync?: {
    id: number
    task_type?: string | null
    status?: string | null
    progress?: number | null
    total_items?: number | null
    processed_items?: number | null
    collected_items?: number | null
    started_at?: string | null
    completed_at?: string | null
    error_message?: string | null
  } | null
  todo_items?: Array<{
    type: string
    severity: string
    title: string
    description?: string | null
    target: string
    component?: string | null
    run_id?: number | null
  }>
  todo_counts?: Record<string, number>
  dependency: {
    matrix_total: number
    matrix_status: Record<string, number>
    out_of_baseline: number
    upgrade_candidates: number
    pending_approvals: number
    baseline_total: number
    baseline_active: number
    exemption_total: number
    exemption_active: number
  }
  ai_evaluation?: {
    id: number
    trust_score: number | null
    trust_level?: string | null
    production_ready?: boolean
    run_count: number
    llm_model?: string | null
    generated_by?: string | null
    generated_at?: string | null
    period_start?: string | null
    period_end?: string | null
  } | null
}

export const getThirdPartyModuleOverview = async (
  workflowId: number,
  branch?: string,
  days = 30,
): Promise<ThirdPartyModuleOverview> => {
  const response = await api.get<ThirdPartyModuleOverview>(
    '/release-management/third-party/module-overview',
    { params: { workflow_id: workflowId, branch, days } },
  )
  return response.data
}
