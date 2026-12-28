import { memo, useCallback, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Empty,
  Input,
  Segmented,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  ArrowRightOutlined,
  BarChartOutlined,
  LoginOutlined,
  ReloadOutlined,
  RiseOutlined,
  UserOutlined,
} from '@ant-design/icons'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { getFeatureUsageStats, getLoginStats } from '../services/auth'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import {
  rechartsAxisProps,
  rechartsGridProps,
  rechartsTooltipProps,
  useChartTheme,
} from '../components/charts/chartTheme'
import { errorText, responseErrorText } from '../utils/requestError'
import './UserStats.css'

const { Title, Text } = Typography

type PeriodDays = 7 | 30 | 90
type TrendViewMode = 'chart' | 'table'

interface NormalizedFeatureRow {
  key: string
  label: string
  count: number
  share: number
  rawPaths: string[]
}

interface RankedUserRow {
  rank: number
  user_id: number
  username: string
  count: number
  share: number
}

const API_PREFIX_LABELS: Array<[string, string]> = [
  ['/api/v1/system/config', '系统配置'],
  ['/api/v1/daily-pipeline', 'Daily 流水线'],
  ['/api/v1/workflow-actions', 'Actions 自动化'],
  ['/api/v1/action-functions', 'Actions 函数'],
  ['/api/v1/release-management', '发布件管理'],
  ['/api/v1/releases', '发布件管理'],
  ['/api/v1/contributor-board', '贡献者分析'],
  ['/api/v1/notifications', '通知服务'],
  ['/api/v1/logs', '日志中心'],
  ['/api/v1/runners', 'Runner 监控'],
  ['/api/v1/npu-occupancy', 'NPU 卡占用'],
  ['/api/v1/npu-queue', 'NPU 排队需求'],
  ['/api/v1/code-metrics', '代码度量'],
  ['/api/v1/image-build-monitor', '定时 Workflow 监控'],
  ['/api/v1/image-build', '镜像构建'],
  ['/api/v1/github-operations', 'GitHub 操作记录'],
  ['/api/v1/daily-report', '运行日报'],
  ['/api/v1/upstream-test', '上游测试'],
  ['/api/v1/test-board', '测试看板'],
  ['/api/v1/alert', '告警规则'],
  ['/api/v1/auth', '账号认证'],
  ['/api/v1/ci', 'CI 看板'],
  ['/api/v1/models', '模型看板'],
  ['/api/v1/performance', '性能数据'],
  ['/api/v1/workflows', 'Workflow 配置'],
  ['/api/v1/model-sync-configs', '模型同步配置'],
  ['/api/v1/users', '用户管理'],
  ['/api/v1/project-dashboard', '项目看板'],
  ['/api/v1/resource-dashboard', '资源看板'],
  ['/api/v1/job-owners', 'Job 责任人'],
  ['/api/v1/issue-diagnosis', '问题定位'],
  ['/api/v1/issue-board', 'Issue 看板'],
  ['/api/v1/pr-pipeline', 'PR 流水线'],
  ['/api/v1/commit-analysis', 'Commit 分析'],
  ['/api/v1/daily-summary', '每日总结'],
  ['/api/v1/stats', '使用统计'],
]

const EXISTING_LABEL_ALIASES: Record<string, string> = {
  CI看板: 'CI 看板',
  模型看板: '模型看板',
  Issue看板: 'Issue 看板',
  PR流水线: 'PR 流水线',
  Commit分析: 'Commit 分析',
  Workflow配置: 'Workflow 配置',
  Job责任人: 'Job 责任人',
  统计信息: '使用统计',
}

