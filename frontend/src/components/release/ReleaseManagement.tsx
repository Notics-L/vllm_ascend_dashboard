import { usePermissions } from '../../hooks/usePermissions'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dayjs from 'dayjs'
import { formatTimezone } from '@/utils/timezone'
import './ReleaseManagement.css'
import {
  Alert,
  App,
  Button,
  Collapse,
  DatePicker,
  Descriptions,
  Empty,
  Form,
  Grid,
  Input,
  Modal,
  Pagination,
  Radio,
  Select,
  Space,
  Tabs,
  Table,
  Tag,
  Typography,
  type TableColumnsType,
} from 'antd'
import {
  ArrowLeftOutlined,
  BarChartOutlined,
  CloudUploadOutlined,
  ClockCircleOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FilePdfOutlined,
  GlobalOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { LoadingState, RefreshProgress } from '../LoadingFeedback'

import {
  fmtDuration,
  getOverview,
  getRuns,
  listWorkflows,
  triggerSync,
  getSyncTask,
  getSyncTasks,
  discoverWorkflows,
  exportExcel,
  exportPdf,
  getRunDetail,
  ConfigCheckResult,
  getConfigCheck,
  OverviewData,
  BuildRun,
  BuildGroup,
  SyncTask,
  type PhaseData,
  type TargetData,
  type StepData,
  type Workflow,
} from '../../services/releaseManagement'
import { useChartPalette } from '../../utils/chartPalette'
import { EChartBox, type EChartsOption } from '../charts/EChartBox'
import {
  BulletTrack,
  RangeWhisker,
  SegmentedRatioBar,
  type SegmentedRatioSegment,
} from '../charts/primitives'
import ThirdPartyTab from './ThirdPartyTab'
import AIEvaluationTab from './AIEvaluationTab'
import SyncHistoryTab from './SyncHistoryTab'
import ComparisonTab from './ComparisonTab'
import ScheduleSettingsPanel from './ScheduleSettingsPanel'

const { Text } = Typography
const { Option } = Select

const STATUS_LABEL_MAP: Record<string, string> = {
  success: '成功', failure: '失败', cancelled: '已取消', skipped: '已跳过',
  completed: '已完成', in_progress: '进行中', running: '运行中', queued: '排队中',
  action_required: '需操作', timed_out: '超时',
}

const JOB_FAILED_STATUSES = ['failure', 'timed_out', 'startup_failure', 'cancelled']
const EMPTY_RUNS: BuildRun[] = []

const inFlightReleaseRequests = new Map<string, Promise<unknown>>()

function dedupReleaseFetch<T>(key: string, fetcher: () => Promise<T>, force = false): Promise<T> {
  if (!force) {
    const existing = inFlightReleaseRequests.get(key)
    if (existing) return existing as Promise<T>
  }
  const promise = fetcher().finally(() => {
    if (inFlightReleaseRequests.get(key) === promise) {
      inFlightReleaseRequests.delete(key)
    }
  })
  inFlightReleaseRequests.set(key, promise)
  return promise
}

function statusPresetColor(status: string): string {
  const s = (status || '').toLowerCase()
  if (s === 'success' || s === 'completed') return 'success'
  if (s === 'failure' || s === 'timed_out' || s === 'startup_failure') return 'error'
  if (s === 'cancelled' || s === 'action_required' || s === 'queued') return 'warning'
  if (s === 'skipped') return 'default'
  return 'processing'
}

const JOB_STEP_COLUMNS: TableColumnsType<StepData> = [
  { title: '步骤名称', dataIndex: 'name', key: 'name', ellipsis: { showTitle: true } },
  { title: '编号', dataIndex: 'number', key: 'number', width: 80, align: 'center' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span> },
  { title: '状态', dataIndex: 'status', key: 'status', width: 100, render: (s: string) => <Tag color={statusPresetColor(s)}>{STATUS_LABEL_MAP[s?.toLowerCase()] || s}</Tag> },
  { title: '耗时', dataIndex: 'duration', key: 'duration', width: 100, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
]

interface KPIProps {
  label: string
  value: string | number
  color: string
  sub?: string
}

function KPIItem({ label, value, color, sub }: KPIProps) {
  return (
    <div className="ws-kpi-item release-kpi-item">
      <div className="release-kpi-value" style={{ color }}>
        {value}
      </div>
      <div className="release-kpi-label">{label}</div>
      {sub && <div className="release-kpi-sub">{sub}</div>}
    </div>
  )
}

export default function ReleaseManagement() {
  const { message } = App.useApp()
  const can = usePermissions()
  const canSync = can('release.sync')
  const canDiscover = can('release.schedule')
  const canExport = can('release.export')
  const { lg: sideTabs } = Grid.useBreakpoint()
  const chartPalette = useChartPalette()
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [selectedWfId, setSelectedWfId] = useState<number | null>(null)
  const [selectedBranch, setSelectedBranch] = useState<string | null>(null)
  const [thirdPartySubtabRequest, setThirdPartySubtabRequest] = useState<
    { key: string; seq: number } | null
  >(null)
  const handleBranchChange = useCallback(
    (branch: string | null | undefined) => setSelectedBranch(branch ?? null),
    [],
  )
  useEffect(() => {
    setSelectedBranch(null)
  }, [selectedWfId])
  const [dateRange, setDateRange] = useState<[dayjs.Dayjs, dayjs.Dayjs] | null>(null)
  const [daysBack, setDaysBack] = useState(30)
  const [syncMode, setSyncMode] = useState<'full' | 'incremental' | 'range'>('incremental')
  const [singleDate, setSingleDate] = useState<dayjs.Dayjs | null>(null)
  const [statusFilter, setStatusFilter] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [configCheck, setConfigCheck] = useState<ConfigCheckResult | null>(null)
  const [activeSyncTask, setActiveSyncTask] = useState<SyncTask | null>(null)
  const [syncTasks, setSyncTasks] = useState<SyncTask[]>([])
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [analysisData, setAnalysisData] = useState<{ workflow_id: number; workflow_name: string | null; overview: OverviewData; runs: BuildRun[]; total_runs: number } | null>(null)
  const [runsPage, setRunsPage] = useState(1)
  const [runsPageSize, setRunsPageSize] = useState(20)
  const [runsLoading, setRunsLoading] = useState(false)
  const [runDetailOpen, setRunDetailOpen] = useState(false)
  const [runDetailData, setRunDetailData] = useState<{ run: BuildRun; groups: BuildGroup[] } | null>(null)
  const [runDetailLoading, setRunDetailLoading] = useState(false)
  const [jobPage, setJobPage] = useState(1)
  const [jobPageSize, setJobPageSize] = useState(10)
  const [jobStatusFilter, setJobStatusFilter] = useState('all')
  const [jobKeyword, setJobKeyword] = useState('')
  const [activePhaseKey, setActivePhaseKey] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState('third-party')
  const handleOpenThirdPartySubtab = useCallback((key: string) => {
    setThirdPartySubtabRequest({ key, seq: Date.now() })
    setActiveTab('third-party')
  }, [])
  const [syncSubTab, setSyncSubTab] = useState('manual')
  const activeTabRef = useRef(activeTab)
  activeTabRef.current = activeTab
  const syncTasksLoadedRef = useRef(false)

  // Restore analysis data from sessionStorage on page refresh
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem('release-analysis-data')
      if (saved) {
        const data = JSON.parse(saved)
        setAnalysisData(data)
        setSelectedWfId(data.workflow_id)
      }
    } catch { /* ignore */ }
  }, [])

  // Cleanup poll timer + cross-tab events (including new release-view-archive)
  useEffect(() => {
    const handleViewArchive = (e: Event) => {
      const data = (e as CustomEvent).detail
      setSelectedWfId(data.workflow_id)
      setAnalysisData(data)
      setRunsPage(1)
      setActiveTab('build')
      message.info('已加载同步采集的数据')
      try {
        sessionStorage.setItem('release-analysis-data', JSON.stringify(data))
      } catch { /* ignore */ }
    }
    const handleSyncTaskUpdate = (e: Event) => {
      const task = (e as CustomEvent).detail
      if (task.status === 'running' || task.status === 'pending') {
        setActiveSyncTask(task)
      }
    }
    window.addEventListener('release-view-archive', handleViewArchive)
    window.addEventListener('release-sync-task-update', handleSyncTaskUpdate)
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current)
      window.removeEventListener('release-view-archive', handleViewArchive)
      window.removeEventListener('release-sync-task-update', handleSyncTaskUpdate)
    }
  }, [message])

  const getEffectiveDaysBack = useCallback(() => {
    if (dateRange && dateRange[0] && dateRange[1]) {
      const diffDays = dayjs().endOf('day').diff(dateRange[0].startOf('day'), 'day') + 1
      return Math.min(365, Math.max(1, diffDays))
    }
    return daysBack
  }, [dateRange, daysBack])

  // NO auto-load: data only shows after sync completes or "查看构建分析" is used
  // When sync completes, load data from API:
  const loadAnalysisFromSync = useCallback(() => {
    if (!selectedWfId) return
    const effectiveDaysBack = getEffectiveDaysBack()
    setLoading(true)
    setRunsPage(1)
    Promise.all([
      getOverview([selectedWfId], effectiveDaysBack, selectedBranch),
      getRuns([selectedWfId], statusFilter, selectedBranch, 1, runsPageSize),
    ])
      .then(([ov, rd]) => {
        let overview = ov
        if (dateRange && dateRange[0] && dateRange[1] && ov.timeline?.length) {
          const rangeStart = dateRange[0].startOf('day')
          const rangeEnd = dateRange[1].endOf('day')
          const filteredTimeline = ov.timeline.filter((point) => {
            const parsed = dayjs(point.created || point.date_full)
            if (!parsed.isValid()) return true
            return !parsed.isBefore(rangeStart) && !parsed.isAfter(rangeEnd)
          })
          overview = { ...ov, timeline: filteredTimeline }
        }
        const data = {
          workflow_id: selectedWfId,
          workflow_name: workflows.find(w => w.id === selectedWfId)?.workflow_name || null,
          overview,
          runs: rd.runs,
          total_runs: rd.total,
        }
        setAnalysisData(data)
        try {
          sessionStorage.setItem('release-analysis-data', JSON.stringify(data))
        } catch { /* ignore */ }
      })
      .catch(() => message.error('加载数据失败'))
      .finally(() => setLoading(false))
  }, [
    dateRange,
    getEffectiveDaysBack,
    runsPageSize,
    selectedBranch,
    selectedWfId,
    statusFilter,
    workflows,
    message,
  ])

  const handleRunsPageChange = useCallback(async (nextPage: number, nextPageSize: number) => {
    const wfId = analysisData?.workflow_id ?? selectedWfId
    if (!wfId) return
    const targetPage = nextPageSize !== runsPageSize ? 1 : nextPage
    setRunsLoading(true)
    try {
      const rd = await getRuns([wfId], statusFilter, selectedBranch, targetPage, nextPageSize)
      setRunsPage(targetPage)
      setRunsPageSize(nextPageSize)
      setAnalysisData((prev) => {
        if (!prev) return prev
        const next = { ...prev, runs: rd.runs, total_runs: rd.total }
        try {
          sessionStorage.setItem('release-analysis-data', JSON.stringify(next))
        } catch { /* ignore */ }
        return next
      })
    } catch {
      message.error('加载运行记录失败')
    } finally {
      setRunsLoading(false)
    }
  }, [analysisData?.workflow_id, runsPageSize, selectedBranch, selectedWfId, statusFilter, message])

  const refreshAnalysis = useRef(loadAnalysisFromSync)
  useEffect(() => { refreshAnalysis.current = loadAnalysisFromSync }, [loadAnalysisFromSync])

  // Poll helper defined early so useEffect can reference it
  const startPollSync = useCallback((taskId: number) => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current)
    let inFlight = false
    pollTimerRef.current = setInterval(async () => {
      if (document.hidden || inFlight) return
      inFlight = true
      try {
        const task = await getSyncTask(taskId)
        setActiveSyncTask(task)
        if (['completed', 'failed', 'cancelled'].includes(task.status)) {
          if (pollTimerRef.current) clearInterval(pollTimerRef.current)
          pollTimerRef.current = null
          // Don't clear immediately — keep showing the final state briefly
          if (task.status === 'completed') {
            message.success('同步完成')
            setSyncTasks((await getSyncTasks(null, null, 20, 0)).tasks)
            refreshAnalysis.current()
            /* Notify child tabs that sync data is fresh */
            window.dispatchEvent(new Event('release-sync-completed'))
          } else if (task.status === 'cancelled') {
            message.info('同步任务已终止')
            setSyncTasks((await getSyncTasks(null, null, 20, 0)).tasks)
          } else {
            message.error(`同步失败: ${task.error_message || '未知错误'}`)
            setSyncTasks((await getSyncTasks(null, null, 20, 0)).tasks)
          }
          // Clear active task after a delay so UI shows final state
          setTimeout(() => setActiveSyncTask(null), 3000)
        }
      } catch { /* polling error */ } finally {
        inFlight = false
      }
    }, 2000)
  }, [message])

  // Load config check + workflows on mount (deduplicated for React StrictMode)
  useEffect(() => {
    const controller = new AbortController()
    dedupReleaseFetch('release:config-check', () => getConfigCheck())
      .then((r) => {
        if (!controller.signal.aborted) setConfigCheck(r)
      })
      .catch(() => {})
    dedupReleaseFetch('release:workflows', () => listWorkflows(false))
      .then((w) => {
        if (!controller.signal.aborted) setWorkflows(w)
      })
      .catch(() => {})
    return () => { controller.abort() }
  }, [])

  // Lazily load sync tasks only when sync-manage tab is activated
  useEffect(() => {
    if (activeTab !== 'sync-manage' || syncTasksLoadedRef.current) return
    const controller = new AbortController()
    dedupReleaseFetch('release:sync-tasks', () => getSyncTasks(null, null, 20, 0))
      .then((tasksResult) => {
        if (controller.signal.aborted) return
        syncTasksLoadedRef.current = true
        setSyncTasks(tasksResult.tasks)
        // Restore running/pending task so progress bar survives page refresh
        const running = tasksResult.tasks.find((t: SyncTask) => t.status === 'running' || t.status === 'pending')
        if (running) {
          setActiveSyncTask(running)
          startPollSync(running.id)
        }
      })
      .catch(() => { /* ignore */ })
    return () => { controller.abort() }
  }, [activeTab, startPollSync])

  // Auto-select first enabled workflow on initial load only
  const initialSelectDone = useRef(false)
  useEffect(() => {
    if (workflows.length > 0 && !initialSelectDone.current) {
      initialSelectDone.current = true
      const firstEnabled = workflows.find((w) => w.enabled)
      if (firstEnabled) setSelectedWfId(firstEnabled.id)
    }
  }, [workflows])

  const selectedWfIds = useMemo(
    () => (selectedWfId ? [selectedWfId] : null),
    [selectedWfId],
  )

  const enabledWorkflows = useMemo(
    () => workflows.filter((w) => w.enabled),
    [workflows],
  )

  const scheduleWorkflows = useMemo(
    () => enabledWorkflows.map((w) => ({ id: w.id, workflow_name: w.workflow_name })),
    [enabledWorkflows],
  )

  const hasActiveTask = useMemo(
    () => syncTasks.some((t: SyncTask) =>
      t.workflow_id === selectedWfId && (t.status === 'running' || t.status === 'pending')
    ),
    [syncTasks, selectedWfId],
  )

  // Derive display data from analysisData (set by sync or 查看构建分析)
  const displayOverview = analysisData?.overview || null
  const displayRuns = analysisData?.runs ?? EMPTY_RUNS
  const displayTotal = analysisData?.total_runs || 0

  const computeSyncParams = useCallback(() => {
    if (syncMode === 'full') {
      return { daysBack: 365, sinceDate: undefined, untilDate: undefined }
    }
    if (syncMode === 'incremental') {
      const sd = singleDate ? singleDate.format('YYYY-MM-DD') : undefined
      if (!sd) return { daysBack: daysBack, sinceDate: undefined, untilDate: undefined }
      return { daysBack: Math.max(1, Math.ceil((Date.now() - new Date(sd).getTime()) / 86400000) + 1), sinceDate: sd, untilDate: undefined }
    }
    // range
    if (dateRange && dateRange[0] && dateRange[1]) {
      const sd = dateRange[0].format('YYYY-MM-DD')
      const ed = dateRange[1].format('YYYY-MM-DD')
      return { daysBack: Math.max(1, Math.ceil(Math.abs(dateRange[0].diff(dateRange[1], 'day'))) + 1), sinceDate: sd, untilDate: ed }
    }
    return { daysBack: daysBack, sinceDate: undefined, untilDate: undefined }
  }, [syncMode, singleDate, dateRange, daysBack])

  const handleSync = useCallback(async () => {
    if (!canSync) return
    if (!selectedWfId) {
      message.warning('请选择工作流')
      return
    }
    if (syncMode === 'incremental' && !singleDate) {
      message.warning('请选择起始日期')
      return
    }
    if (syncMode === 'range' && (!dateRange || !dateRange[0] || !dateRange[1])) {
      message.warning('请选择完整的时间范围')
      return
    }
    if (hasActiveTask) {
      message.warning('该工作流已有同步任务正在执行中')
      return
    }
    try {
      const { daysBack: db, sinceDate, untilDate } = computeSyncParams()
      const result = await triggerSync(selectedWfId, db, 100, syncMode, sinceDate, untilDate)
      if (result.task_id) {
        startPollSync(result.task_id)
      }
      message.success('同步任务已创建，后台执行中...')
    } catch (err: unknown) {
      const msg = typeof err === 'object' && err && 'detail' in err ? (err as { detail: string }).detail : '同步触发失败'
      message.error(msg)
    }
  }, [canSync, selectedWfId, syncMode, singleDate, dateRange, hasActiveTask, computeSyncParams, startPollSync, message])

  const handleExportExcel = useCallback(async () => {
    try {
      const blob = await exportExcel(
        selectedWfId ? [selectedWfId] : null,
        getEffectiveDaysBack(),
        selectedBranch,
      )
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `release_build_${new Date().toISOString().slice(0, 10)}.xlsx`
      a.click()
      window.URL.revokeObjectURL(url)
      message.success('导出成功')
    } catch {
      message.error('导出失败')
    }
  }, [selectedWfId, selectedBranch, getEffectiveDaysBack, message])

  const handleExportPdf = useCallback(async () => {
    try {
      const blob = await exportPdf(
        selectedWfId ? [selectedWfId] : null,
        getEffectiveDaysBack(),
        selectedBranch,
      )
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `release_report_${new Date().toISOString().slice(0, 10)}.pdf`
      a.click()
      window.URL.revokeObjectURL(url)
      message.success('PDF 导出成功')
    } catch {
      message.error('PDF 导出失败')
    }
  }, [selectedWfId, selectedBranch, getEffectiveDaysBack, message])

  // Workflow discovery state
  const [discoverModalOpen, setDiscoverModalOpen] = useState(false)
  const [discoverLoading, setDiscoverLoading] = useState(false)
  const [discoverForm] = Form.useForm()
  const [discoveredWorkflows, setDiscoveredWorkflows] = useState<Workflow[]>([])

  const handleDiscover = async () => {
    const values = await discoverForm.validateFields(['owner', 'repo'])
    setDiscoverLoading(true)
    try {
      const result = await discoverWorkflows(values.owner, values.repo)
      setDiscoveredWorkflows(result.workflows || [])
      // 刷新主页面工作流列表
      listWorkflows().then((w) => setWorkflows(w))
      if (result.newly_registered > 0) {
        message.success(`新注册 ${result.newly_registered} 个工作流，共 ${result.total_registered || result.workflows?.length || 0} 个`)
      } else {
        message.info(`${result.total_found} 个工作流已存在`)
      }
    } catch {
      message.error('发现工作流失败')
    } finally {
      setDiscoverLoading(false)
    }
  }

  // Compute stats for color thresholds
  const avgWall = displayOverview?.stats?.avg_wall || 0
  const maxWall = displayOverview?.stats?.max_wall || 0
  const avgWait = displayOverview?.stats?.avg_wait || 0
  const maxWait = displayOverview?.stats?.max_wait || 0

  const handleViewRunDetail = useCallback(async (runId: number) => {
    setRunDetailOpen(true)
    setRunDetailLoading(true)
    setJobPage(1)
    setJobStatusFilter('all')
    setJobKeyword('')
    try {
      const data = await getRunDetail(runId)
      setRunDetailData(data)
    } catch {
      message.error('加载运行详情失败')
    } finally {
      setRunDetailLoading(false)
    }
  }, [message])

  const runsColumns = useMemo<TableColumnsType<BuildRun>>(() => {
    const getDurationColor = (val: number, avg: number, maxVal: number) => {
      if (!avg || !maxVal) return undefined
      if (val > avg * 1.5) return 'var(--status-danger)'
      return undefined
    }
    return [
      {
        title: 'Run ID',
        dataIndex: 'github_run_id',
        width: 100,
        sorter: (a: BuildRun, b: BuildRun) => a.github_run_id - b.github_run_id,
        render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
      },
      { title: '状态', dataIndex: 'status', width: 100, render: (s: string) => <Tag color={statusPresetColor(s)}>{STATUS_LABEL_MAP[s?.toLowerCase()] || s}</Tag> },
      { title: '分支', dataIndex: 'branch', width: 150, ellipsis: true },
      { title: '事件', dataIndex: 'event', width: 80 },
      { title: '创建时间', dataIndex: 'created_at', width: 180, render: (v: string) => formatTimezone(v) },
      { title: '排队', dataIndex: 'wait_duration', width: 90, align: 'right' as const, render: (v: number, r: BuildRun) => <span style={{ color: getDurationColor(r.wait_duration, avgWait, maxWait), fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
      { title: '执行', dataIndex: 'exec_duration', width: 90, align: 'right' as const, render: (v: number, r: BuildRun) => <span style={{ color: getDurationColor(r.exec_duration, avgWall, maxWall), fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
      {
        title: '排队 / 执行占比',
        key: 'wait_exec_ratio',
        width: 120,
        render: (_: unknown, r: BuildRun) => {
          const wait = Math.max(0, r.wait_duration || 0)
          const exec = Math.max(0, r.exec_duration || 0)
          if (wait + exec <= 0) return <Text type="secondary">—</Text>
          return (
            <SegmentedRatioBar
              height={10}
              minSlicePx={2}
              inlineLabelMinPct={101}
              ariaLabel={`Run ${r.github_run_id} 排队与执行占比`}
              segments={[
                { key: 'wait', label: '排队', value: wait, color: chartPalette.warning, title: `排队 ${fmtDuration(wait)}` },
                { key: 'exec', label: '执行', value: exec, color: chartPalette.brand, title: `执行 ${fmtDuration(exec)}` },
              ]}
            />
          )
        },
      },
      { title: '总耗时', dataIndex: 'wall_duration', width: 110, align: 'right' as const, render: (v: number, r: BuildRun) => <Space size={4}><span style={{ color: getDurationColor(r.wall_duration, avgWall, maxWall), fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span>{r.duration_inconsistent && <Tag color="orange">待修复</Tag>}</Space> },
      { title: 'Job数', dataIndex: 'num_jobs', width: 60, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span> },
    ]
  }, [avgWait, maxWait, avgWall, maxWall, chartPalette.warning, chartPalette.brand])

  const phaseBreakdown = useMemo(() => {
    const raw = displayOverview?.phase_data || []
    const sorted = [...raw].sort((a, b) => b.total - a.total)
    const total = sorted.reduce((sum, item) => sum + Math.max(0, item.total || 0), 0)
    const colorMap = new Map<string, string>()
    const segments: SegmentedRatioSegment[] = sorted.map((item, idx) => {
      const color = chartPalette.series[idx % chartPalette.series.length]
      colorMap.set(item.name, color)
      const pct = total > 0 ? ((item.total / total) * 100).toFixed(1) : '0.0'
      return {
        key: item.name,
        label: item.name,
        value: item.total,
        color,
        title: `${item.name}：总耗时 ${fmtDuration(item.total)}（${pct}%）· 次数 ${item.count} · 平均 ${fmtDuration(item.avg)} · 最长 ${fmtDuration(item.max)}`,
      }
    })
    return { sorted, total, segments, colorMap }
  }, [displayOverview?.phase_data, chartPalette.series])

  const phaseTableColumns = useMemo<TableColumnsType<PhaseData>>(() => [
    {
      title: 'Phase',
      dataIndex: 'name',
      key: 'name',
      render: (v: string) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span style={{ width: 8, height: 8, borderRadius: 2, background: phaseBreakdown.colorMap.get(v) || chartPalette.brand, flex: 'none' }} />
          <Text strong style={{ fontSize: 12 }}>{v}</Text>
        </span>
      ),
    },
    {
      title: '占比',
      key: 'share',
      width: 60,
      align: 'right' as const,
      render: (_: unknown, r: PhaseData) => (
        <Text style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
          {phaseBreakdown.total > 0 ? `${((r.total / phaseBreakdown.total) * 100).toFixed(1)}%` : '—'}
        </Text>
      ),
    },
    { title: '次数', dataIndex: 'count', key: 'count', width: 50, align: 'center' as const, render: (v: number) => <Text style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{v}</Text> },
    { title: '平均', dataIndex: 'avg', key: 'avg', width: 70, align: 'right' as const, render: (v: number) => <Text style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</Text> },
    { title: '最长', dataIndex: 'max', key: 'max', width: 70, align: 'right' as const, render: (v: number) => <Text style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</Text> },
  ], [phaseBreakdown, chartPalette.brand])

  const targetTableColumns = useMemo<TableColumnsType<TargetData>>(() => {
    const rows = displayOverview?.target_data || []
    const domainMin = rows.length > 0 ? Math.min(0, ...rows.map((r) => r.min || 0)) : 0
    const domainMax = rows.length > 0 ? Math.max(0, ...rows.map((r) => r.max || 0)) : 0
    return [
      { title: 'Target', dataIndex: 'name', key: 'name', ellipsis: { showTitle: true } },
      { title: '次数', dataIndex: 'count', key: 'count', width: 70, align: 'center' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span> },
      {
        title: '耗时区间 (最短–均–最长)',
        key: 'range',
        width: 170,
        render: (_: unknown, r: TargetData) => (
          <RangeWhisker
            min={r.min}
            mid={r.avg}
            max={r.max}
            domainMin={domainMin}
            domainMax={domainMax}
            format={fmtDuration}
            width={144}
            tone={avgWall > 0 && r.max > avgWall * 1.5 ? 'warning' : 'brand'}
          />
        ),
      },
      { title: '平均', dataIndex: 'avg', key: 'avg', width: 100, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
      { title: '最短', dataIndex: 'min', key: 'min', width: 100, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
      { title: '最长', dataIndex: 'max', key: 'max', width: 100, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
      { title: '总耗时', dataIndex: 'total', key: 'total', width: 110, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
    ]
  }, [displayOverview?.target_data, avgWall])

  const timelineChartOption = useMemo<EChartsOption | null>(() => {
    if (activeTab !== 'build' || !displayOverview?.timeline?.length) return null
    const timeline = displayOverview.timeline
    const abnormalWall = avgWall > 0 ? Math.round(avgWall * 1.5) : 0
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: chartPalette.tooltipBg,
        borderColor: chartPalette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: chartPalette.text, fontSize: 12 },
        formatter: (params) => {
          const item = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number; name?: string }
          const idx = item?.dataIndex ?? -1
          const point = timeline[idx]
          if (!point) return ''
          return `${item.name}<br/>排队 ${fmtDuration(point.wait)}<br/>执行 ${fmtDuration(point.exec)}<br/>合计 ${fmtDuration(point.wall)}${point.duration_inconsistent ? `<br/><span style="color:${chartPalette.warningInk};">原始耗时字段不一致，已按时间戳归一展示</span>` : ''}`
        },
      },
      legend: { data: ['排队等待', '实际执行'], top: 0, textStyle: { fontSize: 11, color: chartPalette.textSecondary } },
      grid: { left: 68, right: 20, top: 38, bottom: 44 },
      xAxis: {
        type: 'category',
        data: timeline.map((d) => `${d.date_full || d.date} #${String(d.run_id).slice(-4)}`),
        axisLine: { lineStyle: { color: chartPalette.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 9, color: chartPalette.textTertiary, interval: Math.max(0, Math.floor(timeline.length / 15) - 1), rotate: 30 },
      },
      yAxis: {
        type: 'value',
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: chartPalette.textTertiary, fontSize: 11, formatter: (v: number) => fmtDuration(v) },
        splitLine: { lineStyle: { color: chartPalette.grid, type: 'dashed' } },
      },
      series: [
        { name: '排队等待', type: 'bar', stack: 't', data: timeline.map((d) => d.wait), itemStyle: { color: chartPalette.warning } },
        {
          name: '实际执行',
          type: 'bar',
          stack: 't',
          data: timeline.map((d) => d.exec),
          itemStyle: { color: chartPalette.brand, borderRadius: [2, 2, 0, 0] },
          markLine: avgWall > 0 ? {
            silent: true,
            symbol: 'none',
            data: [
              {
                yAxis: avgWall,
                lineStyle: { type: 'dashed', color: chartPalette.neutral, width: 1 },
                label: { formatter: `均值 ${fmtDuration(avgWall)}`, position: 'insideEndTop', color: chartPalette.textSecondary, fontSize: 10 },
              },
              {
                yAxis: abnormalWall,
                lineStyle: { type: 'dashed', color: chartPalette.danger, width: 1 },
                label: { formatter: `1.5×阈值 ${fmtDuration(abnormalWall)}`, position: 'insideEndTop', color: chartPalette.dangerInk, fontSize: 10 },
              },
            ],
          } : undefined,
        },
      ],
    }
  }, [activeTab, displayOverview?.timeline, avgWall, chartPalette])

  const archChartOption = useMemo<EChartsOption | null>(() => {
    if (activeTab !== 'build' || !displayOverview?.arch_data?.length) return null
    const archData = [...displayOverview.arch_data].sort((a, b) => b.total - a.total)
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: chartPalette.tooltipBg,
        borderColor: chartPalette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: chartPalette.text, fontSize: 12 },
        formatter: (params) => {
          const p = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number }
          const row = archData[p?.dataIndex ?? -1]
          if (!row) return ''
          return `${row.name}<br/>总耗时 ${fmtDuration(row.total)} · 平均 ${fmtDuration(row.avg)} · ${row.count} 次`
        },
      },
      grid: { left: 68, right: 20, top: 24, bottom: 30 },
      xAxis: {
        type: 'category',
        data: archData.map((d) => d.name),
        axisLine: { lineStyle: { color: chartPalette.axis } },
        axisTick: { show: false },
        axisLabel: { color: chartPalette.textTertiary, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: chartPalette.textTertiary, fontSize: 11, formatter: (v: number) => fmtDuration(v) },
        splitLine: { lineStyle: { color: chartPalette.grid, type: 'dashed' } },
      },
      series: [{
        type: 'bar',
        data: archData.map((d) => d.total),
        name: '总耗时',
        itemStyle: { color: chartPalette.brand, borderRadius: [4, 4, 0, 0] },
        label: { show: true, position: 'top', color: chartPalette.textSecondary, fontSize: 11, formatter: (p) => fmtDuration(Number(p.value)) },
      }],
    }
  }, [activeTab, displayOverview?.arch_data, chartPalette])

  const stepChartOption = useMemo<EChartsOption | null>(() => {
    if (activeTab !== 'build' || !displayOverview?.step_data?.length) return null
    const topSteps = [...displayOverview.step_data]
      .sort((a, b) => b.avg - a.avg)
      .slice(0, 15)
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: chartPalette.tooltipBg,
        borderColor: chartPalette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: chartPalette.text, fontSize: 12 },
        formatter: (params) => {
          const p = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number }
          const step = topSteps[p?.dataIndex ?? -1]
          if (!step) return ''
          return `${step.name}<br/>平均 ${fmtDuration(step.avg)} · 最长 ${fmtDuration(step.max)} · 共 ${step.count} 次`
        },
      },
      grid: { left: 164, right: 68, top: 12, bottom: 24 },
      xAxis: {
        type: 'value',
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: chartPalette.textTertiary, fontSize: 11, formatter: (v: number) => fmtDuration(v) },
        splitLine: { lineStyle: { color: chartPalette.grid, type: 'dashed' } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: topSteps.map((d) => d.name),
        axisLine: { lineStyle: { color: chartPalette.axis } },
        axisTick: { show: false },
        axisLabel: { fontSize: 10, color: chartPalette.textSecondary, width: 150, overflow: 'truncate' },
      },
      series: [{
        type: 'bar',
        data: topSteps.map((d) => ({
          value: d.avg,
          name: d.name,
          count: d.count,
          itemStyle: { color: chartPalette.warning, borderRadius: [0, 4, 4, 0] },
        })),
        label: {
          show: true,
          position: 'right',
          color: chartPalette.textSecondary,
          fontSize: 10,
          formatter: (p) => fmtDuration(Number(p.value)),
        },
      }],
    }
  }, [activeTab, displayOverview?.step_data, chartPalette])

  const runGroups = useMemo(() => runDetailData?.groups || [], [runDetailData?.groups])
  const filteredRunGroups = useMemo(() => {
    if (!runDetailOpen) return []
    return runGroups.filter((g) => {
      const status = (g.status || '').toLowerCase()
      if (jobStatusFilter === 'failed') {
        if (!JOB_FAILED_STATUSES.includes(status)) return false
      } else if (jobStatusFilter !== 'all' && status !== jobStatusFilter) {
        return false
      }
      const keyword = jobKeyword.trim().toLowerCase()
      if (keyword) {
        const haystack = [g.group_name, g.sub_job_name, g.target, g.os_name, g.architecture]
          .map((v) => (v || '').toLowerCase())
        if (!haystack.some((v) => v.includes(keyword))) return false
      }
      return true
    })
  }, [runDetailOpen, runGroups, jobStatusFilter, jobKeyword])
  const pagedRunGroups = useMemo(
    () => filteredRunGroups.slice((jobPage - 1) * jobPageSize, jobPage * jobPageSize),
    [filteredRunGroups, jobPage, jobPageSize],
  )

  const tabItems = useMemo(() => [
    /* 1. 三方件监控（默认 Tab） */
    {
      key: 'third-party',
      label: <><SafetyOutlined /> 三方件监控</>,
      children: activeTab === 'third-party'
        ? (
          <ThirdPartyTab
            selectedIds={selectedWfIds}
            workflows={workflows}
            onOpenAiEvaluation={() => setActiveTab('ai-evaluation')}
            onWorkflowChange={(id) => setSelectedWfId(id ?? null)}
            onBranchChange={handleBranchChange}
            subtabRequest={thirdPartySubtabRequest}
            selectedBranch={selectedBranch}
          />
        )
        : null,
    },
    /* 2. 构建分析 — 纯查询 */
    {
      key: 'build',
      label: <><BarChartOutlined /> 构建分析</>,
      children: activeTab === 'build' ? (
        <div className="ws-stack" style={{ position: 'relative' }} aria-busy={loading}>
          {loading && Boolean(displayOverview) && (
            <RefreshProgress label="正在刷新构建分析数据" />
          )}

          <section className="ws-command-bar release-analysis-bar" aria-label="构建分析筛选工具栏">
            <div className="ws-command-bar__start">
              <Space className="release-analysis-filters" wrap size={12} align="center">
                <Text strong>工作流:</Text>
                <Select placeholder="选择工作流" value={selectedWfId} onChange={setSelectedWfId} style={{ width: 260 }} showSearch filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}>
                  {enabledWorkflows.map((w) => (<Option key={w.id} value={w.id} label={w.workflow_name}>{w.workflow_name}</Option>))}
                </Select>
                <Text strong>分支:</Text>
                <Tag color={selectedBranch ? 'blue' : 'default'}>
                  {selectedBranch || '全部分支'}
                </Tag>
                {selectedBranch && (
                  <Button
                    size="small"
                    type="link"
                    style={{ paddingInline: 0 }}
                    onClick={() => handleBranchChange(undefined)}
                  >
                    查看全部分支
                  </Button>
                )}
                <Text strong>日期范围:</Text>
                <DatePicker.RangePicker
                  value={dateRange}
                  onChange={(dates) => {
                    if (dates && dates.length === 2) {
                      setDateRange(dates as [dayjs.Dayjs, dayjs.Dayjs])
                    } else {
                      setDateRange(null)
                    }
                  }}
                  presets={[
                    { label: '最近7天', value: [dayjs().subtract(7, 'day'), dayjs()] },
                    { label: '最近14天', value: [dayjs().subtract(14, 'day'), dayjs()] },
                    { label: '最近30天', value: [dayjs().subtract(30, 'day'), dayjs()] },
                    { label: '最近60天', value: [dayjs().subtract(60, 'day'), dayjs()] },
                    { label: '最近90天', value: [dayjs().subtract(90, 'day'), dayjs()] },
                  ]}
                />
                {!dateRange && (
                  <Select value={daysBack} onChange={setDaysBack} style={{ width: 80 }}>
                    <Option value={7}>7 天</Option>
                    <Option value={14}>14 天</Option>
                    <Option value={30}>30 天</Option>
                    <Option value={60}>60 天</Option>
                    <Option value={90}>90 天</Option>
                  </Select>
                )}
                <Text strong>状态:</Text>
                <Select allowClear placeholder="全部" value={statusFilter} onChange={(v) => setStatusFilter(v)} style={{ width: 120 }}>
                  <Option value="success">成功</Option>
                  <Option value="failure">失败</Option>
                  <Option value="cancelled">取消</Option>
                </Select>
              </Space>
            </div>
            <div className="ws-command-bar__end">
              <Button type="primary" icon={<SearchOutlined />} loading={loading} onClick={loadAnalysisFromSync}>
                查询
              </Button>
              <Button icon={<DownloadOutlined />} onClick={handleExportExcel} disabled={!canExport || !displayOverview || !displayOverview.stats.total}>
                导出 Excel
              </Button>
              <Button icon={<FilePdfOutlined />} onClick={handleExportPdf} disabled={!canExport || !displayOverview || !displayOverview.stats.total}>
                导出 PDF
              </Button>
            </div>
          </section>

          {loading && !displayOverview && (
            <section className="ws-section-card">
              <LoadingState label="正在加载构建分析数据…" layout="section" />
            </section>
          )}

          {!loading && !displayOverview && (
            <section className="ws-section-card">
              <div className="ws-empty-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择工作流与时间范围后点击「查询」查看构建分析" />
              </div>
            </section>
          )}

          {displayOverview && (
            <>
              <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="构建分析概览指标">
                <KPIItem
                  label="总运行次数"
                  value={displayOverview.stats.total}
                  color="var(--text-primary)"
                  sub={`成功 ${displayOverview.stats.successful} / 失败 ${displayOverview.stats.failed}`}
                />
                <KPIItem
                  label="成功率"
                  value={`${displayOverview.stats.success_rate}%`}
                  color={displayOverview.stats.success_rate >= 80 ? 'var(--success-fill)' : displayOverview.stats.success_rate >= 60 ? 'var(--warning-fill)' : 'var(--danger-fill)'}
                  sub={`异常慢构建 ${displayOverview.stats.abnormal_count} 次`}
                />
                <KPIItem
                  label="平均执行耗时"
                  value={fmtDuration(displayOverview.stats.avg_exec)}
                  color="var(--text-primary)"
                  sub={`最短 ${fmtDuration(displayOverview.stats.min_exec)} / 最长 ${fmtDuration(displayOverview.stats.max_exec)}`}
                />
                <KPIItem
                  label="耗时波动系数"
                  value={`${displayOverview.stats.cv_exec}%`}
                  color={displayOverview.stats.cv_exec > 50 ? 'var(--danger-fill)' : displayOverview.stats.cv_exec > 30 ? 'var(--warning-fill)' : 'var(--success-fill)'}
                  sub={`平均排队 ${fmtDuration(displayOverview.stats.avg_wait)}`}
                />
              </section>

              <section className="ws-bento-7-5" aria-label="构建耗时趋势与 Phase 分布">
                <div className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <h2 className="ws-section-title">构建耗时趋势（排队 vs 执行）</h2>
                    </div>
                  </div>
                  <div className="ws-section-body">
                    {timelineChartOption ? (
                      <EChartBox height={400} option={timelineChartOption} ariaLabel="构建排队与执行耗时趋势柱状图" />
                    ) : (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
                      </div>
                    )}
                  </div>
                </div>

                <div className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <h2 className="ws-section-title">Phase 耗时分布</h2>
                    </div>
                  </div>
                  <div className="ws-section-body">
                    {phaseBreakdown.segments.length > 0 ? (
                      <div>
                        <SegmentedRatioBar
                          segments={phaseBreakdown.segments}
                          height={22}
                          activeKey={activePhaseKey}
                          onHover={setActivePhaseKey}
                          ariaLabel="Phase 耗时占比分布"
                        />
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', marginTop: 8, marginBottom: 12, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                          {phaseBreakdown.segments.map((seg) => {
                            const pct = phaseBreakdown.total > 0 ? ((seg.value / phaseBreakdown.total) * 100).toFixed(1) : '0.0'
                            const isDimmed = activePhaseKey !== null && activePhaseKey !== seg.key
                            return (
                              <span
                                key={seg.key}
                                onMouseEnter={() => setActivePhaseKey(seg.key)}
                                onMouseLeave={() => setActivePhaseKey(null)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  color: 'var(--text-secondary)',
                                  opacity: isDimmed ? 0.35 : 1,
                                  transition: 'opacity 120ms ease',
                                }}
                              >
                                <span style={{ width: 8, height: 8, borderRadius: 2, background: seg.color, flex: 'none' }} />
                                <span>{seg.label}</span>
                                <span style={{ color: 'var(--text-tertiary)' }}>{pct}%</span>
                              </span>
                            )
                          })}
                        </div>
                        <div className="ws-table-scroll release-phase-table" tabIndex={0} role="region" aria-label="Phase 耗时明细">
                          <Table
                            dataSource={phaseBreakdown.sorted}
                            rowKey="name"
                            size="small"
                            pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                            scroll={phaseBreakdown.sorted.length > 0 ? { x: 340 } : undefined}
                            columns={phaseTableColumns}
                            onRow={(record) => ({
                              onMouseEnter: () => setActivePhaseKey(record.name),
                              onMouseLeave: () => setActivePhaseKey(null),
                            })}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
                      </div>
                    )}
                  </div>
                </div>
              </section>

              <section className="ws-bento-2col" aria-label="架构耗时与瓶颈步骤">
                <div className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <h2 className="ws-section-title">架构耗时对比</h2>
                    </div>
                  </div>
                  <div className="ws-section-body">
                    {archChartOption ? (
                      <EChartBox height={280} option={archChartOption} />
                    ) : (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
                      </div>
                    )}
                  </div>
                </div>

                <div className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <h2 className="ws-section-title">Top 15 最耗时 Step</h2>
                    </div>
                  </div>
                  <div className="ws-section-body">
                    {stepChartOption ? (
                      <EChartBox height={280} option={stepChartOption} />
                    ) : (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {displayOverview.target_data.length > 0 && (
                <section className="ws-section-card ws-section-card--flush release-table-card" aria-label="Target/OS 组合耗时">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <h2 className="ws-section-title">Target/OS 组合耗时</h2>
                    </div>
                    <div className="ws-section-actions">
                      <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        共 {displayOverview.target_data.length} 条
                      </Text>
                    </div>
                  </div>
                  <div className="ws-section-body">
                    <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="Target/OS 组合耗时表">
                      <Table
                        dataSource={displayOverview.target_data}
                        rowKey="name"
                        size="small"
                        scroll={displayOverview.target_data.length > 0 ? { x: 920 } : undefined}
                        pagination={{
                          pageSize: 8,
                          showSizeChanger: true,
                          pageSizeOptions: [8, 16, 32],
                          showTotal: (t) => `共 ${t} 条`,
                        }}
                        columns={targetTableColumns}
                      />
                    </div>
                  </div>
                </section>
              )}

              <section
                className="ws-section-card ws-section-card--flush release-table-card"
                aria-label="运行记录"
                aria-busy={runsLoading}
              >
                {runsLoading && displayRuns.length > 0 && (
                  <RefreshProgress label="正在加载运行记录" />
                )}
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <h2 className="ws-section-title">运行记录 ({displayTotal})</h2>
                  </div>
                </div>
                <div className="ws-section-body">
                  <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="构建运行记录表">
                    <Table
                      dataSource={displayRuns}
                      rowKey="id"
                      size="small"
                      loading={runsLoading && displayRuns.length === 0}
                      scroll={displayRuns.length > 0 ? { x: 900 } : undefined}
                      pagination={{
                        current: runsPage,
                        pageSize: runsPageSize,
                        total: displayTotal,
                        showSizeChanger: true,
                        pageSizeOptions: [10, 20, 50, 100],
                        showTotal: (t) => `共 ${t} 条`,
                        onChange: (page, size) => { void handleRunsPageChange(page, size) },
                      }}
                      columns={runsColumns}
                      onRow={(record) => ({ style: { cursor: 'pointer' }, onClick: () => handleViewRunDetail(record.id) })}
                    />
                  </div>
                </div>
              </section>
            </>
          )}
        </div>
      ) : null,
    },
    /* 3. 多工作流对比 */
    {
      key: 'comparison',
      label: <><GlobalOutlined /> 多工作流对比</>,
      children: activeTab === 'comparison' ? <ComparisonTab /> : null,
    },
    /* 4. AI 评估 */
    {
      key: 'ai-evaluation',
      label: <><ExperimentOutlined /> AI 评估</>,
      children: activeTab === 'ai-evaluation'
        ? (
          <AIEvaluationTab
            selectedIds={selectedWfIds}
            workflows={workflows}
            selectedWorkflowId={selectedWfId}
            onWorkflowChange={setSelectedWfId}
            selectedBranch={selectedBranch}
            onBranchChange={handleBranchChange}
            onOpenSubtab={handleOpenThirdPartySubtab}
          />
        )
        : null,
    },
    /* 5. 同步管理 — 数据仓库同步入口（含子Tab） */
    {
      key: 'sync-manage',
      label: <><CloudUploadOutlined /> 同步管理</>,
      children: activeTab === 'sync-manage' ? (
        <section className="ws-section-card ws-section-card--flush release-sync-shell" aria-label="同步管理">
          <Tabs
            className="release-sync-tabs"
            tabPosition={sideTabs ? 'left' : 'top'}
            activeKey={syncSubTab}
            onChange={setSyncSubTab}
            items={[
              {
                key: 'manual',
                label: <span><CloudUploadOutlined /> 手动同步</span>,
                children: syncSubTab === 'manual' ? (
                  <div className="release-sync-manual ws-stack">
                    <div className="release-sync-toolbar" role="region" aria-label="手动同步配置">
                      <div className="release-sync-toolbar__controls">
                        <Radio.Group
                          value={syncMode}
                          onChange={(e) => { if (!hasActiveTask) setSyncMode(e.target.value) }}
                          disabled={hasActiveTask}
                          optionType="button"
                          buttonStyle="solid"
                          size="middle"
                        >
                          <Radio.Button value="full">全量</Radio.Button>
                          <Radio.Button value="incremental">增量</Radio.Button>
                          <Radio.Button value="range">范围</Radio.Button>
                        </Radio.Group>
                        <span className="ws-command-bar__divider" aria-hidden="true" />
                        {syncMode === 'incremental' && (
                          <DatePicker
                            className="release-sync-date-picker"
                            value={singleDate}
                            onChange={(d) => setSingleDate(d)}
                            placeholder="选择起始日期"
                            disabledDate={(current) => current && current > dayjs().endOf('day')}
                          />
                        )}
                        {syncMode === 'range' && (
                          <DatePicker.RangePicker
                            className="release-sync-date-picker"
                            value={dateRange}
                            onChange={(dates) => {
                              if (dates && dates.length === 2) {
                                setDateRange(dates as [dayjs.Dayjs, dayjs.Dayjs])
                              } else {
                                setDateRange(null)
                              }
                            }}
                            placeholder={['起始日期', '截止日期']}
                          />
                        )}
                        <Select
                          className="release-sync-wf-select"
                          placeholder="请选择目标工作流"
                          value={selectedWfId}
                          onChange={setSelectedWfId}
                          allowClear
                          showSearch
                          filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
                          suffixIcon={<SearchOutlined />}
                        >
                          {enabledWorkflows.map((w) => (<Option key={w.id} value={w.id} label={w.workflow_name}>{w.workflow_name}</Option>))}
                        </Select>
                      </div>
                      <div className="release-sync-toolbar__actions">
                        <Button
                          disabled={!canDiscover}
                          icon={<GlobalOutlined />}
                          type={workflows.length > 1 ? 'default' : 'link'}
                          onClick={() => {
                            discoverForm.setFieldsValue({ owner: configCheck?.github_owner, repo: configCheck?.github_repo })
                            setDiscoverModalOpen(true)
                          }}
                        >
                          {workflows.length > 1 ? '发现' : '发现工作流'}
                        </Button>
                        <Button
                          type="primary"
                          icon={<CloudUploadOutlined />}
                          loading={activeSyncTask !== null}
                          disabled={!canSync || !selectedWfId || hasActiveTask}
                          onClick={handleSync}
                        >
                          {activeSyncTask ? '同步中' : '开始'}
                        </Button>
                      </div>
                    </div>

                    {syncMode === 'full' && (
                      <Alert message="拉取该工作流的全部历史构建记录，耗时较长" type="info" showIcon style={{ fontSize: 13 }} />
                    )}

                    {activeSyncTask && (() => {
                      const pct = Math.max(0, Math.min(100, Math.round(activeSyncTask.progress || 0)))
                      const tone = activeSyncTask.status === 'failed'
                        ? 'danger'
                        : activeSyncTask.status === 'completed'
                          ? 'success'
                          : 'brand'
                      return (
                        <div className="release-sync-progress" role="region" aria-label="同步任务进度">
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
                            <Space>
                              {(activeSyncTask.status === 'running' || activeSyncTask.status === 'pending')
                                ? <Tag color="processing"><ClockCircleOutlined /> 执行中</Tag>
                                : activeSyncTask.status === 'completed'
                                  ? <Tag color="success">已完成</Tag>
                                  : activeSyncTask.status === 'failed'
                                    ? <Tag color="error">同步失败</Tag>
                                    : <Tag color="default"><ClockCircleOutlined /> 等待中</Tag>}
                              <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                                {activeSyncTask.processed_items}/{activeSyncTask.total_items} 构建记录
                              </Text>
                            </Space>
                            <Text strong style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)' }}>
                              {pct}%
                            </Text>
                          </div>
                          <BulletTrack
                            value={pct}
                            max={100}
                            tone={tone}
                            height={8}
                            ariaLabel={`同步任务进度 ${pct}%`}
                          />
                        </div>
                      )
                    })()}

                    {!selectedWfId && configCheck?.github_configured && (
                      <Alert message="请先选择工作流" description="选择一个工作流后点击「开始」同步采集构建记录。" type="info" showIcon />
                    )}
                  </div>
                ) : null,
              },
              {
                key: 'history',
                label: <span><ReloadOutlined /> 同步记录</span>,
                children: syncSubTab === 'history' ? (
                  <div className="release-sync-history">
                    <SyncHistoryTab />
                  </div>
                ) : null,
              },
              {
                key: 'schedule',
                label: <span><ClockCircleOutlined /> 定时设置</span>,
                children: syncSubTab === 'schedule' ? (
                  <div className="release-sync-schedule">
                    <ScheduleSettingsPanel workflows={scheduleWorkflows} />
                  </div>
                ) : null,
              },
            ]}
          />
        </section>
      ) : null,
    },
  ], [
    activeTab,
    canSync,
    canDiscover,
    canExport,
    selectedWfIds,
    workflows,
    enabledWorkflows,
    scheduleWorkflows,
    loading,
    displayOverview,
    selectedWfId,
    selectedBranch,
    handleBranchChange,
    thirdPartySubtabRequest,
    handleOpenThirdPartySubtab,
    dateRange,
    daysBack,
    statusFilter,
    loadAnalysisFromSync,
    handleExportExcel,
    handleExportPdf,
    timelineChartOption,
    phaseBreakdown,
    activePhaseKey,
    phaseTableColumns,
    targetTableColumns,
    archChartOption,
    stepChartOption,
    runsLoading,
    displayRuns,
    displayTotal,
    runsPage,
    runsPageSize,
    handleRunsPageChange,
    runsColumns,
    handleViewRunDetail,
    sideTabs,
    syncSubTab,
    syncMode,
    hasActiveTask,
    singleDate,
    discoverForm,
    configCheck?.github_owner,
    configCheck?.github_repo,
    configCheck?.github_configured,
    activeSyncTask,
    handleSync,
  ])

  if (!configCheck?.github_configured) {
    return (
      <div className="release-management-page ws-container-scope ws-stack" style={{ padding: 24 }}>
        <Typography.Title level={4} style={{ margin: 0 }}>发布件管理</Typography.Title>
        <Alert
          message="GitHub Token 未配置"
          description="请在系统配置中添加 GitHub Token 后才能使用该功能。"
          type="warning"
          showIcon
          icon={<ExclamationCircleOutlined />}
        />
      </div>
    )
  }

  return (
    <div className="release-management-page ws-container-scope ws-stack">
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        size="large"
        items={tabItems}
      />

      {/* Run Detail Modal */}
      <Modal
        title={
          <Space>
            <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => setRunDetailOpen(false)} />
            构建运行详情 #{runDetailData?.run?.id || runDetailData?.run?.github_run_id}
          </Space>
        }
        open={runDetailOpen}
        onCancel={() => setRunDetailOpen(false)}
        footer={null}
        width={960}
        styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
        destroyOnHidden
      >
        <div className="ws-container-scope ws-stack" style={{ position: 'relative' }} aria-busy={runDetailLoading}>
          {runDetailLoading && Boolean(runDetailData) && (
            <RefreshProgress label="正在刷新运行详情" />
          )}
          {runDetailLoading && !runDetailData ? (
            <LoadingState label="正在加载运行详情…" layout="section" />
          ) : runDetailData?.run && (
            <>
              <Descriptions column={{ xs: 1, sm: 2, md: 4 }} bordered size="small">
                <Descriptions.Item label="状态">
                  <Tag color={statusPresetColor(runDetailData.run.status)}>
                    {STATUS_LABEL_MAP[runDetailData.run.status?.toLowerCase()] || runDetailData.run.status}
                  </Tag>
                </Descriptions.Item>
                <Descriptions.Item label="分支">{runDetailData.run.branch}</Descriptions.Item>
                <Descriptions.Item label="事件">{runDetailData.run.event}</Descriptions.Item>
                <Descriptions.Item label="Commit">{runDetailData.run.commit_sha?.slice(0, 8)}</Descriptions.Item>
                <Descriptions.Item label="创建时间">
                  {formatTimezone(runDetailData.run.created_at)}
                </Descriptions.Item>
                <Descriptions.Item label="开始时间">
                  {formatTimezone(runDetailData.run.started_at)}
                </Descriptions.Item>
                <Descriptions.Item label="结束时间">
                  {formatTimezone(runDetailData.run.completed_at)}
                </Descriptions.Item>
              </Descriptions>

              <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="构建运行耗时统计">
                {[
                  { label: '排队时间', value: fmtDuration(runDetailData.run.wait_duration) },
                  { label: '执行时间', value: fmtDuration(runDetailData.run.exec_duration) },
                  { label: '总耗时', value: fmtDuration(runDetailData.run.wall_duration) },
                  { label: 'Job 数', value: runDetailData.run.num_jobs },
                ].map((c) => (
                  <div key={c.label} className="ws-kpi-item release-modal-kpi-item">
                    <div className="release-modal-kpi-value">{c.value}</div>
                    <div className="release-modal-kpi-label">{c.label}</div>
                  </div>
                ))}
              </section>

              {runDetailData.run.conclusion_summary && Object.keys(runDetailData.run.conclusion_summary).length > 0 && (
                <section className="release-inner-section" aria-label="结果汇总">
                  <div className="release-inner-section__header">
                    <h3 className="release-inner-section__title">结果汇总</h3>
                  </div>
                  <div style={{ marginBottom: 8 }}>
                    <SegmentedRatioBar
                      height={18}
                      ariaLabel="运行结果分布"
                      segments={Object.entries(runDetailData.run.conclusion_summary).map(([key, val]) => {
                        const lower = key.toLowerCase()
                        const color = (lower === 'success' || lower === 'completed')
                          ? chartPalette.success
                          : (lower === 'failure' || lower === 'timed_out' || lower === 'startup_failure')
                            ? chartPalette.danger
                            : (lower === 'cancelled' || lower === 'action_required' || lower === 'queued')
                              ? chartPalette.warning
                              : chartPalette.neutral
                        return {
                          key,
                          label: STATUS_LABEL_MAP[lower] || key,
                          value: val,
                          color,
                        }
                      })}
                    />
                  </div>
                  <Space wrap>
                    {Object.entries(runDetailData.run.conclusion_summary).map(([key, val]) => (
                      <Tag key={key} color={statusPresetColor(key)} style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {STATUS_LABEL_MAP[key.toLowerCase()] || key}: {val}
                      </Tag>
                    ))}
                  </Space>
                </section>
              )}

              {runGroups.length > 0 ? (
                <section className="release-inner-section" aria-label="Jobs 列表">
                  <div className="release-inner-section__header">
                    <h3 className="release-inner-section__title">Jobs ({filteredRunGroups.length}/{runGroups.length})</h3>
                    <div className="ws-section-actions">
                      <Select
                        size="small"
                        value={jobStatusFilter}
                        style={{ width: 120 }}
                        onChange={(v) => { setJobStatusFilter(v); setJobPage(1) }}
                        options={[
                          { value: 'all', label: '全部状态' },
                          { value: 'failed', label: '仅失败' },
                          { value: 'success', label: '成功' },
                          { value: 'skipped', label: '跳过' },
                          { value: 'cancelled', label: '取消' },
                        ]}
                      />
                      <Input
                        size="small"
                        allowClear
                        prefix={<SearchOutlined />}
                        placeholder="搜索 Job / 目标"
                        value={jobKeyword}
                        style={{ width: 180 }}
                        onChange={(e) => { setJobKeyword(e.target.value); setJobPage(1) }}
                      />
                    </div>
                  </div>
                  <div>
                    {pagedRunGroups.length > 0 ? (
                      <Collapse
                        key={`jobs-page-${jobPage}-${jobStatusFilter}`}
                        items={pagedRunGroups.map((g) => ({
                          key: `${g.id}`,
                          label: (
                            <div style={{ width: '100%', minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr) auto', alignItems: 'center', gap: 16 }}>
                              <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <Text
                                  strong
                                  title={g.group_name}
                                  style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                                >
                                  {g.group_name}
                                </Text>
                                {g.sub_job_name && (
                                  <Text
                                    type="secondary"
                                    title={g.sub_job_name}
                                    style={{ fontSize: 12, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                                  >
                                    {g.sub_job_name}
                                  </Text>
                                )}
                              </div>
                              <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
                                <Tag color="blue" style={{ marginInlineEnd: 0, flex: 'none' }}>{g.phase}</Tag>
                                {g.architecture && <Tag style={{ marginInlineEnd: 0, flex: 'none' }}>{g.architecture}</Tag>}
                                {g.target && (
                                  <Text type="secondary" title={g.target} style={{ fontSize: 12, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {g.target}
                                  </Text>
                                )}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifySelf: 'end' }}>
                                <Tag color={statusPresetColor(g.status)} style={{ marginInlineEnd: 0 }}>
                                  {STATUS_LABEL_MAP[g.status?.toLowerCase()] || g.status}
                                </Tag>
                                <Text type="secondary" style={{ whiteSpace: 'nowrap', minWidth: 64, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                  {fmtDuration(g.total_duration)}
                                </Text>
                              </div>
                            </div>
                          ),
                          children: (
                            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label={`${g.group_name} 步骤列表`}>
                              <Table
                                rowKey="number"
                                size="small"
                                dataSource={g.steps}
                                pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                                scroll={(g.steps?.length || 0) > 0 ? { y: 320, x: 560 } : undefined}
                                columns={JOB_STEP_COLUMNS}
                              />
                            </div>
                          ),
                        }))}
                        defaultActiveKey={pagedRunGroups[0] ? [String(pagedRunGroups[0].id)] : []}
                      />
                    ) : (
                      <Text type="secondary">没有符合条件的 Job</Text>
                    )}
                    <div className="release-modal-pagination">
                      <Pagination
                        size="small"
                        current={jobPage}
                        pageSize={jobPageSize}
                        total={filteredRunGroups.length}
                        showSizeChanger
                        pageSizeOptions={[10, 20, 50]}
                        showTotal={(total) => `共 ${total} 个 Job`}
                        onChange={(page, size) => { setJobPage(page); setJobPageSize(size) }}
                      />
                    </div>
                  </div>
                </section>
              ) : !runDetailLoading && (
                <Text type="secondary">暂无 Job 数据</Text>
              )}
            </>
          )}
        </div>
      </Modal>

      {/* Workflow Discover Modal */}
      <Modal
        title="发现 GitHub 工作流"
        open={canDiscover && discoverModalOpen}
        onCancel={() => setDiscoverModalOpen(false)}
        onOk={handleDiscover}
        confirmLoading={discoverLoading}
        destroyOnHidden
        width={640}
      >
        <Form form={discoverForm} layout="vertical">
          <Form.Item name="owner" label="仓库 Owner" rules={[{ required: true, message: '请输入 Owner' }]}>
            <Input placeholder="例如: vllm-project" />
          </Form.Item>
          <Form.Item name="repo" label="仓库名称" rules={[{ required: true, message: '请输入仓库名' }]}>
            <Input placeholder="例如: vllm-ascend" />
          </Form.Item>
        </Form>
        {discoveredWorkflows.length > 0 && (
          <div className="release-inner-section" style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--hairline, var(--border-subtle))' }}>
            <div className="release-inner-section__header">
              <h4 className="release-inner-section__title">工作流列表 ({discoveredWorkflows.length})</h4>
            </div>
            <div style={{ maxHeight: 360, overflow: 'auto' }}>
              {discoveredWorkflows.map((w, i) => (
                <div key={w.id ?? i} className="release-hairline-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {w.enabled ? <Tag color="success">已启用</Tag> : <Tag color="default">已禁用</Tag>}
                    <Tag color="blue">{w.workflow_type || 'other'}</Tag>
                    <Text strong style={{ fontSize: 13 }}>{w.workflow_name}</Text>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                    <Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {w.workflow_path}
                    </Text>
                    {w.last_sync_at && (
                      <Text type="secondary" style={{ fontSize: 11, marginLeft: 'auto', whiteSpace: 'nowrap' }}>
                        同步: {formatTimezone(w.last_sync_at)}
                      </Text>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
