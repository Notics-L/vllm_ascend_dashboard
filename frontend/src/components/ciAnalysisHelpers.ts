import {
  PROBLEM_CATEGORY_MAP,
  type FailureAnalysis,
} from '../services/failureAnalysis'

export interface TraceEvent {
  [key: string]: unknown
  kind?: string
  time?: string
  step?: number
  turn?: number
  tool?: string
  tool_name?: string
  callId?: string
  detail?: string
  failed?: boolean
  retry?: number
  maxRetries?: number
}

export interface StructuredEvidence {
  kind: string
  url: string
  detail: string
}

export interface StructuredComparison {
  repository: string
  successful_sha?: string | null
  failed_sha: string
  commit_count?: number | null
}

export interface StructuredCandidatePR {
  url: string
  title?: string
  confidence?: 'high' | 'medium' | 'low' | string
  reason?: string
  caveat?: string
  detail?: string
  evidence?: StructuredEvidence[]
}

export interface StructuredPayload {
  schema_version?: string
  failure_url?: string
  success_url?: string | null
  case_name?: string | null
  branch?: string | null
  hardware?: string | null
  classification?: {
    category: string
    secondary_categories?: string[]
    reached_test_step?: boolean | null
    is_ci_issue?: boolean | null
    ci_issue_reason?: string
    headline?: string
    pr_verdict?: 'confirmed' | 'suspected' | 'inconclusive' | 'not_applicable' | string
    culprit_pr_url?: string
    direct_cause?: string
    failed_step?: string
    error_signal?: string
    key_findings?: string[]
    summary: string
    evidence?: StructuredEvidence[]
    missing_information?: string[]
  }
  localization?: {
    comparisons?: StructuredComparison[]
    candidate_prs?: StructuredCandidatePR[]
  } | null
  suggestions?: string[]
  suggestion?: string
}

export const TOOL_LABELS: Record<string, string> = {
  mcp__ci_evidence__get_ci_job_context: '读取 Job 和执行步骤',
  mcp__ci_evidence__search_ci_job_log: '检索 Job 日志',
  mcp__ci_evidence__list_ci_run_jobs: '查看同轮次其他 Job',
  mcp__ci_evidence__list_ci_run_artifacts: '查询运行 Artifact 产物',
  mcp__ci_evidence__read_ci_artifact: '读取 Artifact 日志',
  mcp__ci_evidence__get_nightly_case_config: '查询 Nightly 用例配置',
  mcp__ci_evidence__read_ci_repository: '查阅仓库代码和提交',
  get_ci_job_context: '读取 Job 和执行步骤',
  search_ci_job_log: '检索 Job 日志',
  list_ci_run_jobs: '查看同轮次其他 Job',
  list_ci_run_artifacts: '查询运行 Artifact 产物',
  read_ci_artifact: '读取 Artifact 日志',
  get_nightly_case_config: '查询 Nightly 用例配置',
  read_ci_repository: '查阅仓库代码和提交',
}

export const CATEGORY_MAP: Record<string, { label: string; color: string }> = {
  code: { label: '代码问题', color: 'blue' },
  version_compatibility: { label: '版本配套问题', color: 'purple' },
  environment: { label: '环境问题', color: 'orange' },
  test_case: { label: '用例问题', color: 'cyan' },
  workflow_execution: { label: 'workflow执行问题', color: 'magenta' },
  unclassified: { label: '未能分类', color: 'default' },
  insufficient_evidence: { label: '未能分类', color: 'default' },
  ...PROBLEM_CATEGORY_MAP,
}

export const CONFIDENCE_MAP: Record<string, { label: string; color: string }> = {
  high: { label: '高相关', color: 'volcano' },
  medium: { label: '中相关', color: 'blue' },
  low: { label: '低相关', color: 'default' },
}

export const EVIDENCE_KINDS: Record<string, { label: string; color: string }> = {
  log: { label: '日志', color: 'geekblue' },
  artifact: { label: 'Artifact', color: 'gold' },
  pr: { label: 'PR', color: 'blue' },
  code: { label: '代码', color: 'cyan' },
  run: { label: '运行', color: 'default' },
  document: { label: '文档', color: 'purple' },
}

