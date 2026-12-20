import { useEffect, useState, type ReactNode } from 'react'
import { Button, Space, Tag, Typography } from 'antd'
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  DownOutlined,
  LoadingOutlined,
  RedoOutlined,
  UpOutlined,
} from '@ant-design/icons'
import type { FailureAnalysis } from '../services/failureAnalysis'
import {
  EVIDENCE_KINDS,
  HEADING_PREFIX_RE,
  collectActivities,
  currentActivityLabel,
  formatClock,
  formatDuration,
  parseEvents,
  type ActivityState,
  type StructuredComparison,
  type StructuredEvidence,
} from './ciAnalysisHelpers'

const { Text } = Typography

const STATE_ICONS = {
  done: CheckCircleOutlined,
  working: LoadingOutlined,
  retry: RedoOutlined,
  failed: CloseCircleOutlined,
  recorded: ClockCircleOutlined,
}

export function renderInlineCode(text: string): ReactNode {
  const parts = text.split(/(`[^`\n]+`)/g)
  if (parts.length === 1) return text
  return parts.map((part, idx) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2
      ? <code key={idx} className="ci-analysis-code">{part.slice(1, -1)}</code>
      : <span key={idx}>{part}</span>,
  )
}

export function renderLabeledPoint(text: string): ReactNode {
  const match = HEADING_PREFIX_RE.exec(text.trim())
  if (match) {
    return (
      <>
        <strong className="ci-analysis-point-label">{match[1]}</strong>
        <span>{renderInlineCode(match[2])}</span>
      </>
    )
  }
  return renderInlineCode(text)
}

export function EvidenceTable({ items }: { items: StructuredEvidence[] }) {
  return (
    <table className="ci-evidence-table">
      <thead>
        <tr>
          <th style={{ width: 68 }}>类型</th>
          <th>证据内容</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item, idx) => {
          const meta = EVIDENCE_KINDS[item.kind] || { label: item.kind || '证据', color: 'default' }
          const hasLink = /^https:\/\//i.test(item.url || '')
          const tagNode = (
            <Tag
              color={meta.color}
              className={`ci-evidence-kind-tag${hasLink ? ' is-link' : ''}`}
            >
              {meta.label}
            </Tag>
          )
          return (
            <tr key={idx}>
              <td>
                {hasLink ? (
                  <a href={item.url} target="_blank" rel="noreferrer" title={item.url}>
                    {tagNode}
                  </a>
                ) : (
                  tagNode
                )}
              </td>
              <td>{renderInlineCode(item.detail)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

export function ComparisonInline({
  items,
  commitDiffBySha,
}: {
  items?: StructuredComparison[]
  commitDiffBySha?: Record<string, number>
}) {
  if (!items?.length) return null
  return (
    <div className="ci-comparison-inline">
      {items.map((item, idx) => {
        const shortFail = (item.failed_sha || '').slice(0, 8)
        const shortPass = item.successful_sha ? item.successful_sha.slice(0, 8) : null
        const same = Boolean(item.successful_sha && item.successful_sha === item.failed_sha)
        const compareUrl = item.successful_sha && !same && item.repository
          ? `https://github.com/${item.repository}/compare/${item.successful_sha}...${item.failed_sha}`
          : null
        const key = `${item.repository}|${item.successful_sha || ''}|${item.failed_sha}`
        const commitCount = item.commit_count ?? commitDiffBySha?.[key]
        return (
          <div key={`${item.repository}-${item.successful_sha || ''}-${idx}`} className="ci-comparison-row">
            <span className="ci-comparison-repo">{item.repository}</span>
            {same ? (
              <span className="ci-comparison-sha">
                <code className="ci-analysis-code">{shortFail}</code>
                <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>无变化</Tag>
              </span>
            ) : compareUrl ? (
              <>
                <a className="ci-comparison-sha" href={compareUrl} target="_blank" rel="noreferrer">
                  <code className="ci-analysis-code">{shortPass}</code> → <code className="ci-analysis-code">{shortFail}</code> ↗
                </a>
                {commitCount != null && commitCount > 0 && (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    相差 {commitCount} 个提交
                  </Text>
                )}
              </>
            ) : (
              <span className="ci-comparison-sha">
                无基线 → <code className="ci-analysis-code">{shortFail || '-'}</code>
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function CIAnalysisActivityCard({ analysis }: { analysis: FailureAnalysis }) {
  const active = analysis.analysis_status === 'analyzing'
  const finishedOk = analysis.analysis_status === 'completed' || analysis.analysis_status === 'reused'
  const [stepsOpen, setStepsOpen] = useState(!finishedOk)
  const [showAllSteps, setShowAllSteps] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setStepsOpen(!finishedOk)
    setShowAllSteps(false)
  }, [analysis.id, finishedOk])

  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])

  const events = parseEvents(analysis)
  const rows = collectActivities(events, active)
  const last = events[events.length - 1]
  const startTs = events[0]?.time ? Date.parse(events[0].time) : Date.parse(analysis.created_at || '')
  const endTs = active ? now : (last?.time ? Date.parse(last.time) : NaN)
  const elapsedMs = Number.isFinite(startTs) && Number.isFinite(endTs) ? endTs - startTs : NaN
  const elapsedText = !active && analysis.generation_time_seconds != null
    ? formatDuration(analysis.generation_time_seconds * 1000)
    : Number.isFinite(elapsedMs)
      ? formatDuration(elapsedMs)
      : ''

  const statusState: ActivityState = finishedOk
    ? 'done'
    : analysis.analysis_status === 'failed'
      ? 'failed'
      : analysis.analysis_status === 'cancelled' || (analysis.analysis_phase === 'queued' && !last)
        ? 'recorded'
        : 'working'
  const StatusIcon = STATE_ICONS[statusState]
  const visibleCount = 6

  if (finishedOk && !stepsOpen) {
    return (
      <section className="ci-agent-activity is-compact" aria-label="分析过程">
        <div className="ci-agent-compact-row">
          <div className={`ci-agent-activity-status is-${analysis.analysis_status}`} role="status">
            <StatusIcon aria-hidden />
            <span>{currentActivityLabel(analysis, last)}</span>
          </div>
          <div className="ci-agent-compact-meta">
            <span>{[analysis.llm_model, elapsedText, rows.length ? `${rows.length} 步调用` : ''].filter(Boolean).join(' · ')}</span>
            {rows.length > 0 && (
              <Button
                type="link"
                size="small"
                style={{ paddingInline: 4, height: 'auto', fontSize: 12 }}
                onClick={() => setStepsOpen(true)}
              >
                查看过程 <DownOutlined style={{ fontSize: 10 }} />
              </Button>
            )}
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="ci-agent-activity" aria-label="分析过程">
      <div className="ci-agent-activity-header">
        <strong>分析过程</strong>
        <Space size={8}>
          <span>{[analysis.llm_model, elapsedText].filter(Boolean).join(' · ')}</span>
          {finishedOk && (
            <Button
              type="link"
              size="small"
              style={{ padding: 0, height: 'auto', fontSize: 12 }}
              onClick={() => setStepsOpen(false)}
            >
              收起 <UpOutlined style={{ fontSize: 10 }} />
            </Button>
          )}
        </Space>
      </div>
      <div className={`ci-agent-activity-status is-${analysis.analysis_status}`} role="status">
        <StatusIcon aria-hidden />
        <span>{currentActivityLabel(analysis, last)}</span>
      </div>
      {active && last?.time && (
        <small className="ci-agent-last-event">
          最近更新 <time dateTime={last.time}>{formatClock(last.time)}</time>
        </small>
      )}
      {rows.length > 0 && (
        <ol className="ci-agent-steps" aria-label="工具调用与分析事件">
          {(showAllSteps ? rows : rows.slice(-visibleCount)).map((row) => {
            const RowIcon = STATE_ICONS[row.state]
            return (
              <li key={row.key} className={`is-${row.state}`}>
                <RowIcon aria-hidden />
                <div>
                  <span>{row.label}{row.state === 'failed' && ' · 调用失败'}</span>
                  {row.detail && <small>{row.detail}</small>}
                </div>
                {row.time && <time dateTime={row.time}>{formatClock(row.time)}</time>}
              </li>
            )
          })}
        </ol>
      )}
      {rows.length > visibleCount && (
        <Button type="link" size="small" onClick={() => setShowAllSteps((prev) => !prev)}>
          {showAllSteps ? '仅看最近 6 条' : `展开全部 ${rows.length} 条记录`}
        </Button>
      )}
    </section>
  )
}
