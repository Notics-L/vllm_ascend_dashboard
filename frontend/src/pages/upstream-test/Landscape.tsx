import { useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Empty,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd'
import { ArrowLeftOutlined, ExperimentOutlined, ReloadOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { usePermissions } from '../../hooks/usePermissions'
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts'

import {
  getUpstreamLandscape,
  type LocalCaseAreaRow,
  type LocalCaseFileRow,
  type LocalCaseSummary,
  type UpstreamLandscapeArea,
  type UpstreamSubArea,
} from '../../services/upstreamTest'
import {
  rechartsAxisProps,
  rechartsGridProps,
  rechartsTooltipProps,
  useChartTheme,
} from '../../components/charts/chartTheme'
import { EChartBox, type EChartsOption } from '../../components/charts/EChartBox'
import { useChartPalette } from '../../utils/chartPalette'
import { LoadingState, RefreshProgress } from '../../components/LoadingFeedback'
import { MigrationFunnelBar } from './shared'
import './upstream-test.css'

const { Text, Title } = Typography

function formatBytes(bytes?: number | null): string {
  if (bytes == null) return '-'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function pickTileInk(color: string): string {
  const trimmed = color.trim()
  let rgb: [number, number, number] | null = null
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1)
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.slice(0, 6)
    const parsed = Number.parseInt(full, 16)
    if (!Number.isNaN(parsed)) {
      rgb = [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255]
    }
  } else {
    const match = trimmed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
    if (match) {
      rgb = [Number(match[1]), Number(match[2]), Number(match[3])]
    }
  }
  if (!rgb) return '#ffffff'
  const [r, g, b] = rgb.map((ch) => {
    const s = ch / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return luminance > 0.34 ? '#0f172a' : '#ffffff'
}

/**
 * 重点目录（v1 / models）的二级子目录拆解：图表 + 明细。
 *
 * 只统计「这个目录里的用例构成」，不涉及执行情况。
 */
function SubAreaPanel({ rows }: { rows: UpstreamSubArea[] }) {
  const ct = useChartTheme()
  const axisProps = rechartsAxisProps(ct)
  const chartData = useMemo(
    () => rows.slice(0, 12).map((row) => ({ name: row.name, files: row.files })),
    [rows],
  )
  const totals = useMemo(() => {
    const files = rows.reduce((sum, row) => sum + row.files, 0)
    const bytes = rows.reduce((sum, row) => sum + row.bytes, 0)
    return { files, bytes, avg: files ? Math.round(bytes / files) : 0 }
  }, [rows])

  const columns: TableColumnsType<UpstreamSubArea> = [
    {
      title: '子目录',
      dataIndex: 'name',
      width: 220,
      render: (name: string) => <Text style={{ fontSize: 12 }}>{name}</Text>,
    },
    {
      title: '用例数',
      dataIndex: 'files',
      width: 90,
      align: 'right',
      sorter: (a, b) => a.files - b.files,
      render: (value: number) => <span className="up-tabular">{value}</span>,
    },
    {
      title: '平均体积',
      dataIndex: 'avg_bytes',
      width: 110,
      align: 'right',
      render: (value: number) => <Text className="up-tabular" style={{ fontSize: 12 }}>{formatBytes(value)}</Text>,
    },
    {
      title: '总体积',
      dataIndex: 'bytes',
      width: 110,
      align: 'right',
      sorter: (a, b) => a.bytes - b.bytes,
      render: (value: number) => <Text className="up-tabular" style={{ fontSize: 12 }}>{formatBytes(value)}</Text>,
    },
  ]

  return (
    <div className="ws-stack">
      <div className="ws-command-bar ws-command-bar--subtle" role="region" aria-label="子目录汇总">
        <div className="ws-command-bar__start">
          <Text type="secondary" style={{ fontSize: 12 }}>
            用例 <Text strong className="up-tabular">{totals.files}</Text>
          </Text>
          <span className="ws-command-bar__divider" role="separator" aria-orientation="vertical" aria-hidden="true" />
          <Text type="secondary" style={{ fontSize: 12 }}>
            子目录 <Text strong className="up-tabular">{rows.length}</Text>
          </Text>
          <span className="ws-command-bar__divider" role="separator" aria-orientation="vertical" aria-hidden="true" />
          <Text type="secondary" style={{ fontSize: 12 }}>
            平均体积 <Text strong className="up-tabular">{formatBytes(totals.avg)}</Text>
          </Text>
          <span className="ws-command-bar__divider" role="separator" aria-orientation="vertical" aria-hidden="true" />
          <Text type="secondary" style={{ fontSize: 12 }}>
            总体积 <Text strong className="up-tabular">{formatBytes(totals.bytes)}</Text>
          </Text>
        </div>
      </div>
      <div className="ws-bento-7-5 ws-bento-align-start">
        <div className="ws-chart-stage">
          {chartData.length ? (
            <ResponsiveContainer width="100%" height={Math.max(240, chartData.length * 26)}>
              <BarChart data={chartData} layout="vertical" margin={{ left: 8, right: 16 }}>
                <CartesianGrid {...rechartsGridProps(ct)} horizontal={false} vertical />
                <XAxis
                  type="number"
                  {...axisProps}
                  tick={{ ...axisProps.tick, fontSize: 12 }}
                  allowDecimals={false}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={150}
                  {...axisProps}
                  tick={{ ...axisProps.tick, fontSize: 12 }}
                />
                <ChartTooltip {...rechartsTooltipProps(ct)} />
                <Bar dataKey="files" name="用例数" fill={ct.series[1] || ct.primary} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" className="up-empty-compact" />
          )}
        </div>
        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="子目录用例明细表">
          <Table
            size="small"
            rowKey="name"
            dataSource={rows}
            columns={columns}
            pagination={false}
            scroll={rows.length > 0 ? { x: 530 } : undefined}
          />
        </div>
      </div>
    </div>
  )
}

/**
 * 上游用例测试情况：汇总 local/ 目录全部 CSV 的执行结果。
 *
 * 口径由后端给出：同一用例只出现在一个文件里；「是否已删除=是」的行
 * 已在统计与展示前排除。
 */
function LocalTestsCard({
  summary,
  issues,
  upstreamFiles,
}: {
  summary: LocalCaseSummary
  issues?: Record<string, number>
  upstreamFiles?: number
}) {
  const palette = useChartPalette()
  const totals = summary.totals
  const notPassed = totals.failed + totals.skipped + totals.unknown
  const passRate = totals.total ? `${((totals.passed / totals.total) * 100).toFixed(1)}%` : '-'
  const sortedReasons = useMemo(
    () =>
      [...(summary.failure_reasons ?? [])].sort((a, b) => {
        if (a.reason === '其他' && b.reason !== '其他') return 1
        if (b.reason === '其他' && a.reason !== '其他') return -1
        return b.count - a.count
      }),
    [summary.failure_reasons],
  )
  const totalReasonCount = useMemo(
    () => sortedReasons.reduce((sum, item) => sum + item.count, 0) || 1,
    [sortedReasons],
  )

  const failureReasonsOption = useMemo<EChartsOption>(() => {
    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        extraCssText: `border-radius: 10px; box-shadow: ${palette.isDark ? '0 10px 28px rgba(0,0,0,0.45)' : '0 10px 28px rgba(18,35,63,0.12)'};`,
        formatter: (raw: unknown) => {
          const list = Array.isArray(raw) ? raw : [raw]
          const first = list[0] as { dataIndex?: number } | undefined
          const item = first?.dataIndex !== undefined ? sortedReasons[first.dataIndex] : undefined
          if (!item) return ''
          const pct = ((item.count / totalReasonCount) * 100).toFixed(1)
          return [
            `<div style="font-weight:600;margin-bottom:4px;color:${palette.text}">${escapeHtml(item.reason)}</div>`,
            `<div style="font-variant-numeric:tabular-nums;color:${palette.textSecondary}">未通过用例：<strong style="color:${palette.text}">${item.count.toLocaleString()}</strong> 条（占 ${pct}%）</div>`,
          ].join('')
        },
      },
      grid: {
        top: 8,
        left: 8,
        right: 92,
        bottom: 18,
        containLabel: true,
      },
      xAxis: {
        type: 'value',
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
        axisLabel: { color: palette.textTertiary, fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: sortedReasons.map((item) => item.reason),
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: {
          color: palette.textSecondary,
          fontSize: 12,
          width: 132,
          overflow: 'truncate',
        },
      },
      series: [
        {
          name: '未通过用例数',
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { borderRadius: [0, 3, 3, 0] },
          label: {
            show: true,
            position: 'right',
            distance: 6,
            color: palette.textSecondary,
            fontSize: 11,
            formatter: (raw: unknown) => {
              const idx = (raw as { dataIndex?: number }).dataIndex
              const item = idx !== undefined ? sortedReasons[idx] : undefined
              if (!item) return ''
              const pct = ((item.count / totalReasonCount) * 100).toFixed(1)
              return `${item.count.toLocaleString()} (${pct}%)`
            },
          },
          data: sortedReasons.map((item) => ({
            value: item.count,
            itemStyle: {
              color: item.reason === '其他' ? palette.neutral : palette.danger,
            },
          })),
        },
      ],
    }
  }, [palette, sortedReasons, totalReasonCount])

  const failureReasonsHeight = Math.max(220, Math.min(380, sortedReasons.length * 34 + 40))

  const issueOpen = issues?.open ?? 0
  const issueResolved = issues?.resolved ?? 0
  const issueOther = issues?.other ?? 0
  const issueTotal = issueOpen + issueResolved + issueOther

  const fileColumns: TableColumnsType<LocalCaseFileRow> = [
    {
      title: '文件 / 版本',
      dataIndex: 'version',
      width: 160,
      render: (version: string, record) => (
        <Space direction="vertical" size={0}>
          <Text strong style={{ fontSize: 12 }}>
            {version}
          </Text>
          <Text type="secondary" style={{ fontSize: 11 }}>
            local/{record.file}
          </Text>
        </Space>
      ),
    },
    { title: '用例数', dataIndex: 'total', width: 80, align: 'right' },
    {
      title: '通过',
      dataIndex: 'passed',
      width: 70,
      align: 'right',
      render: (value: number) => <Text className="up-tone-success up-tabular" style={{ fontSize: 12 }}>{value}</Text>,
    },
    { title: '失败', dataIndex: 'failed', width: 70, align: 'right' },
    { title: '跳过', dataIndex: 'skipped', width: 70, align: 'right' },
    { title: '未知', dataIndex: 'unknown', width: 70, align: 'right' },
    {
      title: '已删除（排除）',
      dataIndex: 'removed_excluded',
      width: 110,
      align: 'right',
      render: (value: number) => <Text type="secondary" className="up-tabular" style={{ fontSize: 12 }}>{value}</Text>,
    },
  ]

  const areaColumns: TableColumnsType<LocalCaseAreaRow> = [
    {
      title: '目录',
      dataIndex: 'area',
      width: 200,
      render: (area: string) => <Text style={{ fontSize: 12 }}>tests/{area}</Text>,
    },
    { title: '用例数', dataIndex: 'total', width: 80, align: 'right', sorter: (a, b) => a.total - b.total },
    {
      title: '通过',
      dataIndex: 'passed',
      width: 70,
      align: 'right',
      render: (value: number) => <Text className="up-tone-success up-tabular" style={{ fontSize: 12 }}>{value}</Text>,
    },
    { title: '失败', dataIndex: 'failed', width: 70, align: 'right' },
    { title: '跳过', dataIndex: 'skipped', width: 70, align: 'right' },
    { title: '未知', dataIndex: 'unknown', width: 70, align: 'right' },
  ]

  return (
    <section className="ws-section-card">
      <div className="ws-section-header">
        <div className="ws-section-header__copy">
          <div className="ws-section-title">上游用例测试情况（local 全部 CSV）</div>
        </div>
      </div>
      <div className="ws-section-body">
        <div className="ws-stack">
          <div className="ws-kpi-band ws-kpi-band--cols-4" aria-label="本地 CSV 测试执行统计">
            <Statistic title="执行用例总数" value={totals.total} />
            <Statistic title="通过" value={totals.passed} valueStyle={{ color: 'var(--up-success)' }} />
            <Statistic title="未通过（失败/跳过/未知）" value={notPassed} valueStyle={{ color: notPassed > 0 ? 'var(--up-danger)' : undefined }} />
            <Statistic title="通过率" value={passRate} />
          </div>
          <MigrationFunnelBar
            totalUpstream={upstreamFiles}
            migratedCount={totals.total}
            passedCount={totals.passed}
            stageLabels={['上游全量', '本地已测', '测试通过']}
            sliceLabels={['测试通过', '已测未通过', '未纳入本地测试']}
            embedded
            ariaLabel="上游全量到本地测试通过的三阶段漏斗"
          />
          <div className="ws-bento-2col">
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              <Text strong style={{ fontSize: 13 }}>
                未通过原因分类（按数量降序）
              </Text>
              {sortedReasons.length ? (
                <div className="ws-chart-stage">
                  <EChartBox
                    option={failureReasonsOption}
                    height={failureReasonsHeight}
                    ariaLabel="未通过原因分类水平排行图"
                  />
                </div>
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无未通过用例" className="up-empty-compact" />
              )}
            </Space>
            <Space direction="vertical" size={12} style={{ width: '100%' }}>
              <Text strong style={{ fontSize: 13 }}>
                相关 issue
              </Text>
              <div className="ws-kpi-band ws-kpi-band--cols-4" aria-label="相关 issue 统计">
                <Statistic title="未关闭" value={issueOpen} valueStyle={{ color: 'var(--up-danger)' }} />
                <Statistic title="已修复" value={issueResolved} valueStyle={{ color: 'var(--up-success)' }} />
                <Statistic title="其他" value={issueOther} valueStyle={{ color: 'var(--text-tertiary)' }} />
                <Statistic title="合计" value={issueTotal} />
              </div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                汇总 local/ 目录下全部 CSV；「是否已删除=是」的 {summary.removed_excluded} 条已排除，不纳入统计与展示。
              </Text>
            </Space>
          </div>
          <Tabs
            size="small"
            items={[
              {
                key: 'files',
                label: '按版本',
                children: (
                  <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="按版本统计测试结果">
                    <Table
                      size="small"
                      rowKey="file"
                      dataSource={summary.files}
                      columns={fileColumns}
                      pagination={false}
                      scroll={summary.files.length > 0 ? { x: 720 } : undefined}
                    />
                  </div>
                ),
              },
              {
                key: 'areas',
                label: `按目录（${summary.areas.length}）`,
                children: (
                  <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="按目录统计测试结果">
                    <Table
                      size="small"
                      rowKey="area"
                      dataSource={summary.areas}
                      columns={areaColumns}
                      pagination={{ defaultPageSize: 10, pageSizeOptions: [10, 20, 50], showSizeChanger: true, showTotal: (total) => `共 ${total} 个目录` }}
                      scroll={summary.areas.length > 0 ? { x: 620 } : undefined}
                    />
                  </div>
                ),
              },
            ]}
          />
        </div>
      </div>
    </section>
  )
}

/**
 * 上游用例全景：把当前分析版本 tag 下的全部 test_*.py 按目录聚合成
 * 目录分布与体积画像。
 *
 * 只呈现版本内静态结构（用例数、目录、体积），不放「本周已执行」这类
 * 每天变化的数据——那些在首页总览和「本周 CI 执行情况」里。
 * 数据按版本缓存：版本切换后计算一次，之后同步/刷新都复用同一份结果。
 */
export default function UpstreamLandscape() {
  const canReview = usePermissions()('upstream.review')
  const navigate = useNavigate()
  const ct = useChartTheme()
  const palette = useChartPalette()
  const axisProps = rechartsAxisProps(ct)
  const [selectedArea, setSelectedArea] = useState<string | null>(null)

  const landscapeQuery = useQuery({
    queryKey: ['upstream-test', 'landscape'],
    queryFn: getUpstreamLandscape,
  })

  const landscape = landscapeQuery.data
  const areas = useMemo(() => landscape?.areas ?? [], [landscape])
  const totals = landscape?.totals

  const localAreaMap = useMemo(() => {
    const map = new Map<string, LocalCaseAreaRow>()
    for (const row of landscape?.local_tests?.areas ?? []) {
      map.set(row.area, row)
    }
    return map
  }, [landscape?.local_tests?.areas])

  const unexecutedTileColor = palette.isDark ? '#3a4f6d' : '#64748b'

  // 目录分布 Treemap：面积映射上游用例数，颜色映射本地执行通过率语义档位
  const directoryTreemapOption = useMemo<EChartsOption>(() => {
    const totalFiles = areas.reduce((sum, item) => sum + item.files, 0) || 1
    const topAreas = areas.slice(0, 18)
    const restAreas = areas.slice(18)

    interface TreemapTileNode {
      name: string
      areaKey?: string
      value: number
      bytes: number
      local?: LocalCaseAreaRow
      passRate: number | null
      itemStyle: {
        color: string
        borderColor?: string
        borderWidth?: number
      }
      label: { color: string }
    }

    const resolveTileColor = (local?: LocalCaseAreaRow): { color: string; passRate: number | null } => {
      if (!local || local.total <= 0) {
        return { color: unexecutedTileColor, passRate: null }
      }
      const rate = (local.passed / local.total) * 100
      if (rate >= 80) return { color: palette.success, passRate: rate }
      if (rate >= 50) return { color: palette.warning, passRate: rate }
      return { color: palette.danger, passRate: rate }
    }

    const nodes: TreemapTileNode[] = topAreas.map((item) => {
      const local = localAreaMap.get(item.area)
      const { color, passRate } = resolveTileColor(local)
      const isSelected = selectedArea === item.area
      return {
        name: item.label,
        areaKey: item.area,
        value: item.files,
        bytes: item.bytes,
        local,
        passRate,
        itemStyle: {
          color,
          borderColor: isSelected ? palette.text : palette.surface,
          borderWidth: isSelected ? 3 : 2,
        },
        label: { color: pickTileInk(color) },
      }
    })

    if (restAreas.length > 0) {
      const restFiles = restAreas.reduce((sum, item) => sum + item.files, 0)
      const restBytes = restAreas.reduce((sum, item) => sum + item.bytes, 0)
      const restLocal = restAreas.reduce<LocalCaseAreaRow>(
        (acc, item) => {
          const hit = localAreaMap.get(item.area)
          if (!hit) return acc
          return {
            area: 'other',
            total: acc.total + hit.total,
            passed: acc.passed + hit.passed,
            failed: acc.failed + hit.failed,
            skipped: acc.skipped + hit.skipped,
            unknown: acc.unknown + hit.unknown,
          }
        },
        { area: 'other', total: 0, passed: 0, failed: 0, skipped: 0, unknown: 0 },
      )
      const { color, passRate } = resolveTileColor(restLocal.total > 0 ? restLocal : undefined)
      nodes.push({
        name: `其他 (${restAreas.length})`,
        value: restFiles,
        bytes: restBytes,
        local: restLocal.total > 0 ? restLocal : undefined,
        passRate,
        itemStyle: { color, borderColor: palette.surface, borderWidth: 2 },
        label: { color: pickTileInk(color) },
      })
    }

    return {
      animation: false,
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        extraCssText: `border-radius: 10px; box-shadow: ${palette.isDark ? '0 10px 28px rgba(0,0,0,0.45)' : '0 10px 28px rgba(18,35,63,0.12)'};`,
        formatter: (raw: unknown) => {
          const params = raw as { name?: string; value?: number; data?: TreemapTileNode }
          const node = params.data
          if (!node) return ''
          const share = ((node.value / totalFiles) * 100).toFixed(1)
          const pathLine = node.areaKey
            ? `<div style="color:${palette.textTertiary};font-size:11px;margin-bottom:4px">tests/${escapeHtml(node.areaKey)}</div>`
            : ''
          const statusLine = node.local && node.local.total > 0 && node.passRate !== null
            ? `<div style="margin-top:4px;font-variant-numeric:tabular-nums;color:${palette.textSecondary}">本地执行：通过 <strong>${node.local.passed}</strong> / 失败 ${node.local.failed} / 跳过 ${node.local.skipped}（通过率 <strong>${node.passRate.toFixed(1)}%</strong>）</div>`
            : `<div style="margin-top:4px;color:${palette.textTertiary}">暂无本地 CSV 执行记录</div>`
          const clickHint = node.areaKey
            ? `<div style="margin-top:4px;color:${palette.textTertiary};font-size:11px">${selectedArea === node.areaKey ? '再次点击取消目录筛选' : '点击筛选下方目录明细'}</div>`
            : ''
          return [
            `<div style="font-weight:600;color:${palette.text}">${escapeHtml(node.name)}</div>`,
            pathLine,
            `<div style="font-variant-numeric:tabular-nums;color:${palette.textSecondary}">上游用例：<strong style="color:${palette.text}">${node.value.toLocaleString()}</strong> 个（${share}%）· ${formatBytes(node.bytes)}</div>`,
            statusLine,
            clickHint,
          ].join('')
        },
      },
      series: [
        {
          type: 'treemap',
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          leafDepth: 1,
          squareRatio: 0.618,
          itemStyle: {
            borderColor: palette.surface,
            borderWidth: 2,
            gapWidth: 2,
            borderRadius: 4,
          },
          label: {
            show: true,
            position: 'insideTopLeft',
            padding: [6, 8],
            overflow: 'truncate',
            fontSize: 12,
            lineHeight: 16,
            fontWeight: 500,
            formatter: (raw: unknown) => {
              const params = raw as { name?: string; value?: number; data?: TreemapTileNode }
              const val = Number(params.value ?? 0)
              const rate = params.data?.passRate
              const sub = rate !== null && rate !== undefined
                ? `${val} · ${rate.toFixed(0)}%`
                : `${val} 用例`
              return `${params.name ?? ''}\n${sub}`
            },
          },
          data: nodes,
        },
      ],
    }
  }, [areas, localAreaMap, palette, selectedArea, unexecutedTileColor])

  const directoryTreemapEvents = useMemo(
    () => ({
      click: (raw: unknown) => {
        const areaKey = (raw as { data?: { areaKey?: string } })?.data?.areaKey
        if (!areaKey) return
        setSelectedArea((prev) => (prev === areaKey ? null : areaKey))
      },
    }),
    [],
  )

  const filteredAreas = useMemo(
    () => (selectedArea ? areas.filter((item) => item.area === selectedArea) : areas),
    [areas, selectedArea],
  )

  // 各目录用例数：前 12 个目录的横向条形
  const areaBarData = useMemo(
    () => areas.slice(0, 12).map((item) => ({ name: item.label, files: item.files })),
    [areas],
  )

  // 重点目录拆解：v1 / models 各自按二级子目录展开
  const subAreaTabs = useMemo(() => {
    const subAreas = landscape?.sub_areas ?? {}
    return [
      ['v1', 'V1 架构'],
      ['models', '模型'],
    ]
      .filter(([key]) => (subAreas[key]?.length ?? 0) > 0)
      .map(([key, label]) => {
        const rows = subAreas[key] ?? []
        const files = rows.reduce((sum, row) => sum + row.files, 0)
        return {
          key,
          label: `${label}（${files} 用例）`,
          children: <SubAreaPanel rows={rows} />,
        }
      })
  }, [landscape])

  const columns: TableColumnsType<UpstreamLandscapeArea> = [
    {
      title: '目录',
      dataIndex: 'label',
      width: 200,
      render: (label: string, record) => (
        <Space direction="vertical" size={0}>
          <Text strong style={{ fontSize: 13 }}>
            {label}
          </Text>
          <Text type="secondary" style={{ fontSize: 11 }}>
            tests/{record.area}
          </Text>
        </Space>
      ),
    },
    {
      title: '用例数',
      dataIndex: 'files',
      width: 90,
      align: 'right',
      sorter: (a, b) => a.files - b.files,
      render: (value: number) => <span className="up-tabular">{value.toLocaleString()}</span>,
    },
    {
      title: '平均体积',
      dataIndex: 'avg_bytes',
      width: 100,
      align: 'right',
      render: (value: number) => <Text className="up-tabular" style={{ fontSize: 12 }}>{formatBytes(value)}</Text>,
    },
    {
      title: '总体积',
      dataIndex: 'bytes',
      width: 100,
      align: 'right',
      sorter: (a, b) => a.bytes - b.bytes,
      render: (value: number) => <Text className="up-tabular" style={{ fontSize: 12 }}>{formatBytes(value)}</Text>,
    },
  ]

  if (landscapeQuery.isLoading) {
    return (
      <div className="up-page ws-container-scope ws-stack">
        <section className="ws-section-card">
          <LoadingState label="正在加载上游用例全景..." />
        </section>
      </div>
    )
  }

  if (!landscape?.available) {
    const failureText = landscapeQuery.isError
      ? `接口请求失败：${
          landscapeQuery.error instanceof Error ? landscapeQuery.error.message : '请查看后端日志'
        }`
      : '暂时无法生成上游用例全景'
    return (
      <div className="up-page ws-container-scope ws-stack">
        <section className="ws-section-card">
          <div className="ws-section-body">
            <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate('/upstream-test')}>
              返回
            </Button>
            <div className="up-center-state">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={landscape?.reason || landscape?.message || failureText}
              >
                <Button
                  icon={<ReloadOutlined />}
                  loading={landscapeQuery.isFetching}
                  onClick={() => landscapeQuery.refetch()}
                >
                  重试
                </Button>
              </Empty>
            </div>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="up-page ws-container-scope ws-stack">
      <section
        className="ws-section-card"
        style={{ position: 'relative' }}
        aria-busy={landscapeQuery.isFetching}
      >
        {landscapeQuery.isFetching && <RefreshProgress label="正在刷新上游用例全景" />}
        <div className="ws-section-header">
          <div className="up-header-title-line">
            <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={() => navigate('/upstream-test')}>
              返回
            </Button>
            <Title level={5} style={{ margin: 0 }}>
              上游用例全景
            </Title>
            {landscape.version && <Tag color="processing" style={{ margin: 0 }}>{landscape.version}</Tag>}
            {landscape.commit_sha && (
              <Tooltip title={`统计 commit：${landscape.commit_sha}`}>
                <Tag style={{ margin: 0 }}>{landscape.commit_sha.slice(0, 8)}</Tag>
              </Tooltip>
            )}
            {landscape.generated_at && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                生成于 {dayjs(landscape.generated_at).format('YYYY-MM-DD HH:mm')}
                {landscape.cached ? '（缓存）' : '（刚更新）'}
              </Text>
            )}
          </div>
          <div className="ws-section-actions">
            <Button
              icon={<ReloadOutlined />}
              size="small"
              loading={landscapeQuery.isFetching}
              onClick={() => landscapeQuery.refetch()}
            >
              刷新
            </Button>
            {canReview && (
              <Button
                type="primary"
                size="small"
                icon={<ExperimentOutlined />}
                onClick={() => navigate('/upstream-test/feature-review')}
              >
                特性覆盖视察
              </Button>
            )}
          </div>
        </div>
        {landscape.truncated && (
          <div className="ws-section-body">
            <Alert
              type="warning"
              showIcon
              message="仓库文件树被 API 截断，全景数据不完整"
              description="文件数超过 GitHub 单次返回上限，目录分布与体积统计会偏小。"
            />
          </div>
        )}
        <div className="ws-section-footer">
          <Text type="secondary" style={{ fontSize: 12 }}>
            统计口径：{landscape.source_repo}@{landscape.version} 的 tests 目录下全部 test_*.py（{totals?.files ?? 0} 个），
            按用例所在二级目录聚合；只描述该版本的静态结构，执行情况请见首页与「本周 CI」板块。
          </Text>
        </div>
      </section>

      <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="上游用例全景指标">
        <Statistic title="全量用例" value={totals?.files ?? 0} />
        <Statistic title="涉及目录" value={totals?.areas ?? 0} />
        <Statistic title="平均用例体积" value={formatBytes(totals?.avg_bytes)} />
        <Statistic title="用例总体积" value={formatBytes(totals?.bytes)} />
      </section>

      <div className="ws-bento-5-7">
        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">目录分布（Treemap）</div>
              <div className="ws-section-subtitle">面积映射用例数，颜色映射本地执行通过率，点击区块可筛选明细</div>
            </div>
            {selectedArea && (
              <div className="ws-section-actions">
                <Button type="link" size="small" onClick={() => setSelectedArea(null)}>
                  清除筛选
                </Button>
              </div>
            )}
          </div>
          <div className="ws-section-body">
            {areas.length ? (
              <>
                <div className="up-treemap-legend" aria-label="目录通过率语义图例">
                  <span className="up-treemap-legend-item">
                    <span className="up-treemap-legend-swatch" style={{ background: palette.success }} aria-hidden="true" />
                    <span>≥80% 通过</span>
                  </span>
                  <span className="up-treemap-legend-item">
                    <span className="up-treemap-legend-swatch" style={{ background: palette.warning }} aria-hidden="true" />
                    <span>50–80%</span>
                  </span>
                  <span className="up-treemap-legend-item">
                    <span className="up-treemap-legend-swatch" style={{ background: palette.danger }} aria-hidden="true" />
                    <span>&lt;50%</span>
                  </span>
                  <span className="up-treemap-legend-item">
                    <span className="up-treemap-legend-swatch" style={{ background: unexecutedTileColor }} aria-hidden="true" />
                    <span>暂无执行数据</span>
                  </span>
                </div>
                <div className="ws-chart-stage">
                  <EChartBox
                    option={directoryTreemapOption}
                    height={300}
                    onEvents={directoryTreemapEvents}
                    ariaLabel="上游用例目录分布与通过率 Treemap"
                  />
                </div>
              </>
            ) : (
              <div className="ws-empty-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
              </div>
            )}
          </div>
        </section>

        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">各目录用例数（前 12）</div>
            </div>
          </div>
          <div className="ws-section-body">
            {areaBarData.length ? (
              <div className="ws-chart-stage">
                <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={areaBarData} layout="vertical" margin={{ left: 8, right: 16 }}>
                    <CartesianGrid {...rechartsGridProps(ct)} horizontal={false} vertical />
                    <XAxis
                      type="number"
                      {...axisProps}
                      tick={{ ...axisProps.tick, fontSize: 12 }}
                      allowDecimals={false}
                    />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={110}
                      {...axisProps}
                      tick={{ ...axisProps.tick, fontSize: 12 }}
                    />
                    <ChartTooltip {...rechartsTooltipProps(ct)} />
                    <Bar dataKey="files" name="用例数" fill={ct.primary} radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="ws-empty-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
              </div>
            )}
          </div>
        </section>
      </div>

      {subAreaTabs.length > 0 && (
        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">重点目录拆解（V1 架构 / 模型）</div>
            </div>
          </div>
          <div className="ws-section-body">
            <Tabs items={subAreaTabs} />
          </div>
        </section>
      )}

      {landscape.local_tests && landscape.local_tests.totals?.total > 0 && (
        <LocalTestsCard
          summary={landscape.local_tests}
          issues={landscape.issues_summary}
          upstreamFiles={totals?.files}
        />
      )}

      <section className="ws-section-card ws-section-card--flush">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">各目录明细</div>
          </div>
          <div className="ws-section-actions">
            {selectedArea && (
              <Tag closable onClose={() => setSelectedArea(null)} color="blue" style={{ marginInlineEnd: 0 }}>
                tests/{selectedArea}
              </Tag>
            )}
            <Text type="secondary" className="up-tabular" style={{ fontSize: 12 }}>
              共 {filteredAreas.length} 个目录
            </Text>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="各目录明细表格">
            <Table
              size="small"
              rowKey="area"
              dataSource={filteredAreas}
              columns={columns}
              pagination={false}
              scroll={filteredAreas.length > 0 ? { x: 800 } : undefined}
            />
          </div>
        </div>
      </section>

      <Text type="secondary" style={{ fontSize: 11 }}>
        注：全景只在分析版本切换后计算一次；同一版本（如 v0.34.0）无论每天同步、手动同步还是刷新页面，
        都复用同一份结果。切换到新版本后会自动重新计算。
      </Text>
    </div>
  )
}
