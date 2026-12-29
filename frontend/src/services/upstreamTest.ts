import api from './api'

export interface StatusSummary {
  total: number
  passed: number
  failed: number
  skipped: number
  unknown: number
}

export interface CategoryCount {
  category: string
  count: number
}

export interface CiRun {
  id: number | null
  run_number: number | null
  event: string | null
  status: string | null
  conclusion: string | null
  branch: string | null
  created_at: string | null
  updated_at: string | null
  html_url: string | null
}

export interface FailureReason {
  reason: string
  count: number
}

export interface UpstreamTestsStat {
  available: boolean
  repo?: string
  ref?: string | null
  // 统计时实际使用的 vLLM commit 与目录树（ref 解析一次后缓存复用）
  version?: string | null
  commit_sha?: string | null
  tree_sha?: string | null
  cache_hit?: boolean
  count?: number | null
  truncated?: boolean
  rule?: string
  reason?: string | null
}

export interface CiSummary {
  available: boolean
  reason?: string | null
  workflow_id?: number
  workflow_name?: string
  workflow_path?: string
  workflow_url?: string
  repo_url?: string
  week_start?: string
  stats_scope?: string
  stats_start?: string
  total?: number
  scheduled_total?: number
  pr_total?: number
  succeeded?: number
  failed?: number
  cancelled?: number
  fallback_used?: boolean
  latest?: CiRun | null
  runs?: CiRun[]
  recent_scheduled?: CiRun[]
}

export interface UpstreamOverview {
  available: boolean
  has_snapshot?: boolean
  last_error?: string | null
  message?: string
  snapshot_id?: number
  fetched_at?: string | null
  stale?: boolean
  source_repo?: string
  // 部分数据源抓取失败时的告警，页面据此提示"数据不完整"
  warnings?: string[]
  weekly?: {
    file: string | null
    summary: StatusSummary
    categories: CategoryCount[]
    failure_reasons: FailureReason[]
    // 本周失败用例关联的开启中 issue 数（按 issue 去重）
    issue_count?: number
  }
  version?: {
    name: string | null
    file: string | null
    previous_name?: string | null
    summary: StatusSummary
    failure_reasons: FailureReason[]
  }
  issues?: {
    summary: Record<string, number>
    added_count?: number | null
  }
  upstream_tests?: UpstreamTestsStat
  ci?: CiSummary
}

export interface CaseRow {
  id: number
  test_path: string
  status: string
  snippet: string | null
  analysis: string | null
  category: string | null
  case_version: string | null
  removed: string | null
}

export interface IssueRow {
  id: number
  issue_number: number | null
  issue_url: string | null
  issue_title: string | null
  test_path: string | null
  impact_level: string | null
  impact: string | null
  notes: string | null
}

export interface Paged<T> {
  items: T[]
  total: number
  page: number
  page_size: number
}

export interface CaseQuery {
  scope?: 'weekly' | 'version'
  status?: string
  category?: string
  keyword?: string
  page?: number
  page_size?: number
}

export interface IssueQuery {
  state?: 'open' | 'resolved' | 'other'
  keyword?: string
  page?: number
  page_size?: number
}

export interface UpstreamLandscapeArea {
  area: string
  label: string
  files: number
  bytes: number
  avg_bytes: number
}

export interface UpstreamSubArea {
  name: string
  files: number
  bytes: number
  avg_bytes: number
}

export interface LocalCaseStatusCounts {
  total: number
  passed: number
  failed: number
  skipped: number
  unknown: number
}

export interface LocalCaseFileRow extends LocalCaseStatusCounts {
  file: string
  version: string
  removed_excluded: number
}

export interface LocalCaseAreaRow extends LocalCaseStatusCounts {
  area: string
}

export interface LocalCaseSummary {
  totals: LocalCaseStatusCounts
  files: LocalCaseFileRow[]
  areas: LocalCaseAreaRow[]
  // 未通过用例按「原因分类」聚合（已合并尾部为「其他」）
  failure_reasons?: Array<{ reason: string; count: number }>
  // 「是否已删除=是」被排除的条数
  removed_excluded: number
}

export interface UpstreamLandscape {
  available: boolean
  cached?: boolean
  message?: string
  reason?: string
  version?: string | null
  commit_sha?: string | null
  tree_sha?: string | null
  source_repo?: string
  generated_at?: string
  truncated?: boolean
  schema?: number
  totals?: { files: number; bytes: number; avg_bytes: number; areas: number }
  areas?: UpstreamLandscapeArea[]
  // 重点目录（v1 / models）按二级子目录的拆解
  sub_areas?: Record<string, UpstreamSubArea[]>
  // local/ 下全部 CSV 的执行情况汇总（排除已删除用例）
  local_tests?: LocalCaseSummary
  // 上游 issue 概况（open / resolved / other）
  issues_summary?: Record<string, number>
}

