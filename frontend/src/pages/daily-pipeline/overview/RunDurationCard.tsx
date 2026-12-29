import { useMemo } from 'react'
import { Badge, Empty } from 'antd'
import { EChartBox } from '../../../components/charts/EChartBox'
import type { DailyOverviewData } from '../../../types/dailyPipeline'
import { useChartPalette } from '../../../utils/chartPalette'
import { formatDuration } from '../../../utils/ciRenderers'
import { collectionDurationSeconds } from '../collection/collectionElapsed'
import { overviewRunDurations, type RunDurationSample } from './overviewCharts'

const durationText = (seconds: number) => (seconds === 0 ? '0s' : formatDuration(seconds))

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

export default function RunDurationCard({ runs }: { runs: DailyOverviewData['recentRuns'] }) {
  const p = useChartPalette()
  const samples = useMemo<RunDurationSample[]>(() => {
    const valid = runs.flatMap((run) => {
      const seconds = collectionDurationSeconds(run)
      return seconds === null
        ? []
        : [{ id: run.id, seconds, startedAt: run.startedAt, result: run.result }]
    })
    // Order chronologically (oldest -> newest) so the duration timeline reads naturally left to right.
    return [...valid].sort((a, b) => {
      const ta = a.startedAt ? Date.parse(a.startedAt) : Number.NaN
      const tb = b.startedAt ? Date.parse(b.startedAt) : Number.NaN
      if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb
      return a.id.localeCompare(b.id)
    })
  }, [runs])

  const chart = useMemo(() => overviewRunDurations(samples, durationText, p), [samples, p])
  const count = samples.length
  const average = count ? Math.round(samples.reduce((sum, item) => sum + item.seconds, 0) / count) : 0
  const median = useMemo(() => computeMedian(samples.map((item) => item.seconds)), [samples])
  const longest = count ? Math.max(...samples.map((item) => item.seconds)) : 0

  return (
    <section className="ws-section-card daily-overview-duration" aria-label="流水线耗时对比">
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <h2 className="ws-section-title">流水线耗时对比</h2>
        </div>
        {count > 0 && (
          <div className="ws-section-actions daily-overview-duration-legend">
            <Badge color={p.success} text="成功" />
            <Badge color={p.danger} text="失败" />
            <Badge color={p.neutral} text="取消/其他" />
            <span className="daily-overview-legend-sla">
              <i style={{ borderTopColor: p.brand }} aria-hidden="true" />
              均值
            </span>
            <span className="daily-overview-duration-count">{count} 次执行</span>
          </div>
        )}
      </div>
      <div className="ws-section-body">
        {count ? (
          <div className="daily-overview-duration-layout">
            <EChartBox
              option={chart}
              ariaLabel="按执行时间对比流水线耗时"
              height={232}
              className="daily-overview-chart"
            />
            <dl className="daily-overview-duration-summary">
              <div><dt>平均耗时</dt><dd>{durationText(average)}</dd></div>
              <div><dt>中位耗时 (P50)</dt><dd>{durationText(median)}</dd></div>
              <div><dt>最长耗时</dt><dd>{durationText(longest)}</dd></div>
            </dl>
          </div>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无已结束的执行记录" />
        )}
      </div>
    </section>
  )
}
