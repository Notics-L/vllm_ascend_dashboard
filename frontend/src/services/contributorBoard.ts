/**
 * Contributor Board API Service
 */
import api from './api'

// ==================== 分类统计 ====================

export interface ClassificationSummary {
  total_commits: number
  type_distribution: Record<string, number>
  type_percentage: Record<string, number>
  chip_specific_count: number
  module_hotspot: Record<string, number>
}

/**
 * 获取提交分类统计摘要
 */
export const getClassificationSummary = async (params?: { repo_name?: string | null }) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.get<ClassificationSummary>('/contributor-board/commits/classifications', { params: queryParams })
  return response.data
}

// ==================== 构建优化统计 ====================

export interface BuildOptimizationStats {
  total_evaluations: number
  skipped_builds: number
  reduced_builds: number
  full_builds: number
  avg_saving_percent: number
  by_type: Record<string, number>
}

/**
 * 获取构建优化统计
 */
export const getBuildOptimizationStats = async (params?: { repo_name?: string | null }) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.get<BuildOptimizationStats>('/contributor-board/builds/stats', { params: queryParams })
  return response.data
}

// ==================== 构建计划 ====================

export interface BuildPlan {
  id: number | null
  pr_number: number
  commit_sha: string
  commit_type: string
  build_type: string
  chips: string[] | null
  os_list: string[] | null
  cache_strategy: string | null
  estimated_saving_percent: number
  actual_execution: boolean
  reasoning: string | null
  files_changed: string[] | null
  created_at: string | null
}

/**
 * 获取构建计划列表
 */
export const getBuildPlans = async (params?: {
  repo_name?: string | null
  build_type?: string | null
  commit_type?: string | null
  created_after?: string | null
  created_before?: string | null
  limit?: number
  offset?: number
}) => {
  const queryParams: Record<string, unknown> = {
    limit: params?.limit ?? 20,
    offset: params?.offset ?? 0,
  }
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  if (params?.build_type) queryParams.build_type = params.build_type
  if (params?.commit_type) queryParams.commit_type = params.commit_type
  if (params?.created_after) queryParams.created_after = params.created_after
  if (params?.created_before) queryParams.created_before = params.created_before
  const response = await api.get<{ plans: BuildPlan[]; total: number }>('/contributor-board/builds/plans', { params: queryParams })
  return response.data
}

export const getBuildFilterOptions = async (params?: { repo_name?: string | null }) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.get<{ commit_types: string[]; build_types: string[] }>('/contributor-board/builds/filter_options', { params: queryParams })
  return response.data
}

/**
 * 评估构建计划
 */
export const evaluateBuild = async (
  prNumber: number,
  commitMessage?: string,
  filesChanged?: string[]
) => {
  const body: Record<string, unknown> = { pr_number: prNumber }
  if (commitMessage) body.commit_message = commitMessage
  if (filesChanged) body.files_changed = filesChanged
  const response = await api.post<BuildPlan>('/contributor-board/builds/evaluate', body)
  return response.data
}

// ==================== 总览统计 ====================

export interface OverviewStats {
  total_contributors: number
  community_contributors: number
  total_commits_classified: number
  classification_distribution: Record<string, number>
  quadrant_distribution: Record<string, number>
  build_optimization_stats: BuildOptimizationStats
  top_contributors: unknown[]
  last_synced_at: string | null
}

/**
 * 获取总览统计
 */
export const getOverviewStats = async () => {
  const response = await api.get<OverviewStats>('/contributor-board/stats/overview')
  return response.data
}

// ==================== 贡献者看板（四象限） ====================

export interface Contributor {
  id: number
  github_id: number
  login: string
  avatar_url: string | null
  email: string | null
  name: string | null
  is_community: boolean
  role_types: string[] | null
  company: string | null
  first_contribution_at: string | null
  last_contribution_at: string | null
}

