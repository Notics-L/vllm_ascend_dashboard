import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Button,
  Empty,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd'
import {
  AppstoreOutlined,
  CheckOutlined,
  HeatMapOutlined,
  LinkOutlined,
  SearchOutlined,
  TableOutlined,
} from '@ant-design/icons'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { ColumnsType, TableProps } from 'antd/es/table'
import { getModels } from '../services/models'
import type { ModelConfig } from '../types/models'
import { formatTimezone } from '../utils/timezone'
import SupportMatrixTab from '../components/SupportMatrixTab'
import FeatureCompatibilityTab from '../components/FeatureCompatibilityTab'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import './Models.css'

const { Text } = Typography

const VALID_TABS = new Set(['overview', 'support-matrix', 'feature-compatibility'])
const VALID_STATUSES = new Set(['active', 'inactive'])

type QuickStatusOption = 'all' | 'active' | 'inactive'

interface SeriesSummary {
  series: string
  total: number
  active: number
}

function buildSeriesSummaries(items: ModelConfig[]): {
  summaries: SeriesSummary[]
  unclassifiedCount: number
} {
  const bucket = new Map<string, { total: number; active: number }>()
  let unclassifiedCount = 0

  for (const model of items) {
    const seriesName = model.series?.trim()
    if (!seriesName) {
      unclassifiedCount += 1
      continue
    }
    const existing = bucket.get(seriesName) ?? { total: 0, active: 0 }
    existing.total += 1
    if (model.status === 'active') existing.active += 1
    bucket.set(seriesName, existing)
  }

  const summaries: SeriesSummary[] = Array.from(bucket.entries())
    .map(([series, counts]) => ({
      series,
      total: counts.total,
      active: counts.active,
    }))
    .sort((a, b) => b.total - a.total || a.series.localeCompare(b.series))

  return { summaries, unclassifiedCount }
}

/**
 * 模型看板页面 - 增强版（Tab 式布局）
 * Tab 1: 模型总览（KPI 概览 + 筛选工具栏 + 模型列表 & 系列分布）
 * Tab 2: 支持矩阵（模型×特性交叉表）
 * Tab 3: 特性互操作（25×25 热力图）
 */
