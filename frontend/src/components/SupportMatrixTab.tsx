import { memo, useCallback, useMemo, useState } from 'react'
import { Table, Select, Tag, Button, Alert, Empty, message, Tooltip, Typography } from 'antd'
import { SyncOutlined } from '@ant-design/icons'
import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { ColumnsType } from 'antd/es/table'
import { getSupportMatrix, getSyncStatus, triggerUpstreamSync } from '../services/models'
import type { SupportMatrixModel, FeatureColumn } from '../types/models'
import { formatTimezone } from '../utils/timezone'
import { BulletTrack, GeometricStatusGlyph, type GeometricStatus } from './charts/primitives'
import { LoadingState, RefreshProgress } from './LoadingFeedback'
import './SupportMatrixTab.css'

const { Text } = Typography

const STATUS_META: Record<string, { glyph: GeometricStatus; label: string }> = {
  supported: { glyph: 'supported', label: '支持' },
  experimental: { glyph: 'experimental', label: '实验性' },
  not_supported: { glyph: 'unsupported', label: '不支持' },
  untested: { glyph: 'untested', label: '待测' },
  unmarked: { glyph: 'empty', label: '未标记' },
}

function resolveStatusGlyph(status: string | undefined, verified?: boolean): GeometricStatus {
  if (!status || status === 'unmarked') return 'empty'
  if (status === 'supported' && verified) return 'verified'
  return STATUS_META[status]?.glyph ?? 'empty'
}