export interface QuadrantPoint {
  login: string
  avatar_url: string | null
  contribution_score: number
  error_score: number
  y_value: number
  y_axis_type: string
  quadrant: 'INCENTIVE' | 'IMPROVE' | 'ENCOURAGE' | 'REPLACE'
  role_label: string
  merged_pr_count: number
  is_community: boolean
  color: string
  company?: string | null
  primary_email?: string | null
  is_bot?: boolean
}

export interface QuadrantData {
  points: QuadrantPoint[]
  quad_x: number
  quad_y: number
  y_axis_type: string
  repo_name: string | null
  period_start: string | null
  period_end: string | null
  total_count: number
  quadrant_counts: Record<string, number>
  last_synced_at?: string | null
}

export interface ContributorDetail {
  id: number
  github_id: number
  login: string
  avatar_url: string | null
  email: string | null
  name: string | null
  is_community: boolean
  role_types: string[] | null
  company: string | null
  employee_id: string | null
  first_contribution_at: string | null
  last_contribution_at: string | null
  merged_pr_count: number
  pending_pr_count: number
  code_additions: number
  code_deletions: number
  review_count: number
  approval_count: number
  contribution_score: number
  error_score: number
  quadrant: string | null
  emails?: string[]
  is_bot?: boolean
  ci_failure_count?: number
  first_review_hours_avg?: number | null
  merge_hours_avg?: number | null
  ci_duration_hours_avg?: number | null
}

export interface RankingItem {
  login: string
  avatar_url: string | null
  score: number
  rank: number
  merged_pr_count: number
  pending_pr_count: number
  code_additions: number
  code_deletions: number
  review_count: number
  approval_count: number
  contribution_score: number
  error_score: number
  commit_count: number
  dynamic_quadrant: string | null
  role_label: string | null
  employee_id: string | null
  company?: string | null
  primary_email?: string | null
  is_bot?: boolean
  contributor_type?: 'author' | 'reviewer'
}

export interface ContributorRanking {
  role_type: string
  rankings: RankingItem[]
  total: number
  repo_name: string | null
  last_synced_at?: string | null
}

export interface TrendPoint {
  date: string
  merged_pr_count: number
  code_additions: number
  code_deletions: number
  review_count: number
  contribution_score: number
  error_score: number
}

export interface ContributorTrend {
  login: string
  points: TrendPoint[]
  period_start: string | null
  period_end: string | null
}

/**
 * 获取四象限数据
 */
export const getQuadrantData = async (
  params?: { repo_name?: string | null; y_axis_type?: string }
) => {
  const response = await api.get<QuadrantData>('/contributor-board/quadrant', { params })
  return response.data
}

/**
 * 获取贡献者列表
 */
export const getContributors = async (
  params?: {
    role_type?: string
    search?: string
    limit?: number
    offset?: number
  }
) => {
  const response = await api.get<{ contributors: Contributor[]; total: number }>(
    '/contributor-board/contributors', { params }
  )
  return response.data
}

/**
 * 获取贡献者详情
 */
export const getContributorDetail = async (login: string, days: number = 30) => {
  const response = await api.get<ContributorDetail>(
    `/contributor-board/contributors/${login}`,
    { params: { days } }
  )
  return response.data
}

/**
 * 获取排行榜（完全复用 PR 流水线贡献者数据）
 *
 * @param type 'author'=贡献者（作者），'reviewer'=评审人，'all'=全部
 * @param days 统计时间窗（天），默认 30 与 PR 流水线一致
 */
export const getRanking = async (
  type: string = 'author',
  limit: number = 20,
  params?: {
    repo_name?: string | null
    sort_by?: string | null
    sort_order?: string
    offset?: number
    quadrant?: string | null
    y_axis_type?: string | null
    days?: number
    search?: string
    sort_rules?: Array<{ field: string; order: string }>
  }
) => {
  const sortRules = params?.sort_rules?.length
    ? JSON.stringify(params.sort_rules)
    : undefined
  const response = await api.get<ContributorRanking>('/contributor-board/ranking', {
    params: {
      ...params,
      sort_rules: sortRules,
      type,
      limit,
      offset: params?.offset ?? 0,
      days: params?.days ?? 30,
    },
  })
  return response.data
}

