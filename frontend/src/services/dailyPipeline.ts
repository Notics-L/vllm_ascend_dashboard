import api from './api'
import type { DailyCaseRecommendationPreview, DailyCaseSelectionConfig, DailySelectionInput } from '../types/dailyPipeline'
import type { DailyNotificationConsumptionPage, DailyNotificationConsumptionResult, DailyNotificationConsumptionStatus, DailyNotificationRecipient, DailyNotificationRecipientInput, DailyManualNodeInput, DailyOverviewData, DailyCase, DailyCaseUpdate, DailyCollectionRun, DailyCollectionDetail, DailyFailedCase, DailyFailedCaseDetail, DailyIssueDetail, DailyIssueItem, DailyPipelineSchedule, DailySourceRecommendation, DailyTriggerHistoryDetail, DailyTriggerHistoryPage, DailySelectionResult, DailyTriggerConfig, DailyTriggerConfigInput } from '../types/dailyPipeline'

export type { DailyCase, DailyCaseInput, DailyCaseUpdate, DailySelectionResult, NightlyCase } from '../types/dailyPipeline'


export interface DailyCasePageFilterOptions {
  hardware: string[]
  testType: string[]
  tags: string[]
  status: DailyCase['status'][]
}

export interface DailyCasePageParams {
  isDaily?: boolean
  name?: string
  hardware?: string[]
  testType?: string[]
  tags?: string[]
  status?: DailyCase['status'][]
  page?: number
  pageSize?: number
}

export interface DailyCasePageResponse {
  items: DailyCase[]
  total: number
  page: number
  pageSize: number
  filterOptions: DailyCasePageFilterOptions
}

export async function getDailyCasesPage(params: DailyCasePageParams): Promise<DailyCasePageResponse> {
  const query = new URLSearchParams()
  query.set('is_daily', String(params.isDaily ?? true))
  if (params.name?.trim()) query.set('name', params.name.trim())
  params.hardware?.forEach((v) => { if (v) query.append('hardware', v) })
  params.testType?.forEach((v) => { if (v) query.append('test_type', v) })
  params.tags?.forEach((v) => { if (v) query.append('tags', v) })
  params.status?.forEach((v) => { if (v) query.append('status', v) })
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('page_size', String(params.pageSize))
  const response = await api.get<DailyCasePageResponse>(`/daily-pipeline/cases/paginated?${query.toString()}`, {
    headers: { 'Cache-Control': 'no-cache' },
  })
  return response.data
}

export async function getDailyCases(isDaily: boolean): Promise<DailyCase[]> {
  const response = await api.get<DailyCase[]>('/daily-pipeline/cases', {
    params: { is_daily: isDaily },
    headers: { 'Cache-Control': 'no-cache' },
  })
  return response.data
}

export const addDailyCasesFromNightly = async (nightlyCaseIds: string[]): Promise<DailyCase[]> => {
  const response = await api.post<DailyCase[]>('/daily-pipeline/cases/from-nightly', { nightlyCaseIds })
  return response.data
}

export const updateDailyCase = async ({ id, values }: { id: string; values: Partial<DailyCaseUpdate> }): Promise<DailyCase> => {
  const response = await api.patch<DailyCase>(`/daily-pipeline/cases/${encodeURIComponent(id)}`, values)
  return response.data
}

export const deleteDailyCases = async (ids: string[]): Promise<{ deleted: number }> => {
  const response = await api.delete<{ deleted: number }>('/daily-pipeline/cases', { data: { ids } })
  return response.data
}

export async function getDailyRecommendedCases(signal?: AbortSignal): Promise<DailyCaseRecommendationPreview> {
  return (await api.get<DailyCaseRecommendationPreview>('/daily-pipeline/cases/recommendation-preview', { signal })).data
}

export async function analyzeDailyRecommendedCases(): Promise<{ status: 'queued' | 'running' | 'completed' }> {
  return (await api.post<{ status: 'queued' | 'running' | 'completed' }>('/daily-pipeline/cases/recommendations/analyze')).data
}

export const getDailyCaseSelectionConfig = async (): Promise<DailyCaseSelectionConfig> => {
  return (await api.get<DailyCaseSelectionConfig>('/daily-pipeline/cases/selection')).data
}

export const saveDailyCaseSelection = async (selection: DailySelectionInput): Promise<DailySelectionResult> => {
  const response = await api.put<DailySelectionResult>('/daily-pipeline/cases/selection', selection)
  return response.data
}

export const updateDailyCaseStatuses = async ({ ids, status }: { ids: string[]; status: DailyCase['status'] }): Promise<{ updated: number }> => {
  const response = await api.patch<{ updated: number }>('/daily-pipeline/cases/status', { ids, status })
  return response.data
}

