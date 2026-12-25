import { useMemo, useState } from 'react'
import { Card, Table, Space, Select, Tag, Tooltip, Button, Alert, Empty, message, Typography } from 'antd'
import { SyncOutlined, CheckCircleOutlined } from '@ant-design/icons'
import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { ColumnsType } from 'antd/es/table'
import { getSupportMatrix, getSyncStatus, triggerUpstreamSync } from '../services/models'
import type { SupportMatrixModel, FeatureColumn } from '../types/models'
import { formatTimezone } from '../utils/timezone'

const { Text } = Typography

const STATUS_CONFIG: Record<string, { color: string; label: string }> = {
  supported: { color: 'var(--status-success)', label: '✅' },
  experimental: { color: 'var(--brand-600)', label: '🔵' },
  not_supported: { color: 'var(--status-danger)', label: '❌' },
  untested: { color: 'var(--status-warning)', label: '🟡' },
  unmarked: { color: 'var(--text-tertiary)', label: '-' },
}

const MODEL_TYPE_LABELS: Record<string, string> = {
  text_generative: '文本生成',
  pooling: '池化',
  multimodal_generative: '多模态生成',
}

const TIER_LABELS: Record<string, string> = {
  core: 'Core',
  extended: 'Extended',
}

function renderFeatureCell(status: string | undefined, verified: boolean | undefined) {
  if (!status || status === 'unmarked') {
    return <span style={{ color: 'var(--text-tertiary)' }}>-</span>
  }
  const config = STATUS_CONFIG[status] || STATUS_CONFIG.unmarked
  return (
    <Tooltip title={`${config.label} ${status}${verified ? ' · CI 验证 ✓' : ''}`}>
      <span style={{ fontSize: '14px' }}>
        {config.label}
        {verified && (
          <CheckCircleOutlined style={{ color: 'var(--status-success)', fontSize: '10px', marginLeft: '2px' }} />
        )}
      </span>
    </Tooltip>
  )
}

interface SupportMatrixTabProps {
  active?: boolean
}

