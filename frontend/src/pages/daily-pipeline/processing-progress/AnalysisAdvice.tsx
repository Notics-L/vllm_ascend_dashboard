import AnalysisActivity from './AnalysisActivity'
import { retryLabel } from './analysisRetryLabel'
import { useState, type ReactNode } from 'react'
import { Button, Card, Collapse, Empty, Input, Space, Spin, Tabs, Tag, Typography, message } from 'antd'
import { useMutation, useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import type { DailyFailedCaseDetail } from '../../../types/dailyPipeline'
import { ResultEvaluation } from '../agent-evaluation/EvaluationControls'
import { useInlineEvaluation } from '../agent-evaluation/useInlineEvaluation'
import { useDailyRefreshFeedback } from '../shared/useDailyRefreshFeedback'
import { useDailyQueryError } from '../shared/useDailyQueryError'
import {
  analysisTriggerLabel,
  getAdvice,
  requestAdvice,
  type Advice,
  type AdviceTurn,
  type Comparison,
  type Evidence,
} from '../../../services/dailyAnalysis'
import { formatCollectionTime } from '../collection/collectionDisplay'

const categories: Record<string, { label: string; color: string }> = {
  code: { label: '代码问题', color: 'blue' },
  environment: { label: '环境问题', color: 'orange' },
  version_compatibility: { label: '版本配套问题', color: 'purple' },
  insufficient_evidence: { label: '证据不足', color: 'default' },
}
const evidenceKinds: Record<string, { label: string; color: string }> = {
  log: { label: '日志', color: 'geekblue' },
  pr: { label: 'PR', color: 'blue' },
  code: { label: '代码', color: 'cyan' },
  run: { label: '运行', color: 'default' },
  document: { label: '文档', color: 'purple' },
}
const states = { pending: '排队中', running: '分析中', completed: '已完成', failed: '失败' }
const isActive = (row: AdviceTurn) => row.status === 'pending' || row.status === 'running'
const localTime = (timestamp: string) => new Date(timestamp).toLocaleString()

const SECTION_SPLIT_RE =
  /(?<=[。；.!！?？])\s*(?=(?:结论|失败用例|失败现象|报错现象|根因栈|根因机制|根因|真实原因|机制|判断依据|对比区间|建议的问题 PR|未解决的缺口|已排除的相邻改动|修复方向|修复建议|建议|请执行人)[^，。；\n]{0,10}[：:])/g
const HEADING_PREFIX_RE = /^((?:\d+[)）.、]|[①②③④⑤⑥⑦⑧⑨⑩]\s*)?[^，。；\n]{1,18}[：:])\s*(.+)$/

function splitReadableBlocks(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  const rawLines = normalized
    .split(/\n+/)
    .map(line => line.trim())
    .filter(Boolean)
  const blocks: string[] = []
  for (const line of rawLines) {
    if (line.length > 180) {
      const parts = line
        .split(SECTION_SPLIT_RE)
        .map(part => part.trim())
        .filter(Boolean)
      blocks.push(...parts)
    } else {
      blocks.push(line)
    }
  }
  return blocks
}

