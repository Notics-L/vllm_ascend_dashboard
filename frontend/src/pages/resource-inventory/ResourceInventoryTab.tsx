import { useState, type ReactNode } from 'react'
import { Alert, Button, Empty, Input, Space, Table, Tag, Tooltip, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { LoadingState, RefreshProgress } from '../../components/LoadingFeedback'
import {
  ClusterInventoryLive,
  ClusterInventoryMatrixColumn,
  ClusterInventoryMatrixRow,
  ClusterInventoryResponse,
  getClusterInventory,
  getClusterInventoryRoutes,
} from '../../services/resourceDashboard'

const { Text } = Typography

const FAMILY_ORDER = ['A2', 'A3', 'A5', '310P'] as const

const formatCount = (value: number) => new Intl.NumberFormat('zh-CN').format(value)

const KPI_ITEMS = [
  { key: 'clusters', label: '物理集群' },
  { key: 'nodes', label: 'NPU 节点' },
  { key: 'cards', label: 'NPU 卡' },
  { key: 'models', label: '机型' },
  { key: 'projects', label: '联邦仓库' },
  { key: 'runners', label: 'Runners' },
] as const

const InventorySection = ({
  title,
  extra,
  flush = false,
  busy = false,
  children,
}: {
  title: string
  extra?: ReactNode
  flush?: boolean
  busy?: boolean
  children: ReactNode
}) => (
  <section
    className={`ws-section-card${flush ? ' ws-section-card--flush' : ''}`}
    aria-label={title}
    aria-busy={busy || undefined}
    style={busy ? { position: 'relative' } : undefined}
  >
    {busy && <RefreshProgress />}
    <div className="ws-section-header">
      <div className="ws-section-header__copy">
        <h3 className="ws-section-title">{title}</h3>
      </div>
      {extra && <div className="ws-section-actions">{extra}</div>}
    </div>
    <div className="ws-section-body">{children}</div>
  </section>
)

const MatrixCell = ({ nodes, cards, karmadaMember }: { nodes: number; cards: number; karmadaMember: boolean }) => {
  if (!nodes && !cards) {
    return <Text type="secondary">–</Text>
  }
  const muted = !karmadaMember
  return (
    <Tooltip title={muted ? '未参与 Karmada 联邦或未被联邦选择器命中' : `机器 ${nodes} 台 / NPU ${cards} 卡`}>
      <span style={{ color: muted ? 'var(--text-tertiary)' : undefined, fontVariantNumeric: 'tabular-nums' }}>
        {nodes} / {cards}
      </span>
    </Tooltip>
  )
}

const LiveClusterBadge = ({ live }: { live: ClusterInventoryLive }) => {
  const color = live.utilization >= 90 ? 'red' : live.utilization >= 70 ? 'orange' : 'green'
  return (
    <Tooltip
      title={`资源池 ${live.cluster_name} · 实时 NPU ${live.npu_used.toFixed(0)} / ${live.npu_total.toFixed(0)} 卡 · 执行中 Pod ${live.executing_pods_count} · ${live.collected_at || '时间未知'}`}
    >
      <Text style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }} type="secondary">
        <Tag bordered={false} color={color} style={{ marginInlineEnd: 4 }}>{live.utilization.toFixed(1)}%</Tag>
        空闲 {live.npu_available.toFixed(0)} 卡
      </Text>
    </Tooltip>
  )
}

const buildMatrixColumns = (columns: ClusterInventoryMatrixColumn[]): ColumnsType<ClusterInventoryMatrixRow> => {
  const families = FAMILY_ORDER.filter(family => columns.some(column => column.family === family))
  return [
    {
      title: '集群',
      key: 'cluster',
      fixed: 'left',
      width: 190,
      render: (_, row) => (
        <Space direction="vertical" size={0}>
          <Text strong>{row.cluster_name}</Text>
          <Text type="secondary">{row.region || '未知地域'}</Text>
          {row.live && <LiveClusterBadge live={row.live} />}
        </Space>
      ),
    },
    ...families.map(family => ({
      title: family,
      key: family,
      children: columns
        .filter(column => column.family === family)
        .map(column => ({
          title: column.label,
          key: column.key,
          width: 118,
          align: 'center' as const,
          render: (_: unknown, row: ClusterInventoryMatrixRow) => {
            const cell = row.cells[column.key]
            return (
              <MatrixCell
                nodes={cell?.nodes || 0}
                cards={cell?.cards || 0}
                karmadaMember={Boolean(cell?.karmada_member)}
              />
            )
          },
        })),
    })),
    {
      title: '合计',
      key: 'total',
      width: 130,
      align: 'center',
      render: (_, row) => <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>{row.total_nodes} / {row.total_cards}</Text>,
    },
  ]
}

