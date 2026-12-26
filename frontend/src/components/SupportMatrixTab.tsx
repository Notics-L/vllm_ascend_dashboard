import { memo, useCallback, useMemo, useState } from 'react'
import { Table, Space, Select, Tag, Button, Alert, Empty, message, Typography } from 'antd'
import { SyncOutlined } from '@ant-design/icons'
import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { ColumnsType } from 'antd/es/table'
import { getSupportMatrix, getSyncStatus, triggerUpstreamSync } from '../services/models'
import type { SupportMatrixModel, FeatureColumn } from '../types/models'
import { formatTimezone } from '../utils/timezone'
import { LoadingState, RefreshProgress } from './LoadingFeedback'

const { Text } = Typography

const STATUS_CONFIG: Record<string, { color: string; label: string }> = {
  supported: { color: 'var(--status-success)', label: '✅' },
  experimental: { color: 'var(--brand-text, var(--brand-700))', label: '🔵' },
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

const FEATURE_HEADER_CELL = () => ({
  style: {
    wordBreak: 'normal' as const,
    overflowWrap: 'normal' as const,
    lineHeight: 1.35,
  },
})

const NOWRAP_CELL = () => ({ style: { whiteSpace: 'nowrap' as const } })
const NORMAL_BREAK_CELL = () => ({
  style: { wordBreak: 'normal' as const, overflowWrap: 'normal' as const },
})

const MODEL_TYPE_OPTIONS = [
  { label: '文本生成', value: 'text_generative' },
  { label: '池化', value: 'pooling' },
  { label: '多模态生成', value: 'multimodal_generative' },
]

const SUPPORT_STATUS_OPTIONS = [
  { label: '✅ 支持', value: 'supported' },
  { label: '🔵 实验', value: 'experimental' },
  { label: '🟡 待测', value: 'untested' },
  { label: '❌ 不支持', value: 'not_supported' },
]

const TIER_OPTIONS = [
  { label: 'Core', value: 'core' },
  { label: 'Extended', value: 'extended' },
]

const BASE_COLUMNS: ColumnsType<SupportMatrixModel> = [
  {
    title: '模型',
    dataIndex: 'model_name',
    key: 'model_name',
    width: 180,
    fixed: 'left',
    sorter: (a, b) => a.model_name.localeCompare(b.model_name),
    render: (text: string, record) => (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
        <Text strong style={{ fontSize: '13px' }}>{record.display_name || text}</Text>
        {record.series && <Tag color="blue" style={{ fontSize: '11px', marginInlineEnd: 0 }}>{record.series}</Tag>}
      </div>
    ),
  },
  {
    title: '类型',
    dataIndex: 'model_type',
    key: 'model_type',
    width: 100,
    onHeaderCell: NOWRAP_CELL,
    onCell: NOWRAP_CELL,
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
    width: 90,
    onHeaderCell: NOWRAP_CELL,
    render: (tier: string) => tier ? <Tag>{TIER_LABELS[tier] || tier}</Tag> : '—',
  },
  {
    title: '状态',
    dataIndex: 'support_status',
    key: 'support_status',
    width: 72,
    align: 'center' as const,
    onHeaderCell: NOWRAP_CELL,
    render: (status: string) => {
      const config = STATUS_CONFIG[status] || STATUS_CONFIG.unmarked
      return <span style={{ fontSize: '16px' }}>{config.label}</span>
    },
  },
  {
    title: '硬件',
    dataIndex: 'supported_hardware',
    key: 'supported_hardware',
    width: 108,
    onHeaderCell: NOWRAP_CELL,
    onCell: NORMAL_BREAK_CELL,
    render: (hw: string[] | null) => hw ? hw.join(' / ') : '—',
  },
  {
    title: '权重',
    dataIndex: 'weight_formats',
    key: 'weight_formats',
    width: 116,
    onHeaderCell: NOWRAP_CELL,
    onCell: NORMAL_BREAK_CELL,
    render: (wf: string[] | null) => wf ? wf.join(' / ') : '—',
  },
]

function renderFeatureCell(status: string | undefined, verified: boolean | undefined) {
  if (!status || status === 'unmarked') {
    return <span style={{ color: 'var(--text-tertiary)' }}>-</span>
  }
  const config = STATUS_CONFIG[status] || STATUS_CONFIG.unmarked
  return (
    <span
      style={{ fontSize: '14px', cursor: 'help' }}
      title={`${config.label} ${status}${verified ? ' · CI 验证 ✓' : ''}`}
    >
      {config.label}
      {verified && (
        <span
          style={{ color: 'var(--status-success)', fontSize: '10px', marginLeft: '2px', fontWeight: 700 }}
          aria-label="CI 验证"
        >
          ✓
        </span>
      )}
    </span>
  )
}

interface SupportMatrixTabProps {
  active?: boolean
}

const SupportMatrixTab = memo(function SupportMatrixTab({ active = true }: SupportMatrixTabProps) {
  const queryClient = useQueryClient()
  const [modelTypeFilter, setModelTypeFilter] = useState<string[]>([])
  const [statusFilter, setStatusFilter] = useState<string[]>([])
  const [tierFilter, setTierFilter] = useState<string[]>([])
  const [pageSize, setPageSize] = useState(20)
  const [syncing, setSyncing] = useState(false)

  const serverModelType = modelTypeFilter.length === 1 ? modelTypeFilter[0] : undefined
  const serverStatus = statusFilter.length === 1 ? statusFilter[0] : undefined
  const serverTier = tierFilter.length === 1 ? tierFilter[0] : undefined

  const { data: matrixData, isLoading, isFetching } = useQuery({
    queryKey: ['support-matrix', { model_type: serverModelType, support_status: serverStatus, tier: serverTier }],
    queryFn: () => getSupportMatrix({
      model_type: serverModelType,
      support_status: serverStatus,
      tier: serverTier,
    }),
    enabled: active,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  })

  const { data: syncStatus } = useQuery({
    queryKey: ['sync-status'],
    queryFn: getSyncStatus,
    enabled: active,
    staleTime: 60_000,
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

  const { mutate: triggerSyncMutate } = syncMutation
  const handleSync = useCallback((dryRun: boolean) => {
    setSyncing(true)
    triggerSyncMutate(dryRun)
  }, [triggerSyncMutate])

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

  const featureColumns = useMemo(
    () => matrixData?.feature_columns ?? [],
    [matrixData?.feature_columns],
  )

  const columns: ColumnsType<SupportMatrixModel> = useMemo(
    () => [
      ...BASE_COLUMNS,
      ...featureColumns.map((col: FeatureColumn) => ({
        title: col.title,
        key: col.key,
        width: 104,
        align: 'center' as const,
        onHeaderCell: FEATURE_HEADER_CELL,
        render: (_: unknown, record: SupportMatrixModel) =>
          renderFeatureCell(record.features[col.key], record.verified_features[col.key]),
      })),
    ],
    [featureColumns],
  )

  const pagination = useMemo(
    () => ({
      pageSize,
      showSizeChanger: true,
      pageSizeOptions: [20, 50, 100],
      onShowSizeChange: (_current: number, size: number) => setPageSize(size),
      showTotal: (total: number) => `共 ${total} 个模型`,
    }),
    [pageSize],
  )

  const tableLocale = useMemo(
    () => ({
      emptyText: (
        <Empty
          className="models-empty-state"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无支持矩阵数据"
        />
      ),
    }),
    [],
  )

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
    <div className="ws-stack">
      {syncTime && (
        <Alert
          type={syncSuccess === false ? 'error' : 'success'}
          showIcon
          message={
            syncSuccess === false
              ? `⚠ 同步失败 ${formatTimezone(syncTime, 'YYYY-MM-DD HH:mm')} · ${syncStatus?.error || ''}`
              : `最近同步成功 ${formatTimezone(syncTime, 'YYYY-MM-DD HH:mm')} · ${syncStatus?.models_synced || 0} 模型 · 新增 ${syncStatus?.new_models?.length || 0} · 更新 ${syncStatus?.updated_models?.length || 0}`
          }
          closable={syncSuccess !== false}
        />
      )}

      <section className="ws-command-bar ws-command-bar--subtle" aria-label="支持矩阵筛选工具栏">
        <div className="ws-command-bar__start">
          <Select
            mode="multiple"
            placeholder="模型类型"
            style={{ minWidth: 150 }}
            value={modelTypeFilter}
            onChange={setModelTypeFilter}
            options={MODEL_TYPE_OPTIONS}
            allowClear
          />
          <Select
            mode="multiple"
            placeholder="支持状态"
            style={{ minWidth: 130 }}
            value={statusFilter}
            onChange={setStatusFilter}
            options={SUPPORT_STATUS_OPTIONS}
            allowClear
          />
          <Select
            mode="multiple"
            placeholder="Tier"
            style={{ minWidth: 120 }}
            value={tierFilter}
            onChange={setTierFilter}
            options={TIER_OPTIONS}
            allowClear
          />
        </div>
        <div className="ws-command-bar__end">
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
        </div>
      </section>

      <section
        className="ws-section-card ws-section-card--flush models-table-card"
        style={{ position: 'relative' }}
        aria-busy={isFetching}
      >
        {isFetching && !isLoading && <RefreshProgress label="正在刷新支持矩阵" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">模型支持矩阵</h2>
          </div>
          {stats && (
            <div className="ws-section-actions">
              <Space size={[16, 4]} wrap style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12 }}>
                <Text type="secondary">总模型 <Text strong>{stats.total_models}</Text></Text>
                {Object.entries(stats.by_type).map(([k, v]) => (
                  <Text key={k} type="secondary">{MODEL_TYPE_LABELS[k] || k} <Text strong>{v}</Text></Text>
                ))}
                {Object.entries(stats.by_status).map(([k, v]) => {
                  const config = STATUS_CONFIG[k] || {}
                  return <Text key={k} type="secondary">{config.label || k} <Text strong>{v}</Text></Text>
                })}
              </Space>
            </div>
          )}
        </div>
        <div className="ws-section-body">
          {isLoading && !matrixData ? (
            <LoadingState layout="section" label="正在加载支持矩阵" />
          ) : (
            <div className={isFetching ? 'ws-table-scroll ws-stale' : 'ws-table-scroll'} role="region" tabIndex={0} aria-label="模型支持矩阵表格">
              <Table
                columns={columns}
                dataSource={models}
                rowKey="id"
                pagination={pagination}
                scroll={{ x: 'max-content' }}
                size="small"
                className="workspace-table"
                locale={tableLocale}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  )
})

export default SupportMatrixTab
