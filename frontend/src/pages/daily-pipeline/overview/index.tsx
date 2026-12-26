import { useMemo, useState } from 'react'
import { Alert, Badge, Button, Empty, Progress, Radio, Tabs } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { LoadingState, RefreshProgress } from '../../../components/LoadingFeedback'
import { useDailyOverview } from '../../../hooks/useDailyPipeline'
import { useChartPalette } from '../../../utils/chartPalette'
import OverviewChart from './OverviewChart'
import RecentRuns from './RecentRuns'
import RunDurationCard from './RunDurationCard'
import {
  buildHardwareDistribution,
  getOverviewCategoryColors,
  getProcessingSeries,
  getRunSeries,
  overviewCategories,
  overviewMini,
  overviewProcessing,
  overviewTrend,
} from './overviewCharts'
import './Overview.css'

const formatCount = (value: number) => value.toLocaleString('zh-CN')

function DailyPipelineOverview() {
  const p = useChartPalette()
  const [days, setDays] = useState<7 | 14>(14)
  const [view, setView] = useState<'count' | 'rate' | 'recent'>('count')
  const { data, isLoading, isError, isPlaceholderData, isFetching, refetch } = useDailyOverview(days)
  const runSeries = useMemo(() => getRunSeries(p), [p])
  const processingSeries = useMemo(() => getProcessingSeries(p), [p])
  const categoryColors = useMemo(() => getOverviewCategoryColors(p), [p])
  const runDays = data?.trend.filter((point) => runSeries.some((item) => point[item.key] > 0)).length ?? 0
  const rateDays = data?.trend.filter((point) => point.successRate !== null).length ?? 0
  const activeView = runDays < 2 ? 'recent' : view === 'rate' && rateDays < 2 ? 'count' : view
  const runCounts = runSeries.map((item) => ({
    ...item, count: data?.trend.reduce((total, point) => total + point[item.key], 0) ?? 0,
  }))
  const charts = useMemo(() => data ? {
    miniCount: overviewMini(data, 'count', p), miniRate: overviewMini(data, 'rate', p),
    trend: overviewTrend(data, activeView === 'rate' ? 'rate' : 'count', p),
    categories: overviewCategories(data, p), processing: overviewProcessing(data, p),
  } : null, [data, activeView, p])
  const summary = data?.summary
  const ranking = useMemo(() => buildHardwareDistribution(data?.hardware), [data?.hardware])
  const metrics = summary && charts ? [
    { name: 'Daily 用例', value: formatCount(summary.totalCases), scope: '当前',
      footer: `启用 ${formatCount(summary.enabledCases)} · 禁用 ${formatCount(summary.totalCases - summary.enabledCases)}`,
      content: <Progress percent={summary.totalCases ? summary.enabledCases / summary.totalCases * 100 : 0} showInfo={false} strokeColor={p.brand} /> },
    { name: '流水线执行', value: formatCount(summary.totalRuns), scope: `近 ${data.trend.length} 天`,
      footer: `已结束 ${formatCount(summary.completedRuns)} · 排队或执行中 ${formatCount(summary.runningRuns)}`,
      content: runDays > 1
        ? <OverviewChart option={charts.miniCount} label="每日执行次数" height={34} />
        : <div className="daily-overview-stat-badges">{runCounts.filter((item) => item.count > 0).map((item) =>
          <Badge key={item.key} color={item.color} text={`${item.label} ${formatCount(item.count)}`} />)}</div> },
    { name: '流水线成功率', value: summary.successRate === null ? '—' : `${summary.successRate}%`, scope: `近 ${data.trend.length} 天`,
      footer: `成功 ${formatCount(summary.successfulRuns)} / 已结束 ${formatCount(summary.completedRuns)}`,
      content: rateDays > 1
        ? <OverviewChart option={charts.miniRate} label="成功率变化" height={34} />
        : summary.successRate !== null && <Progress percent={summary.successRate} showInfo={false} strokeColor={p.success} /> },
    { name: 'Open Issue', value: formatCount(summary.openIssues), scope: '当前',
      footer: `待解决用例 ${formatCount(summary.unresolvedCases)}`,
      content: <Badge color={p.neutral} text={`Closed ${formatCount(summary.closedIssues)}`} /> },
  ] : []

  const refreshing = isPlaceholderData || (isFetching && !isLoading)

  return (
    <div className="daily-overview ws-container-scope ws-stack">
      <header className="daily-overview-header ws-command-bar">
        <div className="ws-command-bar__start">
          <h1>流水线概览</h1>
        </div>
        <div className="ws-command-bar__end">
          <Radio.Group
            aria-label="统计范围"
            size="middle"
            value={days}
            onChange={(event) => setDays(event.target.value as 7 | 14)}
            options={[{ label: '近 7 天', value: 7 }, { label: '近 14 天', value: 14 }]}
            optionType="button"
          />
          <span className="ws-command-bar__divider" aria-hidden="true" />
          <Button
            icon={<ReloadOutlined />}
            loading={isFetching && !isLoading}
            onClick={() => { void refetch() }}
          >
            刷新
          </Button>
        </div>
      </header>

      {isError && <Alert type="error" showIcon message="概览数据加载失败" />}

      {isLoading ? (
        <section className="ws-section-card">
          <LoadingState label="正在加载流水线概览…" layout="section" />
        </section>
      ) : data && charts && (
        <div
          className="daily-overview-content ws-stack"
          aria-busy={refreshing}
          data-stale={isPlaceholderData ? 'true' : undefined}
        >
          {refreshing && <RefreshProgress label="正在刷新流水线概览" />}

          <section className="ws-kpi-band ws-kpi-band--cols-4 daily-overview-kpi-band" aria-label="流水线核心指标">
            {metrics.map((item) => (
              <div key={item.name} className="ws-kpi-item daily-overview-stat">
                <div className="daily-overview-stat-heading"><span>{item.name}</span><small>{item.scope}</small></div>
                <div className="daily-overview-stat-value">{item.value}</div>
                <div className="daily-overview-stat-chart">{item.content}</div>
                <div className="daily-overview-stat-footer">{item.footer}</div>
              </div>
            ))}
          </section>

          <section className="ws-bento-7-5 daily-overview-bento" aria-label="趋势与硬件用例分布">
            <div className="ws-section-card daily-overview-analysis">
              {runDays < 2 ? (
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <h2 className="ws-section-title">最近执行</h2>
                  </div>
                  <div className="ws-section-actions">
                    <Link to="/daily-pipeline/collection">采集记录</Link>
                  </div>
                </div>
              ) : (
                <Tabs
                  activeKey={activeView}
                  animated={false}
                  onChange={(key) => setView(key as 'count' | 'rate' | 'recent')}
                  items={[
                    { key: 'count', label: '执行趋势' },
                    ...(rateDays > 1 ? [{ key: 'rate', label: '成功率趋势' }] : []),
                    { key: 'recent', label: '最近执行' },
                  ]}
                  tabBarExtraContent={<Link to="/daily-pipeline/collection">采集记录</Link>}
                />
              )}
              <div className="ws-section-body daily-overview-main-chart">
                {activeView === 'recent' ? (
                  <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="最近执行记录">
                    <RecentRuns runs={data.recentRuns ?? []} />
                  </div>
                ) : (
                  <>
                    {activeView === 'count' && (
                      <div className="daily-overview-legend">
                        {runSeries.map((item) => <Badge key={item.label} color={item.color} text={item.label} />)}
                      </div>
                    )}
                    <OverviewChart
                      option={charts.trend}
                      label={activeView === 'count' ? '每日流水线执行次数' : '每日流水线成功率'}
                      height={244}
                    />
                  </>
                )}
              </div>
            </div>

            <aside className="ws-section-card daily-overview-ranking-card" aria-label="硬件用例分布">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <div className="daily-overview-section-label">硬件用例分布</div>
                </div>
                {ranking.length > 0 && (
                  <div className="ws-section-actions">
                    <span className="daily-overview-duration-count">{ranking.length} 类硬件</span>
                  </div>
                )}
              </div>
              <div className="ws-section-body daily-overview-ranking">
                {ranking.length ? (
                  <ul>
                    {ranking.map((item) => (
                      <li key={item.hardware} className="daily-overview-rank-entry">
                        <div><span>{item.hardware.toUpperCase()}</span><strong>{formatCount(item.count)}</strong></div>
                        <Progress
                          percent={item.sharePercent}
                          showInfo={false}
                          size="small"
                          strokeColor={p.brand}
                          aria-label={`${item.hardware} 共 ${item.count} 条（占 ${Math.round(item.sharePercent)}%），启用 ${item.enabled} 条，禁用 ${item.disabled} 条`}
                        />
                        <small>启用 {formatCount(item.enabled)} · 禁用 {formatCount(item.disabled)}</small>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无用例" />
                )}
              </div>
            </aside>
          </section>

          <section className="ws-bento-2col daily-overview-detail-grid" aria-label="失败用例分析">
            <div className="ws-section-card daily-overview-detail-card">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h2 className="ws-section-title">失败用例分类</h2>
                </div>
              </div>
              <div className="ws-section-body">
                {data.categories.length ? (
                  <div className="daily-overview-category-layout">
                    <OverviewChart option={charts.categories} label="失败用例分类占比" height={220} />
                    <ul className="daily-overview-category-list">
                      {data.categories.map((item) => (
                        <li key={item.name}>
                          <Badge color={categoryColors[item.name] ?? p.neutral} text={item.name} />
                          <span className="daily-overview-category-percentage">{data.summary.failedCases > 0 ? Math.round(item.count / data.summary.failedCases * 100) : 0}%</span>
                          <strong>{formatCount(item.count)}</strong>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无失败用例" />
                )}
              </div>
            </div>

            <div className="ws-section-card daily-overview-detail-card">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h2 className="ws-section-title">失败用例处理进展</h2>
                </div>
              </div>
              <div className="ws-section-body">
                {data.processing.length ? (
                  <>
                    <div className="daily-overview-legend">
                      {processingSeries.map((item) => <Badge key={item.key} color={item.color} text={item.label} />)}
                    </div>
                    <OverviewChart option={charts.processing} label="按用例类型统计处理进展" height={190} />
                  </>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无处理记录" />
                )}
              </div>
            </div>
          </section>

          <RunDurationCard runs={data.recentRuns ?? []} />
        </div>
      )}
    </div>
  )
}

export default DailyPipelineOverview
