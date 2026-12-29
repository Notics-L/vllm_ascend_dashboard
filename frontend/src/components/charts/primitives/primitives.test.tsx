import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { EChartBox } from '../EChartBox'
import {
  BulletTrack,
  GeometricStatusGlyph,
  InlineSparkline,
  RangeWhisker,
  ScoreArcStrip,
  SegmentedRatioBar,
  type GeometricStatus,
} from './index'

function expectCleanSvgMarkup(html: string) {
  expect(html).not.toContain('NaN')
  expect(html).not.toContain('Infinity')
}

describe('ScoreArcStrip', () => {
  it('renders 220-degree score arc, badges, threshold ticks, and weighted breakdown rows', () => {
    const html = renderToStaticMarkup(
      <ScoreArcStrip
        score={86}
        size={132}
        subtitle="质量评分"
        grade="A"
        delta="+3.2"
        thresholds={[60, 80]}
        items={[
          { key: 'pass', label: '通过率', score: 92, weight: 30, target: 85, deltaLabel: '+1.5%', tone: 'success' },
          { key: 'flaky', label: '稳定性', score: 74, weight: 0.25, deltaLabel: '-0.8%' },
          { key: 'cov', label: '覆盖率', score: 52, weight: 20, tone: 'danger' },
        ]}
      />,
    )
    expectCleanSvgMarkup(html)
    expect(html).toContain('viz-score-arc--horizontal')
    expect(html).toContain('data-viz-tone="success"')
    expect(html).toContain('86')
    expect(html).toContain('质量评分')
    expect(html).toContain('viz-score-arc__grade">A</span>')
    expect(html).toContain('+3.2')
    expect(html).toContain('通过率')
    expect(html).toContain('30%')
    expect(html).toContain('25%')
    expect(html).toContain('viz-score-arc__tick')
    expect(html).toContain('viz-bullet__target')
  })

  it('handles null, zero, out-of-bounds scores, and vertical layout cleanly', () => {
    const emptyHtml = renderToStaticMarkup(
      <ScoreArcStrip score={null} layout="vertical" items={[]} />,
    )
    expectCleanSvgMarkup(emptyHtml)
    expect(emptyHtml).toContain('viz-score-arc--vertical')
    expect(emptyHtml).toContain('data-viz-tone="neutral"')
    expect(emptyHtml).toContain('—')
    expect(emptyHtml).not.toContain('viz-score-arc__progress')

    const zeroHtml = renderToStaticMarkup(<ScoreArcStrip score={0} max={100} />)
    expectCleanSvgMarkup(zeroHtml)
    expect(zeroHtml).toContain('data-viz-tone="danger"')
    expect(zeroHtml).not.toContain('viz-score-arc__progress')

    const skewedHtml = renderToStaticMarkup(<ScoreArcStrip score={142} max={100} />)
    expectCleanSvgMarkup(skewedHtml)
    expect(skewedHtml).toContain('data-viz-tone="success"')
    expect(skewedHtml).toContain('aria-valuenow="100"')
  })
})

describe('BulletTrack', () => {
  it('renders normal target tick and reference ticks', () => {
    const html = renderToStaticMarkup(
      <BulletTrack
        value={49}
        max={100}
        target={60}
        ticks={[60, 80]}
        tone="auto"
        label="合并率"
      />,
    )
    expectCleanSvgMarkup(html)
    expect(html).toContain('data-viz-tone="warning"')
    expect(html).toContain('合并率')
    expect(html).toContain('width:49%')
    expect(html).toContain('left:60%')
    expect(html).toContain('viz-bullet__target')
    expect(html).not.toContain('viz-bullet__overhang')
  })

  it('renders >100% hatched Ascend-red queue overhang cap for explicit and implicit overflow', () => {
    const explicitHtml = renderToStaticMarkup(
      <BulletTrack
        value={48}
        max={64}
        overhang={14}
        overhangLabel="+14q"
        tone="auto"
        ariaLabel="NPU 池占用"
      />,
    )
    expectCleanSvgMarkup(explicitHtml)
    expect(explicitHtml).toContain('viz-bullet__shell--overhang')
    expect(explicitHtml).toContain('viz-bullet__cap-divider')
    expect(explicitHtml).toContain('viz-bullet__overhang')
    expect(explicitHtml).toContain('+14q')
    expect(explicitHtml).toContain('data-viz-tone="danger"')

    const implicitHtml = renderToStaticMarkup(
      <BulletTrack value={128} max={100} overhangLabel="+28%" />,
    )
    expectCleanSvgMarkup(implicitHtml)
    expect(implicitHtml).toContain('viz-bullet__overhang')
    expect(implicitHtml).toContain('width:100%')
    expect(implicitHtml).toContain('+28%')
  })

  it('handles zero and degenerate max inputs safely', () => {
    const html = renderToStaticMarkup(<BulletTrack value={0} max={0} />)
    expectCleanSvgMarkup(html)
    expect(html).toContain('aria-valuenow="0"')
    expect(html).not.toContain('viz-bullet__fill')
  })
})

