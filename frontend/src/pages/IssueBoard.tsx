import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import type { Dayjs } from 'dayjs'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  Alert,
  AutoComplete,
  Button,
  DatePicker,
  Empty,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  BugOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CommentOutlined,
  GithubOutlined,
  PlusCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons'

import {
  getIssueBoardOverview,
  listIssueBoardIssues,
  type IssueRow,
  type LabelCount,
} from '../services/issueBoard'
import { EChartBox, type EChartsOption } from '../components/charts/EChartBox'
import { useChartPalette } from '../utils/chartPalette'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import './IssueBoard.css'

const { Text } = Typography

const PAGE_SIZE = 20
const DAYS_OPTIONS = [
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
  { value: 180, label: '近 180 天' },
  { value: 365, label: '近 365 天' },
]

const DARK_INK_LUMINANCE = 0.008568 // WCAG 2.1 relative luminance of #111827

/** GitHub 标签色是不带 # 的十六进制，非法值回退到主题中性色。 */
function labelColor(color: string | null | undefined, fallback: string) {
  return color && /^[0-9a-fA-F]{6}$/.test(color) ? `#${color}` : fallback
}

/** 按 WCAG 2.1 相对亮度在深色文字 (#111827) 与白色文字 (#ffffff) 之间选择更高对比度。 */
function labelTextColor(hexColor: string): string {
  const hex = hexColor.replace('#', '')
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return '#ffffff'
  const toLinear = (channel: number) => {
    const srgb = channel / 255
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  const r = toLinear(parseInt(hex.slice(0, 2), 16))
  const g = toLinear(parseInt(hex.slice(2, 4), 16))
  const b = toLinear(parseInt(hex.slice(4, 6), 16))
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const contrastWithWhite = 1.05 / (luminance + 0.05)
  const contrastWithDark = (luminance + 0.05) / (DARK_INK_LUMINANCE + 0.05)
  return contrastWithDark > contrastWithWhite ? '#111827' : '#ffffff'
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

const UNLABELED_NAME = '未添加标签'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function DistributionList({
  items,
  fallbackColor,
  activeLabel,
  onSelectLabel,
}: {
  items: LabelCount[]
  fallbackColor: string
  activeLabel: string
  onSelectLabel: (labelName: string) => void
}) {
  if (!items.length) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description="暂无数据"
        className="issue-board-empty-compact"
      />
    )
  }

  const maxLabelCount = Math.max(...items.map((item) => item.count), 1)
  const hasOpenSplit = items.some((item) => typeof item.open_count === 'number')

  return (
    <div className="issue-board-dist-list">
      {hasOpenSplit && (
        <div className="issue-board-dist-legend" aria-hidden="true">
          <span className="issue-board-dist-legend-item">
            <span className="issue-board-dist-legend-swatch is-open" />
            未关闭
          </span>
          <span className="issue-board-dist-legend-item">
            <span className="issue-board-dist-legend-swatch is-closed" />
            已关闭
          </span>
          <span className="issue-board-dist-legend-hint">宽度按最高标签归一化 · 点击筛选</span>
        </div>
      )}
      {items.map((item) => {
        const isUnlabeled = item.name === UNLABELED_NAME
        const isActive = !isUnlabeled && activeLabel === item.name
        const dotColor = labelColor(item.color, fallbackColor)
        const barWidthPct = Math.max((item.count / maxLabelCount) * 100, item.count > 0 ? 2 : 0)
        const hasSplit = typeof item.open_count === 'number'
        const openCount = hasSplit ? Math.min(Math.max(item.open_count ?? 0, 0), item.count) : 0
        const closedCount = hasSplit ? Math.max(item.count - openCount, 0) : 0
        const openPct = item.count > 0 ? (openCount / item.count) * 100 : 0
        const closedPct = item.count > 0 ? (closedCount / item.count) * 100 : 0

        const rowBody = (
          <>
            <div className="issue-board-dist-head">
              <span className="issue-board-dist-name-wrap" title={item.name}>
                <span
                  className="issue-board-label-dot"
                  style={{ backgroundColor: dotColor }}
                  aria-hidden="true"
                />
                <span className="issue-board-dist-name">{item.name}</span>
              </span>
              <span className="issue-board-dist-counts issue-board-tabular">
                <span className="issue-board-dist-total" title="该标签下的 issue 总数">
                  {item.count}
                </span>
                {hasSplit && (
                  <span
                    className={`issue-board-dist-open${openCount > 0 ? ' has-open' : ''}`}
                    title={`未关闭 ${openCount} / 已关闭 ${closedCount}`}
                  >
                    未关 {openCount}
                  </span>
                )}
              </span>
            </div>
            <div className="issue-board-dist-track" aria-hidden="true">
              <div className="issue-board-dist-bar" style={{ width: `${barWidthPct}%` }}>
                {hasSplit ? (
                  <>
                    {openCount > 0 && (
                      <span
                        className="issue-board-dist-seg is-open"
                        style={{ width: `${openPct}%` }}
                      />
                    )}
                    {closedCount > 0 && (
                      <span
                        className="issue-board-dist-seg is-closed"
                        style={{ width: `${closedPct}%` }}
                      />
                    )}
                  </>
                ) : (
                  <span className="issue-board-dist-seg is-open" style={{ width: '100%' }} />
                )}
              </div>
            </div>
          </>
        )

        if (isUnlabeled) {
          return (
            <div
              key={item.name}
              className="issue-board-dist-row issue-board-dist-row--static"
              title="无标签聚合项"
            >
              {rowBody}
            </div>
          )
        }

        return (
          <button
            key={item.name}
            type="button"
            className={`issue-board-dist-row${isActive ? ' is-active' : ''}`}
            aria-pressed={isActive}
            onClick={() => onSelectLabel(item.name)}
            title={isActive ? `点击清除标签「${item.name}」筛选` : `点击按标签「${item.name}」筛选下方列表`}
          >
            {rowBody}
          </button>
        )
      })}
    </div>
  )
}

