import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  DatePicker,
  Row,
  Select,
  Space,
  Statistic,
  Typography,
  message,
} from 'antd'
import {
  FilePdfOutlined,
  FileExcelOutlined,
  DownloadOutlined,
  CheckCircleFilled,
  ReloadOutlined,
  CloudDownloadOutlined,
  RobotOutlined,
  SyncOutlined,
} from '@ant-design/icons'

import { useComprehensiveReport, useSyncProgress } from '../hooks/useCI'
import {
  type ComprehensiveReport,
  downloadComprehensiveReport,
  collectComprehensiveRawLogs,
  autoAnalyzeComprehensiveReport,
  triggerSync,
} from '../services/ci'

const { Text, Title } = Typography
const { RangePicker } = DatePicker

interface FilterState {
  start: string | null
  end: string | null
  hardware: string | null
  branch: string | null
  collectRawLogs: boolean
}

const HARDWARE_OPTIONS = [
  { label: '全部硬件', value: 'all' },
  { label: 'A2', value: 'A2' },
  { label: 'A3', value: 'A3' },
  { label: 'A3-560T', value: 'A3-560T' },
  { label: 'A5', value: 'A5' },
  { label: '310P', value: '310P' },
]

const CATEGORY_COLORS: Record<string, string> = {
  '基础设施': '#ef4444',
  '测试框架': '#f97316',
  '开发代码': '#eab308',
  '测试用例': '#8b5cf6',
  '不稳定用例': '#06b6d4',
}

function defaultWindow(): { start: dayjs.Dayjs; end: dayjs.Dayjs } {
  const end = dayjs().hour(9).minute(0).second(0).millisecond(0)
  const start = end.subtract(1, 'day').hour(20).minute(0).second(0)
  return { start, end }
}