describe('RangeWhisker', () => {
  it('renders shared-domain min/mid/max whisker with formatted labels', () => {
    const html = renderToStaticMarkup(
      <RangeWhisker
        min={12}
        mid={28}
        max={64}
        domainMin={0}
        domainMax={100}
        format={(v) => `${v}m`}
        tone="warning"
        width={140}
      />,
    )
    expectCleanSvgMarkup(html)
    expect(html).toContain('data-viz-tone="warning"')
    expect(html).toContain('12m')
    expect(html).toContain('28m')
    expect(html).toContain('64m')
    expect(html).toContain('viz-whisker__span')
    expect(html).toContain('viz-whisker__mid')
  })

  it('sanitizes zero, equal, and reversed inputs without NaN and hides labels when disabled', () => {
    const zeroHtml = renderToStaticMarkup(
      <RangeWhisker min={0} mid={0} max={0} showLabels={false} />,
    )
    expectCleanSvgMarkup(zeroHtml)
    expect(zeroHtml).not.toContain('viz-whisker__labels')
    expect(zeroHtml).toContain('viz-whisker__mid')

    const skewedHtml = renderToStaticMarkup(
      <RangeWhisker min={90} mid={140} max={10} />,
    )
    expectCleanSvgMarkup(skewedHtml)
    expect(skewedHtml).toContain('最小 10 · 中位/均值 90 · 最大 90')
  })
})

describe('GeometricStatusGlyph', () => {
  const allStatuses: GeometricStatus[] = [
    'verified',
    'supported',
    'partial',
    'experimental',
    'unsupported',
    'conflict',
    'untested',
    'empty',
  ]

  it('renders crisp dual-encoded SVG marks for all 8 statuses with zero OS emojis', () => {
    for (const status of allStatuses) {
      const html = renderToStaticMarkup(<GeometricStatusGlyph status={status} size={14} />)
      expectCleanSvgMarkup(html)
      expect(html).toContain(`data-status="${status}"`)
      expect(html).toContain('width="14"')
      expect(html).not.toMatch(/(?:✅|✓|⚠️|❌|🟡|🔴|⬜)/u)
    }
  })

  it('renders the 4px amber corner dog-ear when hasNote is true', () => {
    const withNote = renderToStaticMarkup(
      <GeometricStatusGlyph status="partial" hasNote label="部分支持" />,
    )
    expect(withNote).toContain('viz-status-glyph__dogear')
    expect(withNote).toContain('data-has-note="true"')
    expect(withNote).toContain('部分支持（含说明）')

    const withoutNote = renderToStaticMarkup(<GeometricStatusGlyph status="verified" />)
    expect(withoutNote).not.toContain('viz-status-glyph__dogear')
  })
})

