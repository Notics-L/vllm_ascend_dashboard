import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd'
import {
  DownloadOutlined,
  ReloadOutlined,
  SafetyOutlined,
} from '@ant-design/icons'
import {
  approveBaselineApproval,
  archiveDependencyGovernance,
  backfillPythonConstraints,
  createBaselineApproval,
  createBaselineSubscription,
  createOrUpdateBaseline,
  deleteBaselineSubscription,
  exportDependencyGovernance,
  getBaselineSubscriptions,
  getDependencyGovernance,
  rejectBaselineApproval,
  rollbackBaselineHistory,
  type BaselineSubscription,
  type DependencyGovernanceResult,
  type DependencyGovernanceRow,
} from '../../services/releaseManagement'
import { formatTimezone } from '../../utils/timezone'
import {
  FindingComponentCell,
  FindingEvidenceView,
} from './PreflightFindingDetail'

const { Text } = Typography

interface DependencyGovernanceTabProps {
  workflowId?: number
  branch?: string
  onOpenGovernance?: () => void
}

const statusColor: Record<string, string> = {
  符合基线: 'green',
  超出基线: 'red',
  未建基线: 'default',
  基线停用: 'default',
  声明待解析: 'blue',
  基线无当前版本: 'orange',
}

const downloadCsv = (filename: string, rows: Array<Array<unknown>>) => {
  const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`
  const csv = rows.map((row) => row.map(escape).join(',')).join('\n')
  const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export default function DependencyGovernanceTab({
  workflowId,
  branch,
  onOpenGovernance,
}: DependencyGovernanceTabProps) {
  const [loading, setLoading] = useState(false)
  const [backfilling, setBackfilling] = useState(false)
  const [data, setData] = useState<DependencyGovernanceResult | null>(null)
  const [statusFilter, setStatusFilter] = useState<string | undefined>()
  const [baselineModalOpen, setBaselineModalOpen] = useState(false)
  const [editingComponent, setEditingComponent] = useState<string | null>(null)
  const [savingBaseline, setSavingBaseline] = useState(false)
  const [savingApproval, setSavingApproval] = useState(false)
  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'pdf' | null>(null)
  const [archiving, setArchiving] = useState(false)
  const [subscriptions, setSubscriptions] = useState<BaselineSubscription[]>([])
  const [subComponent, setSubComponent] = useState('')
  const [subWorkflowId, setSubWorkflowId] = useState<number | undefined>(workflowId)
  const [subEmails, setSubEmails] = useState('')
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({})
  const [baselineForm] = Form.useForm()

  const load = useCallback(async () => {
    if (!workflowId) {
      setData(null)
      return
    }
    setLoading(true)
    try {
      setData(await getDependencyGovernance(workflowId, branch, 90))
    } catch {
      setData(null)
      message.error('加载依赖治理数据失败')
    } finally {
      setLoading(false)
    }
  }, [workflowId, branch])

  useEffect(() => {
    void load()
  }, [load])

  const loadSubscriptions = useCallback(async () => {
    try {
      setSubscriptions(await getBaselineSubscriptions())
    } catch {
      setSubscriptions([])
    }
  }, [])

  useEffect(() => {
    setSubWorkflowId(workflowId)
    void loadSubscriptions()
  }, [workflowId, loadSubscriptions])

  const filteredMatrix = useMemo(() => {
    const rows = data?.matrix || []
    return statusFilter ? rows.filter((row) => row.status === statusFilter) : rows
  }, [data, statusFilter])

  const statusOptions = useMemo(
    () => Array.from(new Set((data?.matrix || []).map((row) => row.status))).map((status) => ({
      value: status,
      label: status,
    })),
    [data],
  )

  const handleExportUpgrade = () => {
    if (!data) return
    const rows: unknown[][] = [
      ['组件', '当前版本', '基线最低版本', '基线最高版本', '允许版本', '原因', '建议'],
      ...data.upgrade_candidates.map((item) => [
        item.component_name,
        item.current_versions.join('; '),
        item.min_version || '',
        item.max_version || '',
        item.approved_versions.join('; '),
        item.reason,
        item.suggested_action,
      ]),
    ]
    downloadCsv(
      `dependency_upgrade_candidates_${branch || 'all'}_${new Date().toISOString().slice(0, 10)}.csv`,
      rows,
    )
  }

  const handleExportMatrix = () => {
    if (!data) return
    const rows: unknown[][] = [
      ['组件', '状态', '解析版本', '声明约束', '基线最低', '基线最高', '允许版本', '说明'],
      ...data.matrix.map((row) => [
        row.component_name,
        row.status,
        row.resolved_versions.join('; '),
        row.declared_constraints
          .map((item) => `${item.version_constraint || item.public_version || item.raw_version || ''} (${(item.source_files || []).join('; ')})`)
          .join(' | '),
        row.min_version || '',
        row.max_version || '',
        row.approved_versions.join('; '),
        row.reasons.join('；') || row.notes || '',
      ]),
    ]
    downloadCsv(
      `dependency_governance_matrix_${branch || 'all'}_${new Date().toISOString().slice(0, 10)}.csv`,
      rows,
    )
  }

  const handleExportReport = () => {
    if (!data) return
    const sections: unknown[][] = [
      ['## 治理摘要'],
      ['工作流', data.workflow_id],
      ['分支', data.branch || '全部'],
      ['组件矩阵数', data.matrix.length],
      ['升级候选数', data.upgrade_candidates.length],
      ['生效豁免数', data.exemptions.filter((item) => item.active).length],
      ['最近预检状态', data.latest_preflight?.status || '—'],
      [],
      ['## 版本矩阵'],
      ['组件', '状态', '解析版本', '声明约束', '基线最低', '基线最高', '允许版本', '关联 finding', '说明'],
      ...data.matrix.map((row) => [
        row.component_name,
        row.status,
        row.resolved_versions.join('; '),
        row.declared_constraints
          .map((item) => `${item.version_constraint || item.public_version || item.raw_version || ''} (${(item.source_files || []).join('; ')})`)
          .join(' | '),
        row.min_version || '',
        row.max_version || '',
        row.approved_versions.join('; '),
        (row.related_findings || [])
          .map((item) => `${item.rule_name || ''}: ${item.message || ''}`)
          .join(' | '),
        row.reasons.join('；') || row.notes || '',
      ]),
      [],
      ['## 升级候选'],
      ['组件', '当前版本', '基线范围', '原因', '建议', '关联 finding'],
      ...data.upgrade_candidates.map((item) => [
        item.component_name,
        item.current_versions.join('; '),
        `${item.min_version || '—'} ~ ${item.max_version || '—'}`,
        item.reason,
        item.suggested_action,
        (item.related_findings || [])
          .map((finding) => `${finding.rule_name || ''}: ${finding.message || ''}`)
          .join(' | '),
      ]),
      [],
      ['## Python 版本校验 finding'],
      ['规则', '级别', '消息'],
      ...(data.python_version_findings || []).map((finding) => [
        finding.rule_name || '',
        finding.severity || '',
        finding.message || '',
      ]),
      [],
      ['## 门禁例外清单'],
      ['状态', '范围', '作用域值', '规则', '原因', '审批人', '到期'],
      ...data.exemptions.map((item) => [
        item.active ? '生效中' : '已过期',
        item.scope_type,
        item.scope_value,
        item.rule || '整条',
        item.reason,
        item.approved_by,
        item.expires_at || '',
      ]),
    ]
    downloadCsv(
      `dependency_governance_report_${branch || 'all'}_${new Date().toISOString().slice(0, 10)}.csv`,
      sections,
    )
  }

  const handleBackfill = async () => {
    if (!workflowId) return
    setBackfilling(true)
    try {
      const result = await backfillPythonConstraints({
        workflow_id: workflowId,
        days: 90,
        limit: 100,
      })
      if (result.error) {
        message.warning(result.error)
      } else {
        message.success(
          `Python 约束回填完成：更新 ${result.updated} 条，重算预检 ${result.recomputed} 条，跳过 ${result.skipped} 条，失败 ${result.failed} 条`,
        )
      }
      await load()
    } catch {
      message.error('Python 约束回填失败')
    } finally {
      setBackfilling(false)
    }
  }

  const handleExportFile = async (format: 'xlsx' | 'pdf') => {
    if (!workflowId) return
    setExportingFormat(format)
    try {
      const blob = await exportDependencyGovernance({
        workflow_id: workflowId,
        branch,
        days: 90,
        format,
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `dependency_governance_${branch || 'all'}_${new Date().toISOString().slice(0, 10)}.${format}`
      link.click()
      URL.revokeObjectURL(url)
      message.success(`${format.toUpperCase()} 报告导出成功`)
    } catch {
      message.error(
        format === 'pdf'
          ? 'PDF 导出失败，请确认服务端已安装 PDF 依赖'
          : 'Excel 报告导出失败',
      )
    } finally {
      setExportingFormat(null)
    }
  }

  const handleArchive = async () => {
    if (!workflowId) return
    setArchiving(true)
    try {
      const result = await archiveDependencyGovernance({
        workflow_id: workflowId,
        branch,
        days: 90,
        format: 'xlsx',
      })
      message.success(`治理报告已归档：${result.path}`)
    } catch {
      message.error('治理报告归档失败')
    } finally {
      setArchiving(false)
    }
  }

  const handleRollback = async (historyId: string) => {
    try {
      await rollbackBaselineHistory(historyId)
      message.success('基线已回滚')
      await load()
    } catch {
      message.error('基线回滚失败')
    }
  }

  const handleAddSubscription = async () => {
    const emails = subEmails
      .split(/[,;，；\s]+/)
      .map((item) => item.trim())
      .filter(Boolean)
    if (emails.length === 0) {
      message.warning('请输入至少一个通知邮箱')
      return
    }
    if (!subComponent.trim() && !subWorkflowId) {
      message.warning('请指定组件名称或工作流')
      return
    }
    try {
      await createBaselineSubscription({
        component_name: subComponent.trim() || null,
        workflow_id: subWorkflowId || null,
        emails,
      })
      message.success('订阅已保存')
      setSubComponent('')
      setSubEmails('')
      await loadSubscriptions()
    } catch {
      message.error('保存订阅失败')
    }
  }

  const handleDeleteSubscription = async (id: string) => {
    try {
      await deleteBaselineSubscription(id)
      message.success('订阅已删除')
      await loadSubscriptions()
    } catch {
      message.error('删除订阅失败')
    }
  }

  const openBaselineModal = (row?: DependencyGovernanceRow) => {
    setEditingComponent(row?.component_name || null)
    baselineForm.setFieldsValue({
      component_name: row?.component_name || '',
      component_category: row?.component_category || '',
      approved_versions: (row?.approved_versions || []).join(', '),
      min_version: row?.min_version || '',
      max_version: row?.max_version || '',
      notes: row?.notes || '',
      is_active: row?.baseline_active ?? true,
    })
    setBaselineModalOpen(true)
  }

  const handleSaveBaseline = async () => {
    let values: Record<string, unknown>
    try {
      values = await baselineForm.validateFields()
    } catch {
      return
    }
    setSavingBaseline(true)
    try {
      await createOrUpdateBaseline({
        component_name: String(values.component_name || '').trim(),
        component_category: String(values.component_category || '').trim() || undefined,
        approved_versions: String(values.approved_versions || '')
          .split(/[,;，；\s]+/)
          .map((item) => item.trim())
          .filter(Boolean),
        min_version: String(values.min_version || '').trim() || null,
        max_version: String(values.max_version || '').trim() || null,
        notes: String(values.notes || '').trim() || null,
        is_active: Boolean(values.is_active),
        workflow_id: workflowId,
      })
      message.success('基线保存成功')
      setBaselineModalOpen(false)
      await load()
    } catch {
      message.error('基线保存失败')
    } finally {
      setSavingBaseline(false)
    }
  }

  const handleSubmitApproval = async () => {
    let values: Record<string, unknown>
    try {
      values = await baselineForm.validateFields()
    } catch {
      return
    }
    setSavingApproval(true)
    try {
      await createBaselineApproval({
        component_name: String(values.component_name || '').trim(),
        component_category: String(values.component_category || '').trim() || null,
        approved_versions: String(values.approved_versions || '')
          .split(/[,;，；\s]+/)
          .map((item) => item.trim())
          .filter(Boolean),
        min_version: String(values.min_version || '').trim() || null,
        max_version: String(values.max_version || '').trim() || null,
        notes: String(values.notes || '').trim() || null,
        is_active: Boolean(values.is_active),
        workflow_id: workflowId,
      })
      message.success('基线变更已提交审批')
      setBaselineModalOpen(false)
      await load()
    } catch {
      message.error('提交审批失败')
    } finally {
      setSavingApproval(false)
    }
  }

  const handleApprove = async (requestId: string) => {
    try {
      await approveBaselineApproval(requestId, reviewNotes[requestId])
      message.success('审批通过，基线已生效')
      await load()
    } catch {
      message.error('审批失败')
    }
  }

  const handleReject = async (requestId: string) => {
    try {
      await rejectBaselineApproval(requestId, reviewNotes[requestId])
      message.success('审批已驳回')
      await load()
    } catch {
      message.error('驳回失败')
    }
  }

  if (!workflowId) {
    return (
      <Card bordered={false}>
        <Empty description="请先在顶部选择工作流" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      </Card>
    )
  }

  const activeExemptions = (data?.exemptions || []).filter((item) => item.active).length
  const upgradeCount = data?.upgrade_candidates?.length || 0

  return (
    <div>
      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col xs={12} md={6}>
          <Card size="small" bordered={false}>
            <Statistic title="组件矩阵" value={data?.matrix?.length || 0} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small" bordered={false}>
            <Statistic
              title="升级候选"
              value={upgradeCount}
              valueStyle={{ color: upgradeCount > 0 ? '#cf1322' : '#389e0d' }}
            />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small" bordered={false}>
            <Statistic title="生效豁免" value={activeExemptions} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small" bordered={false}>
            <Statistic
              title="最近声明快照"
              value={data?.latest_declared?.commit_sha?.slice(0, 8) || '—'}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {data?.latest_declared?.generated_at
                ? formatTimezone(data.latest_declared.generated_at)
                : '暂无声明快照'}
            </Text>
          </Card>
        </Col>
      </Row>

      <Card
        bordered={false}
        size="small"
        style={{ marginBottom: 16 }}
        title={<span><SafetyOutlined /> 版本矩阵与声明基线{branch ? `（${branch}）` : ''}</span>}
        extra={
          <Space>
            <Button
              size="small"
              type="primary"
              onClick={() => openBaselineModal()}
            >
              新建基线
            </Button>
            <Button
              size="small"
              loading={backfilling}
              onClick={handleBackfill}
            >
              回填历史 Python 约束
            </Button>
            {onOpenGovernance && (
              <Button size="small" onClick={onOpenGovernance}>
                前往基线治理
              </Button>
            )}
            <Select
              size="small"
              allowClear
              placeholder="全部状态"
              value={statusFilter}
              onChange={setStatusFilter}
              style={{ width: 130 }}
              options={statusOptions}
            />
            <Button size="small" icon={<DownloadOutlined />} onClick={handleExportMatrix}>
              导出矩阵 CSV
            </Button>
            <Button size="small" icon={<DownloadOutlined />} onClick={handleExportReport}>
              导出治理报告
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              loading={exportingFormat === 'xlsx'}
              onClick={() => void handleExportFile('xlsx')}
            >
              导出 Excel
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              loading={exportingFormat === 'pdf'}
              onClick={() => void handleExportFile('pdf')}
            >
              导出 PDF
            </Button>
            <Button
              size="small"
              loading={archiving}
              onClick={() => void handleArchive()}
            >
              归档报告
            </Button>
            <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
              刷新
            </Button>
          </Space>
        }
      >
        <Table<DependencyGovernanceRow>
          size="small"
          rowKey="component_name"
          loading={loading}
          dataSource={filteredMatrix}
          pagination={{ pageSize: 15, showTotal: (total) => `共 ${total} 个组件` }}
          scroll={{ x: 1100 }}
          expandable={{
            rowExpandable: (record) => (record.related_findings?.length || 0) > 0,
            expandedRowRender: (record) => (
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                {(record.related_findings || []).map((finding, index) => (
                  <div
                    key={index}
                    style={{
                      border: '1px solid #f0f0f0',
                      borderRadius: 8,
                      padding: '8px 10px',
                      background: '#fff',
                    }}
                  >
                    <Space wrap size={6}>
                      <Tag color={finding.severity === 'block' ? 'red' : 'orange'}>
                        {finding.severity || finding.status || 'finding'}
                      </Tag>
                      <Text strong>{finding.rule_name || '预检 finding'}</Text>
                      <FindingComponentCell finding={finding} />
                    </Space>
                    <div style={{ marginTop: 4 }}>
                      <Text style={{ fontSize: 13 }}>{finding.message || '—'}</Text>
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <FindingEvidenceView evidence={finding.evidence} />
                    </div>
                  </div>
                ))}
              </Space>
            ),
          }}
          columns={[
            {
              title: '组件',
              dataIndex: 'component_name',
              width: 180,
              render: (name: string, row) => (
                <Space direction="vertical" size={0}>
                  <Text strong>{name}</Text>
                  {row.component_category && (
                    <Text type="secondary" style={{ fontSize: 11 }}>{row.component_category}</Text>
                  )}
                </Space>
              ),
            },
            {
              title: '解析版本',
              dataIndex: 'resolved_versions',
              width: 180,
              render: (versions: string[]) => (
                versions.length
                  ? <Space size={4} wrap>{versions.map((v) => <Tag key={v}>{v}</Tag>)}</Space>
                  : <Text type="secondary">—</Text>
              ),
            },
            {
              title: '声明约束',
              dataIndex: 'declared_constraints',
              width: 240,
              render: (items: DependencyGovernanceRow['declared_constraints']) => (
                items.length ? (
                  <Space direction="vertical" size={2}>
                    {items.map((item, index) => (
                      <Text key={index} style={{ fontSize: 12 }}>
                        {item.version_constraint || item.public_version || item.raw_version || '—'}
                        {item.source_files?.length ? ` · ${item.source_files.join(', ')}` : ''}
                      </Text>
                    ))}
                  </Space>
                ) : <Text type="secondary">—</Text>
              ),
            },
            {
              title: '基线范围',
              width: 170,
              render: (_, row) => (
                <Space direction="vertical" size={2}>
                  <Text style={{ fontSize: 12 }}>
                    {row.min_version || '—'} ~ {row.max_version || '—'}
                  </Text>
                  {row.approved_versions.length > 0 && (
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      允许：{row.approved_versions.join(', ')}
                    </Text>
                  )}
                </Space>
              ),
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 120,
              render: (status: string) => (
                <Tag color={statusColor[status] || 'default'}>{status}</Tag>
              ),
            },
            {
              title: '说明',
              render: (_, row) => (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {row.reasons.join('；') || row.notes || '—'}
                </Text>
              ),
            },
            {
              title: '关联预检 finding',
              width: 240,
              render: (_, row) => {
                const related = row.related_findings || []
                if (related.length === 0) {
                  return <Text type="secondary">—</Text>
                }
                return (
                  <Space direction="vertical" size={2}>
                    <Tag color={related.some((item) => item.severity === 'block') ? 'red' : 'orange'}>
                      {related.length} 项
                    </Tag>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {related[0].message || related[0].rule_name || '—'}
                    </Text>
                  </Space>
                )
              },
            },
            {
              title: '操作',
              width: 100,
              render: (_, row) => (
                <Button
                  size="small"
                  type="link"
                  style={{ paddingInline: 0 }}
                  onClick={() => openBaselineModal(row)}
                >
                  编辑基线
                </Button>
              ),
            },
          ]}
        />
      </Card>

      <Card
        bordered={false}
        size="small"
        style={{ marginBottom: 16 }}
        title="升级建议与落后候选"
        extra={
          <Button
            size="small"
            icon={<DownloadOutlined />}
            disabled={upgradeCount === 0}
            onClick={handleExportUpgrade}
          >
            导出升级建议 CSV
          </Button>
        }
      >
        {upgradeCount === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="当前没有超出基线的组件"
          />
        ) : (
          <Table
            size="small"
            pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
            rowKey="component_name"
            dataSource={data?.upgrade_candidates || []}
            columns={[
              { title: '组件', dataIndex: 'component_name', width: 180 },
              {
                title: '当前版本',
                dataIndex: 'current_versions',
                width: 160,
                render: (versions: string[]) => versions.join(', '),
              },
              {
                title: '基线范围',
                width: 160,
                render: (_, row: DependencyGovernanceResult['upgrade_candidates'][number]) => (
                  `${row.min_version || '—'} ~ ${row.max_version || '—'}`
                ),
              },
              { title: '原因', dataIndex: 'reason' },
              { title: '建议', dataIndex: 'suggested_action', width: 180 },
              {
                title: '关联 finding',
                width: 220,
                render: (_, row: DependencyGovernanceResult['upgrade_candidates'][number]) => {
                  const related = row.related_findings || []
                  return related.length
                    ? <Text style={{ fontSize: 12 }}>{related[0].message || related[0].rule_name || '—'}</Text>
                    : <Text type="secondary">—</Text>
                },
              },
            ]}
          />
        )}
      </Card>

      <Card bordered={false} size="small" title="门禁例外清单">
        {(data?.exemptions || []).length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无例外记录" />
        ) : (
          <Table
            size="small"
            rowKey="id"
            pagination={{ pageSize: 10 }}
            dataSource={data?.exemptions || []}
            columns={[
              {
                title: '状态',
                dataIndex: 'active',
                width: 80,
                render: (active: boolean) => (
                  active ? <Tag color="green">生效中</Tag> : <Tag>已过期</Tag>
                ),
              },
              {
                title: '范围',
                width: 100,
                render: (_, row) => (
                  ({
                    global: '全局',
                    workflow: '工作流',
                    commit: 'Commit',
                    pr: 'PR',
                  } as Record<string, string>)[row.scope_type] || row.scope_type
                ),
              },
              { title: '作用域值', dataIndex: 'scope_value', width: 150 },
              { title: '规则', dataIndex: 'rule', width: 150, render: (v: string) => v || '整条' },
              { title: '原因', dataIndex: 'reason' },
              { title: '审批人', dataIndex: 'approved_by', width: 110 },
              {
                title: '到期',
                dataIndex: 'expires_at',
                width: 170,
                render: (value: string) => (value ? formatTimezone(value) : '—'),
              },
            ]}
          />
        )}
      </Card>

      <Card
        bordered={false}
        size="small"
        style={{ marginTop: 16 }}
        title="待审批基线变更"
      >
        {(data?.pending_baseline_approvals || []).length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待审批基线变更" />
        ) : (
          <Table
            size="small"
            rowKey="id"
            pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
            dataSource={data?.pending_baseline_approvals || []}
            columns={[
              { title: '组件', dataIndex: 'component_name', width: 160 },
              { title: '提交人', dataIndex: 'requested_by', width: 120 },
              {
                title: '提交时间',
                dataIndex: 'requested_at',
                width: 170,
                render: (value: string) => (value ? formatTimezone(value) : '—'),
              },
              {
                title: '变更内容',
                render: (_, row) => (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {[
                      `版本: ${(row.payload.approved_versions || []).join(', ') || '—'}`,
                      `范围: ${row.payload.min_version || '—'} ~ ${row.payload.max_version || '—'}`,
                      `启用: ${row.payload.is_active ? '是' : '否'}`,
                    ].join('；')}
                  </Text>
                ),
              },
              {
                title: '审批意见',
                width: 190,
                render: (_, row) => (
                  <Input
                    size="small"
                    placeholder="可选"
                    value={reviewNotes[row.id] || ''}
                    onChange={(event) => setReviewNotes((prev) => ({
                      ...prev,
                      [row.id]: event.target.value,
                    }))}
                  />
                ),
              },
              {
                title: '操作',
                width: 150,
                render: (_, row) => (
                  <Space size={4}>
                    <Button
                      size="small"
                      type="primary"
                      onClick={() => void handleApprove(row.id)}
                    >
                      通过
                    </Button>
                    <Popconfirm
                      title="确认驳回该基线变更？"
                      onConfirm={() => void handleReject(row.id)}
                    >
                      <Button size="small" danger>
                        驳回
                      </Button>
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Card>

      <Card
        bordered={false}
        size="small"
        style={{ marginTop: 16 }}
        title="基线变更记录"
      >
        {(data?.baseline_history || []).length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无基线变更记录" />
        ) : (
          <Table
            size="small"
            rowKey="id"
            pagination={{ pageSize: 10 }}
            dataSource={data?.baseline_history || []}
            columns={[
              {
                title: '时间',
                dataIndex: 'changed_at',
                width: 170,
                render: (value: string) => (value ? formatTimezone(value) : '—'),
              },
              { title: '组件', dataIndex: 'component_name', width: 160 },
              { title: '操作人', dataIndex: 'changed_by', width: 120 },
              {
                title: '变更字段',
                dataIndex: 'changed_fields',
                render: (fields: string[]) => (
                  <Space size={4} wrap>
                    {(fields || []).map((field) => <Tag key={field}>{field}</Tag>)}
                  </Space>
                ),
              },
              {
                title: '变更后',
                width: 280,
                render: (_, row) => (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {[
                      `版本: ${(row.after?.approved_versions as string[] | undefined)?.join(', ') || '—'}`,
                      `范围: ${String(row.after?.min_version ?? '—')} ~ ${String(row.after?.max_version ?? '—')}`,
                      `启用: ${row.after?.is_active ? '是' : '否'}`,
                    ].join('；')}
                  </Text>
                ),
              },
              {
                title: '审批链路',
                width: 220,
                render: (_, row) => (
                  row.approval ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {row.approval.requested_by || '—'} → {row.approval.reviewed_by || '—'}
                      {row.approval.review_note ? `：${row.approval.review_note}` : ''}
                    </Text>
                  ) : (
                    <Text type="secondary" style={{ fontSize: 12 }}>直接修改</Text>
                  )
                ),
              },
              {
                title: '操作',
                width: 90,
                render: (_, row) => (
                  <Popconfirm
                    title="回滚到该记录之前的基线版本？"
                    onConfirm={() => void handleRollback(row.id)}
                  >
                    <Button size="small" type="link" danger>
                      回滚
                    </Button>
                  </Popconfirm>
                ),
              },
            ]}
          />
        )}
      </Card>

      <Card
        bordered={false}
        size="small"
        style={{ marginTop: 16 }}
        title="基线变更订阅"
      >
        <Space size={8} style={{ marginBottom: 10 }}>
          <Tag color="blue">组件订阅 {subscriptions.filter((item) => item.component_name).length}</Tag>
          <Tag color="green">工作流订阅 {subscriptions.filter((item) => item.workflow_id).length}</Tag>
          <Tag>总订阅 {subscriptions.length}</Tag>
        </Space>
        <Space wrap style={{ marginBottom: 12 }}>
          <Input
            size="small"
            placeholder="组件名称（可留空）"
            value={subComponent}
            onChange={(event) => setSubComponent(event.target.value)}
            style={{ width: 180 }}
          />
          <Input
            size="small"
            placeholder="工作流 ID（可留空）"
            value={subWorkflowId ?? ''}
            onChange={(event) => {
              const value = event.target.value.trim()
              setSubWorkflowId(value ? Number(value) : undefined)
            }}
            style={{ width: 150 }}
          />
          <Input
            size="small"
            placeholder="通知邮箱，逗号分隔"
            value={subEmails}
            onChange={(event) => setSubEmails(event.target.value)}
            style={{ width: 300 }}
          />
          <Button size="small" type="primary" onClick={() => void handleAddSubscription()}>
            新增订阅
          </Button>
        </Space>
        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
          未配置任何订阅时基线变更通知沿用全局通知收件人；配置订阅后仅向匹配组件或工作流的订阅邮箱投递。
        </Text>
        {subscriptions.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无订阅" />
        ) : (
          <Table
            size="small"
            rowKey="id"
            pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
            dataSource={subscriptions}
            columns={[
              {
                title: '组件',
                dataIndex: 'component_name',
                render: (value: string | null) => value || '全部组件',
              },
              {
                title: '工作流',
                dataIndex: 'workflow_id',
                width: 100,
                render: (value: number | null) => value || '全部',
              },
              {
                title: '通知邮箱',
                dataIndex: 'emails',
                render: (emails: string[]) => emails.join(', '),
              },
              { title: '创建人', dataIndex: 'created_by', width: 120 },
              {
                title: '操作',
                width: 90,
                render: (_, row) => (
                  <Button
                    size="small"
                    type="link"
                    danger
                    onClick={() => void handleDeleteSubscription(row.id)}
                  >
                    删除
                  </Button>
                ),
              },
            ]}
          />
        )}
      </Card>

      <Modal
        title={editingComponent ? `编辑基线：${editingComponent}` : '新建基线'}
        open={baselineModalOpen}
        onCancel={() => setBaselineModalOpen(false)}
        footer={
          <Space>
            <Button onClick={() => setBaselineModalOpen(false)}>取消</Button>
            <Button
              loading={savingApproval}
              onClick={() => void handleSubmitApproval()}
            >
              提交审批
            </Button>
            <Button
              type="primary"
              loading={savingBaseline}
              onClick={() => void handleSaveBaseline()}
            >
              保存并生效
            </Button>
          </Space>
        }
        destroyOnClose
      >
        <Form
          form={baselineForm}
          layout="vertical"
          initialValues={{ is_active: true }}
        >
          <Form.Item
            name="component_name"
            label="组件名称"
            rules={[{ required: true, message: '请输入组件名称' }]}
          >
            <Input disabled={Boolean(editingComponent)} placeholder="例如 CANN" />
          </Form.Item>
          <Form.Item name="component_category" label="组件分类">
            <Input placeholder="例如 core / framework" />
          </Form.Item>
          <Form.Item name="approved_versions" label="允许版本列表">
            <Input placeholder="逗号分隔，例如 8.5, 9.1, 9.2" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="min_version" label="最低版本">
                <Input placeholder="例如 8.5" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="max_version" label="最高版本">
                <Input placeholder="例如 9.3" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="notes" label="备注">
            <Input.TextArea rows={2} placeholder="例外原因、适用分支或计划升级时间" />
          </Form.Item>
          <Form.Item name="is_active" label="启用基线" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
