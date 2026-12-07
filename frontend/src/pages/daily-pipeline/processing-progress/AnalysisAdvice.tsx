import AnalysisActivity from './AnalysisActivity'
import { retryLabel } from './analysisRetryLabel'
import { useState } from 'react'
import { Button, Card, Collapse, Empty, Input, Space, Spin, Tabs, Tag, Typography, message } from 'antd'
import { useMutation, useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import type { DailyFailedCaseDetail } from '../../../types/dailyPipeline'
import { useCurrentUser } from '../../../hooks/useCurrentUser'
import { useDailyRefreshFeedback } from '../shared/useDailyRefreshFeedback'
import { useDailyQueryError } from '../shared/useDailyQueryError'
import { getAdvice, requestAdvice, type Advice, type AdviceTurn, type Evidence } from '../../../services/dailyAnalysis'

const categories: Record<string, string> = { code: '代码问题', environment: '环境问题', version_compatibility: '版本配套问题', insufficient_evidence: '证据不足' }
const states = { pending: '排队中', running: '分析中', completed: '已完成', failed: '失败' }
const isActive = (row: AdviceTurn) => row.status === 'pending' || row.status === 'running'
const localTime = (timestamp: string) => new Date(timestamp).toLocaleString()

function Sources({ items }: { items: Evidence[] }) {
  return <ul className="daily-analysis-list">{items.map((e, i) => <li key={i}>{e.detail} {/^https:\/\//i.test(e.url) &&
    <a href={e.url} target="_blank" rel="noreferrer">查看证据</a>}</li>)}</ul>
}

function ClassificationFinding({ classification: c }: { classification: NonNullable<Advice['classification']> }) {
  return <div className="daily-classification-finding">
    <Tag color="blue">{categories[c.category] || c.category}</Tag>
    <p>{c.summary}</p>
    {c.evidence.length > 0 && <Collapse size="small" items={[{ key: 'e', label: '分类依据', children: <Sources items={c.evidence} /> }]} />}
    {c.missing_information.length > 0 && <div className="daily-classification-missing">
      <strong>待核实</strong>
      <ul className="daily-analysis-list">
        {c.missing_information.map((item, index) => <li key={index}>{item}</li>)}
      </ul>
    </div>}
  </div>
}

function LocalizationFinding({ data, showTitle = true }: { data: Advice; showTitle?: boolean }) {
  const loc = data.localization
  return <>
    {loc && <>{showTitle && <Typography.Title level={5}>引入问题的候选 PR</Typography.Title>}<p>{loc.summary}</p>
      {!loc.candidate_prs.length && <p>暂无有证据支持的候选 PR</p>}
      {loc.candidate_prs.map(pr => <div key={pr.url}><a href={pr.url} target="_blank" rel="noreferrer">{pr.url}</a>
        <p>{pr.detail}</p><Sources items={pr.evidence} /></div>)}
      {loc.missing_information.map((s, i) => <p key={i}>待核实 · {s}</p>)}</>}
    {data.localization_error && <p role="alert">PR 定位未完成 · {data.localization_error}</p>}
  </>
}

function useFailureAdvice(failureId: string) {
  return useQuery({
    queryKey: ['daily-pipeline', 'failure-advice', failureId],
    queryFn: () => getAdvice(failureId),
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
  const { data: user } = useCurrentUser()
  const admin = user?.role === 'admin' || user?.role === 'super_admin'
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
      {canRequest && admin && <Button size="small" type="primary"
        loading={submit.isPending} disabled={busy || history.isLoading} onClick={() => submit.mutate()}>
        {isClassification ? '获取分类建议' : '定位 PR'}
      </Button>}
    </div>
    {latest && <AnalysisActivity key={latest.id} turn={latest} />}
    {content && <div className="daily-agent-conclusion" aria-live="polite">
      {latest?.status === 'completed' && data && <strong>分析结论</strong>}
      {content}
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
  const { data: user } = useCurrentUser()
  const canAsk = user?.role === 'admin' || user?.role === 'super_admin'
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
  return <Spin spinning={query.isLoading || refresh.pending} wrapperClassName="daily-processing-loading"><Card size="small" title="Agent 分析建议" style={{ marginTop: 16 }}
    extra={<Space><Button size="small" onClick={() => void refresh.run()}>刷新</Button>{canAsk &&
      <Button size="small" type="primary" disabled={busy} onClick={() => mutation.mutate(undefined)}>{turns.length ? '重新分析' : '分析用例'}</Button>}</Space>}>
    {query.isError && <p role="alert">分析记录读取失败，请刷新重试。</p>}
    <Tabs items={[{ key: 'advice', label: '分析与对话', children: <>
      {!turns.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无分析建议" />}
      {turns.map(t => <section key={t.id} style={{ marginBottom: 16 }}>
        <Space wrap><strong>{t.kind === 'chat' ? t.operator || '执行人' : ({ analysis: '失败分析', classify: '问题分类', locate: 'PR 定位' })[t.kind]}</strong><Tag>{states[t.status]}</Tag><Typography.Text type="secondary">{localTime(t.createdAt)}</Typography.Text></Space>
        {t.question && <p style={{ whiteSpace: 'pre-wrap' }}>{t.question}</p>}
        {t.kind !== 'chat' && <AnalysisActivity turn={t} />}
        {t.analysis && <Typography.Title level={5}>分析结论</Typography.Title>}
        {t.analysis?.classification && <ClassificationFinding classification={t.analysis.classification} />}
        {t.analysis && <LocalizationFinding data={t.analysis} />}
        {t.answer && <p style={{ whiteSpace: 'pre-wrap' }}>{t.answer}</p>}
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
