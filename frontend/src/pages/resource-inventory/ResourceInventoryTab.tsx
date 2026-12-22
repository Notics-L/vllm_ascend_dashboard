import { useState } from 'react'
import { Alert, Button, Card, Col, Input, Row, Skeleton, Space, Statistic, Table, Tag, Tooltip, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useQuery } from '@tanstack/react-query'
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

const MatrixCell = ({ nodes, cards, karmadaMember }: { nodes: number; cards: number; karmadaMember: boolean }) => {
  if (!nodes && !cards) {
    return <Text type="secondary">–</Text>
  }
  const muted = !karmadaMember
  return (
    <Tooltip title={muted ? '未参与 Karmada 联邦或未被联邦选择器命中' : `机器 ${nodes} 台 / NPU ${cards} 卡`}>
      <span style={{ color: muted ? '#8c8c8c' : undefined }}>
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
      <Text style={{ fontSize: 12 }} type="secondary">
        <Tag color={color} style={{ marginInlineEnd: 4 }}>{live.utilization.toFixed(1)}%</Tag>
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
      render: (_, row) => <Text strong>{row.total_nodes} / {row.total_cards}</Text>,
    },
  ]
}

const InventoryMatrix = ({ inventory }: { inventory: ClusterInventoryResponse }) => {
  const matrix = inventory.matrix
  const columns = buildMatrixColumns(matrix.columns)
  const summaryCellCount = matrix.columns.length + 2
  return (
    <Card
      title="集群 × 芯片资源矩阵"
      extra={<Text type="secondary">机型台数 / NPU 卡数 · 灰色表示未参与联邦</Text>}
    >
      <Table<ClusterInventoryMatrixRow>
        rowKey="cluster_name"
        size="small"
        bordered
        pagination={false}
        scroll={{ x: 1180 }}
        dataSource={matrix.rows}
        columns={columns}
        summary={() => (
          <Table.Summary.Row>
            <Table.Summary.Cell index={0}>
              <Text strong>合计</Text>
            </Table.Summary.Cell>
            {matrix.columns.map((column, index) => {
              const cell = matrix.totals.cells[column.key]
              return (
                <Table.Summary.Cell index={index + 1} key={column.key}>
                  <Text strong>{cell?.nodes || 0} / {cell?.cards || 0}</Text>
                </Table.Summary.Cell>
              )
            })}
            <Table.Summary.Cell index={summaryCellCount - 1}>
              <Text strong>{matrix.totals.total_nodes} / {matrix.totals.total_cards}</Text>
            </Table.Summary.Cell>
          </Table.Summary.Row>
        )}
      />
    </Card>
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
    <Card title="集群与机型明细">
      <Table
        rowKey="key"
        size="small"
        pagination={{ pageSize: 10, showSizeChanger: true }}
        scroll={{ x: 960 }}
        dataSource={rows}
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
            render: (value: boolean) => value ? <Tag color="green">是</Tag> : <Tag>否</Tag>,
          },
        ]}
      />
    </Card>
  )
}

const RepositoryRoutes = ({ repositories }: { repositories: string[] }) => {
  const [query, setQuery] = useState('')
  const { data, isLoading, error } = useQuery({
    queryKey: ['cluster-inventory-routes', query],
    queryFn: () => getClusterInventoryRoutes(query || undefined),
    staleTime: 5 * 60 * 1000,
  })

  return (
    <Card
      title="仓库 → 集群 / 资源路由"
      extra={<Text type="secondary">按仓库子串查询，如 vllm、verl</Text>}
    >
      <Space direction="vertical" style={{ width: '100%' }} size="middle">
        <Input.Search
          allowClear
          placeholder="输入 GitHub 仓库，例如 vllm-project/vllm-ascend"
          onSearch={value => setQuery(value.trim())}
          style={{ maxWidth: 520 }}
        />
        {repositories.length > 0 && (
          <Space wrap size={4}>
            <Text type="secondary">快速选择：</Text>
            {repositories.slice(0, 12).map(repository => (
              <Tag key={repository} style={{ cursor: 'pointer' }} onClick={() => setQuery(repository)}>
                {repository}
              </Tag>
            ))}
          </Space>
        )}
        {error ? (
          <Alert type="error" showIcon message="仓库路由查询失败" description={(error as Error).message} />
        ) : (
          <Table
            rowKey={record => `${record.repository}-${record.label}`}
            size="small"
            loading={isLoading}
            dataSource={data?.routes || []}
            pagination={{ pageSize: 10, showSizeChanger: true }}
            scroll={{ x: 1180 }}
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
                render: (chips: string[]) => <Space wrap size={2}>{chips.map(chip => <Tag key={chip}>{chip}</Tag>)}</Space>,
              },
              {
                title: '目标集群',
                dataIndex: 'target_clusters',
                width: 320,
                render: (clusters: string[]) => <Space wrap size={2}>{clusters.map(cluster => <Tag key={cluster} color="blue">{cluster}</Tag>)}</Space>,
              },
              {
                title: '可用机器 / 卡数',
                key: 'available',
                width: 150,
                align: 'center',
                render: (_, record) => <Text strong>{record.available_nodes} / {record.available_cards}</Text>,
              },
              { title: 'Runners', dataIndex: 'runner_count', width: 90, align: 'right' },
            ]}
          />
        )}
      </Space>
    </Card>
  )
}

export default function ResourceInventoryTab() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['cluster-inventory'],
    queryFn: getClusterInventory,
    staleTime: 5 * 60 * 1000,
  })

  if (isLoading) {
    return (
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <Row gutter={[16, 16]}>
          {Array.from({ length: 6 }).map((_, index) => (
            <Col xs={12} md={8} xl={4} key={index}><Card><Skeleton active paragraph={{ rows: 1 }} /></Card></Col>
          ))}
        </Row>
        <Card><Skeleton active paragraph={{ rows: 8 }} /></Card>
      </Space>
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
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card size="small">
        <Space wrap size="large">
          <Text type="secondary">生成时间：{data.generated_at || '未知'}</Text>
          <Text type="secondary">物理盘点：{data.physical_inventory_at || '未知'}</Text>
          <Text type="secondary">
            已匹配实时集群：{data.clusters.filter(cluster => cluster.live).length} / {data.stats.clusters}
          </Text>
        </Space>
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={12} md={8} xl={4}><Card><Statistic title="物理集群" value={formatCount(stats.clusters)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card><Statistic title="NPU 节点" value={formatCount(stats.nodes)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card><Statistic title="NPU 卡" value={formatCount(stats.cards)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card><Statistic title="机型" value={formatCount(stats.models)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card><Statistic title="联邦仓库" value={formatCount(stats.projects)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card><Statistic title="Runners" value={formatCount(stats.runners)} /></Card></Col>
      </Row>

      <InventoryMatrix inventory={data} />
      <ClusterDetailTable inventory={data} />
      <RepositoryRoutes repositories={data.repositories} />
    </Space>
  )
}