function renderInlineCode(text: string): ReactNode {
  const parts = text.split(/(`[^`\n]+`)/g)
  if (parts.length === 1) return text
  return parts.map((part, index) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2
      ? <code key={index} className="daily-analysis-code">{part.slice(1, -1)}</code>
      : <span key={index}>{part}</span>,
  )
}

function ReadableProse({
  text,
  collapsible = true,
  previewBlocks = 3,
  previewChars = 360,
}: {
  text: string
  collapsible?: boolean
  previewBlocks?: number
  previewChars?: number
}) {
  const [expanded, setExpanded] = useState(false)
  const blocks = splitReadableBlocks(text)
  if (!blocks.length) return null

  const needsCollapse =
    collapsible && (blocks.length > previewBlocks || text.length > previewChars)

  let visibleBlocks = blocks
  if (needsCollapse && !expanded) {
    const picked: string[] = []
    let chars = 0
    for (const block of blocks) {
      if (picked.length > 0 && (picked.length >= previewBlocks || chars + block.length > previewChars)) {
        break
      }
      picked.push(block)
      chars += block.length
    }
    visibleBlocks = picked
  }

  return <div className="daily-analysis-prose">
    {visibleBlocks.map((block, index) => {
      const match = HEADING_PREFIX_RE.exec(block)
      if (match) {
        return <p key={index} className="daily-analysis-block">
          <strong className="daily-analysis-block-label">{match[1]}</strong>
          {renderInlineCode(match[2])}
        </p>
      }
      return <p key={index} className="daily-analysis-block">{renderInlineCode(block)}</p>
    })}
    {needsCollapse && (
      <Button
        type="link"
        size="small"
        className="daily-analysis-expand-btn"
        onClick={() => setExpanded(prev => !prev)}
      >
        {expanded ? '收起详情' : `展开完整说明（共 ${blocks.length} 段）`}
      </Button>
    )}
  </div>
}

function parsePullRequestLink(url: string): { repo: string; number: string } | null {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([0-9]+)/i.exec(url)
  if (!match) return null
  return { repo: match[1], number: match[2] }
}

function Sources({ items }: { items: Evidence[] }) {
  return <ul className="daily-analysis-list">{items.map((e, i) => {
    const meta = evidenceKinds[e.kind]
    return <li key={i}>
      {meta && <Tag color={meta.color} className="daily-evidence-kind-tag">{meta.label}</Tag>}
      <span>{renderInlineCode(e.detail)}</span>
      {/^https:\/\//i.test(e.url) && (
        <a className="daily-evidence-link" href={e.url} target="_blank" rel="noreferrer">查看证据 ↗</a>
      )}
    </li>
  })}</ul>
}

function ComparisonBar({ comparisons }: { comparisons?: Comparison[] }) {
  if (!comparisons?.length) return null
  return <div className="daily-comparison-bar">
    {comparisons.map(item => {
      const shortFail = item.failed_sha.slice(0, 8)
      const shortPass = item.successful_sha?.slice(0, 8) ?? null
      const same = item.successful_sha === item.failed_sha
      const compareUrl =
        item.successful_sha && !same
          ? `https://github.com/${item.repository}/compare/${item.successful_sha}...${item.failed_sha}`
          : null
      return <div key={item.repository} className="daily-comparison-item">
        <span className="daily-comparison-repo">{item.repository}</span>
        {same ? (
          <span className="daily-comparison-sha">
            <code>{shortFail}</code>
            <Tag className="daily-comparison-tag">无变化</Tag>
          </span>
        ) : compareUrl ? (
          <a className="daily-comparison-sha" href={compareUrl} target="_blank" rel="noreferrer">
            <code>{shortPass}</code> → <code>{shortFail}</code> ↗
          </a>
        ) : (
          <span className="daily-comparison-sha">
            无基线 → <code>{shortFail}</code>
          </span>
        )}
      </div>
    })}
  </div>
}

function MissingInformation({ items }: { items: string[] }) {
  if (!items.length) return null
  return <div className="daily-classification-missing">
    <strong>待核实</strong>
    <ul className="daily-analysis-list">
      {items.map((item, index) => <li key={index}>{renderInlineCode(item)}</li>)}
    </ul>
  </div>
}

export function ClassificationTag({ category }: { category: string }) {
  const cat = categories[category] || { label: category, color: 'blue' }
  return <Tag color={cat.color}>{cat.label}</Tag>
}

export function ClassificationFinding({ classification: c }: { classification: NonNullable<Advice['classification']> }) {
  return <div className="daily-classification-finding">
    <ClassificationTag category={c.category} />
    <ReadableProse text={c.summary} previewBlocks={4} previewChars={400} />
    {c.evidence.length > 0 && (
      <Collapse
        size="small"
        items={[{ key: 'e', label: `分类依据（${c.evidence.length} 条）`, children: <Sources items={c.evidence} /> }]}
      />
    )}
    <MissingInformation items={c.missing_information} />
  </div>
}

function CandidatePrCard({ pr }: { pr: { url: string; detail: string; evidence: Evidence[] } }) {
  const parsed = parsePullRequestLink(pr.url)
  return <div className="daily-pr-card">
    <div className="daily-pr-card-header">
      <Space size={6} wrap>
        {parsed ? (
          <>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>PR #{parsed.number}</Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{parsed.repo}</Typography.Text>
          </>
        ) : (
          <Tag color="blue" style={{ marginInlineEnd: 0 }}>候选 PR</Tag>
        )}
      </Space>
      {/^https:\/\//i.test(pr.url) && (
        <a href={pr.url} target="_blank" rel="noreferrer" className="daily-pr-card-link">查看 PR ↗</a>
      )}
    </div>
    <ReadableProse text={pr.detail} previewBlocks={2} previewChars={260} />
    {pr.evidence.length > 0 && (
      <Collapse
        size="small"
        className="daily-pr-evidence-collapse"
        items={[{ key: 'ev', label: `证据链（${pr.evidence.length} 条）`, children: <Sources items={pr.evidence} /> }]}
      />
    )}
  </div>
}