export default function SupportMatrixTab({ active = true }: SupportMatrixTabProps) {
  const queryClient = useQueryClient()
  const [modelTypeFilter, setModelTypeFilter] = useState<string[]>([])
  const [statusFilter, setStatusFilter] = useState<string[]>([])
  const [tierFilter, setTierFilter] = useState<string[]>([])
  const [syncing, setSyncing] = useState(false)

  const serverModelType = modelTypeFilter.length === 1 ? modelTypeFilter[0] : undefined
  const serverStatus = statusFilter.length === 1 ? statusFilter[0] : undefined
  const serverTier = tierFilter.length === 1 ? tierFilter[0] : undefined

  const { data: matrixData, isLoading } = useQuery({
    queryKey: ['support-matrix', { model_type: serverModelType, support_status: serverStatus, tier: serverTier }],
    queryFn: () => getSupportMatrix({
      model_type: serverModelType,
      support_status: serverStatus,
      tier: serverTier,
    }),
    enabled: active,
    placeholderData: keepPreviousData,
  })

  const { data: syncStatus } = useQuery({
    queryKey: ['sync-status'],
    queryFn: getSyncStatus,
    enabled: active,
    refetchInterval: active ? 60000 : false,
  })

  const syncMutation = useMutation({
    mutationFn: (dryRun: boolean) => triggerUpstreamSync(dryRun),
    onSuccess: (result) => {
      if (result.success) {
        message.success(
          `同步完成: ${result.models_synced || 0} 模型, ${result.new_models?.length || 0} 新增, ${result.updated_models?.length || 0} 更新`
        )
        queryClient.invalidateQueries({ queryKey: ['support-matrix'] })
        queryClient.invalidateQueries({ queryKey: ['sync-status'] })
      } else {
        message.error(`同步失败: ${result.error}`)
      }
      setSyncing(false)
    },
    onError: (err) => {
      message.error(`同步出错: ${err?.message || '未知错误'}`)
      setSyncing(false)
    },
  })

  const handleSync = (dryRun: boolean) => {
    setSyncing(true)
    syncMutation.mutate(dryRun)
  }

  const models = useMemo(() => {
    const rawModels = matrixData?.models || []
    return rawModels.filter((model) => {
      if (modelTypeFilter.length > 1 && !modelTypeFilter.includes(model.model_type)) {
        return false
      }
      if (statusFilter.length > 1 && !statusFilter.includes(model.support_status)) {
        return false
      }
      if (tierFilter.length > 1 && (!model.tier || !tierFilter.includes(model.tier))) {
        return false
      }
      return true
    })
  }, [matrixData?.models, modelTypeFilter, statusFilter, tierFilter])
  const featureColumns = matrixData?.feature_columns || []

  const columns: ColumnsType<SupportMatrixModel> = [
    {
      title: '模型',
      dataIndex: 'model_name',
      key: 'model_name',
      width: 180,
      fixed: 'left',
      sorter: (a, b) => a.model_name.localeCompare(b.model_name),
      render: (text: string, record) => (
        <Space direction="vertical" size={0}>
          <Text strong style={{ fontSize: '13px' }}>{record.display_name || text}</Text>
          {record.series && <Tag color="blue" style={{ fontSize: '11px' }}>{record.series}</Tag>}
        </Space>
      ),
    },
    {
      title: '类型',
      dataIndex: 'model_type',
      key: 'model_type',
      width: 90,
      filters: [
        { text: '文本生成', value: 'text_generative' },
        { text: '池化', value: 'pooling' },
        { text: '多模态', value: 'multimodal_generative' },
      ],
      onFilter: (value, record) => record.model_type === value,
      render: (type: string) => MODEL_TYPE_LABELS[type] || type,
    },
    {
      title: 'Tier',
      dataIndex: 'tier',
      key: 'tier',
      width: 80,
      render: (tier: string) => tier ? <Tag>{TIER_LABELS[tier] || tier}</Tag> : '-',
    },
    {
      title: '状态',
      dataIndex: 'support_status',
      key: 'support_status',
      width: 70,
      render: (status: string) => {
        const config = STATUS_CONFIG[status] || STATUS_CONFIG.unmarked
        return <span style={{ fontSize: '16px' }}>{config.label}</span>
      },
    },
    {
      title: '硬件',
      dataIndex: 'supported_hardware',
      key: 'supported_hardware',
      width: 100,
      render: (hw: string[] | null) => hw ? hw.join('/') : '-',
    },
    {
      title: '权重',
      dataIndex: 'weight_formats',
      key: 'weight_formats',
      width: 90,
      render: (wf: string[] | null) => wf ? wf.join('/') : '-',
    },
    ...featureColumns.map((col: FeatureColumn) => ({
      title: col.title,
      key: col.key,
      width: 70,
      align: 'center' as const,
      render: (_: unknown, record: SupportMatrixModel) =>
        renderFeatureCell(record.features[col.key], record.verified_features[col.key]),
    })),
  ]

  const hasMultiFilter = modelTypeFilter.length > 1 || statusFilter.length > 1 || tierFilter.length > 1
  const stats = useMemo(() => {
    if (!matrixData?.statistics) return undefined
    if (!hasMultiFilter) return matrixData.statistics
    const by_type: Record<string, number> = {}
    const by_status: Record<string, number> = {}
    const by_tier: Record<string, number> = {}
    for (const model of models) {
      by_type[model.model_type] = (by_type[model.model_type] || 0) + 1
      by_status[model.support_status] = (by_status[model.support_status] || 0) + 1
      if (model.tier) {
        by_tier[model.tier] = (by_tier[model.tier] || 0) + 1
      }
    }
    return {
      total_models: models.length,
      by_type,
      by_status,
      by_tier,
    }
  }, [hasMultiFilter, matrixData?.statistics, models])
  const syncSuccess = syncStatus?.success
  const syncTime = syncStatus?.last_sync_at

  return (
    <div>
      {syncTime && (
        <Alert
          type={syncSuccess === false ? 'error' : 'success'}
          showIcon
          className="models-section-gap"
          message={
            syncSuccess === false
              ? `⚠ 同步失败 ${formatTimezone(syncTime, 'YYYY-MM-DD HH:mm')} · ${syncStatus?.error || ''}`
              : `最近同步成功 ${formatTimezone(syncTime, 'YYYY-MM-DD HH:mm')} · ${syncStatus?.models_synced || 0} 模型 · 新增 ${syncStatus?.new_models?.length || 0} · 更新 ${syncStatus?.updated_models?.length || 0}`
          }
          closable={syncSuccess !== false}
        />
      )}

      <Card size="small" className="models-toolbar-card">
        <div className="models-toolbar">
          <Space size={10} wrap align="center">
            <Select
              mode="multiple"
              placeholder="模型类型"
              style={{ minWidth: 150 }}
              value={modelTypeFilter}
              onChange={setModelTypeFilter}
              options={[
                { label: '文本生成', value: 'text_generative' },
                { label: '池化', value: 'pooling' },
                { label: '多模态生成', value: 'multimodal_generative' },
              ]}
              allowClear
            />
            <Select
              mode="multiple"
              placeholder="支持状态"
              style={{ minWidth: 130 }}
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { label: '✅ 支持', value: 'supported' },
                { label: '🔵 实验', value: 'experimental' },
                { label: '🟡 待测', value: 'untested' },
                { label: '❌ 不支持', value: 'not_supported' },
              ]}
              allowClear
            />
            <Select
              mode="multiple"
              placeholder="Tier"
              style={{ minWidth: 120 }}
              value={tierFilter}
              onChange={setTierFilter}
              options={[
                { label: 'Core', value: 'core' },
                { label: 'Extended', value: 'extended' },
              ]}
              allowClear
            />
          </Space>
          <Space size={10} wrap align="center">
            <Button
              type="primary"
              icon={<SyncOutlined spin={syncing} />}
              loading={syncing}
              onClick={() => handleSync(false)}
            >
              同步上游
            </Button>
            <Button onClick={() => handleSync(true)} disabled={syncing}>
              Dry-run 预览
            </Button>
          </Space>
        </div>
      </Card>

      {stats && (
        <Card size="small" className="models-section-gap">
          <Space size={[20, 8]} wrap style={{ fontVariantNumeric: 'tabular-nums' }}>
            <Text type="secondary">总模型 <Text strong>{stats.total_models}</Text></Text>
            {Object.entries(stats.by_type).map(([k, v]) => (
              <Text key={k} type="secondary">{MODEL_TYPE_LABELS[k] || k} <Text strong>{v}</Text></Text>
            ))}
            {Object.entries(stats.by_status).map(([k, v]) => {
              const config = STATUS_CONFIG[k] || {}
              return <Text key={k} type="secondary">{config.label || k} <Text strong>{v}</Text></Text>
            })}
          </Space>
        </Card>
      )}

      <Card>
        <Table
          columns={columns}
          dataSource={models}
          loading={isLoading}
          rowKey="id"
          pagination={{ pageSize: 50, showSizeChanger: false, showTotal: (total) => `共 ${total} 个模型` }}
          scroll={{ x: 1200 }}
          size="small"
          locale={{
            emptyText: <Empty className="models-empty-state" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无支持矩阵数据" />,
          }}
        />
      </Card>
    </div>
  )
}
