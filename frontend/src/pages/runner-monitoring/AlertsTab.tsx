import { useMemo, useState } from 'react'
import { Alert, Button, Empty, Space, Table, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { ReloadOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { LoadingState, RefreshProgress } from '../../components/LoadingFeedback'
import { getRunnerAlerts, type RunnerAlert } from '../../services/runnerMonitoring'
import { TimeText } from './shared'

const { Text } = Typography
const tabularCell = () => ({ style: { fontVariantNumeric: 'tabular-nums' } })

type SeverityFilter = 'all' | 'critical' | 'warning' | 'info'

const severityMeta: Record<string, { color: string; label: string }> = {
  critical: { color: 'red', label: '严重' },
  warning: { color: 'orange', label: '警告' },
  info: { color: 'blue', label: '提示' },
}

const scopeText = (record: RunnerAlert) => record.cluster_name || record.repository || record.pool || '-'

export default function AlertsTab({ active }: { active: boolean }) {
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all')
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['runner-alerts'],
    queryFn: getRunnerAlerts,
    refetchInterval: active ? 30_000 : false,
  })
  const totals = data?.totals || {}
  const alerts = useMemo(() => data?.alerts || [], [data?.alerts])

  const totalCount = totals.total ?? alerts.length
  const criticalCount = totals.critical ?? alerts.filter(item => item.severity === 'critical').length
  const warningCount = totals.warning ?? alerts.filter(item => item.severity === 'warning').length
  const infoCount = totals.info ?? alerts.filter(item => item.severity === 'info').length

  const filteredAlerts = useMemo(() => {
    if (severityFilter === 'all') return alerts
    return alerts.filter(item => item.severity === severityFilter)
  }, [alerts, severityFilter])

  const toggleSeverity = (next: Exclude<SeverityFilter, 'all'>) => {
    setSeverityFilter(prev => (prev === next ? 'all' : next))
  }

  const columns: ColumnsType<RunnerAlert> = [
    {
      title: '级别',
      dataIndex: 'severity',
      width: 80,
      render: (value: string) => {
        const meta = severityMeta[value] || severityMeta.info
        return <Tag color={meta.color}>{meta.label}</Tag>
      },
    },
    {
      title: '异常',
      dataIndex: 'title',
      width: 270,
      ellipsis: true,
    },
    {
      title: '详情',
      dataIndex: 'detail',
      ellipsis: true,
      render: (value: string, record) => (
        <Space direction="vertical" size={1}>
          <Text>{value}</Text>
          {record.last_success_at && (
            <Text type="secondary">最近成功采集：<TimeText value={record.last_success_at} /></Text>
          )}
        </Space>
      ),
    },
    {
      title: '范围',
      key: 'scope',
      width: 170,
      ellipsis: true,
      render: (_, record) => scopeText(record),
    },
    { title: '数量', dataIndex: 'count', width: 70, align: 'right', onCell: tabularCell },
    {
      title: '操作',
      width: 90,
      render: (_, record) => record.action_url ? <Link to={record.action_url}>查看</Link> : '-',
    },
  ]

  return (
    <div className="ws-stack">
      <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="异常告警统计">
        <button
          type="button"
          className={`ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet${severityFilter === 'all' ? ' is-active' : ''}`}
          aria-pressed={severityFilter === 'all'}
          onClick={() => setSeverityFilter('all')}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>异常总数</span>
          </span>
          <span className="ws-kpi-value">{isLoading && !data ? '—' : totalCount}</span>
          <span className="ws-kpi-meta">
            {severityFilter === 'all' ? '当前显示全部' : '点击查看全部'}
          </span>
        </button>

        <button
          type="button"
          className={`ws-kpi-item ws-kpi-item--danger${criticalCount === 0 ? ' ws-kpi-item--quiet' : ''}${severityFilter === 'critical' ? ' is-active' : ''}`}
          aria-pressed={severityFilter === 'critical'}
          onClick={() => toggleSeverity('critical')}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>严重</span>
          </span>
          <span className="ws-kpi-value">{isLoading && !data ? '—' : criticalCount}</span>
          <span className="ws-kpi-meta">
            {severityFilter === 'critical' ? '已筛选 · 点击取消' : criticalCount > 0 ? '点击筛选严重异常' : '暂无严重异常'}
          </span>
        </button>

        <button
          type="button"
          className={`ws-kpi-item ws-kpi-item--warning${warningCount === 0 ? ' ws-kpi-item--quiet' : ''}${severityFilter === 'warning' ? ' is-active' : ''}`}
          aria-pressed={severityFilter === 'warning'}
          onClick={() => toggleSeverity('warning')}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>警告</span>
          </span>
          <span className="ws-kpi-value">{isLoading && !data ? '—' : warningCount}</span>
          <span className="ws-kpi-meta">
            {severityFilter === 'warning' ? '已筛选 · 点击取消' : warningCount > 0 ? '点击筛选警告异常' : '暂无警告异常'}
          </span>
        </button>

        <button
          type="button"
          className={`ws-kpi-item ws-kpi-item--brand ws-kpi-item--quiet${severityFilter === 'info' ? ' is-active' : ''}`}
          aria-pressed={severityFilter === 'info'}
          onClick={() => toggleSeverity('info')}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>提示</span>
          </span>
          <span className="ws-kpi-value">{isLoading && !data ? '—' : infoCount}</span>
          <span className="ws-kpi-meta">
            {severityFilter === 'info' ? '已筛选 · 点击取消' : infoCount > 0 ? '点击筛选提示信息' : '暂无提示信息'}
          </span>
        </button>
      </section>
      {error ? (
        <Alert type="error" showIcon message="告警加载失败" description={(error as Error).message} />
      ) : (
        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-label="实时异常列表"
          aria-busy={isFetching}
        >
          {isFetching && !isLoading && <RefreshProgress label="正在刷新实时异常" />}
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h2 className="ws-section-title">实时异常</h2>
            </div>
            <div className="ws-section-actions">
              {severityFilter !== 'all' && (
                <Button size="small" onClick={() => setSeverityFilter('all')}>
                  查看全部
                </Button>
              )}
              <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {severityFilter === 'all'
                  ? `共 ${alerts.length} 条`
                  : `已筛选 ${filteredAlerts.length} / ${alerts.length} 条`}
              </Text>
              <Button icon={<ReloadOutlined />} loading={isFetching} onClick={() => refetch()}>刷新</Button>
            </div>
          </div>
          <div className="ws-section-body">
            {isLoading && !data ? (
              <LoadingState layout="section" label="正在加载实时异常…" />
            ) : (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="实时异常数据表">
                <Table<RunnerAlert>
                  rowKey="id"
                  size="small"
                  dataSource={filteredAlerts}
                  columns={columns}
                  scroll={filteredAlerts.length > 0 ? { x: 1000 } : undefined}
                  pagination={{ pageSize: 20, showSizeChanger: true, style: { paddingInline: 16, marginBlock: 12 } }}
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={severityFilter === 'all' ? '当前没有异常' : `当前「${severityMeta[severityFilter]?.label ?? severityFilter}」级别没有异常`}
                      >
                        {severityFilter !== 'all' && (
                          <Button size="small" onClick={() => setSeverityFilter('all')}>
                            查看全部异常
                          </Button>
                        )}
                      </Empty>
                    ),
                  }}
                />
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
