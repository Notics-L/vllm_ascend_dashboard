import { useMemo, useState } from 'react'
import { Space, Tag, Typography } from 'antd'

import type { FailureReason, StatusSummary } from '../../services/upstreamTest'
import {
  SegmentedRatioBar,
  type SegmentedRatioSegment,
} from '../../components/charts/primitives'
import { useChartPalette } from '../../utils/chartPalette'
import { STATUS_META } from './constants'
import './upstream-test.css'

const { Text } = Typography

/**
 * 按状态着色的 Carbon 分段横条（SegmentedRatioBar），支持图例联动高亮。
 */
export function StatusBar({ summary }: { summary?: StatusSummary }) {
  const palette = useChartPalette()
  const [activeKey, setActiveKey] = useState<string | null>(null)

  const items = useMemo(() => {
    if (!summary || !summary.total) return []
    const colorMap: Record<'passed' | 'failed' | 'skipped' | 'unknown', { color: string; tone: string }> = {
      passed: { color: palette.success, tone: 'success' },
      failed: { color: palette.danger, tone: 'danger' },
      skipped: { color: palette.neutral, tone: 'neutral' },
      unknown: { color: palette.warning, tone: 'warning' },
    }
    const keys: Array<'passed' | 'failed' | 'skipped' | 'unknown'> = ['passed', 'failed', 'skipped', 'unknown']
    return keys.map((key) => {
      const value = Number(summary[key]) || 0
      const pct = summary.total > 0 ? (value / summary.total) * 100 : 0
      return {
        key,
        label: STATUS_META[key].label,
        value,
        pct,
        color: colorMap[key].color,
        tone: colorMap[key].tone,
      }
    })
  }, [palette, summary])

  if (!summary || !summary.total) {
    return <Text type="secondary">暂无数据</Text>
  }

  const segments: SegmentedRatioSegment[] = items
    .filter((item) => item.value > 0)
    .map((item) => ({
      key: item.key,
      label: item.label,
      value: item.value,
      color: item.color,
      tone: item.tone,
      title: `${item.label} ${item.value.toLocaleString()}（${item.pct.toFixed(1)}%）`,
    }))

  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      <SegmentedRatioBar
        segments={segments}
        height={20}
        minSlicePx={6}
        inlineLabelMinPct={12}
        activeKey={activeKey}
        onHover={setActiveKey}
        ariaLabel={`共 ${summary.total} 条，通过 ${summary.passed}，失败 ${summary.failed}，跳过 ${summary.skipped}，未知 ${summary.unknown}`}
      />
      <div className="up-status-legend" role="list" aria-label="用例执行状态图例">
        {items.map((item) => {
          const isDimmed = activeKey !== null && activeKey !== item.key
          return (
            <span
              key={item.key}
              role="listitem"
              className={`up-status-legend-pill${isDimmed ? ' is-dimmed' : ''}`}
              onMouseEnter={() => item.value > 0 && setActiveKey(item.key)}
              onMouseLeave={() => setActiveKey(null)}
            >
              <span className="up-status-bar-dot" style={{ background: item.color }} aria-hidden="true" />
              <span>{item.label}</span>
              <strong>{item.value.toLocaleString()}</strong>
            </span>
          )
        })}
        <Text type="secondary" className="up-tabular" style={{ fontSize: 12 }}>
          共 {summary.total.toLocaleString()}
        </Text>
      </div>
    </Space>
  )
}

export interface MigrationFunnelBarProps {
  /** Stage 1: 上游全量用例数（若不可用则退化为两段视图） */
  totalUpstream: number | null | undefined
  /** Stage 2: 已迁移/已纳管执行用例数 */
  migratedCount: number
  /** Stage 3: 已通过用例数 */
  passedCount: number
  /** 3 个阶段的名称 */
  stageLabels?: [string, string, string]
  /** 3 个互斥切片的图例标签：[已通过, 已迁移待通过, 尚未或不可迁移] */
  sliceLabels?: [string, string, string]
  /** 嵌入卡片内部时使用边框衬底样式 */
  embedded?: boolean
  ariaLabel?: string
}

/**
 * 紧凑嵌套 3 阶段迁移漏斗条：上游全量 → 已迁移/执行 → 通过。
 * 将全量拆分为互斥比例切片，通过 SegmentedRatioBar 与阶段读数联动呈现转化率。
 */
