import { useEffect, useState } from 'react'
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
  Progress,
  Segmented,
  Select,
  Space,
  Statistic,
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
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'

import {
  getIssueBoardOverview,
  listIssueBoardIssues,
  type IssueRow,
  type LabelCount,
} from '../services/issueBoard'
import {
  rechartsAxisProps,
  rechartsGridProps,
  rechartsTooltipProps,
  useChartTheme,
} from '../components/charts/chartTheme'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import './IssueBoard.css'

const { Text, Title } = Typography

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

function DistributionList({
  items,
  total,
  colorOf,
  fallbackColor,
}: {
  items: { name: string; count: number; open_count?: number }[]
  total: number
  colorOf?: (item: { name: string; count: number }) => string
  fallbackColor: string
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
  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      {items.map((item) => (
        <div key={item.name}>
          <div className="issue-board-dist-head" style={{ fontSize: 12 }}>
            <Text ellipsis style={{ maxWidth: '52%' }} title={item.name}>
              {item.name}
            </Text>
            <Space size={8}>
              <Text type="secondary" className="issue-board-tabular" title="该标签下的 issue 总数">
                总数 {item.count}
              </Text>
              {typeof item.open_count === 'number' && (
                <Text
                  className="issue-board-tabular"
                  style={{ color: 'var(--ib-danger)' }}
                  title="其中仍未关闭的 issue 数"
                >
                  未关闭 {item.open_count}
                </Text>
              )}
            </Space>
          </div>
          <Progress
            percent={total > 0 ? Math.round((item.count / total) * 100) : 0}
            showInfo={false}
            size="small"
            strokeColor={colorOf?.(item) ?? fallbackColor}
          />
        </div>
      ))}
    </Space>
  )
}

export default function IssueBoard() {
  const ct = useChartTheme()
  const axisProps = rechartsAxisProps(ct)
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
  const trend = overview?.trend ?? []
  const labels = overview?.labels ?? []
  const labelsWeekly = overview?.labels_weekly ?? []
  const labelsDaily = overview?.labels_daily ?? []
  // 条目很少，直接求和即可，不需要 useMemo
  const labelTotal = labels.reduce((sum, item) => sum + item.count, 0)
  const labelWeeklyTotal = labelsWeekly.reduce((sum, item) => sum + item.count, 0)
  const labelDailyTotal = labelsDaily.reduce((sum, item) => sum + item.count, 0)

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
            const bg = labelColor(item.color, ct.neutral)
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
          total: labelWeeklyTotal,
        }
      : distScope === 'day'
        ? {
            title: '当天新增 issue 标签分布',
            subtitle: overview?.today ? `${dayjs(overview.today).format('MM-DD')}（UTC）` : undefined,
            items: labelsDaily,
            total: labelDailyTotal,
          }
        : {
            title: `${days} 天新增 issue 标签分布`,
            subtitle: undefined,
            items: labels,
            total: labelTotal,
          }

  return (
    <div className="issue-board-page ws-container-scope ws-stack">
      <div className="stripe-page-header">
        <div className="issue-board-header-row">
          <div className="issue-board-header-left">
            <Title level={3} className="stripe-page-title">
              Issue 看板
            </Title>
            <Text className="stripe-page-description">
              实时读取 GitHub 仓库 issue：总量、新增与关闭趋势、标签分布
            </Text>
            {overview?.generated_at && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                数据时间 {dayjs(overview.generated_at).format('YYYY-MM-DD HH:mm')}
                {overview.cached ? '（缓存）' : ''}
              </Text>
            )}
          </div>
          <div className="issue-board-header-actions">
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
        <Statistic
          title="开启中"
          value={totals?.open ?? '-'}
          valueStyle={{ color: 'var(--ib-danger)' }}
          prefix={<BugOutlined />}
        />
        <Statistic
          title="已关闭"
          value={totals?.closed ?? '-'}
          valueStyle={{ color: 'var(--ib-success)' }}
          prefix={<CheckCircleOutlined />}
        />
        <Statistic
          title={`${days} 天新增`}
          value={period?.created ?? '-'}
          prefix={<PlusCircleOutlined />}
        />
        <Statistic
          title={`${days} 天关闭`}
          value={period?.closed ?? '-'}
          prefix={<CheckCircleOutlined />}
        />
        <Tooltip title={`基于周期内 ${period?.close_sample ?? 0} 个已关闭 issue 计算`}>
          <Statistic
            title="平均关闭时长（天）"
            value={period?.avg_close_days ?? '-'}
            prefix={<ClockCircleOutlined />}
          />
        </Tooltip>
        <Statistic
          title="周期净变化"
          value={period ? period.created - period.closed : '-'}
          valueStyle={{
            color:
              period && period.created - period.closed > 0
                ? 'var(--ib-danger)'
                : 'var(--ib-success)',
          }}
          suffix={period ? '条' : undefined}
        />
      </section>

      {/* 首屏 7/5 Bento：周趋势图 + 标签分布 */}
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
              <div className="ws-section-title">新增与关闭趋势（按周）</div>
            </div>
          </div>
          <div className="ws-section-body">
            {overviewQuery.isLoading ? (
              <LoadingState label="正在加载趋势数据..." />
            ) : trend.length ? (
              <div className="ws-chart-stage">
                <ResponsiveContainer width="100%" height={280}>
                  <BarChart data={trend} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                    <CartesianGrid {...rechartsGridProps(ct)} />
                    <XAxis
                      {...axisProps}
                      dataKey="week"
                      tickFormatter={(value: string) => dayjs(value).format('MM-DD')}
                    />
                    <YAxis {...axisProps} allowDecimals={false} />
                    <RechartsTooltip
                      {...rechartsTooltipProps(ct)}
                      labelFormatter={(value: string) => `${dayjs(value).format('YYYY-MM-DD')} 当周`}
                    />
                    <Legend wrapperStyle={{ color: ct.textSecondary }} />
                    <Bar dataKey="created" name="新增" fill={ct.primary} radius={[4, 4, 0, 0]} maxBarSize={28} />
                    <Bar dataKey="closed" name="关闭" fill={ct.success} radius={[4, 4, 0, 0]} maxBarSize={28} />
                  </BarChart>
                </ResponsiveContainer>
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
                  total={activeDist.total}
                  fallbackColor={ct.primary}
                  colorOf={(item) => labelColor((item as LabelCount).color, ct.neutral)}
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
