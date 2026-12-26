import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Select,
  Space,
} from 'antd'
import {
  CheckCircleFilled,
  ReloadOutlined,
} from '@ant-design/icons'

import { useComprehensiveReport, useWorkflowStatusRuns } from '../hooks/useCI'
import {
  getWorkflowStatusCategoryLabel,
  type CIResult,
  type ComprehensiveReport,
  type WorkflowStatusCategory,
} from '../services/ci'
import {
  CIReportBreakdownRow,
  CIReportKpiRow,
  CIReportTrendCard,
} from '../components/CIReportWidgets'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import {
  buildPresetRange,
  buildWorkflowBranchOptions,
  detectPresetFromRange,
  filterRunsByBranch,
  truncateText,
  type DimTab,
  type DistTab,
  type ReportQueryParams,
  type TimePreset,
  type TrendMode,
} from '../components/ciReportHelpers'
import { useChartPalette } from '../utils/chartPalette'

const { RangePicker } = DatePicker

const REPORT_WF_CATEGORY_OPTIONS: WorkflowStatusCategory[] = ['PR', 'Daily', 'scheduled', 'Weekly', 'Image']
const REPORT_WF_CATEGORIES_STORAGE_KEY = 'ci-report-workflow-categories'
const REPORT_WF_BRANCH_STORAGE_KEY = 'ci-report-workflow-branch'
const REPORT_TREND_MODE_STORAGE_KEY = 'ci-report-trend-mode'

const readStoredReportTrendMode = (): TrendMode => {
  if (typeof window === 'undefined') return 'failures'
  const stored = window.localStorage.getItem(REPORT_TREND_MODE_STORAGE_KEY)
  if (stored === 'duration' || stored === 'failures' || stored === 'pass_rate') return stored
  return 'failures'
}

const readStoredReportWfBranch = (): string => {
  if (typeof window === 'undefined') return 'all'
  const stored = window.localStorage.getItem(REPORT_WF_BRANCH_STORAGE_KEY)
  const cleaned = (stored || '').trim()
  return cleaned || 'all'
}

const readStoredReportWfCategories = (): WorkflowStatusCategory[] => {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(REPORT_WF_CATEGORIES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const valid = new Set<string>(REPORT_WF_CATEGORY_OPTIONS)
    return parsed.filter((item): item is WorkflowStatusCategory => typeof item === 'string' && valid.has(item))
  } catch {
    return []
  }
}