function CIDailyComprehensiveReport() {
  const [filters, setFilters] = useState<FilterState>({
    start: null,
    end: null,
    hardware: null,
    branch: null,
    collectRawLogs: false,
  })
  const [applied, setApplied] = useState<FilterState & { key: number }>({
    start: null,
    end: null,
    hardware: null,
    branch: null,
    collectRawLogs: false,
    key: 0,
  })
  const [range, setRange] = useState<{ start: dayjs.Dayjs; end: dayjs.Dayjs }>(() => defaultWindow())
  const [pickerOpen, setPickerOpen] = useState(false)
  const [exporting, setExporting] = useState<'pdf' | 'excel' | null>(null)
  const [collectingLogs, setCollectingLogs] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncStartedAt, setSyncStartedAt] = useState(0)


  const { data: report, isLoading, isError, error, refetch } = useComprehensiveReport(applied)
  const { data: syncProgress } = useSyncProgress(syncing)

  useEffect(() => {
    if (!syncing || !syncProgress) return
    const status = (syncProgress.status || '').toLowerCase()
    if (status === 'completed' || status === 'success') {
      if (Date.now() - syncStartedAt < 8000) return
      setSyncing(false)
      setRawLogsReport(null)
      setTimeout(() => refetch(), 800)
      message.success('最新采集已完成，报告已刷新')
    } else if (status === 'failed' || status === 'dead') {
      setSyncing(false)
      message.error(`采集失败：${syncProgress.error_message || '请稍后重试'}`)
    }
  }, [syncing, syncProgress, refetch, syncStartedAt])

  const [rawLogsReport, setRawLogsReport] = useState<ComprehensiveReport | null>(null)
  const activeReport: ComprehensiveReport | undefined = rawLogsReport ?? report

  const applyFilters = () => {
    setRawLogsReport(null)
    setApplied((prev) => ({ ...filters, key: prev.key + 1 }))
  }

  const handleRangeChange = (values: [dayjs.Dayjs | null, dayjs.Dayjs | null] | null) => {
    if (values && values[0] && values[1]) {
      setRange({ start: values[0], end: values[1] })
      setFilters((f) => ({
        ...f,
        start: values[0]!.format('YYYY-MM-DD HH:mm:ss'),
        end: values[1]!.format('YYYY-MM-DD HH:mm:ss'),
      }))
    } else {
      const def = defaultWindow()
      setRange(def)
      setFilters((f) => ({
        ...f,
        start: null,
        end: null,
      }))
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
      message.info('当前窗口内失败项均已有 AI 分析或正在分析，无需自动触发')
      return
    }
    setAnalyzing(true)
    try {
      const res = await autoAnalyzeComprehensiveReport({
        start: applied.start,
        end: applied.end,
        hardware: applied.hardware,
        branch: applied.branch,
      })
      if (res.triggered > 0) {
        message.success(`已自动触发 ${res.triggered} 条 AI 失败分析（后台执行）`)
        setTimeout(() => {
          refetch()
          setRawLogsReport(null)
        }, 1500)
      } else {
        message.info('无可自动触发的失败项')
      }
      if (res.errors?.length) {
        message.warning(`${res.errors.length} 条入队失败：${res.errors[0]}`)
      }
    } catch (e) {
      message.error(`自动 AI 分析失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setAnalyzing(false)
    }
  }

  const handleCollectRawLogs = async () => {
    const targets = (activeReport?.failures ?? []).filter(
      (f) =>
        f.job_id &&
        (!(f.error_line || '').trim() || !f.problem_category || f.problem_category === '未定界' || f.analysis_status === 'failed'),
    )
    if (targets.length === 0) {
      message.info('当前失败项均已有原始报错信息，无需抓取')
      return
    }
    setCollectingLogs(true)
    try {
      const enhanced = await collectComprehensiveRawLogs({
        start: applied.start,
        end: applied.end,
        hardware: applied.hardware,
        branch: applied.branch,
      })
      setRawLogsReport(enhanced)
      message.success(`已抓取并解析 ${enhanced._raw_log_stats?.collected ?? 0}/${targets.length} 条失败项的原始日志`)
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
        message.warning(res.message || '采集任务未入队，可能已有任务在执行')
        return
      }
      message.success('已触发最新 CI 数据采集，完成后将自动刷新报告')
    } catch (e) {
      setSyncing(false)
      message.error(`触发采集失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const handleExport = async (format: 'pdf' | 'excel') => {
    if (!activeReport) return
    setExporting(format)
    try {
      const hw = applied.hardware && applied.hardware !== 'all' ? applied.hardware : null
      const br = applied.branch && applied.branch !== 'all' ? applied.branch : null
      await downloadComprehensiveReport(format, {
        start: applied.start,
        end: applied.end,
        hardware: hw,
        branch: br,
        collectRawLogs: rawLogsReport ? true : applied.collectRawLogs,
      })
      message.success(`${format === 'pdf' ? 'PDF' : 'Excel'} 报告导出成功`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      message.error(`导出失败：${msg}`)
    } finally {
      setExporting(null)
    }
  }

  const rawSummary = activeReport?.summary
  const allGreen = activeReport?.all_green

  // CIResult 无数据时（窄窗口/时区边界），从失败记录推断「整体运行」
  const summary = useMemo(() => {
    if (!rawSummary) return undefined
    if (rawSummary.total_runs > 0) return rawSummary
    const failures = activeReport?.failures ?? []
    if (failures.length === 0) return rawSummary
    const uniqueRunIds = new Set(failures.map((f) => f.run_id).filter(Boolean))
    const failedRuns = uniqueRunIds.size
    return {
      ...rawSummary,
      total_runs: failedRuns,
      failed_runs: failedRuns,
      success_rate: 0,
    }
  }, [rawSummary, activeReport?.failures])

  if (isLoading) {
    return (
      <div style={{ padding: 60, textAlign: 'center' }}>
        <Text type="secondary" style={{ fontSize: 16 }}>正在聚合 CI 综合报错数据…</Text>
      </div>
    )
  }

  if (isError) {
    return (
      <Alert
        type="error"
        showIcon
        message="综合报告加载失败"
        description={(error as Error)?.message || '请稍后重试'}
        action={<Button icon={<ReloadOutlined />} onClick={() => refetch()}>重试</Button>}
      />
    )
  }

  return (
    <div>
      {/* 顶部标题 + 导出 */}
      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <Title level={4} style={{ margin: 0 }}>CI 每日综合报错报告</Title>
          <Text type="secondary" style={{ fontSize: 13 }}>
            以「失败详情」为核心 · 窗口内无失败即标记全绿
          </Text>
        </div>
        <Space>
          <Button icon={<DownloadOutlined />} disabled={!report} onClick={() => refetch()}>刷新</Button>
          <Button
            icon={<SyncOutlined />}
            loading={syncing}
            onClick={handleRefreshCollection}
          >
            更新采集
          </Button>
          <Button
            icon={<CloudDownloadOutlined />}
            loading={collectingLogs}
            disabled={!activeReport}
            onClick={handleCollectRawLogs}
          >
            抓取原始日志
          </Button>
          <Button
            icon={<RobotOutlined />}
            loading={analyzing}
            disabled={!activeReport}
            onClick={handleAutoAnalyze}
          >
            自动 AI 分析
          </Button>
          <Button
            type="primary"
            danger
            icon={<FilePdfOutlined />}
            loading={exporting === 'pdf'}
            disabled={!report}
            onClick={() => handleExport('pdf')}
          >
            PDF
          </Button>
          <Button
            type="primary"
            icon={<FileExcelOutlined />}
            loading={exporting === 'excel'}
            disabled={!report}
            onClick={() => handleExport('excel')}
          >
            Excel
          </Button>
        </Space>
      </div>

      {/* 筛选区 */}
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap size="middle">
          <span>时间窗口</span>
          <RangePicker
            showTime
            allowClear
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            value={[range.start, range.end]}
            onChange={handleRangeChange}
            format={['YYYY-MM-DD HH:mm', 'YYYY-MM-DD HH:mm']}
            style={{ width: 420 }}
            renderExtraFooter={() => (
              <Space size={4}>
                <Button size="small" onClick={() => setRange(() => { const def = defaultWindow(); setFilters((f) => ({ ...f, start: def.start.format('YYYY-MM-DD HH:mm:ss'), end: def.end.format('YYYY-MM-DD HH:mm:ss') })); return def })}>
                  默认 13h
                </Button>
                <Button size="small" onClick={() => setRange(() => { const end = dayjs().endOf('day'); const start = end.subtract(1, 'day').startOf('day'); setFilters((f) => ({ ...f, start: start.format('YYYY-MM-DD HH:mm:ss'), end: end.format('YYYY-MM-DD HH:mm:ss') })); return { start, end } })}>
                  近 24h
                </Button>
                <Button size="small" onClick={() => setRange(() => { const end = dayjs().endOf('day'); const start = end.subtract(7, 'day').startOf('day'); setFilters((f) => ({ ...f, start: start.format('YYYY-MM-DD HH:mm:ss'), end: end.format('YYYY-MM-DD HH:mm:ss') })); return { start, end } })}>
                  近 7 天
                </Button>
              </Space>
            )}
          />
          <span>硬件</span>
          <Select
            options={HARDWARE_OPTIONS}
            value={filters.hardware ?? 'all'}
            style={{ width: 150 }}
            onChange={(v) => setFilters((f) => ({ ...f, hardware: v === 'all' ? null : v }))}
          />
          <span>分支</span>
          <Select
            options={[
              { label: '全部分支', value: 'all' },
              { label: 'main', value: 'main' },
              { label: 'releases', value: 'releases' },
            ]}
            value={filters.branch ?? 'all'}
            style={{ width: 130 }}
            onChange={(v) => setFilters((f) => ({ ...f, branch: v === 'all' ? null : v }))}
          />
          <Checkbox
            checked={filters.collectRawLogs}
            onChange={(e) => setFilters((f) => ({ ...f, collectRawLogs: e.target.checked }))}
          >
            加载原始日志
          </Checkbox>
          <Button type="primary" onClick={() => { applyFilters(); setPickerOpen(false) }}>应用</Button>
        </Space>
        <div style={{ marginTop: 8 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            已应用：{applied.start || '默认昨日20:00'} ~ {applied.end || '默认今日09:00'}
            {applied.hardware ? ` · ${applied.hardware}` : ''}
            {applied.branch ? ` · ${applied.branch}` : ''}
            {applied.collectRawLogs ? ' · 含原始日志' : ''}
          </Text>
        </div>
      </Card>

      {/* 全绿横幅 */}
      {allGreen && (
        <Alert
          type="success"
          showIcon
          icon={<CheckCircleFilled />}
          message="时间窗口内无失败 — 流水线全绿"
          description={`窗口：${activeReport?.window?.start_beijing} ~ ${activeReport?.window?.end_beijing}（北京时间）`}
          style={{ marginBottom: 16 }}
        />
      )}

      {/* 核心摘要 */}
      <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
        <Col xs={24} sm={12} md={8} lg={4}>
          <Card size="small">
            <Statistic title="失败记录" value={summary?.total_failed ?? 0}
              valueStyle={{ color: (summary?.total_failed ?? 0) > 0 ? '#cf1322' : '#3f8600', fontWeight: 700 }} />
          </Card>
        </Col>
        <Col xs={24} sm={12} md={8} lg={5}>
          <Card size="small">
            <Statistic
              title="主要问题范畴"
              value={summary?.top_failure_category || '—'}
              valueStyle={{ color: CATEGORY_COLORS[summary?.top_failure_category || ''] || '#d97706', fontWeight: 700 }}
            />
            {summary?.top_failure_category_count ? (
              <div style={{ fontSize: 12, color: '#999', marginTop: 4 }}>{summary.top_failure_category_count} 次</div>
            ) : null}
          </Card>
        </Col>
        <Col xs={24} sm={12} md={8} lg={4}>
          <Card size="small">
            <Statistic title="涉及分支" value={Object.keys(summary?.failure_by_branch ?? {}).length} />
          </Card>
        </Col>
        <Col xs={24} sm={12} md={8} lg={4}>
          <Card size="small">
            <Statistic title="涉及硬件" value={Object.keys(summary?.failure_by_hardware ?? {}).length} />
          </Card>
        </Col>
        <Col xs={24} sm={12} md={8} lg={4}>
          <Card size="small">
            <Statistic title="涉及模型/用例" value={Object.keys(summary?.failure_by_model ?? {}).length} />
          </Card>
        </Col>
        <Col xs={24} sm={12} md={8} lg={3}>
          <Card size="small">
            <Statistic title="未处理" value={summary?.unprocessed_failures ?? 0}
              valueStyle={{ color: (summary?.unprocessed_failures ?? 0) > 0 ? '#cf1322' : '#3f8600' }} />
          </Card>
        </Col>
      </Row>

    </div>
  )
}

export default CIDailyComprehensiveReport
