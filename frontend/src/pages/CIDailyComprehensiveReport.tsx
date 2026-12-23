import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  DatePicker,
  Dropdown,
  Row,
  Select,
  Skeleton,
  Space,
  message,
  type MenuProps,
} from 'antd'
import {
  CheckCircleFilled,
  CloudDownloadOutlined,
  DownOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  ReloadOutlined,
  RobotOutlined,
  SyncOutlined,
} from '@ant-design/icons'

import { useComprehensiveReport, useSyncProgress, useWorkflowStatusRuns } from '../hooks/useCI'
import {
  autoAnalyzeComprehensiveReport,
  collectComprehensiveRawLogs,
  downloadComprehensiveReport,
  getWorkflowStatusCategoryLabel,
  triggerSync,
  type CIResult,
  type ComprehensiveReport,
  type WorkflowStatusCategory,
} from '../services/ci'
import {
  CIReportBreakdownRow,
  CIReportKpiRow,
  CIReportTrendCard,
} from '../components/CIReportWidgets'
import {
  CATEGORY_COLORS,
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
  const [rawLogsReport, setRawLogsReport] = useState<ComprehensiveReport | null>(null)
  const [exporting, setExporting] = useState<'pdf' | 'excel' | null>(null)
  const [collectingLogs, setCollectingLogs] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncStartedAt, setSyncStartedAt] = useState(0)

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
  const { data: syncProgress } = useSyncProgress(syncing)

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

  const activeReport: ComprehensiveReport | undefined = rawLogsReport ?? liveReport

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

  useEffect(() => {
    if (!syncing || !syncProgress) return
    const status = (syncProgress.status || '').toLowerCase()
    if (status === 'completed' || status === 'success') {
      if (Date.now() - syncStartedAt < 6000) return
      setSyncing(false)
      setRawLogsReport(null)
      setTimeout(() => {
        void refetch()
      }, 600)
      message.success('最新采集已完成，综合报告已更新')
    } else if (status === 'failed' || status === 'dead') {
      setSyncing(false)
      message.error(`采集失败：${syncProgress.error_message || '请稍后重试'}`)
    }
  }, [syncing, syncProgress, refetch, syncStartedAt])

  const applyPreset = (nextPreset: Exclude<TimePreset, 'custom'>) => {
    setRawLogsReport(null)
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
    setRawLogsReport(null)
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

  const handleAutoAnalyze = async () => {
    const failures = activeReport?.failures ?? []
    const retryable = new Set(['failed', 'cancelled', 'degraded', 'pending'])
    const targets = failures.filter(
      (f) => (f.conclusion || '').toLowerCase() === 'failure' && f.job_id
        && (!f.analysis_id || retryable.has(f.analysis_status || '')),
    )
    if (targets.length === 0) {
      message.info('当前窗口内失败用例均已完成或正在进行 AI 分析')
      return
    }
    setAnalyzing(true)
    try {
      const res = await autoAnalyzeComprehensiveReport(queryParams)
      if (res.triggered > 0) {
        message.success(`已提交 ${res.triggered} 条 AI 失败分析任务`)
        setTimeout(() => {
          setRawLogsReport(null)
          void refetch()
        }, 1200)
      } else {
        message.info('无可触发的待分析失败项')
      }
    } catch (e) {
      message.error(`触发 AI 分析失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setAnalyzing(false)
    }
  }

  const handleCollectRawLogs = async () => {
    setCollectingLogs(true)
    try {
      const enhanced = await collectComprehensiveRawLogs(queryParams)
      setRawLogsReport(enhanced)
      message.success(`已抓取 ${enhanced._raw_log_stats?.collected ?? 0} 条失败项原始日志`)
    } catch (e) {
      message.error(`抓取原始日志失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setCollectingLogs(false)
    }
  }

  const handleRefreshCollection = async () => {
    setSyncing(true)
    setSyncStartedAt(Date.now())
    try {
      const res = await triggerSync()
      if (!res.success) {
        setSyncing(false)
        message.warning(res.message || '采集任务未入队')
        return
      }
      message.success('已触发最新 CI 数据采集，完成后将自动刷新')
    } catch (e) {
      setSyncing(false)
      message.error(`触发采集失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const handleExport = async (format: 'pdf' | 'excel') => {
    if (!activeReport) return
    setExporting(format)
    try {
      await downloadComprehensiveReport(format, {
        ...queryParams,
        collectRawLogs: Boolean(rawLogsReport),
      })
      message.success(`${format === 'pdf' ? 'PDF' : 'Excel'} 报告导出成功`)
    } catch (e) {
      message.error(`导出失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setExporting(null)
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

  const caseRankData = useMemo(
    () =>
      (summary?.case_ranking ?? []).slice(0, 10).map((item) => ({
        name: truncateText(item.name, 22),
        fullName: item.name,
        count: item.count,
        category: item.category,
        hardware: item.hardware,
        model_fo: item.model_fo,
        color: CATEGORY_COLORS[item.category] || '#1677ff',
      })),
    [summary?.case_ranking],
  )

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

  const actionMenuItems: MenuProps['items'] = [
    {
      key: 'sync',
      icon: <SyncOutlined spin={syncing} />,
      label: syncing ? '采集中...' : '更新采集',
      onClick: () => void handleRefreshCollection(),
    },
    {
      key: 'raw-logs',
      icon: <CloudDownloadOutlined />,
      label: collectingLogs ? '抓取日志中...' : '抓取原始日志',
      onClick: () => void handleCollectRawLogs(),
    },
    {
      key: 'ai-analyze',
      icon: <RobotOutlined />,
      label: analyzing ? '触发 AI 分析中...' : '自动 AI 分析',
      onClick: () => void handleAutoAnalyze(),
    },
    { type: 'divider' },
    {
      key: 'export-pdf',
      icon: <FilePdfOutlined />,
      label: exporting === 'pdf' ? '导出 PDF 中...' : '导出 PDF',
      onClick: () => void handleExport('pdf'),
    },
    {
      key: 'export-excel',
      icon: <FileExcelOutlined />,
      label: exporting === 'excel' ? '导出 Excel 中...' : '导出 Excel',
      onClick: () => void handleExport('excel'),
    },
  ]

  if (isLoading && !activeReport) {
    return (
      <div className="ci-report-page">
        <Card bordered={false}><Skeleton active paragraph={{ rows: 2 }} /></Card>
        <Row gutter={[16, 16]}>
          {[1, 2, 3].map((idx) => (
            <Col key={idx} xs={24} md={8}>
              <Card bordered={false}><Skeleton active paragraph={{ rows: 2 }} /></Card>
            </Col>
          ))}
        </Row>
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
    <div className="ci-report-page">
      <Card className="ci-report-toolbar-card" bordered={false}>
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
                setRawLogsReport(null)
                setQueryParams((prev) => ({ ...prev, hardware: v === 'all' ? null : v }))
              }}
            />
            <Select
              options={branchSelectOptions}
              value={queryParams.branch ?? 'all'}
              style={{ width: 146 }}
              onChange={(v) => {
                setRawLogsReport(null)
                setWfBranch('all')
                setQueryParams((prev) => ({ ...prev, branch: v === 'all' ? null : v }))
              }}
            />
          </div>

          <div className="ci-report-toolbar-group">
            <Button
              icon={<ReloadOutlined spin={isFetching || (trendMode === 'duration' && durationLoading)} />}
              onClick={() => {
                setRawLogsReport(null)
                void refetch()
                if (trendMode === 'duration') {
                  void refetchDurationRuns()
                }
              }}
            >
              刷新
            </Button>
            <Dropdown menu={{ items: actionMenuItems }} placement="bottomRight">
              <Button type="primary">
                操作 / 导出 <DownOutlined />
              </Button>
            </Dropdown>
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
