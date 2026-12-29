import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import type { UpgradeKind } from '../services/main2main'
import { dayMs, elapsed, exactDuration, guideDays, pullUrl, targetUrl, type TimedUpgrade } from '../utils/main2main'
import { formatTimezone } from '../utils/timezone'
import './Main2MainTrend.css'

type TrendProps = {
  kind: UpgradeKind
  rows: TimedUpgrade[]
  focus: string | null
  guides: boolean[]
  onGuidesChange: (values: boolean[]) => void
  onDetails: () => void
}
type Selection = { id: string; side: 'up' | 'down' | 'pair' }
type Point = { row: TimedUpgrade; up: number; down: number; y: number; radius: number }
type Position = { x: number; y: number }

const beijing = 8 * 3600000
const thresholds = guideDays.map((days, i) =>
  ({ label: `${days - 1}Day`, days, dash: ['5 3', '8 3 2 3', '2 3'][i] }))
const clamp = (x: number, max: number) => Math.max(0, Math.min(x, max))
const refLabel = (row: TimedUpgrade, length = 8) =>
  row.kind === 'commit' ? row.to_ref.slice(0, length) : row.to_ref

// Keep the true coordinates even for short upgrades. Cut overlapping click targets
// at the perpendicular bisector, so each link owns the pixels nearest its center.
function hitZone({ x, y }: Position, centers: Position[]) {
  const radius = 9
  let vertices = Array.from({ length: 16 }, (_, i) => ({
    x: radius * Math.cos(i * Math.PI / 8), y: radius * Math.sin(i * Math.PI / 8),
  }))
  for (const other of centers) {
    const dx = other.x - x, dy = other.y - y
    const half = (dx * dx + dy * dy) / 2
    if (!half || half >= 2 * radius * radius) continue
    const side = (p: Position) => p.x * dx + p.y * dy - half
    const cut: Position[] = []
    vertices.forEach((a, i) => {
      const b = vertices[(i + 1) % vertices.length]
      const u = side(a), v = side(b)
      if (u <= 0) cut.push(a)
      if ((u <= 0) !== (v <= 0)) {
        const ratio = u / (u - v)
        cut.push({ x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio })
      }
    })
    vertices = cut
  }
  return vertices.map(p => `${(x + p.x).toFixed(3)},${(y + p.y).toFixed(3)}`).join(' ')
}

function layout(rows: TimedUpgrade[], width: number) {
  if (!rows.length || !width) return null
  const small = width < 480
  const first = Math.min(...rows.map(row => Date.parse(row.merged_at) - row.lagMs))
  const last = Math.max(...rows.map(row => Date.parse(row.merged_at)))
  const multiYear = formatTimezone(first, 'YYYY') !== formatTimezone(last, 'YYYY')
  const left = (small ? 44 : 52) + (multiYear ? 20 : 0)
  const right = width - (small ? 19 : 25) - (multiYear ? 10 : 0)
  const top = 36, height = Math.max(235, Math.min(414, Math.round((right - left) * 0.55)))
  const bottom = top + height
  // Both axes use the same date range, rounded to Beijing midnight. Leave room
  // for the four-day guide even if only one upgrade is selected.
  const span = (last - first) / dayMs
  const pad = Math.max((5.15 - span) / 2, span * (small ? 0.077 : 0.058), 0.35)
  const lo = Math.floor((first + beijing) / dayMs - pad) * dayMs - beijing
  const hi = Math.ceil((last + beijing) / dayMs + pad) * dayMs - beijing
  const x = (t: number) => left + (right - left) * (t - lo) / (hi - lo)
  const y = (t: number) => bottom - height * (t - lo) / (hi - lo)
  const spacing = multiYear ? 78 : small ? 56 : 72
  const count = Math.max(1, Math.floor(Math.min((right - left) / spacing, height / 35)))
  const interval = (hi - lo) / dayMs / count
  const step = ([1, 2, 3, 4, 5, 7, 10, 12, 14, 15, 21, 28, 30, 35, 42, 56, 70, 90, 100, 120]
    .find(n => n >= interval) ?? Math.ceil(interval)) * dayMs
  const ticks = []
  for (let t = lo + Math.floor(((hi - lo) % step) / (2 * dayMs)) * dayMs; t <= hi; t += step) {
    ticks.push({ t, x: x(t), y: y(t), label: formatTimezone(t, multiYear ? 'YY/MM/DD' : 'MM/DD') })
  }
  const length = Math.hypot(right - left, height)
  const dx = height / length * 1.45, dy = (right - left) / length * 1.45
  const points = rows.slice().reverse().map(row => {
    const merged = Date.parse(row.merged_at), target = merged - row.lagMs
    const up = x(target), down = x(merged)
    const radius = Math.max(3, Math.min(rows.length > 22 ? 3.7 : small ? 5 : 6.2, (down - up) * 0.47))
    return { row, up, down, y: y(target), radius }
  })
  const markers = points.flatMap(p => (['up', 'down'] as const).map(side =>
    ({ ...p, side, x: p[side] })))
  const labels: (Position & { text: string; width: number })[] = []
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]
    if (p.row.kind === 'commit' && points.length > 10 && i !== points.length - 1 && i % Math.ceil(points.length / 6)) continue
    const text = refLabel(p.row, 7), size = text.length * 7.4
    const above = p.up - size - 11 < left
    const tx = above ? Math.max(left + 2, p.up - size / 2) : p.up - size - 10
    const ty = p.y - (above ? Math.max(20, (tx + size - p.up) * height / (right - left) + 11) : 9)
    if (ty < top - 5 || tx + size > width || labels.some(l =>
      Math.abs(l.y - ty) < 16 && l.x < tx + size + 6 && l.x + l.width > tx - 6)) continue
    labels.push({ text, width: size, x: tx, y: ty })
  }
  return {
    left, right, top, bottom, dx, dy, small, ticks, labels, points,
    markers: markers.map(p => ({ ...p, zone: hitZone(p, markers) })),
    guides: thresholds.map(g => ({ ...g, x: x(lo + g.days * dayMs), y: y(hi - g.days * dayMs) })),
  }
}

