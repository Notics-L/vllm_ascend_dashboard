import type { DateFilterMode } from '../components/workflowDateRanges'
import type { UserResponse } from '../services/auth'
import type {
  DailyFailureJob,
  DailyFailureProblemCategoryItem,
  DailyFailureUpdateRequest,
} from '../services/ci'
import { PROBLEM_CATEGORY_MAP, type FailureAnalysis } from '../services/failureAnalysis'
import type { Can } from '../utils/routeAccess'
import { buildXlsxBlob, type XlsxCell, type XlsxMerge } from '../utils/xlsxExport'

export interface FailureTrackingFilters {
  branches?: string[]
  keyword?: string
  runId?: string
  hardwares?: string[]
  modelFos?: string[]
  owners?: string[]
  isCiIssue?: 'yes' | 'no' | 'unset'
  problemCategories?: string[]
}

export type DailyFailureRow = DailyFailureJob & { _date: string; _ai_analysis_url?: string }

export function canEditDailyFailure(
  can: Can,
  user: Pick<UserResponse, 'role' | 'username'> | undefined,
  job: Pick<DailyFailureJob, 'owner'>,
): boolean {
  if (!user || !can('ci.failure.read') || !can('ci.failure.update')) return false
  return can('ci.failure.update_all') || user.role === 'admin' || user.role === 'super_admin'
    || (!!job.owner && job.owner === user.username)
}

// Multiple people can work on a failure. Do not overwrite fields they changed while the modal was open.
export function changedFailureFields(job: DailyFailureJob, draft: DailyFailureUpdateRequest): DailyFailureUpdateRequest {
  return Object.fromEntries(Object.entries(draft).filter(([key, value]) => {
    const previous = key === 'fixed_pr'
      ? (job.fixed_pr ?? job.related_pr)
      : job[key as keyof DailyFailureUpdateRequest]
    if (key === 'problem_category') return value !== formatProblemCategories(parseProblemCategories(job.problem_category))
    if ((key === 'processing_time' || key === 'closure_time') && previous && value) {
      return Date.parse(String(previous)) !== Date.parse(String(value))
    }
    return (previous ?? null) !== value
  }))
}

export type DailyFailurePreferences = {
  dateFilterMode?: DateFilterMode
  dateRange?: { start: string | null; end: string | null } | null
  workflowFilter?: string | null
  statusFilter?: string | null
  notesSearch?: string | null
}

export interface ExportColumnFilter {
  id: number
  columnKey: string
  values: string[]
}

export interface ExportColumnDef {
  key: string
  label: string
  width: number
  valueOf: (row: DailyFailureRow) => string
  linkOf?: (row: DailyFailureRow) => string | undefined
}

export interface PageRowSpans {
  date: number[]
  branch: number[]
  run: number[]
}

export interface InlineRowUpdates {
  problem_description?: string | null
  is_ci_issue?: boolean | null
  problem_category?: string | null
  dts_ticket?: string | null
  introduced_pr?: string | null
  fixed_pr?: string | null
}

export interface GroupRowIds {
  date: Map<string, number[]>
  branch: Map<string, number[]>
  run: Map<string, number[]>
}

export interface InlineTagOption {
  value: string
  label: string
  color: string
}

export const DAILY_FAILURE_PREFERENCES_KEY = 'ci-daily-failure-preferences'
export const DAILY_FAILURE_EXPORT_COLS_KEY = 'ci-daily-failure-export-columns'
export const DAILY_FAILURE_EXPORT_REUSE_KEY = 'ci-daily-failure-export-reuse-columns'
export const DAILY_FAILURE_VISIBLE_COLS_KEY = 'ci-daily-failure-visible-columns'
export const DAILY_FAILURE_ACTUAL_CAT_MIGRATED_KEY = 'ci-daily-failure-visible-cols-v2-problem-category'

