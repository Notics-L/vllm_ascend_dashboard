import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import * as ciApi from '../services/ci'

/**
 * 获取 workflow 列表
 */
export const useWorkflows = () => {
  return useQuery({
    queryKey: ['ci-workflows'],
    queryFn: ciApi.getWorkflows,
  })
}

/**
 * 获取 CI 运行列表
 */
export const useRuns = (params?: {
  workflow_name?: string
  status?: string
  hardware?: string
  start_time?: string
  end_time?: string
  limit?: number
}, enabled = true) => {
  return useQuery({
    queryKey: ['ci-runs', params],
    queryFn: () => ciApi.getRuns(params),
    placeholderData: keepPreviousData,
    enabled,
  })
}

/**
 * 按 run_id 获取单个 CI 运行详情
 */
export const useRunDetail = (runId: number | null) => {
  const validRunId = runId !== null && Number.isSafeInteger(runId) && runId > 0 ? runId : null
  return useQuery({
    queryKey: ['ci-run-detail', validRunId],
    queryFn: () => (validRunId ? ciApi.getRunById(validRunId) : Promise.resolve(null)),
    enabled: validRunId !== null,
  })
}

/**
 * 获取 Workflow Status 统一列表
 */
export const useWorkflowStatusRuns = (params?: {
  start_time?: string
  end_time?: string
  categories?: string
  hardware?: string
  branch?: string
  tracked_only?: boolean
  include_cases?: boolean
  page?: number
  page_size?: number
}, enabled = true) => {
  return useQuery({
    queryKey: ['ci-workflow-status', params],
    queryFn: () => ciApi.getWorkflowStatusRuns(params),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnMount: 'always',
    enabled,
  })
}

/**
 * 获取 Workflow Status 按分支聚合的 scheduled 卡片
 */
export const useWorkflowStatusBranchCards = (params?: {
  start_time?: string
  end_time?: string
  branch?: string
  max_runs_per_workflow?: number
}, enabled = true) => {
  return useQuery({
    queryKey: ['ci-workflow-status-branch-cards', params],
    queryFn: () => ciApi.getWorkflowStatusBranchCards(params),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnMount: 'always',
    enabled,
  })
}

export const useWorkflowBranchArchives = (params?: {
  branch?: string
  keyword?: string
  page?: number
  page_size?: number
}, enabled = false) => {
  return useQuery({
    queryKey: ['ci-workflow-branch-archives', params],
    queryFn: () => ciApi.listWorkflowBranchArchives(params),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnMount: 'always',
    enabled,
  })
}

export const useCreateWorkflowBranchArchive = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ciApi.createWorkflowBranchArchive,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-branch-archives'] })
    },
  })
}

export const useDeleteWorkflowBranchArchive = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ciApi.deleteWorkflowBranchArchive,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-branch-archives'] })
    },
  })
}

/**
 * 实时刷新单个 CI Run
 */
export const useRefreshWorkflowRun = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ciApi.refreshWorkflowRun,
    onSuccess: (updatedRun) => {
      queryClient.setQueriesData<ciApi.WorkflowStatusPageResponse>(
        { queryKey: ['ci-workflow-status'] },
        (previous) => (
          previous
            ? {
                ...previous,
                items: previous.items.map((run) => (
                  run.run_id === updatedRun.run_id ? updatedRun : run
                )),
              }
            : previous
        ),
      )
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status-branch-cards'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
    },
  })
}

/**
 * 联动 Actions 重跑指定 CI Run 的失败用例
 */
export const useRerunWorkflowFailedJobs = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ciApi.rerunWorkflowRunFailedJobs,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status-branch-cards'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      void queryClient.invalidateQueries({ queryKey: ['workflow-action-logs'] })
    },
  })
}

/**
 * 批量标记删除 Workflow Status 运行记录（软删除）
 */
export const useDeleteWorkflowStatusRuns = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ciApi.deleteWorkflowStatusRuns,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status-branch-cards'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status-deleted'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-deleted'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-stats'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-trends'] })
    },
  })
}

/**
 * 分页查询已标记删除的 Workflow Status 运行记录
 */
