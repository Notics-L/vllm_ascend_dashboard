import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, Empty, Tag, Typography } from 'antd'
import {
  BranchesOutlined, CheckCircleOutlined, ClockCircleOutlined, CopyOutlined,
  LineChartOutlined, ReloadOutlined, TableOutlined, TagOutlined,
} from '@ant-design/icons'
import { LoadingState } from '../components/LoadingFeedback'
import { QueryFailure } from '../components/QueryFailure'
import { SegmentedRatioBar } from '../components/charts/primitives'
import { getUpgrades, type UpgradeKind, type UpgradeRecord, type UpgradeTrack } from '../services/main2main'
import { useChartPalette } from '../utils/chartPalette'
import {
  baselineInterval, commitLag, compareUrl, elapsed, guideDays, historyDates, levels, matchUpgrade,
  pullUrl, recentDates, refUrl, tierCounts, timedUpgrade, type TimedUpgrade,
} from '../utils/main2main'
import Main2MainTrend from './Main2MainTrend'
import { formatTimezone } from '../utils/timezone'
import './Main2MainUpgrades.css'

const labels = { commit: 'Commit 升级', tag: 'Tag 升级' }
const kinds = ['commit', 'tag'] as const

function Version({ kind, value, time, compact = false }: {
  kind: UpgradeKind; value: string; time: string | null; compact?: boolean
}) {
  const commit = kind === 'commit'
  return (
    <div className="m2m-version">
      <div className="m2m-ref">
        <a href={refUrl(kind, value, time)} title={value} target="_blank" rel="noreferrer">
          {commit ? value.slice(0, 8) : value}
        </a>
        {commit && !compact && (
          <Typography.Text copyable={{ text: value, icon: <CopyOutlined />, tooltips: ['复制完整 SHA', '已复制'] }} />
        )}
      </div>
      {time ? (
        <time className="m2m-time" dateTime={time} title={compact ? formatTimezone(time) : commit ? '上游提交时间' : '上游 Release 发布时间'}>
          {formatTimezone(time, compact ? 'MM/DD HH:mm' : undefined)}
        </time>
      ) : <span className="m2m-time">{commit ? '暂无提交时间' : '暂无 Release 发布时间'}</span>}
    </div>
  )
}

function PullRequest({ row }: { row: UpgradeRecord }) {
  return (
    <a href={pullUrl(row)} title={row.pr_title || undefined} target="_blank" rel="noreferrer">
      #{row.pr_number}
    </a>
  )
}

function Summary({ kind, track, history }: {
  kind: UpgradeKind; track: UpgradeTrack; history: UpgradeRecord[]
}) {
  const commit = kind === 'commit'
  const merged = history.find(row => row.kind === kind && row.to_ref === track.ref && row.merge_sha === track.merge_sha)
  const synced = track.ref === track.latest_ref
  const lag = commit ? commitLag(track) : null
  const difference = commit && track.behind != null ? `落后 ${track.behind} 个提交` : '与上游不同'
  return (
    <section className="ws-section-card m2m-summary" aria-label={labels[kind]}>
      <div className="m2m-summary-line">
        <h2 className="ws-section-title" title={`上游检查时间 ${formatTimezone(track.checked_at)}`}>
          {commit ? <BranchesOutlined /> : <TagOutlined />} {labels[kind]}
        </h2>
        {synced ? (
          <Tag color="success" icon={<CheckCircleOutlined />}>{commit ? '已同步最新提交' : '已同步最新正式版'}</Tag>
        ) : (
          <a href={compareUrl(track.ref, track.latest_ref)} target="_blank" rel="noreferrer"
            title={lag ? '落后时间为上游最新提交与当前已适配提交的时间差，点击查看代码差异' : '查看与上游的差异'}>
            <Tag color="warning" icon={<ClockCircleOutlined />}>
              {difference}{lag && ` · ${lag}`}
            </Tag>
          </a>
        )}
      </div>
      <div className="m2m-refs">
        <div>
          <div className="m2m-label">当前已同步至</div>
          <Version kind={kind} value={track.ref} time={track.time} />
        </div>
        <div>
          <div className="m2m-label">{commit ? '上游最新提交' : '上游最新正式版'}</div>
          <Version kind={kind} value={track.latest_ref} time={track.latest_time} />
        </div>
      </div>
      <div className="m2m-summary-line m2m-meta">
        {merged ? (
          <>
            <span>最近合入 <PullRequest row={merged} /> · {formatTimezone(merged.merged_at, 'MM/DD HH:mm')}</span>
            {merged.is_rollback
              ? <Tag color="orange">版本回退</Tag>
              : <span>适配耗时 <strong>{elapsed(merged)}</strong></span>}
          </>
        ) : <span>当前基线暂无关联的合入记录</span>}
      </div>
    </section>
  )
}

