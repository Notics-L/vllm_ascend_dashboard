import { keepPreviousData, useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import * as api from '../services/prPipeline'
import type { PRPipelineView } from '../utils/prPipelineViews'

// Refresh only the visible view, with its existing filters, period and pagination.
export function refreshPRView(client: QueryClient, view: PRPipelineView['id']) {
  return client.refetchQueries({
    type: 'active',
    predicate: ({ queryKey: [key] }) =>
      key === `pr-pipeline-${view}` ||
      (view === 'overview' && key === 'pr-pipeline-trends') ||
      ((view === 'overview' || view === 'metrics') && key === 'pr-pipeline-branches'),
  }, { throwOnError: true })
}

const invalidatePRPipelineQueries = (queryClient: ReturnType<typeof useQueryClient>) => {
  queryClient.invalidateQueries({
    predicate: (query) => {
      const key = query.queryKey[0]
      return typeof key === 'string' && key.startsWith('pr-pipeline-')
    },
  })
}

const viewQuery = { staleTime: 0, retry: false } as const

export const usePRPipelineBranches = (enabled: boolean) => useQuery({
  queryKey: ['pr-pipeline-branches'],
  enabled,
  queryFn: ({ signal }) => api.getBranches(signal),
  staleTime: 5 * 60 * 1000,
  retry: false,
})

export const usePRPipelineOverview = (scope: api.PRScope) => useQuery({
  ...viewQuery,
  queryKey: ['pr-pipeline-overview', scope],
  queryFn: ({ signal }) => api.getOverview(scope, signal),
})

export const usePRPipelineKanban = (state: string, includeDraft: boolean, limitPerStage: number) =>
  useQuery({
    ...viewQuery,
    queryKey: ['pr-pipeline-kanban', state, includeDraft, limitPerStage],
    queryFn: ({ signal }) => api.getKanban(signal, state, includeDraft, limitPerStage),
  })

export const usePRPipelineList = (params: api.PRListParams) => useQuery({
  ...viewQuery,
  queryKey: ['pr-pipeline-list', params],
  queryFn: ({ signal }) => api.getList(params, signal),
  placeholderData: keepPreviousData,
})

export const usePRPipelineMetrics = (scope: api.PRScope) => useQuery({
  ...viewQuery,
  queryKey: ['pr-pipeline-metrics', scope],
  queryFn: ({ signal }) => api.getMetrics(scope, signal),
})

export const usePRPipelineContributors = (
  days: number, type: string, skip: number, limit: number, company?: string, sortBy?: string,
) => useQuery({
  ...viewQuery,
  queryKey: ['pr-pipeline-contributors', days, type, skip, limit, company, sortBy],
  queryFn: ({ signal }) => api.getContributors(days, signal, type, skip, limit, company, sortBy),
  placeholderData: keepPreviousData,
})

export const usePRPipelineTrends = (scope: api.PRScope) => useQuery({
  ...viewQuery,
  enabled: !scope.legacy,
  queryKey: ['pr-pipeline-trends', scope],
  queryFn: ({ signal }) => api.getTrends(scope, signal),
})

export const usePRDetail = (prNumber?: number) => {
  return useQuery({
    queryKey: ['pr-pipeline-detail', prNumber],
    queryFn: () => api.getPRDetail(prNumber!),
    enabled: !!prNumber,
  })
}

export const usePRPipelineHistoricalSync = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (params?: { phases?: string[]; monthsBack?: number }) =>
      api.historicalSyncPRPipeline(params?.phases, params?.monthsBack),
    onSuccess: () => {
      invalidatePRPipelineQueries(queryClient)
    },
  })
}

export function usePRDiagnosis() {
  return useMutation({
    mutationFn: (prNumber: number) => api.diagnosePR(prNumber),
  })
}