export const getDailySchedule = async (): Promise<DailyPipelineSchedule> => {
  const response = await api.get<DailyPipelineSchedule>('/daily-pipeline/schedule')
  return response.data
}

export const saveDailySchedule = async (cron: string): Promise<DailyPipelineSchedule> => {
  const response = await api.put<DailyPipelineSchedule>('/daily-pipeline/schedule', { cron })
  return response.data
}

export const getDailyTriggerConfig = async (): Promise<DailyTriggerConfig> => {
  const response = await api.get<DailyTriggerConfig | null>('/daily-pipeline/trigger-config', {
    validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
  })
  if (response.status === 404 || !response.data) {
    return { cron: null, githubTokenConfigured: false }
  }
  return response.data
}

export const saveDailyTriggerConfig = async (values: DailyTriggerConfigInput): Promise<DailyTriggerConfig> => {
  const response = await api.put<DailyTriggerConfig>('/daily-pipeline/trigger-config', values)
  return response.data
}

export const syncDailyTriggerWorkflow = async (): Promise<DailyTriggerConfig> => {
  const response = await api.post<DailyTriggerConfig>('/daily-pipeline/trigger-config/sync-workflow', {})
  return response.data
}

export const testDailyTriggerConnection = async (githubToken?: string) => {
  const response = await api.post<{ verified: boolean; detail: string }>('/daily-pipeline/trigger-config/test-connection',
    githubToken ? { githubToken } : {})
  return response.data
}

export interface ManualTriggerDailyInput {
  includeInRecommendation: boolean
  consumeRecommendedCases: boolean
}

export const triggerDailyPipeline = async (
  input: ManualTriggerDailyInput,
): Promise<DailyTriggerHistoryDetail> => {
  const response = await api.post<DailyTriggerHistoryDetail>('/daily-pipeline/trigger', input)
  return response.data
}

export async function getDailySourceRecommendation(branch: string, repository: string, signal?: AbortSignal) {
  const response = await api.get<DailySourceRecommendation>('/daily-pipeline/source-ref-recommendation', {
    params: { branch, repository },
    signal,
    validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
  })
  return response.status === 404 ? null : response.data
}

export const previewDailySchedule = async (cron: string, signal?: AbortSignal): Promise<DailyPipelineSchedule> => {
  const response = await api.post<DailyPipelineSchedule>('/daily-pipeline/schedule/preview', { cron }, { signal })
  return response.data
}

export const getDailyTriggerHistory = async (page: number, pageSize: number): Promise<DailyTriggerHistoryPage> => {
  const response = await api.get<DailyTriggerHistoryPage>('/daily-pipeline/trigger-history', { params: { page, page_size: pageSize } })
  return response.data
}

export const getDailyTriggerHistoryDetail = async (id: string): Promise<DailyTriggerHistoryDetail> => {
  const response = await api.get<DailyTriggerHistoryDetail>(`/daily-pipeline/trigger-history/${encodeURIComponent(id)}`)
  return response.data
}

export const deleteDailyTriggerHistory = async (ids: string[]): Promise<{ deleted: number }> => {
  const response = await api.delete<{ deleted: number }>('/daily-pipeline/trigger-history', { data: { ids } })
  return response.data
}

export interface DailyCollectionRunsPageParams {
  results?: string[]
  page?: number
  pageSize?: number
}

export interface DailyCollectionRunsPageResponse {
  items: DailyCollectionRun[]
  total: number
  page: number
  pageSize: number
}

export const getDailyCollectionRunsPage = async (
  params: DailyCollectionRunsPageParams,
): Promise<DailyCollectionRunsPageResponse> => {
  const query = new URLSearchParams()
  params.results?.forEach((v) => { if (v) query.append('results', v) })
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('page_size', String(params.pageSize))
  const qs = query.toString()
  return (await api.get<DailyCollectionRunsPageResponse>(
    qs ? `/daily-pipeline/collection/runs/paginated?${qs}` : '/daily-pipeline/collection/runs/paginated',
    { headers: { 'Cache-Control': 'no-cache' } },
  )).data
}

export const getDailyCollectionRuns = async (): Promise<DailyCollectionRun[]> => {
  return (await api.get('/daily-pipeline/collection/runs')).data
}

export const getDailyCollectionDetail = async (id: string): Promise<DailyCollectionDetail> => {
  return (await api.get(`/daily-pipeline/collection/runs/${encodeURIComponent(id)}`)).data
}

export const recollectDailyRun = async (id: string): Promise<{ status: '等待采集' }> => {
  return (await api.post(`/daily-pipeline/collection/runs/${encodeURIComponent(id)}/recollect`)).data
}

export const deleteDailyCollectionRuns = async (runIds: number[]): Promise<{ deleted: number }> => {
  return (await api.delete<{ deleted: number }>('/daily-pipeline/collection/runs', { data: { runIds } })).data
}

