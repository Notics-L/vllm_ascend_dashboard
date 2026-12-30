import { usePermissions } from '../hooks/usePermissions'
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import dayjs from 'dayjs'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Collapse,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Pagination,
  Popconfirm,
  Row,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  TimePicker,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd'
import {
  AppstoreOutlined,
  BellOutlined,
  BulbOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  DeleteOutlined,
  EditOutlined,
  FireFilled,
  HistoryOutlined,
  InfoCircleOutlined,
  LinkOutlined,
  MailOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SyncOutlined,
  WarningFilled,
} from '@ant-design/icons'

import {
  ackAlert,
  createTarget,
  deleteTarget,
  getLineage,
  getRunPublication,
  getOverview,
  getGithubStatus,
  getTargetRuns,
  getRunAttempts,
  getAlertDetail,
  getRunAnalysis,
  listAlerts,
  listCandidates,
  listTargets,
  previewTestEmail,
  renotifyAlert,
  refreshTargetRuns,
  resolveAlert,
  runCheck,
  sendTestEmail,
  startRunAnalysis,
  updateTarget,
  type LineageGroup,
  type MonitorAlert,
  type AlertDetail,
  type MonitorTarget,
  type RunAnalysis,
  type RunAttempt,
  type TargetPayload,
  type TargetRun,
} from '../services/imageBuildMonitor'
import { ImageReferences } from '../components/ImageBuildArchivePanel'
import MarkdownRenderer from '../components/MarkdownRenderer'
import { GeometricStatusGlyph, type GeometricStatus } from '../components/charts/primitives'

const { Text } = Typography

const ALERT_TYPE_ZH: Record<string, string> = {
  failure: '执行失败',
  missing: '定时未触发',
  stuck: '执行卡住',
}
const ALERT_TYPE_COLOR: Record<string, string> = {
  failure: 'error',
  missing: 'volcano',
  stuck: 'warning',
}
const STATUS_ZH: Record<string, string> = {
  unresolved: '未恢复',
  open: '未处理',
  acknowledged: '已确认',
  resolved: '已恢复',
}
const STATUS_COLOR: Record<string, string> = {
  unresolved: 'warning',
  open: 'error',
  acknowledged: 'gold',
  resolved: 'success',
}
const SEVERITY_META: Record<
  string,
  { icon: ReactNode; color: string; label: string; desc: string }
> = {
  critical: {
    icon: <FireFilled />,
    color: 'var(--status-danger)',
    label: '严重',
    desc: '执行失败或定时未触发',
  },
  warning: {
    icon: <WarningFilled />,
    color: 'var(--status-warning)',
    label: '警告',
    desc: '执行长时间未完成（卡住）',
  },
}

const RUN_STATUS_COLOR: Record<string, string> = {
  success: 'success',
  failure: 'error',
  cancelled: 'default',
  timed_out: 'volcano',
  startup_failure: 'volcano',
  in_progress: 'processing',
  queued: 'blue',
  waiting: 'blue',
  requested: 'blue',
  pending: 'blue',
  skipped: 'default',
  neutral: 'default',
  action_required: 'warning',
}

const RUN_STATUS_ZH: Record<string, string> = {  success: '成功',
  failure: '失败',
  cancelled: '已取消',
  timed_out: '超时',
  startup_failure: '启动失败',
  in_progress: '运行中',
  queued: '排队中',
  waiting: '等待中',
  requested: '请求中',
  pending: '待处理',
  completed: '已完成',
  skipped: '已跳过',
  neutral: '中性',
  action_required: '需处理',
}

const FAILED_RUN_STATUSES = new Set(['failure', 'timed_out', 'startup_failure'])
const ANALYSIS_CATEGORY_ZH: Record<string, string> = {
  code: '代码问题',
  dependency: '依赖/版本问题',
  workflow: 'Workflow 执行问题',
  environment: '环境问题',
  infrastructure: '基础设施问题',
  unclassified: '未能分类',
}
const ANALYSIS_CONFIDENCE_ZH: Record<string, string> = {
  high: '高置信度',
  medium: '中等置信度',
  low: '低置信度',
}

function fmtTime(value: string | null | undefined) {
  if (!value) return '-'
  return dayjs(value).format('YYYY-MM-DD HH:mm')
}

function summarizeRetryEvents(events: TargetRun['retry_events'] = []) {
  const groups = new Map<
    string,
    { triggerType: string; count: number; details: string[]; requestedBy: string | null }
  >()
  for (const event of events ?? []) {
    const existing = groups.get(event.trigger_type)
    const detail = (
      `Attempt ${event.from_attempt} → ${event.to_attempt ?? '-'} · ${event.status}`
      + (event.requested_by ? ` · ${event.requested_by}` : '')
      + (event.error ? ` · ${event.error}` : '')
    )
    if (existing) {
      existing.count += 1
      existing.details.push(detail)
      if (!existing.requestedBy && event.requested_by) {
        existing.requestedBy = event.requested_by
      }
    } else {
      groups.set(event.trigger_type, {
        triggerType: event.trigger_type,
        count: 1,
        details: [detail],
        requestedBy: event.requested_by,
      })
    }
  }
  return [...groups.values()]
}

function fmtDuration(seconds: number | null | undefined) {
  if (!seconds) return '-'
  const m = Math.floor(seconds / 60)
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h${m % 60}m`
}

const WEEKDAY_OPTIONS = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 0, label: '周日' },
]

function buildCron(values: {
  frequency: string
  minute?: number
  time?: dayjs.Dayjs
  weekdays?: number[]
  day?: number
  custom?: string
}): string {
  const minute = values.minute ?? 0
  const hour = values.time?.hour() ?? 2
  const min = values.time?.minute() ?? 0
  switch (values.frequency) {
    case 'hourly':
      return `${minute} * * * *`
    case 'weekly':
      return `${min} ${hour} * * ${(values.weekdays?.length ? values.weekdays : [1]).join(',')}`
    case 'monthly':
      return `${min} ${hour} ${values.day ?? 1} * *`
    case 'custom':
      return (values.custom || '').trim()
    case 'daily':
    default:
      return `${min} ${hour} * * *`
  }
}

function describeCron(values: {
  frequency: string
  minute?: number
  time?: dayjs.Dayjs
  weekdays?: number[]
  day?: number
  custom?: string
}): string {
  const time = values.time ? values.time.format('HH:mm') : '02:00'
  switch (values.frequency) {
    case 'hourly':
      return `每小时第 ${values.minute ?? 0} 分钟执行`
    case 'weekly':
      return `每周 ${(values.weekdays?.length ? values.weekdays : [1]).join('、')} 的 ${time} 执行`
    case 'monthly':
      return `每月 ${values.day ?? 1} 日 ${time} 执行`
    case 'custom':
      return '自定义 5 段 cron 表达式'
    case 'daily':
    default:
      return `每天 ${time} 执行`
  }
}

const DAYS_OPTIONS = [
  { value: 1, label: '近 1 天' },
  { value: 7, label: '近 7 天' },
  { value: 14, label: '近 14 天' },
  { value: 30, label: '近 30 天' },
]

const ALERT_TYPE_OPTIONS = Object.entries(ALERT_TYPE_ZH).map(([value, label]) => ({ value, label }))
const STATUS_OPTIONS = Object.entries(STATUS_ZH).map(([value, label]) => ({ value, label }))
const ALERT_PAGE_SIZE_OPTIONS = [5, 10, 20, 50].map((size) => ({ value: size, label: `${size} 条/页` }))

const IMAGE_BUILD_MONITOR_STYLE = `
  .help-tip-icon {
    color: var(--status-warning);
    font-size: 15px;
    cursor: help;
    transition: color 0.2s ease, transform 0.2s ease, filter 0.2s ease;
    filter: drop-shadow(0 1px 3px color-mix(in oklab, var(--status-warning) 35%, transparent));
  }
  .help-tip-icon:hover {
    color: var(--status-warning);
    transform: translateY(-1px) scale(1.12);
    filter: brightness(1.08) drop-shadow(0 2px 6px color-mix(in oklab, var(--status-warning) 48%, transparent));
  }
  .severity-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    line-height: 1;
    cursor: help;
    transition: transform 0.2s ease, filter 0.2s ease;
  }
  .severity-icon .anticon {
    filter: drop-shadow(0 1px 2px color-mix(in oklab, var(--text-primary) 20%, transparent));
  }
  .severity-critical {
    color: var(--status-danger);
    filter: drop-shadow(0 2px 5px color-mix(in oklab, var(--status-danger) 35%, transparent));
  }
  .severity-warning {
    color: var(--status-warning);
    filter: drop-shadow(0 2px 5px color-mix(in oklab, var(--status-warning) 34%, transparent));
  }
  .severity-unknown {
    color: var(--text-tertiary);
    filter: drop-shadow(0 2px 5px color-mix(in oklab, var(--text-tertiary) 28%, transparent));
  }
  .severity-icon:hover {
    transform: translateY(-1px) scale(1.18);
    filter: brightness(1.08) drop-shadow(0 3px 7px color-mix(in oklab, var(--text-primary) 24%, transparent));
  }
  .image-build-alert-actions .ant-btn {
    padding-inline: 6px;
    border-radius: 6px;
    transition: background-color 0.18s ease, box-shadow 0.18s ease, transform 0.18s ease;
  }
  .image-build-alert-actions .ant-btn:hover {
    text-decoration: none;
    transform: translateY(-1px);
  }
  .image-build-alert-actions .alert-action-run:hover {
    background: color-mix(in oklab, var(--brand-600) 12%, transparent);
    box-shadow: 0 2px 6px color-mix(in oklab, var(--brand-600) 20%, transparent);
  }
  .image-build-alert-actions .alert-action-ack:hover {
    background: color-mix(in oklab, var(--status-warning) 12%, transparent);
    box-shadow: 0 2px 6px color-mix(in oklab, var(--status-warning) 20%, transparent);
  }
  .image-build-alert-actions .alert-action-resolve:hover {
    background: color-mix(in oklab, var(--status-success) 12%, transparent);
    box-shadow: 0 2px 6px color-mix(in oklab, var(--status-success) 20%, transparent);
  }
  .image-build-alert-actions .alert-action-renotify:hover {
    background: color-mix(in oklab, var(--brand-600) 12%, transparent);
    box-shadow: 0 2px 6px color-mix(in oklab, var(--brand-600) 20%, transparent);
  }
  .ibm-matrix-card {
    margin-bottom: 20px;
  }
  .ibm-matrix-legend {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    font-size: 12px;
    color: var(--text-secondary);
  }
  .ibm-matrix-scroll {
    overflow-x: auto;
    min-width: 0;
  }
  .ibm-matrix-table {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }
  .ibm-matrix-table th,
  .ibm-matrix-table td {
    padding: 5px 4px;
    border-bottom: 1px solid var(--border-divider);
    text-align: center;
    vertical-align: middle;
  }
  .ibm-matrix-table tbody tr:last-child td {
    border-bottom: 0;
  }
  .ibm-matrix-table th {
    font-size: 11px;
    font-weight: 500;
    color: var(--text-tertiary);
    white-space: nowrap;
  }
  .ibm-matrix-name-col {
    position: sticky;
    left: 0;
    z-index: 2;
    min-width: 210px;
    max-width: 260px;
    text-align: left !important;
    padding-left: 4px !important;
    padding-right: 12px !important;
    background: var(--surface-raised);
    border-right: 1px solid var(--border-divider);
  }
  .ibm-matrix-row:hover .ibm-matrix-name-col,
  .ibm-matrix-row:hover td {
    background: var(--surface-hover);
  }
  .ibm-matrix-target-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-size: 12.5px;
    text-align: left;
    cursor: pointer;
  }
  .ibm-matrix-target-btn.is-child {
    padding-left: 14px;
    color: var(--text-secondary);
    font-size: 12px;
  }
  .ibm-matrix-target-btn:hover {
    color: var(--brand-600);
  }
  .ibm-matrix-target-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ibm-matrix-cell {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 6px;
    border: 1px solid transparent;
    background: var(--surface-subtle);
    padding: 0;
    cursor: default;
    transition: border-color 0.14s ease, transform 0.14s ease;
  }
  .ibm-matrix-cell.is-compact {
    width: 20px;
    height: 20px;
    border-radius: 5px;
  }
  .ibm-matrix-cell.is-clickable {
    cursor: pointer;
  }
  .ibm-matrix-cell.is-clickable:hover {
    transform: translateY(-1px);
    border-color: var(--border-strong);
  }
  .ibm-matrix-cell[data-tone='success'] {
    background: var(--success-surface);
    border-color: var(--success-border);
  }
  .ibm-matrix-cell[data-tone='danger'] {
    background: var(--danger-surface);
    border-color: var(--danger-border);
  }
  .ibm-matrix-cell[data-tone='warning'] {
    background: var(--warning-surface);
    border-color: var(--warning-border);
  }
  .ibm-matrix-cell[data-tone='neutral'] {
    background: var(--surface-subtle);
    border-color: var(--border-divider);
  }
  .ibm-matrix-stat-col {
    min-width: 62px;
    padding-left: 10px !important;
    text-align: right !important;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-secondary);
    white-space: nowrap;
  }
