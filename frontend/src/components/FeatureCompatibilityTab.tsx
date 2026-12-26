import { memo, useCallback, useMemo, useState, type FocusEvent, type MouseEvent } from 'react'
import { Typography, Tag, Empty, Space } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { getFeatureCompatibility } from '../services/models'
import type { FeatureCompatEntry } from '../types/models'
import { formatTimezone } from '../utils/timezone'
import { LoadingState, RefreshProgress } from './LoadingFeedback'

const { Text } = Typography

const COMPAT_COLORS: Record<string, string> = {
  full: 'var(--status-success)',
  partial: 'var(--status-warning)',
  none: 'var(--status-danger)',
  unknown: 'var(--text-tertiary)',
}

const COMPAT_CELL_BG: Record<string, string> = {
  full: 'color-mix(in srgb, var(--status-success) 22%, var(--surface-raised))',
  partial: 'color-mix(in srgb, var(--status-warning) 22%, var(--surface-raised))',
  none: 'color-mix(in srgb, var(--status-danger) 22%, var(--surface-raised))',
  unknown: 'var(--surface-subtle)',
}

const COMPAT_SYMBOLS: Record<string, string> = {
  full: '✅',
  partial: '🟠',
  none: '❌',
  unknown: '❔',
}

const CELL_SIZE = 36
const LABEL_WIDTH = 140
const HEADER_HEIGHT = 100

interface HoveredCellState {
  rowFeat: string
  colFeat: string
  left: number
  top: number
  below: boolean
}

const CompatMatrixGrid = memo(function CompatMatrixGrid({
  features,
  compatMap,
}: {
  features: string[]
  compatMap: Record<string, Record<string, FeatureCompatEntry>>
}) {
  return (
    <div style={{ minWidth: LABEL_WIDTH + features.length * (CELL_SIZE + 2) + 20 }}>
      {/* Header row */}
      <div style={{ display: 'flex', gap: 2, height: HEADER_HEIGHT, marginBottom: 6 }}>
        <div className="models-compat-row-label" style={{ width: LABEL_WIDTH, flexShrink: 0 }} />
        {features.map((feat) => (
          <div
            key={feat}
            style={{
              width: CELL_SIZE,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
              transform: 'rotate(-60deg) translateY(20px)',
              transformOrigin: 'bottom center',
              fontSize: '11px',
              whiteSpace: 'nowrap',
              color: 'var(--text-secondary)',
            }}
          >
            {feat}
          </div>
        ))}
      </div>

      {/* Matrix rows */}
      {features.map((rowFeat) => (
        <div key={rowFeat} style={{ display: 'flex', gap: 2, height: CELL_SIZE, alignItems: 'center', marginBottom: 2 }}>
          <div
            className="models-compat-row-label"
            style={{
              width: LABEL_WIDTH,
              flexShrink: 0,
              fontSize: '12px',
              textAlign: 'right',
              paddingRight: '10px',
              color: 'var(--text-primary)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={rowFeat}
          >
            {rowFeat}
          </div>
          {features.map((colFeat) => {
            const isDiagonal = rowFeat === colFeat
            if (isDiagonal) {
              return (
                <div
                  key={colFeat}
                  className="models-compat-cell"
                  style={{
                    width: CELL_SIZE,
                    height: CELL_SIZE - 2,
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: 'var(--surface-subtle)',
                    opacity: 0.72,
                    fontSize: '14px',
                  }}
                >
                  ✅
                </div>
              )
            }

            const entry = compatMap[rowFeat]?.[colFeat]
            const compat = entry?.compatibility || 'unknown'

            return (
              <div
                key={colFeat}
                className="models-compat-cell"
                data-compat-row={rowFeat}
                data-compat-col={colFeat}
                tabIndex={0}
                aria-label={`${rowFeat} × ${colFeat}: ${compat}${entry?.footnote ? ` (${entry.footnote})` : ''}`}
                style={{
                  width: CELL_SIZE,
                  height: CELL_SIZE - 2,
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: COMPAT_CELL_BG[compat] || 'var(--surface-subtle)',
                  cursor: 'pointer',
                  fontSize: '14px',
                }}
              >
                {COMPAT_SYMBOLS[compat]}
              </div>
            )
          })}
        </div>
      ))}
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
    const rect = cell.getBoundingClientRect()
    const below = rect.top < 120
    setHoveredCell((prev) => {
      if (
        prev &&
        prev.rowFeat === rowFeat &&
        prev.colFeat === colFeat &&
        Math.abs(prev.left - (rect.left + rect.width / 2)) < 1 &&
        Math.abs(prev.top - (below ? rect.bottom + 8 : rect.top - 8)) < 1
      ) {
        return prev
      }
      return {
        rowFeat,
        colFeat,
        left: rect.left + rect.width / 2,
        top: below ? rect.bottom + 8 : rect.top - 8,
        below,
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

  const hoveredEntry = hoveredCell
    ? compatMap[hoveredCell.rowFeat]?.[hoveredCell.colFeat]
    : undefined
  const hoveredCompat = hoveredEntry?.compatibility || 'unknown'

  return (
    <div className="ws-stack">
      <section className="ws-command-bar ws-command-bar--subtle" aria-label="特性互操作图例">
        <div className="ws-command-bar__start">
          <Space size={8} wrap>
            {data?.legend && Object.entries(data.legend).map(([key, label]) => (
              <Tag key={key} style={{ fontSize: '13px', marginInlineEnd: 0 }}>
                <span style={{ color: COMPAT_COLORS[key] }}>{COMPAT_SYMBOLS[key]}</span> {label}
              </Tag>
            ))}
          </Space>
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
          </div>
        </div>
        <div
          className="ws-section-body"
          style={{ overflowX: 'auto' }}
          onMouseOver={handleMouseOver}
          onMouseLeave={handleClearHover}
          onFocus={handleFocus}
          onBlur={handleClearHover}
          onScroll={handleClearHover}
        >
          <CompatMatrixGrid features={features} compatMap={compatMap} />
        </div>
      </section>

      {hoveredCell && (
        <div
          role="tooltip"
          style={{
            position: 'fixed',
            left: hoveredCell.left,
            top: hoveredCell.top,
            transform: hoveredCell.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
            zIndex: 1070,
            pointerEvents: 'none',
            maxWidth: 320,
            padding: '8px 10px',
            borderRadius: 8,
            background: 'var(--surface-elevated, var(--surface-raised))',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-strong)',
            boxShadow: 'var(--shadow-card-hover)',
            fontSize: 12,
            lineHeight: 1.5,
          }}
        >
          <div style={{ fontWeight: 600 }}>{hoveredCell.rowFeat} × {hoveredCell.colFeat}</div>
          <div>{COMPAT_SYMBOLS[hoveredCompat]} {hoveredCompat}</div>
          {hoveredEntry?.footnote && (
            <div
              style={{
                marginTop: 6,
                padding: '4px 8px',
                borderRadius: 6,
                background: 'var(--warning-surface)',
                border: '1px solid var(--warning-border)',
                color: 'var(--status-warning)',
                fontSize: 12,
              }}
            >
              {hoveredEntry.footnote}
            </div>
          )}
        </div>
      )}
    </div>
  )
})

export default FeatureCompatibilityTab