/**
 * 获取贡献者趋势数据
 */
export const getContributorTrend = async (
  login: string,
  params?: { period_start?: string; period_end?: string }
) => {
  const response = await api.get<ContributorTrend>(
    `/contributor-board/contributors/${login}/trend`, { params }
  )
  return response.data
}

interface AnalysisDataSummary extends Record<string, unknown> {
  ai_model?: string
  ai_prompt?: string
  ai_analysis?: string
}

export interface SyncRecord {
  id: number
  repo_name: string | null
  sync_type: string
  status: string
  since_date: string | null
  until_date: string | null
  contributors_synced: number
  commits_classified: number
  total_prs_scanned: number
  build_plans_created: number
  errors: string[]
  duration_seconds: number
  synced_at: string | null
  progress_percent: number
  progress_message: string | null
  heartbeat_at?: string | null
  lease_expires_at?: string | null
  trigger_source: string
  started_at: string | null
  completed_at: string | null
  created_at: string
}

/**
 * 触发同步贡献者数据
 */
export const syncContributors = async (
  params?: {
    sinceDate?: string
    untilDate?: string
    fullResync?: boolean
    repoName?: string
  }
) => {
  const body: Record<string, unknown> = {
    since_date: params?.sinceDate,
    until_date: params?.untilDate,
    full_resync: params?.fullResync ?? false,
  }
  if (params?.repoName) body.repo_name = params.repoName
  const response = await api.post('/contributor-board/sync/contributors', body)
  return response.data
}

/**
 * 获取同步任务状态
 */
export const getSyncStatus = async (recordId: number) => {
  const response = await api.get<SyncRecord>(`/contributor-board/sync/status/${recordId}`)
  return response.data
}

/**
 * 取消/终止同步任务
 */
export const cancelSync = async (recordId: number) => {
  const response = await api.post(`/contributor-board/sync/status/${recordId}/cancel`)
  return response.data
}

/**
 * 一键清空贡献者模块的采集数据（排行榜 / 四象限 / 详情页图表 / 热力图 / 时间线）
 * 返回 { cleared: boolean, message: string, counts: Record<string, number> }
 */
export const clearSyncData = async () => {
  const response = await api.post('/contributor-board/sync/clear-data')
  return response.data
}

/**
 * 独立补录日度明细（daily_prs + daily_commits），不碰 contributor_profiles
 */
export const triggerDailyBackfill = async (params: {
  full_resync?: boolean
  since_date?: string | null
  until_date?: string | null
  repo_name?: string | null
}) => {
  const body: Record<string, unknown> = {
    full_resync: params.full_resync ?? false,
  }
  if (params.since_date) body.since_date = params.since_date
  if (params.until_date) body.until_date = params.until_date
  if (params.repo_name) body.repo_name = params.repo_name
  const response = await api.post('/contributor-board/sync/daily-backfill', body)
  return response.data as { record_id: number; [key: string]: unknown }
}

/**
 * 获取同步历史记录
 */
export const getSyncHistory = async (params?: {
  repo_name?: string | null
  status?: string | null
  limit?: number
  offset?: number
}) => {
  const queryParams: Record<string, unknown> = {
    limit: params?.limit ?? 20,
    offset: params?.offset ?? 0,
  }
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  if (params?.status) queryParams.status = params.status
  const response = await api.get<{ records: SyncRecord[]; total: number }>('/contributor-board/sync/history', { params: queryParams })
  return response.data
}

/**
 * 获取同步统计摘要
 */
export const getSyncSummary = async (params?: { repo_name?: string | null }) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.get<SyncSummary>('/contributor-board/sync/summary', { params: queryParams })
  return response.data
}

export interface SyncSummary {
  total_syncs: number
  completed_count: number
  failed_count: number
  running_count: number
  cancelled_count: number
  total_contributors: number
  total_commits: number
  total_build_plans: number
  total_prs_scanned: number
  last_sync_at: string | null
  last_sync_status: string | null
}

// ==================== 贡献者统计（与 PR 流水线贡献者 Tab 一致）====================

