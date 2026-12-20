import { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Card,
  Table,
  Space,
  Button,
  message,
  Segmented,
} from 'antd'
import { EditOutlined } from '@ant-design/icons'
import dayjs, { type Dayjs } from 'dayjs'
import {
  useBatchUpdateFailureStatus,
  useDailyFailures,
  useDailyFailuresPage,
  useUpdateFailureStatus,
} from '../hooks/useCI'
import { useFailureAnalysisList } from '../hooks/useFailureAnalysis'
import type { FailureAnalysis } from '../services/failureAnalysis'
import { CIAnalysisDrawer } from '../components/CIAnalysisDrawer'
import {
  getDateRangeForMode,
  getInitialCustomDateRange,
  getInitialDateFilterMode,
  type DateFilterMode,
} from '../components/workflowDateRanges'
import type { DailyFailureBatchUpdateRequest, DailyFailureJob } from '../services/ci'
import { responseErrorText } from '../utils/requestError'
import './daily-pipeline/cases/DailyCases.css'
import {
  DailyFailureAnalysisView,
  DailyFailureBatchEditModal,
  DailyFailureSingleEditModal,
} from './DailyFailureModals'
import {
  DAILY_FAILURE_PREFERENCES_KEY,
  dedupeLatestPerRun,
  filterDailyFailureJobs,
  formatAnalysisExportCell,
  formatProblemCategories,
  isReleaseBranch,
  resolveBranch,
  resolveModelName,
  type InlineRowUpdates,
  parseProblemCategories,
  readDailyFailurePreferences,
  type DailyFailurePreferences,
  type DailyFailureRow,
  type FailureDetailFilter,
  type FailureTrackingFilters,
} from './dailyFailureHelpers'

