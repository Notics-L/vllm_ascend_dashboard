import { memo, useCallback, useMemo, useState, type FocusEvent, type MouseEvent } from 'react'
import { Typography, Empty } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { getFeatureCompatibility } from '../services/models'
import type { FeatureCompatEntry } from '../types/models'
import { formatTimezone } from '../utils/timezone'
import { BulletTrack, GeometricStatusGlyph, type GeometricStatus } from './charts/primitives'
import { LoadingState, RefreshProgress } from './LoadingFeedback'
import './FeatureCompatibilityTab.css'

const { Text } = Typography

function toCompatGlyphStatus(compat: string): GeometricStatus {
  if (compat === 'full') return 'supported'
  if (compat === 'partial') return 'partial'
  if (compat === 'none') return 'unsupported'
  if (compat === 'conflict') return 'conflict'
  return 'untested'
}

const DEFAULT_COMPAT_LABELS: Record<string, string> = {
  full: '完全兼容',
  partial: '部分兼容',
  none: '不兼容',
  conflict: '冲突',
  unknown: '未知 / 未测',
}

const CELL_SIZE = 36
const LABEL_WIDTH = 144
const READINESS_WIDTH = 124

interface HoveredCellState {
  rowFeat: string
  colFeat: string
  left: number
  top: number
  below: boolean
  isDiagonal: boolean
}

interface RowReadiness {
  full: number
  partial: number
  none: number
  unknown: number
  total: number
  pct: number
}

const CompatMatrixGrid = memo(function CompatMatrixGrid({
  features,
  compatMap,
  rowReadinessMap,
  activeRow,
  activeCol,
}: {
  features: string[]
  compatMap: Record<string, Record<string, FeatureCompatEntry>>
  rowReadinessMap: Record<string, RowReadiness>
  activeRow: string | null
  activeCol: string | null
}) {
  return (
    <div
      className="fc-matrix-grid"
      style={{ minWidth: LABEL_WIDTH + features.length * (CELL_SIZE + 2) + READINESS_WIDTH + 20 }}
    >
      {/* Header row */}
      <div className="fc-matrix-header">
        <div className="fc-matrix-row-label" aria-hidden="true" />
        {features.map((feat) => (
          <div
            key={feat}
            className={`fc-matrix-col-head${activeCol === feat ? ' is-crosshair' : ''}`}
            title={feat}
          >
            <span className="fc-matrix-col-head-text">{feat}</span>
          </div>
        ))}
        <div className="fc-matrix-readiness-head">兼容就绪度</div>
      </div>

      {/* Matrix rows */}
      {features.map((rowFeat) => {
        const readiness = rowReadinessMap[rowFeat] ?? {
          full: 0,
          partial: 0,
          none: 0,
          unknown: 0,
          total: 0,
          pct: 0,
        }
        const isRowCrosshair = activeRow === rowFeat

        return (
          <div key={rowFeat} className="fc-matrix-row">
            <div
              className={`fc-matrix-row-label${isRowCrosshair ? ' is-crosshair' : ''}`}
              title={rowFeat}
            >
              {rowFeat}
            </div>
            {features.map((colFeat) => {
              const isDiagonal = rowFeat === colFeat
              const isColCrosshair = activeCol === colFeat
              const isActiveCell = isRowCrosshair && isColCrosshair
              const isCrosshair = !isActiveCell && (isRowCrosshair || isColCrosshair)

              if (isDiagonal) {
                return (
                  <div
                    key={colFeat}
                    className={`fc-matrix-cell fc-matrix-cell--diagonal${isCrosshair ? ' is-crosshair' : ''}`}
                    data-compat-row={rowFeat}
                    data-compat-col={colFeat}
                    data-compat-diagonal="true"
                    aria-label={`${rowFeat}（自身）`}
                  >
                    <GeometricStatusGlyph status="empty" size={12} ariaLabel={`${rowFeat}（自身）`} />
                  </div>
                )
              }

              const entry = compatMap[rowFeat]?.[colFeat]
              const compat = entry?.compatibility || 'unknown'
              const status = toCompatGlyphStatus(compat)
              const hasNote = Boolean(entry?.footnote)
              const toneModifier =
                compat === 'full' || compat === 'partial' || compat === 'none'
                  ? `fc-matrix-cell--${compat}`
                  : 'fc-matrix-cell--unknown'

              return (
                <div
                  key={colFeat}
                  className={`fc-matrix-cell ${toneModifier}${isCrosshair ? ' is-crosshair' : ''}${isActiveCell ? ' is-active' : ''}`}
                  data-compat-row={rowFeat}
                  data-compat-col={colFeat}
                  tabIndex={0}
                  aria-label={`${rowFeat} × ${colFeat}: ${DEFAULT_COMPAT_LABELS[compat] || compat}${hasNote ? ` (${entry?.footnote})` : ''}`}
                >
                  <GeometricStatusGlyph status={status} hasNote={hasNote} size={14} />
                </div>
              )
            })}
            <div
              className={`fc-matrix-readiness${isRowCrosshair ? ' is-crosshair' : ''}`}
              title={`完全兼容 ${readiness.full} / ${readiness.total} · 部分 ${readiness.partial} · 不兼容 ${readiness.none} · 未测 ${readiness.unknown}`}
            >
              <BulletTrack
                value={readiness.pct}
                max={100}
                tone="auto"
                height={6}
                ariaLabel={`${rowFeat} 兼容就绪度 ${readiness.pct}%`}
              />
              <span className="fc-matrix-readiness-pct">{readiness.pct}%</span>
            </div>
          </div>
        )
      })}
    </div>
  )
})

