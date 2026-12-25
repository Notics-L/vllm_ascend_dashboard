import { useState, useEffect, useCallback } from 'react'
import { Button, Statistic, Typography, Select, Table, Tag, Empty } from 'antd'
import { UserOutlined, LoginOutlined, BarChartOutlined, RiseOutlined, ReloadOutlined } from '@ant-design/icons'
import { getLoginStats, getFeatureUsageStats, LoginStatsResponse, FeatureUsageStatsResponse } from '../services/auth'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'

const { Title, Text } = Typography

const TREND_BAR_MAX_HEIGHT = 120

function TrendChart({ data, max }: { data: Array<{ date: string; count: number }>; max: number }) {
  if (!data.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />
  }
  const safeMax = Math.max(max, 1)
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        gap: 4,
        padding: '12px 12px 10px',
        borderRadius: 'var(--radius-comfortable, 10px)',
        border: '1px solid var(--border-subtle)',
        background: 'var(--surface-subtle)',
      }}
    >
      {data.map((p) => {
        const barHeight = Math.max(Math.round((p.count / safeMax) * TREND_BAR_MAX_HEIGHT), 2)
        return (
          <div key={p.date} style={{ flex: 1, minWidth: 0, textAlign: 'center' }}>
            <div
              style={{
                height: TREND_BAR_MAX_HEIGHT,
                display: 'flex',
                alignItems: 'flex-end',
                borderBottom: '1px solid var(--border-subtle)',
                paddingBottom: 2,
              }}
            >
              <div
                style={{
                  width: '100%',
                  height: barHeight,
                  minHeight: 2,
                  background: 'linear-gradient(180deg, var(--brand-500), var(--brand-600))',
                  borderRadius: '4px 4px 2px 2px',
                  transition: 'opacity 0.2s ease',
                }}
              />
            </div>
            <div style={{ fontSize: 10, marginTop: 6, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>{p.date.slice(5)}</div>
            <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{p.count}</div>
          </div>
        )
      })}
    </div>
  )
}

