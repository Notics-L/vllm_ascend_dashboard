import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Alert,
  App,
  Avatar,
  Button,
  Card,
  Divider,
  Drawer,
  Empty,
  Modal,
  Pagination,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tree,
  Typography,
} from 'antd'
import type { TableColumnsType } from 'antd'
import {
  BranchesOutlined,
  DownOutlined,
  EyeOutlined,
  FileSearchOutlined,
  PullRequestOutlined,
  RobotOutlined,
  SearchOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import {
  explainAttribution,
  getAttributionExplanation,
  getRunAttribution,
  getThirdPartyRuns,
  listWorkflows,
  recomputeAttribution,
  type AttributionFinding,
  type LLMAnalysis,
  type ThirdPartyRunItem,
} from '@/services/releaseManagement.ts'
import { formatTimezone } from '@/utils/timezone'
import { useChartPalette, type ChartPalette } from '../../utils/chartPalette'
import {
  BulletTrack,
  GeometricStatusGlyph,
  SegmentedRatioBar,
  type BulletTone,
  type SegmentedRatioSegment,
} from '../charts/primitives'
import { LoadingState } from '../LoadingFeedback'
import RunPickerModal from './RunPickerModal'

const { Text, Paragraph } = Typography

const VERDICT_META: Record<string, { color: string; label: string }> = {
  confirmed: { color: 'red', label: '已确认' },
  likely: { color: 'orange', label: '很可能' },
  candidate: { color: 'blue', label: '候选' },
  insufficient: { color: 'default', label: '证据不足' },
}

function VerdictTag({ value }: { value: string }) {
  const info = VERDICT_META[value] || { color: 'default', label: value }
  return <Tag color={info.color}>{info.label}</Tag>
}

const VERDICT_ACTION: Record<string, string> = {
  confirmed: '回滚或修复该变更后重跑，并补充回归用例',
  likely: '人工确认关联变更并复核运行环境，再决定是否回滚',
  candidate: '补充证据（日志 / 文件 / commit）后重新计算',
  insufficient: '扩大检索范围或补充失败日志后重新计算',
}

const AVATAR_TOKENS = [
  'var(--brand-600)',
  'var(--status-success)',
  'var(--status-warning)',
  'var(--brand-500)',
  'var(--status-danger)',
  'var(--text-secondary)',
]
function avatarToken(name: string) {
  let hash = 0
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 997
  return AVATAR_TOKENS[hash % AVATAR_TOKENS.length]
}

function avatarStyle(name: string, fontSize: number) {
  const tone = avatarToken(name)
  return {
    backgroundColor: `color-mix(in oklab, ${tone} 16%, transparent)`,
    color: tone,
    border: `1px solid color-mix(in oklab, ${tone} 30%, transparent)`,
    fontSize,
  }
}

function Section({
  icon,
  title,
  accent = 'var(--brand-text, var(--brand-700))',
  extra,
  children,
}: {
  icon?: ReactNode
  title: string
  accent?: string
  extra?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="release-inner-section">
      <div className="release-inner-section__header">
        <h4 className="release-inner-section__title">
          {icon && <span style={{ color: accent, display: 'inline-flex' }}>{icon}</span>}
          <span>{title}</span>
        </h4>
        {extra}
      </div>
      <div>{children}</div>
    </section>
  )
}

function PersonAvatars({ values }: { values?: unknown }) {
  if (!Array.isArray(values) || values.length === 0) {
    return <Text type="secondary">暂无</Text>
  }
  return (
    <Space size={[8, 8]} wrap>
      {values.map((item) => {
        const name = String(item)
        return (
          <Space key={name} size={6}>
            <Avatar size={26} style={avatarStyle(name, 12)}>
              {name.slice(0, 1).toUpperCase()}
            </Avatar>
            <Text>{name}</Text>
          </Space>
        )
      })}
    </Space>
  )
}

function PersonList({ values }: { values?: unknown }) {
  if (!Array.isArray(values) || values.length === 0) return <>—</>
  return (
    <Space size={[4, 4]} wrap>
      {values.map((item) => {
        const name = String(item)
        return (
          <Tag key={name} style={{ marginInlineEnd: 0 }}>
            <Avatar size={16} style={{ marginRight: 4, fontSize: 10 }}>
              {name.slice(0, 1).toUpperCase()}
            </Avatar>
            {name}
          </Tag>
        )
      })}
    </Space>
  )
}

function PrLinks({ value }: { value?: Array<Record<string, unknown>> }) {
  if (!Array.isArray(value) || value.length === 0) return <Text type="secondary">—</Text>
  return (
    <Space direction="vertical" size={6} style={{ width: '100%' }}>
      {value.map((pr, index) => {
        const url = String(pr.url || '')
        const number = String(pr.number ?? '')
        const title = pr.title ? String(pr.title) : ''
        const body = (
          <Space size={6} align="center" style={{ width: '100%' }}>
            <Avatar
              size={20}
              shape="square"
              style={{
                backgroundColor: 'color-mix(in oklab, var(--brand-600) 14%, transparent)',
                color: 'var(--brand-text, var(--brand-700))',
                fontSize: 10,
                flex: 'none',
              }}
            >
              <PullRequestOutlined />
            </Avatar>
            <Text strong style={{ color: 'var(--brand-text, var(--brand-700))', flex: 'none' }}>#{number}</Text>
            <Text ellipsis={{ tooltip: title }} style={{ flex: 1, minWidth: 0 }}>{title || '详情'}</Text>
          </Space>
        )
        return url ? (
          <Typography.Link
            key={`${number}-${index}`}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            style={{ display: 'block' }}
          >
            {body}
          </Typography.Link>
        ) : (
          <div key={index}>{body}</div>
        )
      })}
    </Space>
  )
}

function CommitLinks({ value }: { value?: Array<Record<string, unknown>> }) {
  if (!Array.isArray(value) || value.length === 0) return <Text type="secondary">暂无</Text>
  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      {value.map((commit, index) => {
        const sha = String(commit.sha || '')
        const url = String(commit.html_url || '')
        const message = String(
          (commit.commit as Record<string, unknown> | undefined)?.message || '',
        ).split('\n')[0]
        const author = String(
          ((commit.author as Record<string, unknown> | undefined)?.login) || '',
        )
        const shaNode = url ? (
          <Typography.Link href={url} target="_blank" rel="noopener noreferrer">
            <Tag color="geekblue" style={{ fontFamily: 'var(--font-mono)', marginInlineEnd: 0 }}>
              {sha.slice(0, 8)}
            </Tag>
          </Typography.Link>
        ) : (
          <Tag style={{ fontFamily: 'var(--font-mono)', marginInlineEnd: 0 }}>{sha.slice(0, 8)}</Tag>
        )
        return (
          <div
            key={`${sha}-${index}`}
            style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
          >
            <span style={{ color: 'var(--text-tertiary)', marginTop: 2 }}><BranchesOutlined /></span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Space size={6} wrap>
                {shaNode}
                {author && (
                  <Space size={4}>
                    <Avatar size={18} style={avatarStyle(author, 10)}>
                      {author.slice(0, 1).toUpperCase()}
                    </Avatar>
                    <Text type="secondary" style={{ fontSize: 12 }}>{author}</Text>
                  </Space>
                )}
              </Space>
              {message && (
                <div style={{ marginTop: 2 }}>
                  <Text ellipsis={{ tooltip: message }} style={{ fontSize: 13 }}>{message}</Text>
                </div>
              )}
            </div>
          </div>
        )
      })}
    </Space>
  )
}

