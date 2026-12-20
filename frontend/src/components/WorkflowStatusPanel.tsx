import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DeleteOutlined, RedoOutlined, SettingOutlined } from '@ant-design/icons'
import {
  Button,
  Card,
  Checkbox,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import {
  useDeleteWorkflowStatusRuns,
  useRefreshWorkflowRun,
  useRerunWorkflowFailedJobs,
  useWorkflowStatusRuns,
} from '../hooks/useCI'
import { refreshActiveWorkflowRuns, type WorkflowStatusCategory, type WorkflowStatusRun } from '../services/ci'
import { getMyActionsPermission } from '../services/workflowActions'
import { formatTimezone } from '../utils/timezone'
import {
  WORKFLOW_WATCH_CONFIG_QUERY_KEY,
  fetchWorkflowWatchConfig,
} from '../utils/workflowStatusConfig'
import CIDateRefreshBar from './CIDateRefreshBar'
import { RefreshButton, RefreshLayout } from '../pages/daily-pipeline/shared/DailyTableRefreshLayout'

const { Text } = Typography

const CATEGORY_OPTIONS: WorkflowStatusCategory[] = ['PR', 'Daily', 'scheduled', 'Weekly', 'Image']
const DEFAULT_CATEGORIES: WorkflowStatusCategory[] = []
const AUTO_REFRESH_STORAGE_KEY = 'ci-workflow-status-auto-refresh'
const REFRESH_INTERVAL_STORAGE_KEY = 'ci-workflow-status-refresh-interval'

const CATEGORY_COLORS: Record<WorkflowStatusCategory, string> = {
  PR: 'blue',
  Daily: 'cyan',
  scheduled: 'purple',
  Weekly: 'geekblue',
  Image: 'magenta',
  Other: 'default',
}

const readStoredNumber = (key: string, fallback: number) => {
  if (typeof window === 'undefined') return fallback
  const parsed = Number(window.localStorage.getItem(key))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

const readStoredBoolean = (key: string, fallback: boolean) => {
  if (typeof window === 'undefined') return fallback
  const stored = window.localStorage.getItem(key)
  return stored === null ? fallback : stored === 'true'
}

function renderConclusionTag(run: WorkflowStatusRun) {
  const conclusion = run.conclusion
  const color = conclusion === 'success'
    ? 'success'
    : conclusion === 'failure'
      ? 'error'
      : conclusion === 'cancelled'
        ? 'default'
        : run.status !== 'completed'
          ? 'processing'
          : 'default'
  return <Tag color={color}>{conclusion || '--'}</Tag>
}

function renderStatusTag(run: WorkflowStatusRun) {
  const color = run.status === 'in_progress'
    ? 'processing'
    : run.status === 'queued' || run.status === 'waiting'
      ? 'warning'
      : run.conclusion === 'success'
        ? 'success'
        : run.conclusion === 'failure'
          ? 'error'
          : 'default'
  return <Tag color={color}>{run.status || '--'}</Tag>
}

function renderCases(run: WorkflowStatusRun) {
  const cases = run.cases
  if (!cases) return <Text type="secondary">--</Text>
  return (
    <Tooltip
      title={`总用例 ${cases.total}，成功 ${cases.success}，失败 ${cases.failure}，进行中 ${cases.in_progress}，跳过 ${cases.skipped}`}
    >
      <Space size={2} style={{ fontVariantNumeric: 'tabular-nums' }}>
        <span>{cases.total}</span>
        <span style={{ color: '#00a76f' }}>/✓{cases.success}</span>
        {cases.failure > 0 && <span style={{ color: '#ff4d4f' }}>/✗{cases.failure}</span>}
        {cases.in_progress > 0 && <span style={{ color: '#fa8c16' }}>/↻{cases.in_progress}</span>}
        {cases.skipped > 0 && <span style={{ color: '#8c8c8c' }}>/⊘{cases.skipped}</span>}
      </Space>
    </Tooltip>
  )
}

export default function WorkflowStatusPanel() {
  const queryClient = useQueryClient()
  const [dateRange, setDateRange] = useState<[Dayjs | null, Dayjs | null]>([null, null])
  const [categories, setCategories] = useState<WorkflowStatusCategory[]>(DEFAULT_CATEGORIES)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [autoRefresh, setAutoRefresh] = useState(() => readStoredBoolean(AUTO_REFRESH_STORAGE_KEY, false))
  const [refreshInterval, setRefreshInterval] = useState(() => (
    Math.min(6000, Math.max(5, readStoredNumber(REFRESH_INTERVAL_STORAGE_KEY, 30)))
  ))
  const [refreshingRunId, setRefreshingRunId] = useState<number | null>(null)
  const [rerunningRunId, setRerunningRunId] = useState<number | null>(null)
  const [selectedRunIds, setSelectedRunIds] = useState<number[]>([])
  const [modal, modalHolder] = Modal.useModal()
  const actionsPermissionQuery = useQuery({
    queryKey: ['workflow-actions', 'permission'],
    queryFn: getMyActionsPermission,
  })
  const canOperateActions = actionsPermissionQuery.data === true
  const watchConfigQuery = useQuery({
    queryKey: WORKFLOW_WATCH_CONFIG_QUERY_KEY,
    queryFn: fetchWorkflowWatchConfig,
  })
  const watchConfig = watchConfigQuery.data

  const queryParams = useMemo(() => ({
    start_time: dateRange[0] ? dateRange[0].startOf('day').toISOString() : undefined,
    end_time: dateRange[1] ? dateRange[1].endOf('day').toISOString() : undefined,
    categories: categories.length > 0 ? categories.join(',') : undefined,
    page,
    page_size: pageSize,
  }), [categories, dateRange, page, pageSize])

  const runsQuery = useWorkflowStatusRuns(queryParams)
  const refreshMutation = useRefreshWorkflowRun()
  const rerunMutation = useRerunWorkflowFailedJobs()
  const deleteMutation = useDeleteWorkflowStatusRuns()

  useEffect(() => {
    window.localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, String(autoRefresh))
  }, [autoRefresh])

  useEffect(() => {
    window.localStorage.setItem(REFRESH_INTERVAL_STORAGE_KEY, String(refreshInterval))
  }, [refreshInterval])

  const refetchRuns = runsQuery.refetch
  const autoUpdatingRef = useRef(false)
  useEffect(() => {
    if (!autoRefresh) return undefined
    let active = true
    const runAutoCycle = async () => {
      if (autoUpdatingRef.current) return
      autoUpdatingRef.current = true
      try {
        const res = await refreshActiveWorkflowRuns()
        if (active && res && res.updated > 0) {
          void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
          void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
        }
      } catch {
        // Ignore transient GitHub update failures and still refresh DB view
      } finally {
        autoUpdatingRef.current = false
      }
      if (active) {
        void refetchRuns()
      }
    }
    const timer = window.setInterval(() => {
      void runAutoCycle()
    }, refreshInterval * 1000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [autoRefresh, queryClient, refreshInterval, refetchRuns])

  const visibleRuns = runsQuery.data?.items || []
  const totalRuns = runsQuery.data?.total ?? 0

  const handleRefreshRun = async (run: WorkflowStatusRun) => {
    if (run.status === 'completed' && run.conclusion === 'success') {
      return
    }
    if (run.category === 'Image') {
      await runsQuery.refetch()
      return
    }
    setRefreshingRunId(run.run_id)
    try {
      await refreshMutation.mutateAsync(run.run_id)
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      message.success(`Run ${run.run_id} 已更新`)
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: string } } }).response?.data?.detail
      message.error(detail || `Run ${run.run_id} 更新失败`)
    } finally {
      setRefreshingRunId(null)
    }
  }

  const handleRerunFailedJobs = async (run: WorkflowStatusRun) => {
    setRerunningRunId(run.run_id)
    try {
      const res = await rerunMutation.mutateAsync(run.run_id)
      message.success(
        <Space size={8}>
          <span>{res.message || `已提交 Run #${run.run_id} 的失败用例重跑`}</span>
          <Link to="/workflow-actions/logs">查看操作日志</Link>
        </Space>,
      )
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: string } } }).response?.data?.detail
      void queryClient.invalidateQueries({ queryKey: ['workflow-action-logs'] })
      message.error(detail || `Run #${run.run_id} 失败用例重跑提交失败`)
    } finally {
      setRerunningRunId(null)
    }
  }

  const handleDeleteRuns = async (runIds: number[]) => {
    if (runIds.length === 0) return
    try {
      const res = await deleteMutation.mutateAsync(runIds)
      const deletedSet = new Set(runIds)
      setSelectedRunIds((prev) => prev.filter((id) => !deletedSet.has(id)))
      message.success(`已删除 ${res.deleted_runs} 条记录`)
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: string } } }).response?.data?.detail
      message.error(detail || '删除失败')
    }
  }

  const confirmBatchDelete = () => {
    if (selectedRunIds.length === 0) return
    modal.confirm({
      title: `确定删除选中的 ${selectedRunIds.length} 条 Workflow 记录？`,
      content: '关联的 Job 与失败追踪记录将同步清理。',
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => handleDeleteRuns(selectedRunIds),
    })
  }

  const handleToday = () => {
    const start = dayjs().startOf('day')
    const end = dayjs().endOf('day')
    const unchanged = page === 1
      && dateRange[0]?.isSame(start, 'day')
      && dateRange[1]?.isSame(end, 'day')
    setPage(1)
    setDateRange([start, end])
    if (unchanged) {
      void refetchRuns()
    }
  }

  const handleAllDates = () => {
    const unchanged = page === 1 && !dateRange[0] && !dateRange[1]
    setPage(1)
    setDateRange([null, null])
    if (unchanged) {
      void refetchRuns()
    }
  }

  const columns = [
    {
      title: 'Run #',
      dataIndex: 'run_id',
      key: 'run_id',
      width: 130,
      render: (runId: number, run: WorkflowStatusRun) => (
        run.html_url
          ? <a href={run.html_url} target="_blank" rel="noopener noreferrer">{runId}</a>
          : runId
      ),
    },
    {
      title: 'Workflow',
      dataIndex: 'display_name',
      key: 'display_name',
      width: 300,
      ellipsis: true,
      render: (name: string, run: WorkflowStatusRun) => (
        <Tooltip title={name}>
          <span>{name || run.workflow_name}</span>
        </Tooltip>
      ),
    },
    {
      title: '分类',
      dataIndex: 'category',
      key: 'category',
      width: 110,
      render: (category: WorkflowStatusCategory) => (
        <Tag color={CATEGORY_COLORS[category] || 'default'}>{category}</Tag>
      ),
    },
    {
      title: 'PR #',
      dataIndex: 'pr_number',
      key: 'pr_number',
      width: 90,
      render: (prNumber: number | null, run: WorkflowStatusRun) => (
        prNumber
          ? <a href={run.pr_url || '#'} target="_blank" rel="noopener noreferrer">#{prNumber}</a>
          : '--'
      ),
    },
    {
      title: 'Cases (T/S/F/R)',
      dataIndex: 'cases',
      key: 'cases',
      width: 190,
      render: (_: unknown, run: WorkflowStatusRun) => renderCases(run),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (_: string, run: WorkflowStatusRun) => renderStatusTag(run),
    },
    {
      title: 'Conclusion',
      dataIndex: 'conclusion',
      key: 'conclusion',
      width: 120,
      render: (_: string | null, run: WorkflowStatusRun) => renderConclusionTag(run),
    },
    {
      title: 'Created',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 180,
      render: (createdAt: string | null) => createdAt ? formatTimezone(createdAt, 'YYYY-MM-DD HH:mm:ss') : '--',
    },
    {
      title: '操作',
      key: 'action',
      width: 230,
      render: (_: unknown, run: WorkflowStatusRun) => {
        const isSucceeded = run.status === 'completed' && run.conclusion === 'success'
        const isImageRun = run.category === 'Image'
        const hasFailures = (run.cases?.failure ?? 0) > 0
          || run.conclusion === 'failure'
          || run.conclusion === 'timed_out'
          || run.conclusion === 'cancelled'
        const canRerun = !isImageRun && canOperateActions && run.status === 'completed' && hasFailures
        const rerunDisabledReason = isImageRun
          ? '镜像构建不支持重跑'
          : !canOperateActions
            ? '需要 Actions 模块操作权限'
            : run.status !== 'completed'
              ? '运行中，暂不可重跑'
              : !hasFailures
                ? '无失败用例'
                : ''
        return (
          <Space size={4}>
            <Button
              size="small"
              disabled={isSucceeded}
              loading={refreshingRunId === run.run_id}
              onClick={() => void handleRefreshRun(run)}
            >
              Update
            </Button>
            {canRerun ? (
              <Popconfirm
                title={`确认重跑 Run #${run.run_id} 的失败用例？`}
                description="将联动 Actions 提交重跑，并在操作日志留痕。"
                okText="确认重跑"
                cancelText="取消"
                onConfirm={() => void handleRerunFailedJobs(run)}
              >
                <Button
                  size="small"
                  icon={<RedoOutlined />}
                  loading={rerunningRunId === run.run_id}
                >
                  重跑失败
                </Button>
              </Popconfirm>
            ) : (
              <Tooltip title={rerunDisabledReason}>
                <span>
                  <Button
                    size="small"
                    icon={<RedoOutlined />}
                    disabled
                  >
                    重跑失败
                  </Button>
                </span>
              </Tooltip>
            )}
            <Popconfirm
              title={`确定删除 Run #${run.run_id}？`}
              okText="删除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => void handleDeleteRuns([run.run_id])}
            >
              <Button size="small" danger type="text" icon={<DeleteOutlined />} />
            </Popconfirm>
          </Space>
        )
      },
    },
  ]

  return (
    <div className="ci-board-section">
      {modalHolder}

      <Card className="ci-filter-card" bordered={false}>
        <CIDateRefreshBar
          startDate={dateRange[0]}
          endDate={dateRange[1]}
          onRangeChange={(nextStart, nextEnd) => {
            const unchanged = page === 1
              && Boolean(nextStart) === Boolean(dateRange[0])
              && Boolean(nextEnd) === Boolean(dateRange[1])
              && (!nextStart || dateRange[0]?.isSame(nextStart, 'day'))
              && (!nextEnd || dateRange[1]?.isSame(nextEnd, 'day'))
            setPage(1)
            setDateRange([nextStart, nextEnd])
            if (unchanged) {
              void refetchRuns()
            }
          }}
          onToday={handleToday}
          onAll={handleAllDates}
          showRefreshButton={false}
          autoRefresh={autoRefresh}
          onAutoRefreshChange={setAutoRefresh}
          refreshInterval={refreshInterval}
          onRefreshIntervalChange={setRefreshInterval}
          allowClear
        />
        <div className="ci-filter-divider" />
        <div className="ci-filter-row">
          <div className="ci-filter-group">
            <span className="ci-filter-label">分类筛选</span>
            {CATEGORY_OPTIONS.map((category) => (
              <Checkbox
                key={category}
                checked={categories.includes(category)}
                onChange={(event) => {
                  setPage(1)
                  setCategories((previous) => (
                    event.target.checked
                      ? [...previous, category]
                      : previous.filter((item) => item !== category)
                  ))
                }}
              >
                {category}
              </Checkbox>
            ))}
            <Button
              size="small"
              onClick={() => {
                setPage(1)
                setCategories([])
              }}
              disabled={categories.length === 0}
            >
              清空
            </Button>
          </div>
        </div>
      </Card>

      <Card bordered={false}>
        <div style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Space size={8}>
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              disabled={selectedRunIds.length === 0 || deleteMutation.isPending}
              loading={deleteMutation.isPending}
              onClick={confirmBatchDelete}
            >
              {selectedRunIds.length > 0 ? `删除 (${selectedRunIds.length})` : '删除'}
            </Button>
          </Space>
          <Space size={8}>
            {watchConfig?.filterEnabled && watchConfig.rules.some(r => r.enabled) && (
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                已启用规则过滤（{watchConfig.rules.filter(r => r.enabled).length} 条）
              </Tag>
            )}
            <Link to="/ci/config">
              <Button size="small" icon={<SettingOutlined />}>关注配置</Button>
            </Link>
          </Space>
        </div>
        <RefreshLayout
          refresh={() => refetchRuns()}
          refreshing={runsQuery.isFetching}
          table={(
            <Table
              size="middle"
              columns={columns}
              dataSource={visibleRuns}
              rowKey="run_id"
              rowSelection={{
                selectedRowKeys: selectedRunIds,
                preserveSelectedRowKeys: true,
                onChange: (keys) => setSelectedRunIds(keys.map(Number)),
              }}
              loading={runsQuery.isFetching}
              pagination={{
                current: page,
                pageSize,
                total: totalRuns,
                showSizeChanger: true,
                pageSizeOptions: ['10', '20', '50', '100'],
                showTotal: (total) => (
                  <span className="daily-table-pagination-total">
                    <RefreshButton disabled={runsQuery.isFetching} />
                    <span>共 {total} 条</span>
                  </span>
                ),
                onChange: (nextPage, nextPageSize) => {
                  setPage(nextPageSize === pageSize ? nextPage : 1)
                  setPageSize(nextPageSize)
                },
              }}
              scroll={{ x: 1040 }}
            />
          )}
        />
      </Card>
    </div>
  )
}