export const useDeletedWorkflowStatusRuns = (
  params?: { keyword?: string; page?: number; page_size?: number },
  enabled = true,
) => {
  return useQuery({
    queryKey: ['ci-workflow-status-deleted', params],
    queryFn: () => ciApi.getDeletedWorkflowStatusRuns(params),
    enabled,
    placeholderData: keepPreviousData,
  })
}

/**
 * 恢复已标记删除的 Workflow Status 运行记录
 */
export const useRestoreWorkflowStatusRuns = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ runIds, restoreFailures = true }: { runIds: number[]; restoreFailures?: boolean }) =>
      ciApi.restoreWorkflowStatusRuns(runIds, restoreFailures),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status-branch-cards'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status-deleted'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-deleted'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-stats'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-trends'] })
    },
  })
}

/**
 * 获取 CI 统计数据
 */
export const useCIStats = (params?: {
  workflow_name?: string
  hardware?: string
  start_time?: string
  end_time?: string
}) => {
  return useQuery({
    queryKey: ['ci-stats', params],
    queryFn: () => ciApi.getStats(params),
    placeholderData: keepPreviousData,
  })
}

/**
 * 获取 CI 趋势数据
 */
export const useCITrends = (params: {
  days?: number
  workflow_name?: string
  hardware?: string
}) => {
  return useQuery({
    queryKey: ['ci-trends', params],
    queryFn: () => ciApi.getTrends(params),
    placeholderData: keepPreviousData,
  })
}

/**
 * 获取指定 run 的 jobs
 */
export const useJobsByRun = (runId: number | null) => {
  const validRunId = runId !== null && Number.isSafeInteger(runId) && runId > 0 ? runId : null
  return useQuery({
    queryKey: ['ci-jobs', validRunId],
    queryFn: () => (validRunId ? ciApi.getJobsByRun(validRunId) : Promise.resolve([])),
    enabled: validRunId !== null,
  })
}

export const useJobs = (params?: {
  days?: number
  workflow_name?: string
  search?: string
  status?: string
  conclusion?: string
  hardware?: string
  limit?: number
}, enabled = true) => {
  return useQuery({
    queryKey: ['ci-jobs-list', params],
    queryFn: () => ciApi.getJobs(params),
    placeholderData: keepPreviousData,
    enabled,
  })
}

/**
 * 获取 job 详情
 */
export const useJobDetail = (jobId: number | null) => {
  return useQuery({
    queryKey: ['ci-job-detail', jobId],
    queryFn: () => jobId ? ciApi.getJobDetail(jobId) : Promise.resolve(null),
    enabled: !!jobId,
  })
}

/**
 * 手动触发数据同步
 */
export const useSyncCI = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ciApi.triggerSync,
    onSuccess: () => {
      // 同步成功后刷新相关数据
      queryClient.invalidateQueries({ queryKey: ['ci-runs'] })
      queryClient.invalidateQueries({ queryKey: ['ci-stats'] })
      queryClient.invalidateQueries({ queryKey: ['ci-trends'] })
      queryClient.invalidateQueries({ queryKey: ['ci-jobs'] })
      queryClient.invalidateQueries({ queryKey: ['ci-job-detail'] })
    },
  })
}

/**
 * 获取同步任务状态
 */
export const useSyncStatus = () => {
  return useQuery({
    queryKey: ['ci-sync-status'],
    queryFn: ciApi.getSyncStatus,
    // 每 30 秒轮询一次
    refetchInterval: 30000,
  })
}

/**
 * 获取同步进度详情（高频轮询）
 */
export const useSyncProgress = (enabled: boolean = false, taskId?: number | null) => {
  return useQuery({
    queryKey: ['ci-sync-progress', taskId ?? null],
    queryFn: () => ciApi.getSyncProgress(taskId ?? undefined),
    // 每 1.5 秒轮询一次
    refetchInterval: enabled ? 1500 : false,
    enabled: enabled,
  })
}

/**
 * 获取每日失败 Job 列表（按天分组，供图表分析与全量导出按需使用）
 */
