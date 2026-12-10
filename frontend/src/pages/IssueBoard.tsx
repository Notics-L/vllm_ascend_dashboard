import { useState } from 'react'
import dayjs from 'dayjs'
import type { Dayjs } from 'dayjs'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Col,
  DatePicker,
  Empty,
  Input,
  Progress,
  Row,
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

const { Text, Title } = Typography

const PAGE_SIZE = 20
const DAYS_OPTIONS = [
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
  { value: 180, label: '近 180 天' },
  { value: 365, label: '近 365 天' },
]

// 与站点紫色主题一致；关闭用绿色区分
const CREATED_COLOR = '#6f5cff'
const CLOSED_COLOR = '#16a34a'

/** GitHub 标签色是不带 # 的十六进制，非法值回退到默认灰。 */
function labelColor(color: string | null | undefined) {
  return color && /^[0-9a-fA-F]{6}$/.test(color) ? `#${color}` : '#8c8c8c'
}

function DistributionList({
  items,
  total,
  colorOf,
}: {
  items: { name: string; count: number; open_count?: number }[]
  total: number
  colorOf?: (item: { name: string; count: number }) => string
}) {
  if (!items.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
  }
  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      {items.map((item) => (
        <div key={item.name}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
            <Text ellipsis style={{ maxWidth: '52%' }} title={item.name}>
              {item.name}
            </Text>
            <Space size={8}>
              <Text type="secondary" title="该标签下的 issue 总数">
                总数 {item.count}
              </Text>
              {typeof item.open_count === 'number' && (
                <Text style={{ color: '#cf1322' }} title="其中仍未关闭的 issue 数">
                  未关闭 {item.open_count}
                </Text>
              )}
            </Space>
          </div>
          <Progress
            percent={total > 0 ? Math.round((item.count / total) * 100) : 0}
            showInfo={false}
            size="small"
            strokeColor={colorOf?.(item) ?? CREATED_COLOR}
          />
        </div>
      ))}
    </Space>
  )
}