const pageSizes = [5, 10, 20, 30, 50]
const limits = ['不足 24h', '24h 至不足 48h', '48h 至不足 96h', '96h 及以上']

function Distribution({ rows, total, rollbacks, onTier }: {
  rows: TimedUpgrade[]; total: number; rollbacks: number; onTier: (tier: number) => void
}) {
  const p = useChartPalette()
  const [activeTier, setActiveTier] = useState<string | null>(null)
  const counts = tierCounts(rows)
  const excluded = total - rows.length - rollbacks
  const percent = (n: number) => rows.length ? `${(100 * n / rows.length).toFixed(1)}%` : '—'
  const tierColors = [p.success, p.info, p.warning, p.danger]
  const tierTones = ['success', 'info', 'warning', 'danger'] as const
  const segments = levels.map((label, i) => ({
    key: String(i),
    label,
    value: counts[i],
    color: tierColors[i],
    tone: tierTones[i],
    title: `${label}（${limits[i]}）：${counts[i]} 次（${percent(counts[i])}）`,
  }))
  return (
    <section className="m2m-panel m2m-distribution">
      <div className="m2m-between">
        <h3>适配耗时分布</h3>
        <span className="m2m-muted">
          {rows.length} 次有效升级
          {rollbacks > 0 && ` · 回退 ${rollbacks} 次`}
          {excluded > 0 && ` · 时间缺失或提前合入 ${excluded} 次`}
        </span>
      </div>
      <SegmentedRatioBar
        className="m2m-bar"
        height={22}
        minSlicePx={6}
        inlineLabelMinPct={12}
        activeKey={activeTier}
        onHover={setActiveTier}
        onSelect={(key) => onTier(Number(key))}
        ariaLabel="适配耗时档位分布"
        segments={segments}
      />
      <div className="m2m-metrics">
        {levels.map((label, i) => {
          const key = String(i)
          const isActive = activeTier === key
          const isDimmed = activeTier !== null && !isActive
          return (
            <button
              type="button"
              key={label}
              disabled={!counts[i]}
              className={isActive ? 'is-active' : isDimmed ? 'is-dimmed' : undefined}
              onMouseEnter={() => { if (counts[i]) setActiveTier(key) }}
              onMouseLeave={() => setActiveTier(null)}
              onFocus={() => { if (counts[i]) setActiveTier(key) }}
              onBlur={() => setActiveTier(null)}
              onClick={() => onTier(i)}
              aria-label={`查看 ${label} 的 ${counts[i]} 条明细，${percent(counts[i])}，${limits[i]}`}
            >
              <b><i style={{ background: `var(--m2m-c${i})` }} />{label}</b>
              <span className="m2m-value"><strong>{percent(counts[i])}</strong>{counts[i]} 次</span>
              <span>{limits[i]}</span>
            </button>
          )
        })}
      </div>
      <div className="m2m-rates">
        <span>累计达成率</span>
        {guideDays.map((days, i) => {
          const n = counts.slice(0, i + 1).reduce((a, b) => a + b, 0)
          return <span key={days}>{levels[i]} <b>{percent(n)}</b>{rows.length > 0 && `（${n}/${rows.length}）`}</span>
        })}
      </div>
    </section>
  )
}