export const TABLE_COLUMN_OPTIONS: Array<{ key: string; label: string }> = [
  { key: '_date', label: '日期' },
  { key: 'branch', label: '分支' },
  { key: 'run_id', label: 'Run ID' },
  { key: 'test_yaml', label: '测试内容（yaml）' },
  { key: 'test_model', label: '用例名称' },
  { key: 'hardware', label: '覆盖机型' },
  { key: 'github_job_url', label: '日志链接' },
  { key: 'model_fo', label: '模型FO' },
  { key: 'progress', label: '进展' },
  { key: 'problem_description', label: '问题描述' },
  { key: 'is_ci_issue', label: '是否为CI问题导致失败' },
  { key: 'problem_category', label: '实际问题分类' },
  { key: 'ai_analysis_report', label: 'AI分析报告（仅供参考）' },
  { key: 'dts_ticket', label: 'DTS单' },
  { key: 'owner_group_pl', label: '责任组PL' },
  { key: 'owner', label: '责任人' },
  { key: 'introduced_pr', label: '引入PR' },
  { key: 'fixed_pr', label: '修复PR' },
  { key: 'actions', label: '操作' },
]

export const ALL_TABLE_COLUMN_KEYS = TABLE_COLUMN_OPTIONS.map((col) => col.key)

export const DEFAULT_PROBLEM_CATEGORY_ITEMS: DailyFailureProblemCategoryItem[] = [
  { id: 'cat_code', name: '代码问题', color: 'blue', enabled: true },
  { id: 'cat_version', name: '版本配套问题', color: 'purple', enabled: true },
  { id: 'cat_environment', name: '环境问题', color: 'orange', enabled: true },
  { id: 'cat_test_case', name: '用例问题', color: 'cyan', enabled: true },
  { id: 'cat_workflow', name: 'workflow执行问题', color: 'magenta', enabled: true },
  { id: 'cat_unclassified', name: '未能分类', color: 'default', enabled: true },
]

export const PROBLEM_CATEGORIES = DEFAULT_PROBLEM_CATEGORY_ITEMS.map((item) => item.name)

export const PROBLEM_CATEGORY_COLOR_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'blue', label: '蓝色' },
  { value: 'purple', label: '紫色' },
  { value: 'orange', label: '橙色' },
  { value: 'cyan', label: '青色' },
  { value: 'magenta', label: '洋红' },
  { value: 'green', label: '绿色' },
  { value: 'red', label: '红色' },
  { value: 'geekblue', label: '极客蓝' },
  { value: 'gold', label: '金色' },
  { value: 'volcano', label: '火山橙' },
  { value: 'lime', label: '青柠' },
  { value: 'default', label: '默认灰' },
]

export function getEnabledProblemCategories(
  items: DailyFailureProblemCategoryItem[],
): DailyFailureProblemCategoryItem[] {
  return items.filter((item) => item.enabled)
}

export const AI_CATEGORY_CODE_TO_ID: Record<string, string> = {
  code: 'cat_code',
  version_compatibility: 'cat_version',
  environment: 'cat_environment',
  test_case: 'cat_test_case',
  workflow_execution: 'cat_workflow',
  unclassified: 'cat_unclassified',
  insufficient_evidence: 'cat_unclassified',
}

export const BUILTIN_CATEGORY_ID_DEFAULT_NAME: Record<string, string> = {
  cat_code: '代码问题',
  cat_version: '版本配套问题',
  cat_environment: '环境问题',
  cat_test_case: '用例问题',
  cat_workflow: 'workflow执行问题',
  cat_unclassified: '未能分类',
}

export type ProblemCategoryMeta = { color: string; label: string; enabled: boolean }