export interface RoleStats {
  /** 贡献者（作者）人数 */
  developer_count: number
  /** 评审人人数 */
  reviewer_count: number
  /** [deprecated] 不再使用，保留字段以兼容 */
  maintainer_count?: number
  total_pr: number
  total_code_lines: number
  total_reviews: number
  total_approvals: number
}

export interface ModuleHotspotItem {
  module: string
  count: number
  percentage: number
  contributors: number
}

export interface ModuleHotspotResponse {
  modules: ModuleHotspotItem[]
  total_changes: number
  repo_name: string | null
  period_start: string | null
  period_end: string | null
}

/**
 * 获取角色维度统计
 */
export const getRoleStats = async (params?: { repo_name?: string | null; days?: number }) => {
  const response = await api.get<RoleStats>('/contributor-board/stats/roles', { params })
  return response.data
}

/**
 * 获取模块热点统计
 */
export const getModuleHotspot = async (params?: { repo_name?: string | null; period_start?: string | null; period_end?: string | null }) => {
  const response = await api.get<ModuleHotspotResponse>('/contributor-board/stats/module_hotspot', { params })
  return response.data
}

/**
 * 获取可选仓库列表
 */
export const getReposList = async () => {
  const response = await api.get<{ repos: string[] }>('/contributor-board/repos/list')
  return response.data
}

/**
 * 获取指定角色的排行榜
 */
export const getRoleRanking = async (
  roleType: string = 'developer',
  limit: number = 10
) => {
  const response = await api.get<ContributorRanking>(
    `/contributor-board/ranking/roles/${roleType}`,
    { params: { limit } }
  )
  return response.data
}

// ==================== 策略引擎 ====================

export interface PolicyItem {
  action: string
  severity: 'info' | 'warning' | 'critical'
  execution: 'auto' | 'suggestion' | 'alert'
  description: string
  reason: string
  impact_level: string
}

export interface PolicyResult {
  login: string
  quadrant: string
  contribution_score: number
  error_score: number
  policies: PolicyItem[]
  has_critical: boolean
  has_warning: boolean
  evaluated_at: string | null
  auto_count: number
  suggestion_count: number
  alert_count: number
}

export const getContributorPolicy = async (login: string) => {
  const response = await api.get<PolicyResult>(
    `/contributor-board/contributors/${login}/policy`
  )
  return response.data
}

// ==================== 扩展趋势 ====================

export interface CommitTrendPoint {
  date: string
  merged_pr_count: number
  code_additions: number
  code_deletions: number
}

export interface ReviewTrendPoint {
  date: string
  review_count: number
  approval_count: number
}

export interface ScoreTrendPoint {
  date: string
  contribution_score: number
  error_score: number
}

export interface ExtendedTrend {
  login: string
  commit_trend: CommitTrendPoint[]
  review_trend: ReviewTrendPoint[]
  score_trend: ScoreTrendPoint[]
}

export const getExtendedTrend = async (
  login: string,
  params?: { period_start?: string; period_end?: string }
) => {
  const response = await api.get<ExtendedTrend>(
    `/contributor-board/contributors/${login}/trend/extended`, { params }
  )
  return response.data
}

// ==================== 权重维度配置 ====================

type WeightKey = keyof ScoringWeightsConfig

export interface WeightDimensionConfig {
  key: WeightKey
  label: string
  min: number
  max: number
  step: number
}

// 7 维权重维度配置 — 键名严格对齐后端 scoring_engine.DEFAULT_WEIGHTS（合计 100）
// 量纲：绝对分值（0-100 分制），默认值与 DEFAULT_WEIGHTS 一致；max 统一 50 便于调节
export const WEIGHT_DIMENSIONS: WeightDimensionConfig[] = [
  { key: 'commit_count', label: '提交数', min: 0, max: 50, step: 1 },
  { key: 'code_files', label: '代码文件', min: 0, max: 50, step: 1 },
  { key: 'doc_files', label: '文档文件', min: 0, max: 50, step: 1 },
  { key: 'pr_merged_rate', label: 'PR 合并率', min: 0, max: 50, step: 1 },
  { key: 'pr_total', label: 'PR 总量', min: 0, max: 50, step: 1 },
  { key: 'active_days_90', label: '活跃天数（近90天）', min: 0, max: 50, step: 1 },
  { key: 'span_days', label: '贡献持续期', min: 0, max: 50, step: 1 },
]

