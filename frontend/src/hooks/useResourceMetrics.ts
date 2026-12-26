import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import * as metricsApi from '../services/resourceMetrics'

export const useNpuMetrics = (
  params: {
    cluster_ids?: number[]
    time_range?: string
  },
  options?: { active?: boolean },
) => {
  const active = options?.active ?? true
  return useQuery({
    queryKey: ['npu-metrics', params],
    queryFn: () => metricsApi.getNpuMetrics(params),
    refetchInterval: active ? 60000 : false,
    placeholderData: (prev: metricsApi.NpuMetricsResponse | undefined) => prev,
  })
}

export const useNodeMetrics = (
  params: {
    cluster_ids?: number[]
    node_names?: string[]
    time_range?: string
  },
  options?: { active?: boolean },
) => {
  const active = options?.active ?? true
  return useQuery({
    queryKey: ['node-metrics', params],
    queryFn: () => metricsApi.getNodeMetrics(params),
    refetchInterval: active ? 60000 : false,
    placeholderData: (prev: metricsApi.NodeMetricsResponse | undefined) => prev,
  })
}

export const useResourceMetricsConfig = () => {
  return useQuery({
    queryKey: ['resource-metrics-config'],
    queryFn: metricsApi.getResourceMetricsConfig,
  })
}

export const useUpdateResourceMetricsConfig = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: metricsApi.updateResourceMetricsConfig,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['resource-metrics-config'] })
      queryClient.invalidateQueries({ queryKey: ['npu-metrics'] })
      queryClient.invalidateQueries({ queryKey: ['node-metrics'] })
    },
  })
}