import api from './api'

export interface RunnerCurrentJob {
  job_id?: number | null
  run_id?: number | null
  repository?: string | null
  workflow_name?: string | null
  job_name?: string | null
  job_url?: string | null
  started_at?: string | null
}

export interface RunnerInstance {
  runner_id: string
  runner_name: string
  pool_name?: string | null
  cluster_name: string
  namespace?: string | null
  status: 'idle' | 'busy' | 'offline' | 'unknown' | string
  pod_name?: string | null
  node_name?: string | null
  runner_labels: string[]
  current_job?: RunnerCurrentJob | null
  last_seen_at?: string | null
  created_at?: string | null
}

export interface RunnerInstanceListResponse {
  generated_at: string
  instances: RunnerInstance[]
  totals: Record<string, number>
  errors: Array<{ cluster_name: string; error: string }>
}

export interface RunnerJob {
  job_id: number
  run_id?: number | null
  repository?: string | null
  pool?: string | null
  workflow_name?: string | null
  job_name?: string | null
  status?: string | null
  conclusion?: string | null
  runner_name?: string | null
  runner_labels?: string[]
  hardware?: string | null
  queued_at?: string | null
  waiting_seconds?: number | null
  started_at?: string | null
  completed_at?: string | null
  duration_seconds?: number | null
  job_url?: string | null
  detail_url?: string | null
}

export interface RunnerInstanceFilters {
  status?: string
  cluster?: string
  repository?: string
  label?: string
}

export const listRunnerInstances = async (filters: RunnerInstanceFilters = {}) => {
  const response = await api.get<RunnerInstanceListResponse>('/runners/instances', {
    params: Object.fromEntries(Object.entries(filters).filter(([, value]) => Boolean(value))),
  })
  return response.data
}

export const listRunnerJobs = async (runnerName: string, limit = 20) => {
  const response = await api.get<RunnerJob[]>(
    `/runners/instances/${encodeURIComponent(runnerName)}/jobs`,
    { params: { limit } },
  )
  return response.data
}


export interface RunnerGroupSummary {
  name: string
  total: number
  idle: number
  busy: number
  offline: number
  unknown: number
  utilization: number
}

export interface RunnerOverviewResponse {
  generated_at: string
  totals: Record<string, number>
  by_cluster: RunnerGroupSummary[]
  by_pool: RunnerGroupSummary[]
  top_busy_pools: RunnerGroupSummary[]
  errors: Array<{ cluster_name: string; error: string }>
}

export const getRunnerOverview = async () => {
  const response = await api.get<RunnerOverviewResponse>('/runners/overview')
  return response.data
}


export interface RunnerJobFilters {
  status?: string
  repository?: string
  pool?: string
  limit?: number
}

export const listRunnerJobFeed = async (filters: RunnerJobFilters = {}) => {
  const response = await api.get<RunnerJob[]>('/runners/jobs', {
    params: Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined && value !== '')),
  })
  return response.data
}


export interface RunnerRepositoryPool {
  repository: string
  routes: number
  configured_runners: number
  target_clusters: string[]
  chip_types: string[]
  live_total: number
  idle: number
  busy: number
  offline: number
  unknown: number
  utilization: number
}

export interface RunnerPoolListResponse {
  generated_at: string
  pools: RunnerRepositoryPool[]
  errors: Array<{ cluster_name: string; error: string }>
}

export const getRunnerPools = async () => {
  const response = await api.get<RunnerPoolListResponse>('/runners/pools')
  return response.data
}


export interface RunnerAlert {
  id: string
  rule: string
  severity: 'critical' | 'warning' | 'info' | string
  title: string
  detail: string
  repository?: string | null
  cluster_name?: string | null
  pool?: string | null
  count: number
  action_url?: string | null
}

export interface RunnerAlertResponse {
  generated_at: string
  totals: Record<string, number>
  alerts: RunnerAlert[]
}

export const getRunnerAlerts = async () => {
  const response = await api.get<RunnerAlertResponse>('/runners/alerts')
  return response.data
}


export interface RunnerTrendPoint {
  captured_at: string
  live_total: number
  idle: number
  busy: number
  offline: number
  unknown: number
  queued_jobs: number
  utilization: number
}

export interface RunnerTrendResponse {
  generated_at: string
  hours: number
  repository?: string | null
  points: RunnerTrendPoint[]
}

export const getRunnerTrend = async (hours = 24) => {
  const response = await api.get<RunnerTrendResponse>('/runners/trend', { params: { hours } })
  return response.data
}


export interface RunnerCapacityItem {
  repository: string
  configured_runners: number
  live_total: number
  idle: number
  busy: number
  offline: number
  unknown: number
  queued_jobs: number
  utilization: number
  severity: 'critical' | 'warning' | 'info' | 'ok' | string
  recommendation: string
}

export interface RunnerCapacityResponse {
  generated_at: string
  totals: Record<string, number>
  items: RunnerCapacityItem[]
}

export const getRunnerCapacity = async () => {
  const response = await api.get<RunnerCapacityResponse>('/runners/capacity')
  return response.data
}


export const getRunnerCrdSample = async () => {
  const response = await api.get('/runners/diagnostics/crd-sample')
  return response.data
}


export interface RunnerDataQualityResponse {
  generated_at: string
  clusters_total: number
  clusters_ok: number
  clusters_failed: number
  runners_total: number
  runner_name_rate: number
  status_known_rate: number
  pool_name_rate: number
  node_name_rate: number
  current_job_rate: number
  job_link_rate: number
  repository_match_rate: number
  errors: Array<{ cluster_name: string; error: string }>
}

export const getRunnerDataQuality = async () => {
  const response = await api.get<RunnerDataQualityResponse>('/runners/data-quality')
  return response.data
}