function Models() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [knownSeries, setKnownSeries] = useState<string[]>([])
  const [baselineSeries, setBaselineSeries] = useState<SeriesSummary[]>([])
  const [baselineUnclassified, setBaselineUnclassified] = useState(0)

  const rawTab = searchParams.get('tab')
  const activeTab = rawTab && VALID_TABS.has(rawTab) ? rawTab : 'overview'
  const searchText = searchParams.get('q') ?? ''
  const [searchInput, setSearchInput] = useState(searchText)
  const [debouncedSearchText, setDebouncedSearchText] = useState(searchText)

  useEffect(() => {
    setSearchInput(searchText)
    setDebouncedSearchText(searchText)
  }, [searchText])

  const seriesFilter = useMemo(
    () => searchParams.getAll('series').filter(Boolean),
    [searchParams],
  )
  const statusFilter = useMemo(
    () => searchParams.getAll('status').filter(item => VALID_STATUSES.has(item)),
    [searchParams],
  )

  const updateParams = useCallback(
    (mutate: (next: URLSearchParams) => void) => {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev)
          mutate(next)
          return next
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearchText(searchInput)
      if (searchInput !== searchText) {
        updateParams(next => {
          if (searchInput) next.set('q', searchInput)
          else next.delete('q')
        })
      }
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput, searchText, updateParams])

  const handleTabChange = useCallback(
    (nextTab: string) => {
      updateParams(next => {
        if (nextTab === 'overview') next.delete('tab')
        else next.set('tab', nextTab)
      })
    },
    [updateParams],
  )

  const handleSearchChange = useCallback((value: string) => {
    setSearchInput(value)
  }, [])

  const handleSeriesChange = useCallback(
    (values: string[]) => {
      updateParams(next => {
        next.delete('series')
        for (const value of values) {
          if (value) next.append('series', value)
        }
      })
    },
    [updateParams],
  )

  const handleToggleSeries = useCallback(
    (seriesName: string) => {
      const nextValues = seriesFilter.includes(seriesName)
        ? seriesFilter.filter(item => item !== seriesName)
        : [...seriesFilter, seriesName]
      handleSeriesChange(nextValues)
    },
    [handleSeriesChange, seriesFilter],
  )

  const handleStatusChange = useCallback(
    (values: string[]) => {
      updateParams(next => {
        next.delete('status')
        for (const value of values) {
          if (VALID_STATUSES.has(value)) next.append('status', value)
        }
      })
    },
    [updateParams],
  )

  const quickStatusValue: QuickStatusOption = useMemo(() => {
    if (statusFilter.length === 1) {
      return statusFilter[0] as QuickStatusOption
    }
    return 'all'
  }, [statusFilter])

  const handleQuickStatusChange = useCallback(
    (nextValue: string | number) => {
      const value = String(nextValue)
      if (value === 'active' || value === 'inactive') {
        handleStatusChange([value])
      } else {
        handleStatusChange([])
      }
    },
    [handleStatusChange],
  )

  const hasActiveFilters = Boolean(searchInput || seriesFilter.length > 0 || statusFilter.length > 0)

  const handleResetFilters = useCallback(() => {
    setSearchInput('')
    setDebouncedSearchText('')
    updateParams(next => {
      next.delete('q')
      next.delete('series')
      next.delete('status')
    })
  }, [updateParams])

  // 获取模型列表（单选系列/状态走服务端筛选，多选在客户端补充精确过滤）
  const { data: fetchedModels = [], isLoading, isFetching } = useQuery({
    queryKey: [
      'models',
      {
        search: debouncedSearchText,
        series: seriesFilter.length === 1 ? seriesFilter[0] : undefined,
        status: statusFilter.length === 1 ? statusFilter[0] : undefined,
      },
    ],
    queryFn: () =>
      getModels({
        search: debouncedSearchText || undefined,
        series: seriesFilter.length === 1 ? seriesFilter[0] : undefined,
        status: statusFilter.length === 1 ? statusFilter[0] : undefined,
      }),
    enabled: activeTab === 'overview',
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  })

  // 缓存已见过的模型系列，避免筛选后下拉选项丢失
  useEffect(() => {
    const incoming = fetchedModels.map(m => m.series).filter((item): item is string => Boolean(item))
    if (incoming.length === 0) return
    setKnownSeries(prev => {
      const merged = Array.from(new Set([...prev, ...incoming])).sort((a, b) => a.localeCompare(b))
      return merged.length === prev.length && merged.every((v, idx) => v === prev[idx]) ? prev : merged
    })
  }, [fetchedModels])

  // 在无筛选基线状态下缓存完整系列分布，单选系列时仍保留全部可切换系列
  const isUnfilteredQuery =
    !debouncedSearchText && seriesFilter.length === 0 && statusFilter.length === 0

  useEffect(() => {
    if (!isUnfilteredQuery || fetchedModels.length === 0) return
    const { summaries, unclassifiedCount } = buildSeriesSummaries(fetchedModels)
    setBaselineSeries(prev => {
      const same =
        prev.length === summaries.length
        && prev.every(
          (item, idx) =>
            item.series === summaries[idx].series
            && item.total === summaries[idx].total
            && item.active === summaries[idx].active,
        )
      return same ? prev : summaries
    })
    setBaselineUnclassified(prev => (prev === unclassifiedCount ? prev : unclassifiedCount))
  }, [fetchedModels, isUnfilteredQuery])

  const models = useMemo(() => {
    return fetchedModels.filter(model => {
      if (seriesFilter.length > 1 && (!model.series || !seriesFilter.includes(model.series))) {
        return false
      }
      if (statusFilter.length > 1 && !statusFilter.includes(model.status)) {
        return false
      }
      return true
    })
  }, [fetchedModels, seriesFilter, statusFilter])

  // 客户端派生的 KPI 概览统计（基于当前匹配数据集，零新增后端 API）
  const kpiStats = useMemo(() => {
    const total = models.length
    let active = 0
    let documented = 0
    const seriesSet = new Set<string>()

    for (const model of models) {
      if (model.status === 'active') active += 1
      if (model.official_doc_url) documented += 1
      if (model.series) seriesSet.add(model.series)
    }

    const inactive = total - active
    const activeRate = total > 0 ? Math.round((active / total) * 1000) / 10 : 0
    const docRate = total > 0 ? Math.round((documented / total) * 1000) / 10 : 0
    const seriesPreview = Array.from(seriesSet)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 3)

    return {
      total,
      active,
      inactive,
      seriesCount: seriesSet.size,
      documented,
      activeRate,
      docRate,
      seriesPreview,
    }
  }, [models])

  // 系列分布与快捷筛选数据（单选系列时结合基线缓存保留完整系列列表）
  const seriesDistribution = useMemo(() => {
    const statusFilteredSource = fetchedModels.filter(model => {
      if (statusFilter.length > 1 && !statusFilter.includes(model.status)) {
        return false
      }
      return true
    })
    const live = buildSeriesSummaries(statusFilteredSource)
    const liveMap = new Map(live.summaries.map(item => [item.series, item]))

    if (seriesFilter.length === 1) {
      const useBaseline = baselineSeries.length > 0 && !debouncedSearchText && statusFilter.length === 0
      const mergedMap = new Map<string, SeriesSummary>()

      if (useBaseline) {
        for (const item of baselineSeries) {
          mergedMap.set(item.series, item)
        }
      } else {
        for (const seriesName of knownSeries) {
          mergedMap.set(seriesName, { series: seriesName, total: 0, active: 0 })
        }
      }

      for (const [seriesName, liveItem] of liveMap.entries()) {
        mergedMap.set(seriesName, liveItem)
      }
      for (const selected of seriesFilter) {
        if (!mergedMap.has(selected)) {
          mergedMap.set(selected, { series: selected, total: 0, active: 0 })
        }
      }

      const items = Array.from(mergedMap.values()).sort(
        (a, b) => b.total - a.total || a.series.localeCompare(b.series),
      )
      const unclassifiedCount = useBaseline ? baselineUnclassified : live.unclassifiedCount
      const totalAcross = items.reduce((sum, item) => sum + item.total, 0) + unclassifiedCount
      const activeAcross = items.reduce((sum, item) => sum + item.active, 0)
      return {
        items,
        totalAcross,
        activeAcross,
        unclassifiedCount,
        partialNotice: !useBaseline && knownSeries.length > liveMap.size,
      }
    }

    const mergedMap = new Map<string, SeriesSummary>(liveMap)
    for (const selected of seriesFilter) {
      if (!mergedMap.has(selected)) {
        mergedMap.set(selected, { series: selected, total: 0, active: 0 })
      }
    }

    const items = Array.from(mergedMap.values()).sort(
      (a, b) => b.total - a.total || a.series.localeCompare(b.series),
    )
    const totalAcross = statusFilteredSource.length
    const activeAcross = statusFilteredSource.filter(m => m.status === 'active').length
    return {
      items,
      totalAcross,
      activeAcross,
      unclassifiedCount: live.unclassifiedCount,
      partialNotice: false,
    }
  }, [
    baselineSeries,
    baselineUnclassified,
    debouncedSearchText,
    fetchedModels,
    knownSeries,
    seriesFilter,
    statusFilter,
  ])

  // 从已缓存系列 + 当前 URL 选中系列生成完整下拉选项
  const seriesOptions = useMemo(
    () =>
      Array.from(new Set([...knownSeries, ...seriesFilter]))
        .sort((a, b) => a.localeCompare(b))
        .map(series => ({
          label: series,
          value: series,
        })),
    [knownSeries, seriesFilter],
  )

  const handleTableChange = useCallback<NonNullable<TableProps<ModelConfig>['onChange']>>(
    (_pagination, filters) => {
      const nextStatus = Array.isArray(filters.status)
        ? filters.status.map(String).filter(item => VALID_STATUSES.has(item))
        : []
      const same =
        nextStatus.length === statusFilter.length
        && nextStatus.every((value, idx) => value === statusFilter[idx])
      if (!same) {
        handleStatusChange(nextStatus)
      }
    },
    [handleStatusChange, statusFilter],
  )

  // 表格列定义
  const columns: ColumnsType<ModelConfig> = useMemo(
    () => [
      {
        title: '模型名称',
        dataIndex: 'model_name',
        key: 'model_name',
        width: 210,
        sorter: (a, b) => a.model_name.localeCompare(b.model_name),
        render: (text: string, record: ModelConfig) => (
          <Space direction="vertical" size={0} className="stripe-model-name-cell">
            <Text strong className="stripe-model-name">{text}</Text>
            {record.series && (
              <Tag color="blue" className="stripe-series-tag">{record.series}</Tag>
            )}
          </Space>
        ),
      },
      {
        title: '官方文档',
        key: 'official_doc_url',
        width: 112,
        render: (_: unknown, record: ModelConfig) => {
          if (!record.official_doc_url) return <span className="stripe-empty-text">-</span>
          return (
            <a
              href={record.official_doc_url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="stripe-doc-link"
            >
              查看文档 <LinkOutlined />
            </a>
          )
        },
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        width: 88,
        filters: [
          { text: '活跃', value: 'active' },
          { text: '未激活', value: 'inactive' },
        ],
        filteredValue: statusFilter.length > 0 ? statusFilter : null,
        onFilter: (value, record) => record.status === value,
        render: (status: string) => (
          <Tag
            color={status === 'active' ? 'success' : 'default'}
            className="stripe-status-tag"
          >
            {status === 'active' ? '活跃' : '未激活'}
          </Tag>
        ),
      },
      {
        title: '更新时间',
        dataIndex: 'updated_at',
        key: 'updated_at',
        width: 176,
        onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
        onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
        sorter: (a, b) => new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime(),
        render: (date: string) => (
          <span className="stripe-date-text" style={{ whiteSpace: 'nowrap' }}>
            {formatTimezone(date)}
          </span>
        ),
      },
    ],
    [statusFilter],
  )

  const handleModelRow = useCallback(
    (record: ModelConfig) => ({
      onClick: () => navigate(`/models/${record.id}`),
      style: { cursor: 'pointer' },
    }),
    [navigate],
  )

  const overviewPagination = useMemo(
    () => ({
      pageSize: 20,
      showSizeChanger: false,
      hideOnSinglePage: true,
      showTotal: (total: number) => `共 ${total} 个模型`,
    }),
    [],
  )

  const distributionActiveRate = seriesDistribution.totalAcross > 0
    ? Math.round((seriesDistribution.activeAcross / seriesDistribution.totalAcross) * 1000) / 10
    : 0
  const maxSeriesTotal = useMemo(
    () => Math.max(...seriesDistribution.items.map(item => item.total), 1),
    [seriesDistribution.items],
  )

  const renderOverviewTab = () => (
        <div className="ws-stack models-overview-stack">
          {/* 1. Client-Derived 4-Col KPI Band */}
          <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="模型统计概览">
            <div className="ws-kpi-item">
              <span className="ws-kpi-label">
                <span className="ws-kpi-dot" aria-hidden />
                <span>模型总数</span>
              </span>
              <span className="ws-kpi-value">{kpiStats.total}</span>
              <span className="ws-kpi-meta">
                {hasActiveFilters ? '当前筛选命中' : '已纳管验证模型'}
              </span>
            </div>

            <div className="ws-kpi-item ws-kpi-item--success">
              <span className="ws-kpi-label">
                <span className="ws-kpi-dot" aria-hidden />
                <span>活跃模型</span>
              </span>
              <span className="ws-kpi-value">{kpiStats.active}</span>
              <span className="ws-kpi-meta">
                {kpiStats.total > 0
                  ? `活跃率 ${kpiStats.activeRate}% · ${kpiStats.inactive} 未激活`
                  : '暂无数据'}
              </span>
            </div>

            <div className="ws-kpi-item ws-kpi-item--brand">
              <span className="ws-kpi-label">
                <span className="ws-kpi-dot" aria-hidden />
                <span>模型系列</span>
              </span>
              <span className="ws-kpi-value">{kpiStats.seriesCount}</span>
              <span className="ws-kpi-meta">
                {kpiStats.seriesPreview.length > 0
                  ? `${kpiStats.seriesPreview.join(' · ')}${kpiStats.seriesCount > 3 ? ' 等' : ''}`
                  : '暂无系列分组'}
              </span>
            </div>

            <div className="ws-kpi-item">
              <span className="ws-kpi-label">
                <span className="ws-kpi-dot" aria-hidden />
                <span>文档已关联</span>
              </span>
              <span className="ws-kpi-value">{kpiStats.documented}</span>
              <span className="ws-kpi-meta">
                {kpiStats.total > 0 ? `文档覆盖率 ${kpiStats.docRate}%` : '暂无数据'}
              </span>
            </div>
          </section>

          {/* 2. Unified Command Bar */}
          <section
            className="ws-command-bar ws-command-bar--subtle models-command-bar"
            aria-label="模型筛选工具栏"
          >
            <div className="ws-command-bar__start">
              <Input
                placeholder="搜索模型名称"
                prefix={<SearchOutlined />}
                className="stripe-search-input"
                value={searchInput}
                onChange={(e) => handleSearchChange(e.target.value)}
                allowClear
              />
              <Select
                mode="multiple"
                placeholder="模型系列"
                className="stripe-filter-select"
                value={seriesFilter}
                onChange={handleSeriesChange}
                options={seriesOptions}
                maxTagCount="responsive"
                allowClear
              />
            </div>

            <div className="ws-command-bar__end">
              <Segmented
                size="middle"
                aria-label="按模型状态快速筛选"
                value={quickStatusValue}
                onChange={handleQuickStatusChange}
                options={[
                  { label: '全部', value: 'all' },
                  { label: '活跃', value: 'active' },
                  { label: '未激活', value: 'inactive' },
                ]}
              />
              {hasActiveFilters && (
                <>
                  <span className="ws-command-bar__divider" aria-hidden />
                  <Button onClick={handleResetFilters}>
                    重置筛选
                  </Button>
                </>
              )}
            </div>
          </section>

          {/* 3. Main 8/4 Asymmetric Bento Band */}
          <section className="ws-bento-8-4 ws-bento-align-start models-main-band">
            {/* Left 8 Cols: Framed Models Table */}
            <div className="ws-section-card ws-section-card--flush models-table-card" style={{ position: 'relative' }} aria-busy={isFetching}>
              {isFetching && !isLoading && <RefreshProgress label="正在刷新模型列表" />}
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h2 className="ws-section-title">模型列表</h2>
                </div>
                <div className="ws-section-actions">
                  <span className="models-table-meta">
                    共 {models.length} 个模型
                  </span>
                </div>
              </div>

              <div className="ws-section-body">
                {isLoading && fetchedModels.length === 0 ? (
                  <LoadingState layout="section" label="正在加载模型列表" />
                ) : (
                  <div className={isFetching ? 'ws-table-scroll ws-stale' : 'ws-table-scroll'} role="region" tabIndex={0} aria-label="模型验证列表">
                    <Table
                      columns={columns}
                      dataSource={models}
                      rowKey="id"
                      onChange={handleTableChange}
                      locale={{
                        emptyText: hasActiveFilters ? (
                          <Empty
                            className="models-empty-state"
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description="当前筛选条件下暂无匹配模型"
                          >
                            <Button type="primary" size="small" onClick={handleResetFilters}>
                              清空筛选条件
                            </Button>
                          </Empty>
                        ) : (
                          <Empty
                            className="models-empty-state"
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description="暂无模型数据"
                          />
                        ),
                      }}
                      pagination={overviewPagination}
                      scroll={{ x: 'max-content' }}
                      className="workspace-table"
                      onRow={handleModelRow}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Right 4 Cols: Series Distribution & Quick Filter */}
            <aside
              className="ws-section-card models-series-card"
              aria-label="模型系列分布与快速筛选"
            >
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h2 className="ws-section-title">系列分布</h2>
                  <p className="ws-section-subtitle">
                    点击系列快速切换筛选{seriesFilter.length > 0 ? ` · 已选 ${seriesFilter.length} 项` : ''}
                  </p>
                </div>
                {seriesFilter.length > 0 && (
                  <div className="ws-section-actions">
                    <Button
                      type="link"
                      size="small"
                      className="models-series-clear"
                      onClick={() => handleSeriesChange([])}
                    >
                      清除系列
                    </Button>
                  </div>
                )}
              </div>

              <div className="ws-section-body">
                {seriesDistribution.items.length > 0 ? (
                  <>
                    <div className="models-series-legend" aria-label="柱条双色图例">
                      <span className="models-series-legend-item">
                        <span className="models-series-legend-swatch models-series-legend-swatch--active" aria-hidden="true" />
                        <span>活跃</span>
                      </span>
                      <span className="models-series-legend-item">
                        <span className="models-series-legend-swatch models-series-legend-swatch--inactive" aria-hidden="true" />
                        <span>未激活</span>
                      </span>
                    </div>
                    <div className="models-series-list">
                      {seriesDistribution.items.map((item, idx) => {
                        const isSelected = seriesFilter.includes(item.series)
                        const inactive = Math.max(0, item.total - item.active)
                        const sharePct = seriesDistribution.totalAcross > 0
                          ? Math.round((item.total / seriesDistribution.totalAcross) * 1000) / 10
                          : 0
                        const barWidth = item.total > 0 ? Math.max((item.total / maxSeriesTotal) * 100, 4) : 0
                        const itemSummary = `${item.series}：共 ${item.total} 个模型（${item.active} 活跃，${inactive} 未激活，占 ${sharePct}%）`

                        return (
                          <button
                            key={item.series}
                            type="button"
                            className={isSelected ? 'models-series-item is-active' : 'models-series-item'}
                            aria-pressed={isSelected}
                            aria-label={itemSummary}
                            title={itemSummary}
                            onClick={() => handleToggleSeries(item.series)}
                          >
                            <div className="models-series-item-head">
                              <span className="models-series-name-wrap">
                                <span className="models-series-rank" aria-hidden="true">{idx + 1}</span>
                                <span className="models-series-name">{item.series}</span>
                                {isSelected && (
                                  <CheckOutlined className="models-series-check" aria-hidden="true" />
                                )}
                              </span>
                              <span className="models-series-counts">
                                <strong className="models-series-total">{item.total}</strong>
                                <span className="models-series-sub">
                                  {item.total > 0
                                    ? `${item.active} 活跃${inactive > 0 ? ` · ${inactive} 未激活` : ''} · ${sharePct}%`
                                    : '0 项'}
                                </span>
                              </span>
                            </div>
                            <div className="models-series-bar-track" aria-hidden="true">
                              {item.total > 0 && (
                                <div
                                  className="models-series-bar-group"
                                  style={{ width: `${barWidth}%` }}
                                >
                                  {item.active > 0 && (
                                    <span
                                      className="models-series-bar-active"
                                      style={{ flexGrow: item.active }}
                                    />
                                  )}
                                  {inactive > 0 && (
                                    <span
                                      className="models-series-bar-inactive"
                                      style={{ flexGrow: inactive }}
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </>
                ) : (
                  <div className="ws-empty-state models-series-empty">
                    <span>暂无系列分布数据</span>
                  </div>
                )}
              </div>

              <div className="ws-section-footer models-series-footer">
                <span className="models-series-footer-label">
                  {seriesDistribution.unclassifiedCount > 0
                    ? `总体活跃率 · ${seriesDistribution.unclassifiedCount} 未归类`
                    : '总体活跃率'}
                </span>
                <span className="models-series-footer-value">
                  {seriesDistribution.totalAcross > 0
                    ? `${distributionActiveRate}% (${seriesDistribution.activeAcross}/${seriesDistribution.totalAcross})`
                    : '-'}
                </span>
              </div>
            </aside>
          </section>
        </div>
  )

  const tabItems = [
    {
      key: 'overview',
      label: (
        <span>
          <AppstoreOutlined /> 模型总览
        </span>
      ),
      children: activeTab === 'overview' ? renderOverviewTab() : null,
    },
    {
      key: 'support-matrix',
      label: (
        <span>
          <TableOutlined /> 支持矩阵
        </span>
      ),
      children: activeTab === 'support-matrix' ? <SupportMatrixTab active /> : null,
    },
    {
      key: 'feature-compatibility',
      label: (
        <span>
          <HeatMapOutlined /> 特性互操作
        </span>
      ),
      children: activeTab === 'feature-compatibility' ? <FeatureCompatibilityTab active /> : null,
    },
  ]

  return (
    <div className="stripe-models-page ws-container-scope ws-stack">
      <Tabs
        className="workspace-tabs"
        activeKey={activeTab}
        onChange={handleTabChange}
        items={tabItems}
      />
    </div>
  )
}

export default Models