function DailyFailureTracking() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [savedPreferences] = useState(readDailyFailurePreferences)
  const initialDateFilterMode = getInitialDateFilterMode(savedPreferences)
  const [dateFilterMode] = useState<DateFilterMode>(initialDateFilterMode)
  const [customDateRange] = useState<[Dayjs | null, Dayjs | null] | null>(() => (
    getInitialCustomDateRange(savedPreferences, initialDateFilterMode)
  ))
  const [currentDay, setCurrentDay] = useState(() => dayjs().format('YYYY-MM-DD'))
  const [filters] = useState<FailureTrackingFilters>({})
  const [editingJob, setEditingJob] = useState<DailyFailureJob | null>(null)
  const [editStatus, setEditStatus] = useState<string>('未处理')
  const [editOwner, setEditOwner] = useState<string>('')
  const [editProblemCategory, setEditProblemCategory] = useState<string[]>([])
  const [editIsCiIssue, setEditIsCiIssue] = useState<'yes' | 'no' | undefined>(undefined)
  const [editRelatedPr, setEditRelatedPr] = useState<string>('')
  const [editNotes, setEditNotes] = useState<string>('')
  const [editProcessingTime, setEditProcessingTime] = useState<Dayjs | null>(null)
  const [editClosureTime, setEditClosureTime] = useState<Dayjs | null>(null)
  const [displayMode, setDisplayMode] = useState<'list' | 'analysis'>(() => savedPreferences.displayMode ?? 'list')
  const [breakdownDimension, setBreakdownDimension] = useState<'workflow' | 'owner'>(() => (
    savedPreferences.breakdownDimension === 'owner' ? 'owner' : 'workflow'
  ))
  const [detailFilter, setDetailFilter] = useState<FailureDetailFilter | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const pageSize = 30
  const [deletedIds] = useState<number[]>([])
  const [fieldDrafts] = useState<Record<number, InlineRowUpdates>>({})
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
    if (displayMode !== 'list') return undefined
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const target = event.target as HTMLElement | null
      if (
        target
        && (target.tagName === 'INPUT'
          || target.tagName === 'TEXTAREA'
          || target.isContentEditable
          || target.closest('.ant-select-open')
          || target.closest('.ant-modal-wrap'))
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
  }, [displayMode, scrollTableHorizontal])

  // 表格区域内 Shift + 滚轮横向滚动
  useEffect(() => {
    if (displayMode !== 'list') return undefined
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
  }, [displayMode, getScrollContainer])

  useEffect(() => {
    const timer = window.setInterval(() => {
      const nextDay = dayjs().format('YYYY-MM-DD')
      setCurrentDay((previousDay) => previousDay === nextDay ? previousDay : nextDay)
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])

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
      displayMode,
      breakdownDimension,
    } satisfies DailyFailurePreferences))
  }, [customDateRange, dateFilterMode, displayMode, breakdownDimension])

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
    isFetching: isPageFetching,
    refetch: refetchPage,
  } = useDailyFailuresPage(pageQueryParams, displayMode === 'list')

  const needFullData = displayMode === 'analysis'
  const {
    data,
  } = useDailyFailures({
    start_date: startDate,
    end_date: endDate,
  }, needFullData)

  const currentPageJobIds = useMemo(() => {
    const ids = (pageData?.items || [])
      .map((item) => item.job_id)
      .filter((id): id is number => typeof id === 'number' && id > 0)
    return Array.from(new Set(ids)).sort((a, b) => a - b)
  }, [pageData?.items])

  const { data: analysisListData } = useFailureAnalysisList(
    { job_ids: currentPageJobIds },
    displayMode === 'list' && currentPageJobIds.length > 0,
  )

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
    ]
    for (const item of allItems) {
      const prev = map.get(item.job_id)
      if (!prev || item.id > prev.id) {
        map.set(item.job_id, item)
      }
    }
    return map
  }, [analysisListData])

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
    if (shouldRefetchPage && displayMode === 'list') {
      void refetchPage()
    }
  }, [analysisByJobId, displayMode, refetchPage])

  const updateMutation = useUpdateFailureStatus()
  const batchUpdateMutation = useBatchUpdateFailureStatus()
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([])
  const [batchEditing, setBatchEditing] = useState(false)
  const [batchStatus, setBatchStatus] = useState<string | undefined>()
  const [batchOwner, setBatchOwner] = useState<string | undefined>()
  const [batchProblemCategory, setBatchProblemCategory] = useState<string[] | undefined>()
  const [batchIsCiIssue, setBatchIsCiIssue] = useState<'yes' | 'no' | 'clear' | undefined>()
  const [batchRelatedPr, setBatchRelatedPr] = useState<string | undefined>()
  const [batchNotes, setBatchNotes] = useState<string | undefined>()
  const [batchProcessingTime, setBatchProcessingTime] = useState<Dayjs | null | undefined>()
  const [batchClosureTime, setBatchClosureTime] = useState<Dayjs | null | undefined>()

  const openBatchUpdate = () => {
    setBatchStatus(undefined)
    setBatchOwner(undefined)
    setBatchProblemCategory(undefined)
    setBatchIsCiIssue(undefined)
    setBatchRelatedPr(undefined)
    setBatchNotes(undefined)
    setBatchProcessingTime(undefined)
    setBatchClosureTime(undefined)
    setBatchEditing(true)
  }

  const handleBatchUpdate = async () => {
    const update: DailyFailureBatchUpdateRequest = {}
    if (batchStatus !== undefined) update.processing_status = batchStatus
    if (batchOwner !== undefined) update.owner = batchOwner.trim() || null
    if (batchProblemCategory !== undefined) {
      update.problem_category = formatProblemCategories(batchProblemCategory)
    }
    if (batchIsCiIssue !== undefined) {
      update.is_ci_issue = batchIsCiIssue === 'yes' ? true : batchIsCiIssue === 'no' ? false : null
    }
    if (batchRelatedPr !== undefined) update.related_pr = batchRelatedPr || null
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

  ;(window as Window & { __openEditDailyFailure?: (job: DailyFailureJob) => void }).__openEditDailyFailure = (job: DailyFailureJob) => {
    setEditingJob(job)
    setEditStatus(job.processing_status)
    setEditOwner(job.owner || '')
    setEditProblemCategory(parseProblemCategories(job.problem_category))
    setEditIsCiIssue(job.is_ci_issue === true ? 'yes' : job.is_ci_issue === false ? 'no' : undefined)
    setEditRelatedPr(job.related_pr || '')
    setEditNotes(job.notes || '')
    setEditProcessingTime(job.processing_time ? dayjs(job.processing_time) : null)
    setEditClosureTime(job.closure_time ? dayjs(job.closure_time) : null)
  }

  const handleSaveStatus = async () => {
    if (!editingJob) return
    try {
      await updateMutation.mutateAsync({
        jobDbId: editingJob.id,
        data: {
          processing_status: editStatus,
          owner: editOwner.trim() || null,
          problem_category: formatProblemCategories(editProblemCategory),
          is_ci_issue: editIsCiIssue === 'yes' ? true : editIsCiIssue === 'no' ? false : null,
          related_pr: editRelatedPr || null,
          notes: editNotes || null,
          processing_time: editProcessingTime?.toISOString() || null,
          closure_time: editClosureTime?.toISOString() || null,
        },
      })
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
          ...(draft ? { ...draft, ...(draft.progress !== undefined ? { notes: draft.progress } : {}) } : {}),
        }
      })
  }, [analysisByJobId, deletedIds, fieldDrafts, pageData])

  const totalPageItems = deletedIds.length > 0
    ? Math.max(pageJobs.length, (pageData?.total ?? 0) - deletedIds.length)
    : (pageData?.total ?? 0)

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
          ...(draft ? { ...draft, ...(draft.progress !== undefined ? { notes: draft.progress } : {}) } : {}),
        }
      }))
      .filter(job => !isReleaseBranch(job) && !deletedIds.includes(job.id))
    return dedupeLatestPerRun(flattened).sort((a, b) => {
      if (a._date !== b._date) return b._date.localeCompare(a._date)
      const branchCmp = (resolveBranch(a) || '').localeCompare(resolveBranch(b) || '')
      if (branchCmp !== 0) return branchCmp
      if (a.run_id !== b.run_id) return b.run_id - a.run_id
      return a.job_name.localeCompare(b.job_name)
    })
  }, [analysisByJobId, data, deletedIds, fieldDrafts])

  const allJobs = useMemo(() => filterDailyFailureJobs(baseJobs, filters), [baseJobs, filters])

  const totalStats = useMemo(() => {
    return allJobs.reduce(
      (acc, job) => {
        acc.total += 1
        if (job.conclusion === 'cancelled') acc.cancelled += 1
        if (job.processing_status === '未处理') acc.unprocessed += 1
        else if (job.processing_status === '处理中') acc.processing += 1
        else if (job.processing_status === '已关闭') acc.closed += 1
        return acc
      },
      { total: 0, cancelled: 0, unprocessed: 0, processing: 0, fixed: 0, closed: 0 },
    )
  }, [allJobs])

  const chartData = useMemo(() => {
    const byDate = new Map((data || []).map(day => [day.date, day]))
    const dates = Array.from(byDate.keys()).sort()
    const start = startDate || dates[0]
    const end = endDate || dates[dates.length - 1]
    const trend: Array<{ date: string; isoDate: string; total: number; unprocessed: number; processing: number; closed: number; dataStatus?: string }> = []
    if (start && end) {
      let cursor = dayjs(start)
      const last = dayjs(end)
      while (cursor.isBefore(last, 'day') || cursor.isSame(last, 'day')) {
        const iso = cursor.format('YYYY-MM-DD')
        const day = byDate.get(iso)
        trend.push(day
          ? { date: cursor.format('MM-DD'), isoDate: iso, total: day.stats.total_failed_jobs, unprocessed: day.stats.unprocessed, processing: day.stats.processing, closed: day.stats.closed }
          : { date: cursor.format('MM-DD'), isoDate: iso, total: 0, unprocessed: 0, processing: 0, closed: 0, dataStatus: 'no-data' })
        cursor = cursor.add(1, 'day')
      }
    }
    const countBy = (values: string[]) => values.reduce<Record<string, number>>((result, value) => {
      const key = value || '未填写'
      result[key] = (result[key] || 0) + 1
      return result
    }, {})
    const field = { workflow: 'workflow_name', owner: 'owner' }[breakdownDimension] as keyof DailyFailureJob
    const breakdown = Object.entries(countBy(allJobs.map(job => String(job[field] || '')))).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value).slice(0, 10)
    const categories = Object.entries(
      countBy(
        allJobs.flatMap((job) => {
          const cats = parseProblemCategories(job.problem_category)
          return cats.length > 0 ? cats : ['未分类']
        }),
      ),
    ).map(([name, value]) => ({ name, value }))
    const status = [
      { name: '未处理', value: totalStats.unprocessed, color: '#ff4d4f' },
      { name: '处理中', value: totalStats.processing, color: '#fa8c16' },
      { name: '已关闭', value: totalStats.closed, color: '#52c41a' },
    ].filter(item => item.value > 0)
    return { trend, breakdown, categories, status }
  }, [allJobs, breakdownDimension, data, endDate, startDate, totalStats])

  const openChartDetail = (title: string, field?: keyof DailyFailureJob, value?: string, date?: string) => {
    setDetailFilter({ title, field, value, date })
  }
  const openCategoryDetail = (category: string) => openChartDetail(`${category} · 失败详情`, 'problem_category', category)
  const detailJobs: DailyFailureRow[] = detailFilter
    ? allJobs.filter(job => {
        if (detailFilter.date && job._date !== detailFilter.date) return false
        if (!detailFilter.field) return true
        if (detailFilter.field === 'problem_category') {
          const cats = parseProblemCategories(job.problem_category)
          return detailFilter.value === '未分类' ? cats.length === 0 : cats.includes(detailFilter.value || '')
        }
        const rawValue = job[detailFilter.field]
        const emptyLabel = '未填写'
        return (rawValue || emptyLabel) === detailFilter.value
      })
    : []
  const breakdownField = { workflow: 'workflow_name', owner: 'owner' }[breakdownDimension] as keyof DailyFailureJob

  useEffect(() => {
    setCurrentPage(1)
  }, [startDate, endDate, filters])

  const urlAnalysisJobIdParam = searchParams.get('analysisJobId')
  const urlAnalysisIdParam = searchParams.get('analysisId')

  useEffect(() => {
    const parsedJobId = urlAnalysisJobIdParam ? Number(urlAnalysisJobIdParam) : NaN
    const parsedAnalysisId = urlAnalysisIdParam ? Number(urlAnalysisIdParam) : NaN
    const validJobId = Number.isInteger(parsedJobId) && parsedJobId > 0 ? parsedJobId : null
    const validAnalysisId = Number.isInteger(parsedAnalysisId) && parsedAnalysisId > 0 ? parsedAnalysisId : null
    if (!validJobId && !validAnalysisId) return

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
  }, [analysisByJobId, pageJobs, urlAnalysisIdParam, urlAnalysisJobIdParam])

  const handleCloseAnalysisDrawer = useCallback(() => {
    setAnalysisModalState((prev) => ({ ...prev, open: false }))
    if (searchParams.has('analysisJobId') || searchParams.has('analysisId')) {
      const next = new URLSearchParams(searchParams)
      next.delete('analysisJobId')
      next.delete('analysisId')
      setSearchParams(next, { replace: true })
    }
  }, [searchParams, setSearchParams])


  return (
    <div className="daily-failure-tracking-page" ref={tableWrapperRef}>
      <DailyFailureAnalysisView
        displayMode={displayMode}
        setDisplayMode={setDisplayMode}
        openExportModal={() => {}}
        chartData={chartData}
        breakdownDimension={breakdownDimension}
        setBreakdownDimension={setBreakdownDimension}
        breakdownField={breakdownField}
        openChartDetail={openChartDetail}
        openCategoryDetail={openCategoryDetail}
        detailFilter={detailFilter}
        setDetailFilter={setDetailFilter}
        detailJobs={detailJobs}
      />

      {displayMode === 'list' && (
        <Card
          bordered={false}
          title={
            <Space>
              <Button size="small" icon={<EditOutlined />} disabled={selectedRowKeys.length === 0} onClick={openBatchUpdate}>
                批量更新
              </Button>
              <span>共 {totalStats.total} 条</span>
            </Space>
          }
          extra={
            <Segmented
              size="small"
              value={displayMode}
              onChange={(value) => setDisplayMode(value as 'list' | 'analysis')}
              options={[
                { label: '列表', value: 'list' },
                { label: '视图', value: 'analysis' },
              ]}
            />
          }
        >
          <Table
            rowKey="id"
            dataSource={pageJobs}
            loading={isPageLoading || isPageFetching}
            rowSelection={{ selectedRowKeys, onChange: setSelectedRowKeys }}
            columns={[
              { title: '日期', dataIndex: '_date', width: 110 },
              { title: '用例名称', dataIndex: 'job_name', render: (v: string, r: DailyFailureRow) => r.display_name || v },
              {
                title: '操作',
                key: 'action',
                width: 100,
                render: (_: unknown, r: DailyFailureRow) => (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => {
                      setEditingJob(r)
                      setEditStatus(r.processing_status || '未处理')
                      setEditOwner(r.owner || '')
                      setEditProblemCategory(parseProblemCategories(r.problem_category))
                      setEditIsCiIssue(r.is_ci_issue === true ? 'yes' : r.is_ci_issue === false ? 'no' : undefined)
                      setEditRelatedPr(r.related_pr || '')
                      setEditNotes(r.notes || '')
                      setEditProcessingTime(r.processing_time ? dayjs(r.processing_time) : null)
                      setEditClosureTime(r.closure_time ? dayjs(r.closure_time) : null)
                    }}
                  >
                    编辑
                  </Button>
                ),
              },
            ]}
            pagination={{
              current: currentPage,
              pageSize,
              total: totalPageItems,
              onChange: (page) => setCurrentPage(page),
            }}
            size="middle"
          />
        </Card>
      )}

      <DailyFailureBatchEditModal
        open={batchEditing}
        selectedCount={selectedRowKeys.length}
        confirmLoading={batchUpdateMutation.isPending}
        onOk={handleBatchUpdate}
        onCancel={() => setBatchEditing(false)}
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
        batchIsCiIssue={batchIsCiIssue}
        setBatchIsCiIssue={setBatchIsCiIssue}
        batchRelatedPr={batchRelatedPr}
        setBatchRelatedPr={setBatchRelatedPr}
        batchNotes={batchNotes}
        setBatchNotes={setBatchNotes}
      />

      <DailyFailureSingleEditModal
        editingJob={editingJob}
        confirmLoading={updateMutation.isPending}
        onOk={handleSaveStatus}
        onCancel={() => setEditingJob(null)}
        editProcessingTime={editProcessingTime}
        setEditProcessingTime={setEditProcessingTime}
        editClosureTime={editClosureTime}
        setEditClosureTime={setEditClosureTime}
        editOwner={editOwner}
        setEditOwner={setEditOwner}
        editStatus={editStatus}
        setEditStatus={setEditStatus}
        editProblemCategory={editProblemCategory}
        setEditProblemCategory={setEditProblemCategory}
        editIsCiIssue={editIsCiIssue}
        setEditIsCiIssue={setEditIsCiIssue}
        editRelatedPr={editRelatedPr}
        setEditRelatedPr={setEditRelatedPr}
        editNotes={editNotes}
        setEditNotes={setEditNotes}
      />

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
