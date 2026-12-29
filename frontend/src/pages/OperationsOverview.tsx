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
import { usePermissions } from '../hooks/usePermissions'
import {
  getModelLatestResults, getWorkflowLatestResults, overview, type ModelLatestResult,
  type OverviewActivity, type OverviewStatus, type WorkflowLatestResult,
} from '../services/dashboard'
import { getDailyData } from '../services/dailySummary'
import { getSystemStatus } from '../services/systemConfig'
import { formatDuration, renderConclusionTag, renderStatusTag } from '../utils/ciRenderers'
import { preloadRoute } from '../utils/routePreload'
import { formatTimezone } from '../utils/timezone'
import { canVisit, type Can } from '../utils/routeAccess'
import './OperationsOverview.css'

const blocked = new Set(['failure', 'timed_out', 'startup_failure', 'action_required'])

function Metric({ title, value, note, to, tone = '', quiet = false }: {
  title: string
  value: ReactNode
  note: string
  to?: string
  tone?: string
  quiet?: boolean
}) {
  const content = (
    <>
      <span className="ws-kpi-label ops-metric-label">
        {tone && <span className="ws-kpi-dot ops-metric-dot" aria-hidden />}
        <span>{title}</span>
        {to && <ArrowRightOutlined className="ops-metric-arrow" aria-hidden />}
      </span>
      <strong className="ws-kpi-value ops-metric-value">{value}</strong>
      <small className="ws-kpi-meta ops-metric-note">{note}</small>
    </>
  )
  const className = `ws-kpi-item ops-metric ${tone} ${quiet ? 'ws-kpi-item--quiet' : ''}`.trim().replace(/\s+/g, ' ')
  if (!to) return <div className={className}>{content}</div>
  return (
    <Link to={to} className={`${className} ws-kpi-item--interactive`}
      onMouseEnter={() => preloadRoute(to)} onFocus={() => preloadRoute(to)}>
      {content}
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

function WorkflowCard({ result, details }: { result: WorkflowLatestResult; details: boolean }) {
  const { workflow_name: name, hardware, latest_run: run } = result
  const tone = !run ? '' : blocked.has(run.conclusion ?? '') ? 'is-risk'
    : run.conclusion === 'success' ? 'is-pass' : run.conclusion === 'cancelled' ? 'is-warn' : 'is-active'
  const runPath = run && details ? `/ci/runs/${run.run_id}` : undefined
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

function ModelCard({ model, details }: { model: ModelLatestResult; details: boolean }) {
  const { status, model_name: name } = model
  const tone = status === 'success' ? 'is-pass' : status === 'failure' ? 'is-risk'
    : status === 'running' ? 'is-active' : ''
  const modelPath = `/models/${model.model_id}`
  return (
    <article className={`ws-section-card ops-result ${tone}`.trim()}>
      <header>
        <span className="ops-status-dot" aria-hidden />
        <h3>
          {details ? <Link
            to={modelPath}
            onMouseEnter={() => preloadRoute(modelPath)}
            onFocus={() => preloadRoute(modelPath)}
          >
            {name}
          </Link> : name}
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

function useActivity(project: 'ascend' | 'vllm', date: string, full: boolean) {
  return useQuery<OverviewActivity>({
    queryKey: full ? ['daily-data', project, date] : ['overview', 'activity', project, date],
    queryFn: () => full ? getDailyData(project, date) : overview.activity(project),
  })
}

function ActivityCard({ project, title, query, details }: {
  project: string
  title: string
  query: UseQueryResult<OverviewActivity>
  details: boolean
}) {
  const { data, isError, isFetching, isLoading } = query
  const counts = data?.counts
  const activityPath = `/github-activity/${project}`
  return (
    <article className="ws-section-card ops-activity" aria-busy={isFetching || undefined}>
      <h3>
        {details ? <Link
          to={activityPath}
          onMouseEnter={() => preloadRoute(activityPath)}
          onFocus={() => preloadRoute(activityPath)}
        >
          <GithubOutlined /> {title} <ArrowRightOutlined />
        </Link> : <><GithubOutlined /> {title}</>}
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
  const can = usePermissions()
  // Never mount queries or render cached data after losing the page grant.
  if (!can('home.read')) return <Empty description="当前账号暂无可展示的看板数据" />
  return <OverviewContent can={can} />
}

function OverviewContent({ can }: { can: Can }) {
  const fullCI = can('ci.workflow.read')
  const fullModels = can('model.read')
  const fullProjects = can('project.read')
  const fullStatus = can('system.status')
  const ciPath = canVisit('/ci/workflow-status', can) ? '/ci/workflow-status' : undefined
  const modelPath = canVisit('/models', can) ? '/models' : undefined
  // 独立缓存键：撤销模块权限后不复用原始项目动态和系统状态。
  const ci = useQuery({
    queryKey: fullCI ? ['workflow-latest-results'] : ['overview', 'workflows'],
    queryFn: fullCI ? getWorkflowLatestResults : overview.workflows,
  })
  const models = useQuery({
    queryKey: fullModels ? ['models-latest-results'] : ['overview', 'models'],
    queryFn: fullModels ? getModelLatestResults : overview.models,
  })
  const system = useQuery<OverviewStatus>({
    queryKey: fullStatus ? ['system-status'] : ['overview', 'status'],
    queryFn: fullStatus ? getSystemStatus : overview.status, retry: false,
  })
  const pulls = useQuery({
    queryKey: ['overview', 'pull-requests'],
    queryFn: overview.pullRequests,
    staleTime: 60_000,
    retry: false,
  })
  const yesterday = formatTimezone(dayjs().subtract(1, 'day'), 'YYYY-MM-DD')
  const ascend = useActivity('ascend', yesterday, fullProjects)
  const vllm = useActivity('vllm', yesterday, fullProjects)
  const activityDate = ascend.data?.date ?? vllm.data?.date ?? yesterday
  const queries = [ci, models, system, pulls, ascend, vllm]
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
  const pullNote = pulls.isError ? (pulls.data ? '刷新失败，显示上次结果' : '加载失败，请刷新') :
    pulls.isLoading ? '正在加载' : pulls.data?.total ? `最近更新 · 共 ${pulls.data.total} 条` : '暂无数据'
  const scheduler = system.data?.scheduler
  const nextSync = scheduler?.tasks?.ci_sync?.next_sync
  const healthy = system.data?.database.connected && scheduler?.running
  const statusTone = !system.data?.database.connected ? 'is-danger' : healthy ? 'is-ok' : 'is-warn'
  const syncNote = !scheduler ? '同步计划未知' : !scheduler.running ? '调度已暂停' :
    nextSync ? `下次同步 ${formatTimezone(nextSync, 'HH:mm')}` : '等待同步计划'
  const successRate = runs.length ? `${Math.round((passed / runs.length) * 100)}%` : '—'
  const ciHealthTone = runs.length > 0 && risks === 0 && passed === runs.length ? 'is-ok' : 'is-brand'
  const attentionPath = risks ? '/issue-diagnosis' : '/pr-pipeline'

  return (
    <div
      className="stripe-dashboard-page ws-container-scope ws-stack ws-stack--lg ops-overview"
      aria-busy={refreshing || undefined}
    >
      <header className="ws-page-header ops-hero">
        <div className="ops-hero-lead">
          <h1 className="visually-hidden">社区运营总览</h1>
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
          <section className="ws-kpi-band ws-kpi-band--cols-5 ops-summary" aria-label="关键运营指标">
            {refreshing && <RefreshProgress label="正在刷新运营总览" />}
            <Metric title="CI 健康度" tone={ciHealthTone} value={successRate} to={ciPath}
              note={runs.length ? `${passed}/${runs.length} 个 Workflow 最近运行成功` : total ? `已启用 ${total} 个 Workflow` : ciNote} />
            <Metric title="需要关注" tone={risks > 0 ? 'is-risk' : ''} quiet={risks === 0} value={runs.length ? risks : '—'}
              note={runs.length ? '失败或阻塞的 CI 运行' : ciNote} to={ciPath} />
            <Metric
              title="模型验证"
              tone={hasReports && modelFailed > 0 ? 'is-risk' : hasReports && verified > 0 ? 'is-ok' : ''}
              quiet={!hasReports || (modelFailed === 0 && verified === 0)}
              to={modelPath}
              note={modelNote}
              value={hasReports ? <>{verified}<small> / {modelTotal}</small></> : '—'}
            />
            <Metric title="运行态" tone={running > 0 ? 'is-running' : ''} quiet={running === 0} to={ciPath}
              value={runs.length ? running : '—'} note={syncNote} />
            <Metric title="开放的 PR" quiet value={pulls.data?.total ? pulls.data.open_count : '—'} note={pullNote}
              to={canVisit('/pr-pipeline', can) ? '/pr-pipeline' : undefined} />
          </section>

          {runs.length > 0 && !ci.isError && (
            <div className={`ops-attention ${risks ? 'is-risk' : 'is-ok'}`}>
              {risks ? <AlertOutlined /> : <CheckCircleOutlined />}
              <span>{risks ? `${risks} 个交付风险需要处理` : '已采集的运行暂无失败或阻塞'}
                {runs.length < total && `，另有 ${total - runs.length} 个 Workflow 暂无运行记录`}
              </span>
              {canVisit(attentionPath, can) && (
                <Link
                  to={attentionPath}
                  onMouseEnter={() => preloadRoute(attentionPath)}
                  onFocus={() => preloadRoute(attentionPath)}
                >
                  {risks ? '开始诊断' : '查看 PR 流水线'} <ArrowRightOutlined />
                </Link>
              )}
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
              {canVisit('/ci/daily-report', can) && (
                <Link
                  to="/ci/daily-report"
                  className="ops-heading-link"
                  onMouseEnter={() => preloadRoute('/ci/daily-report')}
                  onFocus={() => preloadRoute('/ci/daily-report')}
                >
                  综合报告 <ArrowRightOutlined />
                </Link>
              )}
            </div>
            <Results query={ci} subject="CI 最新结果" empty="暂无已启用的 Workflow"
              gridClassName="ops-results--ci"
              render={item => <WorkflowCard key={item.workflow_name} result={item} details={fullCI} />} />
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
              {modelPath && <Link
                to={modelPath}
                className="ops-heading-link"
                onMouseEnter={() => preloadRoute('/models')}
                onFocus={() => preloadRoute('/models')}
              >
                模型验证 <ArrowRightOutlined />
              </Link>}
            </div>
            <Results query={models} subject="模型最新结果" empty="暂无模型数据"
              gridClassName="ops-results--models"
              render={item => <ModelCard key={item.model_id} model={item} details={fullModels} />} />
          </section>

          <section aria-labelledby="ops-activity">
            <div className="ops-heading">
              <div className="ops-heading-group">
                <h2 id="ops-activity"><GithubOutlined /> 社区项目动态</h2>
              </div>
              <time dateTime={activityDate}>{activityDate}</time>
            </div>
            <div className="ops-grid ops-projects">
              <ActivityCard project="ascend" title="vLLM Ascend" query={ascend} details={fullProjects} />
              <ActivityCard project="vllm" title="vLLM" query={vllm} details={fullProjects} />
            </div>
          </section>
        </>
      )}
    </div>
  )
}
