import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert, Button, Card, Col, Empty, Form, Input, message, Modal, Popconfirm,
  Row, Select, Space, Table, Tag, Tooltip, Typography, Upload,
} from 'antd'
import type { TableColumnsType } from 'antd'
import {
  CheckCircleOutlined, DownloadOutlined, EditOutlined, InboxOutlined,
  PlusOutlined, ReloadOutlined, SafetyOutlined, StopOutlined,
} from '@ant-design/icons'
import {
  activateCompatRule, commitCompatRuleImport, createCompatRule, deprecateCompatRule,
  downloadCompatRuleTemplate, getCompatRules, getCompatRuleSummary,
  previewCompatRuleImport, updateCompatRule,
  type CompatRule, type CompatRuleImportPreview, type CompatRuleImportRow,
  type CompatRuleSummary,
} from '@/services/releaseManagement.ts'
import { formatTimezone } from '@/utils/timezone'
import RuleCandidatesCard from './RuleCandidatesCard'

const { Text } = Typography
const LIST_ENV_KEYS = ['arch', 'os', 'device', 'build_variant']

const relationLabels: Record<string, { color: string; label: string }> = {
  requires: { color: 'blue', label: '要求' },
  conflicts: { color: 'red', label: '冲突' },
  tested_with: { color: 'green', label: '已验证' },
  resolves_to: { color: 'purple', label: '解析为' },
}
const severityLabels: Record<string, { color: string; label: string }> = {
  block: { color: 'red', label: '阻断' },
  warn: { color: 'orange', label: '警告' },
  info: { color: 'blue', label: '提示' },
}
const statusLabels: Record<string, { color: string; label: string }> = {
  draft: { color: 'default', label: '草稿' },
  active: { color: 'success', label: '生效' },
  deprecated: { color: 'error', label: '停用' },
}

