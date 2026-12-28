import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { TableColumnsType } from 'antd'
import { EditOutlined, PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons'
import {
  applyGate,
  evaluateGate,
  getGateConfigs,
  listGateDecisions,
  listPreflights,
  listWorkflows,
  upsertGateConfig,
  type GateConfig,
  type GateDecision,
  type GateEvaluateResult,
  type PreflightResult,
} from '@/services/releaseManagement.ts'
import { formatTimezone } from '@/utils/timezone'
import { responseErrorText } from '@/utils/requestError'

const { Text, Paragraph } = Typography

const MODE_META: Record<string, { color: string; label: string }> = {
  off: { color: 'default', label: '关闭' },
  warn: { color: 'orange', label: '仅告警' },
  block: { color: 'red', label: '阻断' },
}

const DECISION_META: Record<string, { color: string; label: string }> = {
  pass: { color: 'green', label: '通过' },
  warn: { color: 'orange', label: '告警' },
  block: { color: 'red', label: '阻断' },
  skipped: { color: 'default', label: '跳过' },
  error: { color: 'purple', label: '异常' },
}

function ModeTag({ value }: { value: string }) {
  const info = MODE_META[value] || { color: 'default', label: value }
  return <Tag color={info.color}>{info.label}</Tag>
}

function DecisionTag({ value }: { value: string }) {
  const info = DECISION_META[value] || { color: 'default', label: value }
  return <Tag color={info.color}>{info.label}</Tag>
}

export default function CompatGateTab() {
  const [configs, setConfigs] = useState<GateConfig[]>([])
  const [decisions, setDecisions] = useState<GateDecision[]>([])
  const [workflows, setWorkflows] = useState<Array<{ value: number; label: string }>>([])
  const [loading, setLoading] = useState(false)
  const [decisionLoading, setDecisionLoading] = useState(false)
  const [filterWorkflow, setFilterWorkflow] = useState<number | undefined>()
  const [editing, setEditing] = useState<GateConfig | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()

  const [preflights, setPreflights] = useState<PreflightResult[]>([])
  const [preflightLoading, setPreflightLoading] = useState(false)
  const [preflightId, setPreflightId] = useState<number | undefined>()
  const [runLabels, setRunLabels] = useState<string[]>([])
  const [evaluating, setEvaluating] = useState(false)
  const [applying, setApplying] = useState(false)
  const [evalResult, setEvalResult] = useState<GateEvaluateResult | null>(null)
  const [appliedDecision, setAppliedDecision] = useState<GateDecision | null>(null)

  const loadConfigs = useCallback(async () => {
    setLoading(true)
    try {
      setConfigs(await getGateConfigs(filterWorkflow))
    } catch (err) {
      message.error(responseErrorText(err) || '加载门禁配置失败')
    } finally {
      setLoading(false)
    }
  }, [filterWorkflow])

  const loadDecisions = useCallback(async () => {
    setDecisionLoading(true)
    try {
      setDecisions(await listGateDecisions({ workflow_id: filterWorkflow, limit: 20 }))
    } catch (err) {
      message.error(responseErrorText(err) || '加载门禁决策失败')
    } finally {
      setDecisionLoading(false)
    }
  }, [filterWorkflow])

  const loadPreflights = useCallback(async () => {
    setPreflightLoading(true)
    try {
      setPreflights(await listPreflights({ workflow_id: filterWorkflow, limit: 30 }))
    } catch (err) {
      message.error(responseErrorText(err) || '加载预检结果失败')
    } finally {
      setPreflightLoading(false)
    }
  }, [filterWorkflow])

  useEffect(() => {
    void loadConfigs()
    void loadDecisions()
    void loadPreflights()
  }, [loadConfigs, loadDecisions, loadPreflights])

  useEffect(() => {
    setPreflightId(undefined)
    setEvalResult(null)
    setAppliedDecision(null)
  }, [filterWorkflow])

  useEffect(() => {
    listWorkflows()
      .then((items) =>
        setWorkflows(items.map((item) => ({ value: item.id, label: item.workflow_name }))),
      )
      .catch(() => setWorkflows([]))
  }, [])

  const openCreate = () => {
    setEditing(null)
    form.setFieldsValue({
      repo_owner: '',
      repo_name: '',
      workflow_id: undefined,
      branch_pattern: '',
      mode: 'warn',
      min_confidence: 0.8,
      exempt_labels: ['compat-exempt'],
      block_finding_types: [],
      notes: '',
    })
    setModalOpen(true)
  }

  const openEdit = (config: GateConfig) => {
    setEditing(config)
    form.setFieldsValue({
      repo_owner: config.repo_owner ?? '',
      repo_name: config.repo_name ?? '',
      workflow_id: config.workflow_id ?? undefined,
      branch_pattern: config.branch_pattern,
      mode: config.mode,
      min_confidence: config.min_confidence,
      exempt_labels: config.exempt_labels,
      block_finding_types: config.block_finding_types || [],
      notes: config.notes || '',
    })
    setModalOpen(true)
  }

  const handleSave = async () => {
    let values
    try {
      values = await form.validateFields()
    } catch {
      return
    }
    setSaving(true)
    try {
      await upsertGateConfig({
        repo_owner: (values.repo_owner || '').trim() || null,
        repo_name: (values.repo_name || '').trim() || null,
        workflow_id: values.workflow_id ?? null,
        branch_pattern: values.branch_pattern || '',
        mode: values.mode,
        min_confidence: values.min_confidence,
        exempt_labels: values.exempt_labels || [],
        block_finding_types: values.block_finding_types || [],
        notes: values.notes || null,
      })
      message.success('门禁配置已保存')
      setModalOpen(false)
      await loadConfigs()
    } catch (err) {
      message.error(responseErrorText(err) || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const runEvaluate = async (writeback: boolean) => {
    if (!preflightId) {
      message.warning('请选择预检结果')
      return
    }
    if (writeback) {
      setApplying(true)
    } else {
      setEvaluating(true)
    }
    try {
      if (writeback) {
        const decision = await applyGate({ preflight_id: preflightId, writeback: true, labels: runLabels })
        setAppliedDecision(decision)
        message.success('门禁已评估并回写')
        await loadDecisions()
      } else {
        setEvalResult(await evaluateGate({ preflight_id: preflightId, labels: runLabels }))
        setAppliedDecision(null)
      }
    } catch (err) {
      message.error(responseErrorText(err) || (writeback ? '门禁评估并回写失败' : '门禁评估失败'))
    } finally {
      if (writeback) {
        setApplying(false)
      } else {
        setEvaluating(false)
      }
    }
  }

  const configColumns: TableColumnsType<GateConfig> = [
    {
      title: '作用范围',
      key: 'scope',
      width: 220,
      render: (_, row) => (
        <Space direction="vertical" size={2}>
          {row.repo_owner ? (
            <Tag color={row.repo_name ? 'purple' : 'geekblue'}>
              {row.repo_name ? `${row.repo_owner}/${row.repo_name}` : `${row.repo_owner}/*`}
            </Tag>
          ) : (
            <Tag color="blue">全局</Tag>
          )}
          <Text type="secondary" style={{ fontSize: 12 }}>
            {row.workflow_id
              ? workflows.find((item) => item.value === row.workflow_id)?.label || `#${row.workflow_id}`
              : '全部工作流'}
          </Text>
        </Space>
      ),
    },
    {
      title: '分支',
      dataIndex: 'branch_pattern',
      key: 'branch_pattern',
      width: 140,
      render: (value: string) => (value ? <Text code>{value}</Text> : '所有分支'),
    },
    {
      title: '模式',
      dataIndex: 'mode',
      key: 'mode',
      width: 100,
      render: (value: string) => <ModeTag value={value} />,
    },
    {
      title: '置信度阈值',
      dataIndex: 'min_confidence',
      key: 'min_confidence',
      width: 110,
      align: 'right',
      render: (value: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value}</span>,
    },
    {
      title: '豁免标签',
      dataIndex: 'exempt_labels',
      key: 'exempt_labels',
      render: (labels: string[]) =>
        labels?.length ? labels.map((label) => <Tag key={label}>{label}</Tag>) : '—',
    },
    {
      title: '可阻断 finding',
      dataIndex: 'block_finding_types',
      key: 'block_finding_types',
      render: (types: string[]) =>
        types?.length ? types.map((type) => <Tag key={type} color="red">{type}</Tag>) : '—',
    },
    { title: '备注', dataIndex: 'notes', key: 'notes', render: (value: string) => value || '—' },
    {
      title: '更新时间',
      dataIndex: 'updated_at',
      key: 'updated_at',
      width: 170,
      render: (value: string) => (value ? formatTimezone(value) : '—'),
    },
    {
      title: '操作',
      key: 'action',
      width: 90,
      render: (_, row) => (
        <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
          编辑
        </Button>
      ),
    },
  ]

  const decisionColumns: TableColumnsType<GateDecision> = [
    {
      title: '决策',
      dataIndex: 'decision',
      key: 'decision',
      width: 90,
      render: (value: string) => <DecisionTag value={value} />,
    },
    {
      title: '模式',
      dataIndex: 'mode',
      key: 'mode',
      width: 90,
      render: (value: string) => <ModeTag value={value} />,
    },
    {
      title: 'Commit',
      dataIndex: 'commit_sha',
      key: 'commit_sha',
      width: 110,
      render: (value: string) => <Text code>{(value || '').slice(0, 8)}</Text>,
    },
    {
      title: 'PR',
      dataIndex: 'pr_number',
      key: 'pr_number',
      width: 80,
      align: 'right',
      render: (value: number | null) => (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value ? `#${value}` : '—'}</span>
      ),
    },
    {
      title: '原因',
      dataIndex: 'reason',
      key: 'reason',
      ellipsis: true,
      render: (value: string) => value || '—',
    },
    {
      title: '豁免',
      dataIndex: 'exempted',
      key: 'exempted',
      width: 140,
      render: (value: boolean, row) =>
        value ? <Tag color="gold">{row.exemption_source || '已豁免'}</Tag> : '—',
    },
    {
      title: '回写',
      key: 'writeback',
      width: 150,
      render: (_, row) => (
        <Space size={4}>
          {row.github_check_run_id ? <Tag color="geekblue">Check</Tag> : null}
          {row.github_comment_id ? <Tag color="cyan">评论</Tag> : null}
          {!row.github_check_run_id && !row.github_comment_id ? '—' : null}
        </Space>
      ),
    },
    {
      title: '时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 170,
      render: (value: string) => (value ? formatTimezone(value) : '—'),
    },
  ]

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Card
        size="small"
        variant="borderless"
        title="门禁配置"
        extra={
          <Space>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="搜索或选择工作流"
              style={{ width: 200 }}
              value={filterWorkflow}
              onChange={setFilterWorkflow}
              options={workflows}
            />
            <Button size="small" icon={<ReloadOutlined />} onClick={loadConfigs}>
              刷新
            </Button>
            <Button size="small" type="primary" onClick={openCreate}>
              新增配置
            </Button>
          </Space>
        }
      >
        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="门禁配置表">
          <Table
            rowKey="id"
            size="small"
            loading={loading}
            columns={configColumns}
            dataSource={configs}
            pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
            scroll={{ x: 1000 }}
          />
        </div>
      </Card>

      <Card
        size="small"
        variant="borderless"
        title="决策演练"
        extra={
          <Space>
            <Text type="secondary">选择预检结果评估门禁，可选择性回写 GitHub</Text>
            <Button size="small" icon={<ReloadOutlined />} onClick={loadPreflights}>
              刷新预检
            </Button>
          </Space>
        }
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
          <Space wrap size={12}>
            <Select
              showSearch
              optionFilterProp="label"
              loading={preflightLoading}
              placeholder="选择预检结果"
              value={preflightId}
              onChange={(value) => setPreflightId(value)}
              style={{ width: 340 }}
              options={preflights.map((item) => ({
                value: item.id,
                label: `#${item.id} · ${(item.commit_sha || '').slice(0, 8)} · ${item.status} · ${
                  item.created_at ? formatTimezone(item.created_at) : ''
                }`,
              }))}
            />
            <Select
              mode="tags"
              placeholder="PR labels（可选）"
              value={runLabels}
              onChange={setRunLabels}
              style={{ minWidth: 240 }}
              tokenSeparators={[',']}
            />
          </Space>
          <Space>
            <Button
              size="small"
              icon={<PlayCircleOutlined />}
              loading={evaluating}
              disabled={applying}
              onClick={() => runEvaluate(false)}
            >
              评估
            </Button>
            <Popconfirm
              title="将直接向 GitHub PR 写入 Check Run 和评论，确定继续？"
              okText="确认回写"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => runEvaluate(true)}
              disabled={!preflightId || applying || evaluating}
            >
              <Button
                size="small"
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={applying}
                disabled={evaluating}
                onClick={() => {
                  if (!preflightId) {
                    message.warning('请选择预检结果')
                  }
                }}
              >
                评估并回写
              </Button>
            </Popconfirm>
          </Space>
        </div>

        {evalResult && (
          <Alert
            type={evalResult.decision.decision === 'block' ? 'error' : evalResult.decision.decision === 'pass' ? 'success' : 'warning'}
            showIcon
            message={
              <Space wrap>
                <DecisionTag value={evalResult.decision.decision} />
                <ModeTag value={evalResult.decision.mode} />
                {evalResult.decision.exempted && (
                  <Tag color="gold">{evalResult.decision.exemption_source}</Tag>
                )}
                <Text>{evalResult.decision.reason || '—'}</Text>
              </Space>
            }
            description={
              <Space wrap size={4}>
                <Text type="secondary">阻断项：</Text>
                {evalResult.decision.blocked_findings?.length
                  ? evalResult.decision.blocked_findings.map((item, index) => (
                      <Tag key={index} color="red">
                        {String(item.rule_name || item.rule_id)}
                      </Tag>
                    ))
                  : '无'}
              </Space>
            }
          />
        )}
        {appliedDecision && (
          <Descriptions size="small" column={3} bordered>
            <Descriptions.Item label="决策">
              <DecisionTag value={appliedDecision.decision} />
            </Descriptions.Item>
            <Descriptions.Item label="Check Run">
              {appliedDecision.github_check_run_id || '—'}
            </Descriptions.Item>
            <Descriptions.Item label="PR 评论">
              {appliedDecision.github_comment_id || '—'}
            </Descriptions.Item>
            <Descriptions.Item label="原因" span={3}>
              {appliedDecision.reason || '—'}
            </Descriptions.Item>
          </Descriptions>
        )}
      </Card>

      <Card
        size="small"
        variant="borderless"
        title="最近决策"
        extra={
          <Button size="small" icon={<ReloadOutlined />} onClick={loadDecisions}>
            刷新
          </Button>
        }
      >
        {decisions.length === 0 && !decisionLoading ? (
          <div className="ws-empty-state">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无门禁决策记录" />
          </div>
        ) : (
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="最近门禁决策表">
            <Table
              rowKey="id"
              size="small"
              loading={decisionLoading}
              columns={decisionColumns}
              dataSource={decisions}
              pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
              scroll={{ x: 1000 }}
              expandable={{
                expandedRowRender: (row) => (
                  <Paragraph style={{ margin: 0 }}>
                    <pre className="release-code-block">
                      {JSON.stringify(row.details || {}, null, 2)}
                    </pre>
                  </Paragraph>
                ),
              }}
            />
          </div>
        )}
      </Card>

      <Modal
        title={editing ? '编辑门禁配置' : '新增门禁配置'}
        open={modalOpen}
        onOk={handleSave}
        confirmLoading={saving}
        onCancel={() => {
          if (!saving) setModalOpen(false)
        }}
        cancelButtonProps={{ disabled: saving }}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="repo_owner" label="作用域·组织（留空=全局）">
                <Input placeholder="如 vllm-project" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="repo_name" label="作用域·仓库（留空=组织/全局）" dependencies={['repo_owner']}
                rules={[({ getFieldValue }) => ({
                  validator(_, value) {
                    if (value && !getFieldValue('repo_owner')) {
                      return Promise.reject(new Error('填写仓库需同时填写组织'))
                    }
                    return Promise.resolve()
                  },
                })]}>
                <Input placeholder="如 vllm-ascend" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="workflow_id" label="工作流范围">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="留空表示全局默认"
              options={workflows}
            />
          </Form.Item>
          <Form.Item name="branch_pattern" label="分支匹配（留空=所有分支）">
            <Input placeholder="如 release/*，留空表示所有分支" />
          </Form.Item>
          <Form.Item name="mode" label="门禁模式" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'off', label: '关闭（不评估）' },
                { value: 'warn', label: '仅告警（推荐）' },
                { value: 'block', label: '阻断（Block）' },
              ]}
            />
          </Form.Item>
          <Form.Item name="min_confidence" label="置信度阈值" rules={[{ required: true }]}>
            <InputNumber min={0} max={1} step={0.05} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="exempt_labels" label="豁免标签（PR label）">
            <Select mode="tags" tokenSeparators={[',']} placeholder="compat-exempt" />
          </Form.Item>
          <Form.Item
            name="block_finding_types"
            label="允许阻断的 finding 类型"
            tooltip="默认全部仅告警；配置后需将门禁模式设为「阻断」才会生效，环境无关结论不再要求 env_match"
          >
            <Select
              mode="multiple"
              placeholder="不配置则依赖冲突与指标异常仅告警"
              options={[
                { value: 'dependency-conflict', label: '依赖约束冲突（dependency-conflict）' },
                { value: 'baseline-version', label: '组件版本超出基线（baseline-version）' },
                { value: 'python-version-mismatch', label: 'Python 版本校验不一致（python-version-mismatch）' },
                { value: 'metric-anomaly', label: '指标异常（metric-anomaly）' },
                { value: 'stage-consistency', label: '阶段一致性（stage-consistency）' },
              ]}
            />
          </Form.Item>
          <Form.Item name="notes" label="备注">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
        <Tooltip title="普通规则需置信度达标、环境明确命中且无规则冲突；配置为可阻断类型的 finding 不要求环境命中">
          <Text type="secondary">
            阻断条件：confidence ≥ 阈值 且 无规则冲突；普通规则需环境命中，可阻断类型不要求环境命中
          </Text>
        </Tooltip>
      </Modal>
    </Space>
  )
}