export function LocalizationFinding({ data, showTitle = true }: { data: Advice; showTitle?: boolean }) {
  const loc = data.localization
  return <div className="daily-localization-finding">
    {loc && <>
      {showTitle && <Typography.Title level={5} style={{ margin: 0 }}>引入问题的候选 PR</Typography.Title>}
      {loc.candidate_prs.length > 0 ? (
        <div className="daily-pr-card-list">
          {loc.candidate_prs.map(pr => <CandidatePrCard key={pr.url} pr={pr} />)}
        </div>
      ) : (
        <Tag className="daily-no-candidate-tag">暂无有因果证据支持的候选 PR</Tag>
      )}
      <ComparisonBar comparisons={loc.comparisons} />
      <ReadableProse text={loc.summary} previewBlocks={3} previewChars={360} />
      <MissingInformation items={loc.missing_information} />
    </>}
    {data.localization_error && <p role="alert" className="daily-analysis-error">PR 定位未完成 · {data.localization_error}</p>}
  </div>
}

function useFailureAdvice(failureId: string) {
  return useQuery({
    queryKey: ['daily-pipeline', 'failure-advice', failureId],
    queryFn: ({ signal }) => getAdvice(failureId, signal),
    refetchOnWindowFocus: true,
    staleTime: 0,
    retry: false,
    refetchInterval: q => q.state.data?.some(isActive) ? 3000 : false,
  })
}

export function StageRecommendation({ failureId, stage, canRequest }: {
  failureId: string
  stage: 'classify' | 'locate'
  canRequest: boolean
}) {
  const history = useFailureAdvice(failureId)
  const evaluation = useInlineEvaluation()
  const isClassification = stage === 'classify'
  const title = isClassification ? 'Agent 推荐分类' : '引入问题的候选 PR'
  const turns = history.data || []
  const latest = turns.filter(t => t.kind === stage || t.kind === 'analysis').pop()
  const busy = turns.some(isActive)
  useDailyQueryError(history, 'Agent 建议读取失败')
  const submit = useMutation({
    mutationFn: () => requestAdvice(failureId, undefined, stage),
    onSuccess: () => history.refetch(),
    onError: error => {
      const detail = isAxiosError(error) && error.response?.data?.detail
      void message.error(typeof detail === 'string' ? detail : '提交分析请求失败')
      void history.refetch()
    },
  })
  const data = latest?.analysis
  let content
  if (history.isLoading) content = <Spin size="small" aria-label="正在加载分析建议" />
  else if (latest && isActive(latest)) content = null
  else if (latest?.status === 'failed') content = latest.error || '分析失败'
  else if (isClassification && data?.classification) content = <ClassificationFinding classification={data.classification} />
  else if (!isClassification && data && (data.localization || data.localization_error)) {
    content = <LocalizationFinding data={data} showTitle={false} />
  } else content = history.isError ? '建议暂时无法读取' : isClassification ? '暂无分类建议' : '暂无 PR 定位建议'
  return <section className="daily-processing-recommendation" aria-label={title}>
    <div className="daily-recommendation-heading daily-cases-actions">
      <Typography.Text className="daily-failure-section-title">{title}</Typography.Text>
      {canRequest && evaluation.editable && <Button size="small" type="primary"
        loading={submit.isPending} disabled={busy || history.isLoading} onClick={() => submit.mutate()}>
        {isClassification ? '获取分类建议' : '定位 PR'}
      </Button>}
    </div>
    {latest && <>
      <Typography.Text type="secondary">{analysisTriggerLabel(latest)} · {formatCollectionTime(latest.createdAt)}</Typography.Text>
      <AnalysisActivity key={latest.id} turn={latest} />
    </>}
    {content && <div className="daily-agent-conclusion" aria-live="polite">
      {latest?.status === 'completed' && data && <strong>分析结论</strong>}
      {content}
      {latest?.canEvaluate && <ResultEvaluation key={latest.id} row={latest} evaluation={evaluation}
        field={isClassification ? 'classification' : 'localization'} />}
    </div>}
  </section>
}