function PagedCommitLinks({ value }: { value?: Array<Record<string, unknown>> }) {
  const [page, setPage] = useState(1)
  const items = Array.isArray(value) ? value : []
  const pageSize = 5
  if (items.length === 0) return <CommitLinks value={value} />
  const start = (page - 1) * pageSize
  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      <CommitLinks value={items.slice(start, start + pageSize)} />
      {items.length > pageSize && (
        <Pagination
          size="small"
          current={page}
          pageSize={pageSize}
          total={items.length}
          showSizeChanger={false}
          onChange={setPage}
        />
      )}
    </Space>
  )
}

type FileTreeNode = {
  title: string
  key: string
  children?: FileTreeNode[]
}

function buildFileTree(files: string[]): FileTreeNode[] {
  const root: FileTreeNode[] = []
  const dirMap = new Map<string, FileTreeNode>()
  for (const file of files) {
    const parts = String(file).split('/').filter(Boolean)
    if (parts.length === 0) continue
    let currentLevel = root
    let currentPath = ''
    parts.forEach((part, index) => {
      currentPath = currentPath ? `${currentPath}/${part}` : part
      const isLeaf = index === parts.length - 1
      let node = dirMap.get(currentPath)
      if (!node) {
        node = { title: part, key: currentPath }
        dirMap.set(currentPath, node)
        currentLevel.push(node)
      }
      if (!isLeaf) {
        if (!node.children) node.children = []
        currentLevel = node.children
      }
    })
  }
  return root
}

function FileTreeView({ files }: { files: string[] }) {
  if (files.length === 0) return <Text type="secondary">—</Text>
  return (
    <Tree
      treeData={buildFileTree(files)}
      defaultExpandAll
      showLine
      selectable={false}
      height={420}
      style={{ fontSize: 12, fontFamily: 'var(--font-mono)' }}
    />
  )
}

