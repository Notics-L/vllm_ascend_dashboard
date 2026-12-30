import { usePermissions } from '../hooks/usePermissions'
import { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Table,
  Button,
  Modal,
  message as antdMessage,
} from 'antd'
import {
  DeleteOutlined,
  EditOutlined,
  DownloadOutlined,
  RestOutlined,
  RobotOutlined,
  TagsOutlined,
} from '@ant-design/icons'
import type { ProFormInstance } from '@ant-design/pro-components'
import dayjs, { type Dayjs } from 'dayjs'
import {
  useBatchUpdateFailureStatus,
  useDailyFailureProblemCategories,
  useDailyFailures,
  useDailyFailuresPage,
  useDeleteDailyFailures,
  useUpdateDailyFailureProblemCategories,
  useUpdateFailureStatus,
} from '../hooks/useCI'
import {
  useAnalyzeFailedJob,
  useBatchAnalyzeDailyFailures,
  useCancelAnalysis,
  useFailureAnalysisList,
} from '../hooks/useFailureAnalysis'
import { useCurrentDay } from '../hooks/useCurrentDay'
import { useCurrentUser } from '../hooks/useCurrentUser'
import type { FailureAnalysis } from '../services/failureAnalysis'
import { CIAnalysisDrawer } from '../components/CIAnalysisDrawer'
import type { CIDatePreset } from '../components/CIDateRefreshBar'
import {
  dateFilterModeToPreset,
  getDateRangeForMode,
  getInitialCustomDateRange,
  getInitialDateFilterMode,
  presetToDateFilterMode,
  type DateFilterMode,
} from '../components/workflowDateRanges'
import type {
  DailyFailureBatchUpdateRequest,
  DailyFailureJob,
  DailyFailureProblemCategoryItem,
  DailyFailureUpdateRequest,
} from '../services/ci'
import { responseErrorText } from '../utils/requestError'
import { RefreshButton, RefreshLayout } from './daily-pipeline/shared/DailyTableRefreshLayout'
import './daily-pipeline/cases/DailyCases.css'
import { buildJobColumns } from './DailyFailureColumns'
import { DailyFailureFilterBar } from './DailyFailureFilterBar'
import { QueryFailure } from '../components/QueryFailure'
import {
  DailyFailureBatchEditModal,
  DailyFailureCategoryConfigModal,
  DailyFailureDeletedDrawer,
  DailyFailureExportModal,
  DailyFailureSingleEditModal,
} from './DailyFailureModals'
import {
  DAILY_FAILURE_EXPORT_COLS_KEY,
  DAILY_FAILURE_EXPORT_REUSE_KEY,
  DAILY_FAILURE_PREFERENCES_KEY,
  DAILY_FAILURE_VISIBLE_COLS_KEY,
  DEFAULT_PROBLEM_CATEGORY_ITEMS,
  EXPORT_COLUMNS,
  buildDailyFailureXlsxBlob,
  buildProblemCategoryMetaMap,
  canEditDailyFailure,
  changedFailureFields,
  computeGroupRowSpans,
  dedupeLatestPerRun,
  filterDailyFailureJobs,
  formatAnalysisExportCell,
  formatProblemCategories,
  getEnabledProblemCategories,
  loadVisibleColumnKeys,
  mapVisibleColsToExportCols,
  parseProblemCategories,
  readDailyFailurePreferences,
  readStoredExportColumns,
  readStoredReuseTableCols,
  resolveBranch,
  resolveHardwareInfo,
  resolveModelName,
  type DailyFailurePreferences,
  type DailyFailureRow,
  type ExportColumnFilter,
  type FailureTrackingFilters,
  type GroupRowIds,
  type InlineRowUpdates,
  type PageRowSpans,
} from './dailyFailureHelpers'

