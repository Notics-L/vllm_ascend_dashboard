import { usePermissions } from '../../hooks/usePermissions'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Table, Tag, Button, Space, Select,
  App, Progress, Modal, Descriptions, Empty, Typography, Alert, Tooltip,
} from 'antd'
import {
  ReloadOutlined, CheckCircleOutlined, CloseCircleOutlined,
  ClockCircleOutlined, EyeOutlined, StopOutlined, FlagOutlined,
  FolderOpenOutlined, FileExcelOutlined, FilePdfOutlined,
} from '@ant-design/icons'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import { formatTimezone, fromTimezoneNow } from '@/utils/timezone'
import {
  getSyncTasks, getSyncTask, getSyncSummary, retrySync as retrySyncApi,
  cancelSync, exportSyncExcel, exportSyncPdf, archiveSyncTask,
  fmtDuration, type SyncTask, type SyncSummary,
} from '../../services/releaseManagement'
import { useChartPalette } from '../../utils/chartPalette'

dayjs.extend(relativeTime)

const { Text } = Typography
const { Option } = Select

/* ── Minimal stat-card helper ── */
function StatBlock({ label, value, color, icon }: { label: string; value: string | number; color: string; icon: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ fontSize: 18, color: 'var(--text-tertiary)' }}>{icon}</span>
      <div>
        <div style={{ fontSize: 22, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
        <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{label}</div>
      </div>
    </div>
  )
}

