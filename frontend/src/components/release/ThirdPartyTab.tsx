import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  Progress,
  Row,
  Select,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
  Tabs,
  Tag,
  Timeline,
  Tooltip,
  Tree,
  Typography,
  Upload,
} from 'antd'
import type { TabsProps, TableColumnsType } from 'antd'
import './ThirdPartyTab.css'
import CompatRulesTab from './CompatRulesTab'
import CompatPreflightCard from './CompatPreflightCard'
import CompatGateTab from './CompatGateTab'
import CompatAttributionTab from './CompatAttributionTab'
import BranchPreflightTab from './BranchPreflightTab'
import DependencyGovernanceTab from './DependencyGovernanceTab'
import RuntimeSignalsCard from './RuntimeSignalsCard'
import RunPickerModal from './RunPickerModal'
import RunStatusTag from './RunStatusTag'
import {
  CheckCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  DownloadOutlined,
  DownOutlined,
  FolderOpenOutlined,
  InboxOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SearchOutlined,
  SwapOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UploadOutlined,
  ClockCircleOutlined,
  BranchesOutlined,
} from '@ant-design/icons'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts'

import {
  getThirdPartyOverview,
  getVersionHistory,
  getBaselines,
  getAutoBaselines,
  getPreflightMetrics,
  getUpstreamMatrix,
  updateUpstreamMatrix,
  syncUpstreamMatrix,
  getReleaseExemptions,
  createReleaseExemption,
  revokeReleaseExemption,
  getReleaseRuntimeConfig,
  updateReleaseRuntimeConfig,
  createOrUpdateBaseline,
  deleteBaseline,
  exportBaselines,
  previewBaselineImport,
  commitBaselineImport,
  getThirdPartyRuns,
  getThirdPartyBranches,
  getThirdPartyRunSnapshot,
  getThirdPartyRunDiff,
  getThirdPartyMetricsTrend,
  repairReleaseDurations,
  getThirdPartyPackageTrend,
  enrichThirdPartyDependencyMetrics,
  type MetricsTrendResult,
  type PackageTrendResult,
  redetectThirdParty,
  getDependencyTree,
  resolveDependencyTree,
  getDependencyTreeDiff,
  type ThirdPartyComponent,
  type AutoBaseline,
  type PreflightMetrics,
  type ReleaseExemption,
  type ReleaseRuntimeConfig,
  type UpstreamMatrixEntry,
  type ThirdPartyBaseline,
  type ThirdPartyBaselineImportRow,
  type ThirdPartyBaselineImportPreview,
  type ThirdPartyVersionHistory,
  type ThirdPartyRunItem,
  type ThirdPartyBranchInfo,
  type ThirdPartySnapshot,
  type ThirdPartySnapshotComponent,
  type ThirdPartyRunDiff,
  type ThirdPartyDiffItem,
  type ThirdPartyDependencyTree,
  type ThirdPartyDependencyNode,
  type ThirdPartyDependencyTreeDiff,
  type ThirdPartyDependencyDiffItem,
} from '@/services/releaseManagement.ts'
import { formatTimezone } from '@/utils/timezone'
import type { Workflow } from '@/services/releaseManagement'
import { useChartPalette, chartTooltipStyle } from '../../utils/chartPalette'

const { Text } = Typography

