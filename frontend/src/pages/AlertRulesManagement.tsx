import { usePermissions } from '../hooks/usePermissions'
import { responseErrorText } from '../utils/requestError'
import { useMemo, useState } from 'react'
import {
  App, Button, Card, Col, Empty, Form, Input, InputNumber, Modal, Popconfirm, Row, Segmented, Select, Space,
  Switch, Table, Tag, Typography, Divider, Radio,
} from 'antd'
import {
  DeleteOutlined, EditOutlined, HistoryOutlined, PlusOutlined, MinusCircleOutlined,
  ReloadOutlined, SearchOutlined,
} from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import { EChartBox, type EChartsOption } from '../components/charts/EChartBox'
import { useChartPalette } from '../utils/chartPalette'
import {
  AlertRule, AlertRuleCreate, AlertRuleUpdate, AlertCondition, AlertHistory,
  METRIC_FIELD_OPTIONS, OPERATOR_OPTIONS,
  getAlertRules, getAlertRuleHistory, createAlertRule, updateAlertRule, deleteAlertRule,
} from '../services/alertRules'
import { getEnabledResourceClusters, getClusterSummary, ResourceNodeInfo } from '../services/resourceDashboard'

const { Text } = Typography

type RuleStatusFilter = 'all' | 'enabled' | 'disabled'

const MONO_FONT_FAMILY =
  "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace)"

const newCondition = (): AlertCondition => ({ metric_field: 'npu_utilization', operator: '>', threshold: 0, is_exclude: false })