type Rect = { left: number; top: number; right: number; bottom: number }

// Length of a line segment inside a rect. Liang-Barsky clipping keeps the
// scoring cheap enough to run for every candidate on each hover.
function insideLength(rect: Rect, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1, dy = y2 - y1
  let from = 0, to = 1
  for (const [p, q] of [
    [-dx, x1 - rect.left], [dx, rect.right - x1],
    [-dy, y1 - rect.top], [dy, rect.bottom - y1],
  ] as const) {
    if (!p) { if (q < 0) return 0; continue }
    const r = q / p
    if (p < 0) {
      if (r > to) return 0
      if (r > from) from = r
    } else {
      if (r < from) return 0
      if (r < to) to = r
    }
  }
  return (to - from) * Math.hypot(dx, dy)
}

// Prefer a spot that leaves the plotted data readable: covering the hovered gap
// or the red trend line costs the most, neighbour points less.
function tipCoverage(rect: Rect, points: Point[], activeId: string) {
  let cost = 0
  points.forEach((point, i) => {
    const mine = point.row.merge_sha === activeId
    cost += insideLength(rect, point.up, point.y, point.down, point.y) * (mine ? 6 : 1.4)
    for (const x of [point.up, point.down]) {
      if (x > rect.left - 4 && x < rect.right + 4 && point.y > rect.top - 4 && point.y < rect.bottom + 4) {
        cost += mine ? 10 : 4
      }
    }
    if (i) {
      const prev = points[i - 1]
      cost += insideLength(rect, prev.down, prev.y, point.down, point.y) * 2.2
    }
  })
  return cost
}

type Area = { left: number; right: number; top: number; bottom: number }

function distanceTo(rect: Rect, x: number, y: number) {
  return Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom))
}