export const WEIGHT_LABELS: Record<WeightKey, string> = Object.fromEntries(
  WEIGHT_DIMENSIONS.map(d => [d.key, d.label])
) as Record<WeightKey, string>

// ==================== 方法标签和颜色 ====================

export const METHOD_CONFIG: Record<string, { label: string; color: string; emoji: string }> = {
  auto: { label: '自动算权', color: 'blue', emoji: '📊' },
  ai: { label: 'AI 评权', color: 'purple', emoji: '🤖' },
  manual: { label: '手动设置', color: 'default', emoji: '✏️' },
}

// ==================== 设置 ====================

export interface QuaddrantYAxisConfig {
  y_axis_type: string
}

/** 归一化权重：将原始倍数量纲值归一化为总和为 1 的比例 */
export function normalizeWeights(weights: Record<string, number>): Record<string, number> {
  const entries = Object.entries(weights)
  const total = entries.reduce((sum, [, v]) => sum + v, 0)
  if (total <= 0) {
    const n = entries.length
    return Object.fromEntries(entries.map(([k]) => [k, Number((1 / n).toFixed(4))]))
  }
  const result: Record<string, number> = {}
  for (const [k, v] of entries) {
    result[k] = Number((v / total).toFixed(4))
  }
  return result
}

/** 贡献者 7 维权重配置，键名对齐后端 scoring_engine.DEFAULT_WEIGHTS，合计应≈100 */
export interface ScoringWeightsConfig {
  commit_count: number
  code_files: number
  doc_files: number
  pr_merged_rate: number
  pr_total: number
  active_days_90: number
  span_days: number
}

export interface RoleThresholdsConfig {
  star_threshold: number
  active_threshold: number
  max_error_score: number
}

export interface ContributorBoardSettings {
  quadrant_config: QuaddrantYAxisConfig
  scoring_weights: ScoringWeightsConfig
  role_thresholds: RoleThresholdsConfig
}

export const getContributorBoardSettings = async () => {
  const response = await api.get<ContributorBoardSettings>('/contributor-board/settings')
  return response.data
}

export const updateQuadrantConfig = async (y_axis_type: string) => {
  const response = await api.put('/contributor-board/settings/quadrant', { y_axis_type })
  return response.data
}

export const updateScoringWeights = async (weights: ScoringWeightsConfig) => {
  const response = await api.put('/contributor-board/settings/scoring_weights', weights)
  return response.data
}

export const updateRoleThresholds = async (thresholds: RoleThresholdsConfig) => {
  const response = await api.put('/contributor-board/settings/role_thresholds', thresholds)
  return response.data
}

/**
 * 触发重算所有贡献者分数
 */
export const recalculateScores = async (params?: { repo_name?: string | null }) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.post('/contributor-board/settings/recalculate_scores', null, { params: queryParams })
  return response.data
}

export interface ContributorSyncScheduleConfig {
  full_cron: string
  incremental_interval_minutes: number
  enabled: boolean
}

export const getSyncSchedule = async () => {
  const response = await api.get<ContributorSyncScheduleConfig>('/contributor-board/settings/sync-schedule')
  return response.data
}

export const updateSyncSchedule = async (config: Partial<ContributorSyncScheduleConfig>) => {
    const response = await api.put<ContributorSyncScheduleConfig>('/contributor-board/settings/sync-schedule', config)
  return response.data
}

// ==================== 贡献者详情页增强 ====================

// --- 热力图 ---

export interface HeatmapDataPoint {
  date: string
  commit_count: number
  weekDay: number
}

export interface ContributorHeatmap {
  login: string
  heatmap_data: HeatmapDataPoint[]
}