export function buildProblemCategoryMetaMap(
  items: DailyFailureProblemCategoryItem[],
): Record<string, ProblemCategoryMeta> {
  const map: Record<string, ProblemCategoryMeta> = {}
  for (const [key, info] of Object.entries(PROBLEM_CATEGORY_MAP)) {
    map[key] = { color: info.color, label: info.label, enabled: false }
  }

  const byId = new Map<string, ProblemCategoryMeta>()
  for (const item of items) {
    const name = item.name.trim()
    if (!name) continue
    const meta: ProblemCategoryMeta = {
      color: item.color || 'default',
      label: name,
      enabled: item.enabled,
    }
    if (item.id) {
      byId.set(item.id, meta)
    }
  }

  // Bind stable AI classification codes (and legacy built-in default labels) to the live ID-configured tag.
  for (const [aiCode, catId] of Object.entries(AI_CATEGORY_CODE_TO_ID)) {
    const live = byId.get(catId)
    if (live) {
      map[aiCode] = live
    } else {
      const defaultName = BUILTIN_CATEGORY_ID_DEFAULT_NAME[catId]
      const fallback = defaultName ? PROBLEM_CATEGORY_MAP[defaultName] : undefined
      if (fallback) {
        map[aiCode] = { color: fallback.color, label: fallback.label, enabled: false }
      }
    }
  }
  for (const [catId, defaultName] of Object.entries(BUILTIN_CATEGORY_ID_DEFAULT_NAME)) {
    const live = byId.get(catId)
    if (live) {
      map[defaultName] = live
    }
  }

  // Exact configured names always take highest precedence (safe even when two tags swap names).
  for (const item of items) {
    const name = item.name.trim()
    if (!name) continue
    map[name] = {
      color: item.color || 'default',
      label: name,
      enabled: item.enabled,
    }
  }
  return map
}

export function resolveProblemCategoryMeta(
  key: string | null | undefined,
  metaMap: Record<string, ProblemCategoryMeta>,
  fallbackColor = 'default',
): { color: string; label: string } | null {
  const cleaned = (key || '').trim()
  if (!cleaned) return null
  const hit = metaMap[cleaned]
  if (hit) return { color: hit.color, label: hit.label }
  const fallback = PROBLEM_CATEGORY_MAP[cleaned]
  if (fallback) return { color: fallback.color, label: fallback.label }
  return { color: fallbackColor, label: cleaned }
}

export function resolveAnalysisCategoryDisplay(
  analysis: Pick<FailureAnalysis, 'problem_category' | 'evidence_ledger'> | null | undefined,
  metaMap: Record<string, ProblemCategoryMeta>,
  fallbackPrimaryColor = 'blue',
): {
  primary: { color: string; label: string } | null
  secondary: Array<{ key: string; color: string; label: string }>
} {
  if (!analysis) return { primary: null, secondary: [] }
  const ledgerCls = (
    analysis.evidence_ledger && typeof analysis.evidence_ledger === 'object'
      ? (analysis.evidence_ledger as {
          classification?: { category?: string; secondary_categories?: string[] }
        }).classification
      : undefined
  )
  const primaryKey = ledgerCls?.category || analysis.problem_category || ''
  const primary = resolveProblemCategoryMeta(primaryKey, metaMap, fallbackPrimaryColor)
    ?? resolveProblemCategoryMeta(analysis.problem_category, metaMap, fallbackPrimaryColor)

  const seenLabels = new Set<string>(primary ? [primary.label] : [])
  const secondary: Array<{ key: string; color: string; label: string }> = []
  for (const raw of ledgerCls?.secondary_categories || []) {
    const resolved = resolveProblemCategoryMeta(raw, metaMap, 'default')
    if (!resolved || seenLabels.has(resolved.label)) continue
    seenLabels.add(resolved.label)
    secondary.push({ key: `${raw}:${resolved.label}`, ...resolved })
  }
  return { primary, secondary }
}

export function getUnclassifiedCategoryNames(
  items: DailyFailureProblemCategoryItem[],
): Set<string> {
  const names = new Set<string>(['未能分类', '证据不足', 'unclassified', 'insufficient_evidence'])
  const liveUnclassified = items.find((item) => item.id === 'cat_unclassified')
  if (liveUnclassified?.name.trim()) {
    names.add(liveUnclassified.name.trim())
  }
  return names
}

export const SECONDARY_CATEGORY_CODE_MAP: Record<string, string> = {
  code: '代码问题',
  version_compatibility: '版本配套问题',
  environment: '环境问题',
  test_case: '用例问题',
  workflow_execution: 'workflow执行问题',
  unclassified: '未能分类',
  insufficient_evidence: '未能分类',
}