function DailyFailureTracking() {
  const [message, messageContext] = antdMessage.useMessage()
  const [searchParams, setSearchParams] = useSearchParams()
  const [savedPreferences] = useState(readDailyFailurePreferences)
  const initialDateFilterMode = getInitialDateFilterMode(savedPreferences)
  const [dateFilterMode, setDateFilterMode] = useState<DateFilterMode>(initialDateFilterMode)
  const [customDateRange, setCustomDateRange] = useState<[Dayjs | null, Dayjs | null] | null>(() => (
    getInitialCustomDateRange(savedPreferences, initialDateFilterMode)
  ))
  const { currentDay, syncCurrentDay } = useCurrentDay()
  const [filterForm] = useState(() => ({ ref: { current: undefined as ProFormInstance<FailureTrackingFilters> | undefined } }))
  const [filters, setFilters] = useState<FailureTrackingFilters>({})
  const [filterCollapsed, setFilterCollapsed] = useState(true)
  const [editingJob, setEditingJob] = useState<DailyFailureJob | null>(null)
  const [editStatus, setEditStatus] = useState<string>('未处理')
  const [editOwner, setEditOwner] = useState<string>('')
  const [editProblemCategory, setEditProblemCategory] = useState<string[]>([])
  const [editProblemDescription, setEditProblemDescription] = useState<string>('')
  const [editIsCiIssue, setEditIsCiIssue] = useState<'yes' | 'no' | undefined>(undefined)
  const [editDtsTicket, setEditDtsTicket] = useState<string>('')
  const [editIntroducedPr, setEditIntroducedPr] = useState<string>('')
  const [editFixedPr, setEditFixedPr] = useState<string>('')
  const [editNotes, setEditNotes] = useState<string>('')
  const [editProcessingTime, setEditProcessingTime] = useState<Dayjs | null>(null)
  const [editClosureTime, setEditClosureTime] = useState<Dayjs | null>(null)
  const can = usePermissions()
  const canExport = can('ci.failure.export')
  const canDelete = can('ci.failure.delete')
  const canManageCategories = can('ci.failure.manage_categories')
  const [deletedDrawerOpen, setDeletedDrawerOpen] = useState(false)
  const [categoryConfigOpen, setCategoryConfigOpen] = useState(false)
  const [exportRequested, setExportModalOpen] = useState(false)
  const exportModalOpen = canExport && exportRequested
  const [reuseTableColumns, setReuseTableColumns] = useState<boolean>(readStoredReuseTableCols)
  const [exportColumns, setExportColumns] = useState<string[]>(readStoredExportColumns)
  const [exportScope, setExportScope] = useState<'selected' | 'all'>('all')
  const [exportFilters, setExportFilters] = useState<ExportColumnFilter[]>([])
  const exportFilterSeq = useRef(1)
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(30)
  const [fieldDrafts, setFieldDrafts] = useState<Record<number, InlineRowUpdates>>({})
  const tableWrapperRef = useRef<HTMLDivElement | null>(null)

  const getScrollContainer = useCallback((): HTMLElement | null => {
    const root = tableWrapperRef.current
    if (!root) return null
    return (
      root.querySelector<HTMLElement>('.ant-table-body')
      || root.querySelector<HTMLElement>('.ant-table-content')
    )
  }, [])

  const scrollTableHorizontal = useCallback((deltaOrEdge: number | 'start' | 'end') => {
    const el = getScrollContainer()
    if (!el) return
    if (deltaOrEdge === 'start') {
      el.scrollTo({ left: 0, behavior: 'smooth' })
    } else if (deltaOrEdge === 'end') {
      el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' })
    } else {
      el.scrollBy({ left: deltaOrEdge, behavior: 'smooth' })
    }
  }, [getScrollContainer])

  // 键盘左右方向键（非编辑态）& Alt+方向键快速跳转最左/最右
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      if (document.querySelector('.ant-drawer-open, .ant-modal-wrap:not([style*="display: none"])')) {
        return
      }
      const target = event.target as HTMLElement | null
      if (
        target
        && (target.tagName === 'INPUT'
          || target.tagName === 'TEXTAREA'
          || target.tagName === 'SELECT'
          || target.isContentEditable
          || Boolean(
            target.closest(
              'input, textarea, select, [contenteditable="true"], [contenteditable=""], .ant-select, .ant-select-open, .ant-picker, .ant-modal-wrap, .ant-drawer',
            ),
          ))
      ) {
        return
      }
      event.preventDefault()
      if (event.altKey) {
        scrollTableHorizontal(event.key === 'ArrowLeft' ? 'start' : 'end')
      } else {
        scrollTableHorizontal(event.key === 'ArrowLeft' ? -420 : 420)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [scrollTableHorizontal])

  // 表格区域内 Shift + 滚轮横向滚动
  useEffect(() => {
    const root = tableWrapperRef.current
    if (!root) return undefined
    const handleWheel = (event: WheelEvent) => {
      if (!event.shiftKey || Math.abs(event.deltaY) === 0) return
      const el = getScrollContainer()
      if (!el || el.scrollWidth <= el.clientWidth) return
      event.preventDefault()
      el.scrollLeft += event.deltaY
    }
    root.addEventListener('wheel', handleWheel, { passive: false })
    return () => root.removeEventListener('wheel', handleWheel)
  }, [getScrollContainer])

  const dateRange = useMemo(
    () => dateFilterMode === 'custom' ? customDateRange : getDateRangeForMode(dateFilterMode, dayjs(currentDay)),
    [currentDay, customDateRange, dateFilterMode],
  )

  useEffect(() => {
    window.localStorage.setItem(DAILY_FAILURE_PREFERENCES_KEY, JSON.stringify({
      dateFilterMode,
      dateRange: dateFilterMode === 'custom' && customDateRange
        ? {
            start: customDateRange[0]?.format('YYYY-MM-DD') ?? null,
            end: customDateRange[1]?.format('YYYY-MM-DD') ?? null,
          }
        : null,
      workflowFilter: null,
      statusFilter: null,
      notesSearch: null,
    } satisfies DailyFailurePreferences))
  }, [customDateRange, dateFilterMode])

  const startDate = dateRange?.[0]?.format('YYYY-MM-DD')
  const endDate = dateRange?.[1]?.format('YYYY-MM-DD')

  const pageQueryParams = useMemo(() => ({
    start_date: startDate,
    end_date: endDate,
    branches: filters.branches?.length ? filters.branches : undefined,
    keyword: filters.keyword?.trim() || undefined,
    run_id: filters.runId?.trim() || undefined,
    hardwares: filters.hardwares?.length ? filters.hardwares : undefined,
    model_fos: filters.modelFos?.length ? filters.modelFos : undefined,
    owners: filters.owners?.length ? filters.owners : undefined,
    is_ci_issue: filters.isCiIssue,
    problem_categories: filters.problemCategories?.length ? filters.problemCategories : undefined,
    page: currentPage,
    page_size: pageSize,
  }), [currentPage, endDate, filters, pageSize, startDate])

  const {
    data: pageData,
    isLoading: isPageLoading,
    isError: isPageError,
    error: pageError,
    isPlaceholderData: isPagePlaceholder,
    isFetching: isPageFetching,
    refetch: refetchPage,
  } = useDailyFailuresPage(pageQueryParams, true)
  const pageReady = !isPagePlaceholder && !!pageData

  const {
    data,
    isFetching: isFullFetching,
    isError: isFullError,
    refetch: refetchFull,
  } = useDailyFailures({
    start_date: startDate,
    end_date: endDate,
  }, exportModalOpen)

  const currentPageJobIds = useMemo(() => {
    const ids = (pageData?.items || [])
      .map((item) => item.job_id)
      .filter((id): id is number => typeof id === 'number' && id > 0)
    return Array.from(new Set(ids)).sort((a, b) => a - b)
  }, [pageData?.items])

  const canReport = can('ci.failure.report')
  const canAssign = can('ci.failure.assign')
  const canSelect = ['batch_update', 'analyze_batch', 'delete', 'export'].some(action => can('ci.failure.' + action))
  const { data: analysisListData, refetch: refetchAnalyses } = useFailureAnalysisList(
    { job_ids: currentPageJobIds },
    canReport && currentPageJobIds.length > 0,
  )

  const exportJobIds = useMemo(() => {
    if (!exportModalOpen || !data) return []
    const ids = data
      .flatMap((day) => day.jobs.map((j) => j.job_id))
      .filter((id): id is number => typeof id === 'number' && id > 0)
    return Array.from(new Set(ids)).sort((a, b) => a - b)
  }, [data, exportModalOpen])

  const {
    data: exportAnalysisListData,
    isFetching: isExportAnalysesFetching,
    isError: isExportAnalysesError,
    refetch: refetchExportAnalyses,
  } = useFailureAnalysisList(
    exportJobIds.length <= 150 ? { job_ids: exportJobIds } : { days_back: 0 },
    canReport && exportModalOpen && exportJobIds.length > 0,
  )

  const analyzeMutation = useAnalyzeFailedJob()
  const cancelMutation = useCancelAnalysis()
  const batchAnalyzeMutation = useBatchAnalyzeDailyFailures()
  const deleteFailuresMutation = useDeleteDailyFailures()
  const { data: problemCategoriesData } = useDailyFailureProblemCategories(can('ci.failure.read'))
  const updateProblemCategoriesMutation = useUpdateDailyFailureProblemCategories()
  const configuredCategories = useMemo(
    () => problemCategoriesData?.items ?? DEFAULT_PROBLEM_CATEGORY_ITEMS,
    [problemCategoriesData?.items],
  )
  const enabledCategories = useMemo(
    () => getEnabledProblemCategories(configuredCategories),
    [configuredCategories],
  )
  const categoryMetaMap = useMemo(
    () => buildProblemCategoryMetaMap(configuredCategories),
    [configuredCategories],
  )
  const enabledCategoryOptions = useMemo(
    () => enabledCategories.map((cat) => ({
      value: cat.name,
      label: cat.name,
      color: cat.color || 'default',
    })),
    [enabledCategories],
  )
  const problemCategoryFilterOptions = useMemo(() => {
    const enabledOpts = enabledCategories.map((cat) => ({ label: cat.name, value: cat.name }))
    const disabledOpts = configuredCategories
      .filter((cat) => !cat.enabled)
      .map((cat) => ({ label: `${cat.name}（已停用）`, value: cat.name }))
    return [...enabledOpts, ...disabledOpts, { label: '未分类', value: '__unset__' }]
  }, [configuredCategories, enabledCategories])

  const handleSaveProblemCategories = async (nextItems: DailyFailureProblemCategoryItem[]) => {
    const prevNameById = new Map<string, string>()
    for (const item of configuredCategories) {
      if (item.id) prevNameById.set(item.id, item.name)
    }
    try {
      const updated = await updateProblemCategoriesMutation.mutateAsync(nextItems)
      const renameMap = new Map<string, string>()
      for (const item of updated.items) {
        if (item.id) {
          const prevName = prevNameById.get(item.id)
          if (prevName && prevName !== item.name) {
            renameMap.set(prevName, item.name)
          }
        }
      }
      if (renameMap.size > 0) {
        setFilters((prev) => {
          if (!prev.problemCategories?.length) return prev
          const remapped = Array.from(
            new Set(prev.problemCategories.map((name) => renameMap.get(name) ?? name)),
          )
          filterForm.ref.current?.setFieldValue('problemCategories', remapped)
          return { ...prev, problemCategories: remapped }
        })
        setFieldDrafts((prev) => {
          let changed = false
          const nextDrafts: Record<number, InlineRowUpdates> = {}
          for (const [idKey, draft] of Object.entries(prev)) {
            const numId = Number(idKey)
            if (draft.problem_category) {
              const tokens = parseProblemCategories(draft.problem_category)
              const mappedTokens = tokens.map((tok) => renameMap.get(tok) ?? tok)
              const formatted = formatProblemCategories(mappedTokens)
              if (formatted !== draft.problem_category) {
                changed = true
                nextDrafts[numId] = { ...draft, problem_category: formatted }
                continue
              }
            }
            nextDrafts[numId] = draft
          }
          return changed ? nextDrafts : prev
        })
      }
      const renamedCount = updated.renamed_records ?? 0
      message.success(
        renamedCount > 0
          ? `实际问题分类配置已保存，已同步更新 ${renamedCount} 条历史记录`
          : '实际问题分类配置已保存',
      )
      setCategoryConfigOpen(false)
    } catch (error) {
      message.error(responseErrorText(error) || '分类配置保存失败')
    }
  }
  const { data: currentUser } = useCurrentUser()
  const canUpdate = useCallback((job: DailyFailureJob) => canEditDailyFailure(can, currentUser, job), [can, currentUser])
  const [submittingJobIds, setSubmittingJobIds] = useState<Set<number>>(() => new Set())
  const [cancellingJobIds, setCancellingJobIds] = useState<Set<number>>(() => new Set())
  const [analysisModalState, setAnalysisModalState] = useState<{
    open: boolean
    jobId: number | null
    analysisId?: number | null
    caseName?: string
    runId?: number
    jobUrl?: string | null
    analysis: FailureAnalysis | null
  }>({ open: false, jobId: null, analysisId: null, analysis: null })

  const analysisByJobId = useMemo(() => {
    const map = new Map<number, FailureAnalysis>()
    const allItems = [
      ...(analysisListData?.items || []),
      ...(exportAnalysisListData?.items || []),
    ]
    for (const item of allItems) {
      const prev = map.get(item.job_id)
      if (!prev || item.id > prev.id) {
        map.set(item.job_id, item)
      }
    }
    return map
  }, [analysisListData, exportAnalysisListData])

  const prevAnalysisStatusRef = useRef<Map<number, string>>(new Map())
  useEffect(() => {
    const prev = prevAnalysisStatusRef.current
    let shouldRefetchPage = false
    for (const [jobId, item] of analysisByJobId.entries()) {
      const oldStatus = prev.get(jobId)
      if (
        (oldStatus === 'analyzing' || oldStatus === 'pending')
        && (item.analysis_status === 'completed' || item.analysis_status === 'reused')
      ) {
        shouldRefetchPage = true
      }
    }
    const next = new Map<number, string>()
    for (const [jobId, item] of analysisByJobId.entries()) {
      next.set(jobId, item.analysis_status)
    }
    prevAnalysisStatusRef.current = next
    if (shouldRefetchPage) {
      void refetchPage()
    }
  }, [analysisByJobId, refetchPage])

  const updateMutation = useUpdateFailureStatus()
  const batchUpdateMutation = useBatchUpdateFailureStatus()
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([])
  const [batchEditing, setBatchEditing] = useState(false)
  const [batchStatus, setBatchStatus] = useState<string | undefined>()
  const [batchOwner, setBatchOwner] = useState<string | undefined>()
  const [batchProblemCategory, setBatchProblemCategory] = useState<string[] | undefined>()
  const [batchProblemDescription, setBatchProblemDescription] = useState<string | undefined>()
  const [batchIsCiIssue, setBatchIsCiIssue] = useState<'yes' | 'no' | 'clear' | undefined>()
  const [batchDtsTicket, setBatchDtsTicket] = useState<string | undefined>()
  const [batchIntroducedPr, setBatchIntroducedPr] = useState<string | undefined>()
  const [batchFixedPr, setBatchFixedPr] = useState<string | undefined>()
  const [batchNotes, setBatchNotes] = useState<string | undefined>()
  const [batchProcessingTime, setBatchProcessingTime] = useState<Dayjs | null | undefined>()
  const [batchClosureTime, setBatchClosureTime] = useState<Dayjs | null | undefined>()

  const openBatchUpdate = () => {
    setBatchStatus(undefined)
    setBatchOwner(undefined)
    setBatchProblemCategory(undefined)
    setBatchProblemDescription(undefined)
    setBatchIsCiIssue(undefined)
    setBatchDtsTicket(undefined)
    setBatchIntroducedPr(undefined)
    setBatchFixedPr(undefined)
    setBatchNotes(undefined)
    setBatchProcessingTime(undefined)
    setBatchClosureTime(undefined)
    setBatchEditing(true)
  }

  const handleBatchUpdate = async () => {
    const update: DailyFailureBatchUpdateRequest = {}
    if (batchStatus !== undefined) update.processing_status = batchStatus
    if (canAssign && batchOwner !== undefined) update.owner = batchOwner.trim() || null
    if (batchProblemCategory !== undefined) {
      update.problem_category = formatProblemCategories(batchProblemCategory)
    }
    if (batchProblemDescription !== undefined) {
      update.problem_description = batchProblemDescription.trim() || null
    }
    if (batchIsCiIssue !== undefined) {
      update.is_ci_issue = batchIsCiIssue === 'yes' ? true : batchIsCiIssue === 'no' ? false : null
    }
    if (batchDtsTicket !== undefined) update.dts_ticket = batchDtsTicket.trim() || null
    if (batchIntroducedPr !== undefined) update.introduced_pr = batchIntroducedPr.trim() || null
    if (batchFixedPr !== undefined) update.fixed_pr = batchFixedPr.trim() || null
    if (batchNotes !== undefined) update.notes = batchNotes || null
    if (batchProcessingTime !== undefined) {
      update.processing_time = batchProcessingTime?.toISOString() || null
    }
    if (batchClosureTime !== undefined) {
      update.closure_time = batchClosureTime?.toISOString() || null
    }
    if (Object.keys(update).length === 0) {
      message.warning('请至少填写一个需要批量更新的字段')
      return
    }
    try {
      const result = await batchUpdateMutation.mutateAsync({
        ids: selectedRowKeys.map(Number),
        data: update,
      })
      message.success(`已更新 ${result.count} 条记录`)
      setBatchEditing(false)
      setSelectedRowKeys([])
    } catch (error) {
      message.error(responseErrorText(error) || '批量更新失败')
    }
  }

  const openSingleEdit = useCallback((job: DailyFailureJob) => {
    if (!canUpdate(job)) return
    setEditingJob(job)
    setEditStatus(job.processing_status)
    setEditOwner(job.owner || '')
    setEditProblemCategory(parseProblemCategories(job.problem_category))
    setEditProblemDescription(job.problem_description || '')
    setEditIsCiIssue(job.is_ci_issue === true ? 'yes' : job.is_ci_issue === false ? 'no' : undefined)
    setEditDtsTicket(job.dts_ticket || '')
    setEditIntroducedPr(job.introduced_pr || '')
    setEditFixedPr(job.fixed_pr || job.related_pr || '')
    setEditNotes(job.notes || '')
    setEditProcessingTime(job.processing_time ? dayjs(job.processing_time) : null)
    setEditClosureTime(job.closure_time ? dayjs(job.closure_time) : null)
  }, [canUpdate])

  const handleSaveStatus = async () => {
    if (!editingJob || !canUpdate(editingJob)) return
    const changes = changedFailureFields(editingJob, {
      processing_status: editStatus,
      ...(canAssign ? { owner: editOwner.trim() || null } : {}),
      problem_category: formatProblemCategories(editProblemCategory),
      problem_description: editProblemDescription.trim() || null,
      is_ci_issue: editIsCiIssue === 'yes' ? true : editIsCiIssue === 'no' ? false : null,
      dts_ticket: editDtsTicket.trim() || null,
      introduced_pr: editIntroducedPr.trim() || null,
      fixed_pr: editFixedPr.trim() || null,
      notes: editNotes || null,
      processing_time: editProcessingTime?.toISOString() || null,
      closure_time: editClosureTime?.toISOString() || null,
    })
    if (Object.keys(changes).length === 0) {
      setEditingJob(null)
      return
    }
    try {
      await updateMutation.mutateAsync({ jobDbId: editingJob.id, data: changes })
      message.success('失败记录已更新')
      setEditingJob(null)
    } catch (error) {
      message.error(responseErrorText(error) || '更新失败')
    }
  }

  const pageJobs = useMemo<DailyFailureRow[]>(() => {
    if (!pageData?.items) return []
    return pageData.items
      .map((job) => {
        const draft = fieldDrafts[job.id]
        const fa = job.job_id ? analysisByJobId.get(job.job_id) : undefined
        const exportMeta = formatAnalysisExportCell(fa)
        return {
          ...job,
          _date: job.report_date || '',
          ...(exportMeta.url ? { _ai_analysis_url: exportMeta.url } : {}),
          ...(exportMeta.text && !job.ai_analysis_report ? { ai_analysis_report: exportMeta.text } : {}),
          ...draft,
        }
      })
  }, [analysisByJobId, fieldDrafts, pageData])

  const totalPageItems = pageData?.total ?? 0

  const baseJobs = useMemo(() => {
    if (!data) return []
    const flattened = data
      .flatMap(day => day.jobs.map(job => {
        const draft = fieldDrafts[job.id]
        const fa = job.job_id ? analysisByJobId.get(job.job_id) : undefined
        const exportMeta = formatAnalysisExportCell(fa)
        return {
          ...job,
          _date: day.date,
          ...(exportMeta.url ? { _ai_analysis_url: exportMeta.url } : {}),
          ...(exportMeta.text && !job.ai_analysis_report ? { ai_analysis_report: exportMeta.text } : {}),
          ...draft,
        }
      }))
    return dedupeLatestPerRun(flattened).sort((a, b) => {
      if (a._date !== b._date) return b._date.localeCompare(a._date)
      const branchCmp = (resolveBranch(a) || '').localeCompare(resolveBranch(b) || '')
      if (branchCmp !== 0) return branchCmp
      if (a.run_id !== b.run_id) return b.run_id - a.run_id
      return a.job_name.localeCompare(b.job_name)
    })
  }, [analysisByJobId, data, fieldDrafts])

  const allJobs = useMemo(() => filterDailyFailureJobs(baseJobs, filters), [baseJobs, filters])

  const filterFieldOptions = useMemo(() => {
    const toOpts = (values: string[]) => values.map(v => ({ label: v, value: v }))
    if (pageData?.filter_options) {
      return {
        branches: toOpts(pageData.filter_options.branches),
        hardwares: toOpts(pageData.filter_options.hardwares),
        modelFos: toOpts(pageData.filter_options.model_fos),
        owners: toOpts(pageData.filter_options.owners),
      }
    }
    const branches = new Set<string>()
    const hardwares = new Set<string>()
    const modelFos = new Set<string>()
    const owners = new Set<string>()
    baseJobs.forEach((job) => {
      const br = resolveBranch(job)
      if (br) branches.add(br)
      const hw = resolveHardwareInfo(job)?.label || job.hardware
      if (hw) hardwares.add(hw)
      if (job.model_fo?.trim()) modelFos.add(job.model_fo.trim())
      if (job.owner?.trim()) owners.add(job.owner.trim())
    })
    return {
      branches: toOpts(Array.from(branches).sort()),
      hardwares: toOpts(Array.from(hardwares).sort()),
      modelFos: toOpts(Array.from(modelFos).sort()),
      owners: toOpts(Array.from(owners).sort()),
    }
  }, [baseJobs, pageData])

  useEffect(() => {
    setCurrentPage(1)
  }, [startDate, endDate, filters])

  const pageRowSpans = useMemo<PageRowSpans>(() => ({
    date: computeGroupRowSpans(pageJobs, (row) => row._date),
    branch: computeGroupRowSpans(pageJobs, (row) => `${row._date}::${resolveBranch(row) || ''}`),
    run: computeGroupRowSpans(pageJobs, (row) => `${row._date}::${resolveBranch(row) || ''}::${row.run_id}`),
  }), [pageJobs])

  const urlAnalysisJobIdParam = searchParams.get('analysisJobId')
  const urlAnalysisIdParam = searchParams.get('analysisId')

  useEffect(() => {
    const parsedJobId = urlAnalysisJobIdParam ? Number(urlAnalysisJobIdParam) : NaN
    const parsedAnalysisId = urlAnalysisIdParam ? Number(urlAnalysisIdParam) : NaN
    const validJobId = Number.isInteger(parsedJobId) && parsedJobId > 0 ? parsedJobId : null
    const validAnalysisId = Number.isInteger(parsedAnalysisId) && parsedAnalysisId > 0 ? parsedAnalysisId : null
    if (!canReport || (!validJobId && !validAnalysisId)) return

    const matchedRow = validJobId ? pageJobs.find((row) => row.job_id === validJobId) : undefined
    const existing = validJobId ? analysisByJobId.get(validJobId) || null : null
    setAnalysisModalState((prev) => {
      if (
        prev.open
        && prev.jobId === validJobId
        && (prev.analysisId ?? null) === (validAnalysisId ?? existing?.id ?? null)
      ) {
        return prev
      }
      return {
        open: true,
        jobId: validJobId,
        analysisId: validAnalysisId ?? existing?.id ?? null,
        caseName: matchedRow ? (resolveModelName(matchedRow) || matchedRow.job_name) : prev.caseName,
        runId: matchedRow?.run_id ?? prev.runId,
        jobUrl: matchedRow?.github_job_url ?? prev.jobUrl,
        analysis: existing,
      }
    })
  }, [canReport, analysisByJobId, pageJobs, urlAnalysisIdParam, urlAnalysisJobIdParam])

  const handleCloseAnalysisDrawer = useCallback(() => {
    setAnalysisModalState((prev) => ({ ...prev, open: false }))
    if (searchParams.has('analysisJobId') || searchParams.has('analysisId')) {
      const next = new URLSearchParams(searchParams)
      next.delete('analysisJobId')
      next.delete('analysisId')
      setSearchParams(next, { replace: true })
    }
  }, [searchParams, setSearchParams])

  const handleOpenAnalysis = useCallback((record: DailyFailureRow) => {
    const existing = record.job_id ? analysisByJobId.get(record.job_id) || null : null
    setAnalysisModalState({
      open: true,
      jobId: record.job_id || null,
      analysisId: existing?.id || null,
      caseName: resolveModelName(record) || record.job_name,
      runId: record.run_id,
      jobUrl: record.github_job_url,
      analysis: existing,
    })
  }, [analysisByJobId])

  const handleAnalyzeRow = useCallback(async (record: DailyFailureRow) => {
    if (!can('ci.failure.analyze')) return
    if (!record.job_id) {
      message.warning('该记录缺少关联的 Job ID，无法触发分析')
      return
    }
    const existing = analysisByJobId.get(record.job_id)
    if (existing?.analysis_status === 'analyzing') {
      handleOpenAnalysis(record)
      return
    }
    const force = Boolean(
      existing && (existing.analysis_status === 'completed' || existing.analysis_status === 'reused'),
    )
    setSubmittingJobIds((prev) => {
      const next = new Set(prev)
      next.add(record.job_id)
      return next
    })
    try {
      await analyzeMutation.mutateAsync({ jobId: record.job_id, force })
      message.success('已提交分析任务，可在「AI分析报告（仅供参考）」列查看实时进展')
    } catch (error) {
      message.error(responseErrorText(error) || '触发分析失败')
    } finally {
      setSubmittingJobIds((prev) => {
        const next = new Set(prev)
        next.delete(record.job_id)
        return next
      })
    }
  }, [analysisByJobId, analyzeMutation, handleOpenAnalysis, can, message])

  const handleCancelRow = useCallback(async (record: DailyFailureRow) => {
    if (!can('ci.failure.cancel') || !record.job_id) return
    setCancellingJobIds((prev) => {
      const next = new Set(prev)
      next.add(record.job_id)
      return next
    })
    try {
      await cancelMutation.mutateAsync(record.job_id)
      message.success('已取消分析任务')
    } catch (error) {
      message.error(responseErrorText(error) || '取消分析失败')
    } finally {
      setCancellingJobIds((prev) => {
        const next = new Set(prev)
        next.delete(record.job_id)
        return next
      })
    }
  }, [cancelMutation, can, message])

  const handleBatchAnalyze = async () => {
    if (!can('ci.failure.analyze_batch')) return
    const ids = selectedRowKeys.map(Number)
    if (ids.length === 0) return
    try {
      const res = await batchAnalyzeMutation.mutateAsync(ids)
      if (res.queued === 0 && res.analyzing === 0 && res.errors?.length > 0) {
        message.error(res.errors[0])
        return
      }
      const parts: string[] = []
      if (res.queued > 0) parts.push(`已提交 ${res.queued} 条`)
      if (res.analyzing > 0) parts.push(`${res.analyzing} 条分析中`)
      if (res.completed > 0) parts.push(`${res.completed} 条已有报告`)
      if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 条`)
      message.success(parts.length > 0 ? `分析任务：${parts.join('，')}` : '分析任务已处理')
      if (res.errors?.length > 0) {
        message.warning(res.errors[0])
      }
    } catch (error) {
      message.error(responseErrorText(error) || '批量触发分析失败')
    }
  }

  const handleDeleteRows = async (ids: number[]) => {
    if (!can('ci.failure.delete') || ids.length === 0) return
    try {
      const res = await deleteFailuresMutation.mutateAsync(ids)
      setSelectedRowKeys(prev => prev.filter(key => !ids.includes(Number(key))))
      message.success(res.message || `已删除 ${res.deleted} 条记录`)
    } catch (error) {
      message.error(responseErrorText(error) || '删除失败')
    }
  }

  const handleBatchDelete = () => {
    if (!canDelete) return
    const ids = selectedRowKeys.map(Number)
    if (ids.length === 0) return
    Modal.confirm({
      title: `确认标记删除选中的 ${ids.length} 条失败记录？`,
      content: '标记删除后将从列表和综合报告统计中排除（数据库保留原始记录，重新同步不会恢复），可在「已删除」中随时恢复。',
      okText: '标记删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => handleDeleteRows(ids),
    })
  }

  const handleUpdateProgress = async (record: DailyFailureRow, nextText: string) => {
    if (!canUpdate(record)) return
    try {
      await updateMutation.mutateAsync({
        jobDbId: record.id,
        data: { notes: nextText || null },
      })
      message.success('进展已保存')
    } catch (error) {
      message.error(responseErrorText(error) || '进展保存失败')
    }
  }

  const handleUpdateInlineField = async (record: DailyFailureRow, patch: InlineRowUpdates) => {
    if (!canUpdate(record)) return
    const entries = Object.entries(patch) as Array<
      [keyof InlineRowUpdates, InlineRowUpdates[keyof InlineRowUpdates]]
    >
    if (entries.length === 0) return

    const previousDraftValues = new Map<
      keyof InlineRowUpdates,
      InlineRowUpdates[keyof InlineRowUpdates]
    >()
    const requestPayload: DailyFailureUpdateRequest = {}
    for (const [key, value] of entries) {
      previousDraftValues.set(key, fieldDrafts[record.id]?.[key])
      if (key === 'is_ci_issue') {
        requestPayload.is_ci_issue = (value as boolean | null | undefined) ?? null
      } else {
        requestPayload[key] = (value as string | null | undefined) ?? null
      }
    }

    setFieldDrafts(prev => ({
      ...prev,
      [record.id]: { ...prev[record.id], ...patch },
    }))
    try {
      await updateMutation.mutateAsync({
        jobDbId: record.id,
        data: requestPayload,
      })
      setFieldDrafts(prev => {
        const existing = prev[record.id]
        if (!existing) return prev
        const nextRow = { ...existing }
        for (const [key, value] of entries) {
          if (nextRow[key] === value) {
            delete nextRow[key]
          }
        }
        if (Object.keys(nextRow).length === 0) {
          const next = { ...prev }
          delete next[record.id]
          return next
        }
        return { ...prev, [record.id]: nextRow }
      })
      message.success('已保存')
    } catch (error) {
      setFieldDrafts(prev => {
        const existing = prev[record.id]
        if (!existing) return prev
        const nextRow = { ...existing }
        for (const [key, value] of entries) {
          if (nextRow[key] !== value) continue
          const prevVal = previousDraftValues.get(key)
          if (prevVal === undefined) {
            delete nextRow[key]
          } else {
            Object.assign(nextRow, { [key]: prevVal })
          }
        }
        if (Object.keys(nextRow).length === 0) {
          const next = { ...prev }
          delete next[record.id]
          return next
        }
        return { ...prev, [record.id]: nextRow }
      })
      message.error(responseErrorText(error) || '保存失败')
    }
  }

  const groupRowIds = useMemo<GroupRowIds>(() => {
    const date = new Map<string, number[]>()
    const branch = new Map<string, number[]>()
    const run = new Map<string, number[]>()
    const push = (map: Map<string, number[]>, key: string, id: number) => {
      const list = map.get(key)
      if (list) list.push(id)
      else map.set(key, [id])
    }
    for (const row of pageJobs) {
      const branchKey = `${row._date}::${resolveBranch(row) || ''}`
      const runKey = `${branchKey}::${row.run_id}`
      push(date, row._date, row.id)
      push(branch, branchKey, row.id)
      push(run, runKey, row.id)
    }
    return { date, branch, run }
  }, [pageJobs])

  const selectedIdSet = useMemo(() => new Set(selectedRowKeys.map(Number)), [selectedRowKeys])

  const exportColumnValueOptions = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const col of EXPORT_COLUMNS) {
      const values = new Set<string>()
      for (const row of allJobs) {
        const val = col.valueOf(row).trim()
        if (val) values.add(val)
      }
      map.set(col.key, Array.from(values).sort((a, b) => (col.key === 'date' ? b.localeCompare(a) : a.localeCompare(b))))
    }
    return map
  }, [allJobs])

  const exportMatchedRows = useMemo(() => {
    const baseRows = exportScope === 'selected' && selectedIdSet.size > 0
      ? allJobs.filter(row => selectedIdSet.has(row.id))
      : allJobs

    const activeFilters = exportFilters.filter(f => f.columnKey && f.values.length > 0)
    if (activeFilters.length === 0) return baseRows

    return baseRows.filter(row => activeFilters.every(filter => {
      const col = EXPORT_COLUMNS.find(c => c.key === filter.columnKey)
      if (!col) return true
      const cellValue = col.valueOf(row).trim().toLowerCase()
      return filter.values.some(target => {
        const normalized = target.trim().toLowerCase()
        if (!normalized) return false
        return cellValue === normalized || cellValue.includes(normalized)
      })
    }))
  }, [allJobs, exportFilters, exportScope, selectedIdSet])

  const [visibleColumnKeys, setVisibleColumnKeys] = useState<string[]>(loadVisibleColumnKeys)
  const visibleColumnKeySet = useMemo(() => new Set(visibleColumnKeys), [visibleColumnKeys])

  const openExportModal = () => {
    if (!canExport) return
    setExportScope(selectedRowKeys.length > 0 ? 'selected' : 'all')
    if (reuseTableColumns) {
      setExportColumns(mapVisibleColsToExportCols(visibleColumnKeys))
    }
    setExportModalOpen(true)
  }

  const updateExportColumnsManual = (next: string[]) => {
    if (reuseTableColumns) {
      setReuseTableColumns(false)
      window.localStorage.setItem(DAILY_FAILURE_EXPORT_REUSE_KEY, 'false')
    }
    setExportColumns(next)
  }

  const handleConfirmExport = () => {
    if (!canExport) return
    const chosenCols = EXPORT_COLUMNS.filter(col => exportColumns.includes(col.key))
    if (chosenCols.length === 0) {
      message.warning('请至少勾选一列需要导出的字段')
      return
    }
    const rowsToExport = exportMatchedRows
    if (rowsToExport.length === 0) {
      message.warning('当前条件下没有匹配的记录可导出')
      return
    }
    window.localStorage.setItem(DAILY_FAILURE_EXPORT_COLS_KEY, JSON.stringify(exportColumns))
    const blob = buildDailyFailureXlsxBlob(rowsToExport, chosenCols)
    const objectUrl = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = `每日失败追踪_${startDate || '全部'}_${endDate || '全部'}.xlsx`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.URL.revokeObjectURL(objectUrl)
    setExportModalOpen(false)
    message.success(`已导出 ${rowsToExport.length} 条记录（${chosenCols.length} 列）`)
  }

  const handleToggleGroupSelect = useCallback((ids: number[]) => {
    if (ids.length === 0) return
    setSelectedRowKeys(prev => {
      const next = new Set(prev.map(Number))
      const allSelected = ids.every(id => next.has(id))
      if (allSelected) {
        ids.forEach(id => next.delete(id))
      } else {
        ids.forEach(id => next.add(id))
      }
      return Array.from(next)
    })
  }, [])

  const updateVisibleColumnKeys = useCallback((next: string[]) => {
    if (next.length === 0) {
      message.warning('请至少保留一列展示')
      return
    }
    setVisibleColumnKeys(next)
    try {
      window.localStorage.setItem(DAILY_FAILURE_VISIBLE_COLS_KEY, JSON.stringify(next))
    } catch {
      // ignore storage quota errors
    }
  }, [message])

  const tableColumns = useMemo(() => {
    const allCols = buildJobColumns(
      pageRowSpans,
      groupRowIds,
      selectedIdSet,
      analysisByJobId,
      submittingJobIds,
      cancellingJobIds,
      handleToggleGroupSelect,
      (record) => { void handleAnalyzeRow(record) },
      (record) => { void handleCancelRow(record) },
      handleOpenAnalysis,
      openSingleEdit,
      (record) => { void handleDeleteRows([record.id]) },
      (record, nextText) => { void handleUpdateProgress(record, nextText) },
      (record, patch) => { void handleUpdateInlineField(record, patch) },
      enabledCategoryOptions,
      categoryMetaMap,
      can, canUpdate, canSelect,
    )
    return allCols.filter((col) => {
      if (col.key === 'ai_analysis_report' && !canReport) return false
      if (col.key === 'actions' && !['update', 'delete', 'analyze', 'cancel'].some(action => can('ci.failure.' + action))) return false
      return visibleColumnKeySet.has(String(col.key))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageRowSpans, groupRowIds, selectedIdSet, analysisByJobId, submittingJobIds, cancellingJobIds, visibleColumnKeySet, handleToggleGroupSelect, handleAnalyzeRow, handleCancelRow, handleOpenAnalysis, openSingleEdit, enabledCategoryOptions, categoryMetaMap, can, canUpdate, canSelect])

  const normalizeFilters = useCallback((values: FailureTrackingFilters): FailureTrackingFilters => ({
    branches: values.branches?.length ? values.branches : undefined,
    keyword: values.keyword?.trim() || undefined,
    runId: values.runId?.trim() || undefined,
    hardwares: values.hardwares?.length ? values.hardwares : undefined,
    modelFos: values.modelFos?.length ? values.modelFos : undefined,
    owners: values.owners?.length ? values.owners : undefined,
    isCiIssue: values.isCiIssue || undefined,
    problemCategories: values.problemCategories?.length ? values.problemCategories : undefined,
  }), [])

  const applyFilters = useCallback((
    values: FailureTrackingFilters,
    options?: { forceRefetch?: boolean },
  ) => {
    const normalized = normalizeFilters(values)
    const unchanged = currentPage === 1 && JSON.stringify(normalized) === JSON.stringify(filters)
    setCurrentPage(1)
    setFilters(normalized)
    if (unchanged && options?.forceRefetch) {
      void refetchPage()
    }
  }, [currentPage, filters, normalizeFilters, refetchPage])

  const handlePresetSelect = (preset: CIDatePreset) => {
    const todayNow = syncCurrentDay()
    const nextMode = presetToDateFilterMode(preset)
    const unchanged = currentPage === 1 && dateFilterMode === nextMode && todayNow === currentDay
    setCurrentPage(1)
    setDateFilterMode(nextMode)
    setCustomDateRange(null)
    if (unchanged) {
      void refetchPage()
    }
  }

  const handleDateChange = (nextStart: Dayjs | null, nextEnd: Dayjs | null) => {
    if (!nextStart && !nextEnd) {
      handlePresetSelect('all')
      return
    }
    const nextStartStr = nextStart?.format('YYYY-MM-DD')
    const nextEndStr = nextEnd?.format('YYYY-MM-DD')
    const unchanged = currentPage === 1
      && dateFilterMode === 'custom'
      && nextStartStr === startDate
      && nextEndStr === endDate
    setCurrentPage(1)
    setDateFilterMode('custom')
    setCustomDateRange([nextStart, nextEnd])
    if (unchanged) {
      void refetchPage()
    }
  }

  const handleToday = () => {
    handlePresetSelect('today')
  }

  return (
    <div className="ci-board-section daily-cases-pro-table ci-viewport-section ws-container-scope ws-stack">
      {messageContext}
      <DailyFailureFilterBar
        dateRange={dateRange}
        activeDatePreset={dateFilterModeToPreset(dateFilterMode)}
        handlePresetSelect={handlePresetSelect}
        handleDateChange={handleDateChange}
        handleToday={handleToday}
        visibleColumnKeys={visibleColumnKeys}
        visibleColumnKeySet={visibleColumnKeySet}
        updateVisibleColumnKeys={updateVisibleColumnKeys}
        filterFormRef={filterForm.ref}
        filterCollapsed={filterCollapsed}
        setFilterCollapsed={setFilterCollapsed}
        filterFieldOptions={filterFieldOptions}
        problemCategoryOptions={problemCategoryFilterOptions}
        applyFilters={applyFilters}
      />

      <section
        className="ws-section-card ws-section-card--flush ci-workflow-shell ci-viewport-table-card"
        aria-label="每日失败追踪工作区"
      >
        <div
          className="ws-command-bar ci-wf-command-bar"
          style={{ borderBlockEnd: '1px solid var(--border-divider)' }}
        >
          <div className="ws-command-bar__start">
            {can('ci.failure.batch_update') && <Button
              type="primary"
              size="small"
              icon={<EditOutlined />}
              disabled={!pageReady || selectedRowKeys.length === 0}
              onClick={openBatchUpdate}
            >
              批量更新
            </Button>}
            {can('ci.failure.delete') && (
              <Button
                danger
                size="small"
                icon={<DeleteOutlined />}
                disabled={!pageReady || selectedRowKeys.length === 0}
                loading={deleteFailuresMutation.isPending}
                onClick={handleBatchDelete}
              >
                删除
              </Button>
            )}
            {can('ci.failure.analyze_batch') && (
              <Button
                size="small"
                icon={<RobotOutlined />}
                disabled={!pageReady || selectedRowKeys.length === 0}
                loading={batchAnalyzeMutation.isPending}
                onClick={() => { void handleBatchAnalyze() }}
              >
                分析
              </Button>
            )}
            {selectedRowKeys.length > 0 && (
              <Button size="small" onClick={() => setSelectedRowKeys([])}>
                清空已选（{selectedRowKeys.length}）
              </Button>
            )}
          </div>
          {(canManageCategories || canExport || canDelete) && (
            <div className="ws-command-bar__end">
              {canManageCategories && (
                <Button size="small" icon={<TagsOutlined />} onClick={() => setCategoryConfigOpen(true)}>
                  分类配置
                </Button>
              )}
              {canExport && (
                <Button size="small" icon={<DownloadOutlined />} onClick={openExportModal}>
                  导出 Excel
                </Button>
              )}
              {canDelete && (
                <Button size="small" icon={<RestOutlined />} onClick={() => setDeletedDrawerOpen(true)}>
                  已删除
                </Button>
              )}
            </div>
          )}
        </div>

        <div className="ws-section-body ci-wf-table-body">
          {isPageError && (
            <div className="ci-wf-error-pad">
              <QueryFailure subject="失败追踪列表" error={pageError} hasData={!!pageData} retrying={isPageFetching} onRetry={refetchPage} />
            </div>
          )}
          {(!isPageError || pageData) && (
            <div
              ref={tableWrapperRef}
              className="ws-table-scroll ci-wf-table-scroll ci-viewport-table-host"
              tabIndex={0}
              role="region"
              aria-label="每日失败追踪数据表"
            >
              <RefreshLayout
                refresh={() => Promise.all([refetchPage(), canReport && refetchAnalyses()])}
                refreshing={isPageFetching}
                initialLoading={isPageLoading}
                stale={isPagePlaceholder}
                table={(
                  <Table
                    className="ci-failure-sheet-table"
                    bordered
                    columns={tableColumns}
                    dataSource={pageJobs}
                    loading={isPageLoading}
                    rowKey="id"
                    rowSelection={canSelect ? {
                      selectedRowKeys,
                      preserveSelectedRowKeys: true,
                      onChange: setSelectedRowKeys,
                    } : undefined}
                    pagination={{
                      current: currentPage,
                      pageSize,
                      total: totalPageItems,
                      hideOnSinglePage: false,
                      showSizeChanger: true,
                      showQuickJumper: true,
                      pageSizeOptions: ['10', '20', '30', '50', '100'],
                      onChange: (page, nextPageSize) => {
                        setCurrentPage(nextPageSize !== pageSize ? 1 : page)
                        if (nextPageSize !== pageSize) {
                          setPageSize(nextPageSize)
                        }
                      },
                      showTotal: (total, range) => (
                        <span className="daily-table-pagination-total">
                          <RefreshButton disabled={isPageFetching} />
                          <span>
                            {total > 0 ? `第 ${range[0]}-${range[1]} 条 / 共 ${total} 条` : '共 0 条'}
                          </span>
                        </span>
                      ),
                    }}
                    scroll={pageJobs.length > 0 ? { x: 'max-content' } : undefined}
                    size="middle"
                  />
                )}
              />
            </div>
          )}
        </div>
      </section>

      <DailyFailureExportModal
        open={exportModalOpen}
        failure={isFullError ? (
          <QueryFailure subject="导出数据" retrying={isFullFetching} onRetry={refetchFull} />
        ) : exportJobIds.length > 0 && isExportAnalysesError && (
          <QueryFailure subject="分析结果" retrying={isExportAnalysesFetching} onRetry={refetchExportAnalyses} />
        )}
        onCancel={() => setExportModalOpen(false)}
        isFullFetching={isFullFetching}
        isExportAnalysesFetching={isExportAnalysesFetching}
        exportMatchedCount={exportMatchedRows.length}
        exportColumns={exportColumns}
        reuseTableColumns={reuseTableColumns}
        onToggleReuse={(checked) => {
          setReuseTableColumns(checked)
          window.localStorage.setItem(DAILY_FAILURE_EXPORT_REUSE_KEY, String(checked))
          if (checked) {
            setExportColumns(mapVisibleColsToExportCols(visibleColumnKeys))
          }
        }}
        onConfirm={handleConfirmExport}
        exportScope={exportScope}
        onChangeScope={setExportScope}
        selectedCount={selectedRowKeys.length}
        allJobsCount={allJobs.length}
        exportFilters={exportFilters}
        setExportFilters={setExportFilters}
        exportColumnValueOptions={exportColumnValueOptions}
        onAddFilter={() => {
          const id = exportFilterSeq.current++
          setExportFilters(prev => [...prev, { id, columnKey: 'hardware', values: [] }])
        }}
        updateExportColumnsManual={updateExportColumnsManual}
      />

      <DailyFailureBatchEditModal
        open={batchEditing}
        selectedCount={selectedRowKeys.length}
        confirmLoading={batchUpdateMutation.isPending}
        onOk={handleBatchUpdate}
        onCancel={() => setBatchEditing(false)}
        canAssign={canAssign}
        batchOwner={batchOwner}
        setBatchOwner={setBatchOwner}
        batchProcessingTime={batchProcessingTime}
        setBatchProcessingTime={setBatchProcessingTime}
        batchClosureTime={batchClosureTime}
        setBatchClosureTime={setBatchClosureTime}
        batchStatus={batchStatus}
        setBatchStatus={setBatchStatus}
        batchProblemCategory={batchProblemCategory}
        setBatchProblemCategory={setBatchProblemCategory}
        enabledCategories={enabledCategories}
        batchProblemDescription={batchProblemDescription}
        setBatchProblemDescription={setBatchProblemDescription}
        batchIsCiIssue={batchIsCiIssue}
        setBatchIsCiIssue={setBatchIsCiIssue}
        batchDtsTicket={batchDtsTicket}
        setBatchDtsTicket={setBatchDtsTicket}
        batchIntroducedPr={batchIntroducedPr}
        setBatchIntroducedPr={setBatchIntroducedPr}
        batchFixedPr={batchFixedPr}
        setBatchFixedPr={setBatchFixedPr}
        batchNotes={batchNotes}
        setBatchNotes={setBatchNotes}
      />

      <DailyFailureSingleEditModal
        editingJob={editingJob && canUpdate(editingJob) ? editingJob : null}
        confirmLoading={updateMutation.isPending}
        onOk={handleSaveStatus}
        onCancel={() => setEditingJob(null)}
        editProcessingTime={editProcessingTime}
        setEditProcessingTime={setEditProcessingTime}
        editClosureTime={editClosureTime}
        setEditClosureTime={setEditClosureTime}
        canAssign={canAssign}
        editOwner={editOwner}
        setEditOwner={setEditOwner}
        editStatus={editStatus}
        setEditStatus={setEditStatus}
        editProblemCategory={editProblemCategory}
        setEditProblemCategory={setEditProblemCategory}
        enabledCategories={enabledCategories}
        categoryMetaMap={categoryMetaMap}
        editProblemDescription={editProblemDescription}
        setEditProblemDescription={setEditProblemDescription}
        editIsCiIssue={editIsCiIssue}
        setEditIsCiIssue={setEditIsCiIssue}
        editDtsTicket={editDtsTicket}
        setEditDtsTicket={setEditDtsTicket}
        editIntroducedPr={editIntroducedPr}
        setEditIntroducedPr={setEditIntroducedPr}
        editFixedPr={editFixedPr}
        setEditFixedPr={setEditFixedPr}
        editNotes={editNotes}
        setEditNotes={setEditNotes}
      />

      {canManageCategories && (
        <DailyFailureCategoryConfigModal
          open={categoryConfigOpen}
          items={configuredCategories}
          saving={updateProblemCategoriesMutation.isPending}
          onSave={handleSaveProblemCategories}
          onCancel={() => setCategoryConfigOpen(false)}
        />
      )}

      {canDelete && (
        <DailyFailureDeletedDrawer
          open={deletedDrawerOpen}
          onClose={() => setDeletedDrawerOpen(false)}
        />
      )}

      <CIAnalysisDrawer
        open={analysisModalState.open}
        onClose={handleCloseAnalysisDrawer}
        jobId={analysisModalState.jobId}
        initialAnalysisId={analysisModalState.analysisId}
        caseName={analysisModalState.caseName}
        runId={analysisModalState.runId}
        jobUrl={analysisModalState.jobUrl}
        existingAnalysis={
          analysisModalState.jobId
            ? analysisByJobId.get(analysisModalState.jobId) || analysisModalState.analysis
            : analysisModalState.analysis
        }
      />
    </div>
  )
}

export default DailyFailureTracking