export interface DailyFailedCasesPageFilterOptions {
  hardware: string[]
  problemCategory: string[]
  issue: string[]
  processingProgress: string[]
}

export interface DailyFailedCasesPageParams {
  runId?: string
  name?: string
  hardware?: string[]
  group?: string[]
  problemCategory?: string[]
  collectedStart?: string
  collectedEnd?: string
  issue?: string[]
  processingProgress?: string[]
  processingResult?: string[]
  page?: number
  pageSize?: number
}

export interface DailyFailedCasesPageResponse {
  items: DailyFailedCase[]
  total: number
  page: number
  pageSize: number
  filterOptions: DailyFailedCasesPageFilterOptions
}

export const getDailyFailedCasesPage = async (
  params: DailyFailedCasesPageParams,
): Promise<DailyFailedCasesPageResponse> => {
  const query = new URLSearchParams()
  if (params.runId?.trim()) query.set('run_id', params.runId.trim())
  if (params.name?.trim()) query.set('name', params.name.trim())
  params.hardware?.forEach((v) => { if (v) query.append('hardware', v) })
  params.group?.forEach((v) => { if (v) query.append('group', v) })
  params.problemCategory?.forEach((v) => { if (v) query.append('problem_category', v) })
  if (params.collectedStart) query.set('collected_start', params.collectedStart)
  if (params.collectedEnd) query.set('collected_end', params.collectedEnd)
  params.issue?.forEach((v) => { if (v) query.append('issue', v) })
  params.processingProgress?.forEach((v) => { if (v) query.append('processing_progress', v) })
  params.processingResult?.forEach((v) => { if (v) query.append('processing_result', v) })
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('page_size', String(params.pageSize))
  const qs = query.toString()
  return (await api.get<DailyFailedCasesPageResponse>(
    qs ? `/daily-pipeline/failed-cases/paginated?${qs}` : '/daily-pipeline/failed-cases/paginated',
    { headers: { 'Cache-Control': 'no-cache' } },
  )).data
}

export const getDailyFailedCases = async (): Promise<DailyFailedCase[]> => {
  return (await api.get<DailyFailedCase[]>('/daily-pipeline/failed-cases')).data
}

export const getDailyIssueDetail = async (number: number): Promise<DailyIssueDetail> => {
  return (await api.get<DailyIssueDetail>(`/daily-pipeline/issues/${number}`)).data
}

export interface DailyIssuesPageParams {
  number?: string
  title?: string
  state?: DailyIssueItem['state'][]
  runId?: string
  page?: number
  pageSize?: number
}

export interface DailyIssuesPageResponse {
  items: DailyIssueItem[]
  total: number
  page: number
  pageSize: number
}

export const getDailyIssuesPage = async (
  params: DailyIssuesPageParams,
): Promise<DailyIssuesPageResponse> => {
  const query = new URLSearchParams()
  if (params.number?.trim()) query.set('number', params.number.trim())
  if (params.title?.trim()) query.set('title', params.title.trim())
  params.state?.forEach((v) => { if (v) query.append('state', v) })
  if (params.runId?.trim()) query.set('run_id', params.runId.trim())
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('page_size', String(params.pageSize))
  const qs = query.toString()
  return (await api.get<DailyIssuesPageResponse>(
    qs ? `/daily-pipeline/issues/paginated?${qs}` : '/daily-pipeline/issues/paginated',
    { headers: { 'Cache-Control': 'no-cache' } },
  )).data
}

export const getDailyIssues = async (): Promise<DailyIssueItem[]> => {
  return (await api.get<DailyIssueItem[]>('/daily-pipeline/issues')).data
}

export const getDailyFailedCase = async (id: string): Promise<DailyFailedCaseDetail> => {
  return (await api.get<DailyFailedCaseDetail>(`/daily-pipeline/failed-cases/${encodeURIComponent(id)}`)).data
}

export async function shareDailyProcessingFlow(values: { failureIds: string[]; targetFailureId: string }) {
  return (await api.post<{ flowId: string }>('/daily-pipeline/failed-cases/processing-flow/share', values)).data
}

export async function unshareDailyProcessingFlow(failureId: string) {
  return (await api.post<{ unshared: boolean }>(
    `/daily-pipeline/failed-cases/${encodeURIComponent(failureId)}/processing-flow/unshare`,
  )).data
}

export async function updateDailyVersionFlow({ failureId, values }: {
  failureId: string
  values: import('../types/dailyPipeline').DailyVersionFlowInput
}) {
  return (await api.post<{ status: string }>(
    `/daily-pipeline/failed-cases/${encodeURIComponent(failureId)}/version-flow`, values,
  )).data
}

export const closeDailyIssues = async (numbers: number[]): Promise<{ closed: number }> => {
  return (await api.post<{ closed: number }>('/daily-pipeline/issues/close', { numbers })).data
}

