import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { Button, Empty, Tag } from 'antd'
import {
  AlertOutlined, AppstoreOutlined, ArrowRightOutlined, CheckCircleOutlined,
  ClockCircleOutlined, ExperimentOutlined, GithubOutlined, IssuesCloseOutlined,
  PullRequestOutlined, ReloadOutlined, ScheduleOutlined,
} from '@ant-design/icons'
import dayjs from 'dayjs'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import { QueryFailure } from '../components/QueryFailure'
import { useDailyData } from '../hooks/useDailySummary'
import {
  getModelLatestResults, getWorkflowLatestResults, type ModelLatestResult, type WorkflowLatestResult,
} from '../services/dashboard'
import { getSystemStatus } from '../services/systemConfig'
import { formatDuration, renderConclusionTag, renderStatusTag } from '../utils/ciRenderers'
import { formatTimezone } from '../utils/timezone'
import './OperationsOverview.css'

const blocked = new Set(['failure', 'timed_out', 'startup_failure', 'action_required'])

function Metric({ title, value, note, to, tone = '' }: {
  title: string
  value: ReactNode
  note: string
  to: string
  tone?: string
}) {
  return (
    <Link to={to} className={`ws-section-card ops-metric ${tone}`}>
      <span>{title}</span>
      <strong>{value}</strong>
      <small>{note}</small>
      <ArrowRightOutlined aria-hidden />
    </Link>
  )
}

function Results<T>({ query, subject, empty, render }: {
  query: UseQueryResult<T[]>
  subject: string
  empty: string
  render: (item: T) => ReactNode
}) {
  if (query.isLoading) return (
    <div className="ws-section-card ops-pending" aria-busy="true">
      <RefreshProgress label={`正在加载${subject}`} />
    </div>
  )
  return (
    <>
      {query.isError && (
        <QueryFailure subject={subject} error={query.error} hasData={!!query.data}
          retrying={query.isFetching} onRetry={() => query.refetch()} />
      )}
      {query.data && (query.data.length > 0 ? (
        <div className="ops-grid ops-results">{query.data.map(render)}</div>
      ) : (
        <div className="ws-section-card ops-empty">
          <Empty description={empty} image={Empty.PRESENTED_IMAGE_SIMPLE} />
        </div>
      ))}
    </>
  )
}

function RunLink({ url, name }: { url: string | null; name: string }) {
  if (!url) return null
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`在 GitHub 查看 ${name} 运行`} title="在 GitHub 查看运行">
      <GithubOutlined />
    </a>
  )
}

function WorkflowCard({ result }: { result: WorkflowLatestResult }) {
  const { workflow_name: name, hardware, latest_run: run } = result
  const tone = !run ? '' : blocked.has(run.conclusion ?? '') ? 'is-risk'
    : run.conclusion === 'success' ? 'is-pass' : run.conclusion === 'cancelled' ? 'is-warn' : 'is-active'
  return (
    <article className={`ws-section-card ops-result ${tone}`}>
      <header>
        <h3>{run ? <Link to={`/ci/runs/${run.run_id}`}>{name}</Link> : name}</h3>
        {hardware && hardware !== 'unknown' && <Tag>{hardware}</Tag>}
        {run && <RunLink url={run.github_html_url} name={name} />}
      </header>
      {run ? (
        <>
          <div className="ops-outcome">
            {run.status && renderStatusTag(run.status)}
            {run.conclusion && renderConclusionTag(run.conclusion)}
            <span>#{run.run_id}</span>
          </div>
          <footer>
            <span>耗时 {run.duration_seconds === 0 ? '0s' : formatDuration(run.duration_seconds)}</span>
            <span>运行时间 {formatTimezone(run.started_at, 'MM-DD HH:mm')}</span>
          </footer>
        </>
      ) : <span className="ops-no-run">暂无运行</span>}
    </article>
  )
}