function computeModelReadiness(model: SupportMatrixModel, featureColumns: FeatureColumn[]) {
  const total = featureColumns.length
  if (total === 0) {
    return { supported: 0, verified: 0, experimental: 0, total: 0, pct: 0 }
  }
  let supported = 0
  let verified = 0
  let experimental = 0
  for (const col of featureColumns) {
    const status = model.features[col.key]
    if (status === 'supported') supported += 1
    else if (status === 'experimental') experimental += 1
    if (model.verified_features[col.key]) verified += 1
  }
  return {
    supported,
    verified,
    experimental,
    total,
    pct: Math.round((supported / total) * 100),
  }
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
  { label: <GeometricStatusGlyph status="supported" label="支持" size={13} />, value: 'supported' },
  { label: <GeometricStatusGlyph status="experimental" label="实验" size={13} />, value: 'experimental' },
  { label: <GeometricStatusGlyph status="untested" label="待测" size={13} />, value: 'untested' },
  { label: <GeometricStatusGlyph status="unsupported" label="不支持" size={13} />, value: 'not_supported' },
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
    render: (status: string, record) => {
      const meta = STATUS_META[status] || STATUS_META.unmarked
      const hasNote = Boolean(record.note)
      const tip = hasNote ? `${meta.label} · ${record.note}` : meta.label
      return (
        <Tooltip title={tip}>
          <span className="sm-glyph-cell">
            <GeometricStatusGlyph status={meta.glyph} hasNote={hasNote} size={15} ariaLabel={tip} />
          </span>
        </Tooltip>
      )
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

function renderFeatureCell(status: string | undefined, verified: boolean | undefined, featureTitle: string) {
  const glyph = resolveStatusGlyph(status, verified)
  const meta = (status && STATUS_META[status]) || STATUS_META.unmarked
  const tip =
    glyph === 'empty'
      ? `${featureTitle}：未标记`
      : `${featureTitle}：${meta.label}${verified ? ' · CI 已验证' : ''}`

  return (
    <Tooltip title={tip}>
      <span className="sm-glyph-cell">
        <GeometricStatusGlyph status={glyph} size={14} ariaLabel={tip} />
      </span>
    </Tooltip>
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
  const [hoveredRowId, setHoveredRowId] = useState<number | null>(null)
  const [hoveredColKey, setHoveredColKey] = useState<string | null>(null)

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
        onHeaderCell: () => ({
          className: hoveredColKey === col.key ? 'sm-col-header-active' : undefined,
          onMouseEnter: () => setHoveredColKey(col.key),
          onMouseLeave: () => setHoveredColKey((prev) => (prev === col.key ? null : prev)),
          style: {
            wordBreak: 'normal' as const,
            overflowWrap: 'normal' as const,
            lineHeight: 1.35,
          },
        }),
        onCell: (record: SupportMatrixModel) => ({
          className:
            hoveredColKey === col.key
              ? hoveredRowId === record.id
                ? 'sm-cell-active'
                : 'sm-col-active'
              : undefined,
          onMouseEnter: () => {
            setHoveredColKey(col.key)
            setHoveredRowId(record.id)
          },
        }),
        render: (_: unknown, record: SupportMatrixModel) =>
          renderFeatureCell(record.features[col.key], record.verified_features[col.key], col.title),
      })),
      ...(featureColumns.length > 0
        ? [
            {
              title: '特性就绪度',
              key: '__readiness__',
              width: 136,
              fixed: 'right' as const,
              onHeaderCell: NOWRAP_CELL,
              sorter: (a: SupportMatrixModel, b: SupportMatrixModel) =>
                computeModelReadiness(a, featureColumns).pct -
                computeModelReadiness(b, featureColumns).pct,
              render: (_: unknown, record: SupportMatrixModel) => {
                const readiness = computeModelReadiness(record, featureColumns)
                const tip = `支持 ${readiness.supported}/${readiness.total}${
                  readiness.verified > 0 ? `（CI 验证 ${readiness.verified}）` : ''
                }${readiness.experimental > 0 ? ` · 实验 ${readiness.experimental}` : ''}`
                return (
                  <Tooltip title={tip}>
                    <div className="sm-readiness-cell">
                      <BulletTrack
                        value={readiness.pct}
                        max={100}
                        tone="auto"
                        height={6}
                        ariaLabel={`${record.display_name || record.model_name} 特性就绪度 ${readiness.pct}%`}
                      />
                      <span className="sm-readiness-pct">{readiness.pct}%</span>
                    </div>
                  </Tooltip>
                )
              },
            },
          ]
        : []),
    ],
    [featureColumns, hoveredColKey, hoveredRowId],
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
              ? `同步失败 ${formatTimezone(syncTime, 'YYYY-MM-DD HH:mm')} · ${syncStatus?.error || ''}`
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
              <div className="sm-stats-inline">
                <span className="sm-stat-item">总模型 <strong>{stats.total_models}</strong></span>
                {Object.entries(stats.by_type).map(([k, v]) => (
                  <span key={k} className="sm-stat-item">{MODEL_TYPE_LABELS[k] || k} <strong>{v}</strong></span>
                ))}
                {Object.entries(stats.by_status).map(([k, v]) => {
                  const meta = STATUS_META[k]
                  return (
                    <span key={k} className="sm-stat-item">
                      {meta ? (
                        <GeometricStatusGlyph status={meta.glyph} label={meta.label} size={12} />
                      ) : (
                        <span>{k}</span>
                      )}
                      <strong>{v}</strong>
                    </span>
                  )
                })}
              </div>
            </div>
          )}
        </div>
        <div className="sm-legend-bar" aria-label="支持状态图例">
          <span className="sm-legend-title">图例</span>
          <GeometricStatusGlyph status="verified" label="支持（CI 验证）" size={13} />
          <GeometricStatusGlyph status="supported" label="支持" size={13} />
          <GeometricStatusGlyph status="experimental" label="实验性" size={13} />
          <GeometricStatusGlyph status="untested" label="待测" size={13} />
          <GeometricStatusGlyph status="unsupported" label="不支持" size={13} />
          <GeometricStatusGlyph status="empty" label="未标记" size={13} />
          <GeometricStatusGlyph status="supported" hasNote label="含备注" size={13} />
        </div>
        <div className="ws-section-body">
          {isLoading && !matrixData ? (
            <LoadingState layout="section" label="正在加载支持矩阵" />
          ) : (
            <div
              className={`sm-table-wrap ${isFetching ? 'ws-table-scroll ws-stale' : 'ws-table-scroll'}`}
              role="region"
              tabIndex={0}
              aria-label="模型支持矩阵表格"
              onMouseLeave={() => {
                setHoveredRowId(null)
                setHoveredColKey(null)
              }}
            >
              <Table
                columns={columns}
                dataSource={models}
                rowKey="id"
                pagination={pagination}
                scroll={{ x: 'max-content' }}
                size="small"
                className="workspace-table"
                locale={tableLocale}
                onRow={(record) => ({
                  className: hoveredRowId === record.id ? 'sm-row-active' : undefined,
                  onMouseEnter: () => setHoveredRowId(record.id),
                })}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  )
})

export default SupportMatrixTab