export const getContributorHeatmap = async (
  login: string,
  params?: { repo_name?: string | null; years?: number }
) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  if (params?.years) queryParams.years = params.years
  const response = await api.get<ContributorHeatmap>(
    `/contributor-board/contributors/${login}/heatmap`, { params: queryParams }
  )
  return response.data
}

// --- 模块+类型分布 ---

export interface ModuleDistributionItem {
  module: string
  commit_count: number
  code_additions: number
  code_deletions: number
}

export interface TypeDistributionItem {
  commit_type: string
  count: number
}

export interface ContributorDistribution {
  login: string
  modules: ModuleDistributionItem[]
  type_distribution: TypeDistributionItem[]
}

export const getContributorDistribution = async (
  login: string,
  params?: { repo_name?: string | null }
) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.get<ContributorDistribution>(
    `/contributor-board/contributors/${login}/distribution`, { params: queryParams }
  )
  return response.data
}

// --- 提交时间线 ---

export interface TimelineCommitItem {
  commit_hash: string
  message: string
  classification: string
  module: string
  committed_at: string | null
  files_changed: number
  code_additions: number
  code_deletions: number
}

export interface ContributorTimeline {
  login: string
  commits: TimelineCommitItem[]
}

export const getContributorTimeline = async (
  login: string,
  params?: { limit?: number }
) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.limit) queryParams.limit = params.limit
  const response = await api.get<ContributorTimeline>(
    `/contributor-board/contributors/${login}/timeline`, { params: queryParams }
  )
  return response.data
}

// ==================== 评分权重版本管理 ====================

export interface ScoringVersion {
  id: number
  version: string
  repo_name: string | null
  weights: Record<string, number>
  method: 'manual' | 'auto' | 'ai'
  status: 'draft' | 'active' | 'archived'
  data_summary: AnalysisDataSummary | null
  ai_prompt: string | null
  ai_response: string | null
  ai_model: string | null
  confidence_score: number | null
  description: string | null
  created_at: string
  created_by: string | null
  activated_at: string | null
  activated_by: string | null
}

export interface VersionCompareResult {
  version_a: ScoringVersion
  version_b: ScoringVersion
  weight_diff: Record<string, { from: number; to: number; change: number; change_pct: number }>
  score_impact: { quadrant_changes?: Array<{ login: string; from: string; to: string }> } | null
}

export interface ScoreSnapshot {
  id: number
  version_id: number
  repo_name: string | null
  snapshot_date: string
  period_start: string | null
  period_end: string | null
  contributor_count: number
  statistics: { score_mean?: number; quadrant_distribution?: Record<string, number> } | null
  scores: Array<{ login: string; score: number; error_score: number; quadrant: string }>
  created_at: string
  created_by: string | null
  description: string | null
}

export interface ScoreUpdateAudit {
  id: number
  action: string
  version_id: number | null
  snapshot_id: number | null
  repo_name: string | null
  details: Record<string, unknown> | null
  summary: string | null
  weight_diff: VersionCompareResult['weight_diff'] | null
  max_weight_shift: number | null
  created_at: string
  created_by: string | null
}

export const getActiveScoringVersion = async (params?: { repo_name?: string | null }) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.get<ScoringVersion | null>('/contributor-board/settings/scoring/versions/active', { params: queryParams })
  return response.data
}

export const listScoringVersions = async (params?: {
  repo_name?: string | null
  status?: string | null
  skip?: number
  limit?: number
}) => {
  const queryParams: Record<string, unknown> = {
    skip: params?.skip ?? 0,
    limit: params?.limit ?? 50,
  }
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  if (params?.status) queryParams.status = params.status
  const response = await api.get<{ versions: ScoringVersion[]; total: number }>('/contributor-board/settings/scoring/versions', { params: queryParams })
  return response.data
}

export const getScoringVersion = async (versionId: number) => {
  const response = await api.get<ScoringVersion | null>(`/contributor-board/settings/scoring/versions/${versionId}`)
  return response.data
}

