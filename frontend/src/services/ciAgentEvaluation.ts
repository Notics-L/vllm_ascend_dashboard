import api from './api'

export type CIEvaluationVerdict = 'bingo' | 'garbage' | null
export type CIEvaluationRatingStatus = 'all' | 'rated' | 'unrated' | 'garbage'

export interface CIEvaluationReview {
  classification: CIEvaluationVerdict
  localization: CIEvaluationVerdict
  reason: string
  reviewer: string
  updated_at: string | null
}

export interface CIEvaluationCandidatePR {
  url: string
  title: string
  confidence: string
}

export interface CIEvaluationRow {
  id: number
  analysis_id: number | null
  job_id: number
  run_id: number
  run_url: string
  job_url: string
  workflow_name: string
  job_name: string
  case_name: string
  branch: string | null
  hardware: string | null
  failure_date: string | null
  analyzed_at: string | null
  llm_model: string | null
  problem_category: string | null
  secondary_categories: string[]
  headline: string
  pr_verdict: string | null
  culprit_pr_url: string | null
  candidate_prs: CIEvaluationCandidatePR[]
  has_classification: boolean
  has_localization: boolean
  outcome?: 'accurate' | 'inaccurate' | 'unlocated' | 'pending'
  unlocated_reason?: string | null
  review: CIEvaluationReview | null
}

export interface CIEvaluationPageResponse {
  total: number
  page: number
  page_size: number
  items: CIEvaluationRow[]
}

export interface CIEvaluationQueryParams {
  page: number
  page_size: number
  start_date?: string
  end_date?: string
  keyword?: string
  category?: string
  rating_status?: CIEvaluationRatingStatus
}

export interface CIEvaluationSavePayload {
  classification: CIEvaluationVerdict
  localization: CIEvaluationVerdict
  reason: string
  previous_updated_at?: string | null
}

export async function getCIAgentEvaluations(
  params: CIEvaluationQueryParams,
  signal?: AbortSignal,
): Promise<CIEvaluationPageResponse> {
  const response = await api.get<CIEvaluationPageResponse>('/ci/agent-evaluation/analyses', {
    params,
    signal,
  })
  return response.data
}

export async function saveCIAgentEvaluation(
  evalId: number,
  payload: CIEvaluationSavePayload,
): Promise<CIEvaluationReview | null> {
  const response = await api.put<CIEvaluationReview | null>(
    `/ci/agent-evaluation/analyses/${evalId}`,
    payload,
  )
  return response.data
}

export async function deleteCIAgentEvaluation(
  evalId: number,
): Promise<{ deleted: number; message: string }> {
  const response = await api.delete<{ deleted: number; message: string }>(
    `/ci/agent-evaluation/analyses/${evalId}`,
  )
  return response.data
}

export async function deleteCIAgentEvaluations(
  ids: number[],
): Promise<{ deleted: number; message: string }> {
  const qs = ids.map((id) => `ids=${encodeURIComponent(String(id))}`).join('&')
  const response = await api.delete<{ deleted: number; message: string }>(
    `/ci/agent-evaluation/analyses?${qs}`,
  )
  return response.data
}