function UserStats() {
  const [loginDays, setLoginDays] = useState(30)
  const [usageDays, setUsageDays] = useState(30)
  const [loginStats, setLoginStats] = useState<LoginStatsResponse | null>(null)
  const [usageStats, setUsageStats] = useState<FeatureUsageStatsResponse | null>(null)
  const [loadingLogin, setLoadingLogin] = useState(false)
  const [loadingUsage, setLoadingUsage] = useState(false)

  const dayOptions = [{ label: '最近7天', value: 7 }, { label: '最近30天', value: 30 }, { label: '最近90天', value: 90 }]

  const loadLogin = useCallback(async (d: number) => {
    setLoadingLogin(true)
    try {
      setLoginStats(await getLoginStats(d))
    } catch (e) {
      console.error('Login stats failed:', e)
    } finally {
      setLoadingLogin(false)
    }
  }, [])

  const loadUsage = useCallback(async (d: number) => {
    setLoadingUsage(true)
    try {
      setUsageStats(await getFeatureUsageStats(d))
    } catch (e) {
      console.error('Feature usage stats failed:', e)
    } finally {
      setLoadingUsage(false)
    }
  }, [])

  useEffect(() => {
    void loadLogin(loginDays)
  }, [loginDays, loadLogin])

  useEffect(() => {
    void loadUsage(usageDays)
  }, [usageDays, loadUsage])

  const topLoginUsers = loginStats?.top_users_by_login_count ?? []
  const featureRanking = usageStats?.feature_ranking ?? []
  const userActivityRanking = usageStats?.user_activity_ranking ?? []

  return (
    <div className="stripe-ci-page ws-container-scope ws-stack">
      <div className="stripe-page-header" style={{ marginBottom: 0 }}>
        <Title level={3} className="stripe-page-title">
          <BarChartOutlined style={{ marginRight: 8, color: 'var(--brand-600)' }} />用户统计
        </Title>
      </div>

      {/* 周期筛选命令栏 */}
      <div
        className="ws-command-bar ws-command-bar--subtle"
        role="toolbar"
        aria-label="统计周期筛选"
      >
        <div className="ws-command-bar__start">
          <div role="group" aria-label="活跃统计周期" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Text type="secondary">活跃周期:</Text>
            <Select
              aria-label="活跃统计周期"
              value={loginDays}
              onChange={setLoginDays}
              options={dayOptions}
              style={{ width: 120 }}
            />
          </div>
          <span className="ws-command-bar__divider" role="separator" aria-orientation="vertical" aria-hidden="true" />
          <div role="group" aria-label="功能使用周期" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Text type="secondary">功能使用周期:</Text>
            <Select
              aria-label="功能使用周期"
              value={usageDays}
              onChange={setUsageDays}
              options={dayOptions}
              style={{ width: 120 }}
            />
          </div>
        </div>
        <div className="ws-command-bar__end">
          {usageStats && (
            <Tag bordered={false} color="blue" style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>
              总请求次数 {usageStats.total_requests}
            </Tag>
          )}
          <Button
            icon={<ReloadOutlined spin={loadingLogin || loadingUsage} />}
            onClick={() => {
              void loadLogin(loginDays)
              void loadUsage(usageDays)
            }}
          >
            刷新
          </Button>
        </div>
      </div>

      {/* 4 列活跃指标带 */}
      <section
        className="ws-kpi-band ws-kpi-band--cols-4"
        style={{ position: 'relative' }}
        aria-label="用户活跃核心指标"
        aria-busy={loadingLogin}
      >
        {loadingLogin && loginStats && <RefreshProgress label="正在刷新活跃指标" />}
        <Statistic
          title="总用户数"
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
          title="7日活跃"
          value={loginStats?.active_users_7days ?? '-'}
          prefix={<RiseOutlined style={{ color: 'var(--brand-600)' }} />}
          valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="30日活跃"
          value={loginStats?.active_users_30days ?? '-'}
          prefix={<RiseOutlined style={{ color: 'var(--brand-600)' }} />}
          valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
        />
      </section>

      {/* 活跃趋势 + 活跃用户排行 */}
      <div className="ws-bento-7-5">
        <section
          className="ws-section-card"
          style={{ position: 'relative' }}
          aria-busy={loadingLogin}
        >
          {loadingLogin && loginStats && <RefreshProgress label="正在刷新活跃趋势" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">活跃趋势</div>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontSize: 12 }}>近 {loginDays} 天</Text>
            </div>
          </div>
          <div className="ws-section-body">
            {loadingLogin && !loginStats ? (
              <LoadingState label="正在加载活跃趋势..." />
            ) : loginStats ? (
              <TrendChart
                data={loginStats.login_trend}
                max={Math.max(...loginStats.login_trend.map((t) => t.count), 1)}
              />
            ) : (
              <div className="ws-empty-state">
                <Empty description="暂无活跃统计数据" />
              </div>
            )}
          </div>
        </section>

        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-busy={loadingLogin}
        >
          {loadingLogin && loginStats && <RefreshProgress label="正在刷新活跃用户排行" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">活跃用户排行</div>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontSize: 12 }}>近 {loginDays} 天</Text>
            </div>
          </div>
          <div className="ws-section-body">
            {loadingLogin && !loginStats ? (
              <LoadingState label="正在加载活跃用户排行..." />
            ) : loginStats ? (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="活跃用户排行表">
                <Table
                  dataSource={topLoginUsers}
                  rowKey="user_id"
                  size="small"
                  pagination={false}
                  scroll={topLoginUsers.length > 0 ? { x: 320 } : undefined}
                  columns={[
                    { title: '用户名', dataIndex: 'username' },
                    {
                      title: '活跃次数',
                      dataIndex: 'login_count',
                      align: 'right',
                      sorter: (a, b) => a.login_count - b.login_count,
                      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
                    },
                  ]}
                />
              </div>
            ) : (
              <div className="ws-empty-state">
                <Empty description="暂无活跃统计数据" />
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 功能使用排行 + 用户活跃排行：2 列 Bento */}
      <div className="ws-bento-2col">
        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-busy={loadingUsage}
        >
          {loadingUsage && usageStats && <RefreshProgress label="正在刷新功能使用排行" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">功能使用排行</div>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontSize: 12 }}>近 {usageDays} 天</Text>
            </div>
          </div>
          <div className="ws-section-body">
            {loadingUsage && !usageStats ? (
              <LoadingState label="正在加载功能使用排行..." />
            ) : usageStats ? (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="功能使用排行表">
                <Table
                  dataSource={featureRanking}
                  rowKey="feature_name"
                  size="small"
                  pagination={false}
                  scroll={featureRanking.length > 0 ? { x: 320 } : undefined}
                  columns={[
                    { title: '功能', dataIndex: 'feature_name', render: (n: string) => <Tag bordered={false} color="blue">{n}</Tag> },
                    {
                      title: '次数',
                      dataIndex: 'count',
                      align: 'right',
                      sorter: (a, b) => a.count - b.count,
                      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
                    },
                  ]}
                />
              </div>
            ) : (
              <div className="ws-empty-state">
                <Empty description="暂无功能使用数据" />
              </div>
            )}
          </div>
        </section>

        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-busy={loadingUsage}
        >
          {loadingUsage && usageStats && <RefreshProgress label="正在刷新用户活跃排行" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">用户活跃排行</div>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontSize: 12 }}>近 {usageDays} 天</Text>
            </div>
          </div>
          <div className="ws-section-body">
            {loadingUsage && !usageStats ? (
              <LoadingState label="正在加载用户活跃排行..." />
            ) : usageStats ? (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="用户操作活跃排行表">
                <Table
                  dataSource={userActivityRanking}
                  rowKey="user_id"
                  size="small"
                  pagination={false}
                  scroll={userActivityRanking.length > 0 ? { x: 320 } : undefined}
                  columns={[
                    { title: '用户名', dataIndex: 'username' },
                    {
                      title: '操作次数',
                      dataIndex: 'count',
                      align: 'right',
                      sorter: (a, b) => a.count - b.count,
                      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
                    },
                  ]}
                />
              </div>
            ) : (
              <div className="ws-empty-state">
                <Empty description="暂无功能使用数据" />
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 请求趋势 */}
      <section
        className="ws-section-card"
        style={{ position: 'relative' }}
        aria-busy={loadingUsage}
      >
        {loadingUsage && usageStats && <RefreshProgress label="正在刷新请求趋势" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">请求趋势</div>
          </div>
          <div className="ws-section-actions">
            {usageStats && (
              <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                总请求次数：{usageStats.total_requests}
              </Text>
            )}
          </div>
        </div>
        <div className="ws-section-body">
          {loadingUsage && !usageStats ? (
            <LoadingState label="正在加载请求趋势..." />
          ) : usageStats ? (
            <TrendChart
              data={usageStats.daily_trend}
              max={Math.max(...usageStats.daily_trend.map((t) => t.count), 1)}
            />
          ) : (
            <div className="ws-empty-state">
              <Empty description="暂无功能使用数据" />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

export default UserStats