function placeTip(box: HTMLElement, point: Point, points: Point[], area: Area) {
  const parent = box.offsetParent as HTMLElement | null
  if (!parent) return
  const { clientWidth: width, clientHeight: height } = parent
  const { offsetWidth: w, offsetHeight: h } = box
  const { row, up, down, y } = point
  const mid = (up + down) / 2, gap = 13
  const { left: l, right: r, top: tp, bottom: bt } = area
  // The chart only draws at and to the right of the diagonal band, so the
  // upper-left and lower-right triangles stay free of series data. These two
  // anchors keep the card inside those triangles even when the hovered point
  // sits near an edge.
  const slope = (bt - tp) / (r - l)
  const yAt = (x: number) => bt - (x - l) * slope
  const above = Math.min(up - gap, l + (bt - h - gap) / slope)
  const below = Math.max(down + gap, l + (bt - (height - gap - h)) / slope)
  const candidates = [
    { left: above - w, top: yAt(above) - gap - h },
    { left: below, top: yAt(below) + gap },
    { left: up - w - gap, top: y - h - gap },
    { left: down + gap, top: y + gap },
    { left: mid - w / 2, top: y - h - 12 },
    { left: mid - w / 2, top: y + 12 },
    { left: down + gap, top: y - h / 2 },
    { left: up - w - gap, top: y - h / 2 },
  ].map(candidate => {
    const left = clamp(candidate.left, width - w), top = clamp(candidate.top, height - h)
    return { left, top, right: left + w, bottom: top + h }
  })
  let floor = Infinity
  const scores = candidates.map(rect => tipCoverage(rect, points, row.merge_sha))
  scores.forEach(score => { if (score < floor) floor = score })
  let best = candidates[0], bestDistance = Infinity
  candidates.forEach((rect, i) => {
    if (scores[i] > floor + 0.5) return
    const distance = distanceTo(rect, mid, y)
    if (distance < bestDistance - 0.5) { best = rect; bestDistance = distance }
  })
  box.style.left = `${best.left}px`
  box.style.top = `${best.top}px`
}