export function loadVisibleColumnKeys(): string[] {
  try {
    const raw = window.localStorage.getItem(DAILY_FAILURE_VISIBLE_COLS_KEY)
    if (!raw) return ALL_TABLE_COLUMN_KEYS
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return ALL_TABLE_COLUMN_KEYS
    const valid = parsed.filter((k): k is string => typeof k === 'string' && ALL_TABLE_COLUMN_KEYS.includes(k))
    if (valid.length === 0) return ALL_TABLE_COLUMN_KEYS
    if (!window.localStorage.getItem(DAILY_FAILURE_ACTUAL_CAT_MIGRATED_KEY)) {
      window.localStorage.setItem(DAILY_FAILURE_ACTUAL_CAT_MIGRATED_KEY, '1')
      if (!valid.includes('problem_category')) {
        const next = new Set([...valid, 'problem_category'])
        const ordered = ALL_TABLE_COLUMN_KEYS.filter((k) => next.has(k))
        window.localStorage.setItem(DAILY_FAILURE_VISIBLE_COLS_KEY, JSON.stringify(ordered))
        return ordered
      }
    }
    return valid
  } catch {
    return ALL_TABLE_COLUMN_KEYS
  }
}

export function parseProblemCategories(raw: string | null | undefined): string[] {
  if (!raw) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of String(raw).split(/[,，;；]+/)) {
    const trimmed = part.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out
}

export function formatProblemCategories(values: string[] | undefined): string | null {
  if (!values || values.length === 0) return null
  const deduped = Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)))
  return deduped.length > 0 ? deduped.join(',') : null
}

export function resolveHardwareInfo(record: DailyFailureJob): { base: string; label: string; color: string } | null {
  const is560T = /560t/i.test(record.workflow_name)
    || /560t/i.test(record.hardware || '')
    || /560t/i.test(record.job_name)
  const base = is560T ? 'A3-560T' : (record.hardware || '').trim()
  if (!base) return null

  const colorMap: Record<string, string> = {
    'A3-560T': 'purple',
    A3: 'geekblue',
    A2: 'cyan',
    A5: 'volcano',
    '310P': 'default',
  }
  const color = colorMap[base.toUpperCase()] ?? colorMap[base] ?? 'geekblue'

  const lowerJob = record.job_name.toLowerCase()
  const lowerDeploy = (record.deployment_type || '').toLowerCase()
  let suffix = ''
  if (lowerJob.includes('multi-node') || lowerDeploy.includes('multi')) {
    const nodeMatch = record.job_name.match(/,\s*(\d+)\s*\)/)
    suffix = nodeMatch ? `${nodeMatch[1]}机` : '多机'
  } else if (lowerJob.includes('single-node') || lowerDeploy.includes('single')) {
    suffix = '单机'
  }

  return { base, label: `${base}${suffix}`, color }
}

const HYPHEN_RELEASE_BRANCH_RE = /^releases-(v\d+(?:\.\d+)+(?:[-._A-Za-z0-9]*)?)$/i

function normalizeReleaseBranch(raw: string | null | undefined): string | null {
  const cleaned = (raw || '').trim()
  if (!cleaned) return null
  const match = cleaned.match(HYPHEN_RELEASE_BRANCH_RE)
  return match ? `releases/${match[1]}` : cleaned
}

export function resolveBranch(record: DailyFailureJob): string | null {
  return normalizeReleaseBranch(record.branch) || normalizeReleaseBranch(record.source_branch)
}

export function extractModelFromJobName(raw: string | null | undefined): string | null {
  const text = (raw || '').trim()
  if (!text) return null
  const parenMatch = text.match(/\(([^()]+)\)/)
  if (parenMatch) {
    const parts = parenMatch[1].split(',').map(p => p.trim()).filter(Boolean)
    if (parts.length >= 2) return parts[1]
    if (parts.length === 1) return parts[0]
  } else if (text.includes('(')) {
    const afterParen = text.slice(text.indexOf('(') + 1)
    const beforeSlash = afterParen.split(' / ')[0]
    const parts = beforeSlash.split(',').map(p => p.trim()).filter(Boolean)
    if (parts.length >= 2) return parts[1]
  }
  if (text.includes(' / ')) {
    const tail = text.slice(text.lastIndexOf(' / ') + 3).trim()
    if (tail) return tail
  }
  return null
}

