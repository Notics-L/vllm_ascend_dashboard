import { useState, useEffect } from 'react'
import { Card, Row, Col, Statistic, Typography, Select, Spin, Table, Tag, Empty } from 'antd'
import { UserOutlined, LoginOutlined, BarChartOutlined, RiseOutlined } from '@ant-design/icons'
import { getLoginStats, getFeatureUsageStats, LoginStatsResponse, FeatureUsageStatsResponse } from '../services/auth'

const { Title } = Typography

const TREND_BAR_MAX_HEIGHT = 120

const kpiTileStyle: React.CSSProperties = {
  height: '100%',
  padding: '14px 16px',
  borderRadius: 'var(--radius-comfortable, 10px)',
  border: '1px solid var(--border-subtle)',
  background: 'var(--surface-subtle)',
}

const sectionDividerStyle: React.CSSProperties = {
  marginTop: 20,
  paddingTop: 20,
  borderTop: '1px solid var(--border-subtle)',
}

const centeredStateStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 180,
  padding: '24px 0',
}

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
  const loadLogin = async (d: number) => { setLoadingLogin(true); try { setLoginStats(await getLoginStats(d)) } catch (e) { console.error('Login stats failed:', e) } finally { setLoadingLogin(false) } }
  const loadUsage = async (d: number) => { setLoadingUsage(true); try { setUsageStats(await getFeatureUsageStats(d)) } catch (e) { console.error('Feature usage stats failed:', e) } finally { setLoadingUsage(false) } }

  useEffect(() => { loadLogin(loginDays); loadUsage(usageDays) }, [loginDays, usageDays])

  return (
    <div className="stripe-ci-page">
      <div className="stripe-page-header">
        <Title level={3} className="stripe-page-title">
          <BarChartOutlined style={{ marginRight: 8, color: 'var(--brand-600)' }} />用户统计
        </Title>
      </div>
      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={24}>
          <Card title="活跃统计" extra={<Select value={loginDays} onChange={setLoginDays} options={dayOptions} style={{ width: 120 }} />}>
            {loadingLogin ? (
              <div style={centeredStateStyle}><Spin /></div>
            ) : loginStats ? (
              <>
                <Row gutter={[16, 16]}>
                  <Col xs={12} sm={12} md={6}>
                    <div style={kpiTileStyle}>
                      <Statistic title="总用户数" value={loginStats.total_users} prefix={<UserOutlined style={{ color: 'var(--brand-600)' }} />} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                    </div>
                  </Col>
                  <Col xs={12} sm={12} md={6}>
                    <div style={kpiTileStyle}>
                      <Statistic title="今日活跃" value={loginStats.active_users_today} prefix={<LoginOutlined style={{ color: 'var(--status-success)' }} />} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                    </div>
                  </Col>
                  <Col xs={12} sm={12} md={6}>
                    <div style={kpiTileStyle}>
                      <Statistic title="7日活跃" value={loginStats.active_users_7days} prefix={<RiseOutlined style={{ color: 'var(--brand-600)' }} />} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                    </div>
                  </Col>
                  <Col xs={12} sm={12} md={6}>
                    <div style={kpiTileStyle}>
                      <Statistic title="30日活跃" value={loginStats.active_users_30days} prefix={<RiseOutlined style={{ color: 'var(--brand-600)' }} />} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                    </div>
                  </Col>
                </Row>
                <div style={sectionDividerStyle}>
                  <Title level={5} style={{ marginTop: 0 }}>活跃趋势</Title>
                  <TrendChart data={loginStats.login_trend} max={Math.max(...loginStats.login_trend.map(t => t.count), 1)} />
                </div>
                <div style={sectionDividerStyle}>
                  <Title level={5} style={{ marginTop: 0 }}>活跃用户排行</Title>
                  <Table dataSource={loginStats.top_users_by_login_count} rowKey="user_id" size="small" pagination={false}
                    columns={[
                      { title: '用户名', dataIndex: 'username' },
                      {
                        title: '活跃次数',
                        dataIndex: 'login_count',
                        sorter: (a, b) => a.login_count - b.login_count,
                        render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
                      },
                    ]} />
                </div>
              </>
            ) : (
              <div style={centeredStateStyle}><Empty description="暂无活跃统计数据" /></div>
            )}
          </Card>
        </Col>
        <Col span={24}>
          <Card title="功能使用统计" extra={<Select value={usageDays} onChange={setUsageDays} options={dayOptions} style={{ width: 120 }} />}>
            {loadingUsage ? (
              <div style={centeredStateStyle}><Spin /></div>
            ) : usageStats ? (
              <>
                <Row gutter={[16, 16]}>
                  <Col xs={24} sm={12} md={6}>
                    <div style={kpiTileStyle}>
                      <Statistic title="总请求次数" value={usageStats.total_requests} prefix={<BarChartOutlined style={{ color: 'var(--brand-600)' }} />} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
                    </div>
                  </Col>
                </Row>
                <div style={sectionDividerStyle}>
                  <Row gutter={[16, 16]}>
                    <Col xs={24} lg={12}>
                      <Title level={5} style={{ marginTop: 0 }}>功能使用排行</Title>
                      <Table dataSource={usageStats.feature_ranking} rowKey="feature_name" size="small" pagination={false}
                        columns={[
                          { title: '功能', dataIndex: 'feature_name', render: (n: string) => <Tag bordered={false} color="blue">{n}</Tag> },
                          {
                            title: '次数',
                            dataIndex: 'count',
                            sorter: (a, b) => a.count - b.count,
                            render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
                          },
                        ]} />
                    </Col>
                    <Col xs={24} lg={12}>
                      <Title level={5} style={{ marginTop: 0 }}>用户活跃排行</Title>
                      <Table dataSource={usageStats.user_activity_ranking} rowKey="user_id" size="small" pagination={false}
                        columns={[
                          { title: '用户名', dataIndex: 'username' },
                          {
                            title: '操作次数',
                            dataIndex: 'count',
                            sorter: (a, b) => a.count - b.count,
                            render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
                          },
                        ]} />
                    </Col>
                  </Row>
                </div>
                <div style={sectionDividerStyle}>
                  <Title level={5} style={{ marginTop: 0 }}>请求趋势</Title>
                  <TrendChart data={usageStats.daily_trend} max={Math.max(...usageStats.daily_trend.map(t => t.count), 1)} />
                </div>
              </>
            ) : (
              <div style={centeredStateStyle}><Empty description="暂无功能使用数据" /></div>
            )}
          </Card>
        </Col>
      </Row>
    </div>
  )
}

export default UserStats