export const createScoringVersion = async (body: {
  method: string
  weights: Record<string, number>
  data_summary?: AnalysisDataSummary | null
  confidence_score?: number | null
  ai_prompt?: string | null
  ai_response?: string | null
  ai_model?: string | null
  description?: string | null
  repo_name?: string | null
  apply_immediately?: boolean
}) => {
  const response = await api.post<ScoringVersion>('/contributor-board/settings/scoring/versions', body)
  return response.data
}

export const applyScoringVersion = async (versionId: number) => {
  const response = await api.post<ScoringVersion>(`/contributor-board/settings/scoring/versions/${versionId}/apply`)
  return response.data
}

export const rollbackScoringVersion = async (versionId: number) => {
  const response = await api.post<ScoringVersion>(`/contributor-board/settings/scoring/versions/${versionId}/rollback`)
  return response.data
}

export const compareScoringVersions = async (versionIdA: number, versionIdB: number) => {
  const response = await api.get<VersionCompareResult>(
    '/contributor-board/settings/scoring/versions/compare',
    { params: { version_id_a: versionIdA, version_id_b: versionIdB } }
  )
  return response.data
}

export const calculateAutoWeights = async (params?: { repo_name?: string | null }) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.post<AutoWeightsResult>('/contributor-board/settings/scoring/auto-evaluate', null, { params: queryParams })
  return response.data
}

export const aiAnalyzeWeights = async (params?: { repo_name?: string | null; model?: string | null; provider?: string | null }) => {
  const queryParams: Record<string, unknown> = {}
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  if (params?.model) queryParams.model = params.model
  if (params?.provider) queryParams.provider = params.provider
  const response = await api.post<AutoWeightsResult>('/contributor-board/settings/scoring/ai-evaluate', null, { params: queryParams })
  return response.data
}



export const exportPdfByVersion = async (versionId: number) => {
  const response = await api.get('/contributor-board/settings/scoring/snapshots/export/pdf', {
    params: { version_id: versionId },
    responseType: 'blob',
  })
  return response.data
}

export interface AutoWeightsResult {
  weights: Record<string, number>
  confidence: number
  data_summary: AnalysisDataSummary
  version_id?: number | null
}

export const listScoreSnapshots = async (params?: {
  repo_name?: string | null
  skip?: number
  limit?: number
}) => {
  const queryParams: Record<string, unknown> = {
    skip: params?.skip ?? 0,
    limit: params?.limit ?? 50,
  }
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.get<{ snapshots: ScoreSnapshot[]; total: number }>('/contributor-board/settings/scoring/snapshots', { params: queryParams })
  return response.data
}

export const getScoreSnapshot = async (snapshotId: number) => {
  const response = await api.get<ScoreSnapshot | null>(`/contributor-board/settings/scoring/snapshots/${snapshotId}`)
  return response.data
}

export const generateScoreSnapshot = async (versionId: number) => {
  const response = await api.post<ScoreSnapshot | null>(
    '/contributor-board/settings/scoring/snapshots/generate',
    null,
    { params: { version_id: versionId } }
  )
  return response.data
}

export const listScoreAuditLogs = async (params?: {
  repo_name?: string | null
  skip?: number
  limit?: number
}) => {
  const queryParams: Record<string, unknown> = {
    skip: params?.skip ?? 0,
    limit: params?.limit ?? 100,
  }
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  const response = await api.get<{ audits: ScoreUpdateAudit[]; total: number }>('/contributor-board/settings/scoring/audit-log', { params: queryParams })
  return response.data
}

// ==================== AI 综合分析报表 ====================

export interface AIReportGenerateRequest {
  report_type: 'quarterly' | 'monthly' | 'custom' | 'adhoc'
  period_start?: string | null
  period_end?: string | null
  repo_name?: string | null
  model?: string | null
  provider?: string | null
  include_individual_evaluations?: boolean
}

export interface AIReportListItem {
  id: number
  report_name: string
  report_type: string | null
  period_start: string | null
  period_end: string | null
  generated_at: string
  generated_by: string | null
  generation_source: string | null
  weight_version_id: number | null
  llm_model: string | null
  executive_summary: string | null
  confidence_overall: number | null
  repo_name: string | null
  created_at: string
}

