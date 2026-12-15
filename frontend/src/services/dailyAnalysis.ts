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
  status: 'completed' | 'failed' | 'pending' | 'running'
  createdAt: string
  question?: string
  operator?: string
  model?: string
  analysis?: Advice
  answer?: string
  error?: string
  events: { time: string; kind: string; turn?: number; step?: number; tool?: string; callId?: string; failed?: boolean; detail?: string; retry?: number; maxRetries?: number }[]
}

const prefix = '/daily-pipeline'
const path = (id: string) => prefix + '/failed-cases/' + encodeURIComponent(id) + '/analysis'

export async function getAnalysisConfig() {
  return (await api.get<Partial<AnalysisConfig>>(prefix + '/analysis/model')).data
}
export async function saveAnalysisConfig(values: AnalysisConfig) {
  return (await api.put<AnalysisConfig>(prefix + '/analysis/model', values)).data
}
export async function getAdvice(id: string) {
  return (await api.get<AdviceTurn[]>(path(id))).data
}
export async function requestAdvice(id: string, question?: string, stage?: 'classify' | 'locate') {
  await api.post(path(id), { question, stage })
}