function LogSignalsView({ signals }: { signals: Array<Record<string, unknown>> }) {
  if (signals.length === 0) return <Text type="secondary">—</Text>
  return (
    <div style={{ maxHeight: 360, overflow: 'auto' }}>
      {signals.map((signal, index) => (
        <div
          key={index}
          style={{
            padding: '7px 10px',
            borderBottom: index === signals.length - 1 ? 'none' : '1px solid var(--border-subtle)',
            fontFamily: 'var(--font-mono)',
            fontSize: 12,
            lineHeight: 1.6,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          <Tag color="volcano" style={{ marginInlineEnd: 6 }}>{String(signal.type || 'signal')}</Tag>
          {String(signal.line || '')}
        </div>
      ))}
    </div>
  )
}

function FailedJobsView({ jobs }: { jobs: Array<Record<string, unknown>> }) {
  if (jobs.length === 0) return <Text type="secondary">—</Text>
  return (
    <div style={{ width: '100%' }}>
      {jobs.map((job, index) => {
        const name = String(job.name || '未命名 Job')
        const conclusion = String(job.conclusion || '')
        const target = job.target ? String(job.target) : ''
        const url = typeof job.html_url === 'string' ? job.html_url : ''
        const steps = Array.isArray(job.failed_steps)
          ? job.failed_steps.map((step) => String(step))
          : []
        return (
          <div key={index} className="release-hairline-row">
            <Space wrap size={6}>
              <Text strong style={{ fontSize: 13 }}>{name}</Text>
              {conclusion && (
                <Tag color={conclusion === 'failure' ? 'red' : 'default'}>
                  {conclusion}
                </Tag>
              )}
              {target && <Tag color="blue">target {target}</Tag>}
              {url && (
                <a href={url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12 }}>
                  查看 Job
                </a>
              )}
            </Space>
            {steps.length > 0 && (
              <div style={{ marginTop: 6, fontSize: 12 }}>
                <Text type="secondary">失败步骤：</Text>
                <Space size={[4, 4]} wrap style={{ marginLeft: 6 }}>
                  {steps.map((step) => (
                    <Tag key={step} color="orange" style={{ marginInlineEnd: 0 }}>
                      {step}
                    </Tag>
                  ))}
                </Space>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function ErrorLinesView({ lines }: { lines: string[] }) {
  if (lines.length === 0) return <Text type="secondary">—</Text>
  return (
    <div className="release-log-lines">
      {lines.map((line, index) => (
        <div key={index} className="release-log-line">
          <span className="release-log-line__num">{index + 1}</span>
          <span className="release-log-line__text">{line}</span>
        </div>
      ))}
    </div>
  )
}

function FailureLogsView({ logs }: { logs: Array<Record<string, unknown>> }) {
  if (logs.length === 0) return <Text type="secondary">—</Text>
  return (
    <div style={{ width: '100%' }}>
      {logs.map((log, index) => (
        <div key={index} className="release-hairline-row">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginBottom: 6,
            }}
          >
            <Text strong style={{ fontSize: 13 }}>{String(log.job || 'job')}</Text>
            <Tag color="success" bordered={false}>日志片段</Tag>
          </div>
          <pre className="release-code-block">
            {String(log.excerpt || '')}
          </pre>
        </div>
      ))}
    </div>
  )
}

const FILE_EVIDENCE_KEYS = new Set(['changed_files', 'component_files', 'log_mentioned_files'])
const LOG_LINE_KEYS = new Set(['error_lines'])

const SCORE_EVIDENCE_META: Record<string, { label: string; delta: string; weight: number }> = {
  preflight_finding: { label: '命中配套预检规则', delta: '+0.40', weight: 0.40 },
  log_signal: { label: '日志命中组件错误信号', delta: '+0.25', weight: 0.25 },
  failed_job_log: { label: '失败 Job 日志命中', delta: '+0.15', weight: 0.15 },
  log_mentions_changed_file: { label: '日志提到变更文件', delta: '+0.15', weight: 0.15 },
  component_in_changed_files: { label: '组件出现在变更文件', delta: '+0.20', weight: 0.20 },
  combo_absent_in_last_success: { label: '上次成功构建未出现该组合', delta: '+0.10', weight: 0.10 },
  pr_located: { label: '定位到候选 PR', delta: '+0.05', weight: 0.05 },
}

const COUNTER_EVIDENCE_META: Record<string, { label: string; delta: string; weight: number }> = {
  component_not_in_changed_files: { label: '组件不在变更文件', delta: '-0.15', weight: -0.15 },
  combo_present_in_last_success: { label: '上次成功构建已出现该组合', delta: '-0.15', weight: -0.15 },
  environment_unknown: { label: '环境信息未知', delta: '-0.15', weight: -0.15 },
  confirmed_requires_strong_signal: { label: '确认结论缺少强信号', delta: '降级', weight: 0 },
  confirmed_downgraded_by_counter_evidence: { label: '存在反证，确认降级为很可能', delta: '降级', weight: 0 },
}

function verdictBulletTone(verdict: string): BulletTone {
  if (verdict === 'confirmed') return 'danger'
  if (verdict === 'likely') return 'warning'
  if (verdict === 'candidate') return 'brand'
  return 'info'
}

interface ScoreFactorRow {
  key: string
  label: string
  deltaLabel: string
  weight: number
  isCounter: boolean
  color: string
}

function ScoreBreakdownPanel({
  finding,
  palette,
}: {
  finding: AttributionFinding
  palette: ChartPalette
}) {
  const [activeKey, setActiveKey] = useState<string | null>(null)

  const breakdown = useMemo(() => {
    const ev = finding.evidence || {}
    const posKeys = Array.isArray(ev.score_evidence)
      ? Array.from(new Set((ev.score_evidence as unknown[]).map(String)))
      : []
    const rawNeg = Array.isArray(ev.counter_evidence)
      ? (ev.counter_evidence as unknown[]).map(String)
      : (finding.counter_evidence || []).map(String)
    const negKeys = Array.from(new Set(rawNeg))

    const positivePalette = [palette.success, palette.brand, palette.info, palette.merged, palette.warning]
    const factors: ScoreFactorRow[] = []

    posKeys.forEach((key, idx) => {
      const info = SCORE_EVIDENCE_META[key]
      factors.push({
        key: `pos:${key}`,
        label: info?.label || key,
        deltaLabel: info?.delta || '+0.10',
        weight: info?.weight ?? 0.1,
        isCounter: false,
        color: positivePalette[idx % positivePalette.length],
      })
    })

    negKeys.forEach((key) => {
      const info = COUNTER_EVIDENCE_META[key]
      factors.push({
        key: `neg:${key}`,
        label: info?.label || key,
        deltaLabel: info?.delta || '反证',
        weight: info ? info.weight : -0.1,
        isCounter: true,
        color: palette.danger,
      })
    })

    const positiveSum = factors.filter((f) => !f.isCounter).reduce((s, f) => s + Math.max(0, f.weight), 0)
    const negativeSum = factors.filter((f) => f.isCounter).reduce((s, f) => s + Math.abs(f.weight), 0)
    const maxWeight = Math.max(0.4, ...factors.map((f) => Math.abs(f.weight)))
    const confidence = Math.max(0, Math.min(1, finding.confidence ?? 0))

    const segments: SegmentedRatioSegment[] = factors
      .filter((f) => Math.abs(f.weight) > 0)
      .map((f) => ({
        key: f.key,
        label: f.label,
        value: Math.round(Math.abs(f.weight) * 100),
        color: f.color,
        tone: f.isCounter ? 'danger' : 'brand',
        title: `${f.label} (${f.deltaLabel})`,
      }))

    const fallbackSegments: SegmentedRatioSegment[] = [
      {
        key: 'achieved',
        label: '已达成置信度',
        value: Math.max(1, Math.round(confidence * 100)),
        color: finding.verdict === 'confirmed'
          ? palette.danger
          : finding.verdict === 'likely'
            ? palette.warning
            : palette.brand,
        tone: finding.verdict === 'confirmed' ? 'danger' : finding.verdict === 'likely' ? 'warning' : 'brand',
        title: `已达成置信度 ${Math.round(confidence * 100)}%`,
      },
      {
        key: 'gap',
        label: '待补充置信度',
        value: Math.max(0, 100 - Math.round(confidence * 100)),
        color: palette.neutral,
        tone: 'neutral',
        title: `待补充区间 ${Math.max(0, 100 - Math.round(confidence * 100))}%`,
      },
    ]

    return {
      factors,
      segments: segments.length > 0 ? segments : fallbackSegments,
      hasExplicitFactors: factors.length > 0,
      positiveSum,
      negativeSum,
      maxWeight,
      confidence,
    }
  }, [finding, palette])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
        <Space size={12} wrap>
          {breakdown.hasExplicitFactors ? (
            <>
              <span style={{ color: 'var(--text-secondary)' }}>
                正向因子 <strong style={{ color: 'var(--success-ink, var(--status-success))' }}>+{breakdown.positiveSum.toFixed(2)}</strong>
              </span>
              {breakdown.negativeSum > 0 && (
                <span style={{ color: 'var(--text-secondary)' }}>
                  反证扣分 <strong style={{ color: 'var(--danger-ink, var(--status-danger))' }}>-{breakdown.negativeSum.toFixed(2)}</strong>
                </span>
              )}
            </>
          ) : (
            <span style={{ color: 'var(--text-tertiary)' }}>
              当前记录未附带细粒度评分因子，展示综合置信度占比
            </span>
          )}
        </Space>
        <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
          最终置信度 {breakdown.confidence.toFixed(2)}（{Math.round(breakdown.confidence * 100)}%）
        </span>
      </div>

      <SegmentedRatioBar
        segments={breakdown.segments}
        height={20}
        activeKey={activeKey}
        onHover={setActiveKey}
        ariaLabel="归因评分因子拆解比例条"
      />

      {breakdown.factors.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {breakdown.factors.map((factor) => {
            const widthPct = factor.weight === 0
              ? 12
              : Math.max(8, Math.round((Math.abs(factor.weight) / breakdown.maxWeight) * 100))
            const isDimmed = activeKey !== null && activeKey !== factor.key
            return (
              <div
                key={factor.key}
                onMouseEnter={() => setActiveKey(factor.key)}
                onMouseLeave={() => setActiveKey(null)}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '56px minmax(140px, 1fr) minmax(90px, 180px)',
                  alignItems: 'center',
                  gap: 10,
                  padding: '3px 0',
                  opacity: isDimmed ? 0.32 : 1,
                  transition: 'opacity 120ms ease',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '1px 6px',
                    borderRadius: 4,
                    fontSize: 11,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    color: factor.isCounter ? 'var(--danger-ink, var(--status-danger))' : 'var(--success-ink, var(--status-success))',
                    background: factor.isCounter ? 'var(--danger-surface)' : 'var(--success-surface)',
                    border: `1px solid ${factor.isCounter ? 'var(--danger-border, var(--border-subtle))' : 'var(--success-border, var(--border-subtle))'}`,
                  }}
                >
                  {factor.deltaLabel}
                </span>
                <span style={{ fontSize: 12.5, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={factor.label}>
                  {factor.label}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div
                    style={{
                      flex: 1,
                      height: 6,
                      borderRadius: 2,
                      background: 'var(--surface-sunken)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${widthPct}%`,
                        height: '100%',
                        borderRadius: 2,
                        background: factor.color,
                      }}
                    />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

interface EvidenceStepNode {
  step: string
  label: string
  value: string
  count: number
  mono?: boolean
}

function EvidenceChainStepper({ finding }: { finding: AttributionFinding }) {
  const nodes = useMemo<EvidenceStepNode[]>(() => {
    const ev = finding.evidence || {}
    const logSignals = Array.isArray(ev.log_signals)
      ? (ev.log_signals as Array<Record<string, unknown>>)
      : []
    const errorLines = Array.isArray(ev.error_lines)
      ? (ev.error_lines as unknown[])
      : []
    const changedFiles = Array.isArray(ev.changed_files)
      ? (ev.changed_files as unknown[])
      : []
    const snapshotChanges = Array.isArray(ev.snapshot_changes)
      ? (ev.snapshot_changes as unknown[])
      : []
    const commits = finding.candidate_commits || []
    const prs = finding.candidate_prs || []
    const authors = finding.authors || []
    const firstCommit = commits[0] as Record<string, unknown> | undefined
    const firstPr = prs[0] as Record<string, unknown> | undefined
    const prDisplay = firstPr?.number != null
      ? `#${firstPr.number}${firstPr.title ? ` ${String(firstPr.title)}` : ''}`
      : String(firstPr?.html_url || firstPr?.url || '')
    const commitSha = String(firstCommit?.sha || '')
    const commitDisplay = commitSha ? commitSha.slice(0, 8) : String(firstCommit?.html_url || '')

    return [
      {
        step: '01',
        label: '日志症状',
        value: String(logSignals[0]?.line || errorLines[0] || ''),
        count: logSignals.length || errorLines.length,
        mono: true,
      },
      {
        step: '02',
        label: '命中组件',
        value: finding.component_name || '',
        count: finding.component_name ? 1 : 0,
      },
      {
        step: '03',
        label: '快照差异',
        value: String(snapshotChanges[0] ?? ''),
        count: snapshotChanges.length,
        mono: true,
      },
      {
        step: '04',
        label: '声明文件',
        value: String(changedFiles[0] || ''),
        count: changedFiles.length,
        mono: true,
      },
      {
        step: '05',
        label: '候选提交',
        value: commitDisplay,
        count: commits.length,
        mono: true,
      },
      {
        step: '06',
        label: '关联 PR',
        value: prDisplay,
        count: prs.length,
      },
      {
        step: '07',
        label: '责任作者',
        value: authors[0] || '',
        count: authors.length,
      },
    ]
  }, [finding])

  const coveredCount = nodes.filter((n) => Boolean(n.value)).length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
          证据链完整度 <strong style={{ color: 'var(--text-primary)' }}>{coveredCount}/7</strong> 节点
        </span>
        <div style={{ width: 120 }}>
          <BulletTrack
            value={coveredCount}
            max={7}
            tone={coveredCount >= 5 ? 'success' : coveredCount >= 3 ? 'warning' : 'danger'}
            height={5}
            ariaLabel={`证据链覆盖 ${coveredCount} / 7 节点`}
          />
        </div>
      </div>

      <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
        <ol
          aria-label="7 节点因果证据链"
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            display: 'grid',
            gridTemplateColumns: 'repeat(7, minmax(128px, 1fr))',
            gap: 8,
            minWidth: 920,
          }}
        >
          {nodes.map((node, index) => {
            const hasValue = Boolean(node.value)
            const nextHasValue = index < nodes.length - 1 && Boolean(nodes[index + 1].value)
            const linkSolid = hasValue && nextHasValue
            return (
              <li
                key={node.step}
                style={{
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '8px 10px',
                  borderRadius: 6,
                  background: hasValue
                    ? 'color-mix(in oklab, var(--success-fill) 6%, var(--surface-subtle))'
                    : 'var(--surface-subtle)',
                  border: `1px solid ${hasValue ? 'color-mix(in oklab, var(--success-fill) 28%, var(--border-subtle))' : 'var(--border-subtle)'}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <GeometricStatusGlyph
                    status={hasValue ? 'verified' : 'untested'}
                    hasNote={node.count > 1}
                    size={15}
                    ariaLabel={`${node.label}: ${hasValue ? '已有证据' : '证据缺口'}`}
                  />
                  <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                    {node.step}
                  </span>
                  {index < nodes.length - 1 && (
                    <span
                      aria-hidden="true"
                      style={{
                        flex: 1,
                        height: 0,
                        borderTop: linkSolid
                          ? '2px solid var(--success-fill)'
                          : '1px dashed var(--border-strong, var(--border-subtle))',
                        marginInlineStart: 2,
                      }}
                    />
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <Text strong style={{ fontSize: 12, color: hasValue ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                    {node.label}
                  </Text>
                  {node.count > 1 && (
                    <span style={{ fontSize: 10.5, color: 'var(--warning-ink, var(--text-tertiary))', fontVariantNumeric: 'tabular-nums' }}>
                      +{node.count - 1}
                    </span>
                  )}
                </div>
                {hasValue ? (
                  <div
                    title={node.value}
                    style={{
                      fontSize: 11.5,
                      lineHeight: 1.45,
                      color: 'var(--text-secondary)',
                      fontFamily: node.mono ? 'var(--font-mono)' : undefined,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {node.value}
                  </div>
                ) : (
                  <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    证据缺口
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}

function ScoreEvidenceView({
  items,
  counter = false,
}: {
  items: unknown[]
  counter?: boolean
}) {
  if (items.length === 0) return <Text type="secondary">—</Text>
  const meta = counter ? COUNTER_EVIDENCE_META : SCORE_EVIDENCE_META
  return (
    <div style={{ width: '100%' }}>
      {items.map((item, index) => {
        const key = String(item)
        const info = meta[key]
        return (
          <div
            key={index}
            className="release-hairline-row"
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <Tag color={counter ? 'red' : 'green'} style={{ marginInlineEnd: 0 }}>
              {info?.delta || (counter ? '反证' : '证据')}
            </Tag>
            <Text style={{ fontSize: 13 }}>{info?.label || key}</Text>
            {info && (
              <Text type="secondary" style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                {key}
              </Text>
            )}
          </div>
        )
      })}
    </div>
  )
}

function EvidenceView({ evidence }: { evidence?: Record<string, unknown> }) {
  const entries = Object.entries(evidence || {})
  if (entries.length === 0) return <Text type="secondary">暂无证据</Text>
  return (
    <div style={{ width: '100%' }}>
      {entries.map(([key, value]) => {
        const isFileList = FILE_EVIDENCE_KEYS.has(key) && Array.isArray(value)
        const isLogSignals = key === 'log_signals' && Array.isArray(value)
        const isFailureLogs = key === 'failure_logs' && Array.isArray(value)
        const isErrorLines = LOG_LINE_KEYS.has(key) && Array.isArray(value)
        const isFailedJobs = key === 'failed_jobs' && Array.isArray(value)
        const isScoreEvidence = key === 'score_evidence' && Array.isArray(value)
        const isCounterEvidence = key === 'counter_evidence' && Array.isArray(value)
        return (
          <div key={key} className="release-hairline-row">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                marginBottom: 8,
              }}
            >
              <Tag color="blue" bordered={false} style={{ fontFamily: 'var(--font-mono)', marginInlineEnd: 0 }}>
                {key}
              </Tag>
              {Array.isArray(value) && <Text type="secondary" style={{ fontSize: 12 }}>{value.length} 项</Text>}
            </div>
            <div>
              {isFileList ? (
                <FileTreeView files={(value as unknown[]).map((item) => String(item))} />
              ) : isLogSignals ? (
                <LogSignalsView signals={value as Array<Record<string, unknown>>} />
              ) : isFailureLogs ? (
                <FailureLogsView logs={value as Array<Record<string, unknown>>} />
              ) : isErrorLines ? (
                <ErrorLinesView lines={(value as unknown[]).map((item) => String(item))} />
              ) : isFailedJobs ? (
                <FailedJobsView jobs={value as Array<Record<string, unknown>>} />
              ) : isScoreEvidence ? (
                <ScoreEvidenceView items={value as unknown[]} />
              ) : isCounterEvidence ? (
                <ScoreEvidenceView items={value as unknown[]} counter />
              ) : Array.isArray(value) ? (
                <Space size={[4, 4]} wrap>
                  {value.length === 0 ? (
                    <Text type="secondary">—</Text>
                  ) : (
                    value.map((item, index) => (
                      <Tag key={index} style={{ marginInlineEnd: 0 }}>
                        {typeof item === 'object' ? JSON.stringify(item) : String(item)}
                      </Tag>
                    ))
                  )}
                </Space>
              ) : value !== null && typeof value === 'object' ? (
                <pre className="release-code-block">
                  {JSON.stringify(value, null, 2)}
                </pre>
              ) : (
                <Text strong>{value == null || value === '' ? '—' : String(value)}</Text>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

interface CompatAttributionTabProps {
  workflowId?: number
  runId?: number
}

export default function CompatAttributionTab({
  workflowId: linkedWorkflowId,
  runId: linkedRunId,
}: CompatAttributionTabProps = {}) {
  const { message } = App.useApp()
  const chartPalette = useChartPalette()
  const linked = linkedWorkflowId !== undefined
  const [workflows, setWorkflows] = useState<Array<{ value: number; label: string }>>([])
  const [workflowId, setWorkflowId] = useState<number | undefined>(linkedWorkflowId)
  const [runs, setRuns] = useState<ThirdPartyRunItem[]>([])
  const [runId, setRunId] = useState<number | undefined>(linkedRunId)
  const [runPickerOpen, setRunPickerOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiAttr, setAiAttr] = useState<AttributionFinding | null>(null)
  const [aiResult, setAiResult] = useState<LLMAnalysis | null>(null)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiGenerating, setAiGenerating] = useState(false)
  const [rows, setRows] = useState<AttributionFinding[]>([])
  const [loading, setLoading] = useState(false)
  const [runsLoading, setRunsLoading] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [includeGithub, setIncludeGithub] = useState(true)
  const [detailRow, setDetailRow] = useState<AttributionFinding | null>(null)

  const sortByConfidence = (items: AttributionFinding[]) => (
    [...items].sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1))
  )

  useEffect(() => {
    listWorkflows()
      .then((items) =>
        setWorkflows(items.map((item) => ({ value: item.id, label: item.workflow_name }))),
      )
      .catch(() => setWorkflows([]))
  }, [])

  useEffect(() => {
    if (linked) {
      setWorkflowId(linkedWorkflowId)
      return
    }
    if (!workflowId) {
      setRuns([])
      setRunId(undefined)
      return
    }
    setRunsLoading(true)
    getThirdPartyRuns(workflowId, 50)
      .then((items) => setRuns(items))
      .catch(() => setRuns([]))
      .finally(() => setRunsLoading(false))
    setRunId(undefined)
    setRows([])
  }, [workflowId, linked, linkedWorkflowId])

  useEffect(() => {
    if (!linked) return
    if (linkedRunId === undefined) {
      setRunId(undefined)
      setRows([])
      return
    }
    setRunId(linkedRunId)
    setLoading(true)
    getRunAttribution(linkedRunId)
      .then((items) => setRows(sortByConfidence(items)))
      .catch(() => {
        setRows([])
        message.error('查询溯源结果失败')
      })
      .finally(() => setLoading(false))
  }, [linked, linkedRunId, message])

  const load = useCallback(async () => {
    if (!runId) {
      message.warning('请选择构建执行')
      return
    }
    setLoading(true)
    try {
      setRows(sortByConfidence(await getRunAttribution(runId)))
    } catch {
      message.error('查询溯源结果失败')
    } finally {
      setLoading(false)
    }
  }, [runId, message])

  const handleRecompute = async () => {
    if (!runId) return
    setLoading(true)
    try {
      const result = await recomputeAttribution(runId, {
        include_github: includeGithub,
      })
      setRows(sortByConfidence(result))
      setModalOpen(false)
      message.success(`溯源完成，共 ${result.length} 条`)
    } catch {
      message.error('溯源计算失败')
    } finally {
      setLoading(false)
    }
  }

  const openAI = async (row: AttributionFinding) => {
    setAiAttr(row)
    setAiOpen(true)
    setAiResult(null)
    setAiLoading(true)
    try {
      setAiResult(await getAttributionExplanation(row.id))
    } catch {
      setAiResult(null)
    } finally {
      setAiLoading(false)
    }
  }

  const generateAI = async () => {
    if (!aiAttr) return
    setAiGenerating(true)
    try {
      setAiResult(await explainAttribution(aiAttr.id))
      message.success('AI 解释已生成')
    } catch {
      message.error('生成失败，请检查 LLM Provider 配置或稍后重试')
    } finally {
      setAiGenerating(false)
    }
  }

  const columns: TableColumnsType<AttributionFinding> = [
    {
      title: '结论',
      dataIndex: 'verdict',
      key: 'verdict',
      width: 100,
      render: (value: string) => <VerdictTag value={value} />,
    },
    {
      title: '组件',
      dataIndex: 'component_name',
      key: 'component_name',
      width: 140,
      render: (value: string | null) => (value ? <Tag>{value}</Tag> : '—'),
    },
    {
      title: '置信度',
      dataIndex: 'confidence',
      key: 'confidence',
      width: 136,
      render: (value: number | null, row: AttributionFinding) => {
        if (value == null) return <Text type="secondary">—</Text>
        const pct = Math.max(0, Math.min(100, Math.round(value * 100)))
        return (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: 112 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <BulletTrack
                value={pct}
                max={100}
                ticks={[60, 80]}
                tone={verdictBulletTone(row.verdict)}
                height={6}
                ariaLabel={`置信度 ${value.toFixed(2)}`}
              />
            </div>
            <span style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', minWidth: 32, textAlign: 'right' }}>
              {value.toFixed(2)}
            </span>
          </div>
        )
      },
    },
    {
      title: '原因',
      dataIndex: 'verdict_reason',
      key: 'verdict_reason',
      ellipsis: true,
      render: (value: string | null) => value || '—',
    },
    {
      title: '作者',
      dataIndex: 'authors',
      key: 'authors',
      width: 200,
      render: (value: string[]) => <PersonList values={value} />,
    },
    {
      title: '评审人',
      dataIndex: 'reviewers',
      key: 'reviewers',
      width: 200,
      render: (value: string[]) => <PersonList values={value} />,
    },
    {
      title: '候选 PR',
      dataIndex: 'candidate_prs',
      key: 'candidate_prs',
      width: 260,
      render: (value: Array<Record<string, unknown>>) => (
        <div style={{ maxWidth: 240, overflow: 'hidden' }}>
          <PrLinks value={value} />
        </div>
      ),
    },
    {
      title: 'AI',
      key: 'ai',
      width: 90,
      render: (_, row) => (
        <Button size="small" type="link" icon={<RobotOutlined />} onClick={() => openAI(row)}>
          解释
        </Button>
      ),
    },
    {
      title: '时间',
      dataIndex: 'generated_at',
      key: 'generated_at',
      width: 170,
      render: (value: string | null) => (value ? formatTimezone(value) : '—'),
    },
    {
      title: '操作',
      key: 'detail',
      width: 100,
      fixed: 'right',
      render: (_, row) => (
        <Button size="small" type="link" icon={<EyeOutlined />} onClick={() => setDetailRow(row)}>
          详情
        </Button>
      ),
    },
  ]

  const counts = rows.reduce<Record<string, number>>((acc, row) => {
    acc[row.verdict] = (acc[row.verdict] || 0) + 1
    return acc
  }, {})

  return (
    <Card variant="borderless" size="small">
      {!linked ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
          <Space wrap size={12}>
            <Select
              placeholder="选择工作流"
              style={{ width: 220 }}
              showSearch
              optionFilterProp="label"
              value={workflowId}
              onChange={setWorkflowId}
              options={workflows}
            />
            <Button
              icon={<DownOutlined />}
              loading={runsLoading}
              disabled={!workflowId}
              onClick={() => setRunPickerOpen(true)}
              style={{ width: 360, textAlign: 'left' }}
            >
              {(() => {
                const selected = runs.find((run) => run.id === runId)
                return selected
                  ? `#${selected.id} · ${selected.status} · ${(selected.commit_sha || '').slice(0, 8)} · ${selected.branch || ''}`
                  : '选择构建执行'
              })()}
            </Button>
          </Space>
          <Space>
            <Button icon={<SearchOutlined />} loading={loading} onClick={load} disabled={!runId}>
              查询
            </Button>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={() => setModalOpen(true)}
              disabled={!runId}
            >
              重新计算
            </Button>
          </Space>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
          <Text type="secondary">沿用上方构建选择，自动展示该执行的溯源证据链</Text>
          <Space>
            <Button icon={<SearchOutlined />} loading={loading} onClick={load} disabled={!runId}>
              刷新
            </Button>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={() => setModalOpen(true)}
              disabled={!runId}
            >
              重新计算
            </Button>
          </Space>
        </div>
      )}

      {rows.length > 0 && (
        <Alert
          type={counts.confirmed || counts.likely ? 'error' : 'info'}
          showIcon
          style={{ marginBottom: 12 }}
          message={
            <Space wrap>
              <Text strong>共 {rows.length} 条</Text>
              {Object.entries(counts).map(([verdict, count]) => (
                <Tag key={verdict} color={VERDICT_META[verdict]?.color || 'default'}>
                  {VERDICT_META[verdict]?.label || verdict} {count}
                </Tag>
              ))}
            </Space>
          }
        />
      )}

      {rows.length === 0 && !loading ? (
        <div className="ws-empty-state">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              linked
                ? '当前构建暂无溯源结论；若构建失败，可点击“重新计算”生成证据链'
                : '暂无溯源结果，选择执行后点击“查询”或“重新计算”'
            }
          />
        </div>
      ) : (
        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="溯源结果表">
          <Table
            rowKey="id"
            size="small"
            tableLayout="fixed"
            loading={loading}
            columns={columns}
            dataSource={rows}
            pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
            scroll={{ x: 1420 }}
          />
        </div>
      )}

      <Modal
        title="重新计算溯源"
        open={modalOpen}
        onOk={handleRecompute}
        confirmLoading={loading}
        onCancel={() => setModalOpen(false)}
        okText="开始计算"
        cancelText="取消"
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space>
            <Text>关联 GitHub（自动读取执行日志、候选 commit / PR / 作者）</Text>
            <Switch checked={includeGithub} onChange={setIncludeGithub} />
          </Space>
          <Alert
            type="info"
            showIcon
            message="日志将自动读取"
            description="系统会根据当前选定的构建执行，自动通过 GitHub Actions 链接拉取失败 Job 的完整日志并提取报错，无需手动粘贴。"
          />
        </Space>
      </Modal>
      <Modal
        title={`AI 解释${aiAttr?.component_name ? ` · ${aiAttr.component_name}` : ''}`}
        open={aiOpen}
        onCancel={() => setAiOpen(false)}
        footer={null}
        width={760}
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space>
            <Button
              type="primary"
              icon={<RobotOutlined />}
              loading={aiGenerating}
              onClick={generateAI}
              disabled={aiLoading}
            >
              {aiResult ? '重新生成' : '生成解释'}
            </Button>
            {aiResult?.model && <Text type="secondary">模型：{aiResult.model}</Text>}
          </Space>
          {aiLoading ? (
            <LoadingState label="正在加载 AI 解释…" layout="section" />
          ) : !aiResult ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              style={{ padding: '48px 0' }}
              description="暂无 AI 解释，点击“生成解释”"
            />
          ) : (
            <>
              <Alert
                type={
                  aiResult.content.evidence_sufficiency === 'insufficient'
                    ? 'warning'
                    : aiResult.content.evidence_sufficiency === 'sufficient'
                      ? 'success'
                      : 'info'
                }
                showIcon
                message={
                  <Space wrap>
                    <Text strong>{aiResult.content.summary}</Text>
                    <Tag color="blue">置信度 {aiResult.content.confidence.toFixed(2)}</Tag>
                    <Tag>{aiResult.content.evidence_sufficiency}</Tag>
                  </Space>
                }
                description={aiResult.content.root_cause}
              />
              {aiResult.content.recommendations?.length > 0 && (
                <div>
                  <Text strong>修复建议</Text>
                  <ul style={{ margin: '4px 0 0 20px' }}>
                    {aiResult.content.recommendations.map((item, index) => (
                      <li key={index}>
                        <Tag color="red">{item.priority}</Tag>
                        {item.action}
                        {item.rationale ? <Text type="secondary">（{item.rationale}）</Text> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {aiResult.content.supporting_evidence?.length > 0 && (
                <div>
                  <Text strong>支持证据</Text>
                  <ul style={{ margin: '4px 0 0 20px' }}>
                    {aiResult.content.supporting_evidence.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {aiResult.content.counter_evidence?.length > 0 && (
                <div>
                  <Text strong>反证</Text>
                  <ul style={{ margin: '4px 0 0 20px' }}>
                    {aiResult.content.counter_evidence.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {aiResult.content.missing_evidence?.length > 0 && (
                <div>
                  <Text strong>仍需补充证据</Text>
                  <ul style={{ margin: '4px 0 0 20px' }}>
                    {aiResult.content.missing_evidence.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              <Divider style={{ margin: '4px 0' }} />
              <Text type="secondary">{aiResult.content.disclaimer}</Text>
            </>
          )}
        </Space>
      </Modal>

      <RunPickerModal
        open={runPickerOpen}
        runs={runs}
        loading={runsLoading}
        selectedRunId={runId}
        emptyText={workflowId ? '该工作流暂无可选构建执行' : '请先选择工作流'}
        onClose={() => setRunPickerOpen(false)}
        onSelect={(record) => { setRunId(record.id); setRunPickerOpen(false) }}
        onRefresh={() => {
          if (workflowId) {
            setRunsLoading(true)
            getThirdPartyRuns(workflowId, 50)
              .then((items) => setRuns(items))
              .catch(() => setRuns([]))
              .finally(() => setRunsLoading(false))
          }
        }}
      />

      <Drawer
        title="溯源详情"
        open={!!detailRow}
        onClose={() => setDetailRow(null)}
        width="min(1400px, 92vw)"
        destroyOnHidden
      >
        {detailRow && (
          <div>
            <div
              style={{
                padding: '12px 16px',
                marginBottom: 16,
                background:
                  detailRow.verdict === 'confirmed'
                    ? 'var(--danger-surface)'
                    : detailRow.verdict === 'likely'
                      ? 'var(--warning-surface)'
                      : 'var(--info-surface)',
                borderInlineStart:
                  detailRow.verdict === 'confirmed'
                    ? '3px solid var(--status-danger)'
                    : detailRow.verdict === 'likely'
                      ? '3px solid var(--status-warning)'
                      : '3px solid var(--info-text, var(--status-info))',
              }}
            >
              <Space size={8} wrap align="center">
                <VerdictTag value={detailRow.verdict} />
                {detailRow.component_name && (
                  <Tag color="geekblue" style={{ fontSize: 13 }}>{detailRow.component_name}</Tag>
                )}
                {detailRow.generated_at && (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {formatTimezone(detailRow.generated_at)}
                  </Text>
                )}
              </Space>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
                {(() => {
                  const confPct = Math.max(0, Math.min(100, Math.round((detailRow.confidence ?? 0) * 100)))
                  return (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                      <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>结论置信度</Text>
                      <div style={{ flex: '1 1 200px', maxWidth: 320 }}>
                        <BulletTrack
                          value={confPct}
                          max={100}
                          target={75}
                          ticks={[40, 60, 80]}
                          tone={verdictBulletTone(detailRow.verdict)}
                          height={8}
                          ariaLabel={`结论置信度 ${confPct}%`}
                        />
                      </div>
                      <span style={{ fontSize: 16, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)' }}>
                        {confPct}%
                      </span>
                      <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                        ({(detailRow.confidence ?? 0).toFixed(2)})
                      </Text>
                    </div>
                  )
                })()}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '8px 20px' }}>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>结论原因</Text>
                    <Paragraph style={{ margin: '2px 0 0' }}>
                      {detailRow.verdict_reason || '—'}
                    </Paragraph>
                  </div>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>建议动作</Text>
                    <Paragraph style={{ margin: '2px 0 0', fontWeight: 500 }}>
                      {VERDICT_ACTION[detailRow.verdict] || '—'}
                    </Paragraph>
                  </div>
                </div>
              </div>
            </div>

            <Section title="可解释评分拆解">
              <ScoreBreakdownPanel finding={detailRow} palette={chartPalette} />
            </Section>

            <Section title="因果证据链">
              <EvidenceChainStepper finding={detailRow} />
            </Section>

            <Section icon={<UserOutlined />} title="作者">
              <PersonAvatars values={detailRow.authors} />
            </Section>

            <Section icon={<TeamOutlined />} title="评审人" accent="var(--brand-text, var(--brand-700))">
              <PersonAvatars values={detailRow.reviewers} />
            </Section>

            <Section
              icon={<PullRequestOutlined />}
              title="候选 PR"
              accent="var(--brand-text, var(--brand-700))"
              extra={
                <Tag bordered={false} color="processing">
                  {detailRow.candidate_prs?.length ?? 0}
                </Tag>
              }
            >
              <PrLinks value={detailRow.candidate_prs} />
            </Section>

            <Section
              icon={<BranchesOutlined />}
              title="候选提交"
              accent="var(--info-text, var(--status-info))"
              extra={
                <Tag bordered={false} color="cyan">
                  {detailRow.candidate_commits?.length ?? 0}
                </Tag>
              }
            >
              <PagedCommitLinks value={detailRow.candidate_commits} />
            </Section>

            <Section icon={<FileSearchOutlined />} title="证据" accent="var(--status-warning)">
              <EvidenceView evidence={detailRow.evidence} />
            </Section>

            <Section
              icon={<WarningOutlined />}
              title="反证"
              accent={detailRow.counter_evidence?.length ? 'var(--status-warning)' : 'var(--text-tertiary)'}
            >
              {detailRow.counter_evidence?.length ? (
                <Space direction="vertical" size={6} style={{ width: '100%' }}>
                  {detailRow.counter_evidence.map((item, index) => (
                    <Alert key={index} type="warning" showIcon message={item} />
                  ))}
                </Space>
              ) : (
                <Text type="secondary">无</Text>
              )}
            </Section>
          </div>
        )}
      </Drawer>

    </Card>
  )
}
