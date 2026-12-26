import React, { useEffect, useState } from 'react'
import { Button, Typography } from 'antd'
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  RedoOutlined,
} from '@ant-design/icons'
import { LoadingRing } from './LoadingFeedback'
import type { FailureAnalysis } from '../services/failureAnalysis'

const { Text } = Typography

export interface CIAgentTraceEvent {
  [key: string]: unknown
  kind?: string
  time?: string
  step?: number
  turn?: number
  tool?: string
  tool_name?: string
  callId?: string
  detail?: string
  failed?: boolean
  retry?: number
  maxRetries?: number
  phase?: string
  status?: string
  error?: string
}

type ActivityState = 'done' | 'working' | 'retry' | 'failed' | 'recorded'

interface ActivityRow {
  key: string
  label: string
  detail?: string
  time?: string
  state: ActivityState
}

const TOOL_LABELS: Record<string, string> = {
  mcp__ci_evidence__get_ci_job_context: '读取 Job 与步骤信息',
  mcp__ci_evidence__search_ci_job_log: '检索 Job 日志',
  mcp__ci_evidence__list_ci_run_jobs: '查看同轮次其他 Job',
  mcp__ci_evidence__list_ci_run_artifacts: '查询运行 Artifact 产物',
  mcp__ci_evidence__read_ci_artifact: '读取 Artifact 日志',
  mcp__ci_evidence__get_nightly_case_config: '查询 Nightly 用例配置',
  mcp__ci_evidence__read_ci_repository: '查阅代码仓提交与文件',
  get_ci_job_context: '读取 Job 与步骤信息',
  search_ci_job_log: '检索 Job 日志',
  list_ci_run_jobs: '查看同轮次其他 Job',
  list_ci_run_artifacts: '查询运行 Artifact 产物',
  read_ci_artifact: '读取 Artifact 日志',
  get_nightly_case_config: '查询 Nightly 用例配置',
  read_ci_repository: '查阅代码仓提交与文件',
}

const PHASE_LABELS: Record<string, string> = {
  queued: '排队中，等待后台领取',
  preparing_context: '正在拉取 Job 日志与运行上下文',
  dsh: '模型分析中',
  investigating: '正在调用只读工具调查证据',
  reporting: '正在整理分析报告',
  completed: '分析已完成',
  failed: '分析失败',
}

function resolveToolLabel(rawTool?: string): string {
  if (!rawTool) return '调用分析工具'
  if (TOOL_LABELS[rawTool]) return TOOL_LABELS[rawTool]
  const shortName = rawTool.split('__').pop() || rawTool
  return TOOL_LABELS[shortName] || shortName
}

function parseTraceEvents(analysis: FailureAnalysis): CIAgentTraceEvent[] {
  if (!Array.isArray(analysis.agent_trace)) return []
  return analysis.agent_trace.filter((item): item is CIAgentTraceEvent => Boolean(item && typeof item === 'object'))
}

function collectActivities(events: CIAgentTraceEvent[], active: boolean): ActivityRow[] {
  const rows: ActivityRow[] = []
  const pending = new Map<string, ActivityRow>()

  events.forEach((event, idx) => {
    const kind = event.kind || ''
    if (kind === 'stage' && event.detail) {
      rows.push({
        key: `stage-${idx}-${event.time || ''}`,
        label: event.detail,
        time: event.time,
        state: 'done',
      })
    } else if (kind === 'tool/call') {
      const row: ActivityRow = {
        key: event.callId || `tool-${idx}-${event.time || ''}`,
        label: resolveToolLabel(event.tool || event.tool_name),
        detail: event.detail,
        time: event.time,
        state: active ? 'working' : 'recorded',
      }
      rows.push(row)
      if (event.callId) pending.set(event.callId, row)
    } else if (kind === 'tool/result' && event.callId) {
      const row = pending.get(event.callId)
      if (row) {
        row.state = event.failed ? 'failed' : 'done'
        pending.delete(event.callId)
      }
    } else if (kind === 'llm/retry') {
      const retryText = event.retry != null && event.maxRetries != null
        ? `模型请求重试（${event.retry}/${event.maxRetries}）`
        : '模型请求重试中'
      rows.push({
        key: `retry-${idx}-${event.time || ''}`,
        label: retryText,
        detail: event.detail,
        time: event.time,
        state: 'retry',
      })
    } else if (!kind && (event.tool || event.tool_name)) {
      rows.push({
        key: `legacy-${idx}`,
        label: resolveToolLabel(event.tool || event.tool_name),
        detail: event.error || event.phase,
        time: event.time,
        state: event.error ? 'failed' : 'done',
      })
    }
  })

  if (!active) {
    for (const row of pending.values()) {
      row.state = 'recorded'
    }
  }
  return rows
}