function AlertRulesManagement() {
  const { message } = App.useApp()
  const palette = useChartPalette()
  const can = usePermissions()
  const queryClient = useQueryClient()
  const [form] = Form.useForm()
  const [modalOpen, setModalOpen] = useState(false)
  const [editingRule, setEditingRule] = useState<AlertRule | null>(null)
  const [historyModalOpen, setHistoryModalOpen] = useState(false)
  const [historyRuleId, setHistoryRuleId] = useState<number | null>(null)
  const [clusterNodes, setClusterNodes] = useState<ResourceNodeInfo[]>([])
  const [nodesLoading, setNodesLoading] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [statusFilter, setStatusFilter] = useState<RuleStatusFilter>('all')
  const [clusterFilter, setClusterFilter] = useState<number | 'global' | undefined>(undefined)

  // Condition groups local state
  const [groups, setGroups] = useState<{ logic: string; conditions: AlertCondition[] }[]>([
    { logic: 'AND', conditions: [newCondition()] },
  ])

  const {
    data: rules = [],
    isLoading: rulesLoading,
    isFetching: rulesFetching,
    refetch: refetchRules,
  } = useQuery({ queryKey: ['alert-rules'], queryFn: getAlertRules })
  const { data: clusters = [] } = useQuery({ queryKey: ['resource-clusters-enabled'], queryFn: getEnabledResourceClusters, enabled: can('resource.read') })
  const {
    data: ruleHistories = [],
    isLoading: historyLoading,
    isFetching: historyFetching,
  } = useQuery({
    queryKey: ['alert-rule-history', historyRuleId],
    queryFn: () => (historyRuleId ? getAlertRuleHistory(historyRuleId) : Promise.resolve([])),
    enabled: !!historyRuleId,
  })

  const createMutation = useMutation({
    mutationFn: createAlertRule,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alert-rules'] })
      message.success('已创建')
      setModalOpen(false)
      form.resetFields()
      setGroups([{ logic: 'AND', conditions: [newCondition()] }])
    },
    onError: (e) => message.error(responseErrorText(e) || '创建失败'),
  })
  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: AlertRuleUpdate }) => updateAlertRule(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alert-rules'] })
      message.success('已更新')
      setModalOpen(false)
      setEditingRule(null)
      form.resetFields()
    },
    onError: (e) => message.error(responseErrorText(e) || '更新失败'),
  })
  const deleteMutation = useMutation({
    mutationFn: deleteAlertRule,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alert-rules'] })
      message.success('已删除')
    },
    onError: () => message.error('删除失败'),
  })

  const loadClusterNodes = async (clusterId: number | null) => {
    if (!clusterId || !can('resource.read')) { setClusterNodes([]); return }
    setNodesLoading(true)
    try { const s = await getClusterSummary(clusterId); setClusterNodes(s.node_resources || []) }
    catch { setClusterNodes([]) }
    finally { setNodesLoading(false) }
  }

  const openCreateModal = () => {
    setEditingRule(null)
    setClusterNodes([])
    form.resetFields()
    form.setFieldsValue({ enabled: true, notify_email: true })
    setGroups([{ logic: 'AND', conditions: [newCondition()] }])
    setModalOpen(true)
  }

  const openEditModal = (rule: AlertRule) => {
    setEditingRule(rule)
    form.setFieldsValue({
      name: rule.name, cluster_id: rule.cluster_id, node_name: rule.node_name,
      enabled: rule.enabled, notify_email: rule.notify_email, notification_email: rule.notification_email,
    })
    setGroups(rule.groups.map(g => ({ logic: g.logic, conditions: g.conditions.map(c => ({ ...c })) })))
    loadClusterNodes(rule.cluster_id ?? null)
    setModalOpen(true)
  }

  const openHistoryModal = (ruleId: number) => { setHistoryRuleId(ruleId); setHistoryModalOpen(true) }

  const submitForm = async () => {
    const values = await form.validateFields()
    // Clean empty conditions
    const cleaned = groups.map(g => ({ ...g, conditions: g.conditions.filter(c => c.metric_field && c.threshold !== undefined) })).filter(g => g.conditions.length > 0)
    if (cleaned.length === 0) { message.error('至少需要一个条件'); return }
    if (editingRule) {
      updateMutation.mutate({ id: editingRule.id, data: { ...values, groups: cleaned } })
    } else {
      createMutation.mutate({ ...values, groups: cleaned } as AlertRuleCreate)
    }
  }

  const fm = (field: string) => METRIC_FIELD_OPTIONS.find(o => o.value === field)?.label || field

  const clusterNameById = useMemo(
    () => new Map(clusters.map(c => [c.id, c.name])),
    [clusters],
  )

  const kpiStats = useMemo(() => {
    const total = rules.length
    const enabled = rules.filter(r => r.enabled).length
    const paused = total - enabled
    const emailEnabled = rules.filter(r => r.notify_email).length
    const triggered = rules.filter(r => Boolean(r.last_triggered_at)).length
    const recentTriggered = rules.filter(
      r => r.last_triggered_at && dayjs().diff(dayjs(r.last_triggered_at), 'hour') < 24,
    ).length
    return { total, enabled, paused, emailEnabled, triggered, recentTriggered }
  }, [rules])

  const hasActiveFilters = Boolean(searchText.trim() || statusFilter !== 'all' || clusterFilter !== undefined)

  const filteredRules = useMemo(() => {
    const keyword = searchText.trim().toLowerCase()
    return rules.filter(rule => {
      if (statusFilter === 'enabled' && !rule.enabled) return false
      if (statusFilter === 'disabled' && rule.enabled) return false
      if (clusterFilter === 'global' && rule.cluster_id !== null) return false
      if (typeof clusterFilter === 'number' && rule.cluster_id !== clusterFilter) return false
      if (!keyword) return true
      const clusterName = rule.cluster_id ? (clusterNameById.get(rule.cluster_id) ?? String(rule.cluster_id)) : '全部集群'
      const metricLabels = (rule.groups || []).flatMap(g =>
        g.conditions.map(c => `${c.metric_field} ${fm(c.metric_field)}`),
      )
      return [rule.name, rule.node_name ?? '', clusterName, ...metricLabels]
        .some(value => value.toLowerCase().includes(keyword))
    })
  }, [rules, statusFilter, clusterFilter, searchText, clusterNameById])

  const resetFilters = () => {
    setSearchText('')
    setStatusFilter('all')
    setClusterFilter(undefined)
  }

  const historyRule = useMemo(
    () => rules.find(r => r.id === historyRuleId) ?? null,
    [rules, historyRuleId],
  )

  const historyThresholds = useMemo(() => {
    if (!historyRule) return [] as Array<{ threshold: number; label: string }>
    const seen = new Set<number>()
    const items: Array<{ threshold: number; label: string }> = []
    for (const group of historyRule.groups || []) {
      for (const cond of group.conditions || []) {
        if (
          typeof cond.threshold === 'number' &&
          Number.isFinite(cond.threshold) &&
          !seen.has(cond.threshold)
        ) {
          seen.add(cond.threshold)
          items.push({
            threshold: cond.threshold,
            label: `${cond.operator} ${cond.threshold}`,
          })
        }
      }
    }
    return items
  }, [historyRule])

  const historyTimelineOption = useMemo<EChartsOption | null>(() => {
    if (!ruleHistories.length) return null
    const sorted = [...ruleHistories].sort(
      (a, b) => dayjs(a.triggered_at).valueOf() - dayjs(b.triggered_at).valueOf(),
    )
    const xLabels = sorted.map(item => dayjs(item.triggered_at).format('MM-DD HH:mm'))
    const numericValues = sorted
      .map(item => item.actual_value)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    const allY = [...numericValues, ...historyThresholds.map(item => item.threshold)]
    const rawMin = allY.length ? Math.min(...allY) : 0
    const rawMax = allY.length ? Math.max(...allY) : 100
    const span = rawMax - rawMin
    const pad = span > 0 ? span * 0.18 : Math.max(Math.abs(rawMax) * 0.15, 1)
    const yMin = rawMin >= 0 ? Math.max(0, Math.floor(rawMin - pad)) : Math.floor(rawMin - pad)
    const yMax = Math.ceil(rawMax + pad)

    return {
      animation: false,
      grid: { top: 20, right: 20, bottom: 24, left: 46 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params]
          const first = list[0] as { dataIndex?: number } | undefined
          const idx = first?.dataIndex ?? -1
          const rec = sorted[idx]
          if (!rec) return ''
          const scope = [rec.cluster_name, rec.node_name].filter(Boolean).join(' / ') || '全局'
          const notifyText = rec.notification_sent ? '已通知' : '通知失败'
          return [
            `<div style="font-variant-numeric:tabular-nums">`,
            `<div style="font-weight:600;margin-bottom:4px">${dayjs(rec.triggered_at).format('YYYY-MM-DD HH:mm:ss')}</div>`,
            `<div>实际值：<strong style="color:${palette.danger}">${rec.actual_value}</strong></div>`,
            `<div style="color:${palette.textSecondary};font-size:11px;margin-top:2px">${scope} · ${notifyText}</div>`,
            `</div>`,
          ].join('')
        },
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: { color: palette.textSecondary, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        min: yMin,
        max: yMax,
        splitNumber: 3,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.textSecondary, fontSize: 11 },
        splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
      },
      series: [
        {
          name: '实际值',
          type: 'line',
          showSymbol: true,
          symbolSize: 7,
          lineStyle: { color: palette.danger, width: 1.75 },
          areaStyle: {
            color: palette.isDark
              ? 'rgba(251, 100, 115, 0.14)'
              : 'rgba(224, 46, 61, 0.10)',
          },
          data: sorted.map(item => ({
            value: item.actual_value,
            symbol: item.notification_sent ? 'circle' : 'diamond',
            itemStyle: {
              color: item.notification_sent ? palette.danger : palette.warning,
              borderColor: palette.surface,
              borderWidth: 1.5,
            },
          })),
          markLine: historyThresholds.length > 0
            ? {
                symbol: ['none', 'none'],
                silent: true,
                lineStyle: { color: palette.warning, type: 'dashed', width: 1.5 },
                label: {
                  position: 'insideEndTop',
                  color: palette.warningInk,
                  fontSize: 11,
                  formatter: (p: { name?: string }) => p.name || '',
                },
                data: historyThresholds.map(item => ({
                  yAxis: item.threshold,
                  name: `阈值 ${item.label}`,
                })),
              }
            : undefined,
        },
      ],
    }
  }, [ruleHistories, historyThresholds, palette])

  const rulesColumns: ColumnsType<AlertRule> = [
    { title: '名称', dataIndex: 'name', width: 160 },
    { title: '条件', width: 300, render: (_, r) => (
      <Space size={[6, 6]} wrap>
        {(r.groups || []).map((g, gi) => (
          <span
            key={gi}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 4,
              padding: '2px 8px',
              borderRadius: 6,
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
              fontFamily: MONO_FONT_FAMILY,
              fontSize: 12,
              lineHeight: '18px',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {gi > 0 && (
              <span style={{ color: 'var(--text-tertiary)', fontSize: 10, fontWeight: 600 }}>
                AND
              </span>
            )}
            {g.conditions.map((c, ci) => (
              <span key={ci} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                {ci > 0 && (
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 10, fontWeight: 600 }}>
                    {g.logic === 'OR' ? 'OR' : 'AND'}
                  </span>
                )}
                {c.is_exclude ? (
                  <span style={{ color: 'var(--danger-ink)', fontWeight: 600 }}>NOT</span>
                ) : null}
                <span style={{ color: 'var(--text-secondary)' }}>{fm(c.metric_field)}</span>
                <span style={{ color: 'var(--brand-700)', fontWeight: 600 }}>{c.operator}</span>
                <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{c.threshold}</span>
              </span>
            ))}
          </span>
        ))}
      </Space>
    )},
    { title: '集群', dataIndex: 'cluster_id', width: 110, render: v => v ? <Tag bordered={false} color="green">{clusterNameById.get(v) || v}</Tag> : <Tag bordered={false} color="blue">全部</Tag> },
    {
      title: '节点',
      dataIndex: 'node_name',
      width: 150,
      render: v => v ? (
        <Tag
          bordered={false}
          style={{
            background: 'var(--merged-surface)',
            color: 'var(--merged-ink)',
            border: '1px solid var(--merged-border)',
            fontFamily: MONO_FONT_FAMILY,
            fontSize: 12,
            fontVariantNumeric: 'tabular-nums',
            marginInlineEnd: 0,
          }}
        >
          {v}
        </Tag>
      ) : (
        <Text type="secondary">集群级</Text>
      ),
    },
    { title: '启用', dataIndex: 'enabled', width: 60, render: v => <Tag bordered={false} color={v ? 'green' : 'default'}>{v ? '是' : '否'}</Tag> },
    { title: '上次触发', dataIndex: 'last_triggered_at', width: 130, render: v => v ? <span style={{ fontVariantNumeric: 'tabular-nums' }}>{dayjs(v).format('MM-DD HH:mm')}</span> : <Text type="secondary">-</Text> },
    {
      title: '操作', width: 200, render: (_, r) => (
        <Space>
          {can('alert.edit') && (<Button size="small" icon={<EditOutlined />} onClick={() => openEditModal(r)}>编辑</Button>)}
          <Button size="small" icon={<HistoryOutlined />} onClick={() => openHistoryModal(r.id)}>历史</Button>
          {can('alert.delete') && (<Popconfirm title="确认删除？" onConfirm={() => deleteMutation.mutate(r.id)}>
            <Button size="small" danger icon={<DeleteOutlined />} aria-label={`删除告警规则 ${r.name}`} />
          </Popconfirm>)}
        </Space>
      ),
    },
  ]

  const historyColumns: ColumnsType<AlertHistory> = [
    { title: '规则', dataIndex: 'rule_name', width: 120 },
    { title: '实际值', dataIndex: 'actual_value', width: 100, render: v => <Text style={{ color: 'var(--status-danger)', fontWeight: 'bold', fontVariantNumeric: 'tabular-nums' }}>{v}</Text> },
    { title: '集群', dataIndex: 'cluster_name', width: 120, render: v => v || '-' },
    { title: '节点', dataIndex: 'node_name', width: 140, render: v => v || '-' },
    { title: '触发时间', dataIndex: 'triggered_at', width: 160, render: v => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{dayjs(v).format('YYYY-MM-DD HH:mm:ss')}</span> },
    { title: '通知', dataIndex: 'notification_sent', width: 70, render: (v, r) => v ? <Tag bordered={false} color="green">已发</Tag> : <Tag bordered={false} color="red" title={r.notification_error || ''}>失败</Tag> },
  ]

  return (
    <div className="stripe-page-container ws-container-scope ws-stack ws-viewport-page">
      {/* Client-derived 4-col KPI summary band */}
      <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="告警规则概览">
        <button
          type="button"
          className={`ws-kpi-item${statusFilter === 'all' ? ' is-active' : ''}`}
          aria-pressed={statusFilter === 'all'}
          onClick={() => setStatusFilter('all')}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>规则总数</span>
          </span>
          <span className="ws-kpi-value">{kpiStats.total}</span>
          <span className="ws-kpi-meta">邮件通知 {kpiStats.emailEnabled} 条</span>
        </button>

        <button
          type="button"
          className={`ws-kpi-item ws-kpi-item--success${statusFilter === 'enabled' ? ' is-active' : ''}`}
          aria-pressed={statusFilter === 'enabled'}
          onClick={() => setStatusFilter('enabled')}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>已启用</span>
          </span>
          <span className="ws-kpi-value">{kpiStats.enabled}</span>
          <span className="ws-kpi-meta">
            {kpiStats.total > 0 ? `启用占比 ${Math.round((kpiStats.enabled / kpiStats.total) * 100)}%` : '暂无规则'}
          </span>
        </button>

        <button
          type="button"
          className={`ws-kpi-item ws-kpi-item--warning${statusFilter === 'disabled' ? ' is-active' : ''}`}
          aria-pressed={statusFilter === 'disabled'}
          onClick={() => setStatusFilter('disabled')}
        >
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>已暂停</span>
          </span>
          <span className="ws-kpi-value">{kpiStats.paused}</span>
          <span className="ws-kpi-meta">当前未参与巡检</span>
        </button>

        <div className={`ws-kpi-item ${kpiStats.recentTriggered > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--brand'}`}>
          <span className="ws-kpi-label">
            <span className="ws-kpi-dot" aria-hidden="true" />
            <span>触发统计</span>
          </span>
          <span className="ws-kpi-value">{kpiStats.triggered}</span>
          <span className="ws-kpi-meta">近 24h 触发 {kpiStats.recentTriggered} 条</span>
        </div>
      </section>

      {/* Unified Command Bar */}
      <section className="ws-command-bar ws-command-bar--subtle" aria-label="告警规则筛选与操作">
        <div className="ws-command-bar__start">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索规则名称、节点或指标…"
            value={searchText}
            onChange={e => setSearchText(e.target.value)}
            style={{ width: 240, maxWidth: '100%' }}
          />
          <Select<number | 'global'>
            allowClear
            placeholder="筛选集群范围"
            style={{ minWidth: 160 }}
            value={clusterFilter}
            onChange={setClusterFilter}
            options={[
              { label: '全部集群规则', value: 'global' },
              ...clusters.map(c => ({ label: c.name, value: c.id })),
            ]}
          />
          <Segmented
            aria-label="按启用状态筛选"
            value={statusFilter}
            onChange={v => setStatusFilter(v as RuleStatusFilter)}
            options={[
              { label: '全部', value: 'all' },
              { label: '已启用', value: 'enabled' },
              { label: '已暂停', value: 'disabled' },
            ]}
          />
          {hasActiveFilters && (
            <Button onClick={resetFilters}>重置筛选</Button>
          )}
        </div>
        <div className="ws-command-bar__end">
          <Button icon={<ReloadOutlined />} loading={rulesFetching} onClick={() => void refetchRules()}>
            刷新
          </Button>
          <span className="ws-command-bar__divider" aria-hidden="true" />
          {can('alert.edit') && (<Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>新增规则</Button>)}
        </div>
      </section>

      {/* Framed Table */}
      <section
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
        aria-busy={rulesFetching || undefined}
      >
        {rulesFetching && rules.length > 0 && <RefreshProgress label="正在刷新告警规则" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">规则列表</h2>
          </div>
          <div className="ws-section-actions">
            <Tag bordered={false}>
              {hasActiveFilters ? `显示 ${filteredRules.length} / ${rules.length} 条` : `共 ${rules.length} 条`}
            </Tag>
          </div>
        </div>
        <div className="ws-section-body">
          {rulesLoading && rules.length === 0 ? (
            <LoadingState layout="section" label="正在加载告警规则…" />
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="告警规则列表">
              <Table<AlertRule>
                className="workspace-table"
                rowKey="id"
                dataSource={filteredRules}
                columns={rulesColumns}
                scroll={filteredRules.length > 0 ? { x: 1080 } : undefined}
                locale={{
                  emptyText: hasActiveFilters ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前筛选条件下暂无匹配规则" style={{ padding: '24px 0' }}>
                      <Button size="small" onClick={resetFilters}>重置筛选</Button>
                    </Empty>
                  ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无告警规则" style={{ padding: '24px 0' }} />
                  ),
                }}
              />
            </div>
          )}
        </div>
      </section>

      {/* Create/Edit Modal */}
      <Modal title={editingRule ? '编辑告警规则' : '新增告警规则'} open={modalOpen}
        onCancel={() => { setModalOpen(false); setEditingRule(null); form.resetFields() }}
        onOk={submitForm} confirmLoading={createMutation.isPending || updateMutation.isPending}
        width={800} destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="规则名称" rules={[{ required: true }]}><Input placeholder="例如：节点高负载告警" /></Form.Item>
          <Row gutter={[16, 0]}>
            <Col xs={24} sm={12}>
              <Form.Item name="cluster_id" label="集群">
                <Select
                  allowClear
                  placeholder="全部集群"
                  options={clusters.map(c => ({ label: c.name, value: c.id }))}
                  onChange={(clusterId) => {
                    form.setFieldValue('node_name', undefined)
                    loadClusterNodes(clusterId ?? null)
                  }}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="node_name" label="节点">
                <Select allowClear placeholder="全部节点" loading={nodesLoading}
                  options={clusterNodes.filter(n => n.total.npu > 0).map(n => ({ label: n.node_name, value: n.node_name }))} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={[16, 0]}>
            <Col xs={12} sm={6}>
              <Form.Item name="enabled" label="启用" valuePropName="checked"><Switch /></Form.Item>
            </Col>
            <Col xs={12} sm={6}>
              <Form.Item name="notify_email" label="邮件通知" valuePropName="checked"><Switch /></Form.Item>
            </Col>
          </Row>
          <Form.Item
            name="notification_email"
            label="通知邮箱"
            extra="留空使用账号邮箱"
            rules={[{ type: 'email', message: '请输入有效的邮箱地址' }]}
          >
            <Input placeholder="user@example.com" />
          </Form.Item>

          <Divider orientation="left" plain>条件组（组间 AND）</Divider>
          {groups.map((group, gi) => (
            <Card key={gi} size="small" variant="outlined" style={{ marginBottom: 12, background: 'var(--surface-subtle)', borderColor: 'var(--border-subtle)' }}
              title={<Space>
                <Text strong>组 {gi + 1}</Text>
                <Radio.Group size="small" value={group.logic}
                  onChange={e => { const gs = [...groups]; gs[gi].logic = e.target.value; setGroups(gs) }}>
                  <Radio.Button value="AND">AND（全部满足）</Radio.Button>
                  <Radio.Button value="OR">OR（任一满足）</Radio.Button>
                </Radio.Group>
              </Space>}
              extra={groups.length > 1 && <Button size="small" danger icon={<MinusCircleOutlined />}
                onClick={() => setGroups(groups.filter((_, i) => i !== gi))}>删除组</Button>}
            >
              {group.conditions.map((cond, ci) => (
                <Space key={ci} style={{ width: '100%', marginBottom: 8 }} align="center" wrap>
                  {cond.is_exclude && <Tag bordered={false} color="red" style={{ marginInlineEnd: 0 }}>NOT</Tag>}
                  <Select style={{ width: 170 }} value={cond.metric_field}
                    onChange={v => { const gs = [...groups]; gs[gi].conditions[ci].metric_field = v; setGroups(gs) }}
                    options={METRIC_FIELD_OPTIONS} />
                  <Select style={{ width: 120 }} value={cond.operator}
                    onChange={v => { const gs = [...groups]; gs[gi].conditions[ci].operator = v; setGroups(gs) }}
                    options={OPERATOR_OPTIONS} />
                  <InputNumber style={{ width: 100 }} value={cond.threshold}
                    onChange={v => { const gs = [...groups]; gs[gi].conditions[ci].threshold = v ?? 0; setGroups(gs) }} />
                  <Button size="small" type={cond.is_exclude ? 'primary' : 'default'} danger={cond.is_exclude}
                    onClick={() => { const gs = [...groups]; gs[gi].conditions[ci].is_exclude = !cond.is_exclude; setGroups(gs) }}>
                    {cond.is_exclude ? '排除中' : '排除'}
                  </Button>
                  {group.conditions.length > 1 && <Button size="small" danger icon={<MinusCircleOutlined />}
                    aria-label="删除条件"
                    onClick={() => {
                      const gs = [...groups];
                      gs[gi].conditions = gs[gi].conditions.filter((_, i) => i !== ci);
                      setGroups(gs);
                    }} />}
                </Space>
              ))}
              <Button type="dashed" size="small" icon={<PlusOutlined />}
                onClick={() => { const gs = [...groups]; gs[gi].conditions.push(newCondition()); setGroups(gs) }}>
                添加条件
              </Button>
            </Card>
          ))}
          <Button type="dashed" icon={<PlusOutlined />}
            onClick={() => setGroups([...groups, { logic: 'AND', conditions: [newCondition()] }])}>
            添加条件组
          </Button>
        </Form>
      </Modal>

      {/* History Modal */}
      <Modal
        title={historyRule ? `告警触发历史 · ${historyRule.name}` : '告警触发历史'}
        open={historyModalOpen}
        onCancel={() => { setHistoryModalOpen(false); setHistoryRuleId(null) }}
        footer={null}
        width={960}
        destroyOnHidden
      >
        <div className="ws-stack ws-stack--sm" style={{ position: 'relative' }} aria-busy={historyFetching || undefined}>
          {historyFetching && ruleHistories.length > 0 && <RefreshProgress label="正在刷新触发历史" />}
          {historyLoading && ruleHistories.length === 0 ? (
            <LoadingState layout="section" label="正在加载触发历史…" />
          ) : (
            <>
              {historyTimelineOption && (
                <div
                  style={{
                    padding: '10px 12px 6px',
                    borderRadius: 8,
                    background: 'var(--surface-subtle)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                      marginBottom: 4,
                      fontSize: 12,
                      color: 'var(--text-secondary)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <span>触发时序趋势（共 {ruleHistories.length} 次）</span>
                    {historyThresholds.length > 0 && (
                      <span
                        style={{
                          fontFamily: MONO_FONT_FAMILY,
                          fontSize: 11,
                          padding: '1px 7px',
                          borderRadius: 6,
                          background: 'var(--warning-surface)',
                          border: '1px solid var(--warning-border)',
                          color: 'var(--warning-ink)',
                        }}
                      >
                        阈值线：{historyThresholds.map(item => item.label).join(' / ')}
                      </span>
                    )}
                  </div>
                  <EChartBox
                    option={historyTimelineOption}
                    height={120}
                    ariaLabel={`告警规则 ${historyRule?.name ?? ''} 触发时序图，共 ${ruleHistories.length} 条记录`}
                  />
                </div>
              )}
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="告警触发历史列表">
                <Table<AlertHistory>
                  className="workspace-table"
                  rowKey="id"
                  dataSource={ruleHistories}
                  columns={historyColumns}
                  pagination={{ pageSize: 10 }}
                  scroll={ruleHistories.length > 0 ? { x: 700 } : undefined}
                  locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无触发记录" style={{ padding: '24px 0' }} /> }}
                />
              </div>
            </>
          )}
        </div>
      </Modal>
    </div>
  )
}

export default AlertRulesManagement