function RelationTag({ value }: { value: string }) {
  const info = relationLabels[value] || { color: 'default', label: value }
  return <Tag color={info.color}>{info.label}</Tag>
}
function SeverityTag({ value }: { value: string }) {
  const info = severityLabels[value] || { color: 'default', label: value }
  return <Tag color={info.color}>{info.label}</Tag>
}
function StatusTag({ value }: { value: string }) {
  const info = statusLabels[value] || { color: 'default', label: value }
  return <Tag color={info.color}>{info.label}</Tag>
}
function ScopeTag({ owner, repo }: { owner?: string | null; repo?: string | null }) {
  if (repo) return <Tag color="purple">{owner ? `${owner}/${repo}` : repo}</Tag>
  if (owner) return <Tag color="geekblue">{owner}/*</Tag>
  return <Tag color="blue">全局</Tag>
}
function envSummary(env?: Record<string, unknown> | null) {
  if (!env) return '—'
  const parts = Object.entries(env)
    .filter(([, value]) => value !== null && value !== '' && !(Array.isArray(value) && value.length === 0))
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join('/') : value}`)
  return parts.join('; ') || '—'
}
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
function envToForm(env?: Record<string, unknown> | null) {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env || {})) {
    result[key] = Array.isArray(value) ? value.join(',') : String(value ?? '')
  }
  return result
}
function formToEnv(values: Record<string, string | undefined>) {
  const env: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(values)) {
    if (!value) continue
    env[key] = LIST_ENV_KEYS.includes(key)
      ? value.split(',').map(item => item.trim()).filter(Boolean)
      : value
  }
  return env
}
function errorDetail(error: unknown, fallback: string) {
  return (error as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fallback
}

export default function CompatRulesTab() {
  const [rules, setRules] = useState<CompatRule[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [summary, setSummary] = useState<CompatRuleSummary | null>(null)
  const [keyword, setKeyword] = useState('')
  const [status, setStatus] = useState<string | undefined>()
  const [relation, setRelation] = useState<string | undefined>()
  const [severity, setSeverity] = useState<string | undefined>()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<CompatRule | null>(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()

  const [importOpen, setImportOpen] = useState(false)
  const [preview, setPreview] = useState<CompatRuleImportPreview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [importing, setImporting] = useState(false)
  const [defaultAction, setDefaultAction] = useState<'skip' | 'update' | 'merge'>('merge')

  const loadRules = useCallback(async () => {
    setLoading(true)
    try {
      const result = await getCompatRules({
        keyword: keyword || undefined, status, relation, severity, page: 1, page_size: 50,
      })
      setRules(result.items)
      setTotal(result.total)
      setSummary(await getCompatRuleSummary())
    } catch {
      message.error('加载配套规则失败')
    } finally {
      setLoading(false)
    }
  }, [keyword, status, relation, severity])

  useEffect(() => { loadRules() }, [loadRules])

  const openEditor = (rule?: CompatRule) => {
    setEditing(rule || null)
    const env = envToForm(rule?.env_constraints)
    form.setFieldsValue(rule ? {
      rule_name: rule.rule_name, left_component: rule.left_component,
      repo_owner: rule.repo_owner ?? '', repo_name: rule.repo_name ?? '',
      left_constraint: rule.left_constraint, right_component: rule.right_component,
      right_constraint: rule.right_constraint, relation: rule.relation,
      severity: rule.severity, status: rule.status, source: rule.source,
      source_ref: rule.source_ref, confidence: rule.confidence, notes: rule.notes,
      python: env.python, arch: env.arch, os: env.os, cann: env.cann,
      device: env.device, build_variant: env.build_variant,
    } : {
      relation: 'tested_with', severity: 'warn', status: 'draft', source: 'manual', confidence: 1,
      repo_owner: '', repo_name: '',
    })
    setEditorOpen(true)
  }

  const submitEditor = async () => {
    const values = await form.validateFields()
    const payload: Partial<CompatRule> = {
      rule_name: values.rule_name, left_component: values.left_component,
      repo_owner: (values.repo_owner || '').trim() || null,
      repo_name: (values.repo_name || '').trim() || null,
      left_constraint: values.left_constraint || null,
      right_component: values.right_component,
      right_constraint: values.right_constraint || null,
      relation: values.relation, severity: values.severity, status: values.status,
      source: values.source, source_ref: values.source_ref || null,
      confidence: Number(values.confidence ?? 1), notes: values.notes || null,
      env_constraints: formToEnv({
        python: values.python, arch: values.arch, os: values.os,
        cann: values.cann, device: values.device, build_variant: values.build_variant,
      }),
    }
    setSaving(true)
    try {
      const result = editing
        ? await updateCompatRule(editing.id, payload)
        : await createCompatRule(payload)
      if (result.conflicts?.length) {
        message.warning(`规则已保存，但存在 ${result.conflicts.length} 条冲突提示，已保持草稿状态`)
      } else {
        message.success(editing ? '规则已更新' : '规则已创建')
      }
      setEditorOpen(false)
      await loadRules()
    } catch (error: unknown) {
      message.error(errorDetail(error, '保存规则失败'))
    } finally {
      setSaving(false)
    }
  }

  const changeStatus = async (rule: CompatRule, action: 'active' | 'deprecated') => {
    try {
      if (action === 'active') await activateCompatRule(rule.id)
      else await deprecateCompatRule(rule.id)
      message.success(action === 'active' ? '规则已激活' : '规则已停用')
      await loadRules()
    } catch (error: unknown) {
      message.error(errorDetail(error, '状态更新失败'))
    }
  }

  const handleTemplate = async () => {
    try {
      downloadBlob(await downloadCompatRuleTemplate(), 'release_compat_rules_template.xlsx')
    } catch {
      message.error('下载模板失败')
    }
  }

  const handlePreview = async (file: File) => {
    setPreviewing(true)
    try {
      setPreview(await previewCompatRuleImport(file))
      setImportOpen(true)
    } catch (error: unknown) {
      message.error(errorDetail(error, '解析导入文件失败'))
    } finally {
      setPreviewing(false)
    }
    return false
  }

  const handleCommitImport = async () => {
    if (!preview) return
    setImporting(true)
    try {
      const result = await commitCompatRuleImport(preview.rows, defaultAction)
      message.success(`导入完成：新增 ${result.created}，更新 ${result.updated}，合并 ${result.merged}，跳过 ${result.skipped}，失败 ${result.failed}`)
      setImportOpen(false)
      setPreview(null)
      await loadRules()
    } catch {
      message.error('导入提交失败')
    } finally {
      setImporting(false)
    }
  }

  const setRowAction = (rowNo: number | null, action: CompatRuleImportRow['action']) => {
    if (!preview) return
    setPreview({
      ...preview,
      rows: preview.rows.map(row => row.row === rowNo ? { ...row, action } : row),
    })
  }

  const columns: TableColumnsType<CompatRule> = useMemo(() => [
    {
      title: '规则', dataIndex: 'rule_name', width: 200, ellipsis: true,
      render: (value: string, rule) => (
        <Space direction="vertical" size={0}>
          <Text strong>{value}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>{rule.source}</Text>
        </Space>
      ),
    },
    {
      title: '作用域', width: 150,
      render: (_: unknown, rule) => <ScopeTag owner={rule.repo_owner} repo={rule.repo_name} />,
    },
    {
      title: '左边', width: 220,
      render: (_: unknown, rule) => (
        <Space direction="vertical" size={0}>
          <Text>{rule.left_component}</Text>
          <Text code style={{ fontSize: 12 }}>{rule.left_constraint || '任意版本'}</Text>
        </Space>
      ),
    },
    { title: '关系', dataIndex: 'relation', width: 90, render: (value: string) => <RelationTag value={value} /> },
    {
      title: '右边', width: 220,
      render: (_: unknown, rule) => (
        <Space direction="vertical" size={0}>
          <Text>{rule.right_component}</Text>
          <Text code style={{ fontSize: 12 }}>{rule.right_constraint || '任意版本'}</Text>
        </Space>
      ),
    },
    {
      title: '环境', width: 240, ellipsis: true,
      render: (_: unknown, rule) => (
        <Tooltip title={envSummary(rule.env_constraints)}>
          <Text style={{ fontSize: 12 }}>{envSummary(rule.env_constraints)}</Text>
        </Tooltip>
      ),
    },
    { title: '级别', dataIndex: 'severity', width: 80, render: (value: string) => <SeverityTag value={value} /> },
    { title: '状态', dataIndex: 'status', width: 80, render: (value: string) => <StatusTag value={value} /> },
    {
      title: '置信度',
      dataIndex: 'confidence',
      width: 80,
      align: 'right',
      render: (value: number) => (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{Math.round((value ?? 0) * 100)}%</span>
      ),
    },
    { title: '更新时间', dataIndex: 'updated_at', width: 170, render: (value: string | null) => value ? formatTimezone(value) : '—' },
    {
      title: '操作', width: 180, fixed: 'right',
      render: (_: unknown, rule) => (
        <Space size={4}>
          <Button size="small" type="link" icon={<EditOutlined />} onClick={() => openEditor(rule)}>编辑</Button>
          {rule.status !== 'active' && (
            <Button size="small" type="link" icon={<CheckCircleOutlined />} onClick={() => changeStatus(rule, 'active')}>激活</Button>
          )}
          {rule.status !== 'deprecated' && (
            <Popconfirm title="确认停用该规则？" onConfirm={() => changeStatus(rule, 'deprecated')}>
              <Button size="small" type="link" danger icon={<StopOutlined />}>停用</Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ], [loadRules])

  const previewColumns: TableColumnsType<CompatRuleImportRow> = [
    { title: '行', dataIndex: 'row', width: 60 },
    { title: '规则名', dataIndex: 'rule_name', width: 180, ellipsis: true },
    { title: '左边', width: 180, render: (_: unknown, row) => `${row.left_component} ${row.left_constraint || ''}` },
    { title: '关系', dataIndex: 'relation', width: 100 },
    { title: '右边', width: 180, render: (_: unknown, row) => `${row.right_component} ${row.right_constraint || ''}` },
    {
      title: '校验', width: 220,
      render: (_: unknown, row) => (
        <Space direction="vertical" size={0}>
          {(row.errors || []).map(error => <Text key={error} type="danger" style={{ fontSize: 12 }}>{error}</Text>)}
          {(row.conflicts || []).map(conflict => <Text key={conflict.message} type="warning" style={{ fontSize: 12 }}>{conflict.message}</Text>)}
          {(!row.errors?.length && !row.conflicts?.length) && <Text type="success" style={{ fontSize: 12 }}>通过</Text>}
        </Space>
      ),
    },
    {
      title: '动作', width: 120,
      render: (_: unknown, row) => (
        <Select size="small" value={row.action} style={{ width: 100 }}
          onChange={(value) => setRowAction(row.row, value as CompatRuleImportRow['action'])}
          options={[
            { value: 'create', label: '新增' }, { value: 'update', label: '更新' },
            { value: 'merge', label: '合并' }, { value: 'skip', label: '跳过' },
          ]} />
      ),
    },
  ]

  return (
    <div className="third-party-tab ws-stack">
      <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="配套规则统计">
        <div className="ws-kpi-item">
          <div className="ws-kpi-label"><SafetyOutlined /> 规则总数</div>
          <div className="ws-kpi-value">{summary?.total ?? total}</div>
        </div>
        <div className="ws-kpi-item ws-kpi-item--success">
          <div className="ws-kpi-label"><span className="ws-kpi-dot" /> 生效</div>
          <div className="ws-kpi-value">{summary?.by_status?.active ?? 0}</div>
        </div>
        <div className="ws-kpi-item ws-kpi-item--warning">
          <div className="ws-kpi-label"><span className="ws-kpi-dot" /> 草稿</div>
          <div className="ws-kpi-value">{summary?.by_status?.draft ?? 0}</div>
        </div>
        <div className="ws-kpi-item ws-kpi-item--danger">
          <div className="ws-kpi-label"><span className="ws-kpi-dot" /> 阻断级</div>
          <div className="ws-kpi-value">{summary?.by_severity?.block ?? 0}</div>
        </div>
      </section>

      <Card
        size="small"
        variant="borderless"
        title={<Space><SafetyOutlined />配套关系规则</Space>}
        extra={(
          <Space wrap>
            <Button icon={<DownloadOutlined />} onClick={handleTemplate}>下载模板</Button>
            <Upload accept=".csv,.xlsx" showUploadList={false} beforeUpload={handlePreview}>
              <Button icon={<InboxOutlined />} loading={previewing}>导入规则</Button>
            </Upload>
            <Button icon={<ReloadOutlined />} onClick={loadRules}>刷新</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => openEditor()}>新增规则</Button>
          </Space>
        )}
      >
        <Space wrap style={{ marginBottom: 12 }}>
          <Input.Search allowClear placeholder="搜索规则名/组件" style={{ width: 240 }}
            onSearch={setKeyword}
            onChange={(event) => { if (!event.target.value) setKeyword('') }} />
          <Select allowClear placeholder="状态" style={{ width: 120 }} value={status} onChange={setStatus}
            options={Object.entries(statusLabels).map(([value, info]) => ({ value, label: info.label }))} />
          <Select allowClear placeholder="关系" style={{ width: 120 }} value={relation} onChange={setRelation}
            options={Object.entries(relationLabels).map(([value, info]) => ({ value, label: info.label }))} />
          <Select allowClear placeholder="级别" style={{ width: 120 }} value={severity} onChange={setSeverity}
            options={Object.entries(severityLabels).map(([value, info]) => ({ value, label: info.label }))} />
        </Space>

        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="配套关系规则表">
          <Table dataSource={rules} rowKey="id" loading={loading} size="small"
            scroll={{ x: 'max-content' }}
            pagination={{ pageSize: 20, showTotal: (value) => `共 ${value} 条规则` }}
            columns={columns}
            locale={{ emptyText: <Empty description="暂无配套规则，请新增或导入" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }} />
        </div>
      </Card>

      <RuleCandidatesCard onAccepted={loadRules} />

      <Modal title={editing ? '编辑配套规则' : '新增配套规则'} open={editorOpen}
        onCancel={() => setEditorOpen(false)} onOk={submitEditor}
        confirmLoading={saving} width={820} destroyOnHidden>
        <Form form={form} layout="vertical">
          <Row gutter={16}>
            <Col span={12}><Form.Item name="rule_name" label="规则名" rules={[{ required: true, message: '请输入规则名' }]}><Input placeholder="torch-triton-tested-with" /></Form.Item></Col>
            <Col span={6}><Form.Item name="repo_owner" label="作用域·组织"><Input placeholder="留空=全局，如 vllm-project" /></Form.Item></Col>
            <Col span={6}><Form.Item name="repo_name" label="作用域·仓库" dependencies={['repo_owner']}
              rules={[({ getFieldValue }) => ({
                validator(_, value) {
                  if (value && !getFieldValue('repo_owner')) {
                    return Promise.reject(new Error('填写仓库需同时填写组织'))
                  }
                  return Promise.resolve()
                },
              })]}><Input placeholder="留空=组织/全局，如 vllm-ascend" /></Form.Item></Col>
            <Col span={6}><Form.Item name="relation" label="关系" rules={[{ required: true }]}><Select options={Object.entries(relationLabels).map(([value, info]) => ({ value, label: info.label }))} /></Form.Item></Col>
            <Col span={6}><Form.Item name="severity" label="级别"><Select options={Object.entries(severityLabels).map(([value, info]) => ({ value, label: info.label }))} /></Form.Item></Col>
            <Col span={6}><Form.Item name="left_component" label="左组件" rules={[{ required: true, message: '请输入左组件' }]}><Input placeholder="torch" /></Form.Item></Col>
            <Col span={6}><Form.Item name="left_constraint" label="左版本约束"><Input placeholder="==2.13.0" /></Form.Item></Col>
            <Col span={6}><Form.Item name="right_component" label="右组件" rules={[{ required: true, message: '请输入右组件' }]}><Input placeholder="triton" /></Form.Item></Col>
            <Col span={6}><Form.Item name="right_constraint" label="右版本约束"><Input placeholder=">=3.2,<3.3" /></Form.Item></Col>
            <Col span={6}><Form.Item name="status" label="状态"><Select options={Object.entries(statusLabels).map(([value, info]) => ({ value, label: info.label }))} /></Form.Item></Col>
            <Col span={6}><Form.Item name="source" label="来源"><Input /></Form.Item></Col>
            <Col span={6}><Form.Item name="confidence" label="置信度"><Input type="number" min={0} max={1} step={0.1} /></Form.Item></Col>
            <Col span={6}><Form.Item name="source_ref" label="来源引用"><Input placeholder="文档/PR/样本链接" /></Form.Item></Col>
            <Col span={4}><Form.Item name="python" label="Python"><Input placeholder=">=3.10,<3.12" /></Form.Item></Col>
            <Col span={4}><Form.Item name="arch" label="架构"><Input placeholder="aarch64,x86_64" /></Form.Item></Col>
            <Col span={4}><Form.Item name="os" label="系统"><Input placeholder="linux" /></Form.Item></Col>
            <Col span={4}><Form.Item name="cann" label="CANN"><Input placeholder="8.1.RC1" /></Form.Item></Col>
            <Col span={4}><Form.Item name="device" label="设备"><Input placeholder="npu" /></Form.Item></Col>
            <Col span={4}><Form.Item name="build_variant" label="变体"><Input placeholder="cpu,npu" /></Form.Item></Col>
            <Col span={24}><Form.Item name="notes" label="备注"><Input.TextArea rows={2} /></Form.Item></Col>
          </Row>
        </Form>
      </Modal>

      <Modal title="导入配套规则" open={importOpen} onCancel={() => setImportOpen(false)}
        onOk={handleCommitImport} okText="确认导入" confirmLoading={importing}
        width={1100} style={{ maxWidth: '96vw' }}>
        {preview && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Alert type={preview.error_count ? 'warning' : 'info'} showIcon
              message={`共 ${preview.total} 行：新增 ${preview.new_count}，已存在 ${preview.existing_count}，错误 ${preview.error_count}`} />
            <Space>
              <Text>默认动作</Text>
              <Select value={defaultAction} onChange={setDefaultAction} style={{ width: 120 }}
                options={[{ value: 'merge', label: '合并' }, { value: 'update', label: '更新' }, { value: 'skip', label: '跳过' }]} />
            </Space>
            <Table dataSource={preview.rows} rowKey={(row) => String(row.row)} size="small"
              pagination={{ pageSize: 20 }} scroll={{ x: 'max-content' }} columns={previewColumns} />
          </Space>
        )}
      </Modal>
    </div>
  )
}