export async function getUpstreamOverview(): Promise<UpstreamOverview> {
  const { data } = await api.get<UpstreamOverview>('/upstream-test/overview')
  return data
}

export async function listUpstreamCases(params: CaseQuery): Promise<Paged<CaseRow>> {
  const { data } = await api.get<Paged<CaseRow>>('/upstream-test/cases', { params })
  return data
}

export async function listUpstreamIssues(params: IssueQuery): Promise<Paged<IssueRow>> {
  const { data } = await api.get<Paged<IssueRow>>('/upstream-test/issues', { params })
  return data
}

export async function syncUpstreamTest(): Promise<Record<string, unknown>> {
  const { data } = await api.post<Record<string, unknown>>('/upstream-test/sync')
  return data
}

export async function getUpstreamLandscape(): Promise<UpstreamLandscape> {
  const { data } = await api.get<UpstreamLandscape>('/upstream-test/landscape')
  return data
}

export interface FeatureReviewStatus {
  status: string | null
  category: string | null
  analysis: string | null
  snippet: string | null
}

export interface FeatureReviewIssue {
  number: number | null
  title: string | null
  state: string | null
  url: string | null
}

export interface FeatureReviewCase {
  path: string
  involvement: string
  weekly: FeatureReviewStatus | null
  version: FeatureReviewStatus | null
  issues: FeatureReviewIssue[]
  // 该用例在 local CSV（上游测试情况）里的历史执行结果
  local?: {
    status?: string | null
    category?: string | null
    version?: string | null
  } | null
}

export interface FeatureReviewProblem {
  title: string
  detail: string
  severity: string
}

export interface FeatureReview {
  available: boolean
  reason?: string
  feature?: string
  version?: string | null
  commit_sha?: string | null
  provider?: string
  model?: string
  generated_at?: string
  interpretation?: string
  confidence?: string
  summary?: string
  conclusion?: string
  matched_total?: number
  // 模型识别出的相关用例总数（可能超过展示上限）
  reported_total?: number
  truncated?: boolean
  // 相关用例在 local CSV 里的执行情况统计
  local_summary?: {
    total: number
    recorded: number
    passed: number
    failed: number
    skipped: number
    unknown: number
    missing: number
  }
  cases?: FeatureReviewCase[]
  problems?: FeatureReviewProblem[]
  gaps?: string[]
  report_error?: string
}

export async function getHotFeatures(): Promise<{ features: string[] }> {
  const { data } = await api.get<{ features: string[] }>('/upstream-test/feature-review/hot')
  return data
}

export async function reviewFeature(feature: string): Promise<FeatureReview> {
  const { data } = await api.post<FeatureReview>('/upstream-test/feature-review', { feature })
  return data
}

export interface VersionDetail {
  cases: Paged<CaseRow>
  issues: IssueRow[]
  version: {
    name: string | null
    previous_name?: string | null
    summary: StatusSummary
    failure_reasons: FailureReason[]
  } | null
}

export interface CiDetail {
  cases: Paged<CaseRow>
  issues: IssueRow[]
  ci: CiSummary
  weekly?: {
    file: string | null
    summary: StatusSummary
    failure_reasons: FailureReason[]
  }
}

export async function getVersionDetail(params: {
  status?: string
  keyword?: string
  page?: number
  page_size?: number
}): Promise<VersionDetail> {
  const { data } = await api.get<VersionDetail>('/upstream-test/version-detail', { params })
  return data
}

export async function getCiDetail(params: {
  status?: string
  keyword?: string
  page?: number
  page_size?: number
}): Promise<CiDetail> {
  const { data } = await api.get<CiDetail>('/upstream-test/ci-detail', { params })
  return data
}

export interface ReportRisk {
  risk: string
  owner: string
  due_date: string
}

export interface ReportEmailPayload {
  recipients: string[]
  risks: ReportRisk[]
}

export interface ReportEmailResult {
  success: boolean
  recipients: string[]
  subject?: string
  error?: string | null
}

export async function sendUpstreamReportEmail(
  payload: ReportEmailPayload,
): Promise<ReportEmailResult> {
  const { data } = await api.post<ReportEmailResult>('/upstream-test/report-email', payload)
  return data
}
