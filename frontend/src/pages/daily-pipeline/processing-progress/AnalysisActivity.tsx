import { useEffect, useState } from 'react'
import { Button } from 'antd'
import { CheckCircleOutlined, ClockCircleOutlined, CloseCircleOutlined, LoadingOutlined, RedoOutlined } from '@ant-design/icons'
import type { AdviceTurn } from '../../../services/dailyAnalysis'

type Event = AdviceTurn['events'][number]
type ActivityState = 'done' | 'working' | 'retry' | 'failed' | 'recorded'
type Activity = { event: Event; label: string; state: ActivityState }

const toolNames: Record<string, string> = {
  mcp__daily__get_daily_job_context: '读取 Job 和执行步骤',
  mcp__daily__search_daily_job_log: '检索 Job 日志',
  mcp__daily__read_repository: '查阅仓库代码和提交',
}
const icons = {
  done: CheckCircleOutlined, working: LoadingOutlined, retry: RedoOutlined,
  failed: CloseCircleOutlined, recorded: ClockCircleOutlined,
}
const visibleCount = 4

export function retryLabel(event: Event) {
  return event.retry != null ? `模型重试（${event.retry}${event.maxRetries ? '/' + event.maxRetries : ''}）` : '模型重试'
}

function collectActivities(events: Event[], active: boolean) {
  const rows: Activity[] = []
  const pending = new Map<string, Activity>()
  for (const event of events) {
    if (event.kind === 'tool/call') {
      const row: Activity = { event, label: toolNames[event.tool || ''] || event.tool || '调用工具',
        state: active ? 'working' : 'recorded' }
      rows.push(row)
      if (event.callId) pending.set(event.callId, row)
    } else if (event.kind === 'tool/result' && event.callId) {
      const row = pending.get(event.callId)
      if (row) row.state = event.failed ? 'failed' : 'done'
      pending.delete(event.callId)
    } else if (event.kind === 'llm/retry') {
      rows.push({ event, label: retryLabel(event), state: 'retry' })
    } else if (event.kind === 'recovered') {
      for (const row of pending.values()) row.state = 'recorded'
      pending.clear()
      rows.push({ event, label: 'Worker 已重新接手分析', state: 'recorded' })
    } else if (event.kind === 'stage' && event.detail === '[Daily localization] started') {
      rows.push({ event, label: '开始定位候选 PR', state: 'recorded' })
    }
  }
  return rows
}

function activityLabel(turn: AdviceTurn, last?: Event) {
  if (turn.status === 'pending') return '排队中，等待后台领取'
  if (turn.status === 'completed') return '分析已完成'
  if (turn.status === 'failed') return '分析失败'
  if (last?.kind === 'step/start') return `等待模型响应${last.step != null ? ' · 第 ' + last.step + ' 步' : ''}`
  if (last?.kind === 'llm/retry') return retryLabel(last)
  if (last?.kind === 'tool/call') return toolNames[last.tool || ''] || '正在调用工具'
  if (last?.kind === 'turn/end') return '正在整理分析结果'
  return last ? '分析中' : '正在启动分析会话'
}

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`
}

export default function AnalysisActivity({ turn }: { turn: AdviceTurn }) {
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(Date.now)
  const active = turn.status === 'pending' || turn.status === 'running'
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])

  const events = turn.events || []
  const rows = collectActivities(events, active)
  const last = events[events.length - 1]
  const end = active ? now : last ? Date.parse(last.time) : NaN
  const elapsed = end - Date.parse(turn.createdAt)
  const StatusIcon = icons[turn.status === 'completed' ? 'done' : turn.status === 'failed' ? 'failed' : turn.status === 'pending' ? 'recorded' : 'working']
  return <section className="daily-agent-activity" aria-label="分析过程">
    <div className="daily-agent-activity-header">
      <strong>分析过程</strong>
      <span>{[turn.model, Number.isFinite(elapsed) && duration(elapsed)].filter(Boolean).join(' · ')}</span>
    </div>
    <div className={`daily-agent-activity-status is-${turn.status}`} role="status">
      <StatusIcon aria-hidden /> {activityLabel(turn, last)}
    </div>
    {active && last && <small className="daily-agent-last-event">
      最近更新 <time dateTime={last.time}>{new Date(last.time).toLocaleTimeString('zh-CN', { hour12: false })}</time>
    </small>}
    {rows.length > 0 && <ol className="daily-agent-steps" aria-label="工具调用与分析事件">
      {(expanded ? rows : rows.slice(-visibleCount)).map(({ event, label, state }, index) => {
        const Icon = icons[state]
        return <li key={event.callId || event.time + index} className={`is-${state}`}>
          <Icon aria-hidden />
          <div><span>{label}{state === 'failed' && ' · 调用失败'}</span>
            {event.detail && event.kind !== 'stage' && <small>{event.detail}</small>}
          </div>
          <time dateTime={event.time}>{new Date(event.time).toLocaleTimeString('zh-CN', { hour12: false })}</time>
        </li>
      })}
    </ol>}
    {rows.length > visibleCount && <Button type="link" size="small" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '收起过程' : `展开全部 ${rows.length} 条记录`}</Button>}
  </section>
}