function ModelCard({ model }: { model: ModelLatestResult }) {
  const { status, model_name: name } = model
  const tone = status === 'success' ? 'is-pass' : status === 'failure' ? 'is-risk' : ''
  return (
    <article className={`ws-section-card ops-result ${tone}`}>
      <header>
        <h3><Link to={`/models/${model.model_id}`}>{name}</Link></h3>
        <RunLink url={model.github_html_url} name={name} />
      </header>
      <div className="ops-outcome">
        {status === 'running' ? renderStatusTag('in_progress') : status ? renderConclusionTag(status)
          : <Tag>{model.report_id == null ? '暂无报告' : '未判定'}</Tag>}
        {model.series && <span>系列：{model.series}</span>}
      </div>
      <dl className="ops-values">
        {model.accuracy != null && <div><dt>准确率</dt><dd>{(model.accuracy * 100).toFixed(2)}%</dd></div>}
        {model.throughput != null && <div><dt>吞吐量</dt><dd>{model.throughput.toFixed(2)} tok/s</dd></div>}
        {model.first_token_latency != null && <div><dt>首 Token 延迟</dt><dd>{model.first_token_latency.toFixed(2)} ms</dd></div>}
      </dl>
      {model.created_at && <footer>运行时间 {formatTimezone(model.created_at, 'MM-DD HH:mm')}</footer>}
    </article>
  )
}

function ActivityCard({ project, title, query }: {
  project: string
  title: string
  query: ReturnType<typeof useDailyData>
}) {
  const { data, isError, isFetching, isLoading } = query
  const counts = data?.counts
  return (
    <article className="ws-section-card ops-activity">
      <h3><Link to={`/github-activity/${project}`}><GithubOutlined /> {title} <ArrowRightOutlined /></Link></h3>
      {isError && <QueryFailure subject={title} hasData={!!data} error={query.error}
        retrying={isFetching} onRetry={() => query.refetch()} />}
      {isLoading && <RefreshProgress label={`正在加载${title} 项目动态`} />}
      {counts && (data.has_data || counts.prs || counts.issues || counts.commits ? (
        <dl className="ops-values">
          <div><dt><PullRequestOutlined /> 新增 PR</dt><dd>{counts.prs}</dd></div>
          <div><dt><IssuesCloseOutlined /> 新增 Issue</dt><dd>{counts.issues}</dd></div>
          <div><dt><CheckCircleOutlined /> Commit</dt><dd>{counts.commits}</dd></div>
        </dl>
      ) : <span className="ops-no-run">当日无数据</span>)}
    </article>
  )
}