export interface AIReportListResponse {
  reports: AIReportListItem[]
  total: number
}

/** 结构化分析维度：量化指标 + markdown/纯文本正文 */
export interface AIAnalysisDimension {
  metrics: Record<string, unknown>
  content: string
}

/** Top 贡献者逐条量化明细 + AI 客观评价 */
export interface AITopContributor {
  login: string
  score: number
  quadrant: string
  pr_merged?: number | null
  commit_count?: number | null
  evaluation?: string
}

export interface AIReportDetail {
  id: number
  report_name: string
  report_type: string | null
  period_start: string | null
  period_end: string | null
  generated_at: string
  generated_by: string | null
  generation_source: string | null
  weight_version_id: number | null
  llm_model: string | null
  executive_summary: string | null
  // ===== 结构化 5 维（新） =====
  team_health?: AIAnalysisDimension | null
  core_contributors?: AIAnalysisDimension | null
  new_contributors?: AIAnalysisDimension | null
  improvement_areas?: AIAnalysisDimension | null
  top_contributors?: AITopContributor[] | null
  risk_level?: 'low' | 'medium' | 'high' | string | null
  // ===== 兼容字段（旧前端） =====
  quadrant_analysis?: { summary?: string; quadrants?: Record<string, number>; total?: number; trends?: { period: string; distribution: Record<string, number> }[] } | null
  individual_evaluations?: Array<Record<string, unknown>> | null
  recommendations?: Array<{ description?: string; title?: string } | string> | null
  confidence_overall?: number | null
  report_content?: string | null
  quality_status?: string | null
  quality_issues?: string[] | null
  report_source?: string | null
  attempts?: number | null
  report_file_url?: string | null
  schedule_cron?: string | null
  enabled: boolean
  repo_name: string | null
  share_token?: string | null
  created_at: string
  updated_at?: string | null
}

export const generateAIReport = async (request: AIReportGenerateRequest) => {
  const response = await api.post<AIReportListItem>('/contributor-board/settings/reports/ai/generate', request)
  return response.data
}

export const listAIReports = async (params?: {
  repo_name?: string | null
  report_type?: string | null
  skip?: number
  limit?: number
}) => {
  const queryParams: Record<string, unknown> = {
    skip: params?.skip ?? 0,
    limit: params?.limit ?? 50,
  }
  if (params?.repo_name) queryParams.repo_name = params.repo_name
  if (params?.report_type) queryParams.report_type = params.report_type
  const response = await api.get<AIReportListResponse>('/contributor-board/settings/reports/ai', { params: queryParams })
  return response.data
}

export const getAIReportDetail = async (reportId: number) => {
  const response = await api.get<AIReportDetail>(`/contributor-board/settings/reports/ai/${reportId}`)
  return response.data
}

export const exportAIReportPdf = async (reportId: number) => {
  const response = await api.get(`/contributor-board/settings/reports/ai/${reportId}/pdf`, {
    responseType: 'blob',
  })
  return response.data
}

export interface ComprehensivePdfParams {
  repo_name?: string | null
  period_start?: string | null
  period_end?: string | null
  top_n?: number
  quadrant_filter?: string | null
}

/** 导出综合 PDF 分析报告（含 AI 逐人评价 + 决策建议） */
export const exportComprehensivePdf = async (params: ComprehensivePdfParams) => {
  const queryParams: Record<string, unknown> = {}
  if (params.repo_name) queryParams.repo_name = params.repo_name
  if (params.period_start) queryParams.period_start = params.period_start
  if (params.period_end) queryParams.period_end = params.period_end
  if (params.top_n) queryParams.top_n = params.top_n
  if (params.quadrant_filter) queryParams.quadrant_filter = params.quadrant_filter
  const response = await api.post('/contributor-board/settings/reports/comprehensive-pdf', null, {
    params: queryParams,
    responseType: 'blob',
  })
  return response.data
}