export function MigrationFunnelBar({
  totalUpstream,
  migratedCount,
  passedCount,
  stageLabels = ['上游全量', 'CI 已迁移', 'CI 通过'],
  sliceLabels = ['CI 已通过', '已迁移未通过', '尚未或不可迁移'],
  embedded = false,
  ariaLabel = '上游用例三阶段迁移漏斗',
}: MigrationFunnelBarProps) {
  const palette = useChartPalette()
  const [activeKey, setActiveKey] = useState<string | null>(null)

  const hasUpstream = typeof totalUpstream === 'number' && Number.isFinite(totalUpstream) && totalUpstream > 0
  const safeMigrated = Math.max(0, Number.isFinite(migratedCount) ? migratedCount : 0)
  const safePassed = Math.min(safeMigrated, Math.max(0, Number.isFinite(passedCount) ? passedCount : 0))
  const pendingInMigrated = Math.max(0, safeMigrated - safePassed)
  const denominator = hasUpstream ? Math.max(totalUpstream, safeMigrated) : safeMigrated
  const unmigrated = hasUpstream ? Math.max(0, denominator - safeMigrated) : 0

  const migrationRate = hasUpstream ? ((safeMigrated / totalUpstream) * 100).toFixed(1) : null
  const passRate = safeMigrated > 0 ? ((safePassed / safeMigrated) * 100).toFixed(1) : null
  const endToEndRate = hasUpstream ? ((safePassed / totalUpstream) * 100).toFixed(1) : null

  const slices = useMemo(() => {
    const base = [
      {
        key: 'passed',
        label: sliceLabels[0],
        value: safePassed,
        color: palette.success,
        tone: 'success',
      },
      {
        key: 'pending',
        label: sliceLabels[1],
        value: pendingInMigrated,
        color: palette.warning,
        tone: 'warning',
      },
    ]
    if (hasUpstream) {
      base.push({
        key: 'unmigrated',
        label: sliceLabels[2],
        value: unmigrated,
        color: palette.neutral,
        tone: 'neutral',
      })
    }
    return base
  }, [hasUpstream, palette.neutral, palette.success, palette.warning, pendingInMigrated, safePassed, sliceLabels, unmigrated])

  if (denominator <= 0) return null

  const segments: SegmentedRatioSegment[] = slices
    .filter((item) => item.value > 0)
    .map((item) => ({
      key: item.key,
      label: item.label,
      value: item.value,
      color: item.color,
      tone: item.tone,
      title: `${item.label} ${item.value.toLocaleString()}（${((item.value / denominator) * 100).toFixed(1)}%）`,
    }))

  return (
    <div
      className={embedded ? 'up-funnel-panel up-funnel-panel--embedded' : 'up-funnel-panel'}
      role="region"
      aria-label={ariaLabel}
    >
      <div className="up-funnel-stages">
        <span className="up-funnel-stage">
          <span className="up-funnel-stage-label">{stageLabels[0]}</span>
          <span className="up-funnel-stage-value">
            {hasUpstream ? totalUpstream.toLocaleString() : '—'}
          </span>
        </span>
        <span className="up-funnel-stage-arrow" aria-hidden="true">→</span>
        <span className="up-funnel-stage">
          <span className="up-funnel-stage-label">{stageLabels[1]}</span>
          <span className="up-funnel-stage-value">{safeMigrated.toLocaleString()}</span>
          {migrationRate !== null && (
            <span className="up-funnel-stage-rate">迁移率 {migrationRate}%</span>
          )}
        </span>
        <span className="up-funnel-stage-arrow" aria-hidden="true">→</span>
        <span className="up-funnel-stage up-funnel-stage--passed">
          <span className="up-funnel-stage-label">{stageLabels[2]}</span>
          <span className="up-funnel-stage-value">{safePassed.toLocaleString()}</span>
          {passRate !== null && (
            <span className="up-funnel-stage-rate">
              通过率 {passRate}%{endToEndRate !== null ? ` · 全量 ${endToEndRate}%` : ''}
            </span>
          )}
        </span>
      </div>

      <SegmentedRatioBar
        segments={segments}
        height={22}
        minSlicePx={6}
        inlineLabelMinPct={10}
        activeKey={activeKey}
        onHover={setActiveKey}
        ariaLabel={ariaLabel}
      />

      <div className="up-funnel-legend" role="list" aria-label="迁移漏斗切片图例">
        {slices.map((item) => {
          const pct = denominator > 0 ? ((item.value / denominator) * 100).toFixed(1) : '0.0'
          const isDimmed = activeKey !== null && activeKey !== item.key
          return (
            <span
              key={item.key}
              role="listitem"
              className={`up-status-legend-pill${isDimmed ? ' is-dimmed' : ''}`}
              onMouseEnter={() => item.value > 0 && setActiveKey(item.key)}
              onMouseLeave={() => setActiveKey(null)}
            >
              <span className="up-status-bar-dot" style={{ background: item.color }} aria-hidden="true" />
              <span>{item.label}</span>
              <strong>{item.value.toLocaleString()}</strong>
              <span style={{ color: 'var(--text-tertiary)' }}>({pct}%)</span>
            </span>
          )
        })}
      </div>
    </div>
  )
}

export function FailureReasonList({ reasons }: { reasons?: FailureReason[] }) {
  if (!reasons?.length) return null
  return (
    <Space size={6} wrap>
      <Text type="secondary" style={{ fontSize: 12 }}>
        未通过原因：
      </Text>
      {reasons.map((item) => (
        <Tag key={item.reason} color="warning" className="up-tabular" style={{ marginInlineEnd: 0 }}>
          {item.reason} · {item.count}
        </Tag>
      ))}
    </Space>
  )
}