export function resolveModelName(record: DailyFailureJob): string | null {
  const dn = (record.display_name || '').trim()
  if (dn && !dn.includes('(') && !dn.includes(' / ')) {
    return dn.replace(/\.ya?ml$/i, '')
  }
  const tm = (record.test_model || '').trim()
  if (tm && !tm.includes('(') && !tm.includes(' / ')) {
    return tm.replace(/\.ya?ml$/i, '')
  }
  return extractModelFromJobName(record.job_name) || extractModelFromJobName(dn) || dn || null
}

export function isReleaseBranch(record: DailyFailureJob): boolean {
  const branch = resolveBranch(record)
  if (branch && /^releases?\b|^releases?\//i.test(branch)) return true
  return /\(\s*releases?\//i.test(record.job_name)
}

export function computeGroupRowSpans(rows: DailyFailureRow[], keyOf: (row: DailyFailureRow) => string): number[] {
  const spans = new Array<number>(rows.length).fill(0)
  let i = 0
  while (i < rows.length) {
    const key = keyOf(rows[i])
    let j = i + 1
    while (j < rows.length && keyOf(rows[j]) === key) {
      j += 1
    }
    spans[i] = j - i
    i = j
  }
  return spans
}

export function dedupeLatestPerRun(rows: DailyFailureRow[]): DailyFailureRow[] {
  const latestByRunJob = new Map<string, DailyFailureRow>()
  for (const row of rows) {
    const key = `${row.run_id}::${row.workflow_name}::${row.job_name}`
    const prev = latestByRunJob.get(key)
    if (!prev) {
      latestByRunJob.set(key, row)
      continue
    }
    const prevTime = prev.completed_at || prev.started_at || ''
    const currTime = row.completed_at || row.started_at || ''
    if (currTime > prevTime || (currTime === prevTime && row.id > prev.id)) {
      latestByRunJob.set(key, row)
    }
  }
  return Array.from(latestByRunJob.values())
}

export function isProgressResolved(record: DailyFailureJob): boolean {
  if (record.processing_status === '已关闭') return true
  const text = `${record.progress || ''} ${record.notes || ''}`
  return /通过|已解决|已修复|恢复|重跑成功/.test(text)
}

export const EXPORT_COLUMNS: ExportColumnDef[] = [
  {
    key: 'date',
    label: '日期',
    width: 18,
    valueOf: (r) => {
      const dateStr = r._date.replace(/-/g, '/')
      const branch = resolveBranch(r)
      return branch ? `${dateStr} ${branch}` : dateStr
    },
  },
  {
    key: 'run_id',
    label: 'Run ID',
    width: 18,
    valueOf: (r) => String(r.run_id),
    linkOf: (r) => `https://github.com/vllm-project/vllm-ascend/actions/runs/${r.run_id}`,
  },
  { key: 'test_yaml', label: '测试内容（yaml）', width: 46, valueOf: (r) => r.test_yaml || r.job_name || '' },
  { key: 'model', label: '用例名称', width: 28, valueOf: (r) => resolveModelName(r) || '' },
  { key: 'hardware', label: '覆盖机型', width: 15, valueOf: (r) => resolveHardwareInfo(r)?.label || r.hardware || '' },
  {
    key: 'log_url',
    label: '日志链接',
    width: 48,
    valueOf: (r) => r.github_job_url || '',
    linkOf: (r) => r.github_job_url || undefined,
  },
  { key: 'model_fo', label: '模型FO', width: 16, valueOf: (r) => r.model_fo || '' },
  { key: 'progress', label: '进展', width: 32, valueOf: (r) => r.progress ?? r.notes ?? '' },
  { key: 'problem_description', label: '问题描述', width: 44, valueOf: (r) => r.problem_description || '' },
  {
    key: 'is_ci_issue',
    label: '是否为CI问题导致失败',
    width: 22,
    valueOf: (r) => (r.is_ci_issue === true ? '是' : r.is_ci_issue === false ? '否' : ''),
  },
  {
    key: 'problem_category',
    label: '实际问题分类',
    width: 22,
    valueOf: (r) => parseProblemCategories(r.problem_category).join(' / '),
  },
  {
    key: 'ai_analysis_report',
    label: 'AI分析报告（仅供参考）',
    width: 42,
    valueOf: (r) => r.ai_analysis_report || '',
    linkOf: (r) => r._ai_analysis_url || undefined,
  },
  { key: 'dts_ticket', label: 'DTS单', width: 20, valueOf: (r) => r.dts_ticket || '' },
  { key: 'owner_group_pl', label: '责任组PL', width: 14, valueOf: (r) => r.owner_group_pl || '' },
  { key: 'owner', label: '责任人', width: 14, valueOf: (r) => r.owner || '' },
  { key: 'introduced_pr', label: '引入PR', width: 14, valueOf: (r) => r.introduced_pr || '' },
  { key: 'fixed_pr', label: '修复PR', width: 14, valueOf: (r) => r.fixed_pr || r.related_pr || '' },
]

export function mapVisibleColsToExportCols(visibleKeys: string[]): string[] {
  const visible = new Set(visibleKeys)
  const mapped: string[] = []
  if (visible.has('_date') || visible.has('branch')) mapped.push('date')
  const directPairs: Array<[string, string]> = [
    ['run_id', 'run_id'],
    ['test_yaml', 'test_yaml'],
    ['test_model', 'model'],
    ['hardware', 'hardware'],
    ['github_job_url', 'log_url'],
    ['model_fo', 'model_fo'],
    ['progress', 'progress'],
    ['problem_description', 'problem_description'],
    ['is_ci_issue', 'is_ci_issue'],
    ['problem_category', 'problem_category'],
    ['ai_analysis_report', 'ai_analysis_report'],
    ['dts_ticket', 'dts_ticket'],
    ['owner_group_pl', 'owner_group_pl'],
    ['owner', 'owner'],
    ['introduced_pr', 'introduced_pr'],
    ['fixed_pr', 'fixed_pr'],
  ]
  for (const [tableKey, exportKey] of directPairs) {
    if (visible.has(tableKey)) mapped.push(exportKey)
  }
  return mapped
}

export function readStoredReuseTableCols(): boolean {
  if (typeof window === 'undefined') return false
  return window.localStorage.getItem(DAILY_FAILURE_EXPORT_REUSE_KEY) === 'true'
}

export function readStoredExportColumns(): string[] {
  const allKeys = EXPORT_COLUMNS.map(c => c.key)
  if (typeof window === 'undefined') return allKeys
  try {
    const raw = window.localStorage.getItem(DAILY_FAILURE_EXPORT_COLS_KEY)
    if (!raw) return allKeys
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return allKeys
    const valid = parsed.filter((k): k is string => typeof k === 'string' && allKeys.includes(k))
    return valid.length > 0 ? valid : allKeys
  } catch {
    return allKeys
  }
}

export function readDailyFailurePreferences(): DailyFailurePreferences {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(DAILY_FAILURE_PREFERENCES_KEY)
    return raw ? JSON.parse(raw) as DailyFailurePreferences : {}
  } catch {
    return {}
  }
}

export function buildAnalysisDrawerUrl(jobId: number, analysisId?: number | null): string {
  if (typeof window === 'undefined') return ''
  const url = new URL(`${window.location.origin}${window.location.pathname}`)
  if (jobId > 0) url.searchParams.set('analysisJobId', String(jobId))
  if (analysisId && analysisId > 0) url.searchParams.set('analysisId', String(analysisId))
  return url.toString()
}

export function formatAnalysisExportCell(fa?: FailureAnalysis): { text?: string; url?: string } {
  if (!fa) return {}
  const url = buildAnalysisDrawerUrl(fa.job_id, fa.id)
  if (fa.analysis_status === 'completed' || fa.analysis_status === 'reused') {
    const cat = fa.problem_category ? `[${fa.problem_category}]` : '[已完成]'
    const ledgerHeadline = (
      fa.evidence_ledger && typeof fa.evidence_ledger === 'object'
        ? ((fa.evidence_ledger as { classification?: { headline?: string } }).classification?.headline || '')
        : ''
    ).trim()
    const rawSummary = (ledgerHeadline || fa.root_cause_summary || '').trim()
    const shortSummary = rawSummary.length > 60 ? `${rawSummary.slice(0, 60).trimEnd()}…` : rawSummary
    const text = shortSummary ? `${cat} ${shortSummary}` : `${cat} 查看 AI 分析`
    return { text, url }
  }
  if (fa.analysis_status === 'analyzing') {
    return { text: '分析中（点击查看进展）', url }
  }
  if (fa.analysis_status === 'failed') {
    return { text: '分析失败（点击查看原因）', url }
  }
  if (fa.analysis_status === 'cancelled') {
    return { text: '已取消（点击查看详情）', url }
  }
  return {}
}

export function filterDailyFailureJobs(
  baseJobs: DailyFailureRow[],
  filters: FailureTrackingFilters,
): DailyFailureRow[] {
  const kw = (filters.keyword || '').trim().toLowerCase()
  const runIdQuery = (filters.runId || '').trim()
  return baseJobs.filter((job) => {
    if (filters.branches && filters.branches.length > 0) {
      const br = resolveBranch(job) || ''
      if (!filters.branches.includes(br)) return false
    }
    if (runIdQuery && !String(job.run_id).includes(runIdQuery)) {
      return false
    }
    if (filters.hardwares && filters.hardwares.length > 0) {
      const hw = resolveHardwareInfo(job)?.label || job.hardware || ''
      if (!filters.hardwares.includes(hw)) return false
    }
    if (filters.modelFos && filters.modelFos.length > 0) {
      const fo = (job.model_fo || '').trim()
      if (!filters.modelFos.includes(fo)) return false
    }
    if (filters.owners && filters.owners.length > 0) {
      const owner = (job.owner || '').trim()
      if (!filters.owners.includes(owner)) return false
    }
    if (filters.isCiIssue === 'yes' && job.is_ci_issue !== true) return false
    if (filters.isCiIssue === 'no' && job.is_ci_issue !== false) return false
    if (filters.isCiIssue === 'unset' && job.is_ci_issue !== null && job.is_ci_issue !== undefined) return false
    if (filters.problemCategories && filters.problemCategories.length > 0) {
      const cats = parseProblemCategories(job.problem_category)
      const matchUnset = filters.problemCategories.includes('__unset__') && cats.length === 0
      const matchAny = cats.some((cat) => filters.problemCategories!.includes(cat))
      if (!matchUnset && !matchAny) return false
    }
    if (kw) {
      const hay = [
        job.job_name,
        job.test_yaml,
        job.test_model,
        job.display_name,
        job.progress,
        job.notes,
        job.problem_description,
        job.dts_ticket,
        job.introduced_pr,
        job.fixed_pr,
        job.related_pr,
      ].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
}

export function buildDailyFailureXlsxBlob(
  rowsToExport: DailyFailureRow[],
  chosenCols: ExportColumnDef[],
): Blob {
  const dateBranchSpans = computeGroupRowSpans(rowsToExport, (r) => `${r._date}::${resolveBranch(r) || ''}`)
  const runSpans = computeGroupRowSpans(rowsToExport, (r) => `${r._date}::${resolveBranch(r) || ''}::${r.run_id}`)

  const merges: XlsxMerge[] = []
  chosenCols.forEach((col, colIdx) => {
    const spans = col.key === 'date'
      ? dateBranchSpans
      : col.key === 'run_id'
        ? runSpans
        : null
    if (!spans) return
    spans.forEach((span, rowIdx) => {
      if (span > 1) {
        merges.push({ startRow: rowIdx + 2, endRow: rowIdx + 1 + span, col: colIdx })
      }
    })
  })

  const xlsxRows: XlsxCell[][] = rowsToExport.map((row, rowIdx) => chosenCols.map((col): XlsxCell => {
    if (col.key === 'date' || col.key === 'run_id') {
      const span = col.key === 'date' ? dateBranchSpans[rowIdx] : runSpans[rowIdx]
      return {
        value: span > 0 ? col.valueOf(row) : '',
        hyperlink: span > 0 ? col.linkOf?.(row) : undefined,
        fill: 'date',
      }
    }
    if (col.key === 'progress') {
      return {
        value: col.valueOf(row),
        fill: isProgressResolved(row) ? 'resolved' : undefined,
      }
    }
    return {
      value: col.valueOf(row),
      hyperlink: col.linkOf?.(row),
    }
  }))

  return buildXlsxBlob(
    chosenCols.map(col => ({ header: col.label, width: col.width })),
    xlsxRows,
    merges,
  )
}
