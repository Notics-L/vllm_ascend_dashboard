import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Modal,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import type { TableColumnsType } from 'antd'
import { PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons'
import {
  listPreflights,
  runPreflight,
} from '../../services/releaseManagement'
import type {
  CompatFinding,
  PreflightResult,
  PreflightStatus,
} from '../../services/releaseManagement'

const { Text, Paragraph } = Typography

const STATUS_META: Record<PreflightStatus, { type: 'success' | 'warning' | 'error'; label: string }> = {
  pass: { type: 'success', label: '通过' },
  warn: { type: 'warning', label: '警告' },
  block: { type: 'error', label: '高风险' },
}

const FINDING_TAG: Record<string, string> = {
  violation: 'red',
  warning: 'orange',
  unknown: 'blue',
  pass: 'green',
  not_applicable: 'default',
}

const FINDING_LABEL: Record<string, string> = {
  violation: '冲突',
  warning: '警告',
  unknown: '未知',
  pass: '通过',
  not_applicable: '不适用',
}

const SEVERITY_TAG: Record<string, string> = {
  block: 'red',
  warn: 'orange',
  info: 'blue',
}

export interface CompatPreflightCardProps {
  runId?: number
  commitSha?: string | null
}

export default function CompatPreflightCard({ runId, commitSha }: CompatPreflightCardProps) {
  const [loading, setLoading] = useState(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<PreflightResult | null>(null)
  const [envOpen, setEnvOpen] = useState(false)
  const [envText, setEnvText] = useState('')
  const [showAll, setShowAll] = useState(false)

  const loadLatest = useCallback(async () => {
    if (!runId) {
      setResult(null)
      return
    }
    setLoading(true)
    try {
      const items = await listPreflights({ run_id: runId, limit: 1 })
      setResult(items[0] || null)
    } catch {
      setResult(null)
    } finally {
      setLoading(false)
    }
  }, [runId])

  useEffect(() => {
    void loadLatest()
  }, [loadLatest])

  const handleRun = async () => {
    if (!runId) return
    let envContext: Record<string, unknown> | undefined
    if (envText.trim()) {
      try {
        envContext = JSON.parse(envText)
      } catch {
        message.error('环境覆盖必须是合法 JSON')
        return
      }
    }
    setRunning(true)
    try {
      const data = await runPreflight({ run_id: runId, env_context: envContext })
      setResult(data)
      setEnvOpen(false)
      message.success('预检完成')
    } catch {
      message.error('预检执行失败')
    } finally {
      setRunning(false)
    }
  }

  const meta = STATUS_META[result?.status ?? 'pass']
  const allFindings = result?.findings || []
  const findings = allFindings.filter(
    (f) => f.status !== 'pass' && f.status !== 'not_applicable',
  )
  const displayedFindings = showAll ? allFindings : findings
  const totalCount = result
    ? result.block_count + result.warn_count + result.info_count + result.pass_count
    : 0

  const columns: TableColumnsType<CompatFinding> = [
    {
      title: '规则',
      dataIndex: 'rule_name',
      key: 'rule_name',
      width: 200,
      render: (value: string | null, row) =>
        value ? <Text code>{value}</Text> : <Text type="secondary">规则 #{row.rule_id ?? '—'}</Text>,
    },
    {
      title: '组件',
      key: 'component',
      width: 200,
      render: (_, row) => (
        <Space size={4}>
          <Tag>{row.left_component || '—'}</Tag>
          <Text type="secondary">↔</Text>
          <Tag>{row.right_component || '—'}</Tag>
        </Space>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (value: string) => <Tag color={FINDING_TAG[value]}>{FINDING_LABEL[value] || value}</Tag>,
    },
    {
      title: '级别',
      dataIndex: 'severity',
      key: 'severity',
      width: 80,
      render: (value: string) => <Tag color={SEVERITY_TAG[value]}>{value}</Tag>,
    },
    {
      title: '阶段',
      key: 'phase',
      width: 120,
      render: (_, row) => {
        const phases = row.phases?.length ? row.phases : row.phase ? [row.phase] : []
        return phases.length
          ? phases.map((p) => <Tag key={p}>{p}</Tag>)
          : <Text type="secondary">—</Text>
      },
    },
    {
      title: '说明',
      dataIndex: 'message',
      key: 'message',
      render: (value: string | null) => value || '—',
    },
  ]

  return (
    <Card
      bordered={false}
      size="small"
      style={{ marginBottom: 16 }}
      title="配套预检"
      extra={
        <Space>
          <Button size="small" icon={<ReloadOutlined />} onClick={loadLatest} disabled={!runId}>
            刷新
          </Button>
          <Button size="small" onClick={() => setEnvOpen(true)} disabled={!runId}>
            环境覆盖
          </Button>
          <Button
            size="small"
            type="primary"
            icon={<PlayCircleOutlined />}
            loading={running}
            onClick={handleRun}
            disabled={!runId}
          >
            运行预检
          </Button>
        </Space>
      }
    >
      <Spin spinning={loading}>
        {!runId ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请选择构建执行" />
        ) : !result ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无预检结果，点击“运行预检”生成"
          />
        ) : (
          <>
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message="预检说明"
              description="预检 = 用【当前规则库】对这次已执行构建的快照做配套重放校验，不重新执行构建。适合：规则更新后复核历史构建、或对同一 commit 的 PR 做合入前门禁。下方列出命中的规则与结论。"
            />
            <Alert
              type={meta.type}
              showIcon
              style={{ marginBottom: 12 }}
              message={
                <Space wrap>
                  <Text strong>{meta.label}</Text>
                  <Text type="secondary">已按 {totalCount} 条规则校验</Text>
                  <Tag color="red">阻断 {result.block_count}</Tag>
                  <Tag color="orange">警告 {result.warn_count}</Tag>
                  <Tag color="blue">提示 {result.info_count}</Tag>
                  <Tag color="green">通过 {result.pass_count}</Tag>
                  <Text type="secondary">
                    {result.commit_sha?.slice(0, 8)} · {result.created_at || ''}
                  </Text>
                </Space>
              }
            />
            {Object.keys(result.phase_summary || {}).length > 0 && (
              <Space wrap style={{ marginBottom: 12 }}>
                {Object.entries(result.phase_summary).map(([phase, summary]) => (
                  <Tooltip key={phase} title={JSON.stringify(summary)}>
                    <Tag color={STATUS_META[(summary.status as PreflightStatus) || 'pass']?.type === 'success' ? 'green' : summary.status === 'warn' ? 'orange' : 'red'}>
                      {phase}: {summary.status}
                    </Tag>
                  </Tooltip>
                ))}
              </Space>
            )}
            <Space align="center" style={{ marginBottom: 12 }}>
              <Switch size="small" checked={showAll} onChange={setShowAll} />
              <Text type="secondary">显示通过/不适用项（共 {allFindings.length} 条规则命中，通过 {result.pass_count}）</Text>
            </Space>
            {displayedFindings.length === 0 ? (
              <Alert
                type="success"
                showIcon
                message={`已按 ${totalCount} 条规则校验当前快照，未发现配套冲突`}
                description="可通过上方开关查看每条规则的校验结论。"
              />
            ) : (
              <Table
                rowKey={(row, index) => `${row.rule_id}-${row.left_component}-${row.right_component}-${index}`}
                size="small"
                columns={columns}
                dataSource={displayedFindings}
                pagination={false}
                scroll={{ x: 900 }}
                expandable={{
                  expandedRowRender: (row) => (
                    <Paragraph style={{ margin: 0 }}>
                      <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                        {JSON.stringify(row.evidence || {}, null, 2)}
                      </pre>
                    </Paragraph>
                  ),
                }}
              />
            )}
          </>
        )}
      </Spin>

      <Modal
        title="环境覆盖（可选）"
        open={envOpen}
        onOk={handleRun}
        confirmLoading={running}
        onCancel={() => setEnvOpen(false)}
        okText="运行预检"
        cancelText="取消"
      >
        <Paragraph type="secondary">
          留空则使用快照推导的环境。输入 JSON，例如
          <Text code>{'{"python":"3.11.9","arch":"aarch64","device":"npu"}'}</Text>
        </Paragraph>
        <Input.TextArea
          rows={6}
          value={envText}
          onChange={(e) => setEnvText(e.target.value)}
          placeholder='{"python":"3.11.9","arch":"aarch64","device":"npu"}'
        />
        {commitSha && (
          <Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
            当前 commit：<Text code>{commitSha.slice(0, 8)}</Text>
          </Paragraph>
        )}
      </Modal>
    </Card>
  )
}
