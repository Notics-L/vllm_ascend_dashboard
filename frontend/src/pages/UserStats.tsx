import { memo, useCallback, useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Empty,
  Input,
  Segmented,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  ArrowRightOutlined,
  LoginOutlined,
  ReloadOutlined,
  RiseOutlined,
  UserOutlined,
} from '@ant-design/icons'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { getFeatureUsageStats, getLoginStats } from '../services/auth'
import { usePermissions } from '../hooks/usePermissions'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import {
  rechartsAxisProps,
  rechartsGridProps,
  rechartsTooltipProps,
  useChartTheme,
} from '../components/charts/chartTheme'
import { BulletTrack, SegmentedRatioBar, type SegmentedRatioSegment } from '../components/charts/primitives'
import { errorText, responseErrorText } from '../utils/requestError'
import './UserStats.css'

const { Text } = Typography

type PeriodDays = 7 | 30 | 90
type TrendViewMode = 'chart' | 'table'
type TrendMetric = 'requests' | 'logins'

interface EnrichedTrendPoint {
  date: string
  count: number
  rollingAvg: number
}

interface NormalizedFeatureRow {
  key: string
  label: string
  count: number
  share: number
  relativeWidth: number
  rawPaths: string[]
}

interface RankedUserRow {
  rank: number
  user_id: number
  username: string
  count: number
  share: number
  relativeWidth: number
}

const API_PREFIX_LABELS: Array<[string, string]> = [
  ['/api/v1/system/config', '系统配置'],
  ['/api/v1/daily-pipeline', 'Daily 冒烟'],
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
  ['/api/v1/ci', 'Nightly 冒烟'],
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
  CI看板: 'Nightly 冒烟',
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

function isWeekendDate(dateStr: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr)
  if (!match) return false
  const dow = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getDay()
  return dow === 0 || dow === 6
}

function computeWeekendBands(data: Array<{ date: string }>): Array<{ x1: string; x2: string }> {
  const bands: Array<{ x1: string; x2: string }> = []
  let startIdx: number | null = null
  for (let i = 0; i < data.length; i += 1) {
    if (isWeekendDate(data[i].date)) {
      if (startIdx === null) startIdx = i
    } else if (startIdx !== null) {
      if (i - 1 > startIdx) {
        bands.push({ x1: data[startIdx].date, x2: data[i - 1].date })
      }
      startIdx = null
    }
  }
  if (startIdx !== null && data.length - 1 > startIdx) {
    bands.push({ x1: data[startIdx].date, x2: data[data.length - 1].date })
  }
  return bands
}