export const deleteDailyIssues = async (numbers: number[]): Promise<{ deleted: number }> => {
  return (await api.delete<{ deleted: number }>('/daily-pipeline/issues', { data: { numbers } })).data
}

export const getDailyOverview = async (days: 7 | 14): Promise<DailyOverviewData> => {
  return (await api.get<DailyOverviewData>('/daily-pipeline/overview', { params: { days } })).data
}


export async function manuallyCompleteDailyNode({ nodeId, values }: { nodeId: string; values: DailyManualNodeInput }) {
  return (await api.post<{ status: string; executionId: number; automaticQueued?: boolean | null }>(
    `/daily-pipeline/processing/nodes/${encodeURIComponent(nodeId)}/manual-complete`, values,
  )).data
}


export type DailyProcessingRollback =
  | { nodeId: string }
  | { failureId: string; stage: import('../types/dailyPipeline').DailyVersionStage }

export async function rollbackDailyProcessing(input: DailyProcessingRollback) {
  if ('nodeId' in input) {
    await api.post(`/daily-pipeline/processing/nodes/${encodeURIComponent(input.nodeId)}/rollback`, {})
  } else {
    await api.post(`/daily-pipeline/failed-cases/${encodeURIComponent(input.failureId)}/version-flow/rollback`, {
      stage: input.stage,
    })
  }
}

export async function rerunDailyWorkflow({ runId, sourceRunId }: { runId: string; sourceRunId: string }) {
  const url = `/daily-pipeline/collection/runs/${encodeURIComponent(runId)}/workflows/${encodeURIComponent(sourceRunId)}/rerun-failed`
  return (await api.post<{ collectionQueued: boolean }>(url, {})).data
}

export async function retryDailyProcessing({ nodeId }: { nodeId: string }) {
  return (await api.post<{ queued: boolean }>(`/daily-pipeline/processing/nodes/${encodeURIComponent(nodeId)}/retry`, {})).data
}


export interface DailyNotificationRecipientsPageFilterOptions {
  githubName: string[]
  name: string[]
}

export interface DailyNotificationRecipientsPageParams {
  githubName?: string[]
  name?: string[]
  page?: number
  pageSize?: number
}

export interface DailyNotificationRecipientsPageResponse {
  items: DailyNotificationRecipient[]
  total: number
  page: number
  pageSize: number
  filterOptions: DailyNotificationRecipientsPageFilterOptions
}

export async function getDailyNotificationRecipientsPage(
  params: DailyNotificationRecipientsPageParams,
): Promise<DailyNotificationRecipientsPageResponse> {
  const query = new URLSearchParams()
  params.githubName?.forEach((v) => { if (v) query.append('github_name', v) })
  params.name?.forEach((v) => { if (v) query.append('name', v) })
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('page_size', String(params.pageSize))
  const qs = query.toString()
  return (await api.get<DailyNotificationRecipientsPageResponse>(
    qs ? `/daily-pipeline/notification-recipients/paginated?${qs}` : '/daily-pipeline/notification-recipients/paginated',
    { headers: { 'Cache-Control': 'no-cache' } },
  )).data
}

export async function getDailyNotificationRecipients(): Promise<DailyNotificationRecipient[]> {
  return (await api.get('/daily-pipeline/notification-recipients')).data
}

export async function saveDailyNotificationRecipient({ id, values }: { id?: number; values: DailyNotificationRecipientInput }): Promise<DailyNotificationRecipient> {
  return id
    ? (await api.put(`/daily-pipeline/notification-recipients/${id}`, values)).data
    : (await api.post('/daily-pipeline/notification-recipients', values)).data
}

export async function deleteDailyNotificationRecipient(ids: number[]) {
  return (await api.delete('/daily-pipeline/notification-recipients', { data: { ids } })).data
}


export async function getDailyFailureNotificationConfig(): Promise<{ githubNames: string[] }> {
  const response = await api.get<{ githubNames?: string[] | null } | null>('/daily-pipeline/failure-notification-config', {
    validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
  })
  return { githubNames: response.status === 404 ? [] : response.data?.githubNames ?? [] }
}

export async function saveDailyFailureNotificationConfig(githubNames: string[]): Promise<{ githubNames: string[] }> {
  return (await api.put('/daily-pipeline/failure-notification-config', { githubNames })).data
}

export async function getDailyNotificationRecords(page: number, pageSize: number, result?: DailyNotificationConsumptionResult, status?: DailyNotificationConsumptionStatus): Promise<DailyNotificationConsumptionPage> {
  return (await api.get('/daily-pipeline/notification-records', {
    params: { page, page_size: pageSize, result, status },
    headers: { 'Cache-Control': 'no-cache' },
  })).data
}
