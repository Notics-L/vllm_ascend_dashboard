import { useCallback, useEffect, useState } from 'react'
import {
  Button,
  Card,
  Form,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import type { TableColumnsType } from 'antd'
import { CheckOutlined, CloseOutlined, ExperimentOutlined, ReloadOutlined } from '@ant-design/icons'
import {
  acceptRuleCandidate,
  listRuleCandidates,
  listWorkflows,
  mineRuleCandidates,
  rejectRuleCandidate,
  type RuleCandidate,
} from '@/services/releaseManagement.ts'

const { Text } = Typography

const RELATION_LABELS: Record<string, { color: string; label: string }> = {
  requires: { color: 'blue', label: '要求' },
  conflicts: { color: 'red', label: '冲突' },
  tested_with: { color: 'green', label: '已验证' },
  resolves_to: { color: 'purple', label: '解析为' },
}

const STATUS_LABELS: Record<string, { color: string; label: string }> = {
  pending: { color: 'processing', label: '待处理' },
  accepted: { color: 'success', label: '已采纳' },
  rejected: { color: 'default', label: '已驳回' },
}

export default function RuleCandidatesCard({ onAccepted }: { onAccepted?: () => void }) {
  const [rows, setRows] = useState<RuleCandidate[]>([])
  const [loading, setLoading] = useState(false)
  const [mining, setMining] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [statusFilter, setStatusFilter] = useState<string | undefined>('pending')
  const [workflows, setWorkflows] = useState<Array<{ value: number; label: string }>>([])
  const [form] = Form.useForm()

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setRows(await listRuleCandidates(statusFilter))
    } catch {
      message.error('加载候选规则失败')
    } finally {
      setLoading(false)
    }
  }, [statusFilter])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    listWorkflows()
      .then((items) =>
        setWorkflows(items.map((item) => ({ value: item.id, label: item.workflow_name }))),
      )
      .catch(() => setWorkflows([]))
  }, [])

  const openMine = () => {
    form.setFieldsValue({ workflow_id: undefined, days: 90, min_support: 5 })
    setModalOpen(true)
  }

  const handleMine = async () => {
    const values = await form.validateFields()
    setMining(true)
    try {
      const result = await mineRuleCandidates({
        workflow_id: values.workflow_id ?? undefined,
        days: values.days,
        min_support: values.min_support,
      })
      message.success(`挖掘完成，共 ${result.length} 条候选`)
      setModalOpen(false)
      setStatusFilter('pending')
      await load()
    } catch {
      message.error('规则挖掘失败')
    } finally {
      setMining(false)
    }
  }

  const handleAccept = async (row: RuleCandidate) => {
    try {
      const result = await acceptRuleCandidate(row.id)
      message.success(`已采纳为草稿规则：${result.rule.rule_name}`)
      await load()
      onAccepted?.()
    } catch {
      message.error('采纳失败，可能已存在相同规则')
    }
  }

  const handleReject = async (row: RuleCandidate) => {
    try {
      await rejectRuleCandidate(row.id)
      message.success('已驳回')
      await load()
    } catch {
      message.error('驳回失败')
    }
  }

  const columns: TableColumnsType<RuleCandidate> = [
    {
      title: '关系',
      dataIndex: 'relation',
      key: 'relation',
      width: 90,
      render: (value: string) => {
        const info = RELATION_LABELS[value] || { color: 'default', label: value }
        return <Tag color={info.color}>{info.label}</Tag>
      },
    },
    {
      title: '组件',
      key: 'components',
      width: 260,
      render: (_, row) => (
        <Space size={4}>
          <Tag>{row.left_component}</Tag>
          <Text type="secondary">{row.relation === 'requires' ? '需要' : '↔'}</Text>
          <Tag>{row.right_component}</Tag>
          {row.right_constraint && <Text code>{row.right_constraint}</Text>}
        </Space>
      ),
    },
    {
      title: '支持数',
      dataIndex: 'support',
      key: 'support',
      width: 80,
      align: 'right',
      render: (value: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value}</span>,
    },
    {
      title: '一致性',
      dataIndex: 'consistency',
      key: 'consistency',
      width: 90,
      align: 'right',
      render: (value: number | null) => (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value == null ? '—' : value.toFixed(2)}</span>
      ),
    },
    {
      title: '置信度',
      dataIndex: 'confidence',
      key: 'confidence',
      width: 90,
      align: 'right',
      render: (value: number | null) => (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value == null ? '—' : value.toFixed(2)}</span>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (value: string) => {
        const info = STATUS_LABELS[value] || { color: 'default', label: value }
        return <Tag color={info.color}>{info.label}</Tag>
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 150,
      render: (_, row) =>
        row.status === 'pending' ? (
          <Space size={4}>
            <Popconfirm
              title="采纳为草稿规则？"
              description="将创建 status=draft / source=rule_mining 的规则"
              onConfirm={() => handleAccept(row)}
            >
              <Button size="small" type="link" icon={<CheckOutlined />}>
                采纳
              </Button>
            </Popconfirm>
            <Popconfirm title="驳回该候选？" onConfirm={() => handleReject(row)}>
              <Button size="small" type="link" danger icon={<CloseOutlined />}>
                驳回
              </Button>
            </Popconfirm>
          </Space>
        ) : row.accepted_rule_id ? (
          <Text type="secondary">规则 #{row.accepted_rule_id}</Text>
        ) : (
          '—'
        ),
    },
  ]

  return (
    <Card
      size="small"
      title="候选规则（历史挖掘）"
      extra={
        <Space>
          <Select
            allowClear
            placeholder="状态"
            style={{ width: 120 }}
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: 'pending', label: '待处理' },
              { value: 'accepted', label: '已采纳' },
              { value: 'rejected', label: '已驳回' },
            ]}
          />
          <Button size="small" icon={<ReloadOutlined />} onClick={load}>
            刷新
          </Button>
          <Button size="small" type="primary" icon={<ExperimentOutlined />} onClick={openMine}>
            从历史挖掘
          </Button>
        </Space>
      }
    >
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 1000 }}
        expandable={{
          expandedRowRender: (row) => (
            <pre
              style={{
                margin: 0,
                padding: '8px 12px',
                borderRadius: 6,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}
            >
              {JSON.stringify(row.evidence || {}, null, 2)}
            </pre>
          ),
        }}
      />

      <Modal
        title="从历史快照挖掘候选规则"
        open={modalOpen}
        onOk={handleMine}
        confirmLoading={mining}
        onCancel={() => setModalOpen(false)}
        okText="开始挖掘"
        cancelText="取消"
      >
        <Form form={form} layout="vertical">
          <Form.Item name="workflow_id" label="工作流范围（留空=全部）">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="搜索或选择工作流"
              options={workflows}
            />
          </Form.Item>
          <Form.Item name="days" label="时间窗口（天）" rules={[{ required: true }]}>
            <InputNumber min={1} max={3650} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="min_support" label="最小共现快照数" rules={[{ required: true }]}>
            <InputNumber min={1} max={1000} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  )
}
