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
import { preloadRoute } from '../utils/routePreload'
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
    <Link
      to={to}
      className={`ws-kpi-item ws-kpi-item--interactive ops-metric ${tone}`.trim()}
      onMouseEnter={() => preloadRoute(to)}
      onFocus={() => preloadRoute(to)}
    >
      <span className="ws-kpi-label ops-metric-label">
        {tone && <span className="ws-kpi-dot ops-metric-dot" aria-hidden />}
        <span>{title}</span>
        <ArrowRightOutlined className="ops-metric-arrow" aria-hidden />
      </span>
      <strong className="ws-kpi-value ops-metric-value">{value}</strong>
      <small className="ws-kpi-meta ops-metric-note">{note}</small>
    </Link>
  )
}

function Results<T>({ query, subject, empty, gridClassName, render }: {
  query: UseQueryResult<T[]>
  subject: string
  empty: string
  gridClassName?: string
  render: (item: T) => ReactNode
}) {
  if (query.isLoading) return (
    <div className="ws-section-card ops-pending" aria-busy="true">
      <LoadingState layout="section" label={`正在加载${subject}`} />
    </div>
  )
  return (
    <div className="ops-results-stage" aria-busy={query.isRefetching || undefined}>
      {query.isRefetching && <RefreshProgress label={`正在刷新${subject}`} />}
      {query.isError && (
        <QueryFailure subject={subject} error={query.error} hasData={!!query.data}
          retrying={query.isFetching} onRetry={() => query.refetch()} />
      )}
      {query.data && (query.data.length > 0 ? (
        <div className={`ops-grid ops-results ${gridClassName ?? ''}`.trim()}>{query.data.map(render)}</div>
      ) : (
        <div className="ws-section-card ops-empty">
          <Empty description={empty} image={Empty.PRESENTED_IMAGE_SIMPLE} />
        </div>
      ))}
    </div>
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
  const runPath = run ? `/ci/runs/${run.run_id}` : undefined
  return (
    <article className={`ws-section-card ops-result ${tone}`.trim()}>
      <header>
        <span className="ops-status-dot" aria-hidden />
        <h3>
          {runPath ? (
            <Link
              to={runPath}
              onMouseEnter={() => preloadRoute(runPath)}
              onFocus={() => preloadRoute(runPath)}
            >
              {name}
            </Link>
          ) : name}
        </h3>
        {hardware && hardware !== 'unknown' && <Tag className="ops-hw-tag">{hardware}</Tag>}
        {run && <RunLink url={run.github_html_url} name={name} />}
      </header>
      {run ? (
        <>
          <div className="ops-outcome">
            <div className="ops-outcome-tags">
              {run.status && renderStatusTag(run.status)}
              {run.conclusion && renderConclusionTag(run.conclusion)}
            </div>
            <span className="ops-run-id">#{run.run_id}</span>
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
  const tone = status === 'success' ? 'is-pass' : status === 'failure' ? 'is-risk'
    : status === 'running' ? 'is-active' : ''
  const modelPath = `/models/${model.model_id}`
  return (
    <article className={`ws-section-card ops-result ${tone}`.trim()}>
      <header>
        <span className="ops-status-dot" aria-hidden />
        <h3>
          <Link
            to={modelPath}
            onMouseEnter={() => preloadRoute(modelPath)}
            onFocus={() => preloadRoute(modelPath)}
          >
            {name}
          </Link>
        </h3>
        <RunLink url={model.github_html_url} name={name} />
      </header>
      <div className="ops-outcome">
        <div className="ops-outcome-tags">
          {status === 'running' ? renderStatusTag('in_progress') : status ? renderConclusionTag(status)
            : <Tag>{model.report_id == null ? '暂无报告' : '未判定'}</Tag>}
        </div>
        {model.series && <span className="ops-series">系列：{model.series}</span>}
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
  const activityPath = `/github-activity/${project}`
  return (
    <article className="ws-section-card ops-activity" aria-busy={isFetching || undefined}>
      <h3>
        <Link
          to={activityPath}
          onMouseEnter={() => preloadRoute(activityPath)}
          onFocus={() => preloadRoute(activityPath)}
        >
          <GithubOutlined /> {title} <ArrowRightOutlined />
        </Link>
      </h3>
      {isError && <QueryFailure subject={title} hasData={!!data} error={query.error}
        retrying={isFetching} onRetry={() => query.refetch()} />}
      {isFetching && <RefreshProgress label={`正在加载${title} 项目动态`} />}
      {counts ? (data.has_data || counts.prs || counts.issues || counts.commits ? (
        <dl className="ops-values ops-values--activity">
          <div><dt><PullRequestOutlined /> 新增 PR</dt><dd>{counts.prs}</dd></div>
          <div><dt><IssuesCloseOutlined /> 新增 Issue</dt><dd>{counts.issues}</dd></div>
          <div><dt><CheckCircleOutlined /> Commit</dt><dd>{counts.commits}</dd></div>
        </dl>
      ) : <span className="ops-no-run">当日无数据</span>) : !isLoading && !isError ? (
        <span className="ops-no-run">暂无动态</span>
      ) : null}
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
  const verified = models.data?.filter(model => model.status === 'success').length ?? 0
  const modelFailed = models.data?.filter(model => model.status === 'failure').length ?? 0
  const modelRunning = models.data?.filter(model => model.status === 'running').length ?? 0

  const ciNote = ci.isError && !ci.data ? 'CI 数据加载失败' : ci.isLoading ? '正在加载' :
    total ? '暂无运行记录' : '暂无已启用的 Workflow'
  const modelNote = hasReports ? '最新验证成功的模型' : modelTotal ? `已配置 ${modelTotal} 个模型，暂无报告` :
    models.isLoading ? '正在加载' : models.isError ? '模型结果加载失败' : '暂无模型数据'
  const scheduler = system.data?.scheduler
  const nextSync = scheduler?.tasks?.ci_sync?.next_sync
  const healthy = system.data?.database.connected && scheduler?.running
  const statusTone = !system.data?.database.connected ? 'is-danger' : healthy ? 'is-ok' : 'is-warn'
  const syncNote = !scheduler ? '同步计划未知' : !scheduler.running ? '调度已暂停' :
    nextSync ? `下次同步 ${formatTimezone(nextSync, 'HH:mm')}` : '等待同步计划'
  const successRate = total && runs.length ? `${Math.round(passed / total * 100)}%` : '—'
  const ciHealthTone = runs.length > 0 && risks === 0 && passed === total ? 'is-ok' : 'is-brand'
  const attentionPath = risks ? '/issue-diagnosis' : '/pr-pipeline'

  return (
    <div
      className="stripe-dashboard-page ws-container-scope ws-stack ws-stack--lg ops-overview"
      aria-busy={refreshing || undefined}
    >
      <header className="ws-page-header ops-hero">
        <div className="ops-hero-lead">
          <h1 className="ws-page-title">社区运营总览</h1>
          {system.data && (
            <div className="ws-page-meta ops-meta">
              <span className={`workspace-status-pill ${statusTone}`}>
                {healthy ? <CheckCircleOutlined /> : <AlertOutlined />}
                {!system.data.database.connected ? '数据库异常' : healthy ? '核心服务正常' : '调度已暂停'}
              </span>
              <span className="ops-sync-time">
                <ClockCircleOutlined aria-hidden /> 更新于 {formatTimezone(system.data.timestamp, 'HH:mm:ss')}
              </span>
            </div>
          )}
        </div>
        <div className="ws-section-actions ops-hero-actions">
          <Link
            to="/?view=shortcuts"
            className="ops-shortcut"
            onMouseEnter={() => preloadRoute('/')}
            onFocus={() => preloadRoute('/')}
          >
            <AppstoreOutlined /> 快捷工作台
          </Link>
          <Button
            className="ops-refresh-btn"
            icon={<ReloadOutlined />}
            disabled={queries.some(q => q.isLoading)}
            loading={refreshing}
            onClick={() => queries.forEach(q => void q.refetch())}
          >
            刷新
          </Button>
        </div>
      </header>
      {system.isError && <QueryFailure subject="服务状态" error={system.error} hasData={!!system.data}
        retrying={system.isFetching} onRetry={() => system.refetch()} />}
      {initialLoad ? <LoadingState layout="page" label="正在加载运营总览" /> : (
        <>
          <section className="ws-kpi-band ws-kpi-band--cols-4 ops-summary" aria-label="关键运营指标">
            {refreshing && <RefreshProgress label="正在刷新运营总览" />}
            <Metric title="CI 健康度" tone={ciHealthTone} value={successRate} to="/ci/workflow-status"
              note={runs.length ? `${passed}/${total} 个 Workflow 最近运行成功` : total ? `已启用 ${total} 个 Workflow` : ciNote} />
            <Metric title="需要关注" tone={risks ? 'is-risk' : runs.length ? 'is-ok' : ''} value={runs.length ? risks : '—'}
              note={runs.length ? '失败或阻塞的 CI 运行' : ciNote} to="/ci/workflow-status" />
            <Metric
              title="模型验证"
              tone={hasReports && modelFailed > 0 ? 'is-risk' : hasReports && verified > 0 ? 'is-ok' : ''}
              to="/models"
              note={modelNote}
              value={hasReports ? <>{verified}<small> / {modelTotal}</small></> : '—'}
            />
            <Metric title="运行态" tone={running > 0 ? 'is-running' : ''} to="/ci/workflow-status"
              value={runs.length ? running : '—'} note={syncNote} />
          </section>

          {runs.length > 0 && !ci.isError && (
            <div className={`ops-attention ${risks ? 'is-risk' : 'is-ok'}`}>
              {risks ? <AlertOutlined /> : <CheckCircleOutlined />}
              <span>{risks ? `${risks} 个交付风险需要处理` : '已采集的运行暂无失败或阻塞'}
                {runs.length < total && `，另有 ${total - runs.length} 个 Workflow 暂无运行记录`}
              </span>
              <Link
                to={attentionPath}
                onMouseEnter={() => preloadRoute(attentionPath)}
                onFocus={() => preloadRoute(attentionPath)}
              >
                {risks ? '开始诊断' : '查看 PR 流水线'} <ArrowRightOutlined />
              </Link>
            </div>
          )}

          <section aria-labelledby="ops-ci">
            <div className="ops-heading">
              <div className="ops-heading-group">
                <h2 id="ops-ci"><ScheduleOutlined /> CI 最新结果</h2>
                {total > 0 && (
                  <div className="ops-summary-pills" aria-label="CI 状态摘要">
                    <span className="ops-pill is-neutral">共 {total} 项</span>
                    {runs.length > 0 && passed > 0 && (
                      <span className="ops-pill is-ok"><CheckCircleOutlined aria-hidden /> 通过 {passed}</span>
                    )}
                    {runs.length > 0 && risks > 0 && (
                      <span className="ops-pill is-danger"><AlertOutlined aria-hidden /> 异常 {risks}</span>
                    )}
                    {runs.length > 0 && running > 0 && (
                      <span className="ops-pill is-active"><ClockCircleOutlined aria-hidden /> 进行中 {running}</span>
                    )}
                  </div>
                )}
              </div>
              <Link
                to="/ci/daily-report"
                className="ops-heading-link"
                onMouseEnter={() => preloadRoute('/ci/daily-report')}
                onFocus={() => preloadRoute('/ci/daily-report')}
              >
                综合报告 <ArrowRightOutlined />
              </Link>
            </div>
            <Results query={ci} subject="CI 最新结果" empty="暂无已启用的 Workflow"
              gridClassName="ops-results--ci"
              render={item => <WorkflowCard key={item.workflow_name} result={item} />} />
          </section>

          <section aria-labelledby="ops-models">
            <div className="ops-heading">
              <div className="ops-heading-group">
                <h2 id="ops-models"><ExperimentOutlined /> 模型最新结果</h2>
                {modelTotal > 0 && (
                  <div className="ops-summary-pills" aria-label="模型验证摘要">
                    <span className="ops-pill is-neutral">共 {modelTotal} 个</span>
                    {hasReports && verified > 0 && (
                      <span className="ops-pill is-ok"><CheckCircleOutlined aria-hidden /> 通过 {verified}</span>
                    )}
                    {hasReports && modelFailed > 0 && (
                      <span className="ops-pill is-danger"><AlertOutlined aria-hidden /> 异常 {modelFailed}</span>
                    )}
                    {hasReports && modelRunning > 0 && (
                      <span className="ops-pill is-active"><ClockCircleOutlined aria-hidden /> 进行中 {modelRunning}</span>
                    )}
                  </div>
                )}
              </div>
              <Link
                to="/models"
                className="ops-heading-link"
                onMouseEnter={() => preloadRoute('/models')}
                onFocus={() => preloadRoute('/models')}
              >
                模型验证 <ArrowRightOutlined />
              </Link>
            </div>
            <Results query={models} subject="模型最新结果" empty="暂无模型数据"
              gridClassName="ops-results--models"
              render={item => <ModelCard key={item.model_id} model={item} />} />
          </section>

          <section aria-labelledby="ops-activity">
            <div className="ops-heading">
              <div className="ops-heading-group">
                <h2 id="ops-activity"><GithubOutlined /> 社区项目动态</h2>
              </div>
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
