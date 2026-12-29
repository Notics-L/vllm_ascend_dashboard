import { useMemo, useState } from 'react'
import { Alert, App, Button, Space, Statistic, Table, Tooltip, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { DownloadOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { LoadingState, RefreshProgress } from '../../components/LoadingFeedback'
import { BulletTrack, type BulletTone } from '../../components/charts/primitives'
import { usePermissions } from '../../hooks/usePermissions'
import {
  getRunnerCrdSample,
  getRunnerDataQuality,
  refreshRunnerCollection,
  type RunnerClusterHealth,
} from '../../services/runnerMonitoring'
import { formatDuration, formatTime, HealthTag, TimeText } from './shared'

const { Text } = Typography
const tabularCell = () => ({ style: { fontVariantNumeric: 'tabular-nums' } })

const HEALTH_SORT_RANK: Record<string, number> = {
  failed: 0,
  stale: 1,
  partial: 2,
  ok: 3,
}

function qualityTone(value: number): BulletTone {
  if (value >= 95) return 'success'
  if (value >= 80) return 'warning'
  return 'danger'
}

function qualityMeta(value: number): {
  label: string
  bg: string
  border: string
  color: string
} {
  if (value >= 95) {
    return {
      label: '健康',
      bg: 'var(--success-surface)',
      border: 'var(--success-border)',
      color: 'var(--success-ink)',
    }
  }
  if (value >= 80) {
    return {
      label: '偏低',
      bg: 'var(--warning-surface)',
      border: 'var(--warning-border)',
      color: 'var(--warning-ink)',
    }
  }
  return {
    label: '异常',
    bg: 'var(--danger-surface)',
    border: 'var(--danger-border)',
    color: 'var(--danger-ink)',
  }
}

function formatLatencyMs(durationMs: number): string {
  const safe = Math.max(0, durationMs || 0)
  if (safe < 1000) return `${Math.round(safe)}ms`
  return formatDuration(Math.round(safe / 1000))
}

export default function CollectionTab({ active }: { active: boolean }) {
  const { message } = App.useApp()
  const can = usePermissions()
  const canRefresh = can('runner.capture')
  const canDownload = can('runner.sample')
  const queryClient = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['runner-data-quality'],
    queryFn: getRunnerDataQuality,
    refetchInterval: active ? 30_000 : false,
  })

  const handleRefresh = async () => {
    if (!canRefresh) return
    setRefreshing(true)
    try {
      const result = await refreshRunnerCollection()
      const degraded = (result.clusters || []).filter(item => item.status !== 'ok').length
      if (degraded) {
        message.warning(`采集完成，${degraded} 个集群使用最近快照或存在部分字段缺失`)
      } else {
        message.success('实时采集完成')
      }
      await queryClient.invalidateQueries({ queryKey: ['runner-'] })
    } catch (err) {
      message.error((err as Error).message || '采集失败')
    } finally {
      setRefreshing(false)
    }
  }

  const handleDownload = async () => {
    if (!canDownload) return
    setDownloading(true)
    try {
      const payload = await getRunnerCrdSample()
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `runner-crd-sample-${Date.now()}.json`
      link.click()
      URL.revokeObjectURL(url)
      message.success('诊断样例已导出')
    } catch (err) {
      message.error((err as Error).message || '导出失败')
    } finally {
      setDownloading(false)
    }
  }

  const sortedHealth = useMemo(() => {
    const raw = data?.cluster_health || []
    return [...raw].sort((a, b) => {
      const rankDiff = (HEALTH_SORT_RANK[a.status] ?? 2) - (HEALTH_SORT_RANK[b.status] ?? 2)
      if (rankDiff !== 0) return rankDiff
      const failDiff = (b.consecutive_failures || 0) - (a.consecutive_failures || 0)
      if (failDiff !== 0) return failDiff
      const latencyDiff = (b.duration_ms || 0) - (a.duration_ms || 0)
      if (latencyDiff !== 0) return latencyDiff
      return a.cluster_name.localeCompare(b.cluster_name)
    })
  }, [data?.cluster_health])

  const maxDurationMs = useMemo(
    () => Math.max(...sortedHealth.map(item => item.duration_ms || 0), 1),
    [sortedHealth],
  )

  const columns: ColumnsType<RunnerClusterHealth> = [
    {
      title: '集群',
      dataIndex: 'cluster_name',
      width: 180,
      render: (value: string) => <Text strong>{value}</Text>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 130,
      render: (value: string) => <HealthTag status={value} />,
    },
    { title: 'Runner', dataIndex: 'instance_count', width: 80, align: 'right', onCell: tabularCell },
    { title: 'Scale Set', dataIndex: 'pool_count', width: 90, align: 'right', onCell: tabularCell },
    {
      title: '最近成功',
      dataIndex: 'last_success_at',
      width: 170,
      render: value => <TimeText value={value} />,
    },
    {
      title: '本次耗时',
      dataIndex: 'duration_ms',
      width: 152,
      align: 'right',
      onCell: tabularCell,
      render: (value: number) => {
        const ms = Math.max(0, value || 0)
        const barPct = ms > 0 ? Math.min(100, Math.max((ms / maxDurationMs) * 100, 5)) : 0
        const barColor =
          ms >= 10_000
            ? 'var(--danger-fill)'
            : ms >= 3_000
              ? 'var(--warning-fill)'
              : 'var(--brand-600)'
        return (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 8,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <div
              aria-hidden="true"
              style={{
                flex: '1 1 48px',
                maxWidth: 68,
                height: 5,
                borderRadius: 999,
                background: 'var(--surface-sunken)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${barPct}%`,
                  borderRadius: 999,
                  background: barColor,
                }}
              />
            </div>
            <span style={{ minWidth: 48, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
              {formatLatencyMs(ms)}
            </span>
          </div>
        )
      },
    },
    {
      title: '连续失败',
      dataIndex: 'consecutive_failures',
      width: 90,
      align: 'right',
      onCell: tabularCell,
    },
    {
      title: '错误 / 警告',
      key: 'detail',
      ellipsis: true,
      render: (_, record) => {
        if (record.error) return <Text type="danger">{record.error}</Text>
        if (record.warnings?.length) return <Text type="warning">{record.warnings.join('；')}</Text>
        return <Text type="secondary">-</Text>
      },
    },
    {
      title: '处理',
      key: 'action',
      width: 150,
      render: (_, record) => {
        if (!['failed', 'stale', 'partial'].includes(record.status)) return <Text type="secondary">-</Text>
        const recordError = record.error || ''
        const label = recordError.includes('（401）')
          ? '更新 kubeconfig'
          : recordError.includes('（403）')
            ? '检查权限 / 命名空间'
            : '查看集群配置'
        if (!can('config.resource.read')) return <Text type="secondary">需管理员处理</Text>
        return <Link to="/admin/resource-dashboard-config">{label}</Link>
      },
    },
  ]

  const metrics = useMemo(
    () => [
      { label: 'Runner 名称', value: data?.runner_name_rate || 0 },
      { label: '状态识别', value: data?.status_known_rate || 0 },
      { label: '资源池识别', value: data?.pool_name_rate || 0 },
      { label: '仓库归属', value: data?.repository_rate || 0 },
      { label: '节点归属', value: data?.node_name_rate || 0 },
      { label: '当前 Job 覆盖', value: data?.current_job_rate || 0 },
      { label: 'Job 链接率', value: data?.job_link_rate || 0 },
    ],
    [data],
  )

  const compositeQuality = useMemo(() => {
    const avg = metrics.reduce((sum, item) => sum + item.value, 0) / metrics.length
    const belowThreshold = metrics.filter(item => item.value < 80).length
    return { avg, belowThreshold, meta: qualityMeta(avg) }
  }, [metrics])

  return (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={isFetching}>
      {isFetching && !isLoading && <RefreshProgress label="正在刷新采集状态" />}
      <Alert
        type="info"
        showIcon
        message="采集机制"
        description="系统并发读取各集群的 EphemeralRunner、AutoscalingRunnerSet 与 Runner Pod，并做单飞缓存和失败退避。集群超时时自动回退到最近一次成功快照，页面不会因为单个集群慢而清空全部 Runner。"
        action={
          <Space wrap>
            {canRefresh && (
              <Tooltip title="强制重新采集全部已启用集群">
                <Button icon={<ThunderboltOutlined />} loading={refreshing} onClick={handleRefresh}>
                  立即采集
                </Button>
              </Tooltip>
            )}
            {canDownload && (
              <Button icon={<DownloadOutlined />} loading={downloading} onClick={handleDownload}>
                导出诊断样例
              </Button>
            )}
            <Button icon={<ReloadOutlined />} loading={isFetching} onClick={() => refetch()}>
              刷新
            </Button>
          </Space>
        }
      />
      {error ? (
        <Alert type="error" showIcon message="采集状态加载失败" description={(error as Error).message} />
      ) : (
        <>
          <section className="ws-kpi-band ws-kpi-band--cols-5" aria-label="采集覆盖统计">
            <Statistic
              title="集群总数"
              loading={isLoading && !data}
              value={data?.clusters_total || 0}
              valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
            />
            <Statistic
              title="实时正常"
              loading={isLoading && !data}
              value={data?.clusters_ok || 0}
              valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }}
            />
            <Statistic
              title="使用最近快照"
              loading={isLoading && !data}
              value={data?.stale_clusters || 0}
              valueStyle={{
                color: data?.stale_clusters ? 'var(--status-warning)' : undefined,
                fontVariantNumeric: 'tabular-nums',
              }}
            />
            <Statistic
              title="无可用快照"
              loading={isLoading && !data}
              value={data?.failed_clusters || 0}
              valueStyle={{
                color: data?.failed_clusters ? 'var(--status-danger)' : undefined,
                fontVariantNumeric: 'tabular-nums',
              }}
            />
            <Statistic
              title="采集到的 Runner"
              loading={isLoading && !data}
              value={data?.runners_total || 0}
              valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
            />
          </section>

          <section
            className="ws-section-card ws-section-card--flush"
            aria-label="各集群采集状态"
          >
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h2 className="ws-section-title">各集群采集状态</h2>
              </div>
              <div className="ws-section-actions">
                <Text type="secondary" style={{ fontSize: 12 }}>
                  按异常优先排序 · 最近汇总：<span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatTime(data?.generated_at)}</span>
                </Text>
              </div>
            </div>
            <div className="ws-section-body">
              {isLoading && !data ? (
                <LoadingState layout="section" label="正在加载集群采集状态…" />
              ) : (
                <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="各集群采集状态">
                  <Table<RunnerClusterHealth>
                    rowKey="cluster_name"
                    size="small"
                    dataSource={sortedHealth}
                    columns={columns}
                    scroll={sortedHealth.length > 0 ? { x: 1380 } : undefined}
                    pagination={false}
                    locale={{ emptyText: '未配置已启用的 Kubernetes 集群' }}
                  />
                </div>
              )}
            </div>
          </section>

          <section className="ws-section-card ws-section-card--compact" aria-label="字段完整度">
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h2 className="ws-section-title">字段完整度</h2>
              </div>
              <div className="ws-section-actions">
                {data && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '2px 10px',
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                      background: compositeQuality.meta.bg,
                      border: `1px solid ${compositeQuality.meta.border}`,
                      color: compositeQuality.meta.color,
                    }}
                  >
                    <span>综合完整度 {compositeQuality.avg.toFixed(1)}%</span>
                    <span>· {compositeQuality.meta.label}</span>
                    {compositeQuality.belowThreshold > 0 && (
                      <span>（{compositeQuality.belowThreshold} 项低于 80%）</span>
                    )}
                  </span>
                )}
                <Text type="secondary" style={{ fontSize: 12 }}>刻度基线 80% / 95%</Text>
              </div>
            </div>
            <div className="ws-section-body">
              {isLoading && !data ? (
                <LoadingState layout="section" label="正在加载字段完整度…" />
              ) : (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
                    gap: '14px 20px',
                  }}
                >
                  {metrics.map(metric => {
                    const meta = qualityMeta(metric.value)
                    return (
                      <div key={metric.label} style={{ display: 'flex', flexDirection: 'column', gap: 6, minInlineSize: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <Text type="secondary" style={{ fontSize: 12 }}>{metric.label}</Text>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '0 7px',
                              borderRadius: 999,
                              fontSize: 11,
                              fontWeight: 600,
                              lineHeight: '18px',
                              fontVariantNumeric: 'tabular-nums',
                              background: meta.bg,
                              border: `1px solid ${meta.border}`,
                              color: meta.color,
                            }}
                          >
                            {metric.value.toFixed(1)}% · {meta.label}
                          </span>
                        </div>
                        <BulletTrack
                          value={metric.value}
                          max={100}
                          ticks={[80, 95]}
                          target={95}
                          tone={qualityTone(metric.value)}
                          height={7}
                          ariaLabel={`${metric.label}完整度 ${metric.value.toFixed(1)}%（${meta.label}）`}
                        />
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