`

function mapRunStatusToGlyph(status: string | null | undefined, success?: boolean): {
  glyph: GeometricStatus
  tone: 'success' | 'danger' | 'warning' | 'neutral'
} {
  const v = (status || '').toLowerCase()
  if (success || v === 'success' || v === 'completed') return { glyph: 'supported', tone: 'success' }
  if (v === 'failure' || v === 'timed_out' || v === 'startup_failure') return { glyph: 'unsupported', tone: 'danger' }
  if (['in_progress', 'queued', 'waiting', 'requested', 'pending'].includes(v)) return { glyph: 'partial', tone: 'warning' }
  if (v === 'cancelled' || v === 'skipped' || v === 'neutral') return { glyph: 'empty', tone: 'neutral' }
  return { glyph: 'untested', tone: 'neutral' }
}

function isActiveRunStatus(status: string | null | undefined): boolean {
  return ['in_progress', 'queued', 'waiting', 'requested', 'pending'].includes(
    (status || '').toLowerCase(),
  )
}

interface MatrixCellEntry {
  status: string | null
  glyph: GeometricStatus
  tone: 'success' | 'danger' | 'warning' | 'neutral'
  runId?: number | null
  url?: string | null
  archived?: boolean
}

interface MatrixRowEntry {
  key: string
  targetId: number
  label: string
  chip: string | null
  isChild: boolean
  cells: Record<string, MatrixCellEntry>
}

const RunStatusMatrixStrip = memo(function RunStatusMatrixStrip({
  days,
  lineageGroups,
  targets,
  loading,
  onSelectTarget,
}: {
  days: number
  lineageGroups: LineageGroup[]
  targets: MonitorTarget[]
  loading: boolean
  onSelectTarget: (target: MonitorTarget) => void
}) {
  const targetById = useMemo(
    () => new Map(targets.map((target) => [target.id, target])),
    [targets],
  )

  const dateKeys = useMemo(() => {
    const batchDates = lineageGroups.flatMap((group) =>
      group.batches.map((batch) => batch.archive_date).filter(Boolean),
    )
    const todayStr = dayjs().format('YYYY-MM-DD')
    const anchorStr = batchDates.length
      ? (batchDates.sort().at(-1)! > todayStr ? batchDates.sort().at(-1)! : todayStr)
      : todayStr
    const anchor = dayjs(anchorStr)
    const count = Math.max(1, Math.min(days, 30))
    return Array.from({ length: count }, (_, idx) =>
      anchor.subtract(count - 1 - idx, 'day').format('YYYY-MM-DD'),
    )
  }, [days, lineageGroups])

  const rows = useMemo<MatrixRowEntry[]>(() => {
    const result: MatrixRowEntry[] = []
    const coveredIds = new Set<number>()
    const dateSet = new Set(dateKeys)

    for (const group of lineageGroups) {
      coveredIds.add(group.build_target_id)
      const buildCells: Record<string, MatrixCellEntry> = {}
      for (const batch of group.batches) {
        if (!dateSet.has(batch.archive_date)) continue
        const mapped = mapRunStatusToGlyph(batch.build_run.status)
        buildCells[batch.archive_date] = {
          status: batch.build_run.status,
          glyph: batch.archived ? 'verified' : mapped.glyph,
          tone: mapped.tone,
          runId: batch.build_run.github_run_id,
          url: batch.build_run.url,
          archived: batch.archived,
        }
      }
      result.push({
        key: `build-${group.build_target_id}`,
        targetId: group.build_target_id,
        label: group.workflow_name,
        chip: null,
        isChild: false,
        cells: buildCells,
      })

      const childMap = new Map<number, { name: string; chip: string | null }>()
      for (const child of group.children) {
        childMap.set(child.target_id, { name: child.workflow_name, chip: child.image_target })
      }
      for (const batch of group.batches) {
        for (const smoke of batch.smoke_runs ?? []) {
          if (!childMap.has(smoke.target_id)) {
            childMap.set(smoke.target_id, { name: smoke.workflow_name, chip: smoke.image_target })
          }
        }
      }

      for (const [childId, meta] of childMap.entries()) {
        coveredIds.add(childId)
        const smokeCells: Record<string, MatrixCellEntry> = {}
        for (const batch of group.batches) {
          if (!dateSet.has(batch.archive_date)) continue
          const smoke = (batch.smoke_runs ?? []).find((item) => item.target_id === childId)
          if (!smoke) continue
          const mapped = mapRunStatusToGlyph(smoke.status, smoke.success)
          smokeCells[batch.archive_date] = {
            status: smoke.status,
            glyph: mapped.glyph,
            tone: mapped.tone,
            runId: smoke.github_run_id,
            url: smoke.url,
          }
        }
        result.push({
          key: `smoke-${childId}`,
          targetId: childId,
          label: meta.name,
          chip: meta.chip,
          isChild: true,
          cells: smokeCells,
        })
      }
    }

    for (const target of targets) {
      if (coveredIds.has(target.id)) continue
      const cells: Record<string, MatrixCellEntry> = {}
      if (target.latest_run?.created_at) {
        const d = dayjs(target.latest_run.created_at).format('YYYY-MM-DD')
        if (dateSet.has(d)) {
          const mapped = mapRunStatusToGlyph(target.latest_run.status)
          cells[d] = {
            status: target.latest_run.status,
            glyph: mapped.glyph,
            tone: mapped.tone,
            runId: target.latest_run.github_run_id,
            url: target.latest_run.url,
          }
        }
      }
      result.push({
        key: `target-${target.id}`,
        targetId: target.id,
        label: target.workflow_name,
        chip: target.image_target,
        isChild: target.target_kind === 'smoke' && !!target.parent_target_id,
        cells,
      })
    }

    return result
  }, [dateKeys, lineageGroups, targets])

  if (!loading && rows.length === 0) return null

  const compact = dateKeys.length > 14

  return (
    <section className="ws-section-card ibm-matrix-card" aria-label={`近 ${days} 天目标运行状态矩阵`}>
      <header className="ws-section-header">
        <div className="ws-section-header__copy">
          <h3 className="ws-section-title">近 {days} 天目标运行矩阵</h3>
        </div>
        <div className="ws-section-actions ibm-matrix-legend">
          <GeometricStatusGlyph status="supported" size={12} label="成功" />
          <GeometricStatusGlyph status="unsupported" size={12} label="失败" />
          <GeometricStatusGlyph status="partial" size={12} label="进行中" />
          <GeometricStatusGlyph status="empty" size={12} label="取消/跳过" />
          <GeometricStatusGlyph status="untested" size={12} label="无记录" />
        </div>
      </header>
      <div className="ws-section-body" style={{ paddingBlock: 10 }}>
        {loading && rows.length === 0 ? (
          <div style={{ padding: '18px 0', textAlign: 'center' }}><Spin size="small" /></div>
        ) : (
          <div className="ibm-matrix-scroll">
            <table className="ibm-matrix-table">
              <thead>
                <tr>
                  <th className="ibm-matrix-name-col">监控目标</th>
                  {dateKeys.map((date) => (
                    <th key={date} title={date}>{date.slice(5)}</th>
                  ))}
                  <th className="ibm-matrix-stat-col">通过</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const target = targetById.get(row.targetId)
                  let totalActive = 0
                  let passedCount = 0
                  for (const date of dateKeys) {
                    const cell = row.cells[date]
                    if (cell) {
                      totalActive += 1
                      if (cell.tone === 'success') passedCount += 1
                    }
                  }
                  return (
                    <tr key={row.key} className="ibm-matrix-row">
                      <td className="ibm-matrix-name-col">
                        <Tooltip title={row.label}>
                          <button
                            type="button"
                            className={`ibm-matrix-target-btn${row.isChild ? ' is-child' : ''}`}
                            onClick={() => { if (target) onSelectTarget(target) }}
                            disabled={!target}
                          >
                            {row.chip && (
                              <Tag color="purple" style={{ margin: 0, fontSize: 11, lineHeight: '16px', paddingInline: 5 }}>
                                {row.chip.toUpperCase()}
                              </Tag>
                            )}
                            <span className="ibm-matrix-target-label">{row.label}</span>
                          </button>
                        </Tooltip>
                      </td>
                      {dateKeys.map((date) => {
                        const cell = row.cells[date]
                        const glyph: GeometricStatus = cell?.glyph ?? 'untested'
                        const tone = cell?.tone ?? 'neutral'
                        const statusText = cell?.status
                          ? (RUN_STATUS_ZH[cell.status] ?? cell.status)
                          : '无运行记录'
                        const tipText = `${row.label} · ${date} · ${statusText}${cell?.archived ? '（已归档）' : ''}${cell?.runId ? ` (#${cell.runId})` : ''}`
                        const canClick = !!(cell?.url || target)
                        const cellClass = `ibm-matrix-cell${compact ? ' is-compact' : ''}${canClick ? ' is-clickable' : ''}`
                        return (
                          <td key={date}>
                            <Tooltip title={tipText}>
                              {cell?.url ? (
                                <a
                                  href={cell.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className={cellClass}
                                  data-tone={tone}
                                  aria-label={tipText}
                                >
                                  <GeometricStatusGlyph status={glyph} size={compact ? 11 : 13} />
                                </a>
                              ) : (
                                <button
                                  type="button"
                                  className={cellClass}
                                  data-tone={tone}
                                  aria-label={tipText}
                                  disabled={!target}
                                  onClick={() => { if (target) onSelectTarget(target) }}
                                >
                                  <GeometricStatusGlyph status={glyph} size={compact ? 11 : 13} />
                                </button>
                              )}
                            </Tooltip>
                          </td>
                        )
                      })}
                      <td className="ibm-matrix-stat-col">
                        {totalActive > 0 ? `${passedCount}/${totalActive}` : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
})

interface AnalysisTarget {
  targetId: number
  githubRunId: number
  attempt: number
}

function renderAnalysisCell(
  targetId: number,
  githubRunId: number,
  attempt: number,
  status: string | null | undefined,
  analysis: RunAnalysis | null | undefined,
  onOpenAnalysis: (target: AnalysisTarget) => void,
  onStartAnalysis: (vars: AnalysisTarget & { force?: boolean }) => void,
  canAnalyze: boolean,
) {
  if (!FAILED_RUN_STATUSES.has(status || '')) {
    return <Text type="secondary">-</Text>
  }
  const openAnalysis = () => onOpenAnalysis({ targetId, githubRunId, attempt })
  if (analysis?.status === 'completed') {
    return (
      <Button
        size="small"
        type="link"
        icon={<RobotOutlined />}
        style={{ padding: 0, height: 'auto', whiteSpace: 'nowrap' }}
        onClick={openAnalysis}
      >
        查看AI分析
      </Button>
    )
  }
  if (analysis?.status === 'pending' || analysis?.status === 'analyzing') {
    return (
      <Button
        size="small"
        type="link"
        icon={<SyncOutlined spin />}
        style={{ padding: 0, height: 'auto', whiteSpace: 'nowrap' }}
        onClick={openAnalysis}
      >
        分析中
      </Button>
    )
  }
  if (!canAnalyze) return <Text type="secondary">{analysis?.status === 'failed' ? '分析失败' : '—'}</Text>
  if (analysis?.status === 'failed') {
    return (
      <Tooltip title={analysis.error || '分析失败，可重试'}>
        <Button
          size="small"
          type="link"
          danger
          icon={<ReloadOutlined />}
          style={{ padding: 0, height: 'auto', whiteSpace: 'nowrap' }}
          onClick={() => onStartAnalysis({ targetId, githubRunId, attempt, force: true })}
        >
          重试分析
        </Button>
      </Tooltip>
    )
  }
  return (
    <Button
      size="small"
      type="link"
      icon={<RobotOutlined />}
      style={{ padding: 0, height: 'auto', whiteSpace: 'nowrap' }}
      onClick={() => onStartAnalysis({ targetId, githubRunId, attempt })}
    >
      AI分析
    </Button>
  )
}

const TargetRunsDrawer = memo(function TargetRunsDrawer({
  runTarget,
  onClose,
  onOpenAttempts,
  onOpenAnalysis,
  onStartAnalysis,
  onRefreshParent,
}: {
  runTarget: MonitorTarget | null
  onClose: () => void
  onOpenAttempts: (attempt: { github_run_id: number; run_attempt: number }) => void
  onOpenAnalysis: (target: AnalysisTarget) => void
  onStartAnalysis: (vars: AnalysisTarget & { force?: boolean }) => void
  onRefreshParent: () => void
}) {
  const can = usePermissions()
  const { message } = App.useApp()
  const canAnalyze = can('image.monitor.analyze')
  const queryClient = useQueryClient()
  const [runBranch, setRunBranch] = useState<string | undefined>()
  const [runPage, setRunPage] = useState(1)
  const [runPageSize, setRunPageSize] = useState(20)
  const [imageRun, setImageRun] = useState<TargetRun | null>(null)

  useEffect(() => {
    if (runTarget) {
      setRunBranch(undefined)
      setRunPage(1)
    }
  }, [runTarget])

  const runsQuery = useQuery({
    queryKey: ['image-build-monitor-runs', runTarget?.id, runBranch, runPage, runPageSize],
    queryFn: () =>
      getTargetRuns(runTarget!.id, {
        branch: runBranch,
        page: runPage,
        page_size: runPageSize,
      }),
    enabled: !!runTarget,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? []
      return items.some(
        (item) => item.analysis?.status === 'pending' || item.analysis?.status === 'analyzing',
      )
        ? 5000
        : false
    },
  })

  const refreshRunsMutation = useMutation({
    mutationFn: () =>
      refreshTargetRuns(runTarget!.id, {
        branch: runBranch,
        page: runPage,
        page_size: runPageSize,
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(
        ['image-build-monitor-runs', runTarget?.id, runBranch, runPage, runPageSize],
        res,
      )
      message.success(`已同步 ${res.synced_runs} 条最新运行记录`)
      onRefreshParent()
    },
    onError: (e: Error) => message.error(`刷新失败：${e.message}`),
  })

  const publicationQuery = useQuery({
    queryKey: ['image-build-monitor-publication', runTarget?.id, imageRun?.github_run_id],
    queryFn: () => getRunPublication(runTarget!.id, imageRun!.github_run_id),
    enabled: !!runTarget && !!imageRun && runTarget.target_kind === 'build',
  })

  const branchOptions = useMemo(
    () => (runsQuery.data?.branches ?? []).map((b) => ({ value: b, label: b })),
    [runsQuery.data?.branches],
  )

  const targetId = runTarget?.id
  const runColumns: TableColumnsType<TargetRun> = useMemo(
    () => [
      {
        title: 'Run',
        key: 'run',
        width: 220,
        render: (_, r) => (
          <div style={{ whiteSpace: 'nowrap' }}>
            <Space size={4}>
              <Text strong>#{r.github_run_id}</Text>
              {r.url && (
                <Button
                  size="small"
                  type="link"
                  icon={<LinkOutlined />}
                  href={r.url}
                  target="_blank"
                >
                  GitHub
                </Button>
              )}
            </Space>
            {r.commit_sha && (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                {r.commit_sha.slice(0, 8)}
              </div>
            )}
            {r.is_presmoke && (
              <div style={{ marginTop: 2 }}>
                <Tag color="purple" style={{ marginRight: 0 }}>
                  预冒烟 presmoke
                </Tag>
              </div>
            )}
            {summarizeRetryEvents(r.retry_events).length > 0 && (
              <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {summarizeRetryEvents(r.retry_events).map((summary) => (
                  <Tooltip
                    key={summary.triggerType}
                    title={
                      <div>
                        <div>共 {summary.count} 次</div>
                        {summary.details.map((detail, index) => (
                          <div key={index}>{detail}</div>
                        ))}
                      </div>
                    }
                  >
                    <Tag
                      color={
                        summary.triggerType === 'auto'
                          ? 'blue'
                          : summary.triggerType === 'manual'
                            ? 'gold'
                            : 'default'
                      }
                      style={{ marginRight: 0 }}
                    >
                      {summary.triggerType === 'auto'
                        ? '自动重试'
                        : summary.triggerType === 'manual'
                          ? '手动重试'
                          : '外部重试'}
                    </Tag>
                  </Tooltip>
                ))}
              </div>
            )}
            {r.is_rerun && (
              <div style={{ marginTop: 2 }}>
                <Tag color="warning" style={{ marginRight: 4 }}>
                  重跑 #{r.run_attempt}
                </Tag>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: 0, height: 'auto', fontSize: 12 }}
                  onClick={() =>
                    onOpenAttempts({
                      github_run_id: r.github_run_id,
                      run_attempt: r.run_attempt,
                    })
                  }
                >
                  重跑记录
                </Button>
              </div>
            )}
          </div>
        ),
      },
      {
        title: '镜像版本',
        key: 'publication',
        width: 110,
        render: (_, r) =>
          runTarget?.target_kind === 'build' ? (
            <Button
              size="small"
              type="link"
              style={{ padding: 0, height: 'auto', whiteSpace: 'nowrap' }}
              onClick={() => setImageRun(r)}
            >
              查看镜像
            </Button>
          ) : (
            <Text type="secondary">-</Text>
          ),
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 100,
        render: (v: string) => (
          <Tag color={RUN_STATUS_COLOR[v || ''] || 'default'}>
            {RUN_STATUS_ZH[v || ''] ?? v ?? '-'}
          </Tag>
        ),
      },
      {
        title: 'AI 分析',
        key: 'analysis',
        width: 120,
        render: (_, r) =>
          targetId !== undefined
            ? renderAnalysisCell(
                targetId,
                r.github_run_id,
                r.run_attempt,
                r.status,
                r.analysis,
                onOpenAnalysis,
                onStartAnalysis, canAnalyze,
              )
            : '-',
      },
      {
        title: '事件',
        dataIndex: 'event',
        width: 150,
        render: (v: string) => (
          <Tag color={v === 'schedule' ? 'blue' : 'default'}>{v || '-'}</Tag>
        ),
      },
      {
        title: '分支',
        dataIndex: 'branch',
        width: 190,
        ellipsis: { showTitle: true },
        render: (v: string) => (
          <Tooltip title={v || '-'}>
            <Tag color={(v || '').startsWith('releases/') ? 'processing' : 'default'}>
              {v || '-'}
            </Tag>
          </Tooltip>
        ),
      },
      {
        title: '创建时间',
        dataIndex: 'created_at',
        width: 140,
        render: (v: string) => (
          <Text style={{ whiteSpace: 'nowrap', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{fmtTime(v)}</Text>
        ),
      },
      {
        title: '完成时间',
        dataIndex: 'completed_at',
        width: 140,
        render: (v: string) => (
          <Text type="secondary" style={{ whiteSpace: 'nowrap', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            {fmtTime(v)}
          </Text>
        ),
      },
      {
        title: 'Job 统计',
        key: 'job_summary',
        width: 280,
        render: (_, r) => {
          const s = r.job_summary ?? {}
          const chip = (icon: ReactNode, value: number | undefined, color: string, label: string) => (
            <Tooltip title={label}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '1px 6px',
                  borderRadius: 4,
                  background: `color-mix(in oklab, ${color} 12%, transparent)`,
                  color,
                  fontWeight: 600,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {icon}
                <span>{value ?? 0}</span>
              </span>
            </Tooltip>
          )
          return (
            <Space size={6} style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
              {chip(<AppstoreOutlined style={{ fontSize: 12 }} />, s.total, 'var(--text-secondary)', '总 Job')}
              {chip(<GeometricStatusGlyph status="supported" size={12} ariaLabel="成功" />, s.success, 'var(--success-ink)', '成功')}
              {chip(<GeometricStatusGlyph status="unsupported" size={12} ariaLabel="失败" />, s.failure, 'var(--danger-ink)', '失败')}
              {chip(<GeometricStatusGlyph status="empty" size={12} ariaLabel="跳过" />, s.skipped, 'var(--text-tertiary)', '跳过')}
              {chip(<GeometricStatusGlyph status="partial" size={12} ariaLabel="其他" />, s.other, 'var(--warning-ink)', '其他')}
            </Space>
          )
        },
      },
      {
        title: '耗时',
        dataIndex: 'wall_duration',
        width: 90,
        render: (v: number) => (
          <Text style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</Text>
        ),
      },
    ],
    [canAnalyze, onOpenAnalysis, onOpenAttempts, onStartAnalysis, runTarget?.target_kind, targetId],
  )

  const handleRunRow = useCallback(
    (r: TargetRun) => ({
      style:
        r.status === 'failure' ||
        r.status === 'timed_out' ||
        r.status === 'startup_failure'
          ? { background: 'color-mix(in oklab, var(--status-danger) 12%, transparent)' }
          : undefined,
    }),
    [],
  )

  return (
    <Drawer
      title={
        <span style={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {runTarget ? `${runTarget.workflow_name} · 执行记录` : '执行记录'}
        </span>
      }
      open={!!runTarget}
      onClose={onClose}
      width="min(96vw, 1920px)"
      extra={
        <Button
          size="small"
          icon={<SyncOutlined />}
          disabled={!can('image.monitor.refresh')}
          loading={refreshRunsMutation.isPending}
          onClick={() => refreshRunsMutation.mutate()}
        >
          立即刷新
        </Button>
      }
    >
      {runTarget && (
        <Descriptions
          size="small"
          column={2}
          bordered
          style={{ marginBottom: 16 }}
          labelStyle={{ width: 96, whiteSpace: 'nowrap', background: 'var(--surface-subtle)' }}
          contentStyle={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
        >
          <Descriptions.Item label="仓库">
            <Tag color="blue">{runTarget.repo_owner}/{runTarget.repo_name}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label="期望调度">
            <Tag color={runTarget.schedule_cron ? 'processing' : 'default'}>
              {runTarget.schedule_cron || '未配置'}
            </Tag>
            <Text type="secondary" style={{ marginLeft: 8 }}>{runTarget.timezone}</Text>
          </Descriptions.Item>
          <Descriptions.Item label="最近检测">{fmtTime(runTarget.last_checked_at)}</Descriptions.Item>
          <Descriptions.Item label="未恢复告警">
            <Tag color={runTarget.open_alert_count > 0 ? 'error' : 'success'} style={{ fontVariantNumeric: 'tabular-nums' }}>
              {runTarget.open_alert_count}
            </Tag>
          </Descriptions.Item>
        </Descriptions>
      )}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          marginBottom: 12,
          flexWrap: 'wrap',
        }}
      >
        <Space>
          <Text type="secondary">分支</Text>
          <Select
            allowClear
            showSearch
            placeholder="全部分支"
            style={{ width: 260 }}
            value={runBranch}
            onChange={(value) => {
              setRunBranch(value)
              setRunPage(1)
            }}
            options={branchOptions}
          />
        </Space>
        <Text type="secondary" style={{ fontSize: 12 }}>
          共 {runsQuery.data?.total ?? 0} 条执行记录，按创建时间倒序
        </Text>
      </div>
      <Table
        rowKey="id"
        size="small"
        loading={runsQuery.isLoading}
        dataSource={runsQuery.data?.items ?? []}
        onRow={handleRunRow}
        pagination={{
          current: runPage,
          pageSize: runPageSize,
          total: runsQuery.data?.total ?? 0,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100],
          showTotal: (total) => `共 ${total} 条`,
          onChange: (page, pageSize) => {
            setRunPage(page)
            setRunPageSize(pageSize)
          },
        }}
        columns={runColumns}
      />
      <Modal
        title={`镜像版本 · #${imageRun?.github_run_id ?? ''}`}
        open={!!imageRun}
        onCancel={() => setImageRun(null)}
        footer={null}
        width="min(96vw, 1560px)"
        destroyOnHidden
      >
        {publicationQuery.isLoading ? (
          <div style={{ padding: '32px 0', textAlign: 'center' }}>
            <Spin />
          </div>
        ) : publicationQuery.isError ? (
          <Alert
            type="error"
            showIcon
            message="镜像发布信息加载失败"
            description={(publicationQuery.error as Error).message}
          />
        ) : publicationQuery.data?.is_presmoke ? (
          publicationQuery.data.images.length > 0 ? (
            <>
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                message="预冒烟（presmoke）镜像构建"
                description={
                  publicationQuery.data.images.some((image) => image.presmoke_published)
                    ? '部分或全部镜像通过 --publish 额外推送到 atlas_inference 的唯一标签，不会覆盖正式 nightly 稳定标签；该运行不参与正式日构建归档。'
                    : '镜像仅推送到 -presmoke 隔离仓库，不覆盖正式 nightly 标签，也不参与正式日构建归档。'
                }
              />
              <ImageReferences images={publicationQuery.data.images} singleLine />
            </>
          ) : (
            <Alert
              type="info"
              showIcon
              message="预冒烟（presmoke）镜像构建"
              description={
                publicationQuery.data.error
                || '该运行属于 PR 预冒烟隔离构建，不参与正式日构建归档。'
              }
            />
          )
        ) : publicationQuery.data?.status !== 'published' ? (
          <Alert
            type="warning"
            showIcon
            message="暂未获取到镜像发布汇总"
            description={publicationQuery.data?.error || '该运行没有 build-info 产物，可能尚未完成发布或为预检构建。'}
          />
        ) : (
          <>
            {publicationQuery.data.report_url && (
              <div style={{ marginBottom: 12 }}>
                <Button
                  icon={<LinkOutlined />}
                  href={publicationQuery.data.report_url}
                  target="_blank"
                >
                  打开 GitHub 发布汇总产物
                </Button>
              </div>
            )}
            <ImageReferences images={publicationQuery.data.images} singleLine />
          </>
        )}
      </Modal>
    </Drawer>
  )
})

