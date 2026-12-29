import { useMemo } from 'react'
import { Alert, Button, Empty, Table, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { ReloadOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { LoadingState, RefreshProgress } from '../../components/LoadingFeedback'
import { EChartBox, type EChartsOption } from '../../components/charts/EChartBox'
import { BulletTrack } from '../../components/charts/primitives'
import { useChartPalette } from '../../utils/chartPalette'
import { getRunnerCapacity, type RunnerCapacityItem } from '../../services/runnerMonitoring'
import { RunnerLink } from './shared'

const { Text } = Typography
const tabularCell = () => ({ style: { fontVariantNumeric: 'tabular-nums' } })

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const severityMeta: Record<string, { color: string; label: string }> = {
  critical: { color: 'red', label: '严重' },
  warning: { color: 'orange', label: '警告' },
  info: { color: 'blue', label: '提示' },
  ok: { color: 'green', label: '正常' },
}

export default function CapacityTab({ active }: { active: boolean }) {
  const palette = useChartPalette()
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['runner-capacity'],
    queryFn: getRunnerCapacity,
    refetchInterval: active ? 60_000 : false,
  })
  const totals = data?.totals || {}
  const items = useMemo(() => data?.items || [], [data?.items])
  const showPlaceholder = isLoading && !data

  const scatterOption = useMemo<EChartsOption>(() => {
    const maxUtil = items.reduce((m, item) => Math.max(m, Number(item.utilization || 0)), 100)
    const maxQueued = items.reduce((m, item) => Math.max(m, item.queued_jobs || 0), 0)
    const xMax = Math.max(100, Math.ceil(maxUtil / 10) * 10)
    const yMax = maxQueued > 0 ? Math.max(4, Math.ceil(maxQueued * 1.18)) : 4
    const queueDivider = maxQueued <= 5 ? 0.5 : 1

    const severityColor = (severity: string) => {
      if (severity === 'critical') return palette.danger
      if (severity === 'warning') return palette.warning
      if (severity === 'info') return palette.info
      return palette.success
    }

    const scatterData = items.map(item => {
      const capacity = Math.max(item.configured_runners || 0, item.active || 0, item.live_total || 0, 1)
      const util = Number(Number(item.utilization || 0).toFixed(1))
      const queued = item.queued_jobs || 0
      const bubbleSize = Math.max(11, Math.min(38, Math.round(9 + Math.sqrt(capacity) * 3.4)))
      return {
        name: item.repository,
        value: [util, queued, capacity] as [number, number, number],
        symbolSize: bubbleSize,
        itemStyle: {
          color: severityColor(item.severity),
          opacity: 0.86,
          borderColor: palette.surface,
          borderWidth: 1.5,
        },
      }
    })

    const dangerQuadFill = palette.isDark
      ? 'rgba(251, 100, 115, 0.08)'
      : 'rgba(224, 46, 61, 0.05)'

    return {
      animationDuration: 260,
      grid: { top: 28, right: 30, bottom: 44, left: 54 },
      tooltip: {
        trigger: 'item',
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (rawParam: unknown) => {
          const param = rawParam as { dataIndex?: number; data?: { value?: [number, number, number] } }
          const item = param?.dataIndex !== undefined ? items[param.dataIndex] : undefined
          if (!item) return ''
          const meta = severityMeta[item.severity] || severityMeta.ok
          const capacity = param?.data?.value?.[2] ?? Math.max(item.configured_runners || 0, item.active || 0, 1)
          return (
            `<div style="max-width:300px;font-variant-numeric:tabular-nums">`
            + `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(item.repository)} · ${escapeHtml(meta.label)}</div>`
            + `<div style="display:flex;justify-content:space-between;gap:14px"><span>忙碌率</span><strong>${Number(item.utilization || 0).toFixed(1)}%</strong></div>`
            + `<div style="display:flex;justify-content:space-between;gap:14px"><span>排队 Job</span><strong>${item.queued_jobs}</strong></div>`
            + `<div style="display:flex;justify-content:space-between;gap:14px;color:${palette.textSecondary}"><span>运行 / 活跃 / 池容量</span><span>${item.busy} / ${item.active} / ${capacity}</span></div>`
            + (item.recommendation
              ? `<div style="margin-top:6px;padding-top:6px;border-top:1px solid ${palette.grid};color:${palette.textSecondary};white-space:normal">${escapeHtml(item.recommendation)}</div>`
              : '')
            + `</div>`
          )
        },
      },
      xAxis: {
        type: 'value',
        name: '忙碌率 (%)',
        nameLocation: 'middle',
        nameGap: 26,
        nameTextStyle: { color: palette.textSecondary, fontSize: 12 },
        min: 0,
        max: xMax,
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: { color: palette.textSecondary, fontSize: 11, formatter: '{value}%' },
        splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
      },
      yAxis: {
        type: 'value',
        name: '排队 Job',
        nameTextStyle: { color: palette.textSecondary, fontSize: 12 },
        min: 0,
        max: yMax,
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.textSecondary, fontSize: 11 },
        splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
      },
      series: [
        {
          name: '仓库容量压力',
          type: 'scatter',
          data: scatterData,
          emphasis: {
            scale: 1.15,
            itemStyle: {
              opacity: 1,
              borderColor: palette.text,
              borderWidth: 2,
            },
          },
          markArea: {
            silent: true,
            itemStyle: { color: dangerQuadFill },
            label: {
              position: 'insideTopRight',
              color: palette.dangerInk,
              fontSize: 11,
              distance: 8,
            },
            data: [
              [
                { name: '高压扩容区', xAxis: 75, yAxis: queueDivider },
                { xAxis: xMax, yAxis: yMax },
              ],
            ],
          },
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            lineStyle: { type: 'dashed', width: 1.5 },
            data: [
              {
                xAxis: 75,
                lineStyle: { color: palette.warning },
                label: {
                  formatter: '高载 75%',
                  position: 'insideEndTop',
                  color: palette.warningInk,
                  fontSize: 11,
                },
              },
              {
                yAxis: queueDivider,
                lineStyle: { color: palette.danger },
                label: {
                  formatter: '存在排队 (>0)',
                  position: 'insideEndTop',
                  color: palette.dangerInk,
                  fontSize: 11,
                },
              },
            ],
          },
        },
      ],
    }
  }, [items, palette])

  const columns: ColumnsType<RunnerCapacityItem> = [
    {
      title: '仓库',
      dataIndex: 'repository',
      width: 240,
      ellipsis: true,
      render: value => <RunnerLink repository={value} />,
    },
    {
      title: '配置参考',
      dataIndex: 'configured_runners',
      width: 84,
      align: 'right',
      onCell: tabularCell,
      render: (value: number) => value || '—',
    },
    { title: '活跃', dataIndex: 'active', width: 66, align: 'right', onCell: tabularCell },
    { title: '运行', dataIndex: 'busy', width: 66, align: 'right', onCell: tabularCell },
    { title: '空闲', dataIndex: 'idle', width: 66, align: 'right', onCell: tabularCell },
    { title: '等待调度', dataIndex: 'pending', width: 82, align: 'right', onCell: tabularCell },
    {
      title: '排队 Job',
      dataIndex: 'queued_jobs',
      width: 84,
      align: 'right',
      onCell: tabularCell,
      render: (value: number) => (
        value > 0
          ? <strong style={{ color: 'var(--danger-ink)' }}>{value}</strong>
          : <Text type="secondary">0</Text>
      ),
    },
    {
      title: '忙碌率 / 排队压力',
      dataIndex: 'utilization',
      width: 210,
      onCell: tabularCell,
      render: (value: number, record) => {
        const util = Number(value || 0)
        const baseCapacity = Math.max(record.active || 0, record.configured_runners || 0, 1)
        const overhangVal = record.queued_jobs > 0
          ? Math.max(10, (record.queued_jobs / baseCapacity) * 100)
          : undefined
        const tone = util >= 90
          ? 'danger'
          : util >= 75
            ? 'warning'
            : 'brand'
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 160 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12 }}>
              <strong style={{ color: util >= 90 ? 'var(--danger-ink)' : 'var(--text-primary)' }}>{util.toFixed(1)}%</strong>
              {record.queued_jobs > 0 ? (
                <span style={{ fontSize: 11, color: 'var(--danger-ink)' }}>排队 {record.queued_jobs}</span>
              ) : null}
            </div>
            <BulletTrack
              value={util}
              max={100}
              ticks={[75, 90]}
              overhang={overhangVal}
              overhangLabel={record.queued_jobs > 0 ? `+${record.queued_jobs}q` : undefined}
              tone={tone}
              height={7}
              ariaLabel={`${record.repository} 忙碌率 ${util.toFixed(1)}%${record.queued_jobs > 0 ? `，排队 ${record.queued_jobs} 个 Job` : ''}`}
            />
          </div>
        )
      },
    },
    {
      title: '级别',
      dataIndex: 'severity',
      width: 78,
      render: (value: string) => {
        const meta = severityMeta[value] || severityMeta.ok
        return <Tag bordered={false} color={meta.color}>{meta.label}</Tag>
      },
    },
    { title: '建议', dataIndex: 'recommendation', ellipsis: true },
  ]

  const criticalCount = totals.critical || 0
  const warningCount = totals.warning || 0

  return (
    <div className="ws-stack">
      <section className="ws-kpi-band ws-kpi-band--cols-5" aria-label="容量分析统计">
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">仓库总数</span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : totals.total || 0}</span>
        </div>
        <div className={`ws-kpi-item ws-kpi-item--danger${criticalCount > 0 ? '' : ' ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            严重
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : criticalCount}</span>
        </div>
        <div className={`ws-kpi-item ws-kpi-item--warning${warningCount > 0 ? '' : ' ws-kpi-item--quiet'}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            警告
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : warningCount}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" style={{ background: 'var(--info-fill)' }} aria-hidden="true" />
            提示
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : totals.info || 0}</span>
        </div>
        <div className="ws-kpi-item ws-kpi-item--success ws-kpi-item--quiet">
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            正常
          </span>
          <span className="ws-kpi-value">{showPlaceholder ? '—' : totals.ok || 0}</span>
        </div>
      </section>
      {error ? (
        <Alert type="error" showIcon message="容量分析加载失败" description={(error as Error).message} />
      ) : (
        <>
          <section
            className="ws-section-card ws-section-card--compact"
            style={{ position: 'relative' }}
            aria-label="利用率与排队压力四象限分析"
            aria-busy={isFetching}
          >
            {isFetching && !isLoading && <RefreshProgress label="正在刷新容量压力四象限" />}
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h2 className="ws-section-title">利用率 × 排队压力四象限</h2>
              </div>
              <div className="ws-section-actions">
                <Text type="secondary" style={{ fontSize: 12 }}>
                  气泡面积代表资源池容量 · 虚线标示 75% 高载与排队阈值
                </Text>
              </div>
            </div>
            <div className="ws-section-body">
              {isLoading && !data ? (
                <LoadingState layout="section" label="正在加载压力分布…" />
              ) : items.length === 0 ? (
                <div className="ws-empty-state">
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无仓库容量分布数据" />
                </div>
              ) : (
                <div className="ws-chart-stage">
                  <EChartBox
                    option={scatterOption}
                    height={270}
                    ariaLabel="仓库 Runner 忙碌率与排队压力四象限散点图"
                  />
                </div>
              )}
            </div>
          </section>

          <section
            className="ws-section-card ws-section-card--flush"
            style={{ position: 'relative' }}
            aria-label="容量建议列表"
            aria-busy={isFetching}
          >
            {isFetching && !isLoading && <RefreshProgress label="正在刷新容量分析" />}
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h2 className="ws-section-title">容量建议</h2>
              </div>
              <div className="ws-section-actions">
                <Text type="secondary">按仓库关联实时 Runner 与排队 Job</Text>
                <Button icon={<ReloadOutlined />} loading={isFetching} onClick={() => refetch()}>刷新</Button>
              </div>
            </div>
            <div className="ws-section-body">
              {isLoading && !data ? (
                <LoadingState layout="section" label="正在加载容量分析…" />
              ) : (
                <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="容量建议数据表">
                  <Table<RunnerCapacityItem>
                    rowKey="repository"
                    size="small"
                    dataSource={items}
                    columns={columns}
                    scroll={items.length > 0 ? { x: 1280 } : undefined}
                    pagination={{ pageSize: 20, showSizeChanger: true, style: { paddingInline: 16, marginBlock: 12 } }}
                    locale={{ emptyText: '暂无容量建议' }}
                  />
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