const eventNames: Record<string, string> = { started: '开始调用', recovered: '中断后恢复', stage: '分析阶段',
  'step/start': '模型开始调用', 'step/end': '模型完成调用', 'turn/start': '开始轮次', 'turn/end': '结束轮次',
  'tool/call': '调用工具', 'tool/result': '工具返回', 'llm/retry': '模型重试' }

export default function AnalysisAdvice({ failure }: { failure: DailyFailedCaseDetail }) {
  const { currentStageId, stages } = failure.processingFlow
  const current = stages.find(stage => stage.id === currentStageId)
  const code = current?.stageCode ?? current?.id
  if (code !== 'classify' && code !== 'locating') return null
  return <AnalysisPanel key={failure.id} failureId={failure.id} />
}

function AnalysisPanel({ failureId }: { failureId: string }) {
  const [question, setQuestion] = useState('')
  const evaluation = useInlineEvaluation()
  const canAsk = evaluation.editable
  const query = useFailureAdvice(failureId)
  const refresh = useDailyRefreshFeedback(query.refetch)
  const mutation = useMutation({ mutationFn: (text?: string) => requestAdvice(failureId, text), onSuccess: async () => {
    setQuestion('')
    await query.refetch()
  }, onError: async error => {
    const detail = isAxiosError(error) && error.response?.data?.detail
    message.error(typeof detail === 'string' ? detail : '提交分析请求失败')
    await query.refetch()
  } })
  const turns = query.data || []
  const busy = turns.some(isActive) || mutation.isPending
  return <Spin spinning={query.isLoading} wrapperClassName="daily-processing-loading"><Card size="small" title="Agent 分析建议" style={{ marginTop: 16 }}
    extra={<Space><Button size="small" loading={refresh.pending} onClick={() => void refresh.run()}>刷新</Button>{canAsk &&
      <Button size="small" type="primary" disabled={busy || refresh.pending} onClick={() => mutation.mutate(undefined)}>{turns.length ? '重新分析' : '分析用例'}</Button>}</Space>}>
    {query.isError && <p role="alert">分析记录读取失败，请刷新重试。</p>}
    <Tabs items={[{ key: 'advice', label: '分析与对话', children: <>
      {!turns.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无分析建议" />}
      {turns.map(t => <section key={t.id} style={{ marginBottom: 16 }}>
        <Space wrap><strong>{t.kind === 'chat' ? t.operator || '执行人' : analysisTriggerLabel(t)}</strong><Tag>{states[t.status]}</Tag><Typography.Text type="secondary">{localTime(t.createdAt)}</Typography.Text></Space>
        {t.question && <p style={{ whiteSpace: 'pre-wrap' }}>{t.question}</p>}
        {t.kind !== 'chat' && <AnalysisActivity turn={t} />}
        {t.analysis && <Typography.Title level={5}>分析结论</Typography.Title>}
        {t.analysis?.classification && <ClassificationFinding classification={t.analysis.classification} />}
        {t.analysis && <LocalizationFinding data={t.analysis} />}
        {t.canEvaluate && <ResultEvaluation row={t} evaluation={evaluation} />}
        {t.answer && <ReadableProse text={t.answer} collapsible={false} />}
        {t.error && <p role="alert">{t.error}</p>}
      </section>)}
      {canAsk && <Space.Compact style={{ width: '100%' }}><Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }}
        value={question} maxLength={4000} placeholder="针对这个失败用例追问…" onChange={e => setQuestion(e.target.value)} />
        <Button type="primary" disabled={busy || !question.trim()} onClick={() => mutation.mutate(question.trim())}>发送</Button></Space.Compact>}
    </> }, { key: 'logs', label: '调用日志', children: turns.length ? <Collapse items={[...turns].reverse().map(t => ({
      key: t.id, label: [localTime(t.createdAt), t.model, states[t.status]].filter(Boolean).join(' · '),
      children: <>{t.events.map((e, i) => <div key={i}><Typography.Text type="secondary">{localTime(e.time)} </Typography.Text>
        {e.kind === 'llm/retry' ? retryLabel(e) : (eventNames[e.kind] || e.kind)} {e.step != null && ('· 第 ' + e.step + ' 步')} {e.tool} {e.callId} {e.detail} {e.kind === 'tool/result' && (e.failed ? '失败' : '成功')}</div>)}
        {t.error && <p>{t.error}</p>}{!t.events.length && !t.error && '等待调用'}</>,
    }))} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无调用记录" /> }]} />
  </Card></Spin>
}