function TrendTip({ point, side, points, area, rows }: {
  point: Point; side: Selection['side']; points: Point[]; area: Area; rows: TimedUpgrade[]
}) {
  const tip = useRef<HTMLDivElement>(null)
  const { row } = point
  const target = refLabel(row)
  const code = row.upstream_sha?.slice(0, 8) || target
  const event = row.kind === 'tag' ? '发布' : '提交'
  const same = rows.filter(r => r.to_ref === row.to_ref && r.to_time === row.to_time)
  const commitLink = <a href={targetUrl(row)} target="_blank" rel="noreferrer">提交 {code} ↗</a>
  const prLink = <a href={pullUrl(row)} target="_blank" rel="noreferrer">Ascend #{row.pr_number} ↗</a>

  useLayoutEffect(() => {
    if (tip.current) placeTip(tip.current, point, points, area)
  }, [point, points, area])

  return (
    <div ref={tip} className="m2m-trend-tip" role="group" aria-label="适配详情">
      {side === 'up' && <>
        <b>vLLM · {target}</b>
        {row.upstream_title && <div>{row.upstream_title}</div>}
        <div>{event}时间&emsp;{formatTimezone(row.to_time)}</div>
        {row.kind === 'tag' && row.upstream_sha && <div>Tag 指向&emsp;{code}</div>}
        <div className="m2m-trend-links">
          {commitLink}
          {row.upstream_pr_number && <a href={`https://github.com/vllm-project/vllm/pull/${row.upstream_pr_number}`}
            target="_blank" rel="noreferrer">来源 PR #{row.upstream_pr_number} ↗</a>}
        </div>
        {same.length === 1 && <div className="m2m-trend-line">{prLink} 合入 {formatTimezone(row.merged_at, 'MM/DD HH:mm')}</div>}
      </>}
      {side === 'down' && <>
        <b>vLLM-Ascend · #{row.pr_number}</b>
        {row.pr_title && <div>{row.pr_title}</div>}
        <div>合入时间&emsp;{formatTimezone(row.merged_at)}</div>
        <div className="m2m-trend-links">{prLink} {row.author}</div>
        <div className="m2m-trend-line">
          <a href={targetUrl(row)} target="_blank" rel="noreferrer">vLLM {target} ↗</a>
          {event} {formatTimezone(row.to_time, 'MM/DD HH:mm')}
        </div>
      </>}
      {side === 'pair' && <>
        <b>{target} → #{row.pr_number}</b>
        <div>vLLM {event}&emsp;{formatTimezone(row.to_time)}</div>
        <div>合入时间&emsp;{formatTimezone(row.merged_at)}</div>
      </>}
      {(side !== 'up' || same.length === 1) && <div><strong>适配耗时&emsp;{exactDuration(row.lagMs)}</strong></div>}
      {side === 'pair' && <div className="m2m-trend-links">{commitLink}{prLink}</div>}
      {same.length > 1 && <>
        <div className="m2m-trend-links">同一目标的{side === 'up' ? '' : '其他'}合入记录</div>
        {same.filter(r => side === 'up' || r.merge_sha !== row.merge_sha).map(r =>
          <div className="m2m-trend-line" key={r.merge_sha}>
            <a href={pullUrl(r)} target="_blank" rel="noreferrer">#{r.pr_number}</a>
            {formatTimezone(r.merged_at, 'MM/DD HH:mm')} <strong>{elapsed(r)}</strong>
          </div>)}
      </>}
    </div>
  )
}

export default function Main2MainTrend({ kind, rows, focus, guides, onGuidesChange, onDetails }: TrendProps) {
  const plot = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const tapped = useRef<Element | null>(null)
  const [width, setWidth] = useState(0)
  const [selection, setSelection] = useState<Selection | null>(null)
  const chart = useMemo(() => layout(rows, width), [rows, width])
  const active = selection && chart?.points.find(p => p.row.merge_sha === selection.id)

  useLayoutEffect(() => {
    const element = plot.current!
    const measure = () => setWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setSelection(focus ? { id: focus, side: 'pair' } : null)
    if (focus) plot.current?.scrollIntoView({ block: 'nearest' })
  }, [focus, kind])

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (!plot.current?.contains(event.target as Node)) setSelection(null)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelection(null) }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      window.clearTimeout(timer.current)
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [])

  function keepOpen() {
    window.clearTimeout(timer.current)
    timer.current = undefined
  }
  function hideSoon() {
    if (!selection || timer.current != null) return
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      setSelection(null)
    }, 230)
  }
  function show(id: string, side: Selection['side']) {
    keepOpen()
    if (selection?.id !== id || selection.side !== side) setSelection({ id, side })
  }
  function findPair(event: MouseEvent<SVGSVGElement>) {
    if (!chart || (event.target as Element).closest('a')) return
    const box = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - box.left, y = event.clientY - box.top
    let best: Point | undefined, distance = Infinity
    for (const p of chart.points) {
      const dy = Math.abs(p.y - y), dx = Math.max(p.up - x, x - p.down, 0)
      const score = dy + dx + Math.abs((p.up + p.down) / 2 - x) * 0.0001
      if (dy <= 10 && dx <= 6 && score < distance) {
        distance = score
        best = p
      }
    }
    if (best) show(best.row.merge_sha, 'pair')
    else hideSoon()
  }

  const { left, right, top, bottom, dx, dy } = chart ?? { left: 0, right: 0, top: 0, bottom: 0, dx: 0, dy: 0 }
  return (
    <section className="m2m-panel m2m-trend" aria-label="上下游适配进度">
      <div className="m2m-trend-line">
        <h3>上下游适配进度</h3>
        <div className="m2m-trend-legend"><span>vLLM</span><span>vLLM-Ascend</span></div>
      </div>
      <div className="m2m-trend-guides" role="group" aria-label="适配耗时参考线">
        <span>参考线</span>
        {thresholds.map(({ label, days }, i) => <label key={label}>
          <input type="checkbox" checked={guides[i]}
            onChange={() => onGuidesChange(guides.map((value, n) => i === n ? !value : value))} />
          {label}<i style={{ borderColor: `var(--m2m-c${i})` }} />{days * 24}h
        </label>)}
      </div>
      <div className="m2m-trend-plot" ref={plot} onBlur={hideSoon} onFocus={keepOpen}
        onPointerLeave={e => { if (e.pointerType !== 'touch') hideSoon() }}>
        {!chart ? <div className="m2m-trend-empty">当前范围没有可绘制的升级记录</div> : (
          <svg width="100%" height={bottom + 49} role="group" aria-label="上游时间与实际合入时间对照"
            onPointerMove={e => { if (e.pointerType !== 'touch') findPair(e) }} onClick={findPair}
            onPointerLeave={e => { if (e.pointerType !== 'touch') hideSoon() }}>
            <g fontSize={chart.small ? 11 : 12} fill="var(--m2m-sub)">
              {chart.ticks.map(tick => <Fragment key={tick.t}>
                <path d={`M${tick.x},${top}V${bottom} M${left},${tick.y}H${right}`} stroke="currentColor" opacity={0.1} />
                <text x={tick.x} y={bottom + 18} textAnchor="middle">{tick.label}</text>
                <text x={left - 8} y={tick.y + 4} textAnchor="end">{tick.label}</text>
              </Fragment>)}
              {chart.labels.map(label => <text key={`${label.x}:${label.y}`} x={label.x} y={label.y}
                fill="currentColor" fontWeight={500}>{label.text}</text>)}
            </g>
            <path d={`M${left},${top - 6}V${bottom}H${right + 6}`} fill="none" stroke="currentColor" opacity={0.47} strokeWidth={1.2} />
            <g fill="currentColor" fontSize={12} fontWeight={550}>
              <text x={1} y={15}>vLLM {kind === 'commit' ? '提交' : '发布'}日期</text>
              <text x={width - 2} y={bottom + 43} textAnchor="end">实际完成日期</text>
            </g>
            {guides[0] && chart.guides[0] && (
              <polygon
                className="m2m-trend-sla-band"
                data-sla-band="0Day"
                points={`${left},${bottom} ${chart.guides[0].x},${bottom} ${right},${chart.guides[0].y} ${right},${top}`}
                pointerEvents="none"
              />
            )}
            {chart.guides.map((g, i) => guides[i] && <line data-guide={g.days} key={g.label}
              x1={g.x} y1={bottom} x2={right} y2={g.y} stroke={`var(--m2m-c${i})`}
              strokeWidth={1.6} strokeDasharray={g.dash} />)}
            <g strokeWidth={2.9}>
              <line x1={left - dx} y1={bottom - dy} x2={right - dx} y2={top - dy} stroke="var(--m2m-blue)" />
              <line x1={left + dx} y1={bottom + dy} x2={right + dx} y2={top + dy} stroke="var(--m2m-gold)" />
              <polyline fill="none" stroke="var(--m2m-red)" strokeLinecap="round" strokeLinejoin="round"
                points={chart.points.map(p => `${p.down},${p.y}`).join(' ')} />
            </g>
            {active && <g pointerEvents="none" fill="none" strokeWidth={1.4}>
              <line x1={active.up} y1={active.y} x2={active.down} y2={active.y} stroke="var(--m2m-paper)" strokeWidth={5} />
              <line x1={active.up} y1={active.y} x2={active.down} y2={active.y} stroke="currentColor" strokeWidth={1.9}
                data-gap={active.row.lagMs / 1000} />
              <circle cx={active.up} cy={active.y} r={active.radius + 2} stroke="var(--m2m-primary)" />
              <circle cx={active.down} cy={active.y} r={active.radius + 2} stroke="var(--m2m-red)" />
            </g>}
            {chart.markers.map(({ x, y, radius, zone, row, side }) => {
              const upstream = side === 'up', id = row.merge_sha, r = radius - 0.7
              const name = upstream ? `vLLM ${refLabel(row)} · ${formatTimezone(row.to_time)}`
                : `Ascend #${row.pr_number} · ${formatTimezone(row.merged_at)}`
              return (
                <a key={id + side} href={upstream ? targetUrl(row) : pullUrl(row)}
                  target="_blank" rel="noreferrer" aria-label={name} data-point={side} data-num={row.pr_number}
                  onFocus={() => show(id, side)}
                  onPointerMove={e => { if (e.pointerType !== 'touch') show(id, side) }}
                  onPointerDown={e => {
                    // Focus can fire before click on a tap. Remember the previous selection.
                    tapped.current = e.pointerType === 'touch' && (selection?.id !== id || selection.side !== side)
                      ? e.currentTarget : null
                  }}
                  onClick={e => {
                    if (tapped.current === e.currentTarget) {
                      e.preventDefault()
                      show(id, side)
                    }
                    tapped.current = null
                  }}>
                  <g pointerEvents="none">
                    <circle cx={x} cy={y} r={radius} fill={upstream ? 'var(--m2m-blue)' : 'var(--m2m-red)'}
                      stroke="var(--m2m-paper)" strokeWidth={1.4} />
                    {upstream && <path d={`M${x - r},${y}a${r},${r} 0 0 0 ${2 * r},0Z`} fill="var(--m2m-gold)" />}
                  </g>
                  <polygon points={zone} fill="transparent" />
                </a>
              )
            })}
          </svg>
        )}
        {chart && active && selection && <div onPointerEnter={keepOpen} onPointerLeave={hideSoon}>
          <TrendTip point={active} side={selection.side} points={chart.points}
            area={{ left: chart.left, right: chart.right, top: chart.top, bottom: chart.bottom }} rows={rows} />
        </div>}
      </div>
      <div className="m2m-trend-line m2m-trend-foot">
        <span>{rows.length > 0 && <>{rows.length} 对节点 · <span className="m2m-trend-click">上游点打开提交，下游点打开 PR</span>
          <span className="m2m-trend-touch">轻点查看详情，再点打开链接</span></>}</span>
        <button type="button" onClick={onDetails}>查看详细数据 →</button>
      </div>
    </section>
  )
}
