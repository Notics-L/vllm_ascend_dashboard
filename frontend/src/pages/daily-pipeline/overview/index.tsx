import { usePermissions } from '../../../hooks/usePermissions'
import { useMemo, useState } from 'react'
import { Alert, Badge, Button, Empty, Radio, Tabs } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { EChartBox } from '../../../components/charts/EChartBox'
import { BulletTrack, SegmentedRatioBar } from '../../../components/charts/primitives'
import { LoadingState, RefreshProgress } from '../../../components/LoadingFeedback'
import { useDailyOverview } from '../../../hooks/useDailyPipeline'
import { useChartPalette } from '../../../utils/chartPalette'
import RecentRuns from './RecentRuns'
import RunDurationCard from './RunDurationCard'
import {
  buildFailureCategorySlices,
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
  const can = usePermissions()
  const p = useChartPalette()
  const [days, setDays] = useState<7 | 14>(14)
  const [view, setView] = useState<'trend' | 'recent'>('trend')
  const [hoveredHardware, setHoveredHardware] = useState<string | null>(null)
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null)
  const { data, isLoading, isError, isPlaceholderData, isFetching, refetch } = useDailyOverview(days)
  const runSeries = useMemo(() => getRunSeries(p), [p])
  const processingSeries = useMemo(() => getProcessingSeries(p), [p])
  const categoryColors = useMemo(() => getOverviewCategoryColors(p), [p])
  const runDays = data?.trend.filter((point) => runSeries.some((item) => point[item.key] > 0)).length ?? 0
  const rateDays = data?.trend.filter((point) => point.successRate !== null).length ?? 0
  const activeView = runDays < 2 ? 'recent' : view
  const runCounts = runSeries.map((item) => ({
    ...item, count: data?.trend.reduce((total, point) => total + point[item.key], 0) ?? 0,
  }))
  const categorySlices = useMemo(
    () => buildFailureCategorySlices(data?.categories, data?.summary.failedCases),
    [data?.categories, data?.summary.failedCases],
  )
  const charts = useMemo(() => (data ? {
    miniCount: overviewMini(data, 'count', p),
    miniRate: overviewMini(data, 'rate', p),
    trend: overviewTrend(data, 'combined', p),
    categories: overviewCategories(data, p, hoveredCategory),
    processing: overviewProcessing(data, p),
  } : null), [data, p, hoveredCategory])
  const summary = data?.summary
  const ranking = useMemo(() => buildHardwareDistribution(data?.hardware), [data?.hardware])
  const totalHardwareCases = useMemo(
    () => ranking.reduce((sum, item) => sum + item.count, 0),
    [ranking],
  )

  const rateValueTone = summary?.successRate === null || summary?.successRate === undefined
    ? undefined
    : summary.successRate < 60
      ? 'var(--danger-ink)'
      : summary.successRate < 80
        ? 'var(--warning-ink)'
        : undefined

  const metrics = summary && charts ? [
    { name: 'Daily 用例', value: formatCount(summary.totalCases), scope: '当前',
      footer: `启用 ${formatCount(summary.enabledCases)} · 禁用 ${formatCount(summary.totalCases - summary.enabledCases)}`,
      content: (
        <BulletTrack
          value={summary.enabledCases}
          max={Math.max(summary.totalCases, 1)}
          tone="brand"
          height={8}
          ariaLabel={`Daily 用例启用 ${summary.enabledCases} / 共 ${summary.totalCases} 条`}
        />
      ) },
    { name: '流水线执行', value: formatCount(summary.totalRuns), scope: `近 ${data.trend.length} 天`,
      footer: `已结束 ${formatCount(summary.completedRuns)} · 排队或执行中 ${formatCount(summary.runningRuns)}`,
      content: runDays > 1
        ? <EChartBox option={charts.miniCount} ariaLabel="每日执行次数" height={34} className="daily-overview-chart" />
        : <div className="daily-overview-stat-badges">{runCounts.filter((item) => item.count > 0).map((item) =>
          <Badge key={item.key} color={item.color} text={`${item.label} ${formatCount(item.count)}`} />)}</div> },
    { name: '流水线成功率', value: summary.successRate === null ? '—' : `${summary.successRate}%`, scope: `近 ${data.trend.length} 天`,
      valueColor: rateValueTone,
      footer: `成功 ${formatCount(summary.successfulRuns)} / 已结束 ${formatCount(summary.completedRuns)}`,
      content: rateDays > 1
        ? <EChartBox option={charts.miniRate} ariaLabel="成功率变化" height={34} className="daily-overview-chart" />
        : summary.successRate !== null && (
          <BulletTrack
            value={summary.successRate}
            max={100}
            target={80}
            ticks={[60, 80]}
            tone="auto"
            height={8}
            ariaLabel={`流水线成功率 ${summary.successRate}%（SLA 目标 80%）`}
          />
        ) },
    { name: 'Open Issue', value: formatCount(summary.openIssues), scope: '当前',
      footer: `待解决用例 ${formatCount(summary.unresolvedCases)}`,
      content: <Badge color={p.neutral} text={`Closed ${formatCount(summary.closedIssues)}`} /> },
  ] : []

  const refreshing = isPlaceholderData || (isFetching && !isLoading)

  return (
    <div className="daily-overview ws-container-scope ws-stack">
      <div className="daily-overview-header ws-command-bar" role="toolbar" aria-label="流水线概览筛选与刷新">
        <div className="ws-command-bar__start">
          <Radio.Group
            aria-label="统计范围"
            size="middle"
            value={days}
            onChange={(event) => setDays(event.target.value as 7 | 14)}
            options={[{ label: '近 7 天', value: 7 }, { label: '近 14 天', value: 14 }]}
            optionType="button"
          />
        </div>
        <div className="ws-command-bar__end">
          <Button
            icon={<ReloadOutlined />}
            loading={isFetching && !isLoading}
            onClick={() => { void refetch() }}
          >
            刷新
          </Button>
        </div>
      </div>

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
                <div
                  className="daily-overview-stat-value"
                  style={item.valueColor ? { color: item.valueColor } : undefined}
                >
                  {item.value}
                </div>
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
                    {can('daily.collection.read') && <Link to="/daily-pipeline/collection">采集记录</Link>}
                  </div>
                </div>
              ) : (
                <Tabs
                  activeKey={activeView}
                  animated={false}
                  onChange={(key) => setView(key as 'trend' | 'recent')}
                  items={[
                    { key: 'trend', label: '执行与成功率趋势' },
                    { key: 'recent', label: '最近执行' },
                  ]}
                  tabBarExtraContent={can('daily.collection.read') && <Link to="/daily-pipeline/collection">采集记录</Link>}
                />
              )}
              <div className="ws-section-body daily-overview-main-chart">
                {activeView === 'recent' ? (
                  <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="最近执行记录">
                    <RecentRuns runs={data.recentRuns ?? []} />
                  </div>
                ) : (
                  <>
                    <div className="daily-overview-legend">
                      {runSeries.map((item) => <Badge key={item.label} color={item.color} text={item.label} />)}
                      {rateDays > 0 && (
                        <>
                          <span className="daily-overview-legend-line">
                            <i style={{ background: p.brand }} aria-hidden="true" />
                            成功率
                          </span>
                          <span className="daily-overview-legend-sla">
                            <i style={{ borderTopColor: p.successInk }} aria-hidden="true" />
                            SLA 80%
                          </span>
                        </>
                      )}
                    </div>
                    <EChartBox
                      option={charts.trend}
                      ariaLabel="每日流水线执行次数与成功率趋势"
                      height={244}
                      className="daily-overview-chart"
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
                    <span className="daily-overview-duration-count">
                      {ranking.length} 类 · 共 {formatCount(totalHardwareCases)} 条
                    </span>
                  </div>
                )}
              </div>
              <div className="ws-section-body daily-overview-hw-body">
                {ranking.length ? (
                  <>
                    {ranking.length >= 2 && totalHardwareCases > 0 && (
                      <div className="daily-overview-hw-ribbon">
                        <SegmentedRatioBar
                          height={8}
                          minSlicePx={6}
                          inlineLabelMinPct={101}
                          activeKey={hoveredHardware}
                          onHover={setHoveredHardware}
                          ariaLabel="硬件用例占比总览"
                          segments={ranking.map((item, idx) => ({
                            key: item.hardware,
                            label: item.hardware.toUpperCase(),
                            value: item.count,
                            color: p.series[idx % p.series.length],
                          }))}
                        />
                      </div>
                    )}
                    <div className="daily-overview-hw-grid">
                      {ranking.map((item, idx) => {
                        const accent = p.series[idx % p.series.length]
                        const isActive = hoveredHardware === item.hardware
                        const isDimmed = hoveredHardware !== null && !isActive
                        const enabledRatio = item.count > 0 ? Math.round((item.enabled / item.count) * 100) : 0
                        return (
                          <div
                            key={item.hardware}
                            className={`daily-overview-hw-tile${isActive ? ' is-active' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                            onMouseEnter={() => setHoveredHardware(item.hardware)}
                            onMouseLeave={() => setHoveredHardware(null)}
                          >
                            <div className="daily-overview-hw-tile-top">
                              <span className="daily-overview-hw-tile-name">
                                <i style={{ background: accent }} aria-hidden="true" />
                                {item.hardware.toUpperCase()}
                              </span>
                              <span className="daily-overview-hw-tile-share">
                                {Math.round(item.sharePercent)}%
                              </span>
                            </div>
                            <div className="daily-overview-hw-tile-metric">
                              <strong>{formatCount(item.count)}</strong>
                              <span>条用例</span>
                            </div>
                            <div className="daily-overview-hw-tile-meta">
                              <span>启用 <b>{formatCount(item.enabled)}</b></span>
                              <span>禁用 {formatCount(item.disabled)}</span>
                              <span className="daily-overview-hw-tile-rate">启用率 {enabledRatio}%</span>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </>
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
                {categorySlices.length > 0 && (
                  <div className="ws-section-actions">
                    <span className="daily-overview-duration-count">
                      共 {formatCount(data.summary.failedCases)} 例
                    </span>
                  </div>
                )}
              </div>
              <div className="ws-section-body">
                {categorySlices.length ? (
                  <div className="daily-overview-category-layout">
                    <EChartBox
                      option={charts.categories}
                      ariaLabel="失败用例分类占比环形图"
                      height={208}
                      className="daily-overview-chart"
                    />
                    <ul
                      className="daily-overview-category-list"
                      onMouseLeave={() => setHoveredCategory(null)}
                    >
                      {categorySlices.map((item) => {
                        const isActive = hoveredCategory === item.name
                        const isDimmed = hoveredCategory !== null && !isActive
                        return (
                          <li
                            key={item.name}
                            className={`${isActive ? 'is-active' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                            onMouseEnter={() => setHoveredCategory(item.name)}
                            onMouseLeave={() => setHoveredCategory(null)}
                          >
                            <Badge color={categoryColors[item.name] ?? p.neutral} text={item.name} />
                            <strong>{formatCount(item.count)}</strong>
                            <span className="daily-overview-category-percentage">{item.sharePercent}%</span>
                          </li>
                        )
                      })}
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
                    <EChartBox
                      option={charts.processing}
                      ariaLabel="按用例类型统计处理进展柱状图"
                      height={204}
                      className="daily-overview-chart"
                    />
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