function enrichTrendWithRolling(raw: Array<{ date: string; count: number }>): EnrichedTrendPoint[] {
  let windowSum = 0
  return raw.map((item, idx) => {
    windowSum += item.count
    if (idx >= 7) {
      windowSum -= raw[idx - 7].count
    }
    const windowSize = Math.min(idx + 1, 7)
    return {
      date: item.date,
      count: item.count,
      rollingAvg: Number((windowSum / windowSize).toFixed(1)),
    }
  })
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

const TopFiveSummaryBar = memo(function TopFiveSummaryBar({
  items,
  denominator,
  seriesColors,
  neutralColor,
  ariaLabel,
}: {
  items: Array<{ key: string; label: string; count: number; share: number }>
  denominator: number
  seriesColors: string[]
  neutralColor: string
  ariaLabel: string
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)

  const { segments, topFiveShare } = useMemo(() => {
    if (!items.length || denominator <= 0) {
      return { segments: [] as SegmentedRatioSegment[], topFiveShare: 0 }
    }
    const topFive = items.slice(0, 5)
    const topFiveSum = topFive.reduce((acc, item) => acc + item.count, 0)
    const remainder = Math.max(0, denominator - topFiveSum)
    const segs: SegmentedRatioSegment[] = topFive.map((item, idx) => ({
      key: item.key,
      label: item.label,
      value: item.count,
      color: seriesColors[idx % seriesColors.length],
      title: `${item.label}: ${item.count.toLocaleString()} (${item.share.toFixed(1)}%)`,
    }))
    if (remainder > 0) {
      const otherShare = Math.max(0, (remainder / denominator) * 100)
      segs.push({
        key: '__other__',
        label: '其他',
        value: remainder,
        color: neutralColor,
        tone: 'neutral',
        title: `其他: ${remainder.toLocaleString()} (${otherShare.toFixed(1)}%)`,
      })
    }
    return {
      segments: segs,
      topFiveShare: Math.min(100, (topFiveSum / denominator) * 100),
    }
  }, [items, denominator, seriesColors, neutralColor])

  if (!segments.length) return null

  return (
    <div className="user-stats-ratio-summary">
      <div className="user-stats-ratio-summary__head">
        <span>Top {Math.min(items.length, 5)} 占比分布</span>
        <span className="user-stats-ratio-summary__total">
          累计 {topFiveShare.toFixed(1)}%
        </span>
      </div>
      <SegmentedRatioBar
        segments={segments}
        height={20}
        activeKey={hoveredKey}
        onHover={setHoveredKey}
        ariaLabel={ariaLabel}
      />
      <div className="user-stats-ratio-legend">
        {segments.map((seg) => {
          const pct = denominator > 0 ? (seg.value / denominator) * 100 : 0
          const isDimmed = hoveredKey !== null && hoveredKey !== seg.key
          return (
            <span
              key={seg.key}
              className={`user-stats-ratio-legend__item${isDimmed ? ' is-dimmed' : ''}`}
              title={seg.title}
              onMouseEnter={() => setHoveredKey(seg.key)}
              onMouseLeave={() => setHoveredKey(null)}
            >
              <span
                className="user-stats-ratio-legend__dot"
                style={{ backgroundColor: seg.color }}
                aria-hidden="true"
              />
              <span className="user-stats-ratio-legend__name">{seg.label}</span>
              <span className="user-stats-ratio-legend__pct">{pct.toFixed(1)}%</span>
            </span>
          )
        })}
      </div>
    </div>
  )
})

const DailyTrendChart = memo(function DailyTrendChart({
  data,
  days,
  average,
  metric,
}: {
  data: EnrichedTrendPoint[]
  days: PeriodDays
  average: number
  metric: TrendMetric
}) {
  const ct = useChartTheme()
  const rawGradId = useId()
  const gradId = `userStatsTrendGrad-${rawGradId.replace(/:/g, '')}`
  const axisProps = useMemo(() => rechartsAxisProps(ct), [ct])
  const gridProps = useMemo(() => rechartsGridProps(ct), [ct])
  const tooltipProps = useMemo(() => rechartsTooltipProps(ct), [ct])
  const reduceMotion = useMemo(() => prefersReducedMotion(), [])
  const weekendBands = useMemo(() => computeWeekendBands(data), [data])
  const totalInRange = useMemo(
    () => data.reduce((acc, item) => acc + item.count, 0),
    [data],
  )

  const metricLabel = metric === 'logins' ? '登录人次' : '活跃请求'
  const metricUnit = metric === 'logins' ? '人次' : '次'
  const rollingColor = ct.series[1] ?? ct.success

  if (!data.length) {
    return (
      <div className="ws-empty-state">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={metric === 'logins' ? '暂无登录人次趋势数据' : '暂无活跃请求趋势数据'}
        />
      </div>
    )
  }

  const minTickGap = days >= 60 ? 44 : days >= 20 ? 30 : 16

  return (
    <div>
      <div className="user-stats-chart-legend" aria-hidden="true">
        <span className="user-stats-chart-legend__item">
          <span
            className="user-stats-chart-legend__swatch user-stats-chart-legend__swatch--area"
            style={{ backgroundColor: ct.primary }}
          />
          <span>当日{metricLabel}</span>
        </span>
        <span className="user-stats-chart-legend__item">
          <span
            className="user-stats-chart-legend__swatch user-stats-chart-legend__swatch--rolling"
            style={{ borderTopColor: rollingColor }}
          />
          <span>7 日移动均值</span>
        </span>
        {average > 0 && (
          <span className="user-stats-chart-legend__item">
            <span
              className="user-stats-chart-legend__swatch user-stats-chart-legend__swatch--avg"
              style={{ borderTopColor: ct.info }}
            />
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              区间均值 {average.toLocaleString()}
            </span>
          </span>
        )}
        {weekendBands.length > 0 && (
          <span className="user-stats-chart-legend__item">
            <span className="user-stats-chart-legend__swatch user-stats-chart-legend__swatch--weekend" />
            <span>周末</span>
          </span>
        )}
      </div>
      <div
        className="user-stats-chart-wrap"
        role="img"
        aria-label={`近 ${days} 天每日${metricLabel}趋势图，累计 ${totalInRange.toLocaleString()} ${metricUnit}，日均 ${average.toLocaleString()} ${metricUnit}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 12, right: 16, left: -12, bottom: 2 }}>
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={ct.primary} stopOpacity={ct.isDark ? 0.34 : 0.24} />
                <stop offset="95%" stopColor={ct.primary} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid {...gridProps} />
            {weekendBands.map((band) => (
              <ReferenceArea
                key={band.x1}
                x1={band.x1}
                x2={band.x2}
                fill={ct.isDark ? 'rgba(148, 163, 184, 0.10)' : 'rgba(100, 116, 139, 0.08)'}
                strokeOpacity={0}
                ifOverflow="hidden"
              />
            ))}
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
              labelFormatter={(label) => {
                const text = String(label)
                return isWeekendDate(text) ? `日期：${text}（周末）` : `日期：${text}`
              }}
              formatter={(value, name) => [
                `${Number(value).toLocaleString()} ${metricUnit}`,
                String(name),
              ]}
            />
            {average > 0 && (
              <ReferenceLine
                y={average}
                stroke={ct.info}
                strokeDasharray="4 4"
                strokeWidth={1.5}
                label={{
                  value: `均值 ${average.toLocaleString()}`,
                  position: 'insideTopRight',
                  fill: ct.info,
                  fontSize: 11,
                }}
              />
            )}
            <Area
              type="monotone"
              dataKey="count"
              name={metricLabel}
              stroke={ct.primary}
              strokeWidth={2}
              fill={`url(#${gradId})`}
              dot={days <= 7 ? { r: 3, fill: ct.primary, strokeWidth: 0 } : false}
              activeDot={{ r: 5, fill: ct.primary, stroke: ct.surface, strokeWidth: 2 }}
              isAnimationActive={!reduceMotion}
            />
            <Line
              type="monotone"
              dataKey="rollingAvg"
              name="7 日移动均值"
              stroke={rollingColor}
              strokeWidth={1.75}
              strokeDasharray="4 3"
              dot={false}
              activeDot={{ r: 3.5, fill: rollingColor, stroke: ct.surface, strokeWidth: 1.5 }}
              isAnimationActive={!reduceMotion}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
})

function UserStats() {
  const [days, setDays] = useState<PeriodDays>(30)
  const [trendMode, setTrendMode] = useState<TrendViewMode>('chart')
  const [trendMetric, setTrendMetric] = useState<TrendMetric>('requests')
  const [userSearch, setUserSearch] = useState('')
  const ct = useChartTheme()

  const can = usePermissions()
  const canViewUsers = can('iam.user.read')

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

  const requestTrendRaw = useMemo(
    () => usageStats?.daily_trend ?? [],
    [usageStats?.daily_trend],
  )
  const loginTrendRaw = useMemo(
    () => loginStats?.login_trend ?? [],
    [loginStats?.login_trend],
  )
  const activeTrendRaw = useMemo(() => {
    if (trendMetric === 'logins') return loginTrendRaw
    if (requestTrendRaw.length > 0) return requestTrendRaw
    return usageStats ? [] : loginTrendRaw
  }, [trendMetric, requestTrendRaw, loginTrendRaw, usageStats])

  const trendData = useMemo(
    () => enrichTrendWithRolling(activeTrendRaw),
    [activeTrendRaw],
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

  const trendDetailColumns: ColumnsType<EnrichedTrendPoint> = useMemo(
    () => [
      {
        title: '日期',
        dataIndex: 'date',
        render: (v: string) => (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>
        ),
      },
      {
        title: trendMetric === 'logins' ? '登录人次' : '活跃请求次数',
        dataIndex: 'count',
        align: 'right',
        sorter: (a, b) => a.count - b.count,
        render: (v: number) => (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            {v.toLocaleString()}
          </span>
        ),
      },
      {
        title: '7 日移动均值',
        dataIndex: 'rollingAvg',
        align: 'right',
        sorter: (a, b) => a.rollingAvg - b.rollingAvg,
        render: (v: number) => (
          <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-secondary)' }}>
            {v.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
          </span>
        ),
      },
    ],
    [trendMetric],
  )

  const { normalizedFeatures, featureDenominator } = useMemo(() => {
    const raw = usageStats?.feature_ranking ?? []
    if (!raw.length) {
      return { normalizedFeatures: [] as NormalizedFeatureRow[], featureDenominator: 0 }
    }
    const bucket = new Map<string, { count: number; rawPaths: Set<string> }>()
    for (const item of raw) {
      const { label, isRawPath } = normalizeFeatureLabel(item.feature_name)
      const prev = bucket.get(label) ?? { count: 0, rawPaths: new Set<string>() }
      prev.count += item.count
      if (isRawPath) prev.rawPaths.add(item.feature_name)
      bucket.set(label, prev)
    }
    const entriesSum = Array.from(bucket.values()).reduce((sum, entry) => sum + entry.count, 0)
    const denominator = usageStats?.total_requests || entriesSum || 1
    const sorted = Array.from(bucket.entries()).sort((a, b) => b[1].count - a[1].count)
    const maxCount = sorted[0]?.[1].count || 1
    const rows: NormalizedFeatureRow[] = sorted.map(([label, entry]) => ({
      key: label,
      label,
      count: entry.count,
      share: (entry.count / denominator) * 100,
      relativeWidth: Math.min(100, Math.max((entry.count / maxCount) * 100, entry.count > 0 ? 3 : 0)),
      rawPaths: Array.from(entry.rawPaths),
    }))
    return { normalizedFeatures: rows, featureDenominator: denominator }
  }, [usageStats])

  const { rankedUsers, userDenominator } = useMemo(() => {
    const source =
      usageStats?.user_activity_ranking?.length
        ? usageStats.user_activity_ranking
        : (loginStats?.top_users_by_login_count ?? []).map((u) => ({
            user_id: u.user_id,
            username: u.username,
            count: u.login_count,
          }))
    if (!source.length) {
      return { rankedUsers: [] as RankedUserRow[], userDenominator: 0 }
    }
    const sourceSum = source.reduce((sum, u) => sum + u.count, 0)
    const denominator = usageStats?.total_requests || sourceSum || 1
    const maxCount = Math.max(...source.map((u) => u.count), 1)
    const rows: RankedUserRow[] = source.map((u, idx) => ({
      rank: idx + 1,
      user_id: u.user_id,
      username: u.username,
      count: u.count,
      share: (u.count / denominator) * 100,
      relativeWidth: Math.min(100, Math.max((u.count / maxCount) * 100, u.count > 0 ? 3 : 0)),
    }))
    return { rankedUsers: rows, userDenominator: denominator }
  }, [usageStats, loginStats])

  const filteredUsers = useMemo(() => {
    const keyword = userSearch.trim().toLowerCase()
    if (!keyword) return rankedUsers
    return rankedUsers.filter((u) => u.username.toLowerCase().includes(keyword))
  }, [rankedUsers, userSearch])

  const kpiPenetration = useMemo(() => {
    const total = loginStats?.total_users ?? 0
    const calcPct = (count?: number) => {
      if (!loginStats || total <= 0 || count === undefined) return null
      return Math.min(100, Math.max(0, (count / total) * 100))
    }
    return {
      total,
      todayPct: calcPct(loginStats?.active_users_today),
      sevenDayPct: calcPct(loginStats?.active_users_7days),
      thirtyDayPct: calcPct(loginStats?.active_users_30days),
    }
  }, [loginStats])

  const featureSummaryItems = useMemo(
    () =>
      normalizedFeatures.map((item) => ({
        key: item.key,
        label: item.label,
        count: item.count,
        share: item.share,
      })),
    [normalizedFeatures],
  )

  const userSummaryItems = useMemo(
    () =>
      rankedUsers.map((item) => ({
        key: String(item.user_id),
        label: item.username,
        count: item.count,
        share: item.share,
      })),
    [rankedUsers],
  )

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
        width: 148,
        render: (share: number, record) => (
          <div className="user-stats-bar-cell">
            <div className="user-stats-bar-track" aria-hidden="true">
              <div
                className="user-stats-bar-fill"
                style={{ width: `${record.relativeWidth}%` }}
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
          canViewUsers ? (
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
        render: (share: number, record) => (
          <div className="user-stats-bar-cell">
            <div className="user-stats-bar-track" aria-hidden="true">
              <div
                className="user-stats-bar-fill"
                style={{ width: `${record.relativeWidth}%` }}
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
    [canViewUsers],
  )

  return (
    <div className="stripe-page-container ws-container-scope ws-stack">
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

      {/* 4 列活跃指标带（渗透率微条） */}
      <section
        className="ws-kpi-band ws-kpi-band--cols-4"
        style={{ position: 'relative' }}
        aria-label="成员活跃核心指标"
        aria-busy={loginQuery.isFetching}
      >
        {loginQuery.isFetching && loginStats && (
          <RefreshProgress label="正在刷新活跃指标" />
        )}
        <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <UserOutlined style={{ color: 'var(--brand-600)' }} aria-hidden="true" />
            <span>总成员数</span>
          </span>
          <span className="ws-kpi-value">
            {loginStats ? loginStats.total_users.toLocaleString() : '-'}
          </span>
          <span className="ws-kpi-meta">
            近 {days} 天上榜活跃 {rankedUsers.length} 人
          </span>
        </div>

        <div className="ws-kpi-item ws-kpi-item--success ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <LoginOutlined style={{ color: 'var(--success-fill)' }} aria-hidden="true" />
            <span>今日活跃</span>
          </span>
          <span className="ws-kpi-value">
            {loginStats ? loginStats.active_users_today.toLocaleString() : '-'}
          </span>
          <div className="user-stats-kpi-penetration">
            <div className="user-stats-kpi-penetration__row">
              <span>成员渗透率</span>
              <span className="user-stats-kpi-penetration__pct">
                {kpiPenetration.todayPct !== null ? `${kpiPenetration.todayPct.toFixed(1)}%` : '—'}
              </span>
            </div>
            <BulletTrack
              value={kpiPenetration.todayPct ?? 0}
              max={100}
              tone="success"
              height={6}
              ariaLabel={`今日活跃成员渗透率 ${kpiPenetration.todayPct !== null ? `${kpiPenetration.todayPct.toFixed(1)}%` : '暂无数据'}`}
            />
          </div>
        </div>

        <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <RiseOutlined style={{ color: 'var(--brand-600)' }} aria-hidden="true" />
            <span>7 日活跃</span>
          </span>
          <span className="ws-kpi-value">
            {loginStats ? loginStats.active_users_7days.toLocaleString() : '-'}
          </span>
          <div className="user-stats-kpi-penetration">
            <div className="user-stats-kpi-penetration__row">
              <span>成员渗透率</span>
              <span className="user-stats-kpi-penetration__pct">
                {kpiPenetration.sevenDayPct !== null ? `${kpiPenetration.sevenDayPct.toFixed(1)}%` : '—'}
              </span>
            </div>
            <BulletTrack
              value={kpiPenetration.sevenDayPct ?? 0}
              max={100}
              tone="brand"
              height={6}
              ariaLabel={`7 日活跃成员渗透率 ${kpiPenetration.sevenDayPct !== null ? `${kpiPenetration.sevenDayPct.toFixed(1)}%` : '暂无数据'}`}
            />
          </div>
        </div>

        <div className="ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <RiseOutlined style={{ color: 'var(--info-fill)' }} aria-hidden="true" />
            <span>30 日活跃</span>
          </span>
          <span className="ws-kpi-value">
            {loginStats ? loginStats.active_users_30days.toLocaleString() : '-'}
          </span>
          <div className="user-stats-kpi-penetration">
            <div className="user-stats-kpi-penetration__row">
              <span>成员渗透率</span>
              <span className="user-stats-kpi-penetration__pct">
                {kpiPenetration.thirtyDayPct !== null ? `${kpiPenetration.thirtyDayPct.toFixed(1)}%` : '—'}
              </span>
            </div>
            <BulletTrack
              value={kpiPenetration.thirtyDayPct ?? 0}
              max={100}
              tone="info"
              height={6}
              ariaLabel={`30 日活跃成员渗透率 ${kpiPenetration.thirtyDayPct !== null ? `${kpiPenetration.thirtyDayPct.toFixed(1)}%` : '暂无数据'}`}
            />
          </div>
        </div>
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
              <Segmented<TrendMetric>
                size="small"
                aria-label="趋势指标切换"
                value={trendMetric}
                onChange={setTrendMetric}
                options={[
                  { label: '活跃请求', value: 'requests' },
                  { label: '登录人次', value: 'logins' },
                ]}
              />
              <Segmented<TrendViewMode>
                size="small"
                aria-label="趋势展示方式"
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
              <DailyTrendChart
                data={trendData}
                days={days}
                average={trendSummary.avg}
                metric={trendMetric}
              />
            ) : (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="每日活跃趋势明细表">
                <Table<EnrichedTrendPoint>
                  size="small"
                  rowKey="date"
                  dataSource={reversedTrendData}
                  pagination={
                    trendData.length > 8
                      ? { pageSize: 8, showSizeChanger: false }
                      : false
                  }
                  columns={trendDetailColumns}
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
              <>
                <TopFiveSummaryBar
                  items={featureSummaryItems}
                  denominator={featureDenominator}
                  seriesColors={ct.series}
                  neutralColor={ct.neutral}
                  ariaLabel="功能模块 Top 5 占比分布条"
                />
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
              </>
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
            <>
              <TopFiveSummaryBar
                items={userSummaryItems}
                denominator={userDenominator}
                seriesColors={ct.series}
                neutralColor={ct.neutral}
                ariaLabel="活跃成员 Top 5 占比分布条"
              />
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
            </>
          )}
        </div>
      </section>
    </div>
  )
}

export default UserStats