export default function OperationsOverview() {
  const ci = useQuery({ queryKey: ['workflow-latest-results'], queryFn: getWorkflowLatestResults })
  const models = useQuery({ queryKey: ['models-latest-results'], queryFn: getModelLatestResults })
  const system = useQuery({ queryKey: ['system-status'], queryFn: getSystemStatus, retry: false })
  const yesterday = dayjs().subtract(1, 'day').format('YYYY-MM-DD')
  const ascend = useDailyData('ascend', yesterday)
  const vllm = useDailyData('vllm', yesterday)
  const queries = [ci, models, system, ascend, vllm]
  const initialLoad = queries.every(q => q.isLoading)
  const refreshing = queries.some(q => q.isRefetching)
  const runs = (ci.data ?? []).flatMap(item => item.latest_run ? [item.latest_run] : [])
  const total = ci.data?.length ?? 0
  const passed = runs.filter(run => run.conclusion === 'success').length
  const risks = runs.filter(run => blocked.has(run.conclusion ?? '')).length
  const running = runs.filter(run => run.status === 'in_progress').length
  const modelTotal = models.data?.length ?? 0
  const hasReports = models.data?.some(model => model.report_id != null)
  const verified = models.data?.filter(model => model.status === 'success').length
  const ciNote = ci.isError && !ci.data ? 'CI 数据加载失败' : ci.isLoading ? '正在加载' :
    total ? '暂无运行记录' : '暂无已启用的 Workflow'
  const modelNote = hasReports ? '最新验证成功的模型' : modelTotal ? `已配置 ${modelTotal} 个模型，暂无报告` :
    models.isLoading ? '正在加载' : models.isError ? '模型结果加载失败' : '暂无模型数据'
  const scheduler = system.data?.scheduler
  const nextSync = scheduler?.tasks?.ci_sync?.next_sync
  const healthy = system.data?.database.connected && scheduler?.running
  const syncNote = !scheduler ? '同步计划未知' : !scheduler.running ? '调度已暂停' :
    nextSync ? `下次同步 ${formatTimezone(nextSync, 'HH:mm')}` : '等待同步计划'
  const successRate = total && runs.length ? `${Math.round(passed / total * 100)}%` : '—'

  return (
    <div className="stripe-dashboard-page ws-container-scope ws-stack ws-stack--lg ops-overview">
      <header className="ops-hero">
        <h1>社区运营总览</h1>
        {system.data && (
          <div className="ops-meta">
            <span className={`workspace-status-pill ${healthy ? 'is-ok' : 'is-warn'}`}>
              {healthy ? <CheckCircleOutlined /> : <AlertOutlined />}
              {!system.data.database.connected ? '数据库异常' : healthy ? '核心服务正常' : '调度已暂停'}
            </span>
            <span><ClockCircleOutlined /> 更新于 {formatTimezone(system.data.timestamp, 'HH:mm:ss')}</span>
          </div>
        )}
        <div className="ws-section-actions">
          <Link to="/?view=shortcuts" className="ops-shortcut"><AppstoreOutlined /> 快捷入口</Link>
          <Button icon={<ReloadOutlined />} disabled={queries.some(q => q.isLoading)}
            loading={refreshing} onClick={() => queries.forEach(q => void q.refetch())}>
            刷新
          </Button>
        </div>
      </header>
      {system.isError && <QueryFailure subject="服务状态" error={system.error} hasData={!!system.data}
        retrying={system.isFetching} onRetry={() => system.refetch()} />}
      {initialLoad ? <LoadingState layout="page" label="正在加载运营总览" /> : (
        <>
          <section className="ops-grid ops-summary" aria-label="关键运营指标">
            <Metric title="CI 健康度" tone="is-primary" value={successRate} to="/ci/workflow-status"
              note={runs.length ? `${passed}/${total} 个 Workflow 最近运行成功` : total ? `已启用 ${total} 个 Workflow` : ciNote} />
            <Metric title="需要关注" tone={risks ? 'is-risk' : ''} value={runs.length ? risks : '—'}
              note={runs.length ? '失败或阻塞的 CI 运行' : ciNote} to="/ci/workflow-status" />
            <Metric title="模型验证" to="/models" note={modelNote}
              value={hasReports ? <>{verified}<small> / {modelTotal}</small></> : '—'} />
            <Metric title="运行态" to="/ci/workflow-status"
              value={runs.length ? running : '—'} note={syncNote} />
          </section>

          {runs.length > 0 && !ci.isError && (
            <div className={`ops-attention ${risks ? 'is-risk' : ''}`}>
              {risks ? <AlertOutlined /> : <CheckCircleOutlined />}
              <span>{risks ? `${risks} 个交付风险需要处理` : '已采集的运行暂无失败或阻塞'}
                {runs.length < total && `，另有 ${total - runs.length} 个 Workflow 暂无运行记录`}
              </span>
              <Link to={risks ? '/issue-diagnosis' : '/pr-pipeline'}>
                {risks ? '开始诊断' : '查看 PR 流水线'} <ArrowRightOutlined />
              </Link>
            </div>
          )}

          <section aria-labelledby="ops-ci">
            <div className="ops-heading">
              <h2 id="ops-ci"><ScheduleOutlined /> CI 最新结果</h2>
              <Link to="/ci/daily-report">综合报告 <ArrowRightOutlined /></Link>
            </div>
            <Results query={ci} subject="CI 最新结果" empty="暂无已启用的 Workflow"
              render={item => <WorkflowCard key={item.workflow_name} result={item} />} />
          </section>

          <section aria-labelledby="ops-models">
            <div className="ops-heading">
              <h2 id="ops-models"><ExperimentOutlined /> 模型最新结果</h2>
              <Link to="/models">模型验证 <ArrowRightOutlined /></Link>
            </div>
            <Results query={models} subject="模型最新结果" empty="暂无模型数据"
              render={item => <ModelCard key={item.model_id} model={item} />} />
          </section>

          <section aria-labelledby="ops-activity">
            <div className="ops-heading">
              <h2 id="ops-activity"><GithubOutlined /> 社区项目动态</h2>
              <time dateTime={yesterday}>{yesterday}</time>
            </div>
            <div className="ops-grid ops-projects">
              <ActivityCard project="ascend" title="vLLM Ascend" query={ascend} />
              <ActivityCard project="vllm" title="vLLM" query={vllm} />
            </div>
          </section>
        </>
      )}
    </div>
  )
}