export const HEADING_PREFIX_RE = /^([^，。；\n]{1,16}[：:])\s*(.+)$/

export function resolveToolLabel(tool?: string): string {
  if (!tool) return '调用工具'
  if (TOOL_LABELS[tool]) return TOOL_LABELS[tool]
  const shortName = tool.split('__').pop() || tool
  return TOOL_LABELS[shortName] || shortName
}

export function parseEvents(analysis: FailureAnalysis): TraceEvent[] {
  if (!Array.isArray(analysis.agent_trace)) return []
  return analysis.agent_trace.filter((e): e is TraceEvent => Boolean(e && typeof e === 'object'))
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`
}

export function formatClock(iso?: string): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  return Number.isFinite(ts) ? new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }) : ''
}

export function splitNumberedItems(raw: string): string[] {
  const cleaned = raw.replace(/\r\n/g, '\n').trim()
  if (!cleaned) return []

  const numberedRe = /(?:^|[\n\s])(?:\d+[)）.、]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/g
  const matches = [...cleaned.matchAll(numberedRe)]
  if (matches.length >= 2) {
    const items: string[] = []
    for (let i = 0; i < matches.length; i += 1) {
      const start = (matches[i].index ?? 0) + matches[i][0].length
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? cleaned.length) : cleaned.length
      const slice = cleaned.slice(start, end).trim()
      if (slice) items.push(slice)
    }
    if (items.length > 0) return items
  }

  const lines = cleaned.split(/\n+/).map((line) => line.replace(/^[-*•]\s*/, '').trim()).filter(Boolean)
  if (lines.length > 1) return lines
  return [cleaned]
}

export function splitSentencesToPoints(raw: string): string[] {
  const cleaned = raw.replace(/\r\n/g, '\n').trim()
  if (!cleaned) return []
  const byLines = cleaned.split(/\n+/).map((l) => l.replace(/^[-*•]\s*/, '').trim()).filter(Boolean)
  if (byLines.length >= 2) return byLines

  // Split dense single-paragraph prose into concise readable points by Chinese sentence boundary
  const sentences = cleaned
    .split(/(?<=[。！？])\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
  return sentences.length > 1 ? sentences : [cleaned]
}

export interface DerivedPRSummary {
  verdict: 'confirmed' | 'suspected' | 'inconclusive' | 'not_applicable'
  label: string
  color: string
  prUrl: string
  prNumber: string | null
  note: string
}

export interface DerivedConclusion {
  headline: string
  prSummary: DerivedPRSummary | null
  directCause: string
  failedStep: string
  errorSignal: string
  commitDiffBySha: Record<string, number>
  rawSummary: string
  suggestions: string[]
}

const CONCLUSION_SENTENCE_RE = /(?:因此判定|综上(?:所述)?|判定为|归因为|最终结论|结论[：:为是]|属于.+?(?:问题|回归|异常|故障))/
const UNCERTAIN_PR_RE = /(?:无法.+?定位|未获证据证实|暂未锁定|仍需\s*bisect|无法确认具体引入|不能确定单个)/
const DIRECT_CAUSE_SENTENCE_RE = /^(?:根因(?:是|为)|直接原因(?:是|为)|报错(?:为|是))/
const SYMPTOM_STEP_SENTENCE_RE = /^失败步骤(?:为|是)/

export function parsePrLink(url: string): { repo: string; number: string } | null {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([0-9]+)/i.exec(url || '')
  return match ? { repo: match[1], number: match[2] } : null
}

export function derivePRSummary(
  classification: StructuredPayload['classification'] | undefined,
  localization: StructuredPayload['localization'] | undefined,
  rawSummary: string,
): DerivedPRSummary | null {
  const category = classification?.category || ''
  const secondaryCategories = classification?.secondary_categories || []
  const isCodeRelated = category === 'code'
    || category === 'version_compatibility'
    || category === 'test_case'
    || secondaryCategories.includes('code')
    || secondaryCategories.includes('test_case')
  const candidatePrs = localization?.candidate_prs || []
  const topPr = candidatePrs[0]
  const explicitUrl = (classification?.culprit_pr_url || '').trim()
  const targetUrl = explicitUrl || topPr?.url || ''
  const parsed = targetUrl ? parsePrLink(targetUrl) : null
  const explicitVerdict = classification?.pr_verdict

  if (explicitVerdict === 'not_applicable' || (category === 'environment' && !isCodeRelated && !targetUrl)) {
    return {
      verdict: 'not_applicable',
      label: '非代码改动引入',
      color: 'default',
      prUrl: '',
      prNumber: null,
      note: category === 'workflow_execution' ? '属于 workflow 执行异常' : '属于环境/基础设施原因',
    }
  }

  if (explicitVerdict === 'confirmed') {
    return {
      verdict: 'confirmed',
      label: '已锁定引入 PR',
      color: 'error',
      prUrl: targetUrl,
      prNumber: parsed?.number || null,
      note: '',
    }
  }

  if (explicitVerdict === 'suspected') {
    return {
      verdict: 'suspected',
      label: '未锁定 · 首要疑似',
      color: 'warning',
      prUrl: targetUrl,
      prNumber: parsed?.number || null,
      note: '需 bisect / revert 复跑验证',
    }
  }

  if (explicitVerdict === 'inconclusive') {
    return {
      verdict: 'inconclusive',
      label: '暂未锁定引入 PR',
      color: 'warning',
      prUrl: targetUrl,
      prNumber: parsed?.number || null,
      note: targetUrl ? '需 bisect 确认具体引入提交' : '现有证据不足以定位单个 PR',
    }
  }

  // Legacy v1 heuristic: inspect candidate_prs and summary uncertainty wording
  if (candidatePrs.length > 0) {
    const combinedText = `${rawSummary} ${topPr?.detail || ''}`
    const isUncertain = UNCERTAIN_PR_RE.test(combinedText) || topPr?.confidence === 'low'
    if (isUncertain) {
      return {
        verdict: 'suspected',
        label: '暂未锁定 · 首要疑似',
        color: 'warning',
        prUrl: targetUrl,
        prNumber: parsed?.number || null,
        note: '静态分析未证实，需 bisect / revert 复跑确认',
      }
    }
    return {
      verdict: 'confirmed',
      label: '高度疑似引入 PR',
      color: 'volcano',
      prUrl: targetUrl,
      prNumber: parsed?.number || null,
      note: '',
    }
  }

  if (isCodeRelated) {
    return {
      verdict: 'inconclusive',
      label: '暂未锁定引入 PR',
      color: 'default',
      prUrl: '',
      prNumber: null,
      note: '未识别出明确候选 PR',
    }
  }
  return null
}

const VERBOSE_COMMIT_TAIL_RE = /[：:]\s*[^。]*?(?:[0-9a-f]{12,40}|相差\s*\d+\s*个提交|代码版本)[^。]*[。.]?$/i

export function extractCommitDiffMap(
  text: string,
  comparisons?: StructuredComparison[],
): Record<string, number> {
  const map: Record<string, number> = {}
  const match = text.match(/(?:相差|共)\s*(\d+)\s*个提交/)
  if (!match) return map
  const count = Number(match[1])
  if (!Number.isFinite(count) || count <= 0) return map

  const matched = comparisons?.find((item) => {
    const shortPass = (item.successful_sha || '').slice(0, 7).toLowerCase()
    return shortPass && text.toLowerCase().includes(shortPass)
  }) || comparisons?.find((item) => item.successful_sha && item.successful_sha !== item.failed_sha)

  if (matched) {
    const key = `${matched.repository}|${matched.successful_sha || ''}|${matched.failed_sha}`
    map[key] = count
  }
  return map
}

export function cleanHeadline(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return trimmed
  const stripped = trimmed.replace(VERBOSE_COMMIT_TAIL_RE, '').replace(/[：:，,。.\s]+$/, '').trim()
  return stripped || trimmed
}

export function deriveStructuredConclusion(
  classification: StructuredPayload['classification'] | undefined,
  localization: StructuredPayload['localization'] | undefined,
  ledger: StructuredPayload | null,
  analysis: FailureAnalysis,
): DerivedConclusion {
  const rawSummary = (classification?.summary || analysis.root_cause_summary || '').trim()
  const explicitHeadline = (classification?.headline || '').trim()
  const explicitDirectCause = (classification?.direct_cause || '').trim()
  const explicitStep = (classification?.failed_step || '').trim()
  const explicitError = (classification?.error_signal || '').trim()

  let failedStep = explicitStep
  let errorSignal = explicitError

  if (!failedStep && rawSummary) {
    const stepMatch = rawSummary.match(/失败步骤(?:为|是)[「『"']?([^」』"',，。；\n]+)[」』"']?/)
    if (stepMatch?.[1]) failedStep = stepMatch[1].trim()
  }
  if (!errorSignal && rawSummary) {
    const errMatch = rawSummary.match(
      /((?:AssertionError|RuntimeError|ValueError|TimeoutError|OSError|CUDAError|AttributeError|ImportError|ModuleNotFoundError|KeyError|TypeError|FAILED)[^。；\n]{0,100})/,
    )
    if (errMatch?.[1]) errorSignal = errMatch[1].trim()
  }

  let headline = explicitHeadline
  let directCause = explicitDirectCause

  if (!headline || !directCause) {
    const points = splitSentencesToPoints(rawSummary)
    const usedIndexes = new Set<number>()

    if (!headline) {
      const verdictIdx = points.findIndex((s) => CONCLUSION_SENTENCE_RE.test(s))
      if (verdictIdx !== -1) {
        headline = points[verdictIdx].replace(/^因此/, '').trim()
        usedIndexes.add(verdictIdx)
      }
    }

    if (!directCause) {
      const causeIdx = points.findIndex((s, idx) => !usedIndexes.has(idx) && DIRECT_CAUSE_SENTENCE_RE.test(s))
      if (causeIdx !== -1) {
        directCause = points[causeIdx].replace(/^(?:根因|直接原因)(?:是|为)[：:\s]*/, '').trim()
        usedIndexes.add(causeIdx)
      } else {
        const symptomIdx = points.findIndex((s, idx) => !usedIndexes.has(idx) && SYMPTOM_STEP_SENTENCE_RE.test(s))
        if (symptomIdx !== -1) {
          directCause = points[symptomIdx]
          usedIndexes.add(symptomIdx)
        }
      }
    }

    if (failedStep) {
      points.forEach((s, idx) => {
        if (!usedIndexes.has(idx) && SYMPTOM_STEP_SENTENCE_RE.test(s)) {
          usedIndexes.add(idx)
        }
      })
    }

    if (!headline) {
      const firstRemaining = points.findIndex((_, idx) => !usedIndexes.has(idx))
      if (firstRemaining !== -1) {
        headline = points[firstRemaining]
        usedIndexes.add(firstRemaining)
      } else {
        headline = directCause || points[0] || '暂无结论摘要'
        if (headline === directCause) directCause = ''
      }
    }
  }

  const commitDiffBySha = extractCommitDiffMap(`${headline} ${rawSummary}`, localization?.comparisons)
  headline = cleanHeadline(headline)
  const prSummary = derivePRSummary(classification, localization, rawSummary)

  const rawSuggestionList = (ledger?.suggestions || []).map((s) => s.trim()).filter(Boolean)
  const rawSuggestionText = (ledger?.suggestion || analysis.improvement_measures_summary || '').trim()
  const suggestions = rawSuggestionList.length > 0
    ? rawSuggestionList
    : splitNumberedItems(rawSuggestionText)

  return {
    headline,
    prSummary,
    directCause,
    failedStep,
    errorSignal,
    commitDiffBySha,
    rawSummary,
    suggestions,
  }
}

export interface DerivedPRView {
  title: string
  confidence: string | null
  reason: string
  caveat: string
  points: string[]
}

export function derivePRView(pr: StructuredCandidatePR): DerivedPRView {
  if (pr.title || pr.reason || pr.caveat) {
    return {
      title: (pr.title || '').trim(),
      confidence: pr.confidence || null,
      reason: (pr.reason || '').trim(),
      caveat: (pr.caveat || '').trim(),
      points: [],
    }
  }
  const detail = (pr.detail || '').trim()
  if (!detail) {
    return { title: '', confidence: pr.confidence || null, reason: '', caveat: '', points: [] }
  }
  const parts = splitSentencesToPoints(detail)
  const first = parts[0] || ''
  const looksLikeTitle = /^\[[^\]]+\]/.test(first) || first.includes('（提交')
  const title = looksLikeTitle ? first.replace(/（提交\s*[0-9a-f]{7,40}）[。.]?$/i, '').replace(/[。.]$/, '').trim() : ''
  const rest = looksLikeTitle ? parts.slice(1) : parts

  let caveat = ''
  const points: string[] = []
  for (const item of rest) {
    if (/^(?:结论|但静态|但需|存疑|未证实)/.test(item) && !caveat) {
      caveat = item.replace(/^结论[：:]\s*/, '')
    } else {
      points.push(item)
    }
  }
  return {
    title,
    confidence: pr.confidence || null,
    reason: '',
    caveat,
    points,
  }
}

export type ActivityState = 'done' | 'working' | 'retry' | 'failed' | 'recorded'

export interface ActivityRow {
  key: string
  label: string
  detail?: string
  time?: string
  state: ActivityState
}

export function collectActivities(events: TraceEvent[], active: boolean): ActivityRow[] {
  const rows: ActivityRow[] = []
  const pending = new Map<string, ActivityRow>()

  events.forEach((event, idx) => {
    if (event.kind === 'tool/call') {
      const row: ActivityRow = {
        key: event.callId || `tool-${idx}`,
        label: resolveToolLabel(event.tool || event.tool_name),
        detail: event.detail,
        time: event.time,
        state: active ? 'working' : 'recorded',
      }
      rows.push(row)
      if (event.callId) pending.set(event.callId, row)
    } else if (event.kind === 'tool/result' && event.callId) {
      const row = pending.get(event.callId)
      if (row) {
        row.state = event.failed ? 'failed' : 'done'
        pending.delete(event.callId)
      }
    } else if (event.kind === 'llm/retry') {
      const label = event.retry != null && event.maxRetries != null
        ? `模型请求重试 (${event.retry}/${event.maxRetries})`
        : '模型请求重试'
      rows.push({
        key: `retry-${idx}`,
        label,
        detail: event.detail,
        time: event.time,
        state: 'retry',
      })
    } else if (event.kind === 'stage' && event.detail) {
      rows.push({
        key: `stage-${idx}`,
        label: event.detail,
        time: event.time,
        state: 'done',
      })
    }
  })

  if (!active) {
    for (const row of pending.values()) row.state = 'recorded'
  }
  return rows
}

export function currentActivityLabel(analysis: FailureAnalysis, last?: TraceEvent): string {
  if (analysis.analysis_status === 'completed') return '分析已完成'
  if (analysis.analysis_status === 'reused') return '复用历史分析'
  if (analysis.analysis_status === 'failed') {
    const reason = (analysis.error_message || analysis.error_detail || '').trim()
    return reason ? `分析失败 · ${reason}` : '分析失败'
  }
  if (analysis.analysis_status === 'cancelled') return '分析已取消'
  if (analysis.analysis_phase === 'queued' && !last) return '排队中，等待后台领取'
  if (last?.kind === 'step/start') {
    return `等待模型响应${last.step != null ? ` · 第 ${last.step} 步` : ''}`
  }
  if (last?.kind === 'llm/retry') {
    return last.retry != null && last.maxRetries != null
      ? `模型请求重试 (${last.retry}/${last.maxRetries})`
      : '模型请求重试中'
  }
  if (last?.kind === 'tool/call') {
    const label = resolveToolLabel(last.tool || last.tool_name)
    return last.detail ? `${label} · ${last.detail}` : label
  }
  if (last?.kind === 'turn/end') return '正在整理分析结果'
  if (last?.kind === 'stage' && last.detail) return last.detail
  return last ? '分析中' : '正在启动分析会话'
}