export function getAnalysisProgressSummary(analysis: FailureAnalysis): {
  label: string
  detail?: string
  stepCount: number
} {
  const events = parseTraceEvents(analysis)
  const stepCount = events.filter((e) => e.kind === 'step/start').length || Number(analysis.agent_steps || 0)
  const last = events[events.length - 1]

  if (analysis.analysis_status === 'completed') {
    return { label: '分析已完成', stepCount }
  }
  if (analysis.analysis_status === 'reused') {
    return { label: '复用历史分析', stepCount }
  }
  if (analysis.analysis_status === 'failed') {
    return { label: '分析失败', detail: analysis.error_message || undefined, stepCount }
  }
  if (analysis.analysis_status === 'cancelled') {
    return { label: '已取消', stepCount }
  }

  if (analysis.analysis_phase === 'queued' && events.length === 0) {
    return { label: '排队中，等待后台领取', stepCount }
  }
  if (last?.kind === 'tool/call') {
    return {
      label: resolveToolLabel(last.tool || last.tool_name),
      detail: last.detail,
      stepCount,
    }
  }
  if (last?.kind === 'step/start') {
    const stepNo = last.step != null ? last.step : stepCount
    return {
      label: stepNo > 0 ? `模型推理中 · 第 ${stepNo} 步` : '模型推理中',
      stepCount,
    }
  }
  if (last?.kind === 'llm/retry') {
    return {
      label: last.retry != null && last.maxRetries != null
        ? `模型重试中 (${last.retry}/${last.maxRetries})`
        : '模型重试中',
      detail: last.detail,
      stepCount,
    }
  }
  if (last?.kind === 'turn/end') {
    return { label: '正在整理分析报告', stepCount }
  }
  if (last?.kind === 'stage' && last.detail) {
    return { label: last.detail, stepCount }
  }
  const phaseLabel = analysis.analysis_phase ? PHASE_LABELS[analysis.analysis_phase] : undefined
  return { label: phaseLabel || '分析进行中', stepCount }
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`
}

function formatShortTime(iso?: string): string {
  if (!iso) return ''
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return ''
  return new Date(parsed).toLocaleTimeString('zh-CN', { hour12: false })
}

const STATE_ICONS: Record<ActivityState, React.ReactNode> = {
  done: <CheckCircleOutlined style={{ color: 'var(--status-success)' }} />,
  working: (
    <span style={{ color: 'var(--info-text, var(--status-info))', display: 'inline-flex', alignItems: 'center' }}>
      <LoadingRing />
    </span>
  ),
  retry: <RedoOutlined style={{ color: 'var(--status-warning)' }} />,
  failed: <CloseCircleOutlined style={{ color: 'var(--status-danger)' }} />,
  recorded: <ClockCircleOutlined style={{ color: 'var(--text-tertiary)' }} />,
}

const VISIBLE_LIMIT = 6

export const CIAnalysisProgressPanel: React.FC<{ analysis: FailureAnalysis }> = ({ analysis }) => {
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const active = analysis.analysis_status === 'analyzing'

  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])

  const events = parseTraceEvents(analysis)
  const rows = collectActivities(events, active)
  const summary = getAnalysisProgressSummary(analysis)
  const last = events[events.length - 1]
  const startTs = events[0]?.time
    ? Date.parse(events[0].time)
    : analysis.created_at
      ? Date.parse(analysis.created_at)
      : NaN
  const endTs = active
    ? now
    : last?.time
      ? Date.parse(last.time)
      : analysis.updated_at
        ? Date.parse(analysis.updated_at)
        : NaN
  const elapsedMs = Number.isFinite(startTs) && Number.isFinite(endTs) ? endTs - startTs : NaN
  const elapsedText = analysis.generation_time_seconds != null && !active
    ? formatDuration(analysis.generation_time_seconds * 1000)
    : Number.isFinite(elapsedMs)
      ? formatDuration(elapsedMs)
      : ''

  const statusIcon = analysis.analysis_status === 'completed' || analysis.analysis_status === 'reused'
    ? STATE_ICONS.done
    : analysis.analysis_status === 'failed'
      ? STATE_ICONS.failed
      : analysis.analysis_status === 'cancelled'
        ? STATE_ICONS.recorded
        : analysis.analysis_phase === 'queued' && events.length === 0
          ? STATE_ICONS.recorded
          : STATE_ICONS.working

  const visibleRows = expanded ? rows : rows.slice(-VISIBLE_LIMIT)
  const bannerSurface = active
    ? { background: 'var(--info-surface)', borderColor: 'var(--info-border)' }
    : analysis.analysis_status === 'failed'
      ? { background: 'var(--danger-surface)', borderColor: 'var(--danger-border)' }
      : analysis.analysis_status === 'cancelled'
        ? { background: 'var(--surface-sunken)', borderColor: 'var(--hairline, var(--border-subtle))' }
        : { background: 'var(--success-surface)', borderColor: 'var(--success-border)' }

  return (
    <div
      style={{
        border: '1px solid var(--hairline, var(--border-subtle))',
        borderRadius: 8,
        padding: '12px 16px',
        background: 'var(--surface-subtle)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <Text strong>分析进展</Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {[analysis.llm_model, elapsedText ? `耗时 ${elapsedText}` : ''].filter(Boolean).join(' · ')}
        </Text>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 12px',
          borderRadius: 6,
          background: bannerSurface.background,
          border: `1px solid ${bannerSurface.borderColor}`,
          marginBottom: rows.length > 0 ? 10 : 0,
        }}
      >
        {statusIcon}
        <span style={{ fontWeight: 500 }}>{summary.label}</span>
        {summary.detail && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            · {summary.detail}
          </Text>
        )}
        {active && last?.time && (
          <Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>
            最近更新 {formatShortTime(last.time)}
          </Text>
        )}
      </div>

      {rows.length > 0 && (
        <ol
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          {visibleRows.map((row) => (
            <li
              key={row.key}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: 13,
                padding: '4px 6px',
                borderRadius: 4,
                background: row.state === 'working' ? 'var(--info-surface)' : 'transparent',
              }}
            >
              <span style={{ marginTop: 2 }}>{STATE_ICONS[row.state]}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div>
                  <span>{row.label}</span>
                  {row.state === 'failed' && <Text type="danger"> · 调用失败</Text>}
                </div>
                {row.detail && (
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', wordBreak: 'break-word' }}>
                    {row.detail}
                  </Text>
                )}
              </div>
              {row.time && (
                <Text type="secondary" style={{ fontSize: 12, flexShrink: 0 }}>
                  {formatShortTime(row.time)}
                </Text>
              )}
            </li>
          ))}
        </ol>
      )}

      {rows.length > VISIBLE_LIMIT && (
        <div style={{ marginTop: 6 }}>
          <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setExpanded((prev) => !prev)}>
            {expanded ? '收起过程' : `展开全部 ${rows.length} 条记录`}
          </Button>
        </div>
      )}
    </div>
  )
}