const InventoryMatrix = ({ inventory }: { inventory: ClusterInventoryResponse }) => {
  const matrix = inventory.matrix
  const columns = buildMatrixColumns(matrix.columns)
  const summaryCellCount = matrix.columns.length + 2
  return (
    <InventorySection
      title="集群 × 芯片资源矩阵"
      extra={<Text type="secondary" style={{ fontSize: 12 }}>机型台数 / NPU 卡数 · 灰色表示未参与联邦</Text>}
      flush
    >
      <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="集群与芯片资源矩阵">
        <Table<ClusterInventoryMatrixRow>
          className="workspace-table"
          rowKey="cluster_name"
          size="small"
          bordered
          pagination={false}
          scroll={{ x: 1180 }}
          dataSource={matrix.rows}
          columns={columns}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无集群资源矩阵数据" style={{ padding: '24px 0' }} /> }}
          summary={() => (
            <Table.Summary.Row style={{ background: 'var(--surface-subtle)' }}>
              <Table.Summary.Cell index={0}>
                <Text strong>合计</Text>
              </Table.Summary.Cell>
              {matrix.columns.map((column, index) => {
                const cell = matrix.totals.cells[column.key]
                return (
                  <Table.Summary.Cell index={index + 1} key={column.key} align="center">
                    <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>{cell?.nodes || 0} / {cell?.cards || 0}</Text>
                  </Table.Summary.Cell>
                )
              })}
              <Table.Summary.Cell index={summaryCellCount - 1} align="center">
                <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>{matrix.totals.total_nodes} / {matrix.totals.total_cards}</Text>
              </Table.Summary.Cell>
            </Table.Summary.Row>
          )}
        />
      </div>
    </InventorySection>
  )
}

const ClusterDetailTable = ({ inventory }: { inventory: ClusterInventoryResponse }) => {
  const rows = inventory.clusters.flatMap(cluster =>
    cluster.models.map(model => ({
      key: `${cluster.cluster_name}-${model.model}-${model.architecture}`,
      cluster_name: cluster.cluster_name,
      region: cluster.region,
      ...model,
    })),
  )
  return (
    <InventorySection title="集群与机型明细" flush>
      <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="集群与机型明细">
        <Table
          className="workspace-table"
          rowKey="key"
          size="small"
          pagination={{ pageSize: 10, showSizeChanger: true }}
          scroll={{ x: 960 }}
          dataSource={rows}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无集群机型明细" style={{ padding: '24px 0' }} /> }}
          columns={[
            { title: '集群', dataIndex: 'cluster_name', width: 170 },
            { title: '地域', dataIndex: 'region', width: 110 },
            { title: '机型', dataIndex: 'model', width: 240 },
            { title: '架构', dataIndex: 'architecture', width: 90 },
            { title: '机器数', dataIndex: 'nodes', width: 90, align: 'right' },
            { title: '单机卡数', dataIndex: 'cards_per_node', width: 100, align: 'right' },
            { title: '卡数', dataIndex: 'cards', width: 90, align: 'right' },
            {
              title: '联邦',
              dataIndex: 'karmada_member',
              width: 90,
              render: (value: boolean) => value ? <Tag bordered={false} color="green">是</Tag> : <Tag bordered={false}>否</Tag>,
            },
          ]}
        />
      </div>
    </InventorySection>
  )
}