export const useDailyFailures = (params?: {
  start_date?: string
  end_date?: string
  workflow_name?: string
  processing_status?: string
  notes_search?: string
}, enabled = true) => {
  return useQuery({
    queryKey: ['daily-failures', params],
    queryFn: () => ciApi.getDailyFailures(params),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnMount: 'always',
    enabled,
  })
}

/**
 * 服务端筛选与分页获取每日失败追踪列表
 */
export const useDailyFailuresPage = (
  params?: ciApi.DailyFailurePageQueryParams,
  enabled = true,
) => {
  return useQuery({
    queryKey: ['daily-failures-page', params],
    queryFn: () => ciApi.getDailyFailuresPage(params),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnMount: 'always',
    enabled,
  })
}

/**
 * 更新失败 Job 处理状态
 */
export const useUpdateFailureStatus = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ jobDbId, data }: { jobDbId: number; data: ciApi.DailyFailureUpdateRequest }) =>
      ciApi.updateFailureStatus(jobDbId, data),
    onSuccess: (updatedJob) => {
      queryClient.setQueriesData<ciApi.DailyFailurePageResponse>(
        { queryKey: ['daily-failures-page'] },
        (old) => {
          if (!old?.items || !old.items.some((item) => item.id === updatedJob.id)) return old
          return {
            ...old,
            items: old.items.map((item) => (
              item.id === updatedJob.id ? { ...item, ...updatedJob } : item
            )),
          }
        },
      )
      queryClient.setQueriesData<ciApi.DailyFailureListResponse[]>(
        { queryKey: ['daily-failures'] },
        (old) => {
          if (!Array.isArray(old)) return old
          return old.map((day) => {
            if (!day.jobs.some((job) => job.id === updatedJob.id)) return day
            return {
              ...day,
              jobs: day.jobs.map((job) => (
                job.id === updatedJob.id ? { ...job, ...updatedJob } : job
              )),
            }
          })
        },
      )
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
    },
  })
}

export const useBatchUpdateFailureStatus = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ ids, data }: { ids: number[]; data: ciApi.DailyFailureBatchUpdateRequest }) =>
      ciApi.batchUpdateFailureStatus(ids, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
    },
  })
}

export const useDailyFailureProblemCategories = (enabled = true) => {
  return useQuery({
    queryKey: ['daily-failure-problem-categories'],
    queryFn: () => ciApi.getDailyFailureProblemCategories(),
    enabled,
    staleTime: 60_000,
  })
}

export const useUpdateDailyFailureProblemCategories = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (items: ciApi.DailyFailureProblemCategoryItem[]) =>
      ciApi.updateDailyFailureProblemCategories(items),
    onSuccess: (updated) => {
      queryClient.setQueryData(['daily-failure-problem-categories'], updated)
      void queryClient.invalidateQueries({ queryKey: ['daily-failure-problem-categories'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-deleted'] })
      void queryClient.invalidateQueries({ queryKey: ['failure-analysis-list'] })
      void queryClient.invalidateQueries({ queryKey: ['failure-analysis'] })
      void queryClient.invalidateQueries({ queryKey: ['job-failure-analysis'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-agent-evaluation'] })
    },
  })
}

export const useDeleteDailyFailures = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: number[]) => ciApi.deleteDailyFailures(ids),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-deleted'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
    },
  })
}

export const useDeletedDailyFailures = (
  params?: { keyword?: string; page?: number; page_size?: number },
  enabled = true,
) => {
  return useQuery({
    queryKey: ['daily-failures-deleted', params],
    queryFn: () => ciApi.getDeletedDailyFailures(params),
    enabled,
    placeholderData: keepPreviousData,
  })
}

export const useRestoreDailyFailures = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: number[]) => ciApi.restoreDailyFailures(ids),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-deleted'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
    },
  })
}

export const useBatchAnalyzeDailyFailures = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: number[]) => ciApi.batchAnalyzeDailyFailures(ids),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      queryClient.invalidateQueries({ queryKey: ['failure-analysis-list'] })
      queryClient.invalidateQueries({ queryKey: ['job-failure-analysis'] })
    },
  })
}

/**
 * 获取 Nightly 用例列表
 */
