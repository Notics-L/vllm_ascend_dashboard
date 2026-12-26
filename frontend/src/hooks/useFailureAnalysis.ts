import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import * as faApi from '../services/failureAnalysis'

type FailureAnalysisListOptions = {
  /**
   * Keep a page watching for scheduler-created analysis rows.  A scheduled
   * task is queued before the analysis row exists, so status-only polling
   * cannot discover it when the page was already open.
   */
  pollIntervalMs?: number
}

export const useFailureAnalysisList = (params?: {
  problem_category?: string
  analysis_status?: string
  workflow_name?: string
  days_back?: number
  job_ids?: number[]
  page?: number
  page_size?: number
}, enabled = true, options: FailureAnalysisListOptions = {}) => {
  const pollIntervalMs = options.pollIntervalMs && options.pollIntervalMs > 0
    ? options.pollIntervalMs
    : null

  return useQuery({
    queryKey: ['failure-analysis-list', params],
    queryFn: () => faApi.listFailureAnalyses(params),
    placeholderData: keepPreviousData,
    enabled,
    // Workflow detail pages also need to discover a scheduler-created row.
    // Such a row does not exist until the Collector starts the queued task,
    // so polling only while an existing item is "analyzing" misses it.
    refetchInterval: pollIntervalMs ?? ((query) => {
      const data = query.state.data as { items?: Array<{ analysis_status?: string }> } | undefined
      // The analysis POST returns immediately while work continues in the
      // backend. Keep the workflow table fresh until every active item exits.
      return data?.items?.some(item => item.analysis_status === 'analyzing')
        ? 3000
        : false
    }),
    refetchOnWindowFocus: true,
  })
}

export const useFailureAnalysis = (analysisId: number | null) => {
  return useQuery({
    queryKey: ['failure-analysis', analysisId],
    queryFn: () => analysisId ? faApi.getFailureAnalysis(analysisId) : Promise.resolve(null),
    enabled: !!analysisId,
    refetchInterval: (query) => {
      const data = query.state.data as { analysis_status?: string } | null
      // 分析进行中时每 3 秒轮询一次，完成后停止
      if (data?.analysis_status === 'analyzing') return 3000
      return false
    },
  })
}

export const useFailureAnalysisReport = (analysisId: number | null) => {
  return useQuery({
    queryKey: ['failure-analysis-report', analysisId],
    queryFn: () => analysisId ? faApi.getFailureAnalysisReport(analysisId) : Promise.resolve(null),
    enabled: !!analysisId,
  })
}

export const useFailureAnalysisKnowledgeGraph = (analysisId: number | null) => {
  return useQuery({
    queryKey: ['failure-analysis-knowledge-graph', analysisId],
    queryFn: () => analysisId ? faApi.getFailureAnalysisKnowledgeGraph(analysisId) : Promise.resolve(null),
    enabled: !!analysisId,
  })
}

export const useJobFailureAnalysis = (jobId: number | null) => {
  return useQuery({
    queryKey: ['job-failure-analysis', jobId],
    queryFn: () => jobId ? faApi.getJobFailureAnalysis(jobId) : Promise.resolve(null),
    enabled: !!jobId,
    refetchInterval: (query) => {
      const data = query.state.data as { analysis_status?: string } | null
      if (data?.analysis_status === 'analyzing') return 3000
      return false
    },
  })
}

export const useAnalyzeFailedJob = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ jobId, force = false }: { jobId: number; force?: boolean }) =>
      faApi.analyzeFailedJob(jobId, force),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['failure-analysis-list'] })
      queryClient.invalidateQueries({ queryKey: ['job-failure-analysis'] })
      queryClient.invalidateQueries({ queryKey: ['failure-analysis'] })
      queryClient.invalidateQueries({ queryKey: ['failure-analysis-report'] })
      queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
    },
  })
}

export const useCancelAnalysis = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (jobId: number) => faApi.cancelAnalysis(jobId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['failure-analysis-list'] })
      queryClient.invalidateQueries({ queryKey: ['job-failure-analysis'] })
      queryClient.invalidateQueries({ queryKey: ['failure-analysis'] })
    },
  })
}

export const useBatchAnalyzeDailyFailures = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (ids: number[]) => faApi.batchAnalyzeDailyFailures(ids),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['failure-analysis-list'] })
      queryClient.invalidateQueries({ queryKey: ['job-failure-analysis'] })
      queryClient.invalidateQueries({ queryKey: ['failure-analysis'] })
      queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
      queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
    },
  })
}

export const useAnalyzeBatch = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ daysBack = 7 }: { daysBack?: number }) =>
      faApi.analyzeBatch(daysBack),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['failure-analysis-list'] })
      queryClient.invalidateQueries({ queryKey: ['job-failure-analysis'] })
      queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
    },
  })
}
