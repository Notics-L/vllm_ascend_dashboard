import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { App, Card, Empty, InputNumber, Select, Space, Table, Tooltip, Button } from 'antd'
import { DownloadOutlined, FieldTimeOutlined, SearchOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useNightlyGantt, useRuns } from '../hooks/useCI'
import type { CIResult, NightlyGanttItem } from '../services/ci'
import { useChartPalette } from '../utils/chartPalette'
import { LoadingState } from './LoadingFeedback'
import { HOUR, fmtHour, fmtTime, fmtSpan, buildNightlyCsv } from './nightlyGanttUtils'
import './NightlyGanttTab.css'

const PHASE_ORDER = ['Multi-node', 'Double-node', 'Single-node'] as const
const PHASE_BADGE: Record<string, string> = {
  'Multi-node': 'b-multi',
  'Double-node': 'b-double',
  'Single-node': 'b-single',
}
const HARDWARE_TO_WORKFLOW: Record<string, string> = {
  a3: 'Nightly-A3',
  a2: 'Nightly-A2',
  a5: 'Nightly-A5',
}
const STATUS_META: Record<string, { color: string; text: string }> = {
  ok: { color: 'var(--status-success)', text: '成功' },
  err: { color: 'var(--status-danger)', text: '失败' },
  cancelled: { color: 'var(--status-warning)', text: '取消' },
}

const getJobKey = (r: NightlyGanttItem) => `${r.phase}-${r.job_id ?? r.name}`

function findCriticalRow(rows: NightlyGanttItem[]): NightlyGanttItem | null {
  if (!rows.length) return null
  return rows.reduce<NightlyGanttItem>((best, item) => {
    if (item.end_ms !== best.end_ms) return item.end_ms > best.end_ms ? item : best
    const itemTotal = item.end_ms - item.created_ms
    const bestTotal = best.end_ms - best.created_ms
    if (itemTotal !== bestTotal) return itemTotal > bestTotal ? item : best
    const itemExec = item.end_ms - item.start_ms
    const bestExec = best.end_ms - best.start_ms
    return itemExec > bestExec ? item : best
  }, rows[0])
}