export const useNightlyTestCases = (params?: {
  report_date?: string
  start_date?: string
  end_date?: string
  source_branch?: string
  workflow_name?: string
  enabled?: boolean
}) => {
  return useQuery({
    queryKey: ['nightly-test-cases', params],
    queryFn: () => ciApi.getNightlyTestCases(params),
    placeholderData: keepPreviousData,
  })
}

/**
 * 创建 Nightly 用例
 */
export const useCreateNightlyTestCase = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: ciApi.NightlyTestCaseCreate) => ciApi.createNightlyTestCase(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['nightly-test-cases'] })
    },
  })
}

/**
 * 更新 Nightly 用例
 */
export const useUpdateNightlyTestCase = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: ciApi.NightlyTestCaseUpdate }) =>
      ciApi.updateNightlyTestCase(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['nightly-test-cases'] })
    },
  })
}

/**
 * 删除 Nightly 用例
 */
export const useDeleteNightlyTestCase = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => ciApi.deleteNightlyTestCase(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['nightly-test-cases'] })
    },
  })
}

/**
 * 获取 Nightly 用例执行甘特图数据
 *
 * 仅在 runNumber > 0 时发起请求；切换 hardware 会重新查询。
 */
export const useNightlyGantt = (runNumber: number | null, hardware: string = 'a3') => {
  return useQuery({
    queryKey: ['nightly-gantt', runNumber, hardware],
    queryFn: () => runNumber ? ciApi.getNightlyGantt(runNumber, hardware) : Promise.resolve(null),
    enabled: !!runNumber && runNumber > 0,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60 * 1000,
  })
}

/**
 * 获取 CI 每日综合报错报告（失败详情为核心）
 *
 * 默认窗口由后端解析（昨日 20:00 ~ 当日 09:00，北京时间）。
 */
export const useComprehensiveReport = (params?: {
  start?: string | null
  end?: string | null
  allTime?: boolean
  hardware?: string | null
  branch?: string | null
  collectRawLogs?: boolean
}, enabled = true) => {
  return useQuery({
    queryKey: ['ci-comprehensive-report', params],
    queryFn: () => ciApi.getComprehensiveReport(params),
    placeholderData: keepPreviousData,
    enabled,
    staleTime: 60 * 1000,
    refetchInterval: (query) => {
      const data = query.state.data as { failures?: Array<{ analysis_status?: string }> } | undefined
      return data?.failures?.some(f => f.analysis_status === 'analyzing') ? 5000 : false
    },
  })
}

// ============ 模型-FO 映射主库（ModelFoMaster）============

export const useModelFoMasters = (params?: {
  suite?: string
  node_type?: string
  model_name?: string
  test_yaml?: string
  only_enabled?: boolean
  limit?: number
}) => {
  return useQuery({
    queryKey: ['model-fo-masters', params],
    queryFn: () => ciApi.getModelFoMasters(params),
    placeholderData: keepPreviousData,
    staleTime: 60 * 1000,
  })
}

export const useModelFoMasterSuites = () => {
  return useQuery({
    queryKey: ['model-fo-masters-suites'],
    queryFn: () => ciApi.getModelFoMasterSuites(),
    staleTime: 5 * 60 * 1000,
  })
}

export const useCreateModelFoMaster = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: ciApi.ModelFoMasterCreate) => ciApi.createModelFoMaster(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['model-fo-masters'] })
      queryClient.invalidateQueries({ queryKey: ['model-fo-masters-suites'] })
    },
  })
}

export const useUpdateModelFoMaster = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: ciApi.ModelFoMasterUpdate }) =>
      ciApi.updateModelFoMaster(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['model-fo-masters'] })
      queryClient.invalidateQueries({ queryKey: ['model-fo-masters-suites'] })
    },
  })
}

export const useDeleteModelFoMaster = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => ciApi.deleteModelFoMaster(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['model-fo-masters'] })
      queryClient.invalidateQueries({ queryKey: ['model-fo-masters-suites'] })
    },
  })
}

export const useImportModelFoMasters = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (file: File) => ciApi.importModelFoMasters(file),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['model-fo-masters'] })
      queryClient.invalidateQueries({ queryKey: ['model-fo-masters-suites'] })
    },
  })
}
