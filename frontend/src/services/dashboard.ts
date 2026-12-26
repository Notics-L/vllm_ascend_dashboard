import api from './api'
import type { CIResult } from './ci'

export interface WorkflowLatestResult {
  workflow_name: string
  hardware: string | null
  latest_run: (Pick<CIResult, 'run_id' | 'conclusion' | 'started_at' | 'duration_seconds'> & {
    status: string | null
    github_html_url: string | null
  }) | null
}

export interface ModelLatestResult {
  model_id: number
  model_name: string
  series: string | null
  report_id: number | null
  status: 'success' | 'failure' | 'running' | null
  accuracy: number | null
  throughput: number | null
  first_token_latency: number | null
  created_at: string | null
  github_html_url: string | null
}

export async function getWorkflowLatestResults() {
  return (await api.get<WorkflowLatestResult[]>('/ci/workflows/latest')).data
}

export async function getModelLatestResults() {
  return (await api.get<ModelLatestResult[]>('/models/latest-results')).data
}