function CIDailyComprehensiveReport() {
  const p = useChartPalette()
  const initial = useMemo(() => buildPresetRange('7d'), [])
  const [pickerValue, setPickerValue] = useState<[dayjs.Dayjs, dayjs.Dayjs] | null>(initial.range)
  const [queryParams, setQueryParams] = useState<ReportQueryParams>({
    start: initial.start,
    end: initial.end,
    allTime: false,
    hardware: null,
    branch: null,
    collectRawLogs: false,
  })
  const preset = useMemo(
    () => detectPresetFromRange(pickerValue, queryParams.allTime),
    [pickerValue, queryParams.allTime],
  )
  const [trendMode, setTrendMode] = useState<TrendMode>(() => readStoredReportTrendMode())
  const [wfCategories, setWfCategories] = useState<WorkflowStatusCategory[]>(() => readStoredReportWfCategories())
  const [wfBranch, setWfBranch] = useState<string>(() => readStoredReportWfBranch())
  const [nonCiDrill, setNonCiDrill] = useState(false)
  const [focusedNonCiCat, setFocusedNonCiCat] = useState<string | null>(null)
  const [distTab, setDistTab] = useState<DistTab>('category')
  const [dimTab, setDimTab] = useState<DimTab>('hardware')

  const { data: liveReport, isLoading, isFetching, isError, error, refetch } = useComprehensiveReport(
    queryParams,
    true,
  )
  const durationRunsParams = useMemo(() => ({
    start_time: queryParams.allTime || !pickerValue?.[0] ? undefined : pickerValue[0].startOf('day').toISOString(),
    end_time: queryParams.allTime || !pickerValue?.[1] ? undefined : pickerValue[1].endOf('day').toISOString(),
    categories: wfCategories.length > 0 ? wfCategories.join(',') : undefined,
    hardware: queryParams.hardware ?? undefined,
    branch: queryParams.branch ?? undefined,
    include_cases: false,
    page: 1,
    page_size: 2000,
  }), [pickerValue, queryParams.allTime, queryParams.branch, queryParams.hardware, wfCategories])
  const { data: workflowStatusData, isFetching: durationLoading, refetch: refetchDurationRuns } = useWorkflowStatusRuns(
    durationRunsParams,
    trendMode === 'duration',
  )
  const durationRuns = useMemo<CIResult[]>(() => (
    (workflowStatusData?.items ?? []).map((item) => ({
      id: item.run_id,
      workflow_name: item.display_name || item.workflow_name,
      run_id: item.run_id,
      job_name: null,
      status: item.status,
      conclusion: item.conclusion,
      branch: item.branch ?? null,
      hardware: item.hardware ?? null,
      started_at: item.created_at,
      completed_at: null,
      duration_seconds: item.duration_seconds ?? null,
      created_at: item.created_at || '',
      github_html_url: item.html_url ?? undefined,
    }))
  ), [workflowStatusData?.items])

  useEffect(() => {
    try {
      window.localStorage.setItem(REPORT_TREND_MODE_STORAGE_KEY, trendMode)
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [trendMode])

  useEffect(() => {
    try {
      window.localStorage.setItem(REPORT_WF_CATEGORIES_STORAGE_KEY, JSON.stringify(wfCategories))
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [wfCategories])

  useEffect(() => {
    try {
      window.localStorage.setItem(REPORT_WF_BRANCH_STORAGE_KEY, wfBranch)
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [wfBranch])

  const activeReport: ComprehensiveReport | undefined = liveReport

  const wfBranchSelectOptions = useMemo(
    () =>
      buildWorkflowBranchOptions(
        durationRuns.map((run) => run.branch),
        queryParams.branch ? [] : (activeReport?.filter_options?.branches ?? []),
        wfBranch,
      ),
    [durationRuns, queryParams.branch, activeReport?.filter_options?.branches, wfBranch],
  )

  const filteredDurationRuns = useMemo(
    () => filterRunsByBranch(durationRuns, wfBranch),
    [durationRuns, wfBranch],
  )

  const applyPreset = (nextPreset: Exclude<TimePreset, 'custom'>) => {
    if (nextPreset === 'all') {
      const unchanged = queryParams.allTime && !queryParams.start && !queryParams.end
      setPickerValue(null)
      setQueryParams((prev) => ({
        ...prev,
        start: null,
        end: null,
        allTime: true,
      }))
      if (unchanged) void refetch()
      return
    }
    const built = buildPresetRange(nextPreset)
    const unchanged = !queryParams.allTime && queryParams.start === built.start && queryParams.end === built.end
    setPickerValue(built.range)
    setQueryParams((prev) => ({
      ...prev,
      start: built.start,
      end: built.end,
      allTime: false,
    }))
    if (unchanged) void refetch()
  }

  const handleRangeChange = (values: [dayjs.Dayjs | null, dayjs.Dayjs | null] | null) => {
    if (values && values[0] && values[1]) {
      const start = values[0].startOf('day')
      const end = values[1].endOf('day')
      const startStr = start.format('YYYY-MM-DD HH:mm:ss')
      const endStr = end.format('YYYY-MM-DD HH:mm:ss')
      const unchanged = !queryParams.allTime && queryParams.start === startStr && queryParams.end === endStr
      setPickerValue([start, end])
      setQueryParams((prev) => ({
        ...prev,
        start: startStr,
        end: endStr,
        allTime: false,
      }))
      if (unchanged) void refetch()
    } else {
      applyPreset('all')
    }
  }

  const summary = activeReport?.summary
  const caseStats = activeReport?.case_stats
  const allGreen = activeReport?.all_green ?? false
  const wfTotal = summary?.total_runs ?? 0
  const casePassRate = caseStats?.pass_rate ?? 0

  const hardwareSelectOptions = useMemo(() => {
    const items = activeReport?.filter_options?.hardwares ?? []
    return [
      { label: '全部硬件', value: 'all' },
      ...Array.from(new Set(items.filter(Boolean))).map((hw) => ({ label: hw, value: hw })),
    ]
  }, [activeReport?.filter_options?.hardwares])

  const branchSelectOptions = useMemo(() => {
    const items = activeReport?.filter_options?.branches ?? []
    return [
      { label: '全部分支', value: 'all' },
      ...Array.from(new Set(items.filter(Boolean))).map((br) => ({ label: br, value: br })),
    ]
  }, [activeReport?.filter_options?.branches])

  const totalFailed = summary?.total_failed ?? 0
  const ciDist = summary?.ci_issue_distribution ?? { 'CI 问题': 0, '非 CI 问题': 0, 未标记: 0 }
  const ciYes = ciDist['CI 问题'] ?? 0
  const ciNo = ciDist['非 CI 问题'] ?? 0
  const ciUnset = ciDist.未标记 ?? 0

  const categoryEntries = useMemo(
    () =>
      Object.entries(summary?.failure_by_category ?? {})
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1]),
    [summary?.failure_by_category],
  )

  const hardwareChartData = useMemo(
    () => (summary?.hardware_breakdown ?? []).slice(0, 7),
    [summary?.hardware_breakdown],
  )
  const branchChartData = useMemo(
    () => (summary?.branch_breakdown ?? []).slice(0, 7),
    [summary?.branch_breakdown],
  )
  const foChartData = useMemo(
    () =>
      (summary?.fo_breakdown ?? []).slice(0, 7).map((item) => ({
        name: item.fo,
        non_ci: item.non_ci,
        ci_issue: item.ci_issue,
        unset: item.unset,
        total: item.total,
      })),
    [summary?.fo_breakdown],
  )
  const activeDimData =
    dimTab === 'hardware'
      ? hardwareChartData
      : dimTab === 'branch'
        ? branchChartData
        : foChartData

  const caseRankData = useMemo(() => {
    const categoryColorMap: Record<string, string> = {
      代码问题: p.brand,
      环境问题: p.warning,
      用例问题: p.series[1],
      版本配套问题: p.series[2],
      workflow执行问题: p.series[4],
      未能分类: p.neutral,
      未分类: p.neutral,
    }
    return (summary?.case_ranking ?? []).slice(0, 10).map((item) => ({
      name: truncateText(item.name, 20),
      fullName: item.name,
      count: item.count,
      category: item.category,
      hardware: item.hardware,
      model_fo: item.model_fo,
      color: categoryColorMap[item.category] || p.brand,
    }))
  }, [summary?.case_ranking, p])

  const activeNonCiCategories = useMemo(() => {
    const totals: Record<string, number> = {}
    for (const item of activeReport?.trends ?? []) {
      for (const [cat, count] of Object.entries(item.non_ci_category_counts ?? {})) {
        if (count > 0) {
          totals[cat] = (totals[cat] || 0) + count
        }
      }
    }
    return Object.entries(totals)
      .sort((a, b) => {
        if (a[0] === '未分类' && b[0] !== '未分类') return 1
        if (b[0] === '未分类' && a[0] !== '未分类') return -1
        return b[1] - a[1]
      })
      .map(([cat]) => cat)
  }, [activeReport?.trends])

  const trendData = useMemo(
    () =>
      (activeReport?.trends ?? []).map((item) => {
        const flattenedCats: Record<string, number> = {}
        const rawCats = item.non_ci_category_counts ?? {}
        for (const cat of activeNonCiCategories) {
          flattenedCats[`nonci_${cat}`] = rawCats[cat] ?? 0
        }
        return {
          ...item,
          ...flattenedCats,
          failure_total: item.failure_total ?? 0,
          failure_ci_issue: item.failure_ci_issue ?? 0,
          failure_non_ci: item.failure_non_ci ?? 0,
          failure_unset: item.failure_unset ?? 0,
          case_pass_rate: item.case_pass_rate ?? item.success_rate,
        }
      }),
    [activeReport?.trends, activeNonCiCategories],
  )

  if (isLoading && !activeReport) {
    return (
      <div className="ci-report-page">
        <section className="ws-section-card" aria-label="综合报告加载中">
          <div className="ws-section-body">
            <LoadingState layout="section" label="正在加载综合报告..." />
          </div>
        </section>
      </div>
    )
  }

  if (isError && !activeReport) {
    return (
      <Alert
        type="error"
        showIcon
        message="综合报告加载失败"
        description={(error as Error)?.message || '请稍后重试'}
        action={<Button icon={<ReloadOutlined />} onClick={() => void refetch()}>重试</Button>}
      />
    )
  }

  return (
    <div className="ci-report-page" style={{ position: 'relative' }} aria-busy={isFetching}>
      {isFetching && Boolean(activeReport) && <RefreshProgress label="正在刷新综合报告" />}
      <Card className="ci-report-toolbar-card" variant="borderless">
        <div className="ci-report-toolbar">
          <div className="ci-report-toolbar-group">
            <RangePicker
              value={pickerValue}
              onChange={handleRangeChange}
              allowClear
              format="YYYY-MM-DD"
              style={{ width: 232 }}
            />
            <Space size={6} wrap>
              {(
                [
                  ['today', '今天'],
                  ['7d', '近 7 天'],
                  ['30d', '近 30 天'],
                  ['all', '全部'],
                ] as Array<[Exclude<TimePreset, 'custom'>, string]>
              ).map(([key, label]) => (
                <Button
                  key={key}
                  autoInsertSpace={false}
                  className={`ci-report-preset-btn${preset === key ? ' is-active' : ''}`}
                  onClick={() => applyPreset(key)}
                >
                  {label}
                </Button>
              ))}
            </Space>
            <Select
              options={hardwareSelectOptions}
              value={queryParams.hardware ?? 'all'}
              style={{ width: 118 }}
              onChange={(v) => {
                setQueryParams((prev) => ({ ...prev, hardware: v === 'all' ? null : v }))
              }}
            />
            <Select
              options={branchSelectOptions}
              value={queryParams.branch ?? 'all'}
              style={{ width: 146 }}
              onChange={(v) => {
                setWfBranch('all')
                setQueryParams((prev) => ({ ...prev, branch: v === 'all' ? null : v }))
              }}
            />
          </div>

          <div className="ci-report-toolbar-group">
            <Button
              icon={<ReloadOutlined spin={isFetching || (trendMode === 'duration' && durationLoading)} />}
              onClick={() => {
                void refetch()
                if (trendMode === 'duration') {
                  void refetchDurationRuns()
                }
              }}
            >
              刷新
            </Button>
          </div>
        </div>
      </Card>

      {allGreen && wfTotal > 0 && (
        <Alert
          type="success"
          showIcon
          icon={<CheckCircleFilled />}
          message="当前窗口内无失败追踪用例 — 流水线全绿"
          description={`${activeReport?.window?.start_date} ~ ${activeReport?.window?.end_date} 共完成 ${wfTotal} 次 Workflow 运行，用例通过率 ${casePassRate}%`}
        />
      )}

      <CIReportKpiRow summary={summary} caseStats={caseStats} />

      <CIReportTrendCard
        trendMode={trendMode}
        setTrendMode={setTrendMode}
        nonCiDrill={nonCiDrill}
        setNonCiDrill={setNonCiDrill}
        focusedNonCiCat={focusedNonCiCat}
        setFocusedNonCiCat={setFocusedNonCiCat}
        activeNonCiCategories={activeNonCiCategories}
        trendData={trendData}
        durationRuns={filteredDurationRuns}
        durationLoading={durationLoading}
        durationToolbarRightExtra={(
          <Select
            size="small"
            value={wfBranch}
            options={wfBranchSelectOptions}
            onChange={(value) => setWfBranch(value || 'all')}
            showSearch
            optionFilterProp="label"
            popupMatchSelectWidth={false}
            style={{ width: 152 }}
            aria-label="按分支筛选 Workflow 运行情况"
          />
        )}
        durationToolbarExtra={(
          <Space size={8} wrap>
            <span className="ci-filter-label">分类筛选</span>
            {REPORT_WF_CATEGORY_OPTIONS.map((category) => (
              <Checkbox
                key={category}
                checked={wfCategories.includes(category)}
                onChange={(event) => {
                  setWfCategories((previous) => (
                    event.target.checked
                      ? [...previous, category]
                      : previous.filter((item) => item !== category)
                  ))
                }}
              >
                {getWorkflowStatusCategoryLabel(category)}
              </Checkbox>
            ))}
            <Button
              size="small"
              onClick={() => setWfCategories([])}
              disabled={wfCategories.length === 0}
            >
              清空
            </Button>
          </Space>
        )}
      />

      <CIReportBreakdownRow
        distTab={distTab}
        setDistTab={setDistTab}
        dimTab={dimTab}
        setDimTab={setDimTab}
        totalFailed={totalFailed}
        categoryEntries={categoryEntries}
        ciNo={ciNo}
        ciYes={ciYes}
        ciUnset={ciUnset}
        activeDimData={activeDimData}
        caseRankData={caseRankData}
      />
    </div>
  )
}

export default CIDailyComprehensiveReport
