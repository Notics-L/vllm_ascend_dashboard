import { Card, Spin, Typography, Tag, Tooltip, Empty, Space } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { getFeatureCompatibility } from '../services/models'
import type { FeatureCompatEntry } from '../types/models'
import { formatTimezone } from '../utils/timezone'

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

export default function FeatureCompatibilityTab() {
  const { data, isLoading } = useQuery({
    queryKey: ['feature-compatibility'],
    queryFn: getFeatureCompatibility,
  })

  if (isLoading) {
    return (
      <Card>
        <div className="models-loading-state">
          <Spin />
        </div>
      </Card>
    )
  }

  const features = data?.features || []
  const matrix = data?.matrix || []

  if (features.length === 0) {
    return (
      <Card>
        <Empty className="models-empty-state" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无特性互操作数据，请先执行上游同步" />
      </Card>
    )
  }

  const compatMap: Record<string, Record<string, FeatureCompatEntry>> = {}
  for (const entry of matrix) {
    if (!compatMap[entry.feature_a]) compatMap[entry.feature_a] = {}
    compatMap[entry.feature_a][entry.feature_b] = entry
    if (!compatMap[entry.feature_b]) compatMap[entry.feature_b] = {}
    compatMap[entry.feature_b][entry.feature_a] = entry
  }

  const cellSize = 36
  const labelWidth = 140
  const headerHeight = 100

  return (
    <div>
      <Card size="small" className="models-toolbar-card">
        <div className="models-toolbar">
          <Space size={8} wrap>
            {data?.legend && Object.entries(data.legend).map(([key, label]) => (
              <Tag key={key} style={{ fontSize: '13px' }}>
                <span style={{ color: COMPAT_COLORS[key] }}>{COMPAT_SYMBOLS[key]}</span> {label}
              </Tag>
            ))}
          </Space>
          {data?.synced_at && (
            <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
              同步时间: {formatTimezone(data.synced_at, 'YYYY-MM-DD HH:mm')}
            </Text>
          )}
        </div>
      </Card>

      <Card title="Feature × Feature 互操作矩阵" styles={{ body: { overflowX: 'auto' } }}>
        <div style={{ minWidth: labelWidth + features.length * (cellSize + 2) + 20 }}>
          {/* Header row */}
          <div style={{ display: 'flex', gap: 2, height: headerHeight, marginBottom: 6 }}>
            <div className="models-compat-row-label" style={{ width: labelWidth, flexShrink: 0 }} />
            {features.map((feat) => (
              <div
                key={feat}
                style={{
                  width: cellSize,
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
            <div key={rowFeat} style={{ display: 'flex', gap: 2, height: cellSize, alignItems: 'center', marginBottom: 2 }}>
              <div
                className="models-compat-row-label"
                style={{
                  width: labelWidth,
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
                const entry = compatMap[rowFeat]?.[colFeat]
                const isDiagonal = rowFeat === colFeat
                const compat = entry?.compatibility || 'unknown'

                if (isDiagonal) {
                  return (
                    <div
                      key={colFeat}
                      className="models-compat-cell"
                      style={{
                        width: cellSize,
                        height: cellSize - 2,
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

                return (
                  <Tooltip
                    key={colFeat}
                    title={
                      <div>
                        <div>{rowFeat} × {colFeat}</div>
                        <div>{COMPAT_SYMBOLS[compat]} {compat}</div>
                        {entry?.footnote && <div style={{ marginTop: 4, color: '#fcd34d' }}>{entry.footnote}</div>}
                      </div>
                    }
                  >
                    <div
                      className="models-compat-cell"
                      style={{
                        width: cellSize,
                        height: cellSize - 2,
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
                  </Tooltip>
                )
              })}
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}
