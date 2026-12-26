import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { message } from 'antd'
import * as jobOwnersApi from '../services/jobOwners'
import { responseErrorText } from '../utils/requestError'

/**
 * 获取 Job 责任人列表
 */
export const useJobOwners = (params?: {
  workflow_name?: string
}) => {
  return useQuery({
    queryKey: ['job-owners', params],
    queryFn: () => jobOwnersApi.getJobOwners(params),
    placeholderData: keepPreviousData,
  })
}

/**
 * 获取所有可用的 job 列表
 */
export const useAvailableJobs = (params?: {
  workflow_name?: string
}) => {
  return useQuery({
    queryKey: ['available-jobs', params],
    queryFn: () => jobOwnersApi.getAvailableJobs(params),
    placeholderData: keepPreviousData,
  })
}

/**
 * 获取单个 Job 责任人
 */
export const useJobOwner = (ownerId: number | null) => {
  return useQuery({
    queryKey: ['job-owner', ownerId],
    queryFn: () => ownerId ? jobOwnersApi.getJobOwner(ownerId) : Promise.resolve(null),
    enabled: !!ownerId,
  })
}

/**
 * 创建 Job 责任人
 */
export const useCreateJobOwner = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: jobOwnersApi.createJobOwner,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['job-owners'] })
    },
    onError: (err) => {
      message.error(responseErrorText(err) || '创建 Job 责任人失败')
    },
  })
}

/**
 * 更新 Job 责任人
 */
export const useUpdateJobOwner = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ ownerId, data }: { ownerId: number; data: Parameters<typeof jobOwnersApi.updateJobOwner>[1] }) =>
      jobOwnersApi.updateJobOwner(ownerId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['job-owners'] })
    },
    onError: (err) => {
      message.error(responseErrorText(err) || '更新 Job 责任人失败')
    },
  })
}

/**
 * 删除 Job 责任人
 */
export const useDeleteJobOwner = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: jobOwnersApi.deleteJobOwner,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['job-owners'] })
    },
    onError: (err) => {
      message.error(responseErrorText(err) || '删除 Job 责任人失败')
    },
  })
}

/**
 * 切换 Job 隐藏/显示状态
 */
export const useToggleJobHidden = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: jobOwnersApi.toggleJobHidden,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['job-owners'] })
      queryClient.invalidateQueries({ queryKey: ['hidden-jobs-list'] })
    },
    onError: (err) => {
      message.error(responseErrorText(err) || '切换 Job 隐藏状态失败')
    },
  })
}

/**
 * 获取 Job 汇总统计数据
 */
export const useJobStats = (params?: {
  days?: number | 'all'
  workflow_name?: string
  job_name?: string
}) => {
  return useQuery({
    queryKey: ['job-stats', params],
    queryFn: () => jobOwnersApi.getJobStats(params),
    placeholderData: keepPreviousData,
  })
}

/**
 * 获取所有隐藏的 Job 列表
 */
export const useHiddenJobsList = () => {
  return useQuery({
    queryKey: ['hidden-jobs-list'],
    queryFn: jobOwnersApi.getHiddenJobs,
  })
}