const tableColumns: ColumnsType<NightlyGanttItem> = [
  { title: '用例名称', dataIndex: 'name', key: 'name', ellipsis: true },
  { title: '创建', dataIndex: 'created_bj', key: 'created_bj', width: 90, render: (v: string) => <span style={{ fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums' }}>{v}</span> },
  { title: '开始', dataIndex: 'start_bj', key: 'start_bj', width: 90, render: (v: string) => <span style={{ fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums' }}>{v}</span> },
  { title: '结束', dataIndex: 'end_bj', key: 'end_bj', width: 90, render: (v: string) => <span style={{ fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums' }}>{v}</span> },
  {
    title: '排队', dataIndex: 'queued_ms', key: 'queued_ms', width: 80, align: 'right',
    render: (v: number) => <span style={{ fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums', color: 'var(--text-tertiary)' }}>{fmtSpan(v)}</span>,
  },
  {
    title: '耗时', dataIndex: 'duration', key: 'duration', width: 90, align: 'right',
    render: (v: string, r: NightlyGanttItem) => (
      <span style={{ fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums', color: STATUS_META[r.status]?.color ?? 'var(--text-tertiary)', fontWeight: 600 }}>{v}</span>
    ),
  },
  {
    title: '状态', dataIndex: 'status', key: 'status', width: 70, align: 'center',
    render: (v: string) => {
      const m = STATUS_META[v] || { color: 'var(--text-tertiary)', text: v }
      return <span style={{ color: m.color, fontWeight: 600 }}>{m.text}</span>
    },
  },
]

interface GanttViewProps {
  rows: NightlyGanttItem[]
  phases: Record<string, NightlyGanttItem[]>
  criticalRow: NightlyGanttItem | null
}

interface ConcurrencyBucket {
  mid: number
  running: number
  queued: number
  total: number
  pctCenter: number
}

function GanttView({ rows, phases, criticalRow }: GanttViewProps) {
  const tipRef = useRef<HTMLDivElement>(null)
  const tipCoordsRef = useRef<{ x: number; y: number } | null>(null)
  const [hoveredItem, setHoveredItem] = useState<NightlyGanttItem | null>(null)
  const [hoveredBucketIdx, setHoveredBucketIdx] = useState<number | null>(null)

  const { gStart, gHours, gTotal } = useMemo(() => {
    if (!rows.length) return { gStart: 0, gHours: 0, gTotal: 0 }
    const allCreated = Math.min(...rows.map((r) => r.created_ms))
    const allEnd = Math.max(...rows.map((r) => r.end_ms))
    const gStartCalc = Math.floor(allCreated / HOUR) * HOUR
    const gEndCalc = Math.ceil(allEnd / HOUR) * HOUR
    return {
      gStart: gStartCalc,
      gHours: Math.max(1, Math.round((gEndCalc - gStartCalc) / HOUR)),
      gTotal: Math.max(HOUR, gEndCalc - gStartCalc),
    }
  }, [rows])

  const concurrency = useMemo(() => {
    if (!rows.length || gTotal <= 0) {
      return {
        buckets: [] as ConcurrencyBucket[],
        peakRunning: 0,
        peakQueued: 0,
        peakTotal: 1,
        runningAreaPath: '',
        runningLinePath: '',
        queuedAreaPath: '',
        queuedLinePath: '',
      }
    }
    const count = Math.max(48, Math.min(120, gHours * 6))
    const step = gTotal / count
    const buckets: ConcurrencyBucket[] = []
    let peakRunning = 0
    let peakQueued = 0
    let peakTotal = 1

    for (let i = 0; i < count; i++) {
      const t0 = gStart + i * step
      const t1 = t0 + step
      let running = 0
      let queued = 0
      for (const r of rows) {
        if (r.start_ms < t1 && r.end_ms > t0) running += 1
        if (r.queued_ms > 0 && r.created_ms < t1 && r.start_ms > t0) queued += 1
      }
      const total = running + queued
      if (running > peakRunning) peakRunning = running
      if (queued > peakQueued) peakQueued = queued
      if (total > peakTotal) peakTotal = total
      buckets.push({
        mid: (t0 + t1) / 2,
        running,
        queued,
        total,
        pctCenter: ((i + 0.5) / count) * 100,
      })
    }

    const H = 44
    const usableH = 36
    const yAt = (val: number) => Number((H - (val / peakTotal) * usableH).toFixed(2))
    const xAt = (i: number) => Number((((i + 0.5) / count) * 1000).toFixed(2))

    const runCoords = buckets.map((b, i) => `${xAt(i)},${yAt(b.running)}`)
    const totalCoords = buckets.map((b, i) => `${xAt(i)},${yAt(b.total)}`)
    const firstX = xAt(0)
    const lastX = xAt(count - 1)

    const runningLinePath = `M${runCoords.join(' L')}`
    const runningAreaPath = `M${firstX},${H} L${runCoords.join(' L')} L${lastX},${H} Z`
    const queuedLinePath = `M${totalCoords.join(' L')}`
    const queuedAreaPath = `M${totalCoords.join(' L')} L${[...runCoords].reverse().join(' L')} Z`

    return {
      buckets,
      peakRunning,
      peakQueued,
      peakTotal,
      runningAreaPath,
      runningLinePath,
      queuedAreaPath,
      queuedLinePath,
    }
  }, [gHours, gStart, gTotal, rows])

  const longestExecKey = useMemo(() => {
    if (!rows.length) return null
    const best = rows.reduce<NightlyGanttItem>((acc, item) => (
      (item.end_ms - item.start_ms) > (acc.end_ms - acc.start_ms) ? item : acc
    ), rows[0])
    return getJobKey(best)
  }, [rows])

  const criticalKey = criticalRow ? getJobKey(criticalRow) : null

  const positionTip = useCallback((clientX: number, clientY: number) => {
    const el = tipRef.current
    if (!el) return
    let x = clientX + 14
    let y = clientY + 14
    const w = el.offsetWidth
    const h = el.offsetHeight
    if (x + w > window.innerWidth - 8) x = clientX - w - 14
    if (y + h > window.innerHeight - 8) y = clientY - h - 14
    el.style.left = `${x}px`
    el.style.top = `${y}px`
  }, [])

  useLayoutEffect(() => {
    if (hoveredItem && tipCoordsRef.current) {
      positionTip(tipCoordsRef.current.x, tipCoordsRef.current.y)
    }
  }, [hoveredItem, positionTip])

  if (!rows.length) {
    return (
      <Card style={{ marginBottom: 16 }}>
        <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="该 run 无可用例数据" />
      </Card>
    )
  }

  const hours: number[] = []
  for (let i = 0; i < gHours; i++) hours.push(gStart + i * HOUR)
  const pct = (ms: number) => (gTotal > 0 ? ((ms - gStart) / gTotal) * 100 : 0)
  const criticalFinishPct = criticalRow ? pct(criticalRow.end_ms) : null

  const moveTip = (e: React.MouseEvent) => {
    tipCoordsRef.current = { x: e.clientX, y: e.clientY }
    positionTip(e.clientX, e.clientY)
  }
  const showTip = (e: React.MouseEvent, r: NightlyGanttItem) => {
    tipCoordsRef.current = { x: e.clientX, y: e.clientY }
    setHoveredItem(r)
    positionTip(e.clientX, e.clientY)
  }
  const hideTip = () => {
    tipCoordsRef.current = null
    setHoveredItem(null)
  }

  const handleConcurrencyMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!concurrency.buckets.length) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(0.9999, (e.clientX - rect.left) / Math.max(1, rect.width)))
    const idx = Math.floor(ratio * concurrency.buckets.length)
    setHoveredBucketIdx(idx)
  }

  const hoveredBucket = hoveredBucketIdx !== null ? concurrency.buckets[hoveredBucketIdx] : null

  const hoveredStatusMeta = hoveredItem
    ? STATUS_META[hoveredItem.status] || { color: 'var(--text-tertiary)', text: hoveredItem.status }
    : null
  const hoveredStatusClass = hoveredItem && Object.prototype.hasOwnProperty.call(STATUS_META, hoveredItem.status)
    ? hoveredItem.status
    : ''
  const hoveredIsCritical = hoveredItem ? getJobKey(hoveredItem) === criticalKey : false
  const hoveredIsLongest = hoveredItem ? getJobKey(hoveredItem) === longestExecKey : false

  return (
    <div className="gantt-wrap">
      <div
        className="gantt-tooltip"
        ref={tipRef}
        style={{ display: hoveredItem ? 'block' : 'none' }}
      >
        {hoveredItem && hoveredStatusMeta && (
          <>
            <div className="tt-name">{hoveredItem.name}</div>
            {hoveredIsCritical && (
              <div className="tt-row">
                <span className="tt-label">路径</span>
                <span className="tt-critical-tag">关键路径 · 决定结束时间</span>
              </div>
            )}
            {!hoveredIsCritical && hoveredIsLongest && (
              <div className="tt-row">
                <span className="tt-label">耗时</span>
                <span className="tt-critical-tag">最长单任务执行</span>
              </div>
            )}
            <div className="tt-row">
              <span className="tt-label">状态</span>
              <span className={`tt-status ${hoveredStatusClass}`}>{hoveredStatusMeta.text}</span>
            </div>
            <div className="tt-row">
              <span className="tt-label">创建</span>
              <span className="tt-val">{fmtTime(hoveredItem.created_ms)}</span>
            </div>
            <div className="tt-row">
              <span className="tt-label">开始</span>
              <span className="tt-val">{fmtTime(hoveredItem.start_ms)}</span>
            </div>
            <div className="tt-row">
              <span className="tt-label">结束</span>
              <span className="tt-val">{fmtTime(hoveredItem.end_ms)}</span>
            </div>
            <div className="tt-row">
              <span className="tt-label">排队</span>
              <span className="tt-val">{fmtSpan(hoveredItem.queued_ms)}</span>
            </div>
            <div className="tt-row">
              <span className="tt-label">执行</span>
              <span className="tt-val">{hoveredItem.duration}</span>
            </div>
          </>
        )}
      </div>

      <div className="gantt-scroll-viewport">
        <div className="gantt">
          <div className="gantt-concurrency-row" aria-label="同步并发与排队水位条">
            <div className="gantt-concurrency-label">
              <span className="gantt-concurrency-title">并发 / 排队水位</span>
              <span className="gantt-concurrency-peaks">
                峰值运行 <strong>{concurrency.peakRunning}</strong>
                {concurrency.peakQueued > 0 && <> · 排队 <strong>{concurrency.peakQueued}</strong></>}
              </span>
            </div>
            <div
              className="gantt-concurrency-track"
              onMouseMove={handleConcurrencyMove}
              onMouseLeave={() => setHoveredBucketIdx(null)}
            >
              {hours.map((ms) => (
                <div className="gantt-grid" key={ms} style={{ left: `${pct(ms).toFixed(2)}%` }} />
              ))}
              {criticalFinishPct !== null && (
                <div
                  className="gantt-critical-finish"
                  style={{ left: `${criticalFinishPct.toFixed(2)}%` }}
                  aria-hidden="true"
                />
              )}
              <svg
                className="gantt-concurrency-svg"
                viewBox="0 0 1000 44"
                preserveAspectRatio="none"
                role="img"
                aria-label={`峰值并发运行 ${concurrency.peakRunning}，峰值排队 ${concurrency.peakQueued}`}
              >
                {concurrency.peakQueued > 0 && (
                  <>
                    <path className="gantt-conc-queued-area" d={concurrency.queuedAreaPath} />
                    <path className="gantt-conc-queued-line" d={concurrency.queuedLinePath} />
                  </>
                )}
                <path className="gantt-conc-run-area" d={concurrency.runningAreaPath} />
                <path className="gantt-conc-run-line" d={concurrency.runningLinePath} />
              </svg>
              {hoveredBucket && (
                <>
                  <div
                    className="gantt-conc-cursor"
                    style={{ left: `${hoveredBucket.pctCenter.toFixed(2)}%` }}
                    aria-hidden="true"
                  />
                  <div
                    className="gantt-conc-readout"
                    style={{
                      left: `${Math.min(82, Math.max(8, hoveredBucket.pctCenter)).toFixed(2)}%`,
                    }}
                  >
                    {fmtTime(hoveredBucket.mid).slice(6, 11)} · 运行 {hoveredBucket.running} · 排队 {hoveredBucket.queued}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="gantt-axis">
            <div className="gantt-axis-spacer">用例 / 阶段</div>
            <div className="gantt-axis-bar">
              {hours.map((ms) => (
                <div className="gantt-hour-label" key={ms} style={{ left: `${pct(ms).toFixed(2)}%` }}>
                  {fmtHour(ms)}
                </div>
              ))}
            </div>
          </div>

          {PHASE_ORDER.map((phase) => {
            const items = phases[phase] || []
            if (!items.length) return null
            const okN = items.filter((r) => r.status === 'ok').length
            const errN = items.filter((r) => r.status === 'err').length
            const canN = items.filter((r) => r.status === 'cancelled').length
            return (
              <div className="gantt-section" key={phase}>
                <div className="gantt-phase">
                  <span className="gantt-phase-sticky">
                    <span className={`badge ${PHASE_BADGE[phase]}`}>{phase}</span>
                    <span className="gantt-phase-count">
                      {items.length} jobs · {okN} ok / {errN} fail{canN ? ` / ${canN} cancel` : ''}
                    </span>
                  </span>
                </div>
                {items.map((r) => {
                  const key = getJobKey(r)
                  const isCritical = key === criticalKey
                  const waitLeft = pct(r.created_ms)
                  const waitWidth = Math.max(pct(r.start_ms) - waitLeft, r.queued_ms > 0 ? 0.3 : 0)
                  const runLeft = pct(r.start_ms)
                  const runWidth = Math.max(pct(r.end_ms) - runLeft, 0.3)
                  return (
                    <div
                      className={`gantt-row${isCritical ? ' is-critical' : ''}`}
                      key={key}
                    >
                      <Tooltip
                        title={
                          isCritical
                            ? `${r.name}（关键路径：决定整轮结束时间 · 总耗时 ${fmtSpan(r.end_ms - r.created_ms)}）`
                            : r.name
                        }
                      >
                        <div className="gantt-label">
                          {isCritical && <span className="gantt-critical-pill">关键</span>}
                          <span className="gantt-label-text">{r.name}</span>
                        </div>
                      </Tooltip>
                      <div className="gantt-track">
                        {hours.map((ms) => (
                          <div className="gantt-grid" key={ms} style={{ left: `${pct(ms).toFixed(2)}%` }} />
                        ))}
                        {criticalFinishPct !== null && (
                          <div
                            className="gantt-critical-finish"
                            style={{ left: `${criticalFinishPct.toFixed(2)}%` }}
                            aria-hidden="true"
                          />
                        )}
                        {r.queued_ms > 0 && (
                          <div
                            className={`gantt-bar wait ${r.status}${isCritical ? ' is-critical' : ''}`}
                            style={{ left: `${waitLeft.toFixed(2)}%`, width: `${waitWidth.toFixed(2)}%` }}
                            onMouseEnter={(e) => showTip(e, r)}
                            onMouseMove={moveTip}
                            onMouseLeave={hideTip}
                          />
                        )}
                        <div
                          className={`gantt-bar run ${r.status}${isCritical ? ' is-critical' : ''}`}
                          style={{ left: `${runLeft.toFixed(2)}%`, width: `${runWidth.toFixed(2)}%` }}
                          onMouseEnter={(e) => showTip(e, r)}
                          onMouseMove={moveTip}
                          onMouseLeave={hideTip}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>

      <div className="gantt-legend">
        <span className="lg-item"><span className="lg-sw ok" />成功</span>
        <span className="lg-item"><span className="lg-sw err" />失败</span>
        <span className="lg-item"><span className="lg-sw cancelled" />取消</span>
        <span className="lg-item"><span className="lg-sw wait" />排队等待</span>
        <span className="lg-item"><span className="lg-sw conc-run" />并发运行</span>
        <span className="lg-item"><span className="lg-sw conc-queue" />排队需求</span>
        <span className="lg-item"><span className="lg-sw critical" />关键路径</span>
        <span className="lg-note">悬停条形查看详情 · 北京时间 (UTC+8)</span>
      </div>
    </div>
  )
}

function NightlyGanttTab() {
  const { message } = App.useApp()
  const palette = useChartPalette()
  const [runInput, setRunInput] = useState<number | null>(null)
  const [runNumber, setRunNumber] = useState<number | null>(null)
  const [hardware, setHardware] = useState<string>('a3')
  const { data, isLoading, error, isFetching } = useNightlyGantt(runNumber, hardware)
  const workflowName = HARDWARE_TO_WORKFLOW[hardware] || 'Nightly-A3'
  const { data: recentRuns } = useRuns({ workflow_name: workflowName, limit: 20 })

  const ganttVars = useMemo(() => ({
    '--g-phase-multi': palette.series[1],
    '--g-phase-single': palette.series[2],
  } as CSSProperties), [palette])

  const criticalRow = useMemo(() => findCriticalRow(data?.rows ?? []), [data?.rows])

  const onSearch = () => {
    if (!runInput || runInput <= 0) {
      message.warning('请输入有效的 Run #')
      return
    }
    setRunNumber(runInput)
  }

  const onExportCsv = () => {
    if (!data || !data.rows.length) {
      message.warning('暂无数据可导出')
      return
    }
    const blob = new Blob([buildNightlyCsv(data.rows)], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `nightly-${data.hardware.toLowerCase()}-${data.run_number}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const kpi = data?.kpi
  const renderKpi = () => {
    if (!kpi) return null
    const criticalSpan = criticalRow ? fmtSpan(criticalRow.end_ms - criticalRow.created_ms) : null
    return (
      <section className="ws-kpi-band ws-kpi-band--cols-6 nightly-gantt-kpi-band" aria-label="Nightly 甘特图核心指标">
        <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
          <span className="ws-kpi-label"><span className="ws-kpi-dot" />用例总数</span>
          <span className="ws-kpi-value">{kpi.total}</span>
          <span className="ws-kpi-meta">全部测试阶段</span>
        </div>
        <div className={`ws-kpi-item ${kpi.ok > 0 ? 'ws-kpi-item--success' : 'ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label"><span className="ws-kpi-dot" />成功</span>
          <span className="ws-kpi-value">{kpi.ok}</span>
          <span className="ws-kpi-meta">{kpi.total ? `${Math.round(kpi.ok_rate * 100)}%` : '—'}</span>
        </div>
        <div className={`ws-kpi-item ${kpi.err > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--success ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label"><span className="ws-kpi-dot" />失败</span>
          <span className="ws-kpi-value">{kpi.err}</span>
          <span className="ws-kpi-meta">{kpi.total ? `${Math.round(kpi.err_rate * 100)}%` : '—'}</span>
        </div>
        <div className={`ws-kpi-item ${kpi.cancelled > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label"><span className="ws-kpi-dot" />取消</span>
          <span className="ws-kpi-value">{kpi.cancelled}</span>
          <span className="ws-kpi-meta">{kpi.total ? `${Math.round(kpi.cancel_rate * 100)}%` : '—'}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
          <span className="ws-kpi-label"><span className="ws-kpi-dot" />时间跨度</span>
          <span className="ws-kpi-value">{kpi.span_ms ? fmtSpan(kpi.span_ms) : '—'}</span>
          <span className="ws-kpi-meta">{criticalSpan ? `关键路径 ${criticalSpan}` : '端到端跨度'}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label"><span className="ws-kpi-dot" />阶段分布</span>
          <div className="nightly-gantt-phase-pills">
            {PHASE_ORDER.map((p) => (
              <span key={p} className={`badge ${PHASE_BADGE[p]}`}>
                {p.replace('-node', '')}: {kpi.phase_counts[p] || 0}
              </span>
            ))}
          </div>
        </div>
      </section>
    )
  }

  return (
    <div className="nightly-gantt-page" style={ganttVars}>
      <Card size="small" className="nightly-gantt-toolbar-card">
        <div className="nightly-gantt-toolbar">
          <Space size={10} wrap align="center">
            <span style={{ fontWeight: 600, fontSize: 15 }}>
              <FieldTimeOutlined style={{ marginRight: 6, color: 'var(--brand-text, var(--brand-700))' }} />
              Nightly 执行甘特图
            </span>
            <InputNumber
              placeholder="Run #"
              min={1}
              style={{ width: 140 }}
              value={runInput ?? undefined}
              onChange={(v) => setRunInput(v as number | null)}
              onPressEnter={onSearch}
            />
            <Select
              showSearch
              placeholder="或选择最近 Run"
              style={{ width: 280 }}
              optionFilterProp="label"
              value={runNumber ?? undefined}
              onChange={(v) => {
                setRunInput(v)
                setRunNumber(v)
              }}
              options={(recentRuns || []).map((r: CIResult) => ({
                label: `#${r.run_number ?? '-'} · ${r.conclusion || r.status || '-'} · ${r.started_at ? new Date(r.started_at).toLocaleString('zh-CN') : ''}`,
                value: r.run_number ?? 0,
                disabled: !r.run_number,
              }))}
            />
            <Select
              style={{ width: 100 }}
              value={hardware}
              onChange={(nextHardware) => {
                setHardware(nextHardware)
                setRunInput(null)
                setRunNumber(null)
              }}
              options={[
                { label: 'A3', value: 'a3' },
                { label: 'A2', value: 'a2' },
                { label: 'A5', value: 'a5' },
              ]}
            />
          </Space>
          <Space size={10} wrap align="center">
            <Button type="primary" icon={<SearchOutlined />} onClick={onSearch} loading={isFetching}>
              查询
            </Button>
            <Button icon={<DownloadOutlined />} onClick={onExportCsv} disabled={!data || !data.rows.length}>
              导出 CSV
            </Button>
            {data?.run_meta?.html_url && (
              <a href={data.run_meta.html_url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13 }}>
                GitHub Actions Run #{data.run_number}
              </a>
            )}
          </Space>
        </div>
      </Card>

      {error && (
        <Card style={{ marginBottom: 16 }}>
          <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description={error instanceof Error ? error.message : '查询失败'} />
        </Card>
      )}

      {isLoading && (
        <Card style={{ marginBottom: 16 }}>
          <LoadingState label="正在加载 Nightly 执行甘特图…" layout="section" />
        </Card>
      )}

      {!data && !isLoading && !error && (
        <Card>
          <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="请选择最近 Run 或输入 Run # 查看执行甘特图" />
        </Card>
      )}

      {data && !error && (
        <>
          {renderKpi()}
          <GanttView rows={data.rows} phases={data.phases} criticalRow={criticalRow} />
          {PHASE_ORDER.map((phase) => {
            const items = data.phases[phase] || []
            return (
              <Card key={phase} size="small" className="nightly-gantt-phase-card">
                <h2>
                  <span className={`badge ${PHASE_BADGE[phase]}`}>{phase}</span>
                  <span style={{ fontSize: 12, color: 'var(--text-tertiary)', fontWeight: 400 }}>（{items.length} 条）</span>
                </h2>
                <Table
                  dataSource={items}
                  rowKey={(r: NightlyGanttItem) => `${r.phase}-${r.job_id ?? r.name}`}
                  columns={tableColumns}
                  pagination={false}
                  size="small"
                  scroll={{ x: 560 }}
                />
              </Card>
            )
          })}
          <div className="note">仅包含测试用例，不含基础设施 Job。条形分两段：斜纹=排队等待(created→started)，实色=执行(started→completed)。所有时间已转换为北京时间 (UTC+8)。数据来源：GitHub Actions API。</div>
        </>
      )}
    </div>
  )
}

export default NightlyGanttTab