function formatBytes(value?: number | null): string {
  if (value == null || value <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let idx = 0
  while (size >= 1024 && idx < units.length - 1) {
    size /= 1024
    idx += 1
  }
  return `${size.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`
}

function formatCount(value?: number | null): string {
  if (value == null) return '—'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(value)
}

function formatSeconds(value?: number | null): string {
  if (value == null || value <= 0) return '—'
  if (value < 60) return `${Math.round(value)}s`
  const minutes = Math.floor(value / 60)
  if (minutes < 60) return `${minutes}m ${Math.round(value % 60)}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

/* ===================== 基线状态标签 ===================== */

function BaselineStatusTag({ status }: { status?: string }) {
  const map: Record<string, { color: string; label: string }> = {
    compliant: { color: 'success', label: '合规' },
    violation: { color: 'error', label: '违规' },
    no_baseline: { color: 'default', label: '无基线' },
  }
  const info = map[status || ''] || map.no_baseline
  return <Tag color={info.color}>{info.label}</Tag>
}

/* ===================== 执行状态标签 ===================== */

/* ===================== 版本变化标签 ===================== */

function ChangeTypeTag({ type }: { type: ThirdPartyDiffItem['change_type'] }) {
  const map: Record<string, { color: string; label: string; icon: React.ReactNode }> = {
    unchanged: { color: 'default', label: '不变', icon: null },
    changed: { color: 'error', label: '变更', icon: <SwapOutlined /> },
    variant_changed: { color: 'volcano', label: '变体变更', icon: <SwapOutlined /> },
    added: { color: 'success', label: '新增', icon: <PlusOutlined /> },
    removed: { color: 'warning', label: '移除', icon: <DeleteOutlined /> },
  }
  const info = map[type] || map.unchanged
  return (
    <Tag color={info.color}>
      {info.icon} {info.label}
    </Tag>
  )
}

/* ===================== 版本历史 Drawer ===================== */

function VersionHistoryDrawer({
  open, onClose, componentName, branch, workflowId, onSelectRun,
}: {
  open: boolean
  onClose: () => void
  componentName: string | null
  branch?: string | null
  workflowId?: number
  onSelectRun?: (runId: number) => void
}) {
  const [loading, setLoading] = useState(false)
  const [history, setHistory] = useState<ThirdPartyVersionHistory[]>([])
  const [view, setView] = useState<'table' | 'timeline' | 'trend'>('timeline')
  const [onlyChanges, setOnlyChanges] = useState(true)
  const [visibleCount, setVisibleCount] = useState(20)
  const [statusFilter, setStatusFilter] = useState('all')
  const [anomalyFilter, setAnomalyFilter] = useState('all')
  const [versionKeyword, setVersionKeyword] = useState('')
  const [trend, setTrend] = useState<PackageTrendResult | null>(null)
  const [trendGranularity, setTrendGranularity] = useState<'month' | 'year'>('month')
  const [trendLoading, setTrendLoading] = useState(false)

  useEffect(() => {
    if (!open || !componentName) return
    setLoading(true)
    getVersionHistory(componentName, 100, branch || undefined, workflowId)
      .then((data) => setHistory(data))
      .catch(() => message.error('加载版本历史失败'))
      .finally(() => setLoading(false))
  }, [open, componentName, branch, workflowId])

  useEffect(() => {
    setVisibleCount(20)
  }, [onlyChanges, statusFilter, anomalyFilter, versionKeyword, componentName, branch, open])

  useEffect(() => {
    setStatusFilter('all')
    setAnomalyFilter('all')
    setVersionKeyword('')
    setOnlyChanges(true)
  }, [componentName, branch, open])

  useEffect(() => {
    if (!open || !componentName || view !== 'trend') return
    let cancelled = false
    setTrendLoading(true)
    getThirdPartyPackageTrend(componentName, trendGranularity, branch || undefined)
      .then((data) => {
        if (!cancelled) setTrend(data)
      })
      .catch(() => {
        if (!cancelled) setTrend(null)
      })
      .finally(() => {
        if (!cancelled) setTrendLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, componentName, view, trendGranularity, branch])

  const runGroups = useMemo(() => {
    type Group = {
      runId: number
      internalRunId: number
      versions: string[]
      branch: string | null
      commitSha?: string
      status?: string
      usedAt: string
      imageSize?: number | null
      wallDuration?: number | null
      execDuration?: number | null
      anomaly: boolean
      anomalyMetrics: string[]
    }
    const map = new Map<number, Group>()
    for (const item of history) {
      const existing = map.get(item.run_id)
      if (!existing) {
        map.set(item.run_id, {
          runId: item.run_id,
          internalRunId: item.internal_run_id ?? item.run_id,
          versions: [item.version],
          branch: item.branch,
          commitSha: item.commit_sha,
          status: item.status,
          usedAt: item.used_at,
          imageSize: item.image_size_bytes,
          wallDuration: item.wall_duration,
          execDuration: item.exec_duration,
          anomaly: !!item.anomaly,
          anomalyMetrics: [...(item.anomaly_metrics || [])],
        })
      } else if (!existing.versions.includes(item.version)) {
        existing.versions.push(item.version)
      }
      if (existing && item.anomaly) {
        existing.anomaly = true
        for (const metric of item.anomaly_metrics || []) {
          if (!existing.anomalyMetrics.includes(metric)) {
            existing.anomalyMetrics.push(metric)
          }
        }
      }
    }
    const list = Array.from(map.values())
    return list.map((group, index) => {
      const older = list[index + 1]
      const sameAsOlder = older
        ? [...group.versions].sort().join('|') === [...older.versions].sort().join('|')
        : false
      return {
        ...group,
        changed: !!older && !sameAsOlder,
        isLatest: index === 0,
      }
    })
  }, [history])

  const changeCount = runGroups.filter((group) => group.changed).length
  const filteredGroups = useMemo(() => {
    const keyword = versionKeyword.trim().toLowerCase()
    return runGroups.filter((group, index) => {
      if (onlyChanges && !(group.changed || index === 0)) return false
      const status = String(group.status || '').toLowerCase()
      if (statusFilter === 'other') {
        if (['success', 'failure', 'cancelled', 'in_progress'].includes(status)) return false
      } else if (statusFilter !== 'all' && status !== statusFilter) {
        return false
      }
      if (anomalyFilter === 'anomaly' && !group.anomaly) return false
      if (anomalyFilter === 'normal' && group.anomaly) return false
      if (keyword && !group.versions.some((version) => version.toLowerCase().includes(keyword))) {
        return false
      }
      return true
    })
  }, [runGroups, onlyChanges, statusFilter, anomalyFilter, versionKeyword])
  const visibleGroups = filteredGroups.slice(0, visibleCount)

  const timelineItems = visibleGroups.map((group) => {
    const multiple = group.versions.length > 1
    return {
      color: group.anomaly ? 'red' : group.changed ? 'orange' : 'gray',
      dot: group.anomaly || group.changed ? <ClockCircleOutlined /> : undefined,
      children: (
        <div>
          <Space size={6} wrap>
            {group.versions.map((version) => (
              <Tag key={version} style={{ fontFamily: 'var(--font-mono)', marginInlineEnd: 0 }}>{version}</Tag>
            ))}
            {multiple && <Tag color="red">同一次构建多版本</Tag>}
            {group.changed
              ? <Tag color="orange">变更</Tag>
              : group.isLatest ? <Tag color="blue">当前</Tag> : <Tag>相同</Tag>}
            {group.anomaly && (
              <Tag color="red">
                指标异常：{group.anomalyMetrics.map((metric) => ({
                  image_size: '镜像体积',
                  duration: '构建时长',
                  dependency_size: '依赖总体积',
                }[metric] || metric)).join('、')}
              </Tag>
            )}
            <RunStatusTag status={group.status} />
            <Text type="secondary" style={{ fontSize: 12 }}>{formatTimezone(group.usedAt)}</Text>
          </Space>
          <div style={{ marginTop: 4, fontSize: 12, color: '#8c8c8c' }}>
            #{group.runId} · 分支 {group.branch || '—'} · commit {group.commitSha || '—'}
            {' '}· 镜像 {formatBytes(group.imageSize)}
            {' '}· 耗时 {formatSeconds(group.wallDuration ?? group.execDuration)}
            {onSelectRun && (
              <Button
                type="link"
                size="small"
                style={{ paddingInline: 8 }}
                onClick={() => { onSelectRun(group.internalRunId); onClose() }}
              >
                查看该次体检
              </Button>
            )}
          </div>
        </div>
      ),
    }
  })

  return (
    <Modal
      title={
        <span>
          <SafetyOutlined style={{ marginRight: 6, color: 'var(--brand-600)' }} />
          版本历史 — {componentName}
          {branch && <Tag color="blue" style={{ marginLeft: 8 }}>仅 {branch}</Tag>}
        </span>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={1100}
      style={{ maxWidth: '95vw', top: 24 }}
    >
      <Tabs
        size="small"
        activeKey={view}
        onChange={(k) => setView(k as 'table' | 'timeline' | 'trend')}
        items={[
          {
            key: 'timeline',
            label: '时间轴',
            children: loading ? (
              <Spin />
            ) : history.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无版本历史" />
            ) : (
              <div>
                <Space wrap style={{ marginBottom: 12 }}>
                  <Switch
                    size="small"
                    checked={onlyChanges}
                    onChange={setOnlyChanges}
                    checkedChildren="仅看变更"
                    unCheckedChildren="全部"
                  />
                  <Select
                    size="small"
                    value={statusFilter}
                    onChange={setStatusFilter}
                    style={{ width: 110 }}
                    options={[
                      { value: 'all', label: '全部状态' },
                      { value: 'success', label: '成功' },
                      { value: 'failure', label: '失败' },
                      { value: 'cancelled', label: '已取消' },
                      { value: 'in_progress', label: '进行中' },
                      { value: 'other', label: '其他' },
                    ]}
                  />
                  <Select
                    size="small"
                    value={anomalyFilter}
                    onChange={setAnomalyFilter}
                    style={{ width: 110 }}
                    options={[
                      { value: 'all', label: '全部指标' },
                      { value: 'anomaly', label: '仅异常' },
                      { value: 'normal', label: '仅正常' },
                    ]}
                  />
                  <Input
                    size="small"
                    allowClear
                    value={versionKeyword}
                    onChange={(event) => setVersionKeyword(event.target.value)}
                    placeholder="搜索版本"
                    style={{ width: 180 }}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    共 {runGroups.length} 次构建，{changeCount} 次版本变更；同一次构建的多个版本合并展示
                    {filteredGroups.length !== runGroups.length ? `；筛选后 ${filteredGroups.length} 次` : ''}
                  </Text>
                </Space>
                {visibleGroups.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无符合筛选条件的记录" />
                ) : (
                  <Timeline items={timelineItems} style={{ marginTop: 8 }} />
                )}
                {filteredGroups.length > visibleCount && (
                  <Button
                    onClick={() => setVisibleCount((count) => count + 20)}
                    style={{ marginTop: 4 }}
                  >
                    加载更多（还有 {filteredGroups.length - visibleCount} 次构建）
                  </Button>
                )}
              </div>
            ),
          },
          {
            key: 'trend',
            label: '趋势图',
            children: trendLoading ? (
              <Spin />
            ) : !trend ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />
            ) : (
              <div>
                {trend.note && (
                  <Alert type="info" showIcon style={{ marginBottom: 12 }} message={trend.note} />
                )}
                <Space wrap style={{ marginBottom: 8 }}>
                  <Text strong>下载量趋势</Text>
                  <Select
                    size="small"
                    value={trendGranularity}
                    onChange={(value) => setTrendGranularity(value)}
                    style={{ width: 100 }}
                    options={[
                      { value: 'month', label: '月度' },
                      { value: 'year', label: '年度' },
                    ]}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    来自 pypistats 日级历史聚合，当前展示最近 {trendGranularity === 'year' ? '5 年' : '24 个月'}
                  </Text>
                </Space>
                {trend.downloads.length > 0 ? (
                  <div style={{ height: 240, marginBottom: 16 }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={trend.downloads}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="period" fontSize={12} />
                        <YAxis fontSize={12} tickFormatter={(value) => formatCount(Number(value))} />
                        <RechartsTooltip formatter={(value) => [formatCount(Number(value)), '下载量']} />
                        <Line type="monotone" dataKey="downloads" name="下载量" stroke="#1677FF" dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无下载量历史，后台采集任务执行后生成"
                    style={{ marginBottom: 16 }}
                  />
                )}
                <Space wrap style={{ marginBottom: 8 }}>
                  <Text strong>体积变化</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    来自各次构建依赖树的包体积，分支{branch ? ` ${branch}` : '不限'}
                  </Text>
                </Space>
                {trend.sizes.length > 0 ? (
                  <div style={{ height: 240 }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={trend.sizes.map((item) => ({
                          label: item.date ? item.date.slice(5, 10) : '',
                          mb: Math.round((item.size_bytes / 1024 / 1024) * 10) / 10,
                          version: item.version,
                        }))}
                      >
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="label" fontSize={12} />
                        <YAxis unit="MB" fontSize={12} />
                        <RechartsTooltip formatter={(value) => [`${value} MB`, '体积']} />
                        <Line type="monotone" dataKey="mb" name="体积(MB)" stroke="#FA8C16" dot />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无体积历史，需先解析依赖树并补全体积"
                  />
                )}
              </div>
            ),
          },
          {
            key: 'table',
            label: '表格',
            children: (
              <Table
        dataSource={history}
        rowKey={(r) => `${r.run_id}-${r.version}`}
        size="small"
        loading={loading}
        scroll={{ x: 1000, y: 400 }}
        tableLayout="fixed"
        pagination={{ pageSize: 10 }}
        columns={[
          {
            title: '版本',
            dataIndex: 'version',
            width: 200,
            ellipsis: { showTitle: true },
            render: (v: string) => (
              <Tag style={{ whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', marginInlineEnd: 0 }}>{v}</Tag>
            ),
          },
          {
            title: '变化',
            width: 84,
            render: (_: unknown, r: ThirdPartyVersionHistory, index: number) => {
              const older = history[index + 1]
              if (!older) return <Text type="secondary">—</Text>
              return older.version === r.version
                ? <Tag>相同</Tag>
                : <Tag color="orange">变更</Tag>
            },
          },
          { title: 'Run ID', dataIndex: 'run_id', width: 118, render: (v: number) => <span style={{ fontFamily: 'var(--font-mono)' }}>{v}</span> },
          {
            title: '分支',
            dataIndex: 'branch',
            width: 230,
            ellipsis: { showTitle: true },
            render: (v?: string) => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{v || '—'}</span>,
          },
          {
            title: 'Commit',
            dataIndex: 'commit_sha',
            width: 104,
            render: (v?: string) => v ? <code style={{ fontSize: 12 }}>{v}</code> : '—',
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 96,
            render: (v?: string) => <RunStatusTag status={v} />,
          },
          {
            title: '指标异常',
            width: 120,
            render: (_: unknown, r: ThirdPartyVersionHistory) => {
              if (!r.anomaly) return <Text type="secondary">—</Text>
              const labels = (r.anomaly_metrics || []).map((metric) => ({
                image_size: '镜像',
                duration: '时长',
                dependency_size: '依赖',
              }[metric] || metric))
              return <Tag color="red">{labels.join('、') || '异常'}</Tag>
            },
          },
          {
            title: '镜像体积',
            dataIndex: 'image_size_bytes',
            width: 110,
            render: (v?: number | null) => formatBytes(v),
          },
          {
            title: '构建耗时',
            dataIndex: 'wall_duration',
            width: 110,
            render: (_: unknown, r: ThirdPartyVersionHistory) => formatSeconds(r.wall_duration ?? r.exec_duration),
          },
          { title: '时间', dataIndex: 'used_at', width: 168, render: (v: string) => <span style={{ whiteSpace: 'nowrap' }}>{formatTimezone(v)}</span> },
        ]}
              />
            ),
          },
        ]}
      />
    </Modal>
  )
}

/* ===================== 基线管理 Modal ===================== */

function BaselineModal({
  open, onClose, editingBaseline, refreshBaselines,
}: {
  open: boolean
  onClose: () => void
  editingBaseline: ThirdPartyBaseline | null
  refreshBaselines: () => void
}) {
  const [form] = Form.useForm()
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (editingBaseline) {
      form.setFieldsValue({
        component_name: editingBaseline.component_name,
        approved_versions: editingBaseline.approved_versions.join(', '),
        min_version: editingBaseline.min_version,
        max_version: editingBaseline.max_version,
        notes: editingBaseline.notes,
        is_active: editingBaseline.is_active,
      })
    } else {
      form.resetFields()
    }
  }, [editingBaseline, open, form])

  const handleSubmit = async () => {
    const values = await form.validateFields()
    setSubmitting(true)
    try {
      await createOrUpdateBaseline({
        component_name: values.component_name,
        approved_versions: values.approved_versions
          .split(',')
          .map((v: string) => v.trim())
          .filter(Boolean),
        min_version: values.min_version || null,
        max_version: values.max_version || null,
        notes: values.notes || null,
        is_active: values.is_active ?? true,
      })
      message.success('基线保存成功')
      form.resetFields()
      onClose()
      refreshBaselines()
    } catch {
      message.error('保存失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      rootClassName="third-party-tab-modal"
      title={editingBaseline ? '编辑基线' : '新增基线'}
      open={open}
      onCancel={onClose}
      destroyOnClose
      maskClosable={false}
      onOk={handleSubmit}
      confirmLoading={submitting}
      width={600}
    >
      <Form form={form} layout="vertical">
        <Form.Item name="component_name" label="组件名称" rules={[{ required: true, message: '请输入组件名称' }]}>
          <Input placeholder="例如: torch" readOnly={!!editingBaseline} />
        </Form.Item>
        <Form.Item name="approved_versions" label="批准版本（逗号分隔）" rules={[{ required: true, message: '请输入批准版本' }]}>
          <Input placeholder="例如: 2.0.0, 2.1.0" />
        </Form.Item>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="min_version" label="最低版本">
              <Input placeholder="例如: 2.0.0" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="max_version" label="最高版本">
              <Input placeholder="例如: 2.5.0" />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="notes" label="备注">
          <Input.TextArea rows={2} placeholder="可选说明" />
        </Form.Item>
        <Form.Item name="is_active" label="启用" valuePropName="checked" initialValue={true}>
          <Switch checkedChildren="启用" unCheckedChildren="停用" />
        </Form.Item>
      </Form>
    </Modal>
  )
}

/* ===================== 主组件 ===================== */

interface ThirdPartyTabProps {
  selectedIds: number[] | null
  workflows?: Workflow[]
}

function CategoryComponentTable({
  items,
  columns,
}: {
  items: ThirdPartySnapshot['components']
  columns: TableColumnsType<ThirdPartySnapshot['components'][0]>
}) {
  const [keyword, setKeyword] = useState('')
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return items
    return items.filter((c) =>
      [c.component_name, c.component_version, c.source_file, c.version_constraint]
        .some((v) => (v || '').toLowerCase().includes(kw)),
    )
  }, [items, keyword])
  return (
    <>
      <Space style={{ marginBottom: 8 }}>
        <Input
          size="small"
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索组件 / 版本 / 来源"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 260 }}
        />
        <Text type="secondary">共 {filtered.length} 个</Text>
      </Space>
      <Table
        dataSource={filtered}
        rowKey={(r) => `${r.component_name}-${r.component_version}`}
        size="small"
        pagination={{
          pageSize: 10,
          showSizeChanger: false,
          showTotal: (t) => `共 ${t} 个`,
        }}
        scroll={{ x: 1100 }}
        tableLayout="fixed"
        columns={columns}
      />
    </>
  )
}

const mkMockDepNode = (
  name: string,
  version: string,
  depth: number,
  parentPath: string | null,
  children: ThirdPartyDependencyNode[] = [],
): ThirdPartyDependencyNode => ({
  name,
  version,
  version_constraint: null,
  parent_name: parentPath ? parentPath.split('>').pop() ?? null : null,
  parent_path: parentPath,
  path: parentPath ? `${parentPath}>${name}` : name,
  depth,
  is_root: depth === 0,
  status: 'resolved',
  extras: [],
  requires_python: null,
  summary: null,
  children,
})

const isLocalPreview = (): boolean => {
  if (import.meta.env.DEV) return true
  const host = window.location.hostname
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.')
  )
}

const DEV_MOCK_DEP_TREE: ThirdPartyDependencyTree = {
  run_id: -1,
  resolved_at: new Date().toISOString(),
  node_count: 14,
  max_depth: 3,
  roots: [
    mkMockDepNode('vllm', '0.34.0', 0, null, [
      mkMockDepNode('torch', '2.15.0', 1, 'vllm', [
        mkMockDepNode('numpy', '2.3.5', 2, 'vllm>torch'),
        mkMockDepNode('sympy', '1.14.0', 2, 'vllm>torch'),
      ]),
      mkMockDepNode('transformers', '5.27.0', 1, 'vllm', [
        mkMockDepNode('tokenizers', '0.22.1', 2, 'vllm>transformers'),
      ]),
      mkMockDepNode('compressed-tensors', '0.20.1', 1, 'vllm', [
        mkMockDepNode('pydantic', '2.14.4', 2, 'vllm>compressed-tensors'),
      ]),
    ]),
    mkMockDepNode('torch-npu', '2.15.0.post1', 0, null, [
      mkMockDepNode('torch', '2.15.0', 1, 'torch-npu'),
    ]),
    mkMockDepNode('datasets', '5.2.0', 0, null, [
      mkMockDepNode('pyarrow', '21.0.0', 1, 'datasets'),
      mkMockDepNode('huggingface-hub', '1.2.0', 1, 'datasets'),
    ]),
  ],
  nodes: [],
}

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function BaselineImportModal({
  open, onClose, onSuccess,
}: {
  open: boolean
  onClose: () => void
  onSuccess: () => void
}) {
  const [loading, setLoading] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [rows, setRows] = useState<ThirdPartyBaselineImportRow[]>([])
  const [fileName, setFileName] = useState('')
  const [defaultAction, setDefaultAction] = useState<'skip' | 'update' | 'merge'>('merge')
  const [errorOnly, setErrorOnly] = useState(false)
  const [errorFilterRows, setErrorFilterRows] = useState<number[]>([])

  useEffect(() => {
    if (!open) {
      setRows([])
      setFileName('')
      setDefaultAction('merge')
      setErrorOnly(false)
      setErrorFilterRows([])
    }
  }, [open])

  const handleFile = async (file: File) => {
    setLoading(true)
    try {
      const preview: ThirdPartyBaselineImportPreview = await previewBaselineImport(file)
      setFileName(file.name)
      setErrorOnly(false)
      setErrorFilterRows([])
      setRows(preview.rows.map((r) => ({
        ...r,
        notes: r.errors.length > 0 ? null : r.notes,
        action: r.exists ? defaultAction : 'merge',
      })))
      if (preview.error_count > 0) {
        message.warning(`解析完成，有 ${preview.error_count} 行需要修正`)
      } else {
        message.success(`解析完成，共 ${preview.total} 行`)
      }
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '文件解析失败')
    } finally {
      setLoading(false)
    }
    return false
  }

  const patchRow = (rowNo: number, patch: Partial<ThirdPartyBaselineImportRow>) => {
    setRows((prev) => prev.map((r) => (
      r.row === rowNo ? { ...r, ...patch } : r
    )))
  }

  const cmpVersion = (a: string, b: string): number => {
    const pa = a.split(/[.\-+_]/).map((x) => parseInt(x, 10) || 0)
    const pb = b.split(/[.\-+_]/).map((x) => parseInt(x, 10) || 0)
    const len = Math.max(pa.length, pb.length)
    for (let i = 0; i < len; i += 1) {
      const da = pa[i] || 0
      const db = pb[i] || 0
      if (da !== db) return da - db
    }
    return 0
  }

  const validateRows = (list: ThirdPartyBaselineImportRow[]) => {
    const seen = new Set<string>()
    return list.map((r) => {
      const errors: string[] = []
      const name = (r.component_name || '').trim()
      if (!name) {
        errors.push('组件名称不能为空')
      } else if (seen.has(name)) {
        errors.push('文件内组件名称重复')
      } else {
        seen.add(name)
      }
      if (r.min_version && r.max_version && cmpVersion(r.min_version, r.max_version) > 0) {
        errors.push('最小版本大于最大版本')
      }
      return { ...r, errors }
    })
  }

  const handleRecheck = () => {
    const next = validateRows(rows)
    setRows(next)
    const errorRows = next.filter((r) => r.errors.length > 0).map((r) => r.row)
    if (errorOnly) {
      setErrorFilterRows((prev) => Array.from(new Set([...prev, ...errorRows])))
    }
    if (errorRows.length > 0) {
      message.warning(`检测完成，仍有 ${errorRows.length} 行错误`)
    } else {
      message.success('检测完成，所有错误已修复')
    }
  }

  const errorCount = rows.filter((r) => r.errors.length > 0).length
  const displayRows = errorOnly
    ? rows.filter((r) => errorFilterRows.includes(r.row))
    : rows

  const handleShowErrors = () => {
    setErrorFilterRows(rows.filter((r) => r.errors.length > 0).map((r) => r.row))
    setErrorOnly(true)
  }

  const handleCommit = async () => {
    setCommitting(true)
    try {
      const result = await commitBaselineImport(rows, defaultAction)
      message.success(
        `导入完成：新增 ${result.created}，更新 ${result.updated}，合并 ${result.merged}，跳过 ${result.skipped}`
        + (result.failed ? `，失败 ${result.failed}` : ''),
      )
      onSuccess()
      onClose()
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '基线导入失败')
    } finally {
      setCommitting(false)
    }
  }

  const columns: TableColumnsType<ThirdPartyBaselineImportRow> = [
    { title: '行', dataIndex: 'row', width: 52 },
    {
      title: '组件名称',
      dataIndex: 'component_name',
      width: 160,
      render: (v: string, r) => (
        <Input size="small" value={v} onChange={(e) => patchRow(r.row, { component_name: e.target.value })} />
      ),
    },
    {
      title: '分类',
      dataIndex: 'component_category',
      width: 110,
      render: (v: string | null, r) => (
        <Input size="small" value={v || ''} onChange={(e) => patchRow(r.row, { component_category: e.target.value || null })} />
      ),
    },
    {
      title: '批准版本',
      dataIndex: 'approved_versions',
      width: 220,
      render: (v: string[], r) => (
        <Input
          size="small"
          value={(v || []).join(', ')}
          placeholder="多个版本用逗号分隔"
          onChange={(e) => patchRow(r.row, {
            approved_versions: e.target.value.split(/[,，;；\n\r、]/).map((s) => s.trim()).filter(Boolean),
          })}
        />
      ),
    },
    {
      title: '版本范围',
      width: 190,
      render: (_v, r) => (
        <Space size={4}>
          <Input
            size="small"
            style={{ width: 84 }}
            placeholder="最小"
            value={r.min_version || ''}
            onChange={(e) => patchRow(r.row, { min_version: e.target.value || null })}
          />
          <span>~</span>
          <Input
            size="small"
            style={{ width: 84 }}
            placeholder="最大"
            value={r.max_version || ''}
            onChange={(e) => patchRow(r.row, { max_version: e.target.value || null })}
          />
        </Space>
      ),
    },
    {
      title: '备注',
      dataIndex: 'notes',
      width: 150,
      render: (v: string | null, r) => (
        <Input size="small" value={v || ''} onChange={(e) => patchRow(r.row, { notes: e.target.value || null })} />
      ),
    },
    {
      title: '启用',
      dataIndex: 'is_active',
      width: 64,
      render: (v: boolean, r) => (
        <Switch size="small" checked={v} onChange={(checked) => patchRow(r.row, { is_active: checked })} />
      ),
    },
    {
      title: '状态',
      width: 120,
      render: (_v, r) => {
        if (r.errors.length > 0) {
          return <Tooltip title={r.errors.join('；')}><Tag color="red">错误</Tag></Tooltip>
        }
        if (errorOnly && errorFilterRows.includes(r.row)) {
          return <Tag color="green">已修复</Tag>
        }
        return r.exists
          ? <Tooltip title="数据库已存在同名组件基线"><Tag color="orange">已存在</Tag></Tooltip>
          : <Tag color="green">新增</Tag>
      },
    },
    {
      title: '已存在处理',
      width: 120,
      render: (_v, r) => r.exists ? (
        <Select
          size="small"
          style={{ width: 104 }}
          value={r.action || defaultAction}
          onChange={(value) => patchRow(r.row, { action: value as 'skip' | 'update' | 'merge' })}
          options={[
            { value: 'merge', label: '合并' },
            { value: 'update', label: '覆盖' },
            { value: 'skip', label: '跳过' },
          ]}
        />
      ) : <Text type="secondary">新增</Text>,
    },
  ]

  return (
    <Modal
      rootClassName="third-party-tab-modal"
      title={<span><UploadOutlined style={{ marginRight: 6, color: 'var(--brand-600)' }} />批量导入基线</span>}
      open={open}
      onCancel={onClose}
      width={1200}
      style={{ maxWidth: '96vw', top: 24 }}
      styles={{ body: { maxHeight: '68vh', overflowY: 'auto' } }}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button
            type="primary"
            loading={committing}
            disabled={rows.length === 0 || errorCount > 0}
            onClick={handleCommit}
          >
            确认导入{rows.length > 0 ? `（${rows.length}）` : ''}
          </Button>
        </Space>
      }
    >
      <Upload.Dragger
        accept=".xlsx,.csv"
        maxCount={1}
        showUploadList={false}
        disabled={loading}
        beforeUpload={(file) => { void handleFile(file as File); return false }}
      >
        <p><InboxOutlined style={{ fontSize: 34, color: 'var(--brand-600)' }} /></p>
        <p style={{ margin: 0 }}>点击或拖拽上传 Excel / CSV 文件</p>
        <p style={{ margin: '4px 0 0', color: 'var(--text-tertiary)', fontSize: 12 }}>
          先解析预览，可手动修改，确认后再导入
        </p>
      </Upload.Dragger>

      <Space wrap style={{ marginTop: 12 }}>
        <Button size="small" icon={<DownloadOutlined />} onClick={() => void exportBaselines(true).then((b) => downloadBlob(b, 'third_party_baseline_template.xlsx'))}>
          下载模板
        </Button>
        <span style={{ color: 'var(--text-secondary)' }}>已存在项默认处理：</span>
        <Select
          size="small"
          style={{ width: 120 }}
          value={defaultAction}
          onChange={(value) => {
            const action = value as 'skip' | 'update' | 'merge'
            setDefaultAction(action)
            setRows((prev) => prev.map((r) => (r.exists ? { ...r, action } : r)))
          }}
          options={[
            { value: 'merge', label: '合并' },
            { value: 'update', label: '覆盖' },
            { value: 'skip', label: '跳过' },
          ]}
        />
        {fileName && <Text type="secondary">已解析：{fileName}</Text>}
      </Space>

      {errorCount > 0 && (
        <Alert
          style={{ marginTop: 12 }}
          type="error"
          showIcon
          message={`有 ${errorCount} 行存在错误，请修正后点击「重新检测」`}
          description="修改后不会自动消除错误标记，需手动重新检测；已修正的行会保留在错误视图中并标注「已修复」。错误行的备注不会随导入写入，请按需重新填写。"
          action={
            <Space>
              <Button size="small" type="primary" danger onClick={handleShowErrors}>
                仅看错误（{errorCount}）
              </Button>
              <Popconfirm
                title={`删除 ${errorCount} 行错误数据？`}
                okText="删除"
                cancelText="取消"
                onConfirm={() => {
                  setRows((prev) => prev.filter((r) => r.errors.length === 0))
                  setErrorFilterRows([])
                  setErrorOnly(false)
                }}
              >
                <Button size="small" danger>删除错误行</Button>
              </Popconfirm>
            </Space>
          }
        />
      )}

      {errorOnly && (
        <Space style={{ marginTop: 12 }}>
          <Tag color="red">错误视图（{errorFilterRows.length}）</Tag>
          <Tag color="green">已修复 {errorFilterRows.filter((row) => { const r = rows.find((x) => x.row === row); return r && r.errors.length === 0 }).length}</Tag>
          <Button size="small" type="primary" onClick={handleRecheck}>重新检测</Button>
          <Button
            size="small"
            onClick={() => {
              setErrorOnly(false)
              setErrorFilterRows([])
            }}
          >
            显示全部（{rows.length}）
          </Button>
        </Space>
      )}

      {rows.length > 0 && (
        <Table
          style={{ marginTop: 12 }}
          size="small"
          rowKey="row"
          dataSource={displayRows}
          columns={columns}
          onRow={(r) => ({
            style: r.errors.length > 0 ? { background: 'color-mix(in srgb, var(--status-danger) 10%, transparent)' } : undefined,
          })}
          pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (t) => `共 ${t} 行` }}
          scroll={{ x: 1260 }}
          loading={loading}
        />
      )}
    </Modal>
  )
}

export default function ThirdPartyTab({ selectedIds, workflows: externalWorkflows }: ThirdPartyTabProps) {
  const chartPalette = useChartPalette()
  /* ─── 工作流 & 执行选择 ─── */
  const [wfId, setWfId] = useState<number | undefined>()
  const [activeTab, setActiveTab] = useState('branch')
  const [branch, setBranch] = useState<string | undefined>()
  const [sharedBranches, setSharedBranches] = useState<ThirdPartyBranchInfo[]>([])
  const [sharedBranchSource, setSharedBranchSource] = useState('')
  const [runs, setRuns] = useState<ThirdPartyRunItem[]>([])
  const [runsLoading, setRunsLoading] = useState(false)
  const [selectedRunId, setSelectedRunId] = useState<number | undefined>()
  const [runPickerOpen, setRunPickerOpen] = useState(false)

  /* ─── 快照 & 差异 ─── */
  const [snapshot, setSnapshot] = useState<ThirdPartySnapshot | null>(null)
  const [snapshotLoading, setSnapshotLoading] = useState(false)
  const [diff, setDiff] = useState<ThirdPartyRunDiff | null>(null)

  /* ─── 快照筛选 ─── */
  const [componentSearch, setComponentSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [baselineFilter, setBaselineFilter] = useState<string>('all')
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [diffOnlyChanged, setDiffOnlyChanged] = useState(false)
  const [redetecting, setRedetecting] = useState(false)

  /* ─── 依赖树 ─── */
  const [depTree, setDepTree] = useState<ThirdPartyDependencyTree | null>(null)
  const [depTreeIsMock, setDepTreeIsMock] = useState(false)
  const [depTreeLoading, setDepTreeLoading] = useState(false)
  const [depTreeResolving, setDepTreeResolving] = useState(false)
  const [depDiff, setDepDiff] = useState<ThirdPartyDependencyTreeDiff | null>(null)
  const [depDiffOpen, setDepDiffOpen] = useState(false)
  const [depDiffLoading, setDepDiffLoading] = useState(false)
  const [depDiffOnlyChanged, setDepDiffOnlyChanged] = useState(true)
  const [depExpandedKeys, setDepExpandedKeys] = useState<string[]>([])
  const [metricsEnriching, setMetricsEnriching] = useState(false)
  const [metricsTrend, setMetricsTrend] = useState<MetricsTrendResult | null>(null)
  const [trendDays, setTrendDays] = useState(30)
  const [trendStatus, setTrendStatus] = useState<string | undefined>()
  const [trendEvent, setTrendEvent] = useState<string | undefined>()
  const [repairingDurations, setRepairingDurations] = useState(false)
  const [compareBranch, setCompareBranch] = useState<string | undefined>()
  const [compareDays, setCompareDays] = useState(30)
  const [compareMetrics, setCompareMetrics] = useState<MetricsTrendResult | null>(null)
  const [prevMetrics, setPrevMetrics] = useState<MetricsTrendResult | null>(null)
  const [compareMetric, setCompareMetric] = useState<
    'image_size' | 'duration' | 'dependency_size'
  >('duration')
  const [riskDimensionType, setRiskDimensionType] = useState<'all' | 'rule' | 'component'>('all')
  const [riskDimensionName, setRiskDimensionName] = useState('')
  const [inspectionPanels, setInspectionPanels] = useState<string[]>([])

  /* ─── 基线 ─── */
  const [baselines, setBaselines] = useState<ThirdPartyBaseline[]>([])
  const [autoBaselines, setAutoBaselines] = useState<AutoBaseline[]>([])
  const [autoLoading, setAutoLoading] = useState(false)
  const [metrics, setMetrics] = useState<PreflightMetrics | null>(null)
  const [runtimeConfig, setRuntimeConfig] = useState<ReleaseRuntimeConfig | null>(null)
  const [runtimeSaving, setRuntimeSaving] = useState(false)
  const [exemptions, setExemptions] = useState<ReleaseExemption[]>([])
  const [exemptionOpen, setExemptionOpen] = useState(false)
  const [exemptionSaving, setExemptionSaving] = useState(false)
  const [exemptionForm] = Form.useForm()
  const [matrixEntries, setMatrixEntries] = useState<UpstreamMatrixEntry[]>([])
  const [matrixOpen, setMatrixOpen] = useState(false)
  const [matrixText, setMatrixText] = useState('')
  const [matrixSaving, setMatrixSaving] = useState(false)
  const [matrixSyncing, setMatrixSyncing] = useState(false)
  const [selectedBaselineKeys, setSelectedBaselineKeys] = useState<number[]>([])
  const [baselineModalOpen, setBaselineModalOpen] = useState(false)
  const [baselineImportOpen, setBaselineImportOpen] = useState(false)
  const [editingBaseline, setEditingBaseline] = useState<ThirdPartyBaseline | null>(null)
  const [overviewComponents, setOverviewComponents] = useState<ThirdPartyComponent[]>([])

  /* ─── 版本历史 ─── */
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false)
  const [historyComponent, setHistoryComponent] = useState<string | null>(null)

  /* ─── 工作流列表 ─── */
  const wfOptions = useMemo(() => {
    if (externalWorkflows) return externalWorkflows
    if (selectedIds && selectedIds.length > 0) return []
    return []
  }, [externalWorkflows, selectedIds])

  /* ─── 加载执行列表 ─── */
  const loadRuns = useCallback(async (wf: number | undefined, targetBranch?: string) => {
    setRunsLoading(true)
    setRuns([])
    setSelectedRunId(undefined)
    setSnapshot(null)
    setDiff(null)
    try {
      const data = await getThirdPartyRuns(wf, 100, targetBranch)
      setRuns(data)
      if (data.length > 0) {
        setSelectedRunId(data[0].id)
      }
    } catch {
      message.error('加载执行列表失败')
    } finally {
      setRunsLoading(false)
    }
  }, [])

  const loadSnapshot = useCallback(async (runId: number) => {
    setSnapshotLoading(true)
    try {
      const [snap, diffData] = await Promise.all([
        getThirdPartyRunSnapshot(runId),
        getThirdPartyRunDiff(runId).catch(() => null),
      ])
      setSnapshot(snap)
      setDiff(diffData)
    } catch {
      setSnapshot(null)
      setDiff(null)
      message.error('加载版本快照失败')
    } finally {
      setSnapshotLoading(false)
    }
  }, [])

  /* ─── 加载基线 ─── */
  const loadBaselines = useCallback(() => {
    getBaselines().then(setBaselines).catch(() => {})
  }, [])

  const loadAutoBaselines = useCallback((wf: number | undefined) => {
    if (!wf) {
      setAutoBaselines([])
      return
    }
    setAutoLoading(true)
    getAutoBaselines(wf)
      .then(setAutoBaselines)
      .catch(() => setAutoBaselines([]))
      .finally(() => setAutoLoading(false))
  }, [])

  useEffect(() => {
    loadAutoBaselines(wfId)
  }, [wfId, loadAutoBaselines])

  useEffect(() => {
    if (!wfId) {
      setMetrics(null)
      return
    }
    getPreflightMetrics(wfId)
      .then(setMetrics)
      .catch(() => setMetrics(null))
  }, [wfId])

  useEffect(() => {
    if (!wfId) {
      setMetricsTrend(null)
      return
    }
    getThirdPartyMetricsTrend(wfId, branch, trendDays, trendStatus, trendEvent)
      .then(setMetricsTrend)
      .catch(() => setMetricsTrend(null))
  }, [wfId, branch, trendDays, trendStatus, trendEvent])

  useEffect(() => {
    if (!wfId) {
      setPrevMetrics(null)
      return
    }
    getThirdPartyMetricsTrend(
      wfId,
      branch,
      trendDays,
      trendStatus,
      trendEvent,
      trendDays,
    )
      .then(setPrevMetrics)
      .catch(() => setPrevMetrics(null))
  }, [wfId, branch, trendDays, trendStatus, trendEvent])

  useEffect(() => {
    if (!wfId || !compareBranch) {
      setCompareMetrics(null)
      return
    }
    getThirdPartyMetricsTrend(
      wfId,
      compareBranch,
      compareDays,
      trendStatus,
      trendEvent,
    )
      .then(setCompareMetrics)
      .catch(() => setCompareMetrics(null))
  }, [wfId, compareBranch, compareDays, trendStatus, trendEvent])

  useEffect(() => {
    getReleaseRuntimeConfig()
      .then(setRuntimeConfig)
      .catch(() => setRuntimeConfig(null))
  }, [])

  useEffect(() => {
    getReleaseExemptions().then(setExemptions).catch(() => setExemptions([]))
  }, [])

  useEffect(() => {
    getUpstreamMatrix()
      .then((result) => setMatrixEntries(result.entries || []))
      .catch(() => setMatrixEntries([]))
  }, [])

  const reloadExemptions = () => {
    getReleaseExemptions().then(setExemptions).catch(() => setExemptions([]))
  }

  const handleCreateExemption = async () => {
    try {
      const values = await exemptionForm.validateFields()
      setExemptionSaving(true)
      await createReleaseExemption({
        scope_type: values.scope_type,
        scope_value: values.scope_value || '',
        reason: values.reason || '',
        rule: values.rule || '',
        days: Number(values.days || 7),
      })
      message.success('豁免已创建')
      setExemptionOpen(false)
      exemptionForm.resetFields()
      reloadExemptions()
    } catch (e) {
      const err = e as { errorFields?: unknown }
      if (err?.errorFields) return
      message.error('创建豁免失败')
    } finally {
      setExemptionSaving(false)
    }
  }

  const handleRevokeExemption = async (id: string) => {
    try {
      await revokeReleaseExemption(id)
      message.success('已撤销豁免')
      reloadExemptions()
    } catch {
      message.error('撤销豁免失败')
    }
  }

  const handleToggleWebhookAsync = async (checked: boolean) => {
    setRuntimeSaving(true)
    try {
      const next = await updateReleaseRuntimeConfig({ webhook_async: checked })
      setRuntimeConfig(next)
      message.success(
        checked ? '已开启 webhook 后台处理' : '已关闭 webhook 后台处理',
      )
    } catch {
      message.error('保存运行配置失败')
    } finally {
      setRuntimeSaving(false)
    }
  }

  const handlePromoteAutoBaseline = async (row: AutoBaseline) => {
    try {
      await createOrUpdateBaseline({
        component_name: row.component_name,
        component_category: row.component_category || undefined,
        approved_versions: [row.version],
        min_version: null,
        max_version: null,
        notes: `由最近 ${row.total_runs} 次绿色构建自动晋级（覆盖率 ${Math.round(row.ratio * 100)}%）`,
        is_active: true,
      })
      message.success(`${row.component_name} 已晋级为硬基线`)
      loadBaselines()
      loadAutoBaselines(wfId)
    } catch {
      message.error('晋级失败，请重试')
    }
  }

  const handleBatchDeleteBaselines = async () => {
    try {
      await Promise.all(selectedBaselineKeys.map((id) => deleteBaseline(id)))
      message.success(`已删除 ${selectedBaselineKeys.length} 条基线`)
      setSelectedBaselineKeys([])
      loadBaselines()
    } catch {
      message.error('批量删除失败，请重试')
    }
  }

  const handleExportBaselines = async () => {
    try {
      const blob = await exportBaselines(false)
      downloadBlob(blob, `third_party_baselines_${new Date().toISOString().slice(0, 10)}.xlsx`)
      message.success('基线导出成功')
    } catch {
      message.error('基线导出失败')
    }
  }

  /* ─── 加载概览 ─── */
  const selectedIdsKey = (selectedIds || []).join(',')
  const loadOverview = useCallback(() => {
    const ids = selectedIdsKey
      ? selectedIdsKey.split(',').map(Number)
      : (wfId ? [wfId] : null)
    getThirdPartyOverview(ids, selectedRunId)
      .then(setOverviewComponents)
      .catch(() => setOverviewComponents([]))
  }, [selectedIdsKey, wfId, selectedRunId])

  useEffect(() => {
    loadOverview()
  }, [loadOverview])

  /* ─── 初始化 ─── */
  const initialized = useRef(false)
  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    loadBaselines()
    if (selectedIds && selectedIds.length > 0) {
      setWfId(selectedIds[0])
    }
  }, [loadBaselines, selectedIds])

  /* ─── 工作流切换 ─── */
  useEffect(() => {
    if (wfId && branch) loadRuns(wfId, branch)
  }, [wfId, branch, loadRuns])

  /* ─── 共享分支列表 ─── */
  useEffect(() => {
    if (!wfId) {
      setSharedBranches([])
      setSharedBranchSource('')
      return
    }
    let cancelled = false
    getThirdPartyBranches(wfId)
      .then((data) => {
        if (cancelled) return
        const list = data.branches || []
        setSharedBranches(list)
        setSharedBranchSource(data.source || '')
        setBranch((prev) => {
          if (prev && list.some((item) => item.name === prev)) return prev
          const preferred = list.find((item) => item.name === 'main')
          return preferred?.name || list[0]?.name || prev
        })
      })
      .catch(() => {
        if (cancelled) return
        setSharedBranches([])
        setSharedBranchSource('')
      })
    return () => {
      cancelled = true
    }
  }, [wfId])

  const loadDepTree = useCallback(async (runId: number) => {
    setDepTreeLoading(true)
    try {
      const data = await getDependencyTree(runId)
      if (isLocalPreview() && (!data || data.roots.length === 0)) {
        setDepTree(DEV_MOCK_DEP_TREE)
        setDepTreeIsMock(true)
      } else {
        setDepTree(data)
        setDepTreeIsMock(false)
      }
    } catch {
      if (isLocalPreview()) {
        setDepTree(DEV_MOCK_DEP_TREE)
        setDepTreeIsMock(true)
      } else {
        setDepTree(null)
        setDepTreeIsMock(false)
      }
    } finally {
      setDepTreeLoading(false)
    }
  }, [])

  /* ─── 执行切换 ─── */
  useEffect(() => {
    if (selectedRunId) {
      loadSnapshot(selectedRunId)
      loadDepTree(selectedRunId)
    } else {
      setSnapshot(null)
      setDepTree(null)
      setDepDiff(null)
    }
  }, [selectedRunId, loadSnapshot, loadDepTree])

  const handleEnrichMetrics = async () => {
    if (!selectedRunId) return
    setMetricsEnriching(true)
    try {
      const result = await enrichThirdPartyDependencyMetrics(selectedRunId)
      await loadDepTree(selectedRunId)
      message.success(`已补全 ${result.updated} 个节点的体积/下载量`)
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '补全失败，请稍后重试')
    } finally {
      setMetricsEnriching(false)
    }
  }

  const handleResolveDepTree = async () => {
    if (!selectedRunId) return
    setDepTreeResolving(true)
    try {
      const tree = await resolveDependencyTree(selectedRunId)
      setDepTree(tree)
      setDepTreeIsMock(false)
      message.success(`依赖树解析完成，共 ${tree.node_count} 个节点`)
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '依赖树解析失败')
    } finally {
      setDepTreeResolving(false)
    }
  }

  const handleDiffDepTree = async () => {    if (!selectedRunId) return
    setDepDiffLoading(true)
    try {
      const result = await getDependencyTreeDiff(selectedRunId, true)
      setDepDiff(result)
      setDepDiffOpen(true)
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '依赖树对比失败，请先解析当前依赖树')
    } finally {
      setDepDiffLoading(false)
    }
  }

  const depDiffColumns = [
    {
      title: '变化',
      dataIndex: 'change_type',
      width: 90,
      render: (type: string) => <ChangeTypeTag type={type as ThirdPartyDiffItem['change_type']} />,
    },
    {
      title: '依赖路径',
      dataIndex: 'path',
      width: 400,
      ellipsis: true,
      render: (v: string, r: ThirdPartyDependencyDiffItem) => (
        <Tooltip title={v}>
          <Text style={{ fontFamily: 'var(--font-mono)', fontSize: 13, paddingLeft: r.depth * 12 }} ellipsis>
            {v.split('>').pop()}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: '上次版本',
      dataIndex: 'previous_version',
      width: 150,
      ellipsis: true,
      render: (v: string | null) => v
        ? <Tag style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{v}</Tag>
        : <Text type="secondary">—</Text>,
    },
    {
      title: '当前版本',
      dataIndex: 'current_version',
      width: 150,
      ellipsis: true,
      render: (v: string | null) => v
        ? <Tag color="blue" style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{v}</Tag>
        : <Text type="secondary">—</Text>,
    },
  ]

  const depTreeData = useMemo(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const toNode = (n: ThirdPartyDependencyNode): any => ({
      key: n.path,
      title: (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, lineHeight: '20px' }}>
          <span
            style={{
              fontWeight: n.is_root ? 600 : 500,
              fontSize: 13,
              color: n.is_root ? 'var(--text-primary)' : 'var(--text-secondary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              maxWidth: 320,
            }}
            title={n.name}
          >
            {n.name}
          </span>
          {n.version && (
            <Tag
              color={n.status === 'unresolved' ? 'default' : 'blue'}
              style={{ marginInlineEnd: 0, fontFamily: 'var(--font-mono)', fontSize: 12 }}
            >
              {n.version}
            </Tag>
          )}
          {n.version_constraint && n.version_constraint !== `==${n.version}` && (
            <Text type="secondary" style={{ fontSize: 12 }}>{n.version_constraint}</Text>
          )}
          {n.status === 'unresolved' && <Tag color="red" style={{ marginInlineEnd: 0 }}>未解析</Tag>}
          {n.size_bytes != null && (
            <Text type="secondary" style={{ fontSize: 12 }}>{formatBytes(n.size_bytes)}</Text>
          )}
          {n.download_count != null && (
            <Text type="secondary" style={{ fontSize: 12 }}>下载 {formatCount(n.download_count)}</Text>
          )}
        </div>
      ),
      children: n.children.map(toNode),
    })
    return (depTree?.roots || []).map(toNode)
  }, [depTree])

  const allDepKeys = useMemo(() => {
    const walk = (nodes: ThirdPartyDependencyNode[]): string[] =>
      nodes.flatMap((node) => [node.path, ...walk(node.children)])
    return depTree ? walk(depTree.roots) : []
  }, [depTree])

  useEffect(() => {
    setDepExpandedKeys((depTree?.roots || []).map((node) => node.path))
  }, [depTree])


  /* ─── 组件列 ─── */
  const monoStyle = { fontFamily: 'var(--font-mono)', fontSize: 13 } as const
  const subtleStyle = { fontSize: 13 } as const

  const componentColumns = [
    {
      title: '组件',
      dataIndex: 'component_name',
      width: 180,
      ellipsis: true,
      render: (name: string, r: ThirdPartySnapshot['components'][0]) => (
        <Space size={4} wrap>
          <a onClick={() => { setHistoryComponent(name); setHistoryDrawerOpen(true); }}>
            <SafetyOutlined style={{ marginRight: 4, color: 'var(--brand-600)' }} />
            {name}
          </a>
          {r.device_model && (
            <Tag color="gold" style={subtleStyle}>{r.device_model}</Tag>
          )}
          {r.repository_url && (
            <Tooltip title="打开仓库">
              <a
                href={r.repository_url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ fontSize: 13, color: 'var(--text-tertiary)' }}
              >
                仓库
              </a>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: '阶段 / 变体',
      dataIndex: 'phase',
      width: 150,
      render: (_: string, r: ThirdPartySnapshot['components'][0]) => {
        const labels: Record<string, string> = { declared: '声明态', resolved: '解析态', observed: '观测态' }
        const colors: Record<string, string> = { declared: 'cyan', resolved: 'purple', observed: 'geekblue' }
        const phases = r.phases || (r.phase ? [r.phase] : [])
        return (
          <Space size={4} wrap>
            {phases.map(p => (
              <Tag key={p} color={colors[p] || 'default'} style={subtleStyle}>
                {labels[p] || p}
              </Tag>
            ))}
            {r.variant && r.variant !== 'unknown' && (
              <Tag color="orange" style={subtleStyle}>{r.variant}</Tag>
            )}
          </Space>
        )
      },
    },
    {
      title: '版本',
      dataIndex: 'component_version',
      width: 220,
      ellipsis: true,
      render: (v: string, r: ThirdPartySnapshot['components'][0]) => {
        const changed = diff?.diffs.find(d => d.component_name === r.component_name)
        const isChanged = changed && (changed.change_type === 'changed' || changed.change_type === 'variant_changed')
        const phaseConflict = Object.values(r.phase_details || {}).some(
          d => d.conflict_status && d.conflict_status !== 'ok'
        )
        return (
          <Space size={4} wrap={false} style={{ fontSize: 13 }}>
            <Text copyable={{ text: v }} style={monoStyle}>
              <Tag
                color={isChanged ? 'red' : 'blue'}
                style={{ ...monoStyle, whiteSpace: 'nowrap', marginInlineEnd: 0 }}
              >
                {v}
              </Tag>
            </Text>
            {r.artifact && (
              <Tooltip title={r.artifact}>
                <Text style={{ ...monoStyle, maxWidth: 80 }} ellipsis>
                  {r.artifact}
                </Text>
              </Tooltip>
            )}
            {(r.version_conflict || phaseConflict) && (
              <Tooltip title={`同一构建检测到多个版本/变体：${(r.detected_versions || []).join(' / ')}`}>
                <Tag color="orange" style={{ ...subtleStyle, marginInlineEnd: 0 }}>冲突</Tag>
              </Tooltip>
            )}
            {changed && changed.previous_version && (
              <Text
                type="secondary"
                style={{ ...monoStyle, textDecoration: 'line-through', whiteSpace: 'nowrap' }}
              >
                {changed.previous_version}
              </Text>
            )}
          </Space>
        )
      },
    },
    {
      title: '体积',
      dataIndex: 'size_bytes',
      width: 100,
      render: (v?: number | null) => (
        <Text type="secondary" style={subtleStyle}>{formatBytes(v)}</Text>
      ),
    },
    {
      title: '下载量',
      dataIndex: 'download_count',
      width: 110,
      render: (v?: number | null, r?: ThirdPartySnapshotComponent) => (
        v == null
          ? <Text type="secondary">—</Text>
          : (
            <Tooltip title={r?.download_count_at ? `统计时间 ${formatTimezone(r.download_count_at)}` : undefined}>
              <Text style={subtleStyle}>{formatCount(v)}</Text>
            </Tooltip>
          )
      ),
    },
    {
      title: '来源',
      dataIndex: 'source_file',
      width: 260,
      ellipsis: false,
      render: (file: string | null | undefined, r: ThirdPartySnapshot['components'][0]) => {
        const types = (r.source_type || '').split(',').map(t => t.trim()).filter(Boolean)
        const typeColor: Record<string, string> = {
          build_log: 'geekblue',
          requirements: 'green',
          pyproject: 'purple',
          dockerfile: 'volcano',
          constraint: 'gold',
          lockfile: 'magenta',
        }
        const typeLabel: Record<string, string> = {
          build_log: '日志',
          requirements: 'req',
          pyproject: 'pyproject',
          dockerfile: 'docker',
          constraint: 'constraint',
          lockfile: 'lock',
        }
        const names = (file || r.source_line || '—')
          .split(',')
          .map(f => f.split('/').pop())
          .join(', ')
        return (
          <Space size={4} wrap style={{ fontSize: 13 }}>
            {types.map(t => (
              <Tag key={t} color={typeColor[t] || 'default'} style={{ ...subtleStyle, marginInlineEnd: 0 }}>
                {typeLabel[t] || t}
              </Tag>
            ))}
            <Tooltip title={file || r.source_line || '-'}>
              <Text style={{ ...monoStyle, whiteSpace: 'normal', wordBreak: 'break-all' }}>
                {names}
              </Text>
            </Tooltip>
          </Space>
        )
      },
    },
    {
      title: '版本约束',
      dataIndex: 'version_constraint',
      width: 150,
      ellipsis: true,
      render: (c?: string | null) => c
        ? (
          <Tooltip title={c}>
            <Text code style={{ ...monoStyle, maxWidth: 130 }} ellipsis>{c}</Text>
          </Tooltip>
        )
        : <Text type="secondary">—</Text>,
    },
    {
      title: '声明/解析',
      width: 110,
      render: (_: unknown, record: ThirdPartySnapshotComponent) =>
        record.stage_conflict ? (
          <Tooltip
            title={`声明 ${record.declared_version || '—'} ≠ 解析 ${record.resolved_version || '—'}`}
          >
            <Tag color="orange">不一致</Tag>
          </Tooltip>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: '基线',
      dataIndex: 'baseline_status',
      width: 118,
      render: (status: string, record: ThirdPartySnapshotComponent) => (
        <Space size={4} wrap>
          <BaselineStatusTag status={status} />
          {record.baseline_source === 'auto_green' && (
            <Tooltip
              title={`按最近绿色构建自动生成（覆盖率 ${Math.round((record.baseline_confidence ?? 0) * 100)}%）`}
            >
              <Tag color="blue" bordered={false}>自动</Tag>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: '批准版本',
      dataIndex: 'approved_versions',
      width: 160,
      ellipsis: true,
      render: (v: string[]) => {
        if (!v || v.length === 0) return <Text type="secondary">—</Text>
        const shown = v.slice(0, 2)
        return (
          <Space size={4} wrap={false}>
            {shown.map(ver => <Tag key={ver} color="green" style={subtleStyle}>{ver}</Tag>)}
            {v.length > shown.length && (
              <Tooltip title={v.slice(shown.length).join(', ')}>
                <Tag style={subtleStyle}>+{v.length - shown.length}</Tag>
              </Tooltip>
            )}
          </Space>
        )
      },
    },
  ]

  /* ─── 差异对比列 ─── */
  const diffColumns = [
    {
      title: '组件',
      dataIndex: 'component_name',
      width: 210,
      render: (v: string, r: ThirdPartyDiffItem) => (
        <Space size={4} wrap>
          <strong>{v}</strong>
          {r.device_model && <Tag color="gold" style={subtleStyle}>{r.device_model}</Tag>}
        </Space>
      ),
    },
    {
      title: '上次版本',
      dataIndex: 'previous_version',
      width: 170,
      ellipsis: true,
      render: (v: string | null) => v
        ? <Tag style={{ ...monoStyle, whiteSpace: 'nowrap' }}>{v}</Tag>
        : <Text type="secondary">—</Text>,
    },
    {
      title: '当前版本',
      dataIndex: 'current_version',
      width: 170,
      ellipsis: true,
      render: (v: string | null) => v
        ? <Tag color="blue" style={{ ...monoStyle, whiteSpace: 'nowrap' }}>{v}</Tag>
        : <Text type="secondary">—</Text>,
    },
    {
      title: '变化',
      dataIndex: 'change_type',
      width: 130,
      render: (type: string, r: ThirdPartyDiffItem) => (
        <Space direction="vertical" size={2}>
          <ChangeTypeTag type={type as ThirdPartyDiffItem['change_type']} />
          {r.change_type === 'variant_changed' && (
            <Text type="secondary" style={{ fontSize: 12, fontFamily: 'var(--font-mono)' }}>
              {r.previous_variant || '—'} → {r.current_variant || '—'}
            </Text>
          )}
        </Space>
      ),
    },
  ]

  /* ─── 基线列 ─── */
  const baselineColumns = [
    { title: '组件', dataIndex: 'component_name', width: 140, render: (v: string) => <strong>{v}</strong> },
    { title: '分类', dataIndex: 'component_category', width: 100, render: (v: string) => v ? <Tag color="cyan">{v}</Tag> : '-' },
    {
      title: '批准版本',
      dataIndex: 'approved_versions',
      render: (v: string[]) => (
        <Space wrap>{v.map(ver => <Tag key={ver} color="green">{ver}</Tag>)}</Space>
      ),
    },
    {
      title: '版本范围',
      width: 180,
      render: (_: unknown, r: ThirdPartyBaseline) => {
        if (!r.min_version && !r.max_version) return <span style={{ color: 'var(--text-tertiary)' }}>未限制</span>
        if (r.min_version && r.max_version) return <span style={{ fontFamily: 'var(--font-mono)' }}>{r.min_version} ~ {r.max_version}</span>
        if (r.min_version) return <span style={{ fontFamily: 'var(--font-mono)' }}>≥ {r.min_version}</span>
        return <span style={{ fontFamily: 'var(--font-mono)' }}>≤ {r.max_version}</span>
      },
    },
    { title: '状态', dataIndex: 'is_active', width: 70, render: (v: boolean) => <Tag color={v ? 'success' : 'default'}>{v ? '启用' : '停用'}</Tag> },
    {
      title: '操作',
      width: 150,
      fixed: 'right' as const,
      render: (_: unknown, record: ThirdPartyBaseline) => (
        <Space size={4}>
          <Button
            type="text"
            size="small"
            icon={<EditOutlined />}
            style={{ color: 'var(--brand-600)', paddingInline: 6 }}
            onClick={() => { setEditingBaseline(record); setBaselineModalOpen(true); }}
          >
            编辑
          </Button>
          <Popconfirm
            title="确认删除此基线？"
            onConfirm={async () => { await deleteBaseline(record.id); message.success('删除成功'); loadBaselines() }}
            okText="确认" cancelText="取消"
          >
            <Button type="text" size="small" danger icon={<DeleteOutlined />} style={{ paddingInline: 6 }}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  /* ─── 概览组件列 ─── */
  const overviewColumns = [
    {
      title: '组件名称',
      dataIndex: 'component_name',
      width: 160,
      render: (name: string) => (
        <a onClick={() => { setHistoryComponent(name); setHistoryDrawerOpen(true); }}>
          <SafetyOutlined style={{ marginRight: 4, color: 'var(--brand-600)' }} />
          {name}
        </a>
      ),
    },
    { title: '最新检测版本', dataIndex: 'latest_version', width: 130, render: (v: string) => v ? <Tag color="blue">{v}</Tag> : '-' },
    {
      title: '所有版本',
      dataIndex: 'versions',
      render: (versions: { version: string; usage_count: number }[]) => (
        <Space wrap>{versions.map(v => <Tooltip key={v.version} title={`使用 ${v.usage_count} 次`}><Tag>{v.version}</Tag></Tooltip>)}</Space>
      ),
    },
    { title: '分类', dataIndex: 'component_category', width: 120, render: (v: string) => v ? <Tag color="cyan">{v}</Tag> : '-' },
    { title: '基线状态', dataIndex: 'baseline_status', width: 100, render: (status?: string) => <BaselineStatusTag status={status} /> },
  ]

  /* ─── 快照筛选结果 ─── */
  const filteredComponents = useMemo(() => {
    if (!snapshot) return []
    const keyword = componentSearch.trim().toLowerCase()
    return snapshot.components.filter((c) => {
      if (keyword && !c.component_name.toLowerCase().includes(keyword)) return false
      if (categoryFilter !== 'all' && c.component_category !== categoryFilter) return false
      if (baselineFilter !== 'all' && c.baseline_status !== baselineFilter) return false
      if (onlyChanged) {
        const d = diff?.diffs.find(dd => dd.component_name === c.component_name)
        if (!d || d.change_type === 'unchanged') return false
      }
      return true
    })
  }, [snapshot, diff, componentSearch, categoryFilter, baselineFilter, onlyChanged])

  const filteredByCategory = useMemo(() => {
    const grouped: Record<string, ThirdPartySnapshot['components']> = {}
    for (const c of filteredComponents) {
      const cat = c.component_category || 'other'
      if (!grouped[cat]) grouped[cat] = []
      grouped[cat].push(c)
    }
    return grouped
  }, [filteredComponents])

  const filteredDiffItems = useMemo(() => {
    if (!diff) return []
    return diffOnlyChanged
      ? diff.diffs.filter(d => d.change_type !== 'unchanged')
      : diff.diffs
  }, [diff, diffOnlyChanged])

  const selectedRun = runs.find(r => r.id === selectedRunId)
  const handleRedetect = async () => {
    if (!selectedRunId) return
    setRedetecting(true)
    try {
      const result = await redetectThirdParty(selectedRunId)
      message.success(
        `补采完成，检测到 ${result.detected} 个组件`
        + (result.preflight_status ? `，预检结论 ${result.preflight_status}` : ''),
      )
      await loadSnapshot(selectedRunId)
      if (wfId) loadRuns(wfId, branch)
    } catch {
      message.error('补采失败')
    } finally {
      setRedetecting(false)
    }
  }

  const handleExport = () => {
    if (!snapshot || filteredComponents.length === 0) return
    const header = ['组件', '版本', '制品后缀', '分类', '基线状态', '变更类型']
    const baselineLabels: Record<string, string> = {
      compliant: '合规',
      violation: '违规',
      no_baseline: '无基线',
    }
    const changeLabels: Record<string, string> = {
      unchanged: '不变',
      changed: '变更',
      variant_changed: '变体变更',
      added: '新增',
      removed: '移除',
    }
    const rows = filteredComponents.map((c) => {
      const d = diff?.diffs.find(dd => dd.component_name === c.component_name)
      const changeType = d?.change_type || 'unchanged'
      return [
        c.component_name,
        c.component_version,
        c.artifact || '',
        c.component_category || '',
        baselineLabels[c.baseline_status] || c.baseline_status,
        changeLabels[changeType] || changeType,
      ]
    })
    const escape = (value: string) => `"${String(value).replace(/"/g, '""')}"`
    const csv = [header, ...rows].map(row => row.map(escape).join(',')).join('\n')
    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `third-party-${snapshot.github_run_id}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  /* ─── Tab 1: 版本快照 ─── */
  const snapshotTab = (
    <Card bordered={false}>
      {/* 选择器 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
        <Space wrap size={12}>
          <Button
            icon={<DownOutlined />}
            loading={runsLoading}
            disabled={!wfId || !branch}
            onClick={() => setRunPickerOpen(true)}
            style={{ width: 460, maxWidth: '100%', textAlign: 'left' }}
          >
            <span
              style={{
                display: 'inline-block',
                maxWidth: 400,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                verticalAlign: 'middle',
              }}
            >
              {selectedRun
                ? `#${selectedRun.github_run_id} · ${selectedRun.branch || 'unknown'} · ${selectedRun.created_at ? formatTimezone(selectedRun.created_at) : '—'} · ${selectedRun.component_count} 个组件`
                : '选择构建执行'}
            </span>
          </Button>
        </Space>
        <Button icon={<ReloadOutlined />} onClick={() => { if (selectedRunId) loadSnapshot(selectedRunId); if (wfId) loadRuns(wfId, branch) }}>
          刷新
        </Button>
      </div>

      {/* 组件筛选 */}
      {snapshot && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
          <Space wrap size={12}>
            <Input
              allowClear
              value={componentSearch}
              onChange={(e) => setComponentSearch(e.target.value)}
              placeholder="搜索组件名称"
              style={{ width: 200 }}
            />
            <Select
              value={categoryFilter}
              onChange={setCategoryFilter}
              style={{ width: 160 }}
              options={[
                { label: '全部分类', value: 'all' },
                ...(snapshot.category_order || []).map(cat => ({
                  label: snapshot.category_labels?.[cat] || cat,
                  value: cat,
                })),
              ]}
            />
            <Select
              value={baselineFilter}
              onChange={setBaselineFilter}
              style={{ width: 150 }}
              options={[
                { label: '全部基线状态', value: 'all' },
                { label: '合规', value: 'compliant' },
                { label: '违规', value: 'violation' },
                { label: '无基线', value: 'no_baseline' },
              ]}
            />
            <Space>
              <span>仅看变更</span>
              <Switch size="small" checked={onlyChanged} onChange={setOnlyChanged} />
            </Space>
            <Text type="secondary">匹配 {filteredComponents.length} / {snapshot.total_components} 个组件</Text>
          </Space>
          <Space>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={redetecting}
              onClick={handleRedetect}
              disabled={!selectedRunId}
            >
              重新检测
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              onClick={handleExport}
              disabled={filteredComponents.length === 0}
            >
              导出 CSV
            </Button>
          </Space>
        </div>
      )}

      {/* 执行信息 */}
      {snapshot && (
        <Descriptions
          size="small"
          column={4}
          bordered
          style={{ marginBottom: 16 }}
          items={[
            { key: '1', label: 'Run #', children: <Tag color="blue">#{snapshot.github_run_id}</Tag> },
            { key: '2', label: '状态', children: <RunStatusTag status={snapshot.status} /> },
            { key: '3', label: '分支', children: snapshot.branch || '—' },
            { key: '4', label: 'Commit', children: <code style={{ fontSize: 13 }}>{(snapshot.commit_sha || '').slice(0, 8)}</code> },
            { key: '5', label: '时间', children: snapshot.created_at ? formatTimezone(snapshot.created_at) : '—' },
            { key: '6', label: '组件数', children: <Tag>{snapshot.total_components}</Tag> },
          ]}
        />
      )}

      {/* 体检结论聚合 */}
      {snapshot && (() => {
        const violations = snapshot.components.filter(c => c.baseline_status === 'violation')
        const stageConflicts = snapshot.components.filter(c => c.stage_conflict)
        const noBaseline = snapshot.components.filter(c => c.baseline_status === 'no_baseline')
        const phaseConflicts = snapshot.conflicts?.length || 0
        const riskCount = violations.length + stageConflicts.length + phaseConflicts
        const changedCount = (diff?.diffs || []).filter(d => d.change_type !== 'unchanged').length
        const status = riskCount > 0 ? 'error' : noBaseline.length > 0 ? 'warning' : 'success'
        const title = riskCount > 0
          ? `发现 ${riskCount} 项配套风险，建议确认后再放行`
          : noBaseline.length > 0
            ? `配套检查通过，但 ${noBaseline.length} 个组件暂无基线`
            : '配套检查通过，可以放行'
        const riskItems = [
          ...violations.map(c => `${c.component_name}(基线违规)`),
          ...stageConflicts.map(c => `${c.component_name}(声明/解析不一致)`),
        ].slice(0, 6)
        const background = status === 'error' ? '#fff1f0' : status === 'warning' ? '#fffbe6' : '#f6ffed'
        const border = status === 'error' ? '#ffa39e' : status === 'warning' ? '#ffe58f' : '#b7eb8f'
        return (
          <Card
            size="small"
            style={{ marginBottom: 16, background, border: `1px solid ${border}` }}
          >
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              <Space wrap>
                {status === 'success' ? (
                  <CheckCircleOutlined style={{ color: '#52c41a' }} />
                ) : (
                  <ExclamationCircleOutlined style={{ color: status === 'error' ? '#ff4d4f' : '#faad14' }} />
                )}
                <Text strong>{title}</Text>
              </Space>
              <Space size={8} wrap>
                <Tag>变更 {changedCount}</Tag>
                <Tag color={violations.length ? 'red' : 'default'}>基线违规 {violations.length}</Tag>
                <Tag color={stageConflicts.length ? 'orange' : 'default'}>声明/解析不一致 {stageConflicts.length}</Tag>
                <Tag color={phaseConflicts ? 'orange' : 'default'}>阶段冲突 {phaseConflicts}</Tag>
                <Tag>无基线 {noBaseline.length}</Tag>
              </Space>
              {riskItems.length > 0 && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  重点关注：{riskItems.join('、')}
                </Text>
              )}
            </Space>
          </Card>
        )
      })()}

      {/* 配套预检 */}
      <CompatPreflightCard runId={selectedRunId} commitSha={snapshot?.commit_sha} />

      {/* 运行期信号 */}
      <RuntimeSignalsCard runId={selectedRunId} />

      {/* 快照阶段摘要 */}
      {snapshot?.phases && snapshot.phases.length > 0 && (
        <Card size="small" style={{ marginBottom: 16, background: 'var(--surface-subtle)', border: '1px solid var(--border-subtle)' }}>
          <Space size={8} wrap>
            <Text strong>快照阶段</Text>
            {snapshot.phases.map((phase) => {
              const summary = snapshot.phase_summary?.[phase.phase]
              const completeness = Math.round((summary?.completeness ?? phase.completeness) * 100)
              return (
                <Tooltip
                  key={phase.phase}
                  title={`revision ${phase.revision} · 更新于 ${phase.generated_at ? formatTimezone(phase.generated_at) : '—'}`}
                >
                  <Tag
                    color={phase.phase === 'declared' ? 'cyan' : phase.phase === 'resolved' ? 'purple' : 'geekblue'}
                    style={{ padding: '2px 8px' }}
                  >
                    {phase.label} · {summary?.total ?? 0} 组件
                    {summary?.conflicts ? ` · ${summary.conflicts} 冲突` : ''}
                    {' · '}完整度 {completeness}%
                  </Tag>
                </Tooltip>
              )
            })}
          </Space>
        </Card>
      )}

      {/* KPI 统计 */}
      {snapshot && diff && (
        <Row gutter={[16, 16]} align="stretch" style={{ marginBottom: 16 }}>
          <Col xs={12} md={8} xl={4}>
            <Card size="small" style={{ height: '100%', background: 'color-mix(in srgb, var(--brand-600) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--brand-600) 26%, transparent)' }}>
              <Statistic title="组件总数" value={snapshot.total_components} valueStyle={{ color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }} />
            </Card>
          </Col>
          <Col xs={12} md={8} xl={4}>
            <Card size="small" style={{ height: '100%', background: 'color-mix(in srgb, var(--status-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--status-danger) 26%, transparent)' }}>
              <Statistic
                title="与上次对比 — 变更数"
                value={diff.changed_count}
                valueStyle={{ color: 'var(--status-danger)', fontVariantNumeric: 'tabular-nums' }}
                prefix={<SwapOutlined />}
              />
            </Card>
          </Col>
          <Col xs={12} md={8} xl={4}>
            <Card size="small" style={{ height: '100%', background: 'color-mix(in srgb, var(--status-success) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--status-success) 26%, transparent)' }}>
              <Statistic
                title="基线合规"
                value={snapshot.components.filter(c => c.baseline_status === 'compliant').length}
                valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }}
                prefix={<CheckCircleOutlined />}
              />
            </Card>
          </Col>
          <Col xs={12} md={8} xl={4}>
            <Card size="small" style={{ height: '100%', background: 'color-mix(in srgb, var(--status-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--status-danger) 26%, transparent)' }}>
              <Statistic
                title="基线违规"
                value={snapshot.components.filter(c => c.baseline_status === 'violation').length}
                valueStyle={{ color: 'var(--status-danger)', fontVariantNumeric: 'tabular-nums' }}
                prefix={<ExclamationCircleOutlined />}
              />
            </Card>
          </Col>
          <Col xs={12} md={8} xl={4}>
            <Card size="small" style={{ height: '100%', background: 'var(--surface-subtle)', border: '1px solid var(--border-subtle)' }}>
              <Statistic
                title="无基线"
                value={snapshot.components.filter(c => c.baseline_status === 'no_baseline').length}
                valueStyle={{ color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}
              />
            </Card>
          </Col>
          <Col xs={12} md={8} xl={4}>
            <Card size="small" style={{ height: '100%', background: 'color-mix(in srgb, var(--status-warning) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--status-warning) 26%, transparent)' }}>
              <Statistic
                title="声明/解析不一致"
                value={snapshot.components.filter(c => c.stage_conflict).length}
                valueStyle={{ color: 'var(--status-warning)', fontVariantNumeric: 'tabular-nums' }}
              />
            </Card>
          </Col>
          <Col xs={12} md={8} xl={4}>
            <Card size="small" style={{ height: '100%', background: 'color-mix(in srgb, var(--brand-600) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--brand-600) 26%, transparent)' }}>
              <Statistic
                title="基线覆盖率"
                value={snapshot.total_components
                  ? Math.round(snapshot.components.filter(c => c.baseline_status !== 'no_baseline').length / snapshot.total_components * 100)
                  : 0}
                suffix="%"
                valueStyle={{ color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }}
              />
            </Card>
          </Col>
        </Row>
      )}

      {/* 版本快照 — 按分类分组 */}
      {snapshotLoading ? (
        <div style={{ textAlign: 'center', padding: '48px 0' }}><Spin size="large" /></div>
      ) : snapshot ? (
        filteredComponents.length === 0 ? (
          <Empty description="没有符合筛选条件的组件" image={Empty.PRESENTED_IMAGE_SIMPLE} style={{ padding: '48px 0' }} />
        ) : (
        <Collapse
          defaultActiveKey={snapshot.category_order || []}
          style={{ marginBottom: 16 }}
          items={(snapshot.category_order || Object.keys(filteredByCategory)).flatMap((cat) => {
            const items = filteredByCategory[cat] || []
            if (items.length === 0) return []
            const label = snapshot.category_labels?.[cat] || cat
            const changedInCat = items.filter(c => {
              const d = diff?.diffs.find(dd => dd.component_name === c.component_name)
              return d && d.change_type !== 'unchanged'
            }).length
            return [{
              key: cat,
              label: (
                <Space>
                  <strong>{label}</strong>
                  <Tag>{items.length}</Tag>
                  {changedInCat > 0 && <Tag color="red">{changedInCat} 变更</Tag>}
                </Space>
              ),
              children: (
                <CategoryComponentTable items={items} columns={componentColumns} />
              ),
            }]
          })}
        />
        )
      ) : (
        <Empty description={wfId ? '请选择一次构建执行' : '请先选择工作流'} image={Empty.PRESENTED_IMAGE_SIMPLE} style={{ padding: '48px 0' }} />
      )}

      {/* 差异对比 */}
      {diff && diff.diffs.length > 0 && (
        <Card
          title={
            <Space>
              <SwapOutlined />
              版本差异对比
              {diff.previous_run ? (
                <Text type="secondary" style={{ fontSize: 13 }}>
                  上次: #{diff.previous_run.github_run_id} ({diff.previous_run.branch || '-'}) {diff.previous_run.created_at ? formatTimezone(diff.previous_run.created_at) : ''}
                </Text>
              ) : (
                <Text type="secondary" style={{ fontSize: 13 }}>首次检测，无历史对比</Text>
              )}
            </Space>
          }
          extra={
            <Space>
              <span>仅看变更</span>
              <Switch size="small" checked={diffOnlyChanged} onChange={setDiffOnlyChanged} />
              <Text type="secondary">变更 {diff.changed_count} / 共 {diff.diffs.length}</Text>
            </Space>
          }
          size="small"
          style={{ marginTop: 16 }}
        >
          {diff.previous_run ? (
            <Table
              dataSource={filteredDiffItems}
              rowKey="component_name"
              size="small"
              pagination={{ pageSize: 15 }}
              scroll={{ x: 620 }}
              tableLayout="fixed"
              columns={diffColumns}
              locale={{ emptyText: '没有符合筛选条件的差异' }}
              rowClassName={(r) => r.change_type !== 'unchanged' ? 'diff-row-changed' : ''}
            />
          ) : (
            <Alert message="这是该工作流首次检测到三方件数据的构建执行，无历史对比数据。" type="info" showIcon />
          )}
        </Card>
      )}

      {/* 依赖树 */}
      {snapshot && (
        <Card
          title={
            <Space>
              <FolderOpenOutlined />
              依赖树（传递依赖穿透）
              {depTreeIsMock && <Tag color="gold">示例数据</Tag>}
              {depTree?.source === 'lockfile' && <Tag color="blue">lockfile 真值</Tag>}
              {depTree?.source === 'pypi' && <Tag color="orange">PyPI 解析回退</Tag>}
              {depTree && (
                <Text type="secondary" style={{ fontSize: 13 }}>
                  节点 {depTree.node_count} · 深度 {depTree.max_depth}
                  {depTree.resolved_at ? ` · 解析于 ${formatTimezone(depTree.resolved_at)}` : ''}
                </Text>
              )}
            </Space>
          }
          extra={
            <Space>
              <Button
                size="small"
                icon={<SwapOutlined />}
                loading={depDiffLoading}
                onClick={handleDiffDepTree}
                disabled={!selectedRunId || !depTree}
              >
                对比上次
              </Button>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={depTreeResolving}
                onClick={handleResolveDepTree}
                disabled={!selectedRunId}
              >
                {depTree ? '重新解析' : '解析依赖树'}
              </Button>
              <Button
                size="small"
                loading={metricsEnriching}
                onClick={handleEnrichMetrics}
                disabled={!selectedRunId || !depTree}
              >
                刷新体积/下载量
              </Button>
              <Button
                size="small"
                onClick={() => setDepExpandedKeys(allDepKeys)}
                disabled={!depTree}
              >
                全部展开
              </Button>
              <Button
                size="small"
                onClick={() => setDepExpandedKeys([])}
                disabled={!depTree}
              >
                折叠
              </Button>
            </Space>
          }
          size="small"
          style={{ marginTop: 16 }}
        >
          {depTreeLoading ? (
            <div style={{ textAlign: 'center', padding: '48px 0' }}><Spin /></div>
          ) : depTree && depTree.roots.length > 0 ? (
            <Tree
              treeData={depTreeData}
              expandedKeys={depExpandedKeys}
              onExpand={(keys) => setDepExpandedKeys(keys.map(String))}
              height={520}
              itemHeight={32}
              virtual
              blockNode
              selectable={false}
              style={{ fontSize: 13 }}
            />
          ) : (
            <Empty
              description="尚未解析依赖树。点击右上角「解析依赖树」，将基于 PyPI metadata 展开传递依赖。"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              style={{ padding: '48px 0' }}
            >
              <Button size="small" onClick={() => { setDepTree(DEV_MOCK_DEP_TREE); setDepTreeIsMock(true) }}>
                查看示例数据
              </Button>
            </Empty>
          )}
        </Card>
      )}

      <Modal
        open={depDiffOpen}
        onCancel={() => setDepDiffOpen(false)}
        footer={null}
        width={900}
        title={
          <Space>
            <SwapOutlined />
            依赖树对比
            {depDiff?.previous_run ? (
              <Text type="secondary" style={{ fontSize: 13, fontWeight: 'normal' }}>
                上次: #{depDiff.previous_run.github_run_id}（{depDiff.previous_run.branch || '-'}）
                {depDiff.previous_run.available ? '' : ' · 未解析'}
              </Text>
            ) : (
              <Text type="secondary" style={{ fontSize: 13, fontWeight: 'normal' }}>无历史执行</Text>
            )}
          </Space>
        }
      >
        {depDiff && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Space>
              <Tag color="green">新增 {depDiff.added_count}</Tag>
              <Tag color="red">移除 {depDiff.removed_count}</Tag>
              <Tag color="orange">版本变化 {depDiff.changed_versions_count}</Tag>
              <Tag>未变 {depDiff.unchanged_count}</Tag>
              <span style={{ marginLeft: 8 }}>仅看变更</span>
              <Switch size="small" checked={depDiffOnlyChanged} onChange={setDepDiffOnlyChanged} />
            </Space>
            {depDiff.previous_run && !depDiff.previous_run.available && (
              <Alert
                type="info"
                showIcon
                message="上次执行尚未解析依赖树，本次仅能列出新增节点。可先切换到上次执行并解析后再对比。"
              />
            )}
            <Table
              size="small"
              rowKey="path"
              dataSource={depDiffOnlyChanged ? depDiff.diffs.filter(d => d.change_type !== 'unchanged') : depDiff.diffs}
              columns={depDiffColumns}
              pagination={{ pageSize: 20 }}
              scroll={{ x: 800, y: 420 }}
              tableLayout="fixed"
              rowClassName={(r) => r.change_type !== 'unchanged' ? 'diff-row-changed' : ''}
            />
          </Space>
        )}
      </Modal>
    </Card>
  )

  /* ─── Tab 2: 组件概览 ─── */
  const overviewTab = (
    <Card
      bordered={false}
      extra={
        <Button size="small" icon={<ReloadOutlined />} onClick={loadOverview}>刷新</Button>
      }
    >
      {overviewComponents.length > 0 ? (
        <Table
          dataSource={overviewComponents}
          rowKey="component_name"
          size="small"
          scroll={{ x: 900 }}
          pagination={{ pageSize: 15, showTotal: (t) => `共 ${t} 个组件` }}
          columns={overviewColumns}
        />
      ) : (
        <Empty description="暂无三方件数据，请先选择工作流并同步数据" image={Empty.PRESENTED_IMAGE_SIMPLE} style={{ padding: '48px 0' }} />
      )}
    </Card>
  )

  /* ─── Tab 3: 基线管理 ─── */
  const baselineTab = (
    <Card
      bordered={false}
      extra={
        <Space>
          {selectedBaselineKeys.length > 0 && (
            <Popconfirm
              title={`删除选中的 ${selectedBaselineKeys.length} 条基线？`}
              okText="删除"
              cancelText="取消"
              onConfirm={handleBatchDeleteBaselines}
            >
              <Button size="small" danger icon={<DeleteOutlined />}>
                批量删除（{selectedBaselineKeys.length}）
              </Button>
            </Popconfirm>
          )}
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => { setEditingBaseline(null); setBaselineModalOpen(true) }}>
            新增基线
          </Button>
          <Button size="small" icon={<DownloadOutlined />} onClick={handleExportBaselines}>导出</Button>
          <Button size="small" icon={<UploadOutlined />} onClick={() => setBaselineImportOpen(true)}>导入</Button>
          <Button size="small" icon={<ReloadOutlined />} onClick={loadBaselines}>刷新</Button>
        </Space>
      }
    >
      <Table
        dataSource={baselines}
        rowKey="id"
        size="small"
        scroll={{ x: 'max-content' }}
        rowSelection={{
          selectedRowKeys: selectedBaselineKeys,
          onChange: (keys) => setSelectedBaselineKeys(keys.map(Number)),
        }}
        pagination={{ pageSize: 15, showTotal: (t) => `共 ${t} 条基线` }}
        columns={baselineColumns}
      />
    </Card>
  )

  /* ─── 发布件体检：默认主视图（结论 + 快照 + 概览/证据链下钻） ─── */
  const inspectionTab = (
    <div>
      {snapshotTab}
      <Collapse
        style={{ marginTop: 16 }}
        activeKey={inspectionPanels}
        onChange={(keys) => setInspectionPanels(
          Array.isArray(keys) ? keys.map(String) : [String(keys)]
        )}
        items={[
          {
            key: 'overview',
            label: (
              <span>
                <FolderOpenOutlined /> 组件概览
                {overviewComponents.length > 0 && <Tag style={{ marginLeft: 8 }}>{overviewComponents.length}</Tag>}
              </span>
            ),
            children: overviewTab,
          },
          {
            key: 'attribution',
            label: <span><SearchOutlined /> 失败证据链</span>,
            children: <CompatAttributionTab workflowId={wfId} runId={selectedRunId} />,
          },
        ]}
      />
    </div>
  )

  const exemptionColumns: TableColumnsType<ReleaseExemption> = [
    {
      title: '范围',
      dataIndex: 'scope_type',
      width: 100,
      render: (v: string) =>
        ({ global: '全局', workflow: '工作流', commit: 'Commit', pr: 'PR' } as Record<string, string>)[v] || v,
    },
    {
      title: '作用域值',
      dataIndex: 'scope_value',
      width: 170,
      render: (v: string) => v || '—',
    },
    { title: '限定规则', dataIndex: 'rule', width: 140, render: (v: string) => v || '整条' },
    { title: '原因', dataIndex: 'reason', ellipsis: true },
    { title: '审批人', dataIndex: 'approved_by', width: 120 },
    {
      title: '到期',
      dataIndex: 'expires_at',
      width: 170,
      render: (v: string) => (v ? formatTimezone(v) : '—'),
    },
    {
      title: '状态',
      dataIndex: 'active',
      width: 90,
      render: (active: boolean) =>
        active ? <Tag color="green">生效中</Tag> : <Tag>已过期</Tag>,
    },
    {
      title: '操作',
      width: 80,
      render: (_: unknown, r: ReleaseExemption) => (
        <Popconfirm title="撤销该豁免？" onConfirm={() => handleRevokeExemption(r.id)}>
          <Button size="small" type="link" danger>撤销</Button>
        </Popconfirm>
      ),
    },
  ]

  const exemptionCard = (
    <>
      <Card
        bordered={false}
        size="small"
        style={{ marginBottom: 16 }}
        title={<span><SafetyOutlined /> 门禁豁免</span>}
        extra={
          <Button size="small" type="primary" onClick={() => setExemptionOpen(true)}>
            新增豁免
          </Button>
        }
      >
        <Table
          rowKey="id"
          size="small"
          dataSource={exemptions}
          columns={exemptionColumns}
          pagination={{ pageSize: 5, showTotal: (t) => `共 ${t} 条` }}
          locale={{ emptyText: '暂无豁免记录' }}
        />
      </Card>
      <Modal
        title="新增门禁豁免"
        open={exemptionOpen}
        confirmLoading={exemptionSaving}
        onOk={handleCreateExemption}
        onCancel={() => setExemptionOpen(false)}
      >
        <Form
          form={exemptionForm}
          layout="vertical"
          initialValues={{ scope_type: 'global', days: 7 }}
        >
          <Form.Item name="scope_type" label="豁免范围" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'global', label: '全局' },
                { value: 'workflow', label: '工作流' },
                { value: 'commit', label: 'Commit' },
                { value: 'pr', label: 'PR' },
              ]}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) =>
              getFieldValue('scope_type') !== 'global' && (
                <Form.Item
                  name="scope_value"
                  label="作用域值"
                  rules={[{ required: true, message: '请输入工作流 ID / Commit / PR 号' }]}
                >
                  <Input placeholder="工作流 ID、完整 commit sha 或 PR 号" />
                </Form.Item>
              )
            }
          </Form.Item>
          <Form.Item name="rule" label="限定规则 / 组件（可选）">
            <Input placeholder="留空表示整条豁免；填规则名或组件名则只豁免该阻断项" />
          </Form.Item>
          <Form.Item name="days" label="有效天数" rules={[{ required: true }]}>
            <InputNumber min={1} max={365} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="reason" label="豁免原因">
            <Input.TextArea rows={2} placeholder="说明为何允许绕过该阻断" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )

  const handleOpenMatrix = () => {
    setMatrixText(JSON.stringify(matrixEntries, null, 2))
    setMatrixOpen(true)
  }

  const handleSaveMatrix = async () => {
    try {
      const parsed = JSON.parse(matrixText || '[]')
      const entries = Array.isArray(parsed) ? parsed : parsed.entries
      setMatrixSaving(true)
      const result = await updateUpstreamMatrix(entries || [])
      setMatrixEntries(result.entries || [])
      setMatrixOpen(false)
      message.success('上游矩阵已保存')
    } catch {
      message.error('JSON 解析或保存失败')
    } finally {
      setMatrixSaving(false)
    }
  }

  const handleSyncMatrix = async () => {
    setMatrixSyncing(true)
    try {
      const result = await syncUpstreamMatrix()
      setMatrixEntries(result.entries || [])
      message.success('已从仓库同步上游矩阵')
    } catch {
      message.error('同步失败，请检查仓库路径、分支与网络')
    } finally {
      setMatrixSyncing(false)
    }
  }

  const matrixCard = (
    <>
      <Card
        bordered={false}
        size="small"
        style={{ marginBottom: 16 }}
        title={<span><SafetyOutlined /> 上游支持矩阵</span>}
        extra={
          <Space>
            <Button size="small" loading={matrixSyncing} onClick={handleSyncMatrix}>
              从仓库同步
            </Button>
            <Button size="small" onClick={handleOpenMatrix}>导入 / 编辑</Button>
          </Space>
        }
      >
        <Space size={8} wrap>
          <Tag color="geekblue">{matrixEntries.length} 条规则</Tag>
          <Text type="secondary" style={{ fontSize: 12 }}>
            导入组件版本与配套依赖的对应关系，预检时自动校验实际版本是否匹配
          </Text>
        </Space>
      </Card>
      <Modal
        title="导入上游支持矩阵"
        open={matrixOpen}
        width={720}
        confirmLoading={matrixSaving}
        onOk={handleSaveMatrix}
        onCancel={() => setMatrixOpen(false)}
      >
        <Text type="secondary" style={{ fontSize: 12 }}>
          {'格式示例：[{"component":"vllm-ascend","version":"0.9.0","requires":{"torch":"2.6.0"}}]'}
        </Text>
        <Input.TextArea
          rows={14}
          value={matrixText}
          onChange={(e) => setMatrixText(e.target.value)}
          style={{ fontFamily: 'monospace', marginTop: 8 }}
        />
      </Modal>
    </>
  )

  const runtimeCard = (
    <Card
      bordered={false}
      size="small"
      style={{ marginBottom: 16 }}
      title={<span><SettingOutlined /> 运行配置</span>}
    >
      <Space align="start">
        <Switch
          checked={Boolean(runtimeConfig?.webhook_async)}
          loading={runtimeSaving}
          onChange={handleToggleWebhookAsync}
        />
        <div>
          <Text strong>Webhook 后台处理</Text>
          <div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              开启后 PR/push 立即返回 accepted，采集与预检在后台完成，避免大仓库超时
            </Text>
          </div>
        </div>
      </Space>
    </Card>
  )

  const trendData = (metrics?.daily ?? []).map((item) => ({
    date: item.date.slice(5),
    accuracy: item.accuracy == null ? null : Math.round(item.accuracy * 1000) / 10,
    precision: item.precision == null ? null : Math.round(item.precision * 1000) / 10,
    recall: item.recall == null ? null : Math.round(item.recall * 1000) / 10,
  }))

  const metricsCard = (
    <Card
      bordered={false}
      size="small"
      style={{ marginBottom: 16 }}
      title={<span><ThunderboltOutlined /> 预检准确率（近 30 天）</span>}
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined />}
          disabled={!wfId}
          onClick={() => {
            if (wfId) {
              getPreflightMetrics(wfId).then(setMetrics).catch(() => setMetrics(null))
            }
          }}
        >
          刷新
        </Button>
      }
    >
      {!wfId ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="请先在顶部的共享选择器中选择工作流"
          style={{ padding: '48px 0' }}
        />
      ) : !metrics || metrics.evaluated === 0 ? (
        <Text type="secondary">
          暂无可匹配构建结果的预检记录（预检后需有同 commit 的构建运行）
        </Text>
      ) : (
        <>
          <Row gutter={[16, 16]}>
            <Col xs={12} md={6}>
              <Statistic title="准确率" value={(metrics.accuracy ?? 0) * 100} precision={1} suffix="%" valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
            </Col>
            <Col xs={12} md={6}>
              <Statistic title="精确率" value={(metrics.precision ?? 0) * 100} precision={1} suffix="%" valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
            </Col>
            <Col xs={12} md={6}>
              <Statistic title="召回率" value={(metrics.recall ?? 0) * 100} precision={1} suffix="%" valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
            </Col>
            <Col xs={12} md={6}>
              <Statistic title="样本数" value={metrics.evaluated} valueStyle={{ fontVariantNumeric: 'tabular-nums' }} />
            </Col>
          </Row>
          <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            TP {metrics.true_positive} · FP {metrics.false_positive} · FN{' '}
            {metrics.false_negative} · TN {metrics.true_negative}（预检{' '}
            {metrics.total_preflights} 条，已匹配 {metrics.matched_runs} 条）
          </Text>
          {trendData.length > 0 && (
            <div style={{ height: 220, marginTop: 16 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendData}>
                  <CartesianGrid stroke={chartPalette.grid} strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" fontSize={12} tick={{ fill: chartPalette.textTertiary }} axisLine={{ stroke: chartPalette.axis }} tickLine={false} />
                  <YAxis domain={[0, 100]} unit="%" fontSize={12} tick={{ fill: chartPalette.textTertiary }} axisLine={{ stroke: chartPalette.axis }} tickLine={false} />
                  <RechartsTooltip contentStyle={chartTooltipStyle(chartPalette)} />
                  <Line type="monotone" dataKey="accuracy" name="准确率" stroke={chartPalette.brand} />
                  <Line type="monotone" dataKey="precision" name="精确率" stroke={chartPalette.success} />
                  <Line type="monotone" dataKey="recall" name="召回率" stroke={chartPalette.warning} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </>
      )}
    </Card>
  )

  const autoBaselineColumns: TableColumnsType<AutoBaseline> = [
    { title: '组件', dataIndex: 'component_name', width: 200 },
    {
      title: '建议版本',
      dataIndex: 'version',
      width: 140,
      render: (v: string) => <Tag color="geekblue">{v}</Tag>,
    },
    {
      title: '覆盖率',
      dataIndex: 'ratio',
      width: 140,
      render: (v: number) => <Progress percent={Math.round(v * 100)} size="small" />,
    },
    {
      title: '样本',
      width: 130,
      render: (_: unknown, r: AutoBaseline) => `${r.runs}/${r.total_runs} 次绿色`,
    },
    {
      title: '状态',
      dataIndex: 'promoted',
      width: 100,
      render: (p: boolean) =>
        p ? <Tag color="green">已晋级</Tag> : <Tag color="orange">待晋级</Tag>,
    },
    {
      title: '操作',
      width: 130,
      render: (_: unknown, r: AutoBaseline) => (
        <Button
          size="small"
          type="link"
          disabled={r.promoted}
          onClick={() => handlePromoteAutoBaseline(r)}
        >
          晋级为硬基线
        </Button>
      ),
    },
  ]

  const autoBaselineCard = (
    <Card
      bordered={false}
      size="small"
      style={{ marginBottom: 16 }}
      title={
        <span>
          <ThunderboltOutlined /> 自动软基线
          {autoBaselines.length > 0 && (
            <Tag color="blue" style={{ marginLeft: 8 }}>{autoBaselines.length}</Tag>
          )}
        </span>
      }
      extra={
        <Space>
          <Text type="secondary" style={{ fontSize: 12 }}>
            最近 5 次绿色构建 · 覆盖率 ≥ 80%
          </Text>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() => loadAutoBaselines(wfId)}
            disabled={!wfId}
          >
            刷新
          </Button>
        </Space>
      }
    >
      {!wfId ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="请先在顶部的共享选择器中选择工作流"
          style={{ padding: '48px 0' }}
        />
      ) : (
        <Table
          dataSource={autoBaselines}
          rowKey="component_name"
          size="small"
          loading={autoLoading}
          pagination={{ pageSize: 10, showTotal: (t) => `共 ${t} 条候选` }}
          columns={autoBaselineColumns}
        />
      )}
    </Card>
  )

  /* ─── 基线治理：低频运维（基线 + 规则 + 门禁） ─── */
  const governanceTab = (
    <div>
      {runtimeCard}
      {exemptionCard}
      {matrixCard}
      {metricsCard}
      {autoBaselineCard}
      {baselineTab}
      <Collapse
        style={{ marginTop: 16 }}
        items={[
          {
            key: 'rules',
            label: <span><SafetyOutlined /> 配套关系规则</span>,
            children: <CompatRulesTab />,
          },
          {
            key: 'gate',
            label: <span><SafetyOutlined /> 门禁策略</span>,
            children: <CompatGateTab />,
          },
        ]}
      />
    </div>
  )

  /* ─── 健康趋势：复用已有时长/组件数数据 ─── */
  const trendRuns = useMemo(
    () => (branch ? runs.filter((r) => r.branch === branch) : runs).slice().reverse(),
    [runs, branch],
  )
  const durationTrend = useMemo(() => {
    const backendPoints = metricsTrend?.duration || []
    const runById = new Map(trendRuns.map((r) => [r.id, r]))
    const points = backendPoints.length > 0
      ? backendPoints.map((p) => ({
        label: p.date,
        runId: p.run_id,
        minutes: p.value == null ? null : Math.round((p.value / 60) * 10) / 10,
        components: runById.get(p.run_id)?.component_count ?? null,
        anomaly: p.anomaly,
      }))
      : trendRuns.map((r) => {
        const seconds = r.wall_duration ?? r.exec_duration ?? null
        return {
          label: r.created_at ? formatTimezone(r.created_at).slice(5, 16) : `#${r.github_run_id}`,
          runId: r.id,
          minutes: seconds == null ? null : Math.round((seconds / 60) * 10) / 10,
          components: r.component_count,
          anomaly: false,
        }
      })
    const lastBaseline = [...backendPoints].reverse().find((p) => p.baseline != null)
    const lastThreshold = [...backendPoints].reverse().find((p) => p.threshold != null)
    const median = lastBaseline?.baseline == null
      ? null
      : Math.round((lastBaseline.baseline / 60) * 10) / 10
    const threshold = lastThreshold?.threshold == null
      ? null
      : Math.round((lastThreshold.threshold / 60) * 10) / 10
    return {
      points,
      median,
      threshold,
    }
  }, [trendRuns, metricsTrend])

  const handleTrendDrill = (runId: number) => {
    setSelectedRunId(runId)
    setActiveTab('inspection')
  }

  const handleAttributionDrill = (runId?: number) => {
    if (runId) setSelectedRunId(runId)
    setInspectionPanels(['attribution'])
    setActiveTab('inspection')
  }

  const handleRepairDurations = async () => {
    setRepairingDurations(true)
    try {
      const result = await repairReleaseDurations({
        workflow_id: wfId,
        days: 90,
        limit: 200,
      })
      if (result.error) {
        message.warning(result.error)
      } else {
        message.success(
          `耗时修复完成：修复 ${result.repaired} 条，跳过 ${result.skipped} 条，失败 ${result.failed} 条`,
        )
      }
      if (wfId) {
        getThirdPartyMetricsTrend(
          wfId,
          branch,
          trendDays,
          trendStatus,
          trendEvent,
        ).then(setMetricsTrend).catch(() => {})
      }
    } catch {
      message.error('耗时修复失败')
    } finally {
      setRepairingDurations(false)
    }
  }

  const handleCopyTrendSummary = async () => {
    if (!metricsTrend) return
    const summary = metricsTrend.summary
    const lines = [
      '# 健康趋势摘要',
      `- 分支：${branch || '全部'}`,
      `- 统计周期：近 ${trendDays} 天`,
      summary
        ? `- 构建成功率：${summary.success_rate == null ? '—' : `${(summary.success_rate * 100).toFixed(1)}%`}`
        : '- 构建成功率：—',
      summary
        ? `- 平均构建时长：${formatSeconds(summary.avg_duration_seconds)}`
        : '- 平均构建时长：—',
      summary
        ? `- 最近镜像体积：${formatBytes(summary.latest_image_size)}`
        : '- 最近镜像体积：—',
      summary
        ? `- 预检风险：阻断 ${summary.preflight_block} / 告警 ${summary.preflight_warn}`
        : '- 预检风险：—',
      summary
        ? `- 历史耗时不一致：${summary.duration_inconsistent_runs ?? 0} 条`
        : '- 历史耗时不一致：—',
    ]
    const previous = prevMetrics?.summary
    if (summary && previous) {
      const successDelta = (
        summary.success_rate != null && previous.success_rate != null
      )
        ? (summary.success_rate - previous.success_rate) * 100
        : null
      const durationDelta = (
        summary.avg_duration_seconds != null
        && previous.avg_duration_seconds != null
      )
        ? summary.avg_duration_seconds - previous.avg_duration_seconds
        : null
      lines.push(
        `- 环比成功率：${successDelta == null ? '—' : `${successDelta >= 0 ? '+' : ''}${successDelta.toFixed(1)} 个百分点`}`,
        `- 环比平均构建时长：${durationDelta == null ? '—' : `${durationDelta >= 0 ? '+' : ''}${Math.round(durationDelta / 60)} 分钟`}`,
        `- 环比预检阻断：${summary.preflight_block - previous.preflight_block >= 0 ? '+' : ''}${summary.preflight_block - previous.preflight_block}`,
        `- 环比预检告警：${summary.preflight_warn - previous.preflight_warn >= 0 ? '+' : ''}${summary.preflight_warn - previous.preflight_warn}`,
      )
    }
    if (metricsTrend.risk_top_rules?.length) {
      lines.push('', '## 风险 Top 规则')
      for (const item of metricsTrend.risk_top_rules.slice(0, 5)) {
        lines.push(`- ${item.name}：阻断 ${item.block}，告警 ${item.warn}`)
      }
    }
    if (metricsTrend.risk_top_components?.length) {
      lines.push('', '## 风险 Top 组件')
      for (const item of metricsTrend.risk_top_components.slice(0, 5)) {
        lines.push(`- ${item.name}：阻断 ${item.block}，告警 ${item.warn}`)
      }
    }
    if (metricsTrend.anomalies.length) {
      lines.push('', '## 最近异常')
      for (const item of metricsTrend.anomalies.slice(0, 5)) {
        lines.push(
          `- ${item.date} ${item.metric}：实际 ${item.actual ?? '—'}，阈值 ${item.threshold ?? '—'}`,
        )
      }
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      message.success('已复制趋势摘要')
    } catch {
      message.error('复制失败，请检查浏览器剪贴板权限')
    }
  }

  const handleExportTrendCsv = () => {
    if (!metricsTrend) return
    const imageByRun = new Map(
      metricsTrend.image_size.map((point) => [point.run_id, point]),
    )
    const dependencyByRun = new Map(
      metricsTrend.dependency_size.map((point) => [point.run_id, point]),
    )
    const anomaliesByRun = new Map<number, string[]>()
    for (const item of metricsTrend.anomalies) {
      const list = anomaliesByRun.get(item.run_id) || []
      list.push({
        image_size: '镜像体积',
        duration: '构建时长',
        dependency_size: '依赖总体积',
      }[item.metric] || item.metric)
      anomaliesByRun.set(item.run_id, list)
    }
    const header = [
      '日期',
      'Run ID',
      'GitHub Run ID',
      '镜像体积(字节)',
      '构建时长(秒)',
      '排队等待(秒)',
      '实际执行(秒)',
      '依赖总体积(字节)',
      '指标异常',
    ]
    const rows = metricsTrend.duration.map((point) => {
      const image = imageByRun.get(point.run_id)
      const dependency = dependencyByRun.get(point.run_id)
      return [
        point.date,
        point.run_id,
        point.github_run_id,
        image?.value ?? '',
        point.value ?? '',
        point.wait ?? '',
        point.exec ?? '',
        dependency?.value ?? '',
        (anomaliesByRun.get(point.run_id) || []).join('；'),
      ]
    })
    const escape = (value: unknown) => `"${String(value).replace(/"/g, '""')}"`
    const sections: unknown[][] = [[], ['## 摘要'], ['指标', '值']]
    const summary = metricsTrend.summary
    if (summary) {
      sections.push(
        ['构建成功率', summary.success_rate],
        ['平均构建时长(秒)', summary.avg_duration_seconds],
        ['最近镜像体积(字节)', summary.latest_image_size],
        ['预检阻断 finding', summary.preflight_block],
        ['预检告警 finding', summary.preflight_warn],
        ['历史耗时不一致记录', summary.duration_inconsistent_runs ?? 0],
      )
    }
    sections.push(
      [],
      ['## 事件类型对比'],
      ['事件', '构建数', '成功数', '失败数', '成功率', '平均时长(秒)', '平均镜像体积(字节)'],
      ...(metricsTrend.event_breakdown || []).map((item) => [
        item.event,
        item.total,
        item.success,
        item.failure,
        item.success_rate,
        item.avg_duration_seconds,
        item.avg_image_size,
      ]),
      [],
      ['## 风险 Top 规则'],
      ['规则', '阻断', '告警', '合计'],
      ...(metricsTrend.risk_top_rules || []).map((item) => [
        item.name,
        item.block,
        item.warn,
        item.total,
      ]),
      [],
      ['## 风险 Top 组件'],
      ['组件', '阻断', '告警', '合计'],
      ...(metricsTrend.risk_top_components || []).map((item) => [
        item.name,
        item.block,
        item.warn,
        item.total,
      ]),
    )
    const csv = [header, ...rows, ...sections]
      .map((row) => row.map(escape).join(','))
      .join('\n')
    const blob = new Blob([`\ufeff${csv}`], {
      type: 'text/csv;charset=utf-8;',
    })
    downloadBlob(
      blob,
      `third_party_health_trend_${branch || 'all'}_${new Date().toISOString().slice(0, 10)}.csv`,
    )
  }

  const preflightStatusData = useMemo(() => {
    const totals = { pass: 0, warn: 0, block: 0 }
    for (const point of metricsTrend?.preflight_trend || []) {
      totals.pass += point.pass || 0
      totals.warn += point.warn || 0
      totals.block += point.block || 0
    }
    return [
      { name: '通过', value: totals.pass, color: '#52C41A' },
      { name: '告警', value: totals.warn, color: '#FA8C16' },
      { name: '阻断', value: totals.block, color: '#FF4D4F' },
    ].filter((item) => item.value > 0)
  }, [metricsTrend])

  const riskDimensionOptions = riskDimensionType === 'rule'
    ? (metricsTrend?.risk_trend_rules || [])
    : riskDimensionType === 'component'
      ? (metricsTrend?.risk_trend_components || [])
      : []
  const selectedRiskSeries = riskDimensionOptions.find(
    (item) => item.name === riskDimensionName
  )
  const riskChartData = riskDimensionType !== 'all' && selectedRiskSeries
    ? selectedRiskSeries.points.map((point) => ({
      date: point.date,
      block_findings: point.block,
      warn_findings: point.warn,
      info_findings: 0,
    }))
    : (metricsTrend?.preflight_trend || [])

  const branchCompareData = useMemo(() => {
    if (!metricsTrend || !compareMetrics) return []
    const aggregate = (points: Array<{ date: string; value: number | null }>) => {
      const buckets = new Map<string, { sum: number; count: number }>()
      for (const point of points) {
        if (point.value == null) continue
        const day = point.date.slice(0, 5)
        const bucket = buckets.get(day) || { sum: 0, count: 0 }
        bucket.sum += point.value
        bucket.count += 1
        buckets.set(day, bucket)
      }
      return new Map(
        Array.from(buckets.entries()).map(([day, bucket]) => [
          day,
          bucket.sum / bucket.count,
        ]),
      )
    }
    const currentSeries = metricsTrend[compareMetric] || []
    const compareSeries = compareMetrics[compareMetric] || []
    const currentByDay = aggregate(currentSeries)
    const compareByDay = aggregate(compareSeries)
    const convert = (value: number | undefined) => {
      if (value == null) return null
      if (compareMetric === 'duration') return Math.round((value / 60) * 10) / 10
      if (compareMetric === 'image_size') {
        return Math.round((value / 1024 / 1024 / 1024) * 100) / 100
      }
      return Math.round((value / 1024 / 1024) * 10) / 10
    }
    const days = Array.from(
      new Set([...currentByDay.keys(), ...compareByDay.keys()])
    ).sort()
    return days.map((day) => ({
      date: day,
      current: convert(currentByDay.get(day)),
      compare: convert(compareByDay.get(day)),
    }))
  }, [metricsTrend, compareMetrics, compareMetric])

  const wowSummary = useMemo(() => {
    const current = metricsTrend?.summary
    const previous = prevMetrics?.summary
    if (!current || !previous) return null
    const successDelta = (
      current.success_rate != null && previous.success_rate != null
    )
      ? (current.success_rate - previous.success_rate) * 100
      : null
    const durationDelta = (
      current.avg_duration_seconds != null
      && previous.avg_duration_seconds != null
    )
      ? current.avg_duration_seconds - previous.avg_duration_seconds
      : null
    return {
      successDelta,
      durationDelta,
      blockDelta: current.preflight_block - previous.preflight_block,
      warnDelta: current.preflight_warn - previous.preflight_warn,
    }
  }, [metricsTrend, prevMetrics])

  const healthTrendTab = (
    <div>
      <Card bordered={false} size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Text strong>统计周期</Text>
          <Select
            size="small"
            value={trendDays}
            onChange={setTrendDays}
            style={{ width: 100 }}
            options={[
              { value: 7, label: '近 7 天' },
              { value: 30, label: '近 30 天' },
              { value: 90, label: '近 90 天' },
            ]}
          />
          <Select
            size="small"
            allowClear
            value={trendStatus}
            onChange={setTrendStatus}
            placeholder="全部状态"
            style={{ width: 110 }}
            options={[
              { value: 'success', label: '仅成功' },
              { value: 'failure', label: '仅失败' },
            ]}
          />
          <Select
            size="small"
            allowClear
            value={trendEvent}
            onChange={setTrendEvent}
            placeholder="全部事件"
            style={{ width: 150 }}
            options={[
              { value: 'schedule', label: 'schedule（定时）' },
              { value: 'workflow_dispatch', label: 'workflow_dispatch' },
              { value: 'pull_request', label: 'pull_request' },
              { value: 'push', label: 'push' },
              { value: 'release', label: 'release' },
            ]}
          />
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={repairingDurations}
            disabled={!wfId}
            onClick={handleRepairDurations}
          >
            修复历史耗时
          </Button>
          <Button
            size="small"
            icon={<CopyOutlined />}
            disabled={!metricsTrend}
            onClick={handleCopyTrendSummary}
          >
            复制趋势摘要
          </Button>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            disabled={!metricsTrend}
            onClick={handleExportTrendCsv}
          >
            导出趋势 CSV
          </Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            历史耗时不一致 {metricsTrend?.summary?.duration_inconsistent_runs ?? 0} 条
          </Text>
          {metricsTrend?.summary?.last_duration_repair && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              上次修复
              {metricsTrend.summary.last_duration_repair.finished_at
                ? ` ${formatTimezone(metricsTrend.summary.last_duration_repair.finished_at)}`
                : ''}
              ：修复 {metricsTrend.summary.last_duration_repair.repaired} / 跳过{' '}
              {metricsTrend.summary.last_duration_repair.skipped} / 失败{' '}
              {metricsTrend.summary.last_duration_repair.failed}
            </Text>
          )}
          <Text type="secondary" style={{ fontSize: 12 }}>
            趋势基于顶部所选工作流与分支近 {trendDays} 天构建；异常标记来自后端中位数与 MAD 基线
            {branch ? `（当前分支：${branch}）` : ''}
          </Text>
        </Space>
      </Card>
      {metricsTrend?.summary && (
        <Card bordered={false} size="small" style={{ marginBottom: 16 }}>
          <Row gutter={16}>
            <Col xs={12} md={6}>
              <Statistic
                title="构建成功率"
                value={
                  metricsTrend.summary.success_rate == null
                    ? '—'
                    : Number((metricsTrend.summary.success_rate * 100).toFixed(1))
                }
                suffix={metricsTrend.summary.success_rate == null ? undefined : '%'}
                valueStyle={{ color: '#389e0d' }}
              />
            </Col>
            <Col xs={12} md={6}>
              <Statistic
                title="平均构建时长"
                value={formatSeconds(metricsTrend.summary.avg_duration_seconds)}
              />
            </Col>
            <Col xs={12} md={6}>
              <Statistic
                title="最近镜像体积"
                value={formatBytes(metricsTrend.summary.latest_image_size)}
              />
            </Col>
            <Col xs={12} md={6}>
              <Statistic
                title="预检风险（阻断/告警）"
                value={`${metricsTrend.summary.preflight_block} / ${metricsTrend.summary.preflight_warn}`}
                valueStyle={{
                  color: metricsTrend.summary.preflight_block > 0
                    ? '#cf1322'
                    : metricsTrend.summary.preflight_warn > 0
                      ? '#d46b08'
                      : '#389e0d',
                }}
              />
            </Col>
          </Row>
        </Card>
      )}
      {wowSummary && (
        <Card bordered={false} size="small" style={{ marginBottom: 16 }}>
          <Space wrap size={24}>
            <Text strong>环比上期（近 {trendDays} 天）</Text>
            <Text>
              成功率{' '}
              {wowSummary.successDelta == null
                ? '—'
                : `${wowSummary.successDelta >= 0 ? '+' : ''}${wowSummary.successDelta.toFixed(1)} 个百分点`}
            </Text>
            <Text>
              平均构建时长{' '}
              {wowSummary.durationDelta == null
                ? '—'
                : `${wowSummary.durationDelta >= 0 ? '+' : ''}${Math.round(wowSummary.durationDelta / 60)} 分钟`}
            </Text>
            <Text>
              预检阻断 {wowSummary.blockDelta >= 0 ? '+' : ''}{wowSummary.blockDelta}
            </Text>
            <Text>
              预检告警 {wowSummary.warnDelta >= 0 ? '+' : ''}{wowSummary.warnDelta}
            </Text>
          </Space>
        </Card>
      )}
      {sharedBranches.length > 1 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><BranchesOutlined /> 分支对比</span>}
          extra={
            <Space>
              <Select
                size="small"
                allowClear
                value={compareBranch}
                onChange={setCompareBranch}
                placeholder="选择对比分支"
                style={{ width: 180 }}
                options={sharedBranches
                  .filter((item) => item.name !== branch)
                  .map((item) => ({ value: item.name, label: item.name }))}
              />
              <Select
                size="small"
                value={compareMetric}
                onChange={setCompareMetric}
                style={{ width: 130 }}
                options={[
                  { value: 'image_size', label: '镜像体积' },
                  { value: 'duration', label: '构建时长' },
                  { value: 'dependency_size', label: '依赖体积' },
                ]}
              />
              <Select
                size="small"
                value={compareDays}
                onChange={setCompareDays}
                style={{ width: 100 }}
                options={[
                  { value: 7, label: '近 7 天' },
                  { value: 30, label: '近 30 天' },
                  { value: 90, label: '近 90 天' },
                ]}
              />
            </Space>
          }
        >
          {!compareBranch ? (
            <Text type="secondary">选择另一个分支后，按天对比同一指标变化。</Text>
          ) : branchCompareData.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无对比数据" />
          ) : (
            <div style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={branchCompareData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="date" fontSize={12} />
                  <YAxis
                    fontSize={12}
                    unit={{
                      image_size: 'GB',
                      duration: 'min',
                      dependency_size: 'MB',
                    }[compareMetric]}
                  />
                  <RechartsTooltip />
                  <Line
                    type="monotone"
                    dataKey="current"
                    name={branch || '当前分支'}
                    stroke="#5B50F5"
                    connectNulls
                  />
                  <Line
                    type="monotone"
                    dataKey="compare"
                    name={compareBranch}
                    stroke="#FA8C16"
                    connectNulls
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      )}
      {metricsTrend && (metricsTrend.image_size.length > 0 || metricsTrend.dependency_size.length > 0) && (
        <div>
          {metricsTrend.image_size.some((p) => p.value != null) && (
            <Card
              bordered={false}
              size="small"
              style={{ marginBottom: 16 }}
              title={<span><ThunderboltOutlined /> 镜像体积趋势{branch ? `（${branch}）` : ''}</span>}
            >
              <div style={{ height: 260 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={metricsTrend.image_size.map((p) => ({
                    label: p.date,
                    runId: p.run_id,
                    gb: p.value == null ? null : Math.round((p.value / 1024 / 1024 / 1024) * 100) / 100,
                    anomaly: p.anomaly,
                  }))}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="label" fontSize={12} />
                    <YAxis unit="GB" fontSize={12} />
                    <RechartsTooltip />
                    <Line
                      type="monotone"
                      dataKey="gb"
                      name="镜像体积(GB)"
                      stroke="#722ED1"
                      dot={(props: { cx?: number; cy?: number; payload?: { runId?: number; anomaly?: boolean } }) => (
                        <circle
                          cx={props.cx}
                          cy={props.cy}
                          r={props.payload?.anomaly ? 4 : 2}
                          fill={props.payload?.anomaly ? '#FF4D4F' : '#722ED1'}
                          stroke="#fff"
                          style={{ cursor: 'pointer' }}
                          onClick={() => { if (props.payload?.runId) handleTrendDrill(props.payload.runId) }}
                        />
                      )}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          )}
          {metricsTrend.dependency_size.some((p) => p.value != null) && (
            <Card
              bordered={false}
              size="small"
              style={{ marginBottom: 16 }}
              title={<span><FolderOpenOutlined /> 依赖体积趋势{branch ? `（${branch}）` : ''}</span>}
            >
              <div style={{ height: 260 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={metricsTrend.dependency_size.map((p) => ({
                    label: p.date,
                    runId: p.run_id,
                    mb: p.value == null ? null : Math.round((p.value / 1024 / 1024) * 10) / 10,
                    anomaly: p.anomaly,
                  }))}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="label" fontSize={12} />
                    <YAxis unit="MB" fontSize={12} />
                    <RechartsTooltip />
                    <Line
                      type="monotone"
                      dataKey="mb"
                      name="依赖总体积(MB)"
                      stroke="#FA8C16"
                      dot={(props: { cx?: number; cy?: number; payload?: { runId?: number; anomaly?: boolean } }) => (
                        <circle
                          cx={props.cx}
                          cy={props.cy}
                          r={props.payload?.anomaly ? 4 : 2}
                          fill={props.payload?.anomaly ? '#FF4D4F' : '#FA8C16'}
                          stroke="#fff"
                          style={{ cursor: 'pointer' }}
                          onClick={() => { if (props.payload?.runId) handleTrendDrill(props.payload.runId) }}
                        />
                      )}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          )}
        </div>
      )}
      <Card
        bordered={false}
        size="small"
        style={{ marginBottom: 16 }}
        title={<span><ThunderboltOutlined /> 构建时长趋势{branch ? `（${branch}）` : ''}</span>}
        extra={
          <Text type="secondary" style={{ fontSize: 12 }}>
            {durationTrend.median == null
              ? '暂无可计算时长的构建'
              : `中位数 ${durationTrend.median} 分钟 · 异常阈值 ${durationTrend.threshold} 分钟（1.5×）`}
          </Text>
        }
      >
        {durationTrend.points.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请先选择工作流" />
        ) : (
          <div style={{ height: 280 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={durationTrend.points}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="label" fontSize={12} />
                <YAxis unit="min" fontSize={12} />
                <RechartsTooltip />
                <Line
                  type="monotone"
                  dataKey="minutes"
                  name="构建时长(分钟)"
                  stroke="#5B50F5"
                  dot={(props: { cx?: number; cy?: number; payload?: { anomaly?: boolean; runId?: number } }) =>
                    props.payload?.anomaly ? (
                      <circle
                        cx={props.cx}
                        cy={props.cy}
                        r={4}
                        fill="#FF4D4F"
                        stroke="#fff"
                        style={{ cursor: 'pointer' }}
                        onClick={() => { if (props.payload?.runId) handleTrendDrill(props.payload.runId) }}
                      />
                    ) : (
                      <circle
                        cx={props.cx}
                        cy={props.cy}
                        r={2}
                        fill="#5B50F5"
                        style={{ cursor: 'pointer' }}
                        onClick={() => { if (props.payload?.runId) handleTrendDrill(props.payload.runId) }}
                      />
                    )
                  }
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>
      {metricsTrend?.duration?.some((point) => point.wait != null || point.exec != null) && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SwapOutlined /> 排队与执行耗时趋势{branch ? `（${branch}）` : ''}</span>}
        >
          <div style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={metricsTrend.duration.map((point) => ({
                  label: point.date,
                  wait: point.wait == null ? 0 : Math.round((point.wait / 60) * 10) / 10,
                  exec: point.exec == null ? 0 : Math.round((point.exec / 60) * 10) / 10,
                }))}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="label" fontSize={12} />
                <YAxis unit="min" fontSize={12} />
                <RechartsTooltip />
                <Bar dataKey="wait" stackId="duration" name="排队等待(分钟)" fill="#FAAD14" />
                <Bar dataKey="exec" stackId="duration" name="实际执行(分钟)" fill="#1890FF" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {metricsTrend?.build_status && metricsTrend.build_status.length > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SwapOutlined /> 构建结果趋势{branch ? `（${branch}）` : ''}</span>}
        >
          <div style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={metricsTrend.build_status}
                onClick={(state) => {
                  const active = (state as {
                    activePayload?: Array<{ payload?: { run_ids?: number[] } }>
                  }).activePayload
                  const runId = active?.[0]?.payload?.run_ids?.[0]
                  if (runId) handleTrendDrill(runId)
                }}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="date" fontSize={12} />
                <YAxis fontSize={12} allowDecimals={false} />
                <RechartsTooltip />
                <Bar dataKey="success" stackId="status" name="成功" fill="#52C41A" />
                <Bar dataKey="failure" stackId="status" name="失败" fill="#FF4D4F" />
                <Bar dataKey="other" stackId="status" name="其他" fill="#BFBFBF" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {metricsTrend && (metricsTrend.preflight_trend?.length || 0) > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SafetyOutlined /> 预检风险趋势{branch ? `（${branch}）` : ''}</span>}
          extra={
            <Space>
              <Select
                size="small"
                value={riskDimensionType}
                onChange={(value) => {
                  setRiskDimensionType(value)
                  setRiskDimensionName('')
                }}
                style={{ width: 110 }}
                options={[
                  { value: 'all', label: '全部风险' },
                  { value: 'rule', label: '按规则' },
                  { value: 'component', label: '按组件' },
                ]}
              />
              {riskDimensionType !== 'all' && (
                <Select
                  size="small"
                  showSearch
                  value={riskDimensionName || undefined}
                  onChange={setRiskDimensionName}
                  placeholder={riskDimensionType === 'rule' ? '选择规则' : '选择组件'}
                  style={{ width: 180 }}
                  options={riskDimensionOptions.map((item) => ({
                    value: item.name,
                    label: item.name,
                  }))}
                />
              )}
            </Space>
          }
        >
          <div style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={riskChartData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="date" fontSize={12} />
                <YAxis fontSize={12} allowDecimals={false} />
                <RechartsTooltip />
                <Bar dataKey="block_findings" stackId="risk" name="阻断 finding" fill="#FF4D4F" />
                <Bar dataKey="warn_findings" stackId="risk" name="告警 finding" fill="#FA8C16" />
                <Bar dataKey="info_findings" stackId="risk" name="提示 finding" fill="#1677FF" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {preflightStatusData.length > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SafetyOutlined /> 预检结论分布</span>}
        >
          <div style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={preflightStatusData}
                  dataKey="value"
                  nameKey="name"
                  outerRadius={90}
                  label={({ name, percent }) => `${name} ${Math.round((percent ?? 0) * 100)}%`}
                >
                  {preflightStatusData.map((item) => (
                    <Cell key={item.name} fill={item.color} />
                  ))}
                </Pie>
                <RechartsTooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {metricsTrend
        && ((metricsTrend.risk_top_rules?.length || 0) > 0
          || (metricsTrend.risk_top_components?.length || 0) > 0) && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SafetyOutlined /> 预检风险 Top</span>}
        >
          <Row gutter={16}>
            <Col xs={24} md={12}>
              <Text strong style={{ fontSize: 13 }}>按规则类型</Text>
              <Table
                size="small"
                pagination={false}
                rowKey="name"
                style={{ marginTop: 8 }}
                dataSource={metricsTrend.risk_top_rules || []}
                columns={[
                  { title: '规则', dataIndex: 'name', ellipsis: true },
                  {
                    title: '阻断',
                    dataIndex: 'block',
                    width: 64,
                    render: (value: number) => value ? <Tag color="red">{value}</Tag> : '—',
                  },
                  {
                    title: '告警',
                    dataIndex: 'warn',
                    width: 64,
                    render: (value: number) => value ? <Tag color="orange">{value}</Tag> : '—',
                  },
                  { title: '合计', dataIndex: 'total', width: 64 },
                ]}
              />
            </Col>
            <Col xs={24} md={12}>
              <Text strong style={{ fontSize: 13 }}>按组件</Text>
              <Table
                size="small"
                pagination={false}
                rowKey="name"
                style={{ marginTop: 8 }}
                dataSource={metricsTrend.risk_top_components || []}
                columns={[
                  {
                    title: '组件',
                    dataIndex: 'name',
                    ellipsis: true,
                    render: (name: string) => (
                      <Button
                        size="small"
                        type="link"
                        style={{ paddingInline: 0 }}
                        onClick={() => {
                          setHistoryComponent(name)
                          setHistoryDrawerOpen(true)
                        }}
                      >
                        {name}
                      </Button>
                    ),
                  },
                  {
                    title: '阻断',
                    dataIndex: 'block',
                    width: 64,
                    render: (value: number) => value ? <Tag color="red">{value}</Tag> : '—',
                  },
                  {
                    title: '告警',
                    dataIndex: 'warn',
                    width: 64,
                    render: (value: number) => value ? <Tag color="orange">{value}</Tag> : '—',
                  },
                  { title: '合计', dataIndex: 'total', width: 64 },
                ]}
              />
            </Col>
          </Row>
        </Card>
      )}
      {metricsTrend?.attribution_summary && metricsTrend.attribution_summary.total > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SearchOutlined /> 失败归因摘要</span>}
        >
          <Row gutter={16}>
            <Col xs={24} md={10}>
              <Space wrap size={[16, 16]}>
                {metricsTrend.attribution_summary.by_verdict.map((item) => (
                  <div
                    key={item.verdict}
                    style={{
                      cursor: item.sample_run_id ? 'pointer' : 'default',
                      padding: 4,
                    }}
                    onClick={() => handleAttributionDrill(item.sample_run_id)}
                  >
                    <Statistic
                      title={{
                        confirmed: '已确认',
                        likely: '很可能',
                        candidate: '候选',
                        insufficient: '证据不足',
                      }[item.verdict] || item.verdict}
                      value={item.count}
                    />
                  </div>
                ))}
              </Space>
            </Col>
            <Col xs={24} md={14}>
              <Table
                size="small"
                pagination={false}
                rowKey="component"
                dataSource={metricsTrend.attribution_summary.top_components}
                columns={[
                  {
                    title: '组件',
                    dataIndex: 'component',
                    ellipsis: true,
                    render: (component: string, record: { sample_run_id?: number }) => (
                      <Button
                        size="small"
                        type="link"
                        style={{ paddingInline: 0 }}
                        onClick={() => handleAttributionDrill(record.sample_run_id)}
                      >
                        {component}
                      </Button>
                    ),
                  },
                  { title: '归因次数', dataIndex: 'count', width: 90 },
                  {
                    title: '最高置信度',
                    dataIndex: 'max_confidence',
                    width: 110,
                    render: (value: number) => `${Math.round((value ?? 0) * 100)}%`,
                  },
                ]}
              />
            </Col>
          </Row>
        </Card>
      )}
      {metricsTrend?.attribution_trend && metricsTrend.attribution_trend.length > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SearchOutlined /> 失败归因趋势</span>}
        >
          <div style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={metricsTrend.attribution_trend}
                onClick={(state) => {
                  const active = (state as {
                    activePayload?: Array<{ payload?: { sample_run_id?: number } }>
                  }).activePayload
                  const runId = active?.[0]?.payload?.sample_run_id
                  if (runId) handleAttributionDrill(runId)
                }}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="date" fontSize={12} />
                <YAxis fontSize={12} allowDecimals={false} />
                <RechartsTooltip />
                <Bar dataKey="confirmed" stackId="attr" name="已确认" fill="#52C41A" />
                <Bar dataKey="likely" stackId="attr" name="很可能" fill="#FA8C16" />
                <Bar dataKey="candidate" stackId="attr" name="候选" fill="#1677FF" />
                <Bar dataKey="insufficient" stackId="attr" name="证据不足" fill="#BFBFBF" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {metricsTrend?.component_change_top && metricsTrend.component_change_top.length > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SwapOutlined /> 组件版本变更 Top</span>}
        >
          <div style={{ height: Math.max(220, metricsTrend.component_change_top.length * 32) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                layout="vertical"
                data={metricsTrend.component_change_top.map((item) => ({
                  component: item.component,
                  label: `${item.component}${item.latest_version ? ` ${item.latest_version}` : ''}`,
                  changes: item.changes,
                }))}
                onClick={(state) => {
                  const active = (state as {
                    activePayload?: Array<{ payload?: { component?: string } }>
                  }).activePayload
                  const component = active?.[0]?.payload?.component
                  if (component) {
                    setHistoryComponent(component)
                    setHistoryDrawerOpen(true)
                  }
                }}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" fontSize={12} allowDecimals={false} />
                <YAxis type="category" dataKey="label" width={220} fontSize={12} />
                <RechartsTooltip />
                <Bar dataKey="changes" name="版本变更次数" fill="#722ED1" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {metricsTrend?.event_breakdown && metricsTrend.event_breakdown.length > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><SwapOutlined /> 事件类型对比</span>}
        >
          <Row gutter={16}>
            <Col xs={24} md={12}>
              <div style={{ height: 260 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={metricsTrend.event_breakdown.map((item) => ({
                      event: item.event,
                      minutes: item.avg_duration_seconds == null
                        ? 0
                        : Math.round((item.avg_duration_seconds / 60) * 10) / 10,
                    }))}
                    onClick={(state) => {
                      const active = (state as {
                        activePayload?: Array<{ payload?: { event?: string } }>
                      }).activePayload
                      const event = active?.[0]?.payload?.event
                      if (event) setTrendEvent(event)
                    }}
                  >
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="event" fontSize={12} />
                    <YAxis unit="min" fontSize={12} />
                    <RechartsTooltip />
                    <Bar dataKey="minutes" name="平均构建时长(分钟)" fill="#5B50F5" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Col>
            <Col xs={24} md={12}>
              <Table
                size="small"
                pagination={false}
                rowKey="event"
                dataSource={metricsTrend.event_breakdown}
                columns={[
                  {
                    title: '事件',
                    dataIndex: 'event',
                    render: (event: string) => (
                      <Button
                        size="small"
                        type="link"
                        style={{ paddingInline: 0 }}
                        onClick={() => setTrendEvent(event)}
                      >
                        {event}
                      </Button>
                    ),
                  },
                  { title: '构建数', dataIndex: 'total', width: 70 },
                  {
                    title: '成功率',
                    dataIndex: 'success_rate',
                    width: 80,
                    render: (value: number | null) => (
                      value == null ? '—' : `${(value * 100).toFixed(1)}%`
                    ),
                  },
                  {
                    title: '平均镜像',
                    dataIndex: 'avg_image_size',
                    width: 100,
                    render: (value: number | null) => formatBytes(value),
                  },
                ]}
              />
            </Col>
          </Row>
        </Card>
      )}
      {metricsTrend?.component_size_change_top
        && metricsTrend.component_size_change_top.length > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><FolderOpenOutlined /> 依赖体积变化 Top</span>}
        >
          <div style={{ height: Math.max(220, metricsTrend.component_size_change_top.length * 32) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                layout="vertical"
                data={metricsTrend.component_size_change_top.map((item) => ({
                  component: item.component,
                  label: `${item.component}${item.latest_version ? ` ${item.latest_version}` : ''}`,
                  changes: item.changes,
                }))}
                onClick={(state) => {
                  const active = (state as {
                    activePayload?: Array<{ payload?: { component?: string } }>
                  }).activePayload
                  const component = active?.[0]?.payload?.component
                  if (component) {
                    setHistoryComponent(component)
                    setHistoryDrawerOpen(true)
                  }
                }}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" fontSize={12} allowDecimals={false} />
                <YAxis type="category" dataKey="label" width={220} fontSize={12} />
                <RechartsTooltip />
                <Bar dataKey="changes" name="体积变化次数" fill="#13C2C2" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      <Card
        bordered={false}
        size="small"
        title={<span><FolderOpenOutlined /> 三方件数量趋势{branch ? `（${branch}）` : ''}</span>}
      >
        {durationTrend.points.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
        ) : (
          <div style={{ height: 240 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={durationTrend.points}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="label" fontSize={12} />
                <YAxis fontSize={12} allowDecimals={false} />
                <RechartsTooltip />
                <Bar dataKey="components" name="组件数" fill="#52C41A" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>
      {metricsTrend && (metricsTrend.top_dependencies?.length || 0) > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><FolderOpenOutlined /> 最近一次构建的 Top 依赖体积</span>}
        >
          <div style={{ height: Math.max(220, (metricsTrend.top_dependencies?.length || 0) * 32) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                layout="vertical"
                data={(metricsTrend.top_dependencies || []).map((item) => ({
                  label: `${item.name}${item.version ? ` ${item.version}` : ''}`,
                  mb: item.size_bytes == null ? 0 : Math.round((item.size_bytes / 1024 / 1024) * 10) / 10,
                }))}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" unit="MB" fontSize={12} />
                <YAxis type="category" dataKey="label" width={220} fontSize={12} />
                <RechartsTooltip />
                <Bar dataKey="mb" name="依赖体积(MB)" fill="#FA8C16" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {metricsTrend && (metricsTrend.top_downloads?.length || 0) > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><DownloadOutlined /> 最近一次构建的 Top 依赖下载量</span>}
        >
          <div style={{ height: Math.max(220, (metricsTrend.top_downloads?.length || 0) * 32) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                layout="vertical"
                data={(metricsTrend.top_downloads || []).map((item) => ({
                  label: `${item.name}${item.version ? ` ${item.version}` : ''}`,
                  downloads: item.download_count ?? 0,
                }))}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis
                  type="number"
                  fontSize={12}
                  tickFormatter={(value) => formatCount(Number(value))}
                />
                <YAxis type="category" dataKey="label" width={220} fontSize={12} />
                <RechartsTooltip formatter={(value) => [formatCount(Number(value)), '下载量']} />
                <Bar dataKey="downloads" name="下载量" fill="#1677FF" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {metricsTrend?.combined_risk_runs && metricsTrend.combined_risk_runs.length > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><ExclamationCircleOutlined /> 指标异常且预检阻断的构建</span>}
        >
          <Table
            size="small"
            pagination={false}
            rowKey="run_id"
            dataSource={metricsTrend.combined_risk_runs}
            columns={[
              { title: '时间', dataIndex: 'date', width: 130 },
              {
                title: '指标异常',
                dataIndex: 'anomaly_metrics',
                render: (metrics: string[]) => (
                  <Space size={4} wrap>
                    {metrics.map((metric) => (
                      <Tag key={metric} color="red">
                        {{
                          image_size: '镜像体积',
                          duration: '构建时长',
                          dependency_size: '依赖总体积',
                        }[metric] || metric}
                      </Tag>
                    ))}
                  </Space>
                ),
              },
              {
                title: '预检',
                dataIndex: 'preflight_status',
                width: 80,
                render: (status: string) => <Tag color="red">{status}</Tag>,
              },
              {
                title: '操作',
                width: 120,
                render: (_: unknown, record: { run_id: number }) => (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => handleTrendDrill(record.run_id)}
                  >
                    查看该次体检
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}
      {metricsTrend && metricsTrend.anomalies.length > 0 && (
        <Card
          bordered={false}
          size="small"
          style={{ marginBottom: 16 }}
          title={<span><ExclamationCircleOutlined /> 最近异常</span>}
        >
          <Table
            size="small"
            pagination={false}
            rowKey={(record) => `${record.run_id}-${record.metric}`}
            dataSource={metricsTrend.anomalies}
            columns={[
              { title: '时间', dataIndex: 'date', width: 130 },
              {
                title: '指标',
                dataIndex: 'metric',
                width: 130,
                render: (value: string) => ({
                  image_size: '镜像体积',
                  duration: '构建时长',
                  dependency_size: '依赖总体积',
                }[value] || value),
              },
              {
                title: '实际值',
                dataIndex: 'actual',
                render: (value: number | null, record) => {
                  if (value == null) return '—'
                  if (record.metric === 'duration') return formatSeconds(value)
                  return formatBytes(value)
                },
              },
              {
                title: '阈值',
                dataIndex: 'threshold',
                render: (value: number | null | undefined, record) => {
                  if (value == null) return '—'
                  if (record.metric === 'duration') return formatSeconds(value)
                  return formatBytes(value)
                },
              },
              {
                title: '基线样本',
                dataIndex: 'samples',
                width: 100,
                render: (value?: number | null) => value ?? '—',
              },
              {
                title: '操作',
                width: 120,
                render: (_: unknown, record) => (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => handleTrendDrill(record.run_id)}
                  >
                    查看该次体检
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}
    </div>
  )

  const tabItems: TabsProps['items'] = [
    {
      key: 'branch',
      label: <span><BranchesOutlined /> 分支提前预检</span>,
      children: (
        <BranchPreflightTab
          workflowId={wfId}
          branch={branch}
          branches={sharedBranches}
          branchSource={sharedBranchSource}
        />
      ),
    },
    {
      key: 'inspection',
      label: <span><SwapOutlined /> 发布件体检</span>,
      children: inspectionTab,
    },
    {
      key: 'trend',
      label: <span><ThunderboltOutlined /> 健康趋势</span>,
      children: healthTrendTab,
    },
    {
      key: 'governance',
      label: (
        <span>
          <CheckCircleOutlined /> 基线治理
          {baselines.length > 0 && <Tag color="green" style={{ marginLeft: 8 }}>{baselines.length}</Tag>}
        </span>
      ),
      children: governanceTab,
    },
    {
      key: 'dependency-governance',
      label: <span><FolderOpenOutlined /> 依赖治理</span>,
      children: (
        <DependencyGovernanceTab
          workflowId={wfId}
          branch={branch}
          onOpenGovernance={() => setActiveTab('governance')}
        />
      ),
    },
  ]

  return (
    <div className="third-party-tab">
      <Card bordered={false} size="small" style={{ marginBottom: 12 }}>
        <Row gutter={[16, 12]} align="middle">
          <Col>
            <Text strong>工作流</Text>
            <Select
              value={wfId}
              onChange={(v) => { setWfId(v); setSelectedRunId(undefined) }}
              style={{ width: 320, marginLeft: 8 }}
              placeholder="选择工作流"
              showSearch
              popupMatchSelectWidth={false}
              filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
              options={wfOptions.map((w) => ({
                label: `${w.workflow_name} · ${w.workflow_path}`,
                value: w.id,
                name: w.workflow_name,
                path: w.workflow_path,
              }))}
              optionRender={(option) => {
                const data = option.data as { name?: string; path?: string }
                return (
                  <div>
                    <div>{data.name || option.label}</div>
                    <div style={{ fontSize: 12, color: '#8c8c8c' }}>{data.path}</div>
                  </div>
                )
              }}
            />
          </Col>
          <Col>
            <Text strong>分支</Text>
            <Select
              value={branch}
              onChange={(v) => { setBranch(v); setSelectedRunId(undefined) }}
              style={{ width: 220, marginLeft: 8 }}
              placeholder="选择分支"
              showSearch
              loading={runsLoading}
              disabled={!wfId}
              options={sharedBranches.map((item) => ({ label: item.name, value: item.name }))}
            />
          </Col>
          <Col>
            <Text type="secondary" style={{ fontSize: 12 }}>
              四个 Tab 共用该上下文；分支列表来源：{sharedBranchSource || '—'}
            </Text>
          </Col>
        </Row>
      </Card>
      <Tabs
        items={tabItems}
        size="large"
        activeKey={activeTab}
        onChange={setActiveTab}
      />

      {/* 构建执行选择 Modal */}
      <RunPickerModal
        open={runPickerOpen}
        runs={runs}
        loading={runsLoading}
        selectedRunId={selectedRunId}
        emptyText={wfId && branch ? '该分支暂无可选构建执行' : '请先选择工作流与分支'}
        onClose={() => setRunPickerOpen(false)}
        onSelect={(record) => { setSelectedRunId(record.id); setBranch(record.branch || undefined); setRunPickerOpen(false) }}
        onRefresh={() => { if (wfId) loadRuns(wfId, branch) }}
      />

      {/* 版本历史 Modal */}
      <VersionHistoryDrawer
        open={historyDrawerOpen}
        onClose={() => setHistoryDrawerOpen(false)}
        componentName={historyComponent}
        branch={snapshot?.branch}
        workflowId={wfId}
        onSelectRun={(runId) => setSelectedRunId(runId)}
      />

      {/* 基线 Modal */}
      <BaselineModal
        open={baselineModalOpen}
        onClose={() => { setBaselineModalOpen(false); setEditingBaseline(null) }}
        editingBaseline={editingBaseline}
        refreshBaselines={loadBaselines}
      />

      <BaselineImportModal
        open={baselineImportOpen}
        onClose={() => setBaselineImportOpen(false)}
        onSuccess={loadBaselines}
      />
    </div>
  )
}