const RepositoryRoutes = ({ repositories }: { repositories: string[] }) => {
  const [query, setQuery] = useState('')
  const { data, isLoading, isFetching, isPlaceholderData, error } = useQuery({
    queryKey: ['cluster-inventory-routes', query],
    queryFn: () => getClusterInventoryRoutes(query || undefined),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  })

  return (
    <InventorySection
      title="仓库 → 集群 / 资源路由"
      extra={<Text type="secondary" style={{ fontSize: 12 }}>按仓库子串查询，如 vllm、verl</Text>}
      busy={isFetching && !isLoading}
    >
      <Space direction="vertical" style={{ width: '100%' }} size={16}>
        <Input.Search
          allowClear
          placeholder="输入 GitHub 仓库，例如 vllm-project/vllm-ascend"
          onSearch={value => setQuery(value.trim())}
          style={{ maxWidth: 520 }}
        />
        {repositories.length > 0 && (
          <Space wrap size={6}>
            <Text type="secondary">快速选择：</Text>
            {repositories.slice(0, 12).map(repository => (
              <Tag
                bordered={false}
                color={query === repository ? 'blue' : undefined}
                key={repository}
                style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                onClick={() => setQuery(repository)}
              >
                {repository}
              </Tag>
            ))}
          </Space>
        )}
        {error ? (
          <Alert type="error" showIcon message="仓库路由查询失败" description={(error as Error).message} />
        ) : isLoading && !data ? (
          <LoadingState layout="section" label="正在查询仓库路由" />
        ) : (
          <div className={`ws-table-scroll${isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="仓库资源路由">
            <Table
              className="workspace-table"
              rowKey={record => `${record.repository}-${record.label}`}
              size="small"
              dataSource={data?.routes || []}
              pagination={{ pageSize: 10, showSizeChanger: true }}
              scroll={{ x: 1180 }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配的仓库路由" style={{ padding: '24px 0' }} /> }}
              columns={[
                { title: '仓库', dataIndex: 'repository', width: 220 },
                {
                  title: 'Runner 标签',
                  dataIndex: 'label',
                  width: 260,
                  render: (label: string, record) => (
                    <Space direction="vertical" size={0}>
                      <Text code>{label}</Text>
                      {record.scale_set_name && <Text type="secondary">{record.scale_set_name}</Text>}
                    </Space>
                  ),
                },
                {
                  title: '芯片',
                  dataIndex: 'chip_types',
                  width: 160,
                  render: (chips: string[]) => <Space wrap size={4}>{chips.map(chip => <Tag bordered={false} key={chip} style={{ marginInlineEnd: 0 }}>{chip}</Tag>)}</Space>,
                },
                {
                  title: '目标集群',
                  dataIndex: 'target_clusters',
                  width: 320,
                  render: (clusters: string[]) => <Space wrap size={4}>{clusters.map(cluster => <Tag bordered={false} key={cluster} color="blue" style={{ marginInlineEnd: 0 }}>{cluster}</Tag>)}</Space>,
                },
                {
                  title: '可用机器 / 卡数',
                  key: 'available',
                  width: 150,
                  align: 'center',
                  render: (_, record) => <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>{record.available_nodes} / {record.available_cards}</Text>,
                },
                { title: 'Runners', dataIndex: 'runner_count', width: 90, align: 'right' },
              ]}
            />
          </div>
        )}
      </Space>
    </InventorySection>
  )
}

export default function ResourceInventoryTab() {
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['cluster-inventory'],
    queryFn: getClusterInventory,
    staleTime: 5 * 60 * 1000,
  })

  if (isLoading && !data) {
    return (
      <section className="ws-section-card" aria-busy="true" style={{ minBlockSize: 320 }}>
        <LoadingState layout="section" label="正在加载资源拓扑" />
      </section>
    )
  }

  if (error || !data) {
    return (
      <Alert
        type="error"
        showIcon
        message="资源台账加载失败"
        description={(error as Error | null)?.message || '暂无盘点数据'}
        action={<Button size="small" onClick={() => refetch()}>重试</Button>}
      />
    )
  }

  const stats = data.stats
  return (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={isFetching || undefined}>
      {isFetching && <RefreshProgress label="正在刷新资源拓扑" />}

      <div className="ws-page-meta" style={{ justifyContent: 'space-between' }}>
        <Space wrap size={16}>
          <span>生成时间：{data.generated_at || '未知'}</span>
          <span>物理盘点：{data.physical_inventory_at || '未知'}</span>
        </Space>
        <span>
          已匹配实时集群：{data.clusters.filter(cluster => cluster.live).length} / {data.stats.clusters}
        </span>
      </div>

      <section className="ws-kpi-band ws-kpi-band--cols-6" aria-label="资源拓扑汇总">
        {KPI_ITEMS.map(item => (
          <div className="ws-kpi-item" key={item.key}>
            <span className="ws-kpi-label">{item.label}</span>
            <span className="ws-kpi-value">{formatCount(stats[item.key])}</span>
          </div>
        ))}
      </section>

      <InventoryMatrix inventory={data} />
      <ClusterDetailTable inventory={data} />
      <RepositoryRoutes repositories={data.repositories} />
    </div>
  )
}