export default function SyncHistoryTab() {
  const { message } = App.useApp()
  const can = usePermissions()
  const canSync = can('release.sync')
  const canExport = can('release.export')
  const chartPalette = useChartPalette()
  const [retryingId, setRetryingId] = useState<number | null>(null)
  const [tasks, setTasks] = useState<SyncTask[]>([])
  const [recentHeartbeat, setRecentHeartbeat] = useState<SyncTask[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [pagination, setPagination] = useState({ current: 1, pageSize: 20 })
  const [filterStatus, setFilterStatus] = useState<string | null>(null)
  const [filterWorkflow, setFilterWorkflow] = useState<number | null>(null)
  const [workflowOptions, setWorkflowOptions] = useState<{id: number, name: string}[]>([])
  const [detailTask, setDetailTask] = useState<SyncTask | null>(null)
  const [summary, setSummary] = useState<SyncSummary | null>(null)
  const [, setArchivingTask] = useState<number | null>(null)
  const [errorDetailOpen, setErrorDetailOpen] = useState(false)
  const [errorTask, setErrorTask] = useState<SyncTask | null>(null)
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current)
    }
  }, [])

  const loadTasks = useCallback(async () => {
    setLoading(true)
    try {
      const offset = (pagination.current - 1) * pagination.pageSize
      const result = await getSyncTasks(filterWorkflow, filterStatus, pagination.pageSize, offset)
      setTasks(result.tasks)
      setTotal(result.total)
      if (filterStatus == null && pagination.current === 1 && pagination.pageSize >= 20) {
        setRecentHeartbeat(result.tasks.slice(0, 20))
      }

      const allWfs = result.tasks
        .filter(t => t.workflow_id != null && t.workflow_name)
        .map(t => ({ id: t.workflow_id!, name: t.workflow_name! }))
      if (allWfs.length > 0) {
        setWorkflowOptions((prev) => {
          const map = new Map(prev.map(o => [o.id, o]))
          for (const w of allWfs) {
            if (!map.has(w.id)) map.set(w.id, w)
          }
          return Array.from(map.values())
        })
      }
    } catch {
      message.error('加载同步任务失败')
    } finally {
      setLoading(false)
    }
  }, [pagination, filterWorkflow, filterStatus, message])

  const loadHeartbeat = useCallback(async () => {
    if (filterStatus == null && pagination.current === 1 && pagination.pageSize >= 20) return
    try {
      const result = await getSyncTasks(filterWorkflow, null, 20, 0)
      setRecentHeartbeat(result.tasks.slice(0, 20))
    } catch { /* ignore */ }
  }, [filterWorkflow, filterStatus, pagination])

  const loadSummary = useCallback(async () => {
    try {
      const data = await getSyncSummary()
      setSummary(data)
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    loadTasks()
    loadHeartbeat()
    loadSummary()
  }, [loadTasks, loadHeartbeat, loadSummary])

  const runningId = tasks.find((task) => task.status === 'running' || task.status === 'pending')?.id

  // Auto-poll running tasks
  useEffect(() => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current)

    if (runningId == null) return

    pollTimerRef.current = setInterval(async () => {
      try {
        const task = await getSyncTask(runningId)
        setTasks((prev) => prev.map((t) => t.id === runningId ? task : t))
        setRecentHeartbeat((prev) => prev.map((t) => t.id === runningId ? task : t))

        // Update active sync task in parent via event
        const evt = new CustomEvent('release-sync-task-update', { detail: task })
        window.dispatchEvent(evt)

        if (['completed', 'failed', 'cancelled'].includes(task.status)) {
          if (pollTimerRef.current) clearInterval(pollTimerRef.current)
          pollTimerRef.current = null
          loadTasks()
          loadHeartbeat()
          loadSummary()
        }
      } catch {
        if (pollTimerRef.current) clearInterval(pollTimerRef.current)
        pollTimerRef.current = null
      }
    }, 3000)

    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current)
    }
  }, [runningId, loadTasks, loadHeartbeat, loadSummary])

  const handleRetry = async (task: SyncTask) => {
    if (retryingId) return
    setRetryingId(task.id)
    try {
      const result = await retrySyncApi(task.id)
      if (result.task_id) {
        message.success('重试已触发，后台执行中...')
        loadTasks()
        loadSummary()
      } else {
        message.warning('重试触发失败')
      }
    } catch (err: unknown) {
      const msg = typeof err === 'object' && err && 'detail' in err ? (err as { detail: string }).detail : '重试失败'
      message.error(msg)
    } finally {
      setRetryingId(null)
    }
  }

  const handleCancel = async (task: SyncTask) => {
    try {
      await cancelSync(task.id)
      message.success('任务已终止')
      loadTasks()
    } catch (err: unknown) {
      const msg = typeof err === 'object' && err && 'detail' in err ? (err as { detail: string }).detail : '终止失败'
      message.error(msg)
    }
  }

  const handleViewBuildAnalysis = async (task: SyncTask) => {
    if (task.status !== 'completed') {
      message.warning('只有已完成的同步记录才可查看构建分析')
      return
    }
    try {
      const archive = await archiveSyncTask(task.id)
      if (archive.total_runs === 0) {
        message.warning('该工作流暂无构建数据')
        return
      }
      const evt = new CustomEvent('release-view-archive', {
        detail: {
          workflow_id: archive.workflow_id,
          workflow_name: archive.workflow_name,
          overview: archive.overview,
          runs: archive.runs,
          total_runs: archive.total_runs,
        },
      })
      window.dispatchEvent(evt)
    } catch (err: unknown) {
      const msg = typeof err === 'object' && err && 'detail' in err
        ? (err as { detail: string }).detail
        : '加载构建分析失败'
      if (typeof msg === 'string' && msg.includes('暂无构建数据')) {
        message.warning(msg)
        return
      }
      message.error(msg as string)
    }
  }

  const handleExportExcel = async (task: SyncTask) => {
    try {
      setArchivingTask(task.id)
      const blob = await exportSyncExcel(task.id)
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `release_sync_${task.id}_${dayjs().format('YYYYMMDDHHmmss')}.xlsx`
      a.click()
      window.URL.revokeObjectURL(url)
      message.success('导出成功')
    } catch {
      message.error('导出失败')
    } finally {
      setArchivingTask(null)
    }
  }

  const handleExportPdf = async (task: SyncTask) => {
    try {
      setArchivingTask(task.id)
      const blob = await exportSyncPdf(task.id)
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `release_sync_${task.id}_${dayjs().format('YYYYMMDDHHmmss')}.pdf`
      a.click()
      window.URL.revokeObjectURL(url)
      message.success('PDF 导出成功')
    } catch {
      message.error('PDF 导出失败')
    } finally {
      setArchivingTask(null)
    }
  }

  const statusConfig: Record<string, { color: string; label: string; icon: React.ReactNode }> = {
    pending: { color: 'warning', label: '等待中', icon: <ClockCircleOutlined /> },
    running: { color: 'processing', label: '执行中', icon: <ClockCircleOutlined /> },
    completed: { color: 'success', label: '成功', icon: <CheckCircleOutlined /> },
    failed: { color: 'error', label: '失败', icon: <CloseCircleOutlined /> },
    cancelled: { color: 'default', label: '已终止', icon: <StopOutlined /> },
  }

  const triggerConfig: Record<string, { color: string; label: string }> = {
    manual: { color: 'blue', label: '手动' },
    retry: { color: 'orange', label: '重试' },
    scheduled: { color: 'cyan', label: '定时' },
  }

  const heartbeatRuns = useMemo(() => [...recentHeartbeat].reverse(), [recentHeartbeat])
  const heartbeatStats = useMemo(() => {
    let completed = 0
    let failed = 0
    let active = 0
    for (const item of heartbeatRuns) {
      if (item.status === 'completed') completed += 1
      else if (item.status === 'failed') failed += 1
      else if (item.status === 'running' || item.status === 'pending') active += 1
    }
    const finished = completed + failed
    const passRate = finished > 0 ? Math.round((completed / finished) * 100) : null
    return { total: heartbeatRuns.length, completed, failed, active, passRate }
  }, [heartbeatRuns])

  // Row-level style based on status
   const getRowStyle = (_record: SyncTask) => ({})

  const columns = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 60,
      align: 'center' as const,
      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status: string) => {
        const cfg = statusConfig[status] || { color: 'default', label: status, icon: null }
        return <Tag color={cfg.color}>{cfg.icon} {cfg.label}</Tag>
      },
    },
    {
      title: 'Workflow',
      dataIndex: 'workflow_name',
      key: 'workflow_name',
      width: 200,
      ellipsis: true,
      render: (v: string) => v || '-',
    },
    {
      title: '来源',
      dataIndex: 'trigger_source',
      key: 'trigger_source',
      width: 80,
      render: (v: string) => {
        const cfg = triggerConfig[v ?? ''] || { color: 'default', label: v ?? '其他' }
        return <Tag color={cfg.color} style={{ margin: 0 }}>{cfg.label}</Tag>
      },
    },
    {
      title: '范围(天)',
      dataIndex: 'days_back',
      key: 'days_back',
      width: 80,
      align: 'right' as const,
      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v || '-'}</span>,
    },
    {
      title: '进度 / 结果',
      key: 'progress',
      width: 200,
      render: (_: unknown, r: SyncTask) => {
        const isLive = r.status === 'running' || r.status === 'pending'
        if (isLive) {
          return (
            <div>
              <Progress
                percent={r.progress || 0}
                size="small"
                status="active"
                strokeColor={chartPalette.brand}
              />
              {r.progress_message && (
                <div
                  title={r.progress_message}
                  style={{ fontSize: 11, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {r.progress_message}
                </div>
              )}
            </div>
          )
        }
        const countText = r.total_items > 0
          ? `${r.processed_items}/${r.total_items} 条`
          : r.collected_items != null
            ? `${r.collected_items} 条`
            : '—'
        const durationText = r.duration_seconds > 0 ? fmtDuration(r.duration_seconds) : '—'
        const toneColor = r.status === 'completed'
          ? 'var(--success-ink, var(--status-success))'
          : r.status === 'failed'
            ? 'var(--danger-ink, var(--status-danger))'
            : 'var(--text-tertiary)'
        const detailHint = r.status === 'failed'
          ? (r.error_message || r.progress_message)
          : r.progress_message
        return (
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              <span style={{ fontWeight: 600, color: toneColor }}>{countText}</span>
              <span style={{ color: 'var(--text-tertiary)' }}>·</span>
              <span style={{ color: 'var(--text-secondary)' }}>{durationText}</span>
            </div>
            {detailHint && (
              <div
                title={detailHint}
                style={{ fontSize: 11, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {detailHint}
              </div>
            )}
          </div>
        )
      },
    },
    {
      title: '采集数',
      dataIndex: 'collected_items',
      key: 'collected_items',
      width: 80,
      align: 'right' as const,
      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v != null ? v : '-'}</span>,
    },
    {
      title: '耗时',
      key: 'duration',
      width: 80,
      align: 'right' as const,
      render: (_: unknown, r: SyncTask) => (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
          {r.duration_seconds > 0 ? fmtDuration(r.duration_seconds) : '-'}
        </span>
      ),
    },
    {
      title: '时间',
      key: 'created_at',
      width: 150,
      render: (_: unknown, r: SyncTask) =>
        formatTimezone(r.created_at, 'YYYY-MM-DD HH:mm'),
    },
    {
      title: '操作',
      key: 'action',
      width: 200,
      fixed: 'right' as const,
      render: (_: unknown, r: SyncTask) => {
        const isActive = r.status === 'running' || r.status === 'pending'
        const isCompleted = r.status === 'completed'
        const isFailed = r.status === 'failed'

        return (
          <Space size="small">
            {canSync && isActive && (
              <Tooltip title="终止任务">
                <Tag color="red" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }}
                  onClick={() => handleCancel(r)}>
                  <StopOutlined /> 终止
                </Tag>
              </Tooltip>
            )}
            {isFailed && (
              <Tooltip title="查看失败详情">
                <Tag color="blue" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }}
                  onClick={() => { setErrorTask(r); setErrorDetailOpen(true); }}>
                  <EyeOutlined /> 错误
                </Tag>
              </Tooltip>
            )}
            {canSync && isFailed && (
              <Tooltip title="重新同步">
                <Tag color="orange" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }}
                  onClick={() => handleRetry(r)}>
                  <ReloadOutlined /> 重试
                </Tag>
              </Tooltip>
            )}
            {isCompleted && (
              <Tooltip title="查看构建分析">
                <Tag color="cyan" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }}
                  onClick={() => handleViewBuildAnalysis(r)}>
                  <FolderOpenOutlined /> 分析
                </Tag>
              </Tooltip>
            )}
            {canExport && isCompleted && (
              <Tooltip title="导出 Excel">
                <Tag color="green" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }}
                  onClick={() => handleExportExcel(r)}>
                  <FileExcelOutlined />
                </Tag>
              </Tooltip>
            )}
            {canExport && isCompleted && (
              <Tooltip title="导出 PDF">
                <Tag color="red" style={{ cursor: 'pointer', margin: 0, lineHeight: '22px' }}
                  onClick={() => handleExportPdf(r)}>
                  <FilePdfOutlined />
                </Tag>
              </Tooltip>
            )}
          </Space>
        )
      },
    },
  ]

  return (
    <div>
      {/* 精致聚合统计条 — 扁平 hairline 分隔 */}
      {summary && (
        <div className="release-sync-summary" role="region" aria-label="同步记录统计">
          <StatBlock label="总同步" value={summary.total_syncs} color="var(--text-primary)" icon={<FlagOutlined />} />
          <StatBlock label="成功" value={summary.completed_count} color="var(--text-primary)" icon={<CheckCircleOutlined />} />
          <StatBlock label="失败" value={summary.failed_count} color={summary.failed_count > 0 ? 'var(--danger-fill, var(--status-danger))' : 'var(--text-tertiary)'} icon={<CloseCircleOutlined />} />
          <StatBlock label="运行中" value={summary.running_count} color={summary.running_count > 0 ? 'var(--warning-fill, var(--status-warning))' : 'var(--text-tertiary)'} icon={<ClockCircleOutlined />} />
          <StatBlock label="采集记录" value={summary.total_collected} color="var(--text-primary)" icon={<CheckCircleOutlined />} />
          <StatBlock
            label="上次同步"
            value={summary.last_sync_at ? fromTimezoneNow(summary.last_sync_at) : '-'}
            color={summary.last_sync_status === 'completed' ? 'var(--success-ink, var(--status-success))' : 'var(--text-tertiary)'}
            icon={<ClockCircleOutlined />}
          />
        </div>
      )}

      {/* 筛选栏 */}
      <div style={{ marginBottom: 14, display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Space wrap size={12}>
          <Select
            placeholder="选择 Workflow"
            allowClear
            showSearch
            style={{ width: 220 }}
            value={filterWorkflow}
            onChange={(v) => { setFilterWorkflow(v); setPagination(p => ({ ...p, current: 1 })) }}
            options={workflowOptions.map(w => ({ label: w.name, value: w.id }))}
            filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
          />
          <Select
            allowClear
            placeholder="状态过滤"
            style={{ width: 140 }}
            value={filterStatus}
            onChange={(v) => { setFilterStatus(v); setPagination(p => ({ ...p, current: 1 })) }}
          >
            <Option value="pending">等待中</Option>
            <Option value="running">执行中</Option>
            <Option value="completed">成功</Option>
            <Option value="failed">失败</Option>
            <Option value="cancelled">已终止</Option>
          </Select>
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>共 {total} 条记录</Text>
        </Space>
        <Button onClick={() => { loadTasks(); loadHeartbeat(); loadSummary() }} icon={<ReloadOutlined />} loading={loading}>
          刷新
        </Button>
      </div>

      {/* 近 20 次同步心跳状态条 */}
      {heartbeatRuns.length > 0 && (
        <div
          role="region"
          aria-label="近 20 次同步健康心跳"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px 16px',
            padding: '10px 0 12px',
            marginBottom: 12,
            borderTop: '1px solid var(--hairline, var(--border-subtle))',
            borderBottom: '1px solid var(--hairline, var(--border-subtle))',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Text strong style={{ fontSize: 12 }}>近 {heartbeatStats.total} 次同步心跳</Text>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
              成功 <strong style={{ color: 'var(--success-ink, var(--status-success))' }}>{heartbeatStats.completed}</strong>
              {heartbeatStats.failed > 0 && (
                <> · 失败 <strong style={{ color: 'var(--danger-ink, var(--status-danger))' }}>{heartbeatStats.failed}</strong></>
              )}
              {heartbeatStats.active > 0 && (
                <> · 执行中 <strong style={{ color: 'var(--info-ink, var(--brand-700))' }}>{heartbeatStats.active}</strong></>
              )}
              {heartbeatStats.passRate != null && (
                <> · 通过率 <strong style={{ color: heartbeatStats.passRate >= 80 ? 'var(--success-ink)' : heartbeatStats.passRate >= 60 ? 'var(--warning-ink)' : 'var(--danger-ink)' }}>{heartbeatStats.passRate}%</strong></>
              )}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 280px', maxWidth: 520, justifyContent: 'flex-end' }}>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>旧</span>
            <div
              role="group"
              aria-label="同步运行状态序列（从旧到新）"
              style={{ display: 'flex', alignItems: 'flex-end', gap: 3, flex: 1, maxWidth: 440, height: 24 }}
            >
              {heartbeatRuns.map((run) => {
                const cfg = statusConfig[run.status] || { color: 'default', label: run.status, icon: null }
                const isFailed = run.status === 'failed'
                const isLive = run.status === 'running' || run.status === 'pending'
                const fill = run.status === 'completed'
                  ? 'var(--success-fill, var(--status-success))'
                  : isFailed
                    ? 'var(--danger-fill, var(--status-danger))'
                    : isLive
                      ? 'var(--info-fill, var(--brand-600))'
                      : 'var(--neutral-fill, var(--text-tertiary))'
                const tipTitle = (
                  <div style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                    <div><strong>#{run.id}</strong> · {run.workflow_name || `Workflow #${run.workflow_id}`}</div>
                    <div>状态：{cfg.label} · 采集 {run.collected_items ?? 0} 条 · {run.duration_seconds > 0 ? fmtDuration(run.duration_seconds) : '—'}</div>
                    <div>{formatTimezone(run.created_at, 'YYYY-MM-DD HH:mm')}</div>
                  </div>
                )
                return (
                  <Tooltip key={run.id} title={tipTitle}>
                    <button
                      type="button"
                      onClick={() => {
                        if (isFailed) {
                          setErrorTask(run)
                          setErrorDetailOpen(true)
                        } else {
                          setDetailTask(run)
                        }
                      }}
                      aria-label={`同步 #${run.id} ${cfg.label}，采集 ${run.collected_items ?? 0} 条`}
                      style={{
                        flex: '1 1 0',
                        minWidth: 8,
                        maxWidth: 22,
                        height: isFailed ? 24 : isLive ? 16 : 20,
                        padding: 0,
                        border: isFailed ? '1px solid var(--danger-ink, var(--status-danger))' : '0',
                        borderRadius: 3,
                        background: fill,
                        cursor: 'pointer',
                        opacity: 0.92,
                        transition: 'opacity 120ms ease',
                      }}
                    />
                  </Tooltip>
                )
              })}
            </div>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>新</span>
          </div>
        </div>
      )}

      {total === 0 && !loading && (
        <Empty
          description="暂无同步记录，请先执行数据同步以采集构建数据"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          style={{ padding: '48px 0' }}
        />
      )}

      {total > 0 && (
        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="同步记录表">
          <Table
            columns={columns}
            dataSource={tasks}
            loading={loading}
            rowKey="id"
            onRow={(record) => ({ style: getRowStyle(record) })}
            pagination={{
              ...pagination,
              total,
              showSizeChanger: true,
              showTotal: () => `共 ${total} 条`,
              onChange: (page, size) => setPagination({ current: page, pageSize: size }),
            }}
            size="small"
            scroll={{ x: 1300 }}
          />
        </div>
      )}

      {/* 详情弹窗 */}
      <Modal
        title="同步记录详情"
        open={!!detailTask}
        onCancel={() => setDetailTask(null)}
        footer={[<Button key="close" onClick={() => setDetailTask(null)}>关闭</Button>]}
        width={700}
      >
        {detailTask && (
          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label="状态">
              {(() => {
                const cfg = statusConfig[detailTask.status] || { color: 'default', label: detailTask.status, icon: null }
                return <Tag color={cfg.color}>{cfg.icon} {cfg.label}</Tag>
              })()}
            </Descriptions.Item>
            <Descriptions.Item label="来源">
              {(() => {
                const cfg = triggerConfig[detailTask.trigger_source ?? ''] || { color: 'default', label: detailTask.trigger_source ?? '其他' }
                return <Tag color={cfg.color}>{cfg.label}</Tag>
              })()}
            </Descriptions.Item>
            <Descriptions.Item label="Workflow">
              {detailTask.workflow_name || `#${detailTask.workflow_id}`}
            </Descriptions.Item>
            <Descriptions.Item label="天数">
              {detailTask.days_back}
            </Descriptions.Item>
            <Descriptions.Item label="采集数">
              {detailTask.collected_items ?? 0}
            </Descriptions.Item>
            <Descriptions.Item label="耗时">
              {detailTask.duration_seconds > 0 ? fmtDuration(detailTask.duration_seconds) : '—'}
            </Descriptions.Item>
            <Descriptions.Item label="创建时间" span={2}>
              {formatTimezone(detailTask.created_at)}
            </Descriptions.Item>
            <Descriptions.Item label="开始时间" span={2}>
              {formatTimezone(detailTask.started_at)}
            </Descriptions.Item>
            <Descriptions.Item label="完成时间" span={2}>
              {formatTimezone(detailTask.completed_at)}
            </Descriptions.Item>
            <Descriptions.Item label="进度消息" span={2}>
              {detailTask.progress_message || '—'}
            </Descriptions.Item>
            {detailTask.error_message && (
              <Descriptions.Item label="错误信息" span={2}>
                <Text type="danger" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {detailTask.error_message}
                </Text>
              </Descriptions.Item>
            )}
          </Descriptions>
        )}
      </Modal>

      {/* Error Detail Modal */}
      <Modal
        title={
          <Space>
            <CloseCircleOutlined style={{ color: 'var(--status-danger)' }} />
            <span>同步失败详情</span>
          </Space>
        }
        open={errorDetailOpen}
        onCancel={() => setErrorDetailOpen(false)}
        footer={[
          <Button key="close" onClick={() => setErrorDetailOpen(false)}>
            关闭
          </Button>,
          <Button disabled={!canSync} key="retry" type="primary" danger icon={<ReloadOutlined />} onClick={() => {
            if (errorTask) {
              setErrorDetailOpen(false)
              handleRetry(errorTask)
            }
          }}>
            重新同步
          </Button>,
        ]}
        width={640}
      >
        {errorTask && (
          <>
            <Descriptions column={2} bordered size="small" style={{ marginBottom: 16 }}>
              <Descriptions.Item label="工作流">
                {errorTask.workflow_name || `#${errorTask.workflow_id}`}
              </Descriptions.Item>
              <Descriptions.Item label="任务ID">#{errorTask.id}</Descriptions.Item>
              <Descriptions.Item label="状态">
                <Tag color="error">{errorTask.status}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="进度">
                {errorTask.processed_items}/{errorTask.total_items}
              </Descriptions.Item>
              <Descriptions.Item label="创建时间">
                {formatTimezone(errorTask.created_at)}
              </Descriptions.Item>
              <Descriptions.Item label="完成时间">
                {formatTimezone(errorTask.completed_at)}
              </Descriptions.Item>
            </Descriptions>
            <Alert
              message="错误详情"
              description={
                <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: 0, fontSize: 13 }}>
                  {errorTask.error_message || errorTask.progress_message || '未知错误'}
                </pre>
              }
              type="error"
              showIcon
            />
          </>
        )}
      </Modal>
    </div>
  )
}