describe('SegmentedRatioBar', () => {
  it('strictly renders only value > 0 segments and gates inline % labels on skewed data', () => {
    const onSelect = vi.fn()
    const html = renderToStaticMarkup(
      <SegmentedRatioBar
        segments={[
          { key: 'ci_passed', label: 'CI 通过', value: 899, color: '#0e9f64', tone: 'success' },
          { key: 'ci_failed', label: 'CI 失败', value: 453, color: '#e02e3d', tone: 'danger' },
          { key: 'merging', label: '合并中', value: 84, color: '#1668dc', tone: 'brand' },
          { key: 'submitted', label: '已提交', value: 1, color: '#64748b', tone: 'neutral' },
          { key: 'reviewing', label: '评审中', value: 0, color: '#1496e6', tone: 'info' },
          { key: 'invalid', label: '异常', value: -3, color: '#d97b00', tone: 'warning' },
        ]}
        activeKey="ci_passed"
        onSelect={onSelect}
        ariaLabel="活跃 PR 分布"
      />,
    )
    expectCleanSvgMarkup(html)
    expect(html).toContain('data-segment-key="ci_passed"')
    expect(html).toContain('data-segment-key="ci_failed"')
    expect(html).toContain('data-segment-key="merging"')
    expect(html).toContain('data-segment-key="submitted"')
    expect(html).not.toContain('data-segment-key="reviewing"')
    expect(html).not.toContain('data-segment-key="invalid"')
    expect(html).toContain('is-active')
    expect(html).toContain('is-dimmed')
    expect(html).toContain('<button')
    expect(html).toContain('<span class="viz-ratio-bar__pct">63%</span>')
    expect(html).toContain('<span class="viz-ratio-bar__pct">32%</span>')
    expect(html.match(/viz-ratio-bar__pct/g)).toHaveLength(2)
  })

  it('renders an empty track when all segments are zero or empty', () => {
    const html = renderToStaticMarkup(
      <SegmentedRatioBar
        segments={[
          { key: 'a', label: 'A', value: 0, color: '#1668dc' },
          { key: 'b', label: 'B', value: Number.NaN, color: '#0e9f64' },
        ]}
      />,
    )
    expectCleanSvgMarkup(html)
    expect(html).toContain('viz-ratio-bar--empty')
    expect(html).not.toContain('viz-ratio-bar__segment')
  })
})

describe('InlineSparkline', () => {
  it('renders primary line, filled gradient, end dot, and dashed compare series', () => {
    const html = renderToStaticMarkup(
      <InlineSparkline
        values={[12, 18, 15, 29, 44]}
        compareValues={[20, 22, 25, 24, 30]}
        tone="danger"
        ariaLabel="积压趋势"
      />,
    )
    expectCleanSvgMarkup(html)
    expect(html).toContain('data-viz-tone="danger"')
    expect(html).toContain('role="img"')
    expect(html).toContain('aria-label="积压趋势"')
    expect(html).toContain('viz-sparkline__line')
    expect(html).toContain('viz-sparkline__compare')
    expect(html).toContain('viz-sparkline__dot')
    expect(html).toContain('linearGradient')
  })

  it('handles empty, single-point, flat, and heavily skewed series without NaN', () => {
    const emptyHtml = renderToStaticMarkup(<InlineSparkline values={[]} />)
    expectCleanSvgMarkup(emptyHtml)
    expect(emptyHtml).toContain('viz-sparkline__baseline')
    expect(emptyHtml).not.toContain('viz-sparkline__line')

    const singleHtml = renderToStaticMarkup(<InlineSparkline values={[42]} />)
    expectCleanSvgMarkup(singleHtml)
    expect(singleHtml).toContain('viz-sparkline__dot')
    expect(singleHtml).not.toContain('viz-sparkline__line')

    const flatHtml = renderToStaticMarkup(<InlineSparkline values={[10, 10, 10]} filled={false} showEndDot={false} />)
    expectCleanSvgMarkup(flatHtml)
    expect(flatHtml).toContain('viz-sparkline__line')
    expect(flatHtml).not.toContain('linearGradient')
    expect(flatHtml).not.toContain('viz-sparkline__dot')

    const spikeHtml = renderToStaticMarkup(<InlineSparkline values={[0, 1, 0, 999, 2]} />)
    expectCleanSvgMarkup(spikeHtml)
    expect(spikeHtml).toContain('viz-sparkline__line')
  })
})

describe('EChartBox SSR smoke check', () => {
  it('renders a sized host container cleanly during static markup rendering', () => {
    const html = renderToStaticMarkup(
      <EChartBox option={{ series: [] }} height={240} ariaLabel="趋势图" />,
    )
    expect(html).toContain('height:240px')
    expect(html).toContain('role="img"')
    expect(html).toContain('aria-label="趋势图"')
  })
})