export default function IssueBoard() {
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

  const createdFrom = createdRange?.[0]?.format('YYYY-MM-DD')
  const createdTo = createdRange?.[1]?.format('YYYY-MM-DD')

  const overviewQuery = useQuery({
    queryKey: ['issue-board', 'overview', days],
    queryFn: () => getIssueBoardOverview(days),
  })

  const issuesQuery = useQuery({
    queryKey: [
      'issue-board',
      'issues',
      { state, label, author, keyword, sort, createdFrom, createdTo, page },
    ],
    queryFn: () =>
      listIssueBoardIssues({
        state,
        label: label || undefined,
        author: author.trim() || undefined,
        keyword: keyword.trim() || undefined,
        sort,
        created_from: createdFrom,
        created_to: createdTo,
        page,
        page_size: PAGE_SIZE,
      }),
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
          {(value || []).slice(0, 4).map((item) => (
            <Tag key={item.name} color={labelColor(item.color)} style={{ color: '#fff' }}>
              {item.name}
            </Tag>
          ))}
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
        <Space size={4}>
          <CommentOutlined style={{ color: '#8c8c8c' }} />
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

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <div className="stripe-page-header">
        <Row align="middle" justify="space-between" gutter={16}>
          <Col>
            <Title level={3} className="stripe-page-title">
              Issue 看板
            </Title>
            <Text className="stripe-page-description">
              实时读取 GitHub 仓库 issue：总量、新增与关闭趋势、标签分布
            </Text>
          </Col>
          <Col>
            <Space>
              {overview?.repository && (
                <a
                  href={`https://github.com/${overview.repository}/issues`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <GithubOutlined /> {overview.repository}
                </a>
              )}
              <Select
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
            </Space>
          </Col>
        </Row>
        {overview?.generated_at && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            数据时间 {dayjs(overview.generated_at).format('YYYY-MM-DD HH:mm')}
            {overview.cached ? '（缓存）' : ''}
          </Text>
        )}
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

      {/* 统计指标卡 */}
      <Row gutter={[16, 16]}>
        <Col xs={12} md={8} xl={4}>
          <Card size="small" loading={overviewQuery.isLoading}>
            <Statistic
              title="开启中"
              value={totals?.open ?? '-'}
              valueStyle={{ color: '#cf1322' }}
              prefix={<BugOutlined />}
            />
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4}>
          <Card size="small" loading={overviewQuery.isLoading}>
            <Statistic
              title="已关闭"
              value={totals?.closed ?? '-'}
              valueStyle={{ color: '#16a34a' }}
              prefix={<CheckCircleOutlined />}
            />
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4}>
          <Card size="small" loading={overviewQuery.isLoading}>
            <Statistic
              title={`${days} 天新增`}
              value={period?.created ?? '-'}
              prefix={<PlusCircleOutlined />}
            />
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4}>
          <Card size="small" loading={overviewQuery.isLoading}>
            <Statistic
              title={`${days} 天关闭`}
              value={period?.closed ?? '-'}
              prefix={<CheckCircleOutlined />}
            />
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4}>
          <Card size="small" loading={overviewQuery.isLoading}>
            <Tooltip title={`基于周期内 ${period?.close_sample ?? 0} 个已关闭 issue 计算`}>
              <Statistic
                title="平均关闭时长（天）"
                value={period?.avg_close_days ?? '-'}
                prefix={<ClockCircleOutlined />}
              />
            </Tooltip>
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4}>
          <Card size="small" loading={overviewQuery.isLoading}>
            <Statistic
              title="周期净变化"
              value={period ? period.created - period.closed : '-'}
              valueStyle={{ color: period && period.created - period.closed > 0 ? '#cf1322' : '#16a34a' }}
              suffix={period ? '条' : undefined}
            />
          </Card>
        </Col>
      </Row>

      {/* 趋势图 */}
      <Card title="新增与关闭趋势（按周）" size="small" loading={overviewQuery.isLoading}>
        {trend.length ? (
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={trend} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="week" tickFormatter={(value: string) => dayjs(value).format('MM-DD')} />
              <YAxis allowDecimals={false} />
              <RechartsTooltip labelFormatter={(value: string) => `${dayjs(value).format('YYYY-MM-DD')} 当周`} />
              <Legend />
              <Bar dataKey="created" name="新增" fill={CREATED_COLOR} radius={[4, 4, 0, 0]} />
              <Bar dataKey="closed" name="关闭" fill={CLOSED_COLOR} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />
        )}
      </Card>

      {/* 标签分布：周期 / 本周 / 当天 */}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={8}>
          <Card title={`${days} 天新增 issue 标签分布`} size="small" loading={overviewQuery.isLoading}>
            <DistributionList
              items={labels}
              total={labelTotal}
              colorOf={(item) => labelColor((item as LabelCount).color)}
            />
          </Card>
        </Col>
        <Col xs={24} lg={8}>
          <Card
            title="本周新增 issue 标签分布"
            size="small"
            loading={overviewQuery.isLoading}
            extra={
              overview?.week_start ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {dayjs(overview.week_start).format('MM-DD')} 起
                </Text>
              ) : null
            }
          >
            <DistributionList
              items={labelsWeekly}
              total={labelWeeklyTotal}
              colorOf={(item) => labelColor((item as LabelCount).color)}
            />
          </Card>
        </Col>
        <Col xs={24} lg={8}>
          <Card
            title="当天新增 issue 标签分布"
            size="small"
            loading={overviewQuery.isLoading}
            extra={
              overview?.today ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {dayjs(overview.today).format('MM-DD')}（UTC）
                </Text>
              ) : null
            }
          >
            <DistributionList
              items={labelsDaily}
              total={labelDailyTotal}
              colorOf={(item) => labelColor((item as LabelCount).color)}
            />
          </Card>
        </Col>
      </Row>

      {/* 列表与筛选 */}
      <Card
        title="Issue 列表"
        size="small"
        extra={
          issuesQuery.data?.truncated ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              共 {issuesQuery.data.total} 条，GitHub 搜索最多只能翻到前 1000 条，可用筛选缩小范围
            </Text>
          ) : null
        }
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space wrap>
            <Select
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
              value={label}
              allowClear
              onChange={(value) => resetPageAnd(() => setLabel(value))}
              options={labels.map((item) => ({ value: item.name }))}
            />
            <Input
              style={{ width: 160 }}
              placeholder="作者"
              allowClear
              value={author}
              onChange={(event) => resetPageAnd(() => setAuthor(event.target.value))}
            />
            <Input
              style={{ width: 220 }}
              placeholder="关键词（标题/正文）"
              allowClear
              value={keyword}
              onChange={(event) => resetPageAnd(() => setKeyword(event.target.value))}
            />
            <Select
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
          </Space>

          {issuesQuery.data && !issuesQuery.data.available && (
            <Alert type="warning" showIcon message={issuesQuery.data.reason} />
          )}

          <Table<IssueRow>
            size="small"
            rowKey={(row) => String(row.number)}
            loading={issuesQuery.isFetching}
            dataSource={issuesQuery.data?.items ?? []}
            columns={columns}
            scroll={{ x: 1200 }}
            locale={{ emptyText: '暂无 issue' }}
            pagination={{
              current: page,
              pageSize: PAGE_SIZE,
              // Search API 只能取到第 1000 条，分页总数按 1000 封顶
              total: Math.min(issuesQuery.data?.total ?? 0, 1000),
              showSizeChanger: false,
              onChange: (next) => setPage(next),
            }}
          />
        </Space>
      </Card>
    </Space>
  )
}