function normalizeFeatureLabel(rawName: string): { label: string; isRawPath: boolean } {
  const trimmed = rawName.trim()
  if (trimmed.startsWith('/api/')) {
    const lower = trimmed.toLowerCase()
    for (const [prefix, label] of API_PREFIX_LABELS) {
      if (lower === prefix || lower.startsWith(`${prefix}/`)) {
        return { label, isRawPath: true }
      }
    }
    const segment = trimmed.replace(/^\/api\/v\d+\//i, '').split('/')[0]
    return {
      label: segment ? segment.replace(/-/g, ' ') : trimmed,
      isRawPath: true,
    }
  }
  return {
    label: EXISTING_LABEL_ALIASES[trimmed] ?? trimmed,
    isRawPath: false,
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

const TREND_DETAIL_COLUMNS: ColumnsType<{ date: string; count: number }> = [
  {
    title: '日期',
    dataIndex: 'date',
    render: (v: string) => (
      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>
    ),
  },
  {
    title: '活跃请求次数',
    dataIndex: 'count',
    align: 'right',
    sorter: (a, b) => a.count - b.count,
    render: (v: number) => (
      <span style={{ fontVariantNumeric: 'tabular-nums' }}>
        {v.toLocaleString()}
      </span>
    ),
  },
]

const DailyTrendChart = memo(function DailyTrendChart({
  data,
  days,
}: {
  data: Array<{ date: string; count: number }>
  days: PeriodDays
}) {
  const ct = useChartTheme()
  const axisProps = useMemo(() => rechartsAxisProps(ct), [ct])
  const gridProps = useMemo(() => rechartsGridProps(ct), [ct])
  const tooltipProps = useMemo(() => rechartsTooltipProps(ct), [ct])
  const reduceMotion = useMemo(() => prefersReducedMotion(), [])
  const totalInRange = useMemo(
    () => data.reduce((acc, item) => acc + item.count, 0),
    [data],
  )

  if (!data.length) {
    return (
      <div className="ws-empty-state">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />
      </div>
    )
  }

  const minTickGap = days >= 60 ? 44 : days >= 20 ? 30 : 16

  return (
    <div
      className="user-stats-chart-wrap"
      role="img"
      aria-label={`近 ${days} 天每日活跃请求趋势图，累计 ${totalInRange.toLocaleString()} 次请求`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 16, left: -12, bottom: 2 }}>
          <defs>
            <linearGradient id="userStatsTrendGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={ct.primary} stopOpacity={ct.isDark ? 0.34 : 0.24} />
              <stop offset="95%" stopColor={ct.primary} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid {...gridProps} />
          <XAxis
            dataKey="date"
            {...axisProps}
            minTickGap={minTickGap}
            interval="preserveStartEnd"
            tickFormatter={(value: string) => (value.length >= 10 ? value.slice(5) : value)}
            fontSize={12}
          />
          <YAxis
            {...axisProps}
            allowDecimals={false}
            width={48}
            fontSize={12}
          />
          <RechartsTooltip
            {...tooltipProps}
            labelFormatter={(label) => `日期：${String(label)}`}
            formatter={(value) => [`${Number(value).toLocaleString()} 次`, '活跃请求']}
          />
          <Area
            type="monotone"
            dataKey="count"
            name="活跃请求"
            stroke={ct.primary}
            strokeWidth={2}
            fill="url(#userStatsTrendGradient)"
            dot={days <= 7 ? { r: 3, fill: ct.primary, strokeWidth: 0 } : false}
            activeDot={{ r: 5, fill: ct.primary, stroke: ct.surface, strokeWidth: 2 }}
            isAnimationActive={!reduceMotion}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
})

function UserStats() {
  const [days, setDays] = useState<PeriodDays>(30)
  const [trendMode, setTrendMode] = useState<TrendViewMode>('chart')
  const [userSearch, setUserSearch] = useState('')

  const { data: currentUser } = useCurrentUser()
  const isSuperAdmin = currentUser?.role === 'super_admin'

  const loginQuery = useQuery({
    queryKey: ['user-stats', 'login', days],
    queryFn: () => getLoginStats(days),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  })

  const usageQuery = useQuery({
    queryKey: ['user-stats', 'feature-usage', days],
    queryFn: () => getFeatureUsageStats(days),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  })

  const loginStats = loginQuery.data
  const usageStats = usageQuery.data
  const isFetching = loginQuery.isFetching || usageQuery.isFetching
  const hasError = loginQuery.isError || usageQuery.isError

  const errorDetail = useMemo(() => {
    const err = loginQuery.error ?? usageQuery.error
    return responseErrorText(err) || errorText(err) || '请稍后重试'
  }, [loginQuery.error, usageQuery.error])

  const refetchLogin = loginQuery.refetch
  const refetchUsage = usageQuery.refetch
  const handleRefresh = useCallback(() => {
    void refetchLogin()
    void refetchUsage()
  }, [refetchLogin, refetchUsage])

  const trendData = useMemo(
    () => usageStats?.daily_trend ?? loginStats?.login_trend ?? [],
    [usageStats?.daily_trend, loginStats?.login_trend],
  )

  const reversedTrendData = useMemo(
    () => [...trendData].reverse(),
    [trendData],
  )

  const trendSummary = useMemo(() => {
    if (!trendData.length) return { avg: 0, peak: 0 }
    const sum = trendData.reduce((acc, item) => acc + item.count, 0)
    const peak = Math.max(...trendData.map((item) => item.count))
    return { avg: Math.round(sum / trendData.length), peak }
  }, [trendData])

  const normalizedFeatures: NormalizedFeatureRow[] = useMemo(() => {
    const raw = usageStats?.feature_ranking ?? []
    if (!raw.length) return []
    const bucket = new Map<string, { count: number; rawPaths: Set<string> }>()
    for (const item of raw) {
      const { label, isRawPath } = normalizeFeatureLabel(item.feature_name)
      const prev = bucket.get(label) ?? { count: 0, rawPaths: new Set<string>() }
      prev.count += item.count
      if (isRawPath) prev.rawPaths.add(item.feature_name)
      bucket.set(label, prev)
    }
    const denominator =
      usageStats?.total_requests ||
      Array.from(bucket.values()).reduce((sum, entry) => sum + entry.count, 0) ||
      1
    return Array.from(bucket.entries())
      .map(([label, entry]) => ({
        key: label,
        label,
        count: entry.count,
        share: (entry.count / denominator) * 100,
        rawPaths: Array.from(entry.rawPaths),
      }))
      .sort((a, b) => b.count - a.count)
  }, [usageStats])

  const rankedUsers: RankedUserRow[] = useMemo(() => {
    const source =
      usageStats?.user_activity_ranking?.length
        ? usageStats.user_activity_ranking
        : (loginStats?.top_users_by_login_count ?? []).map((u) => ({
            user_id: u.user_id,
            username: u.username,
            count: u.login_count,
          }))
    if (!source.length) return []
    const denominator =
      usageStats?.total_requests ||
      source.reduce((sum, u) => sum + u.count, 0) ||
      1
    return source.map((u, idx) => ({
      rank: idx + 1,
      user_id: u.user_id,
      username: u.username,
      count: u.count,
      share: (u.count / denominator) * 100,
    }))
  }, [usageStats, loginStats])

  const filteredUsers = useMemo(() => {
    const keyword = userSearch.trim().toLowerCase()
    if (!keyword) return rankedUsers
    return rankedUsers.filter((u) => u.username.toLowerCase().includes(keyword))
  }, [rankedUsers, userSearch])

  const featureColumns: ColumnsType<NormalizedFeatureRow> = useMemo(
    () => [
      {
        title: '功能模块',
        dataIndex: 'label',
        ellipsis: true,
        render: (label: string, record) =>
          record.rawPaths.length > 0 ? (
            <Tooltip
              title={
                <div style={{ whiteSpace: 'pre-wrap' }}>
                  {record.rawPaths.join('\n')}
                </div>
              }
            >
              <span className="user-stats-feature-label user-stats-feature-label--mapped">
                {label}
              </span>
            </Tooltip>
          ) : (
            <span className="user-stats-feature-label">{label}</span>
          ),
      },
      {
        title: '占比',
        dataIndex: 'share',
        width: 140,
        render: (share: number) => (
          <div className="user-stats-bar-cell">
            <div className="user-stats-bar-track" aria-hidden="true">
              <div
                className="user-stats-bar-fill"
                style={{ width: `${Math.min(Math.max(share, 2), 100)}%` }}
              />
            </div>
            <span className="user-stats-bar-pct">{share.toFixed(1)}%</span>
          </div>
        ),
      },
      {
        title: '次数',
        dataIndex: 'count',
        width: 88,
        align: 'right',
        sorter: (a, b) => a.count - b.count,
        render: (v: number) => (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            {v.toLocaleString()}
          </span>
        ),
      },
    ],
    [],
  )

  const userColumns: ColumnsType<RankedUserRow> = useMemo(
    () => [
      {
        title: '排名',
        dataIndex: 'rank',
        width: 72,
        render: (rank: number) => (
          <span
            className={`user-stats-rank${rank <= 3 ? ' user-stats-rank--top' : ''}`}
          >
            {rank}
          </span>
        ),
      },
      {
        title: '成员',
        dataIndex: 'username',
        render: (username: string) =>
          isSuperAdmin ? (
            <Link
              to={`/admin/users?q=${encodeURIComponent(username)}`}
              className="user-stats-member-link"
            >
              <span>{username}</span>
              <ArrowRightOutlined style={{ fontSize: 11 }} />
            </Link>
          ) : (
            <Text strong style={{ color: 'var(--text-primary)' }}>
              {username}
            </Text>
          ),
      },
      {
        title: '活跃占比',
        dataIndex: 'share',
        width: 240,
        render: (share: number) => (
          <div className="user-stats-bar-cell">
            <div className="user-stats-bar-track" aria-hidden="true">
              <div
                className="user-stats-bar-fill"
                style={{ width: `${Math.min(Math.max(share, 2), 100)}%` }}
              />
            </div>
            <span className="user-stats-bar-pct">{share.toFixed(1)}%</span>
          </div>
        ),
      },
      {
        title: '操作次数',
        dataIndex: 'count',
        width: 120,
        align: 'right',
        sorter: (a, b) => a.count - b.count,
        render: (v: number) => (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            {v.toLocaleString()}
          </span>
        ),
      },
    ],
    [isSuperAdmin],
  )

  return (
    <div className="stripe-page-container ws-container-scope ws-stack">
      <div className="stripe-page-header" style={{ marginBottom: 0 }}>
        <Title level={3} className="stripe-page-title">
          <BarChartOutlined className="stripe-page-icon" />
          使用统计
        </Title>
      </div>

      {/* 周期筛选命令栏 */}
      <div
        className="ws-command-bar ws-command-bar--subtle"
        role="toolbar"
        aria-label="统计周期筛选"
      >
        <div className="ws-command-bar__start">
          <Segmented<PeriodDays>
            aria-label="统计周期"
            value={days}
            onChange={setDays}
            options={[
              { label: '近 7 天', value: 7 },
              { label: '近 30 天', value: 30 },
              { label: '近 90 天', value: 90 },
            ]}
          />
        </div>
        <div className="ws-command-bar__end">
          {usageStats && (
            <Tag
              bordered={false}
              color="blue"
              style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
            >
              近 {days} 天总请求 {usageStats.total_requests.toLocaleString()} 次
            </Tag>
          )}
          <Button
            icon={<ReloadOutlined spin={isFetching} />}
            onClick={handleRefresh}
          >
            刷新
          </Button>
        </div>
      </div>

      {hasError && (
        <Alert
          type="error"
          showIcon
          message="统计数据加载失败"
          description={errorDetail}
          action={
            <Button size="small" onClick={handleRefresh}>
              重试
            </Button>
          }
        />
      )}

      {/* 4 列活跃指标带 */}
      <section
        className="ws-kpi-band ws-kpi-band--cols-4"
        style={{ position: 'relative' }}
        aria-label="成员活跃核心指标"
        aria-busy={loginQuery.isFetching}
      >
        {loginQuery.isFetching && loginStats && (
          <RefreshProgress label="正在刷新活跃指标" />
        )}
        <Statistic
          title="总成员数"
          value={loginStats?.total_users ?? '-'}
          prefix={<UserOutlined style={{ color: 'var(--brand-600)' }} />}
          valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="今日活跃"
          value={loginStats?.active_users_today ?? '-'}
          prefix={<LoginOutlined style={{ color: 'var(--status-success)' }} />}
          valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="7 日活跃"
          value={loginStats?.active_users_7days ?? '-'}
          prefix={<RiseOutlined style={{ color: 'var(--brand-600)' }} />}
          valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="30 日活跃"
          value={loginStats?.active_users_30days ?? '-'}
          prefix={<RiseOutlined style={{ color: 'var(--brand-600)' }} />}
          valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
        />
      </section>

      {/* Top Row: 每日活跃趋势 + 功能模块使用排行 */}
      <div className="ws-bento-7-5">
        <section
          className="ws-section-card"
          style={{ position: 'relative' }}
          aria-label="每日活跃趋势"
          aria-busy={isFetching}
        >
          {isFetching && trendData.length > 0 && (
            <RefreshProgress label="正在刷新活跃趋势" />
          )}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">每日活跃趋势</div>
            </div>
            <div className="ws-section-actions">
              {trendData.length > 0 && (
                <div className="user-stats-summary-pills">
                  <span className="user-stats-pill">
                    日均 <strong>{trendSummary.avg.toLocaleString()}</strong>
                  </span>
                  <span className="user-stats-pill">
                    峰值 <strong>{trendSummary.peak.toLocaleString()}</strong>
                  </span>
                </div>
              )}
              <Segmented<TrendViewMode>
                size="small"
                value={trendMode}
                onChange={setTrendMode}
                options={[
                  { label: '图表', value: 'chart' },
                  { label: '明细', value: 'table' },
                ]}
              />
            </div>
          </div>
          <div className="ws-section-body">
            {(loginQuery.isLoading && usageQuery.isLoading) && trendData.length === 0 ? (
              <LoadingState label="正在加载每日活跃趋势..." />
            ) : trendMode === 'chart' ? (
              <DailyTrendChart data={trendData} days={days} />
            ) : (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="每日活跃趋势明细表">
                <Table
                  size="small"
                  rowKey="date"
                  dataSource={reversedTrendData}
                  pagination={
                    trendData.length > 8
                      ? { pageSize: 8, showSizeChanger: false }
                      : false
                  }
                  columns={TREND_DETAIL_COLUMNS}
                />
              </div>
            )}
          </div>
        </section>

        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-label="功能模块使用排行"
          aria-busy={usageQuery.isFetching}
        >
          {usageQuery.isFetching && !!usageStats && (
            <RefreshProgress label="正在刷新功能模块排行" />
          )}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">功能模块使用排行</div>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontSize: 12 }}>
                近 {days} 天
              </Text>
            </div>
          </div>
          <div className="ws-section-body">
            {usageQuery.isLoading && !usageStats ? (
              <LoadingState label="正在加载功能模块排行..." />
            ) : (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="功能模块使用排行表">
                <Table<NormalizedFeatureRow>
                  dataSource={normalizedFeatures}
                  rowKey="key"
                  size="small"
                  columns={featureColumns}
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="暂无功能使用数据"
                      />
                    ),
                  }}
                  pagination={
                    normalizedFeatures.length > 8
                      ? { pageSize: 8, showSizeChanger: false }
                      : false
                  }
                  scroll={normalizedFeatures.length > 0 ? { x: 340 } : undefined}
                />
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Bottom Row: 用户活跃排行（唯一榜单，无重复） */}
      <section
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
        aria-label="用户活跃排行"
        aria-busy={usageQuery.isFetching}
      >
        {usageQuery.isFetching && !!usageStats && (
          <RefreshProgress label="正在刷新用户活跃排行" />
        )}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">
              用户活跃排行
              {rankedUsers.length > 0 && (
                <Tag
                  bordered={false}
                  style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
                >
                  Top {rankedUsers.length}
                </Tag>
              )}
            </div>
          </div>
          <div className="ws-section-actions">
            <Input.Search
              allowClear
              size="small"
              placeholder="筛选成员"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              style={{ width: 180 }}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              近 {days} 天
            </Text>
          </div>
        </div>
        <div className="ws-section-body">
          {usageQuery.isLoading && !usageStats && loginQuery.isLoading && !loginStats ? (
            <LoadingState label="正在加载用户活跃排行..." />
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="用户活跃排行表">
              <Table<RankedUserRow>
                dataSource={filteredUsers}
                rowKey="user_id"
                size="small"
                columns={userColumns}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        userSearch.trim() ? '未找到匹配成员' : '暂无活跃成员数据'
                      }
                    />
                  ),
                }}
                pagination={
                  filteredUsers.length > 10
                    ? {
                        pageSize: 10,
                        showSizeChanger: false,
                        showTotal: (total) => `共 ${total} 位活跃成员`,
                      }
                    : false
                }
                scroll={filteredUsers.length > 0 ? { x: 520 } : undefined}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

export default UserStats