const AlertDetailDrawer = memo(function AlertDetailDrawer({
  detailAlertId,
  onClose,
}: {
  detailAlertId: number | null
  onClose: () => void
}) {
  const alertDetailQuery = useQuery({
    queryKey: ['image-build-monitor-alert-detail', detailAlertId],
    queryFn: () => getAlertDetail(detailAlertId!),
    enabled: !!detailAlertId,
  })

  const detail: AlertDetail | undefined = alertDetailQuery.data
  const summary = detail?.job_summary || {}
  const run = detail?.run

  return (
    <Drawer
      title="告警详情"
      open={!!detailAlertId}
      onClose={onClose}
      width={760}
    >
      {alertDetailQuery.isFetching && !detail ? (
        <div style={{ padding: '48px 0', textAlign: 'center' }}>
          <Spin />
        </div>
      ) : !detail ? (
        <div style={{ padding: '48px 0', textAlign: 'center' }}>
          <Empty description="暂无详情" />
        </div>
      ) : (
        <div>
          <Descriptions
            size="small"
            column={2}
            bordered
            style={{ marginBottom: 16 }}
            labelStyle={{ width: 96, whiteSpace: 'nowrap', background: 'var(--surface-subtle)' }}
            contentStyle={{ fontVariantNumeric: 'tabular-nums' }}
          >
            <Descriptions.Item label="类型">
              <Tag color={ALERT_TYPE_COLOR[detail.alert_type] || 'default'}>
                {ALERT_TYPE_ZH[detail.alert_type] || detail.alert_type}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="状态">
              <Tag color={STATUS_COLOR[detail.status] || 'default'}>
                {STATUS_ZH[detail.status] || detail.status}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Workflow" span={2}>{detail.workflow_name}</Descriptions.Item>
            <Descriptions.Item label="仓库" span={2}>{detail.repo_owner}/{detail.repo_name}</Descriptions.Item>
            <Descriptions.Item label="分支">{detail.branch || '-'}</Descriptions.Item>
            <Descriptions.Item label="Event">{detail.event || '-'}</Descriptions.Item>
            <Descriptions.Item label="首次发现">{fmtTime(detail.first_detected_at)}</Descriptions.Item>
            <Descriptions.Item label="最近检测">{fmtTime(detail.last_detected_at)}</Descriptions.Item>
            {run && (
              <>
                <Descriptions.Item label="Run">
                  <Space size={4}>
                    <Text strong>#{run.github_run_id}</Text>
                    {run.url && (
                      <Button size="small" type="link" icon={<LinkOutlined />} href={run.url} target="_blank">
                        GitHub
                      </Button>
                    )}
                  </Space>
                </Descriptions.Item>
                <Descriptions.Item label="运行状态">
                  <Tag color={RUN_STATUS_COLOR[run.status || ''] || 'default'}>
                    {RUN_STATUS_ZH[run.status || ''] ?? run.status ?? '-'}
                  </Tag>
                </Descriptions.Item>
                <Descriptions.Item label="创建时间">{fmtTime(run.created_at)}</Descriptions.Item>
                <Descriptions.Item label="耗时">{fmtDuration(run.wall_duration)}</Descriptions.Item>
              </>
            )}
          </Descriptions>

          {!!Object.keys(summary).length && (
            <div className="ws-kpi-band ws-kpi-band--cols-5" style={{ marginBottom: 16 }} aria-label="Job 执行统计">
              {([
                ['total', '总 Job', 'ws-kpi-item--brand ws-kpi-item--quiet'],
                ['success', '成功', 'ws-kpi-item--success ws-kpi-item--quiet'],
                ['failure', '失败', (summary.failure ?? 0) > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--success ws-kpi-item--quiet'],
                ['skipped', '跳过', 'ws-kpi-item--quiet'],
                ['other', '其他', (summary.other ?? 0) > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'],
              ] as const).map(([key, label, toneClass]) => (
                <div className={`ws-kpi-item ${toneClass}`} key={key} style={{ padding: '10px 12px', alignItems: 'center' }}>
                  <span className="ws-kpi-label"><span className="ws-kpi-dot" />{label}</span>
                  <span className="ws-kpi-value" style={{ fontSize: 20 }}>{summary[key] ?? 0}</span>
                </div>
              ))}
            </div>
          )}

          {detail.alert_type === 'failure' ? (
            detail.failed_jobs.length ? (
              <div>
                <Typography.Title level={5} style={{ marginTop: 0 }}>
                  失败 Job（{detail.failed_jobs.length}）
                </Typography.Title>
                {detail.failed_jobs.map((job, index) => (
                  <Card key={`${job.name}-${index}`} size="small" style={{ marginBottom: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <Space size={6} wrap>
                        <Text strong>{job.name}</Text>
                        {(job.target || job.os || job.architecture) && (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {[job.target, job.os, job.architecture].filter(Boolean).join(' / ')}
                          </Text>
                        )}
                      </Space>
                      <Space size={4}>
                        <Tag color={RUN_STATUS_COLOR[job.status || ''] || 'default'}>
                          {RUN_STATUS_ZH[job.status || ''] ?? job.status ?? '-'}
                        </Tag>
                        {job.url && (
                          <Button size="small" type="link" icon={<LinkOutlined />} href={job.url} target="_blank">
                            打开
                          </Button>
                        )}
                      </Space>
                    </div>
                    {job.failed_steps.length ? (
                      <div style={{ marginTop: 8 }}>
                        <Text type="secondary" style={{ fontSize: 12 }}>失败步骤：</Text>
                        <Space size={4} wrap>
                          {job.failed_steps.map((step, stepIndex) => (
                            <Tag key={`${step.name}-${stepIndex}`} color="error">
                              {step.name || '-'} {step.status ? `(${step.status})` : ''}
                            </Tag>
                          ))}
                        </Space>
                      </div>
                    ) : (
                      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
                        未记录失败步骤，可点击「打开」查看 GitHub 日志。
                      </Text>
                    )}
                  </Card>
                ))}
              </div>
            ) : (
              <Alert
                type="info"
                showIcon
                message="暂无 Job 明细"
                description="该运行可能尚未同步 Job 数据，可点击上方 Run 链接到 GitHub 查看具体失败 Job 与日志。"
              />
            )
          ) : (
            <Alert
              type="warning"
              showIcon
              message={ALERT_TYPE_ZH[detail.alert_type] || detail.alert_type}
              description={detail.message || '-'}
            />
          )}
        </div>
      )}
    </Drawer>
  )
})

const CronBuilderModal = memo(function CronBuilderModal({
  open,
  initialCron,
  onCancel,
  onApply,
}: {
  open: boolean
  initialCron: string
  onCancel: () => void
  onApply: (cron: string) => void
}) {
  const { message } = App.useApp()
  const [cronForm] = Form.useForm()
  const cronFrequency = Form.useWatch('frequency', cronForm)
  const cronValues = Form.useWatch([], cronForm)

  useEffect(() => {
    if (!open) return
    cronForm.setFieldsValue({
      frequency: initialCron ? 'custom' : 'daily',
      minute: 0,
      time: dayjs().hour(2).minute(0).second(0),
      weekdays: [1, 2, 3, 4, 5],
      day: 1,
      custom: initialCron,
    })
  }, [cronForm, initialCron, open])

  const handleOk = async () => {
    const values = await cronForm.validateFields()
    const cron = buildCron(values)
    if (!cron) {
      message.warning('请填写 cron 表达式')
      return
    }
    onApply(cron)
  }

  return (
    <Modal
      title="可视化配置 Cron"
      open={open}
      onCancel={onCancel}
      onOk={handleOk}
      okText="应用"
      destroyOnHidden
    >
      <Form form={cronForm} layout="vertical" onValuesChange={() => cronForm.validateFields().catch(() => undefined)}>
        <Form.Item name="frequency" label="执行频率" rules={[{ required: true }]}>
          <Select
            options={[
              { value: 'hourly', label: '每小时' },
              { value: 'daily', label: '每天' },
              { value: 'weekly', label: '每周' },
              { value: 'monthly', label: '每月' },
              { value: 'custom', label: '自定义表达式' },
            ]}
          />
        </Form.Item>

        {cronFrequency === 'hourly' && (
          <Form.Item name="minute" label="每小时第几分钟">
            <InputNumber min={0} max={59} style={{ width: '100%' }} />
          </Form.Item>
        )}

        {['daily', 'weekly', 'monthly'].includes(cronFrequency) && (
          <Form.Item name="time" label="执行时间" rules={[{ required: true, message: '请选择执行时间' }]}>
            <TimePicker format="HH:mm" style={{ width: '100%' }} minuteStep={5} />
          </Form.Item>
        )}

        {cronFrequency === 'weekly' && (
          <Form.Item name="weekdays" label="每周执行日" rules={[{ required: true, message: '请选择星期' }]}>
            <Select mode="multiple" options={WEEKDAY_OPTIONS} />
          </Form.Item>
        )}

        {cronFrequency === 'monthly' && (
          <Form.Item name="day" label="每月几号" rules={[{ required: true }]}>
            <InputNumber min={1} max={28} style={{ width: '100%' }} />
          </Form.Item>
        )}

        {cronFrequency === 'custom' && (
          <Form.Item
            name="custom"
            label="5 段 Cron 表达式"
            rules={[{ required: true, message: '请输入 cron 表达式' }]}
          >
            <Input placeholder="分 时 日 月 周，例如 0 2 * * *" />
          </Form.Item>
        )}

        <Alert
          type="info"
          showIcon
          message={`将生成：${buildCron(cronValues || { frequency: cronFrequency }) || '-'}`}
          description={cronValues ? describeCron(cronValues) : undefined}
        />
      </Form>
    </Modal>
  )
})

const RunAnalysisModal = memo(function RunAnalysisModal({
  analysisTarget,
  onClose,
  isStarting,
  onRetry,
}: {
  analysisTarget: AnalysisTarget | null
  onClose: () => void
  isStarting: boolean
  onRetry: (target: AnalysisTarget & { force?: boolean }) => void
}) {
  const canAnalyze = usePermissions()('image.monitor.analyze')
  const analysisQuery = useQuery({
    queryKey: [
      'image-build-monitor-run-analysis',
      analysisTarget?.targetId,
      analysisTarget?.githubRunId,
      analysisTarget?.attempt,
    ],
    queryFn: () =>
      getRunAnalysis(
        analysisTarget!.targetId,
        analysisTarget!.githubRunId,
        analysisTarget!.attempt,
      ),
    enabled: !!analysisTarget,
    refetchInterval: (query) => {
      const analysis = query.state.data
      return analysis && (analysis.status === 'pending' || analysis.status === 'analyzing')
        ? 2000
        : false
    },
  })

  const analysis = analysisQuery.data
  const result = analysis?.result

  return (
    <Modal
      title={`AI 分析 · #${analysisTarget?.githubRunId ?? ''} Attempt #${analysisTarget?.attempt ?? ''}`}
      open={!!analysisTarget}
      onCancel={onClose}
      footer={null}
      width={900}
      zIndex={1100}
      destroyOnHidden
    >
      {analysisQuery.isLoading && !analysis ? (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : !analysis ? (
        <Alert
          type="info"
          showIcon
          message="暂无 AI 分析记录"
          description="点击失败记录上的「AI分析」发起分析，分析完成后可在这里查看定位结论。"
        />
      ) : analysis.status === 'pending' || analysis.status === 'analyzing' ? (
        <Alert
          type="info"
          showIcon
          icon={<Spin size="small" />}
          message="AI 分析中"
          description="分析任务已在后台执行，可以关闭此窗口稍后回来查看结果，列表会自动刷新状态。"
        />
      ) : analysis.status === 'failed' ? (
        <div>
          <Alert
            type="error"
            showIcon
            message="AI 分析失败"
            description={analysis.error || '未知错误'}
          />
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            style={{ marginTop: 12 }}
            disabled={!canAnalyze} loading={isStarting}
            onClick={() => analysisTarget && onRetry({ ...analysisTarget, force: true })}
          >
            重新分析
          </Button>
        </div>
      ) : !result ? (
        <Alert type="warning" showIcon message="分析已完成，但没有返回结果内容" />
      ) : (
        <div style={{ display: 'grid', gap: 16 }}>
          <div
            style={{
              padding: '16px 18px',
              borderRadius: 10,
              border: '1px solid #d6e6ff',
              background: 'linear-gradient(135deg, #f0f7ff 0%, #ffffff 100%)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <Text type="secondary" style={{ fontSize: 12, fontWeight: 600 }}>AI 根因结论</Text>
                <div style={{ marginTop: 6, fontSize: 18, fontWeight: 700, lineHeight: 1.5, color: '#1f2937' }}>
                  {result.headline || 'AI 分析结果'}
                </div>
              </div>
              <Space size={6} wrap style={{ flexShrink: 0 }}>
                {result.category && (
                  <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                    {ANALYSIS_CATEGORY_ZH[result.category] || result.category}
                  </Tag>
                )}
                {result.confidence && (
                  <Tag
                    color={
                      result.confidence === 'high'
                        ? 'green'
                        : result.confidence === 'low'
                          ? 'orange'
                          : 'gold'
                    }
                    style={{ marginInlineEnd: 0 }}
                  >
                    {ANALYSIS_CONFIDENCE_ZH[result.confidence] || result.confidence}
                  </Tag>
                )}
              </Space>
            </div>
          </div>

          <section>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ width: 3, height: 14, borderRadius: 2, background: 'var(--brand-600)' }} />
              <Text strong style={{ fontSize: 14 }}>根因分析</Text>
            </div>
            <div
              style={{
                padding: '12px 16px',
                borderRadius: 8,
                border: '1px solid #e4e7ec',
                background: '#fafbfc',
              }}
            >
              <MarkdownRenderer
                content={result.root_cause || '-'}
                style={{ fontSize: 14, lineHeight: 1.85, color: '#344054' }}
              />
            </div>
          </section>

          {(result.failed_job || result.failed_step || result.error_signal) && (
            <section>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <span style={{ width: 3, height: 14, borderRadius: 2, background: '#98a2b3' }} />
                <Text strong style={{ fontSize: 14 }}>定位信息</Text>
              </div>
              {(result.failed_job || result.failed_step) && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
                  {result.failed_job && (
                    <div style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid #e4e7ec', background: '#ffffff' }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>失败 Job</Text>
                      <div style={{ marginTop: 4, fontSize: 13.5, lineHeight: 1.7, color: '#344054', overflowWrap: 'anywhere' }}>
                        {result.failed_job}
                      </div>
                    </div>
                  )}
                  {result.failed_step && (
                    <div style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid #e4e7ec', background: '#ffffff' }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>失败步骤</Text>
                      <div style={{ marginTop: 4, fontSize: 13.5, lineHeight: 1.7, color: '#344054' }}>
                        {result.failed_step}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {result.error_signal && (
                <div
                  style={{
                    marginTop: 10,
                    padding: '12px 14px',
                    borderRadius: 8,
                    border: '1px solid #ffd6d6',
                    background: '#fff5f5',
                  }}
                >
                  <Text strong style={{ fontSize: 12, color: '#c92a2a' }}>关键报错</Text>
                  <div
                    style={{
                      marginTop: 5,
                      fontSize: 13,
                      lineHeight: 1.75,
                      color: '#c92a2a',
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {result.error_signal}
                  </div>
                </div>
              )}
            </section>
          )}

          {!!result.evidence?.length && (
            <Collapse
              size="small"
              ghost
              items={[
                {
                  key: 'evidence',
                  label: (
                    <Space size={6}>
                      <Text strong style={{ fontSize: 14 }}>支撑证据</Text>
                      <Text type="secondary" style={{ fontSize: 12 }}>{result.evidence.length} 条</Text>
                    </Space>
                  ),
                  children: (
                    <ol style={{ margin: 0, paddingLeft: 20 }}>
                      {result.evidence.map((item, index) => (
                        <li key={`evidence-${index}`} style={{ marginBottom: 8, lineHeight: 1.75, fontSize: 13.5, color: '#475467' }}>
                          {item}
                        </li>
                      ))}
                    </ol>
                  ),
                },
              ]}
              style={{ border: '1px solid #e4e7ec', borderRadius: 8, background: '#fafbfc' }}
            />
          )}

          {!!result.suggestions?.length && (
            <section>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <span style={{ width: 3, height: 14, borderRadius: 2, background: '#2b8a3e' }} />
                <Text strong style={{ fontSize: 14 }}>处理建议</Text>
              </div>
              <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
                {result.suggestions.map((item, index) => (
                  <li
                    key={`suggestion-${index}`}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid #d9f2e1',
                      background: '#f6fbf8',
                    }}
                  >
                    <span
                      style={{
                        flex: '0 0 22px',
                        width: 22,
                        height: 22,
                        borderRadius: 11,
                        background: '#2b8a3e',
                        color: '#ffffff',
                        fontSize: 12,
                        fontWeight: 600,
                        lineHeight: '22px',
                        textAlign: 'center',
                      }}
                    >
                      {index + 1}
                    </span>
                    <span style={{ fontSize: 13.5, lineHeight: 1.75, color: '#344054' }}>
                      {item}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              paddingTop: 12,
              borderTop: '1px solid #eef1f5',
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              {analysis.model ? `模型：${analysis.model}` : ''}
              {analysis.updated_at ? ` · 更新于 ${fmtTime(analysis.updated_at)}` : ''}
            </Text>
            <Button
              icon={<ReloadOutlined />}
              disabled={!canAnalyze}
              loading={isStarting}
              onClick={() => analysisTarget && onRetry({ ...analysisTarget, force: true })}
            >
              重新分析
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
})

const RunAttemptsModal = memo(function RunAttemptsModal({
  targetId,
  attemptRun,
  onClose,
  onOpenAnalysis,
  onStartAnalysis,
}: {
  targetId: number | undefined
  attemptRun: { github_run_id: number; run_attempt: number } | null
  onClose: () => void
  onOpenAnalysis: (target: AnalysisTarget) => void
  onStartAnalysis: (vars: AnalysisTarget & { force?: boolean }) => void
}) {
  const canAnalyze = usePermissions()('image.monitor.analyze')
  const attemptsQuery = useQuery({
    queryKey: ['image-build-monitor-run-attempts', targetId, attemptRun?.github_run_id],
    queryFn: () => getRunAttempts(targetId!, attemptRun!.github_run_id),
    enabled: !!targetId && !!attemptRun,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? []
      return items.some(
        (item) => item.analysis?.status === 'pending' || item.analysis?.status === 'analyzing',
      )
        ? 5000
        : false
    },
  })

  const sortedAttempts = useMemo(
    () => [...(attemptsQuery.data?.items ?? [])].sort((a, b) => b.attempt - a.attempt),
    [attemptsQuery.data?.items],
  )

  const githubRunId = attemptRun?.github_run_id
  const attemptColumns: TableColumnsType<RunAttempt> = useMemo(
    () => [
      {
        title: '尝试次数',
        dataIndex: 'attempt',
        width: 140,
        render: (v: number, r) => (
          <Space size={4} style={{ whiteSpace: 'nowrap' }}>
            <Text strong>Attempt #{v}</Text>
            {r.is_current && <Tag color="blue">当前</Tag>}
          </Space>
        ),
      },
      {
        title: '触发来源',
        key: 'trigger',
        width: 230,
        render: (_, r) =>
          r.trigger_type ? (
            <Space size={4} style={{ whiteSpace: 'nowrap' }}>
              <Tag
                color={
                  r.trigger_type === 'auto'
                    ? 'blue'
                    : r.trigger_type === 'manual'
                      ? 'gold'
                      : 'default'
                }
              >
                {r.trigger_type === 'auto'
                  ? '自动重试'
                  : r.trigger_type === 'manual'
                    ? '手动重试'
                    : '外部重试'}
              </Tag>
              {r.requested_by && (
                <Text type="secondary" style={{ fontSize: 12 }}>{r.requested_by}</Text>
              )}
            </Space>
          ) : (
            <Text type="secondary">-</Text>
          ),
      },
      {
        title: '状态',
        dataIndex: 'conclusion',
        width: 90,
        render: (v: string | null) => (
          <Tag color={RUN_STATUS_COLOR[v || ''] || 'default'}>
            {RUN_STATUS_ZH[v || ''] ?? v ?? '-'}
          </Tag>
        ),
      },
      {
        title: '开始时间',
        dataIndex: 'started_at',
        width: 150,
        render: (v: string | null) => (
          <Text style={{ whiteSpace: 'nowrap', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{fmtTime(v)}</Text>
        ),
      },
      {
        title: '完成时间',
        dataIndex: 'completed_at',
        width: 150,
        render: (v: string | null) => (
          <Text type="secondary" style={{ whiteSpace: 'nowrap', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            {fmtTime(v)}
          </Text>
        ),
      },
      {
        title: 'AI 分析',
        key: 'analysis',
        width: 120,
        render: (_, r) =>
          targetId !== undefined && githubRunId !== undefined
            ? renderAnalysisCell(
                targetId,
                githubRunId,
                r.attempt,
                r.conclusion,
                r.analysis,
                onOpenAnalysis,
                onStartAnalysis, canAnalyze,
              )
            : '-',
      },
      {
        title: '链接',
        dataIndex: 'url',
        width: 90,
        render: (v: string | null) =>
          v ? (
            <Button size="small" type="link" href={v} target="_blank" icon={<LinkOutlined />}>
              GitHub
            </Button>
          ) : (
            '-'
          ),
      },
    ],
    [canAnalyze, githubRunId, onOpenAnalysis, onStartAnalysis, targetId],
  )

  return (
    <Modal
      title={`重跑记录 · #${attemptRun?.github_run_id ?? ''}`}
      open={!!attemptRun}
      onCancel={onClose}
      footer={null}
      width={1020}
      destroyOnHidden
    >
      <Table
        size="small"
        rowKey="attempt"
        loading={attemptsQuery.isFetching}
        dataSource={sortedAttempts}
        pagination={false}
        scroll={{ x: 760 }}
        columns={attemptColumns}
      />
    </Modal>
  )
})

export default function ImageBuildMonitor() {
  const can = usePermissions()
  const { message } = App.useApp()
  const canEdit = can('image.monitor.edit')
  const canDelete = can('image.monitor.delete')
  const canHandle = can('image.monitor.handle')
  const canSend = can('image.monitor.send')
  const canAnalyze = can('image.monitor.analyze')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [days, setDays] = useState(7)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<MonitorTarget | null>(null)
  const [runTarget, setRunTarget] = useState<MonitorTarget | null>(null)
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null)
  const [detailAlertId, setDetailAlertId] = useState<number | null>(null)
  const [attemptRun, setAttemptRun] = useState<{ github_run_id: number; run_attempt: number } | null>(null)
  const [analysisTarget, setAnalysisTarget] = useState<AnalysisTarget | null>(null)
  const [alertStatus, setAlertStatus] = useState<string | undefined>('unresolved')
  const [alertType, setAlertType] = useState<string | undefined>()
  const [alertPage, setAlertPage] = useState(1)
  const [alertPageSize, setAlertPageSize] = useState(5)
  const [expandedTargetIds, setExpandedTargetIds] = useState<Array<string | number | bigint>>([])
  const [alertDateRange, setAlertDateRange] = useState<
    [dayjs.Dayjs | null, dayjs.Dayjs | null] | null
  >(null)
  const [cronOpen, setCronOpen] = useState(false)
  const [cronInitialValue, setCronInitialValue] = useState('')
  const [emailOpen, setEmailOpen] = useState(false)
  const [form] = Form.useForm()
  const [emailForm] = Form.useForm()
  const targetKind = Form.useWatch('target_kind', form)

  const overviewQuery = useQuery({
    queryKey: ['image-build-monitor-overview', days],
    queryFn: () => getOverview(days),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const lineageQuery = useQuery({
    queryKey: ['image-build-monitor-lineage', days],
    queryFn: () => getLineage(days),
    refetchOnWindowFocus: true,
    refetchInterval: (query) => {
      const groups = query.state.data?.items ?? []
      const hasActive = groups.some((group) =>
        group.batches.some((batch) =>
          isActiveRunStatus(batch.build_run.status)
          || (batch.smoke_runs ?? []).some((smoke) => isActiveRunStatus(smoke.status)),
        ),
      )
      return hasActive ? 60_000 : 180_000
    },
  })
  const githubStatusQuery = useQuery({
    queryKey: ['image-build-monitor-github-status'],
    queryFn: getGithubStatus,
    staleTime: 60_000,
  })
  const targetsQuery = useQuery({
    queryKey: ['image-build-monitor-targets'],
    queryFn: listTargets,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const candidatesQuery = useQuery({
    queryKey: ['image-build-monitor-candidates'],
    queryFn: listCandidates,
  })
  const alertsQuery = useQuery({
    queryKey: ['image-build-monitor-alerts', alertStatus, alertType, alertPage, alertPageSize, alertDateRange],
    queryFn: () =>
      listAlerts({
        status: alertStatus,
        alert_type: alertType,
        start_time: alertDateRange?.[0]?.startOf('day').toISOString(),
        end_time: alertDateRange?.[1]?.endOf('day').toISOString(),
        page: alertPage,
        page_size: alertPageSize,
      }),
  })

  const startAnalysisMutation = useMutation({
    mutationFn: (vars: {
      targetId: number
      githubRunId: number
      attempt: number
      force?: boolean
    }) =>
      startRunAnalysis(vars.targetId, vars.githubRunId, vars.attempt, vars.force ?? false),
    onSuccess: (analysis, vars) => {
      setAnalysisTarget({
        targetId: vars.targetId,
        githubRunId: vars.githubRunId,
        attempt: vars.attempt,
      })
      message.success(
        analysis.status === 'completed' ? '已加载历史 AI 分析结果' : 'AI 分析已提交，后台处理中',
      )
      queryClient.invalidateQueries({ queryKey: ['image-build-monitor-runs'] })
      queryClient.invalidateQueries({ queryKey: ['image-build-monitor-run-attempts'] })
      queryClient.invalidateQueries({ queryKey: ['image-build-monitor-run-analysis'] })
    },
    onError: (e: Error) => message.error(`AI 分析提交失败：${e.message}`),
  })

  const { mutate: startAnalysisMutate } = startAnalysisMutation
  const handleStartAnalysis = useCallback(
    (vars: AnalysisTarget & { force?: boolean }) => { if (canAnalyze) startAnalysisMutate(vars) },
    [canAnalyze, startAnalysisMutate],
  )

  const refreshAll = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-overview'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-targets'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-candidates'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-alerts'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-github-status'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-lineage'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-archives'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-publication'] })
  }, [queryClient])

  const saveMutation = useMutation({
    mutationFn: async (values: TargetPayload & { id?: number }) => {
      const payload: TargetPayload = { ...values }
      delete (payload as { id?: number }).id
      if (editing) await updateTarget(editing.id, payload)
      else await createTarget(payload)
    },
    onSuccess: () => {
      message.success(editing ? '监控目标已更新' : '监控目标已创建')
      setModalOpen(false)
      setEditing(null)
      form.resetFields()
      refreshAll()
    },
    onError: (e: Error) => message.error(`保存失败：${e.message}`),
  })

  const checkMutation = useMutation({
    mutationFn: runCheck,
    onSuccess: (res) => {
      if (res.targets === 0) {
        message.warning('当前没有启用的监控目标，请先点击「新增监控」配置目标')
      } else {
        message.success(
          `检测完成：同步 ${res.synced_runs ?? 0} 条 GitHub 运行，新增 ${res.created} 条告警，通知 ${res.notified} 条，恢复 ${res.resolved} 条，新增归档 ${res.archives_created ?? 0} 条`,
        )
      }
      if (res.errors?.length) {
        message.warning(`部分目标同步失败：${res.errors.join('；')}`)
      }
      refreshAll()
    },
    onError: (e: Error) => message.error(`检测失败：${e.message}`),
  })

  const testEmailMutation = useMutation({
    mutationFn: sendTestEmail,
    onSuccess: (res) => {
      if (res.success) {
        message.success(`测试邮件已发送至 ${res.recipients.join(', ')}`)
        setEmailOpen(false)
        emailForm.resetFields()
      } else {
        message.error(`邮件发送失败：${res.error || '请检查 SMTP 配置'}`)
      }
    },
    onError: (e: Error) => message.error(`邮件发送失败：${e.message}`),
  })

  const actionMutation = useMutation({
    mutationFn: async ({ action, id }: { action: 'ack' | 'resolve' | 'renotify'; id: number }) => {
      if (action === 'ack') await ackAlert(id)
      else if (action === 'resolve') await resolveAlert(id)
      else await renotifyAlert(id)
    },
    onSuccess: (_, vars) => {
      message.success(
        vars.action === 'ack' ? '已标记为已知晓，告警仍保留在未恢复列表' : vars.action === 'resolve' ? '已标记恢复' : '已重新发送通知',
      )
      refreshAll()
    },
    onError: (e: Error) => message.error(`操作失败：${e.message}`),
  })

  const deleteMutation = useMutation({
    mutationFn: deleteTarget,
    onSuccess: () => {
      message.success('监控目标已删除')
      refreshAll()
    },
    onError: (e: Error) => message.error(`删除失败：${e.message}`),
  })

  const previewMutation = useMutation({
    mutationFn: (targetId?: number) => previewTestEmail({ target_id: targetId }),
    onSuccess: (res) => setPreview({ subject: res.subject, html: res.html }),
    onError: (e: Error) => message.error(`预览生成失败：${e.message}`),
  })

  const overview = overviewQuery.data
  const targets = useMemo(() => targetsQuery.data ?? [], [targetsQuery.data])
  const alerts = useMemo(() => alertsQuery.data?.items ?? [], [alertsQuery.data?.items])
  useEffect(() => {
    setExpandedTargetIds(
      targets
        .filter((target) => target.target_kind === 'build')
        .map((target) => target.id),
    )
  }, [targets])
  const targetTreeData = useMemo(() => {
    const byParent = new Map<number, MonitorTarget[]>()
    for (const target of targets) {
      if (target.target_kind === 'smoke' && target.parent_target_id) {
        const bucket = byParent.get(target.parent_target_id) ?? []
        bucket.push(target)
        byParent.set(target.parent_target_id, bucket)
      }
    }
    return targets
      .filter((target) => target.target_kind === 'build' || !target.parent_target_id)
      .map((target) => {
        const children = byParent.get(target.id)
        return children?.length ? { ...target, children } : target
      })
  }, [targets])
  const buildTargetOptions = useMemo(
    () =>
      targets
        .filter((target) => target.target_kind === 'build' && target.id !== editing?.id)
        .map((target) => ({
          value: target.id,
          label: `${target.repo_name} · ${target.workflow_name}`,
        })),
    [editing?.id, targets],
  )
  const emailTargetOptions = useMemo(
    () =>
      targets.map((t) => ({
        value: t.id,
        label: `${t.repo_name} · ${t.workflow_name}`,
      })),
    [targets],
  )

  const candidateOptions = useMemo(() => {
    const items = (candidatesQuery.data ?? []).filter(
      (c) => !c.already_monitored || c.id === editing?.release_workflow_id,
    )
    const groups = new Map<string, Array<{
      value: number
      searchText: string
      title: string
      label: ReactNode
    }>>()
    for (const c of items) {
      const repo = `${c.repo_owner}/${c.repo_name}`
      const shortPath = c.workflow_path.replace(/^\.github\/workflows\//, '')
      const option = {
        value: c.id,
        title: `${repo} · ${c.workflow_name} · ${c.workflow_path}`,
        searchText: `${repo} ${c.workflow_name} ${c.workflow_path} ${shortPath}`,
        label: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, maxWidth: '100%' }}>
            <span style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{c.workflow_name}</span>
            <span
              style={{
                color: 'var(--text-tertiary)',
                fontSize: 12,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {shortPath}
            </span>
          </span>
        ),
      }
      const bucket = groups.get(repo) ?? []
      bucket.push(option)
      groups.set(repo, bucket)
    }
    return Array.from(groups.entries()).map(([repo, options]) => ({
      label: (
        <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, color: 'var(--text-tertiary)' }}>
          <span>{repo}</span>
          <span>{options.length} 个 Workflow</span>
        </span>
      ),
      title: repo,
      options,
    }))
  }, [candidatesQuery.data, editing])

  const openCreate = useCallback(() => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({
      enabled: true,
      target_kind: 'build',
      parent_target_id: null,
      image_target: null,
      required_for_archive: true,
      timezone: 'Asia/Shanghai',
      grace_minutes: 30,
      lookback_days: 2,
      notify_emails: [],
      notify_on_failure: true,
      notify_on_missing: true,
      notify_on_stuck: true,
      notify_window_enabled: true,
      notify_window_start: '20:00',
      notify_window_end: '08:00',
      stuck_threshold_minutes: 180,
      cooldown_minutes: 60,
      auto_retry_enabled: false,
      auto_retry_max_attempts: 2,
      auto_retry_delay_minutes: 5,
    })
    setModalOpen(true)
  }, [form])

  const openRuns = useCallback((row: MonitorTarget) => {
    setRunTarget(row)
  }, [])

  const openEdit = useCallback((row: MonitorTarget) => {
    setEditing(row)
    form.setFieldsValue({
      release_workflow_id: row.release_workflow_id,
      enabled: row.enabled,
      target_kind: row.target_kind,
      parent_target_id: row.parent_target_id,
      image_target: row.image_target,
      required_for_archive: row.required_for_archive,
      schedule_cron: row.schedule_cron,
      timezone: row.timezone,
      grace_minutes: row.grace_minutes,
      lookback_days: row.lookback_days,
      notify_emails: row.notify_emails,
      notify_on_failure: row.notify_on_failure,
      notify_on_missing: row.notify_on_missing,
      notify_on_stuck: row.notify_on_stuck,
      notify_window_enabled: row.notify_window_enabled,
      notify_window_start: row.notify_window_start,
      notify_window_end: row.notify_window_end,
      stuck_threshold_minutes: row.stuck_threshold_minutes,
      cooldown_minutes: row.cooldown_minutes,
      auto_retry_enabled: row.auto_retry_enabled,
      auto_retry_max_attempts: row.auto_retry_max_attempts,
      auto_retry_delay_minutes: row.auto_retry_delay_minutes,
    })
    setModalOpen(true)
  }, [form])

  const openCronBuilder = useCallback(() => {
    const current = (form.getFieldValue('schedule_cron') as string | undefined) || ''
    setCronInitialValue(current)
    setCronOpen(true)
  }, [form])

  const applyCron = useCallback((cron: string) => {
    form.setFieldValue('schedule_cron', cron)
    setCronOpen(false)
  }, [form])

  const openEmailTest = useCallback(() => {
    const firstTarget = targets[0]
    emailForm.setFieldsValue({
      recipients: firstTarget?.notify_emails ?? [],
      target_id: firstTarget?.id,
    })
    setEmailOpen(true)
  }, [emailForm, targets])

  const { mutate: deleteTargetMutate } = deleteMutation
  const targetColumns: TableColumnsType<MonitorTarget> = useMemo(
    () => [
      {
        title: 'Workflow',
        key: 'workflow',
        render: (_, r) => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <Space size={6} wrap style={{ display: 'flex' }}>
              <span style={{ fontWeight: 600 }}>{r.workflow_name}</span>
              {r.target_kind === 'build' ? (
                <Tag color="blue">镜像构建</Tag>
              ) : (
                <Tag color="purple">
                  冒烟{r.image_target ? ` · ${r.image_target}` : ''}
                </Tag>
              )}
            </Space>
            <Text
              type="secondary"
              style={{ display: 'block', fontSize: 12, whiteSpace: 'nowrap' }}
            >
              {r.workflow_path}
            </Text>
          </div>
        ),
      },
      {
        title: '仓库',
        key: 'repo',
        render: (_, r) => `${r.repo_owner}/${r.repo_name}`,
      },
      {
        title: '期望调度',
        key: 'cron',
        render: (_, r) => (
          <div>
            <Tag color={r.schedule_cron ? 'processing' : 'default'}>{r.schedule_cron || '未配置'}</Tag>
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>容忍 {r.grace_minutes} 分钟 · {r.timezone}</div>
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
              监控窗口：{r.notify_window_enabled ? `${r.notify_window_start}-${r.notify_window_end}` : '全天'}
            </div>
          </div>
        ),
      },
      {
        title: '收件人',
        dataIndex: 'notify_emails',
        render: (v: string[]) =>
          v?.length ? (
            <Tooltip title={v.join(', ')}>
              <Tag icon={<MailOutlined />}>{v.length} 人</Tag>
            </Tooltip>
          ) : (
            <Text type="secondary">未配置</Text>
          ),
      },
      {
        title: '最近运行',
        key: 'latest',
        render: (_, r) => {
          if (!r.latest_run) return <Text type="secondary">暂无运行</Text>
          return (
            <div>
              <Tag color={RUN_STATUS_COLOR[r.latest_run.status || ''] || 'default'}>
                {RUN_STATUS_ZH[r.latest_run.status || ''] ?? r.latest_run.status ?? '-'}
              </Tag>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                {fmtTime(r.latest_run.created_at)} · {fmtDuration(r.latest_run.wall_duration)}
              </div>
            </div>
          )
        },
      },
      {
        title: '未恢复告警',
        dataIndex: 'open_alert_count',
        render: (v: number) => (
          <Tag color={v > 0 ? 'error' : 'success'} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {v}
          </Tag>
        ),
      },
      {
        title: '状态',
        dataIndex: 'enabled',
        render: (v: boolean, r) => (
          <Tooltip
            title={
              r.last_check_error
                ? `最近检测异常：${r.last_check_error}`
                : `最近成功：${fmtTime(r.last_check_success_at)}`
            }
          >
            <Tag color={r.last_check_error ? 'warning' : v ? 'success' : 'default'}>
              {r.last_check_error ? '检测异常' : v ? '监控中' : '已停用'}
            </Tag>
          </Tooltip>
        ),
      },
      {
        title: '操作',
        key: 'actions',
        render: (_, r) => (
          <Space size={4}>
            <Button size="small" type="link" icon={<HistoryOutlined />} onClick={() => openRuns(r)}>
              执行记录
            </Button>
            {canEdit && <Button size="small" type="link" icon={<EditOutlined />} onClick={() => openEdit(r)}>
              编辑
            </Button>}
            {canDelete && <Popconfirm
              title="删除后历史告警也会一并删除，确认？"
              onConfirm={() => deleteTargetMutate(r.id)}
            >
              <Button size="small" type="link" danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>}
          </Space>
        ),
      },
    ],
    [canEdit, canDelete, deleteTargetMutate, openEdit, openRuns],
  )

  const { mutate: alertActionMutate } = actionMutation
  const alertColumns: TableColumnsType<MonitorAlert> = useMemo(
    () => [
      {
        title: '类型',
        dataIndex: 'alert_type',
        width: 110,
        render: (v: string) => <Tag color={ALERT_TYPE_COLOR[v] || 'default'}>{ALERT_TYPE_ZH[v] || v}</Tag>,
      },
      {
        title: '级别',
        dataIndex: 'severity',
        width: 80,
        align: 'center',
        render: (v: string) => {
          const meta = SEVERITY_META[v] ?? {
            icon: <InfoCircleOutlined />,
            color: 'var(--text-tertiary)',
            label: v || '未知',
            desc: '未识别的告警级别',
          }
          return (
            <Tooltip title={`${meta.label}（${v || '-'}）：${meta.desc}`}>
              <span className={`severity-icon severity-${SEVERITY_META[v] ? v : 'unknown'}`}>
                {meta.icon}
              </span>
            </Tooltip>
          )
        },
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: (v: string) => <Tag color={STATUS_COLOR[v] || 'default'}>{STATUS_ZH[v] || v}</Tag>,
      },
      {
        title: 'Workflow',
        key: 'workflow',
        width: 280,
        ellipsis: { showTitle: true },
        render: (_, r) => (
          <div style={{ minWidth: 0 }}>
            <Tooltip title={r.workflow_name}>
              <div
                style={{
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {r.workflow_name}
              </div>
            </Tooltip>
            <div
              style={{
                fontSize: 12,
                color: 'var(--text-tertiary)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {r.repo_owner}/{r.repo_name}
            </div>
          </div>
        ),
      },
      {
        title: '告警内容',
        key: 'title',
        width: 100,
        align: 'center',
        render: (_, r) => (
          <Button
            size="small"
            type="link"
            icon={<InfoCircleOutlined />}
            onClick={() => setDetailAlertId(r.id)}
          >
            详情
          </Button>
        ),
      },
      {
        title: '首次发现',
        dataIndex: 'first_detected_at',
        width: 150,
        render: (v: string) => fmtTime(v),
      },
      {
        title: '通知',
        key: 'notification',
        width: 100,
        render: (_, r) => {
          if (!r.last_notified_at) return <Text type="secondary">未发送</Text>
          return r.notification_success ? (
            <Tooltip title={fmtTime(r.last_notified_at)}>
              <Tag color="success">已发送</Tag>
            </Tooltip>
          ) : (
            <Tooltip title={r.notification_error || '发送失败'}>
              <Tag color="error">失败</Tag>
            </Tooltip>
          )
        },
      },
      {
        title: '操作',
        key: 'actions',
        width: 280,
        render: (_, r) => (
          <Space size={2} className="image-build-alert-actions">
            {r.run_url && (
              <Button
                size="small"
                type="link"
                className="alert-action-run"
                style={{ color: 'var(--brand-600)' }}
                icon={<LinkOutlined />}
                href={r.run_url}
                target="_blank"
              >
                Run
              </Button>
            )}
            {canHandle && r.status === 'open' && (
              <Button
                size="small"
                type="link"
                className="alert-action-ack"
                style={{ color: 'var(--status-warning)' }}
                icon={<CheckOutlined />}
                onClick={() => alertActionMutate({ action: 'ack', id: r.id })}
              >
                已知晓
              </Button>
            )}
            {canHandle && r.status !== 'resolved' && (
              <Button
                size="small"
                type="link"
                className="alert-action-resolve"
                style={{ color: 'var(--status-success)' }}
                icon={<CheckCircleOutlined />}
                onClick={() => alertActionMutate({ action: 'resolve', id: r.id })}
              >
                恢复
              </Button>
            )}
            {canSend && <Button
              size="small"
              type="link"
              className="alert-action-renotify"
              style={{ color: 'var(--brand-600)' }}
              icon={<BellOutlined />}
              onClick={() => alertActionMutate({ action: 'renotify', id: r.id })}
            >
              重发
            </Button>}
          </Space>
        ),
      },
    ],
    [canHandle, canSend, alertActionMutate],
  )

  const handleCloseRunTarget = useCallback(() => setRunTarget(null), [])
  const handleCloseDetailAlert = useCallback(() => setDetailAlertId(null), [])
  const handleCloseCron = useCallback(() => setCronOpen(false), [])
  const handleCloseAnalysis = useCallback(() => setAnalysisTarget(null), [])
  const handleCloseAttemptRun = useCallback(() => setAttemptRun(null), [])

  return (
    <div>
      <style>{IMAGE_BUILD_MONITOR_STYLE}</style>
      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ fontSize: 12, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
          最近检测成功：{fmtTime(overview?.monitor_health?.last_success_at)}
          {overview?.monitor_health?.last_checked_at
            ? ` · 最近检测：${fmtTime(overview.monitor_health.last_checked_at)}`
            : ''}
        </div>
        <Space wrap>
          <Select
            aria-label="监控时间范围"
            value={days}
            style={{ width: 120 }}
            onChange={setDays}
            options={DAYS_OPTIONS}
          />
          <Button icon={<ReloadOutlined />} loading={overviewQuery.isRefetching} onClick={refreshAll}>刷新</Button>
          <Button
            icon={<PlayCircleOutlined />}
            disabled={!can('image.monitor.refresh')}
            loading={checkMutation.isPending}
            onClick={() => checkMutation.mutate()}
          >
            立即检测
          </Button>
          {canSend && <Button icon={<MailOutlined />} onClick={openEmailTest}>
            邮件测试
          </Button>}
          {canEdit && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新增监控
          </Button>}
        </Space>
      </div>

      {overviewQuery.isError && (
        <Alert type="error" showIcon style={{ marginBottom: 16 }} message="监控概览加载失败"
          action={<Button size="small" onClick={() => overviewQuery.refetch()}>重试</Button>} />
      )}
      {(overview?.monitor_health?.targets_with_error ?? 0) > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={`${overview?.monitor_health?.targets_with_error} 个监控目标最近检测异常`}
          description="请查看目标列表并检查 GitHub Token、网络或 SMTP 配置；检测任务本身仍会继续运行。"
        />
      )}

      {githubStatusQuery.data && !githubStatusQuery.data.ok && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={`GitHub 数据源不可用（${githubStatusQuery.data.mode}）`}
          description={`${githubStatusQuery.data.message}。请到「管理 → 系统配置 → 编辑 GitHub」更新有效 Token 后重试；否则「立即检测」只能基于本地已采集的历史数据。`}
        />
      )}

      {overview && overview.unresolved_alerts > 0 && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={`当前有 ${overview.unresolved_alerts} 条未恢复告警`}
          description="「已知晓」仅停止重复邮件提醒，告警仍会保留在列表；处理完成后请点击「恢复」关闭告警。"
        />
      )}

      {overview && (
        <section className="ws-kpi-band ws-kpi-band--cols-6" style={{ marginBottom: 20 }} aria-label="镜像构建监控核心指标">
          <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
            <span className="ws-kpi-label"><span className="ws-kpi-dot" />监控目标</span>
            <span className="ws-kpi-value">{overview.targets_total ?? 0}</span>
            <span className="ws-kpi-meta">启用 {overview.targets_enabled ?? 0}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
            <span className="ws-kpi-label"><span className="ws-kpi-dot" />近 {days} 天运行</span>
            <span className="ws-kpi-value">{overview.runs_total ?? 0}</span>
            <span className="ws-kpi-meta">全部触发</span>
          </div>
          <div className={`ws-kpi-item ${(overview.failed_runs ?? 0) > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--success ws-kpi-item--quiet'}`}>
            <span className="ws-kpi-label"><span className="ws-kpi-dot" />失败运行</span>
            <span className="ws-kpi-value">{overview.failed_runs ?? 0}</span>
            <span className="ws-kpi-meta">{(overview.failed_runs ?? 0) > 0 ? '需排查' : '运行健康'}</span>
          </div>
          <div className={`ws-kpi-item ${(overview.by_type?.missing ?? 0) > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--success ws-kpi-item--quiet'}`}>
            <span className="ws-kpi-label"><span className="ws-kpi-dot" />定时未触发</span>
            <span className="ws-kpi-value">{overview.by_type?.missing ?? 0}</span>
            <span className="ws-kpi-meta">{(overview.by_type?.missing ?? 0) > 0 ? '调度遗漏' : '调度正常'}</span>
          </div>
          <div className={`ws-kpi-item ${(overview.by_type?.stuck ?? 0) > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--success ws-kpi-item--quiet'}`}>
            <span className="ws-kpi-label"><span className="ws-kpi-dot" />执行卡住</span>
            <span className="ws-kpi-value">{overview.by_type?.stuck ?? 0}</span>
            <span className="ws-kpi-meta">{(overview.by_type?.stuck ?? 0) > 0 ? '超时风险' : '无卡顿'}</span>
          </div>
          <div className={`ws-kpi-item ${(overview.unresolved_alerts ?? 0) > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--success ws-kpi-item--quiet'}`}>
            <span className="ws-kpi-label"><span className="ws-kpi-dot" />未恢复告警</span>
            <span className="ws-kpi-value">{overview.unresolved_alerts ?? 0}</span>
            <span className="ws-kpi-meta">{(overview.unresolved_alerts ?? 0) > 0 ? '待处理' : '已清零'}</span>
          </div>
        </section>
      )}

      <RunStatusMatrixStrip
        days={days}
        lineageGroups={lineageQuery.data?.items ?? []}
        targets={targets}
        loading={lineageQuery.isLoading && targetsQuery.isLoading}
        onSelectTarget={openRuns}
      />

      <Card
        size="small"
        title="监控目标"
        style={{ marginBottom: 20 }}
        extra={<Button size="small" icon={<ReloadOutlined />} loading={targetsQuery.isRefetching} disabled={targetsQuery.isLoading} onClick={() => targetsQuery.refetch()}>刷新</Button>}
      >
        <Table
          rowKey="id"
          size="small"
          loading={targetsQuery.isLoading}
          locale={{ emptyText: targetsQuery.isError ? '监控目标加载失败，请点击刷新' : '暂无监控目标' }}
          columns={targetColumns}
          dataSource={targetTreeData}
          pagination={false}
          expandable={{
            expandedRowKeys: expandedTargetIds,
            onExpandedRowsChange: (keys) => setExpandedTargetIds([...keys]),
          }}
          scroll={{ x: 1100 }}
        />
        {targetsQuery.isSuccess && targets.length === 0 && (
          <Alert
            style={{ marginTop: 12 }}
            type="info"
            showIcon
            message="尚未配置监控目标"
            description="候选 Workflow 来自「发布件管理」已注册的 Release Workflow。请先在发布件管理中同步目标仓库的 Workflow，再回到本页新增监控。"
          />
        )}
      </Card>

      <Card
        className="workspace-wrap-head"
        size="small"
        title={
          <Space size={6}>
            <span>{alertsQuery.data ? `告警列表（${alertsQuery.data.total}）` : '告警列表'}</span>
            <Tooltip
              placement="bottomLeft"
              color="var(--surface-raised)"
              overlayStyle={{ maxWidth: 420 }}
              overlayInnerStyle={{
                color: 'var(--text-primary)',
                border: '1px solid var(--border-subtle)',
              }}
              title={
                <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--text-primary)' }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>告警操作说明</div>
                  <div>
                    <strong style={{ color: 'var(--status-warning)' }}>已知晓</strong>
                    ：停止重复邮件提醒，告警仍保留在列表；问题处理完成后请点击「恢复」关闭。
                  </div>
                  <div>
                    <strong style={{ color: 'var(--status-success)' }}>恢复</strong>
                    ：确认问题已处理完成，关闭该告警。
                  </div>
                  <div>
                    <strong style={{ color: 'var(--brand-600)' }}>重发</strong>
                    ：重新发送该告警的邮件通知。
                  </div>
                  <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--border-subtle)' }}>
                    <strong>级别</strong>：红色图标为严重（执行失败 / 定时未触发）；橙色图标为警告（执行长时间卡住）。
                  </div>
                </div>
              }
            >
              <BulbOutlined className="help-tip-icon" />
            </Tooltip>
          </Space>
        }
        extra={
          <Space wrap>
            <DatePicker.RangePicker
              value={alertDateRange}
              onChange={(range) => {
                setAlertDateRange(range as [dayjs.Dayjs | null, dayjs.Dayjs | null] | null)
                setAlertPage(1)
              }}
              allowClear
              placeholder={['开始日期', '结束日期']}
            />
            <Select
              allowClear
              placeholder="告警类型"
              style={{ width: 140 }}
              value={alertType}
              onChange={(value) => {
                setAlertType(value)
                setAlertPage(1)
              }}
              options={ALERT_TYPE_OPTIONS}
            />
            <Select
              allowClear
              placeholder="状态"
              style={{ width: 120 }}
              value={alertStatus}
              onChange={(value) => {
                setAlertStatus(value)
                setAlertPage(1)
              }}
              options={STATUS_OPTIONS}
            />
            <Button size="small" icon={<ReloadOutlined />} loading={alertsQuery.isRefetching} disabled={alertsQuery.isLoading} onClick={() => alertsQuery.refetch()}>刷新</Button>
          </Space>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={alertsQuery.isLoading}
          locale={{ emptyText: alertsQuery.isError ? '告警列表加载失败，请点击刷新' : '暂无告警' }}
          columns={alertColumns}
          dataSource={alerts}
          pagination={false}
          scroll={{ x: 1260 }}
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 12, marginTop: 12 }}>
          <Pagination
            current={alertPage}
            pageSize={alertPageSize}
            total={alertsQuery.data?.total ?? 0}
            showSizeChanger={false}
            showTotal={(total) => `共 ${total} 条`}
            onChange={(page) => setAlertPage(page)}
          />
          <Select
            style={{ width: 100 }}
            value={alertPageSize}
            showSearch={false}
            options={ALERT_PAGE_SIZE_OPTIONS}
            onChange={(value) => {
              setAlertPageSize(Number(value))
              setAlertPage(1)
            }}
          />
        </div>
      </Card>

      <Modal
        title={
          <Space size={10}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 32,
                height: 32,
                borderRadius: 8,
                background: 'var(--brand-50)',
                color: 'var(--brand-600)',
              }}
            >
              {editing ? <EditOutlined /> : <PlusOutlined />}
            </span>
            <span>
              <div style={{ fontSize: 16, fontWeight: 600 }}>
                {editing ? '编辑监控目标' : '新增监控目标'}
              </div>
              <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-tertiary)' }}>
                选择要监控的 Workflow，并配置调度与告警通知
              </div>
            </span>
          </Space>
        }
        open={canEdit && modalOpen}
        onCancel={() => {
          setModalOpen(false)
          setEditing(null)
        }}
        onOk={() => form.submit()}
        okText={editing ? '保存' : '创建'}
        cancelText="取消"
        confirmLoading={saveMutation.isPending}
        width={880}
        styles={{ body: { overflowX: 'hidden' } }}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0 14px' }}>
            <span style={{ width: 3, height: 14, borderRadius: 2, background: 'var(--brand-600)' }} />
            <Text strong>基础配置</Text>
          </div>
          <Form.Item
            name="release_workflow_id"
            label="目标 Workflow"
            rules={[{ required: true, message: '请选择要监控的 Workflow' }]}
            extra="支持按 Workflow 名称、文件名或仓库搜索"
          >
            <Select
              showSearch
              size="large"
              options={candidateOptions}
              placeholder="搜索 Workflow 名称或文件路径"
              listHeight={360}
              filterOption={(input, option) => {
                const searchText = (option as unknown as { searchText?: string } | undefined)?.searchText
                return String(searchText ?? '').toLowerCase().includes(input.trim().toLowerCase())
              }}
            />
          </Form.Item>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0 14px' }}>
            <span style={{ width: 3, height: 14, borderRadius: 2, background: 'var(--brand-600)' }} />
            <Text strong>配套关系</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              镜像构建为上级，Nightly 冒烟流程作为下级参与归档判定
            </Text>
          </div>
          <Row gutter={16}>
            <Col span={targetKind === 'smoke' ? 8 : 12}>
              <Form.Item name="target_kind" label="监控类型" rules={[{ required: true }]}>
                <Select
                  options={[
                    { value: 'build', label: '镜像构建（上级目标）' },
                    { value: 'smoke', label: 'Nightly 冒烟（下级目标）' },
                  ]}
                />
              </Form.Item>
            </Col>
            {targetKind === 'smoke' && (
              <>
                <Col span={8}>
                  <Form.Item
                    name="parent_target_id"
                    label="所属镜像构建目标"
                    rules={[{ required: true, message: '请选择所属镜像构建目标' }]}
                  >
                    <Select
                      showSearch
                      optionFilterProp="label"
                      options={buildTargetOptions}
                      placeholder="选择上级镜像构建监控"
                    />
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item
                    name="image_target"
                    label="对应镜像芯片"
                    rules={[{ required: true, message: '请选择对应的镜像芯片' }]}
                  >
                    <Select
                      options={[
                        { value: 'a2', label: 'A2 / 910B' },
                        { value: 'a3', label: 'A3（含 560T）' },
                        { value: '310p', label: '310P' },
                        { value: 'a5', label: 'A5 / 950' },
                      ]}
                    />
                  </Form.Item>
                </Col>
              </>
            )}
          </Row>
          {targetKind === 'smoke' && (
            <Form.Item
              name="required_for_archive"
              label="参与归档判定"
              valuePropName="checked"
              tooltip="开启后，该冒烟流程必须成功，才会归档当日镜像版本"
              style={{ marginBottom: 14 }}
            >
              <Switch />
            </Form.Item>
          )}
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="schedule_cron"
                label="期望调度 Cron"
                tooltip="5 段 cron，例如 0 2 * * *；留空则不做未触发检测"
              >
                <Input
                  placeholder="0 2 * * *"
                  addonAfter={
                    <Button type="link" size="small" style={{ padding: 0 }} onClick={openCronBuilder}>
                      可视化
                    </Button>
                  }
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="timezone" label="时区">
                <Select
                  options={[
                    { value: 'Asia/Shanghai', label: 'Asia/Shanghai' },
                    { value: 'UTC', label: 'UTC' },
                  ]}
                />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="grace_minutes" label="调度容忍窗口（分钟）">
                <InputNumber min={0} max={1440} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="lookback_days" label="回溯天数">
                <InputNumber min={1} max={30} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="stuck_threshold_minutes" label="卡住阈值（分钟）">
                <InputNumber min={5} max={2880} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '8px 0 14px' }}>
            <span style={{ width: 3, height: 14, borderRadius: 2, background: 'var(--brand-600)' }} />
            <Text strong>自动重试</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              失败后自动重跑失败的矩阵 Job，达到上限后再发送失败告警
            </Text>
          </div>
          <Row gutter={16}>
            <Col span={8}>
              <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '10px 12px', background: 'var(--surface-subtle)' }}>
                <Form.Item name="auto_retry_enabled" label="启用自动重试" valuePropName="checked" style={{ marginBottom: 0 }}>
                  <Switch />
                </Form.Item>
              </div>
            </Col>
            <Col span={8}>
              <Form.Item name="auto_retry_max_attempts" label="最大自动重试次数">
                <InputNumber min={0} max={5} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="auto_retry_delay_minutes" label="重试等待（分钟）">
                <InputNumber min={0} max={1440} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '8px 0 14px' }}>
            <span style={{ width: 3, height: 14, borderRadius: 2, background: 'var(--brand-600)' }} />
            <Text strong>通知设置</Text>
          </div>
          <Form.Item
            name="notify_emails"
            label="通知邮箱"
            extra="输入邮箱后回车，可添加多个"
          >
            <Select mode="tags" tokenSeparators={[',', ';', ' ']} placeholder="例如：owner@example.com" />
          </Form.Item>
          <Row gutter={16}>
            <Col span={8}>
              <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '10px 12px', background: 'var(--surface-subtle)' }}>
                <Form.Item name="notify_on_failure" label="失败通知" valuePropName="checked" style={{ marginBottom: 0 }}>
                  <Switch />
                </Form.Item>
              </div>
            </Col>
            <Col span={8}>
              <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '10px 12px', background: 'var(--surface-subtle)' }}>
                <Form.Item name="notify_on_missing" label="未触发通知" valuePropName="checked" style={{ marginBottom: 0 }}>
                  <Switch />
                </Form.Item>
              </div>
            </Col>
            <Col span={8}>
              <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '10px 12px', background: 'var(--surface-subtle)' }}>
                <Form.Item name="notify_on_stuck" label="卡住通知" valuePropName="checked" style={{ marginBottom: 0 }}>
                  <Switch />
                </Form.Item>
              </div>
            </Col>
          </Row>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '18px 0 14px' }}>
            <span style={{ width: 3, height: 14, borderRadius: 2, background: 'var(--status-warning)' }} />
            <Text strong>监控时间窗口</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              仅统计窗口内启动的运行，默认晚 20:00 至次日 08:00
            </Text>
          </div>
          <Row gutter={16} align="middle">
            <Col span={8}>
              <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '10px 12px', background: 'var(--surface-subtle)' }}>
                <Form.Item name="notify_window_enabled" label="启用时间窗口" valuePropName="checked" style={{ marginBottom: 0 }}>
                  <Switch />
                </Form.Item>
              </div>
            </Col>
            <Col span={8}>
              <Form.Item
                name="notify_window_start"
                label="窗口开始"
                rules={[{ pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: '格式 HH:MM' }]}
              >
                <Input placeholder="20:00" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="notify_window_end"
                label="窗口结束"
                rules={[{ pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: '格式 HH:MM' }]}
              >
                <Input placeholder="08:00" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16} style={{ marginTop: 16 }}>
            <Col span={12}>
              <Form.Item
                name="cooldown_minutes"
                label="重复提醒间隔（分钟）"
                tooltip="同一条未恢复告警超过该时间后会再次邮件提醒"
              >
                <InputNumber min={5} max={10080} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '10px 12px', background: 'var(--surface-subtle)' }}>
                <Form.Item name="enabled" label="启用监控" valuePropName="checked" style={{ marginBottom: 0 }}>
                  <Switch />
                </Form.Item>
              </div>
            </Col>
          </Row>
        </Form>
      </Modal>

      <TargetRunsDrawer
        runTarget={runTarget}
        onClose={handleCloseRunTarget}
        onOpenAttempts={setAttemptRun}
        onOpenAnalysis={setAnalysisTarget}
        onStartAnalysis={handleStartAnalysis}
        onRefreshParent={refreshAll}
      />

      <AlertDetailDrawer
        detailAlertId={detailAlertId}
        onClose={handleCloseDetailAlert}
      />

      <CronBuilderModal
        open={canEdit && cronOpen}
        initialCron={cronInitialValue}
        onCancel={handleCloseCron}
        onApply={applyCron}
      />

      <Modal
        title="发送测试告警邮件"
        open={canSend && emailOpen}
        onCancel={() => setEmailOpen(false)}
        onOk={() => emailForm.submit()}
        confirmLoading={testEmailMutation.isPending}
        okText="发送测试邮件"
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="将使用数据库中已配置的 SMTP 服务发送一封真实邮件，内容与正式告警模板一致。"
          description={
            <span>
              若发送失败提示「SMTP 未配置」，请先完成 SMTP 参数配置。
              {can('notify.read') && <Typography.Link onClick={() => navigate('/admin/notifications')}>
                前往通知服务配置
              </Typography.Link>}
            </span>
          }
        />
        <Form
          form={emailForm}
          layout="vertical"
          onFinish={(values) => testEmailMutation.mutate(values)}
        >
          <Form.Item
            name="recipients"
            label="收件人"
            rules={[{ required: true, message: '请填写至少一个邮箱' }]}
          >
            <Select mode="tags" tokenSeparators={[',', ';', ' ']} placeholder="输入邮箱后回车" />
          </Form.Item>
          <Form.Item name="target_id" label="邮件中的 Workflow（可选）">
            <Select
              allowClear
              options={emailTargetOptions}
              placeholder="不选择则使用默认仓库信息"
            />
          </Form.Item>
        </Form>
        <Button
          icon={<InfoCircleOutlined />}
          disabled={!can('image.monitor.preview')}
          loading={previewMutation.isPending}
          onClick={() => previewMutation.mutate(emailForm.getFieldValue('target_id'))}
        >
          预览邮件样式（不发送）
        </Button>
      </Modal>

      <Modal
        title={preview?.subject || '邮件样式预览'}
        open={can('image.monitor.preview') && !!preview}
        onCancel={() => setPreview(null)}
        footer={null}
        width={1000}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="以下为示例数据渲染的邮件正文，实际发送时会替换为当前告警数据。"
        />
        <iframe
          title="email-preview"
          srcDoc={preview?.html || ''}
          style={{
            width: '100%',
            height: 620,
            border: '1px solid var(--border-subtle)',
            borderRadius: 8,
            background: 'var(--surface-subtle)',
          }}
          sandbox=""
        />
      </Modal>

      <RunAnalysisModal
        analysisTarget={analysisTarget}
        onClose={handleCloseAnalysis}
        isStarting={startAnalysisMutation.isPending}
        onRetry={handleStartAnalysis}
      />

      <RunAttemptsModal
        targetId={runTarget?.id}
        attemptRun={attemptRun}
        onClose={handleCloseAttemptRun}
        onOpenAnalysis={setAnalysisTarget}
        onStartAnalysis={handleStartAnalysis}
      />
    </div>
  )
}