interface FeatureCompatibilityTabProps {
  active?: boolean
}

const FeatureCompatibilityTab = memo(function FeatureCompatibilityTab({
  active = true,
}: FeatureCompatibilityTabProps) {
  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['feature-compatibility'],
    queryFn: getFeatureCompatibility,
    enabled: active,
    staleTime: 60_000,
  })

  const [hoveredCell, setHoveredCell] = useState<HoveredCellState | null>(null)

  const features = useMemo(() => data?.features ?? [], [data?.features])
  const matrix = useMemo(() => data?.matrix ?? [], [data?.matrix])

  const compatMap = useMemo(() => {
    const map: Record<string, Record<string, FeatureCompatEntry>> = {}
    for (const entry of matrix) {
      if (!map[entry.feature_a]) map[entry.feature_a] = {}
      map[entry.feature_a][entry.feature_b] = entry
      if (!map[entry.feature_b]) map[entry.feature_b] = {}
      map[entry.feature_b][entry.feature_a] = entry
    }
    return map
  }, [matrix])

  const rowReadinessMap = useMemo(() => {
    const map: Record<string, RowReadiness> = {}
    const total = Math.max(features.length - 1, 0)
    for (const rowFeat of features) {
      let full = 0
      let partial = 0
      let none = 0
      let unknown = 0
      for (const colFeat of features) {
        if (rowFeat === colFeat) continue
        const compat = compatMap[rowFeat]?.[colFeat]?.compatibility || 'unknown'
        if (compat === 'full') full += 1
        else if (compat === 'partial') partial += 1
        else if (compat === 'none' || compat === 'conflict') none += 1
        else unknown += 1
      }
      map[rowFeat] = {
        full,
        partial,
        none,
        unknown,
        total,
        pct: total > 0 ? Math.round((full / total) * 100) : 0,
      }
    }
    return map
  }, [compatMap, features])

  const activateTooltipFromTarget = useCallback((target: EventTarget | null) => {
    const cell = target instanceof Element ? target.closest<HTMLElement>('[data-compat-row]') : null
    if (!cell) {
      setHoveredCell(null)
      return
    }
    const rowFeat = cell.dataset.compatRow
    const colFeat = cell.dataset.compatCol
    if (!rowFeat || !colFeat) {
      setHoveredCell(null)
      return
    }
    const isDiagonal = cell.dataset.compatDiagonal === 'true'
    const rect = cell.getBoundingClientRect()
    const below = rect.top < 120
    const nextLeft = rect.left + rect.width / 2
    const nextTop = below ? rect.bottom + 8 : rect.top - 8
    setHoveredCell((prev) => {
      if (
        prev &&
        prev.rowFeat === rowFeat &&
        prev.colFeat === colFeat &&
        prev.isDiagonal === isDiagonal &&
        Math.abs(prev.left - nextLeft) < 1 &&
        Math.abs(prev.top - nextTop) < 1
      ) {
        return prev
      }
      return {
        rowFeat,
        colFeat,
        left: nextLeft,
        top: nextTop,
        below,
        isDiagonal,
      }
    })
  }, [])

  const handleMouseOver = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      activateTooltipFromTarget(event.target)
    },
    [activateTooltipFromTarget],
  )

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      activateTooltipFromTarget(event.target)
    },
    [activateTooltipFromTarget],
  )

  const handleClearHover = useCallback(() => {
    setHoveredCell(null)
  }, [])

  if (isLoading && !data) {
    return (
      <section className="ws-section-card">
        <LoadingState layout="section" label="正在加载特性互操作矩阵" />
      </section>
    )
  }

  if (features.length === 0) {
    return (
      <section className="ws-section-card">
        <div className="ws-section-body">
          <Empty className="models-empty-state" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无特性互操作数据，请先执行上游同步" />
        </div>
      </section>
    )
  }

  const hoveredEntry =
    hoveredCell && !hoveredCell.isDiagonal
      ? compatMap[hoveredCell.rowFeat]?.[hoveredCell.colFeat]
      : undefined
  const hoveredCompat = hoveredEntry?.compatibility || 'unknown'
  const hoveredLabel = data?.legend?.[hoveredCompat] || DEFAULT_COMPAT_LABELS[hoveredCompat] || hoveredCompat

  return (
    <div className="ws-stack">
      <section className="ws-command-bar ws-command-bar--subtle" aria-label="特性互操作图例">
        <div className="ws-command-bar__start">
          <div className="fc-legend-strip">
            {data?.legend && Object.entries(data.legend).map(([key, label]) => (
              <span key={key} className="fc-legend-pill">
                <GeometricStatusGlyph status={toCompatGlyphStatus(key)} label={label} size={14} />
              </span>
            ))}
            <span className="fc-legend-pill">
              <GeometricStatusGlyph status="supported" hasNote label="含说明脚注" size={14} />
            </span>
          </div>
        </div>
        {data?.synced_at && (
          <div className="ws-command-bar__end">
            <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              同步时间: {formatTimezone(data.synced_at, 'YYYY-MM-DD HH:mm')}
            </Text>
          </div>
        )}
      </section>

      <section className="ws-section-card" style={{ position: 'relative' }} aria-busy={isFetching}>
        {isFetching && !isLoading && <RefreshProgress label="正在刷新特性互操作矩阵" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">Feature × Feature 互操作矩阵</h2>
            <p className="ws-section-subtitle">悬停单元格自动联动行列准星，右侧进度条统计该特性与其他特性的完全兼容率</p>
          </div>
        </div>
        <div
          className="ws-section-body fc-matrix-scroll"
          onMouseOver={handleMouseOver}
          onMouseLeave={handleClearHover}
          onFocus={handleFocus}
          onBlur={handleClearHover}
          onScroll={handleClearHover}
        >
          <CompatMatrixGrid
            features={features}
            compatMap={compatMap}
            rowReadinessMap={rowReadinessMap}
            activeRow={hoveredCell?.rowFeat ?? null}
            activeCol={hoveredCell?.colFeat ?? null}
          />
        </div>
      </section>

      {hoveredCell && !hoveredCell.isDiagonal && (
        <div
          role="tooltip"
          className="fc-tooltip"
          style={{
            left: hoveredCell.left,
            top: hoveredCell.top,
            transform: hoveredCell.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
          }}
        >
          <div className="fc-tooltip-title">{hoveredCell.rowFeat} × {hoveredCell.colFeat}</div>
          <div>
            <GeometricStatusGlyph
              status={toCompatGlyphStatus(hoveredCompat)}
              hasNote={Boolean(hoveredEntry?.footnote)}
              label={hoveredLabel}
              size={14}
            />
          </div>
          {hoveredEntry?.footnote && (
            <div className="fc-tooltip-note">
              {hoveredEntry.footnote}
            </div>
          )}
        </div>
      )}
    </div>
  )
})

export default FeatureCompatibilityTab
