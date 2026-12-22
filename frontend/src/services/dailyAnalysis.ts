import api from './api'

export const ANALYSIS_MODEL_QUERY_KEY = ['daily-pipeline', 'analysis-model'] as const

export interface AnalysisConfig {
  provider: string
  api: 'openai-completions' | 'anthropic-messages'
  baseURL: string
  model: string
  maxTokens: number
  automatic: boolean
  keyConfigured?: boolean
  apiKey?: string
}

export interface Evidence { kind: string; url: string; detail: string }
export interface Comparison { repository: string; successful_sha: string | null; failed_sha: string }
export interface Advice {
  classification?: { category: string; summary: string; evidence: Evidence[]; missing_information: string[] }
  localization?: {
    summary: string
    comparisons?: Comparison[]
    candidate_prs: { url: string; detail: string; evidence: Evidence[] }[]
    missing_information: string[]
  } | null
  localization_error?: string | null
}

export interface AdviceTurn {
  id: string
  kind: 'analysis' | 'classify' | 'locate' | 'chat'
  triggerMode: 'automatic' | 'manual'
  status: 'completed' | 'failed' | 'pending' | 'running'
  createdAt: string
  question?: string
  operator?: string
  model?: string
  analysis?: Advice
  canEvaluate: boolean
  review: Evaluation | null
  answer?: string
  error?: string
  events: { time: string; kind: string; turn?: number; step?: number; tool?: string; callId?: string; failed?: boolean; detail?: string; retry?: number; maxRetries?: number }[]
}

const prefix = '/daily-pipeline'
const path = (id: string) => prefix + '/failed-cases/' + encodeURIComponent(id) + '/analysis'

export async function getAnalysisConfig() {
  return (await api.get<Partial<AnalysisConfig>>(prefix + '/analysis/model')).data
}
export interface AnalysisConnectivityResult {
  ok: boolean
  latencyMs: number
  statusCode: number | null
  model: string
  message: string
}

export async function saveAnalysisConfig(values: AnalysisConfig) {
  return (await api.put<AnalysisConfig>(prefix + '/analysis/model', values)).data
}
export async function testAnalysisConfig(values: AnalysisConfig) {
  return (await api.post<AnalysisConnectivityResult>(prefix + '/analysis/model/test', values)).data
}
export async function getAdvice(id: string, signal?: AbortSignal) {
  return (await api.get<AdviceTurn[]>(path(id), { signal })).data
}
export async function requestAdvice(id: string, question?: string, stage?: 'classify' | 'locate') {
  await api.post(path(id), { question, stage })
}

export type Verdict = 'bingo' | 'garbage' | null
export interface Evaluation {
  classification: Verdict
  localization: Verdict
  reason: string
  reviewer: string
  updatedAt: string
}
export interface EvaluatedCase {
  id: string
  runId: string
  failureId: string
  triggeredAt: string
  name: string
  hardware: string | null
  vllmVersion: string | null
  repository: string
  jobUrl: string | null
}
export interface AnalysisRow extends EvaluatedCase {
  triggerMode: AdviceTurn['triggerMode']
  kind: Exclude<AdviceTurn['kind'], 'chat'>
  model: string | null
  createdAt: string
  analysis: Advice
  review: Evaluation | null
}
export interface InterceptionRow extends EvaluatedCase {
  confirmedPr: number
  prNumbers: number[]
  reason: string
  operator: string
}

export function analysisTriggerLabel({ kind, triggerMode }: Pick<AdviceTurn, 'kind' | 'triggerMode'>) {
  if (triggerMode === 'automatic') return '自动分析'
  if (triggerMode !== 'manual') return '—'
  return { analysis: '手动分析', classify: '手动分类', locate: '手动定位 PR', chat: '追问' }[kind]
}
type Score = { rated: number; bingo: number }
type AnalysisPage = { total: number; items: AnalysisRow[]; classification: Score; localization: Score }
type EvaluationFilters = { page: number; size: number; start?: string; end?: string; name?: string }
const evaluationPath = prefix + '/agent-evaluation'
export type EvaluationSection = 'analyses' | 'interceptions'

export async function deleteEvaluations(section: EvaluationSection, ids: string[]) {
  return (await api.delete<{ deleted: number }>(evaluationPath + '/' + section, { data: { ids } })).data
}

export async function getAnalysisPage(params: EvaluationFilters, signal: AbortSignal) {
  return (await api.get<AnalysisPage>(evaluationPath + '/analyses', { params, signal })).data
}
export async function getInterceptions(params: EvaluationFilters, signal: AbortSignal) {
  return (await api.get<{ total: number; items: InterceptionRow[] }>(evaluationPath + '/interceptions', { params, signal })).data
}
export async function saveEvaluation(id: string, values: Pick<Evaluation, 'classification' | 'localization' | 'reason'>, previousUpdate?: string) {
  return (await api.put<Evaluation | null>(evaluationPath + '/analyses/' + id, { ...values, previousUpdate })).data
}