function HistoryTable({ rows, tier, page, pageSize, onPage, onLocate, onClear }: {
  rows: UpgradeRecord[]; tier: number | null; page: number; pageSize: number
  onPage: (page: number, size?: number) => void
  onLocate: (sha: string) => void; onClear: () => void
}) {
  const pages = Math.ceil(rows.length / pageSize)
  const current = Math.min(page, Math.max(0, pages - 1))
  const visible = rows.slice(current * pageSize, (current + 1) * pageSize)
  return (
    <section className="m2m-panel m2m-history">
      <div className="m2m-between">
        <div className="m2m-group">
          <h3>历史合入记录</h3><span className="m2m-muted">{rows.length} 条</span>
          {tier !== null && <button type="button" onClick={onClear} aria-label="清除档位筛选">{levels[tier]} ×</button>}
        </div>
        <div className="m2m-group m2m-muted">
          {visible.some(timedUpgrade) && <span>点击档位可在图中定位</span>}
          <label className="m2m-group">每页
            <select aria-label="每页条数" value={pageSize} onChange={e => {
              const size = Number(e.target.value)
              // Keep the first visible record on the new page.
              onPage(Math.floor(current * pageSize / size), size)
            }}>
              {pageSizes.map(size => <option key={size} value={size}>{size} 条</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="m2m-scroll">
        <table aria-label="历史合入记录">
          <thead>
            <tr>
              <th>PR / 作者</th><th>适配起点</th><th title="起止版本的上游时间差">基线间隔</th>
              <th>适配终点</th><th>合入时间</th><th title="合入时间减去适配终点的上游时间">适配耗时</th><th>达成档位</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(row => {
              const timed = timedUpgrade(row)
              const level = timed && levels[timed.tier]
              return (
                <tr key={row.merge_sha} data-pr={row.pr_number}>
                  <td><PullRequest row={row} /><div className="m2m-muted">{row.author}</div></td>
                  <td data-label="适配起点"><Version kind={row.kind} value={row.from_ref} time={row.from_time} compact /></td>
                  <td data-label="基线间隔">
                    <div>{baselineInterval(row)}</div>
                    <a href={compareUrl(row.from_ref, row.to_ref)} target="_blank" rel="noreferrer"
                      aria-label={`对比 ${row.from_ref} 与 ${row.to_ref}`}>Diff ↗</a>
                  </td>
                  <td data-label="适配终点"><Version kind={row.kind} value={row.to_ref} time={row.to_time} compact /></td>
                  <td data-label="合入时间">
                    <time dateTime={row.merged_at}>{formatTimezone(row.merged_at, 'YYYY-MM-DD')}<br />
                      {formatTimezone(row.merged_at, 'HH:mm:ss')}</time>
                  </td>
                  <td data-label="适配耗时"><strong>{elapsed(row)}</strong></td>
                  <td>{level ? (
                    <button type="button" className="m2m-pill" data-level={level}
                      aria-label={`在图中定位 #${row.pr_number}，${level}`} onClick={() => onLocate(row.merge_sha)}>
                      {level === '0Day' && <span aria-hidden="true">★</span>}{level}
                    </button>
                  ) : <span className="m2m-muted">{row.is_rollback ? '回退' : '未计入'}</span>}</td>
                </tr>
              )
            })}
            {!rows.length && <tr><td className="m2m-empty" colSpan={7}>暂无匹配的合入记录</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="m2m-between">
        <span className="m2m-muted">北京时间</span>
        <div className="m2m-group">
          <button type="button" disabled={!current} onClick={() => onPage(current - 1)}>上一页</button>
          <span>{pages ? current + 1 : 0} / {pages}</span>
          <button type="button" disabled={current + 1 >= pages} onClick={() => onPage(current + 1)}>下一页</button>
        </div>
      </div>
    </section>
  )
}

function History({ rows, syncedAt, complete }: { rows: UpgradeRecord[]; syncedAt: string; complete: boolean }) {
  const [params, setParams] = useSearchParams()
  const kind = params.get('type') === 'tag' ? 'tag' : 'commit'
  const [table, setTable] = useState(false)
  const [period, setPeriod] = useState('30')
  const [custom, setCustom] = useState(() => recentDates(syncedAt, 30))
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(pageSizes[0])
  const [tier, setTier] = useState<number | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const [guides, setGuides] = useState(() => guideDays.map((_, i) => i === 0))
  const dates = period === 'custom' ? custom
    : period === 'all' ? historyDates(syncedAt, rows) : recentDates(syncedAt, Number(period))
  const invalid = dates.length > 0 && (!dates[0] || !dates[1] || dates[0] > dates[1])
  const matching = rows.filter(row => row.kind === kind && matchUpgrade(row, search, dates))
  const timed = matching.map(timedUpgrade).filter((row): row is TimedUpgrade => row !== null)
  const details = tier === null ? matching : timed.filter(row => row.tier === tier)
  const results = useRef<HTMLDivElement>(null)

  function reset() {
    setPage(0)
    setTier(null)
    setFocus(null)
  }

  function showTable(level: number | null) {
    setTier(level)
    setPage(0)
    setTable(true)
    setFocus(null)
    results.current?.scrollIntoView({ block: 'start' })
  }

  function showChart(sha: string | null) {
    if (tier !== null) {
      const index = matching.findIndex(row => row.merge_sha === sha)
      setPage(Math.floor(Math.max(0, index) / pageSize))
      setTier(null)
    }
    setFocus(sha)
    setTable(false)
  }

  return (
    <>
      <section className="m2m-panel m2m-controls">
        <div className="m2m-between">
          <div className="m2m-segment" role="group" aria-label="升级类型">
            {kinds.map(key => (
              <button type="button" key={key} aria-pressed={kind === key} onClick={() => {
                if (kind === key) return
                setParams({ type: key })
                setSearch('')
                reset()
              }}>{labels[key]}</button>
            ))}
          </div>
          <div className="m2m-segment m2m-views" role="group" aria-label="展示方式">
            <button type="button" aria-pressed={!table} onClick={() => table && showChart(null)}>
              <LineChartOutlined />图表
            </button>
            <button type="button" aria-pressed={table} onClick={() => setTable(true)}>
              <TableOutlined />详细数据
            </button>
          </div>
        </div>
        <div className="m2m-between m2m-query">
          <div className="m2m-group">
            <label>合入日期
              <select value={period} onChange={e => {
                if (e.target.value === 'custom') setCustom(dates)
                setPeriod(e.target.value)
                reset()
              }}>
                <option value="7">近 7 天</option><option value="30">近 30 天</option>
                <option value="90">近 90 天</option><option value="all">全部</option><option value="custom">自定义</option>
              </select>
            </label>
            {period === 'custom' ? (
              <div className="m2m-group">
                <input type="date" aria-label="合入起始日期" value={custom[0]}
                  onChange={e => { setCustom([e.target.value, custom[1]]); reset() }} />
                至
                <input type="date" aria-label="合入结束日期" value={custom[1]}
                  onChange={e => { setCustom([custom[0], e.target.value]); reset() }} />
              </div>
            ) : <span>{dates.map(date => date.slice(5)).join(' 至 ')}</span>}
          </div>
          <div className="m2m-group">
            <input type="search" aria-label="搜索 PR、作者或版本" placeholder="搜索 PR、作者或版本"
              value={search} onChange={e => { setSearch(e.target.value); reset() }} />
            <span aria-live="polite">{!invalid && `${matching.length} 条记录`}</span>
          </div>
        </div>
        {!complete && <div className="m2m-muted">历史数据尚未补齐</div>}
      </section>
      <div ref={results} className="m2m-results">
        {invalid ? <Alert type="warning" showIcon message="请选择有效的合入日期范围" /> : table ? (
          <HistoryTable rows={details} tier={tier} page={page} pageSize={pageSize}
            onPage={(next, size = pageSize) => {
              setPage(next)
              setPageSize(size)
              results.current?.scrollIntoView({ block: 'start' })
            }}
            onClear={reset} onLocate={showChart} />
        ) : (
          <>
            <Distribution rows={timed} total={matching.length} rollbacks={matching.filter(row => row.is_rollback).length}
              onTier={showTable} />
            <Main2MainTrend kind={kind} rows={timed} guides={guides} onGuidesChange={setGuides}
              focus={focus} onDetails={() => showTable(null)} />
          </>
        )}
      </div>
    </>
  )
}

export default function Main2MainUpgrades() {
  const query = useQuery({
    queryKey: ['project-dashboard', 'main2main', 'upgrades'],
    queryFn: getUpgrades,
    refetchInterval: 60000,
  })
  const data = query.data
  const stale = data?.synced_at && Date.now() - Date.parse(data.synced_at) > 30 * 60000
  return (
    <div className="ws-container-scope ws-stack m2m-page">
      <div className="m2m-header">
        <div className="m2m-refresh">
          {data?.synced_at && <span>最近同步 {formatTimezone(data.synced_at)}</span>}
          <Button icon={<ReloadOutlined />} loading={query.isFetching} onClick={() => void query.refetch()}>刷新</Button>
        </div>
      </div>
      {query.isError && <QueryFailure subject="升级数据" error={query.error} retrying={query.isFetching}
        hasData={!!data} onRetry={query.refetch} />}
      {query.isLoading && <LoadingState label="正在加载升级记录" />}
      {(data?.sync_failed || stale) && <Alert showIcon type="warning"
        message={data?.sync_failed ? '上次采集未完成，已保留最近成功同步的数据' : '已超过 30 分钟未更新，请留意最近同步时间'} />}
      {data && !data.synced_at && !data.sync_failed && (
        <Empty description="等待后台首次同步升级数据" />
      )}
      {data?.synced_at && (
        <>
          <div className="m2m-summaries">
            {kinds.map(key => {
              const track = data.tracks[key]
              return track && <Summary key={key} kind={key} track={track} history={data.history} />
            })}
          </div>
          <History rows={data.history} syncedAt={data.synced_at} complete={!!data.reconciled_at} />
        </>
      )}
    </div>
  )
}