export default function IssueBoard() {
  const palette = useChartPalette()
  // 默认 30 天：周期内新增 issue 通常不超过 1000 条，趋势与分布不会被截断
  const [days, setDays] = useState(30)
  const [state, setState] = useState<'all' | 'open' | 'closed'>('open')
  const [label, setLabel] = useState<string>('')
  const [author, setAuthor] = useState('')
  const [keyword, setKeyword] = useState('')
  const [sort, setSort] = useState<'created' | 'updated' | 'comments'>('created')
  // 列表的创建时间段筛选，与右上角的统计周期互相独立
  const [createdRange, setCreatedRange] = useState<[Dayjs | null, Dayjs | null] | null>(null)
  const [page, setPage] = useState(1)
  const [distScope, setDistScope] = useState<'period' | 'week' | 'day'>('period')

  const createdFrom = createdRange?.[0]?.format('YYYY-MM-DD')
  const createdTo = createdRange?.[1]?.format('YYYY-MM-DD')

  const debouncedLabel = useDebouncedValue(label, 300)
  const debouncedAuthor = useDebouncedValue(author, 300)
  const debouncedKeyword = useDebouncedValue(keyword, 300)

  const overviewQuery = useQuery({
    queryKey: ['issue-board', 'overview', days],
    queryFn: () => getIssueBoardOverview(days),
    placeholderData: keepPreviousData,
  })

  const issuesQuery = useQuery({
    queryKey: [
      'issue-board',
      'issues',
      {
        state,
        label: debouncedLabel,
        author: debouncedAuthor,
        keyword: debouncedKeyword,
        sort,
        createdFrom,
        createdTo,
        page,
      },
    ],
    queryFn: () =>
      listIssueBoardIssues({
        state,
        label: debouncedLabel || undefined,
        author: debouncedAuthor.trim() || undefined,
        keyword: debouncedKeyword.trim() || undefined,
        sort,
        created_from: createdFrom,
        created_to: createdTo,
        page,
        page_size: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  })

  const overview = overviewQuery.data
  const totals = overview?.totals
  const period = overview?.period
  const trend = useMemo(() => overview?.trend ?? [], [overview?.trend])
  const labels = useMemo(() => overview?.labels ?? [], [overview?.labels])
  const labelsWeekly = useMemo(() => overview?.labels_weekly ?? [], [overview?.labels_weekly])
  const labelsDaily = useMemo(() => overview?.labels_daily ?? [], [overview?.labels_daily])

  const flowChartOption = useMemo<EChartsOption>(() => {
    const weeks = trend.map((pt) => pt.week)
    const createdSeries = trend.map((pt) => pt.created)
    const closedNegSeries = trend.map((pt) => -pt.closed)
    const netTotal = trend.reduce((sum, pt) => sum + (pt.created - pt.closed), 0)
    const lineColor = netTotal > 0 ? palette.danger : palette.brand
    const netSeries = trend.map((pt) => {
      const delta = pt.created - pt.closed
      return {
        value: delta,
        itemStyle: {
          color: delta > 0 ? palette.danger : palette.brand,
          borderColor: palette.surface,
          borderWidth: 1.5,
        },
      }
    })

    return {
      animation: false,
      grid: { top: 36, right: 16, bottom: 26, left: 46, containLabel: false },
      tooltip: {
        trigger: 'axis',
        axisPointer: {
          type: 'shadow',
          shadowStyle: {
            color: palette.isDark ? 'rgba(255,255,255,0.04)' : 'rgba(18,35,63,0.04)',
          },
        },
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (raw: unknown) => {
          const list = Array.isArray(raw) ? raw : [raw]
          const first = list[0] as { dataIndex?: number } | undefined
          const idx = first?.dataIndex ?? -1
          const pt = idx >= 0 ? trend[idx] : undefined
          if (!pt) return ''
          const net = pt.created - pt.closed
          const netSign = net > 0 ? `+${net}` : String(net)
          const netTone = net > 0 ? palette.danger : net < 0 ? palette.success : palette.textSecondary
          const netHint = net > 0 ? '积压增加' : net < 0 ? '积压消化' : '持平'
          return [
            `<div style="font-weight:600;margin-bottom:6px;font-variant-numeric:tabular-nums">${escapeHtml(dayjs(pt.week).format('YYYY-MM-DD'))} 当周</div>`,
            `<div style="display:flex;justify-content:space-between;gap:16px;font-variant-numeric:tabular-nums"><span><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${palette.info};margin-right:6px"></span>新增</span><strong>+${pt.created}</strong></div>`,
            `<div style="display:flex;justify-content:space-between;gap:16px;font-variant-numeric:tabular-nums"><span><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${palette.success};margin-right:6px"></span>关闭</span><strong>-${pt.closed}</strong></div>`,
            `<div style="margin-top:5px;padding-top:5px;border-top:1px solid ${palette.tooltipBorder};display:flex;justify-content:space-between;gap:16px;font-variant-numeric:tabular-nums"><span>净积压变化</span><strong style="color:${netTone}">${netSign} (${netHint})</strong></div>`,
          ].join('')
        },
      },
      legend: {
        top: 0,
        right: 8,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: palette.textSecondary, fontSize: 12 },
      },
      xAxis: {
        type: 'category',
        data: weeks,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: palette.textSecondary,
          fontSize: 11,
          formatter: (val: string) => dayjs(val).format('MM-DD'),
        },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
        axisLabel: {
          color: palette.textSecondary,
          fontSize: 11,
          formatter: (val: number) => (val > 0 ? `+${val}` : String(val)),
        },
      },
      series: [
        {
          name: '新增 (+)',
          type: 'bar',
          stack: 'flow',
          barMaxWidth: 22,
          itemStyle: { color: palette.info, borderRadius: [3, 3, 0, 0] },
          data: createdSeries,
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            label: { show: false },
            lineStyle: { color: palette.axis, width: 1.5, type: 'solid' },
            data: [{ yAxis: 0 }],
          },
        },
        {
          name: '关闭 (-)',
          type: 'bar',
          stack: 'flow',
          barMaxWidth: 22,
          itemStyle: { color: palette.success, borderRadius: [0, 0, 3, 3] },
          data: closedNegSeries,
        },
        {
          name: '净积压变化',
          type: 'line',
          smooth: false,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { color: lineColor, width: 2 },
          itemStyle: { color: lineColor },
          z: 5,
          data: netSeries,
        },
      ],
    }
  }, [palette, trend])

  const resetPageAnd = (apply: () => void) => {
    setPage(1)
    apply()
  }

  const columns: ColumnsType<IssueRow> = [
    {
      title: '编号',
      dataIndex: 'number',
      width: 90,
      render: (value: number | null, row) =>
        row.html_url ? (
          <a href={row.html_url} target="_blank" rel="noreferrer">
            #{value}
          </a>
        ) : (
          `#${value}`
        ),
    },
    {
      title: '标题',
      dataIndex: 'title',
      ellipsis: true,
      render: (value: string, row) =>
        row.html_url ? (
          <a href={row.html_url} target="_blank" rel="noreferrer" title={value}>
            {value}
          </a>
        ) : (
          value
        ),
    },
    {
      title: '状态',
      dataIndex: 'state',
      width: 90,
      render: (value: string | null) =>
        value === 'closed' ? (
          <Tag color="success">已关闭</Tag>
        ) : (
          <Tag color="processing">开启中</Tag>
        ),
    },
    {
      title: '标签',
      dataIndex: 'labels',
      width: 260,
      render: (value: IssueRow['labels']) => (
        <Space size={4} wrap>
          {(value || []).slice(0, 4).map((item) => {
            const bg = labelColor(item.color, palette.neutral)
            return (
              <Tag key={item.name} color={bg} style={{ color: labelTextColor(bg) }}>
                {item.name}
              </Tag>
            )
          })}
          {(value?.length ?? 0) > 4 && <Text type="secondary">+{value.length - 4}</Text>}
        </Space>
      ),
    },
    {
      title: '作者',
      dataIndex: 'author',
      width: 130,
      ellipsis: true,
    },
    {
      title: '评论',
      dataIndex: 'comments',
      width: 80,
      align: 'right',
      render: (value: number) => (
        <Space size={4} className="issue-board-tabular">
          <CommentOutlined style={{ color: 'var(--text-tertiary)' }} />
          {value}
        </Space>
      ),
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      width: 150,
      render: (value: string | null) => (value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '-'),
    },
    {
      title: '更新时间',
      dataIndex: 'updated_at',
      width: 150,
      render: (value: string | null) => (value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '-'),
    },
  ]

  const unavailableReason = overview && !overview.available ? overview.reason : null
  const issueItems = issuesQuery.data?.items ?? []

  const activeDist =
    distScope === 'week'
      ? {
          title: '本周新增 issue 标签分布',
          subtitle: overview?.week_start ? `${dayjs(overview.week_start).format('MM-DD')} 起` : undefined,
          items: labelsWeekly,
        }
      : distScope === 'day'
        ? {
            title: '当天新增 issue 标签分布',
            subtitle: overview?.today ? `${dayjs(overview.today).format('MM-DD')}（UTC）` : undefined,
            items: labelsDaily,
          }
        : {
            title: `${days} 天新增 issue 标签分布`,
            subtitle: undefined,
            items: labels,
          }

  const periodNetDelta = period ? period.created - period.closed : null

  return (
    <div className="issue-board-page ws-container-scope ws-stack">
      <div className="ws-command-bar" role="toolbar" aria-label="Issue 看板筛选与刷新">
        <div className="ws-command-bar__start">
          {overview?.repository && (
            <a
              className="issue-board-repo-link"
              href={`https://github.com/${overview.repository}/issues`}
              target="_blank"
              rel="noreferrer"
            >
              <GithubOutlined /> {overview.repository}
            </a>
          )}
          {overview?.generated_at && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              数据时间 {dayjs(overview.generated_at).format('YYYY-MM-DD HH:mm')}
              {overview.cached ? '（缓存）' : ''}
            </Text>
          )}
        </div>
        <div className="ws-command-bar__end">
          <Select
            aria-label="统计周期"
            value={days}
            options={DAYS_OPTIONS}
            style={{ width: 120 }}
            onChange={(value) => setDays(value)}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={overviewQuery.isFetching}
            onClick={() => {
              overviewQuery.refetch()
              issuesQuery.refetch()
            }}
          >
            刷新
          </Button>
        </div>
      </div>

      {unavailableReason && (
        <Alert type="warning" showIcon message="Issue 数据暂不可用" description={unavailableReason} />
      )}

      {overview?.truncated && (
        <Alert
          type="info"
          showIcon
          message="周期内 issue 超过 1000 条"
          description="GitHub 搜索接口最多返回前 1000 条，趋势与分布仅统计到这部分数据，总数不受影响。"
        />
      )}

      {/* 统计指标带 */}
      <section
        className="ws-kpi-band ws-kpi-band--cols-6"
        style={{ position: 'relative' }}
        aria-label="Issue 核心统计"
        aria-busy={overviewQuery.isFetching}
      >
        {overviewQuery.isFetching && <RefreshProgress label="正在刷新 Issue 概览" />}
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <BugOutlined aria-hidden="true" />
            开启中
          </span>
          <span className="ws-kpi-value">{totals?.open != null ? totals.open.toLocaleString() : '-'}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <CheckCircleOutlined aria-hidden="true" />
            已关闭
          </span>
          <span className="ws-kpi-value">{totals?.closed != null ? totals.closed.toLocaleString() : '-'}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <PlusCircleOutlined aria-hidden="true" />
            {days} 天新增
          </span>
          <span className="ws-kpi-value">{period?.created != null ? period.created.toLocaleString() : '-'}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <CheckCircleOutlined aria-hidden="true" />
            {days} 天关闭
          </span>
          <span className="ws-kpi-value">{period?.closed != null ? period.closed.toLocaleString() : '-'}</span>
        </div>
        <Tooltip title={`基于周期内 ${period?.close_sample ?? 0} 个已关闭 issue 计算`}>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">
              <ClockCircleOutlined aria-hidden="true" />
              平均关闭时长（天）
            </span>
            <span className="ws-kpi-value">{period?.avg_close_days ?? '-'}</span>
          </div>
        </Tooltip>
        <div
          className={`ws-kpi-item ${
            periodNetDelta === null
              ? 'ws-kpi-item--quiet'
              : periodNetDelta > 0
                ? 'ws-kpi-item--danger'
                : 'ws-kpi-item--success'
          }`}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            周期净变化
          </span>
          <span className="ws-kpi-value">
            {periodNetDelta === null ? '-' : `${periodNetDelta > 0 ? '+' : ''}${periodNetDelta}`}
            {periodNetDelta !== null && <span className="issue-board-kpi-suffix">条</span>}
          </span>
        </div>
      </section>

      {/* 首屏 7/5 Bento：发散周流量图 + 标签分布 */}
      <div className="ws-bento-7-5">
        <section
          className="ws-section-card"
          style={{ position: 'relative' }}
          aria-busy={overviewQuery.isFetching}
        >
          {overviewQuery.isFetching && !overviewQuery.isLoading && (
            <RefreshProgress label="正在刷新趋势图" />
          )}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">新增与关闭周流量（发散对比）</div>
              <div className="ws-section-subtitle">零轴上方为每周新增 (+)，下方为关闭 (-)，折线表示净积压变化</div>
            </div>
          </div>
          <div className="ws-section-body">
            {overviewQuery.isLoading ? (
              <LoadingState label="正在加载趋势数据..." />
            ) : trend.length ? (
              <div className="ws-chart-stage">
                <EChartBox
                  option={flowChartOption}
                  height={280}
                  ariaLabel="按周新增与关闭发散流量及净积压变化趋势图"
                />
              </div>
            ) : (
              <div className="ws-empty-state">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="暂无趋势数据"
                />
              </div>
            )}
          </div>
        </section>

        <section
          className="ws-section-card"
          style={{ position: 'relative' }}
          aria-busy={overviewQuery.isFetching}
        >
          {overviewQuery.isFetching && !overviewQuery.isLoading && (
            <RefreshProgress label="正在刷新标签分布" />
          )}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">{activeDist.title}</div>
              {activeDist.subtitle && (
                <div className="ws-section-subtitle">{activeDist.subtitle}</div>
              )}
            </div>
            <div className="ws-section-actions">
              <Segmented
                size="small"
                aria-label="标签分布时间范围"
                value={distScope}
                onChange={(val) => setDistScope(val as 'period' | 'week' | 'day')}
                options={[
                  { label: `近 ${days} 天`, value: 'period' },
                  { label: '本周', value: 'week' },
                  { label: '当天', value: 'day' },
                ]}
              />
            </div>
          </div>
          <div className="ws-section-body">
            {overviewQuery.isLoading ? (
              <LoadingState label="正在加载标签分布..." />
            ) : (
              <div className="issue-board-dist-scroll">
                <DistributionList
                  items={activeDist.items}
                  fallbackColor={palette.neutral}
                  activeLabel={label}
                  onSelectLabel={(selectedName) =>
                    resetPageAnd(() => setLabel((prev) => (prev === selectedName ? '' : selectedName)))
                  }
                />
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 筛选命令栏 */}
      <div
        className="ws-command-bar ws-command-bar--subtle"
        role="toolbar"
        aria-label="Issue 筛选工具栏"
      >
        <div className="ws-command-bar__start">
          <Select
            aria-label="Issue 状态"
            value={state}
            style={{ width: 110 }}
            onChange={(value) => resetPageAnd(() => setState(value))}
            options={[
              { value: 'open', label: '开启中' },
              { value: 'closed', label: '已关闭' },
              { value: 'all', label: '全部' },
            ]}
          />
          <AutoComplete
            style={{ width: 200 }}
            placeholder="标签（如 bug）"
            aria-label="按标签筛选"
            value={label}
            allowClear
            onChange={(value) => resetPageAnd(() => setLabel(value))}
            options={labels.map((item) => ({ value: item.name }))}
          />
          <Input
            style={{ width: 160 }}
            placeholder="作者"
            aria-label="按作者筛选"
            allowClear
            value={author}
            onChange={(event) => resetPageAnd(() => setAuthor(event.target.value))}
          />
          <Input
            style={{ width: 220 }}
            placeholder="关键词（标题/正文）"
            aria-label="按关键词筛选"
            allowClear
            value={keyword}
            onChange={(event) => resetPageAnd(() => setKeyword(event.target.value))}
          />
          <Select
            aria-label="排序方式"
            value={sort}
            style={{ width: 140 }}
            onChange={(value) => resetPageAnd(() => setSort(value))}
            options={[
              { value: 'created', label: '按创建时间' },
              { value: 'updated', label: '按更新时间' },
              { value: 'comments', label: '按评论数' },
            ]}
          />
          <DatePicker.RangePicker
            value={createdRange}
            allowClear
            style={{ width: 260 }}
            placeholder={['创建时间起', '创建时间止']}
            onChange={(dates) => resetPageAnd(() => setCreatedRange(dates))}
          />
        </div>
        <div className="ws-command-bar__end">
          <Button
            onClick={() =>
              resetPageAnd(() => {
                setState('open')
                setLabel('')
                setAuthor('')
                setKeyword('')
                setSort('created')
                setCreatedRange(null)
              })
            }
          >
            重置
          </Button>
        </div>
      </div>

      {/* 列表卡片 */}
      <section
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
        aria-busy={issuesQuery.isFetching}
      >
        {issuesQuery.isFetching && issueItems.length > 0 && (
          <RefreshProgress label="正在刷新 Issue 列表" />
        )}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">Issue 列表</div>
          </div>
          <div className="ws-section-actions">
            {issuesQuery.data?.truncated ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                共 {issuesQuery.data.total} 条，GitHub 搜索最多只能翻到前 1000 条，可用筛选缩小范围
              </Text>
            ) : issuesQuery.data ? (
              <Text type="secondary" className="issue-board-tabular" style={{ fontSize: 12 }}>
                共 {issuesQuery.data.total} 条
              </Text>
            ) : null}
          </div>
        </div>
        <div className="ws-section-body">
          {issuesQuery.data && !issuesQuery.data.available && (
            <div style={{ padding: '12px 16px 0' }}>
              <Alert type="warning" showIcon message={issuesQuery.data.reason} />
            </div>
          )}

          {issuesQuery.isLoading && issueItems.length === 0 ? (
            <LoadingState label="正在加载 Issue 列表..." />
          ) : issueItems.length === 0 ? (
            <div className="ws-empty-state">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无 issue"
              />
            </div>
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="Issue 列表表格">
              <Table<IssueRow>
                size="small"
                rowKey={(row) => String(row.number)}
                loading={false}
                dataSource={issueItems}
                columns={columns}
                scroll={{ x: 1200 }}
                pagination={{
                  current: page,
                  pageSize: PAGE_SIZE,
                  // Search API 只能取到第 1000 条，分页总数按 1000 封顶
                  total: Math.min(issuesQuery.data?.total ?? 0, 1000),
                  showSizeChanger: false,
                  onChange: (next) => setPage(next),
                }}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
