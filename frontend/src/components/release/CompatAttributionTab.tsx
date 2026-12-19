import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  Divider,
  Empty,
  Input,
  message,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd'
import type { TableColumnsType } from 'antd'
import { DownOutlined, ReloadOutlined, RobotOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons'
import {
  explainAttribution,
  getAttributionExplanation,
  getRunAttribution,
  getThirdPartyRuns,
  listWorkflows,
  recomputeAttribution,
  type AttributionFinding,
  type LLMAnalysis,
  type ThirdPartyRunItem,
} from '@/services/releaseManagement.ts'
import { formatTimezone } from '@/utils/timezone'
import RunPickerModal from './RunPickerModal'

const { Text, Paragraph } = Typography

const VERDICT_META: Record<string, { color: string; label: string }> = {
  confirmed: { color: 'red', label: '已确认' },
  likely: { color: 'orange', label: '很可能' },
  candidate: { color: 'blue', label: '候选' },
  insufficient: { color: 'default', label: '证据不足' },
}

function VerdictTag({ value }: { value: string }) {
  const info = VERDICT_META[value] || { color: 'default', label: value }
  return <Tag color={info.color}>{info.label}</Tag>
}

function joinNames(values?: unknown): string {
  if (!Array.isArray(values) || values.length === 0) return '—'
  return values.map((item) => String(item)).join('、')
}

export default function CompatAttributionTab() {
  const [workflows, setWorkflows] = useState<Array<{ value: number; label: string }>>([])
  const [workflowId, setWorkflowId] = useState<number | undefined>()
  const [runs, setRuns] = useState<ThirdPartyRunItem[]>([])
  const [runId, setRunId] = useState<number | undefined>()
  const [runPickerOpen, setRunPickerOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiAttr, setAiAttr] = useState<AttributionFinding | null>(null)
  const [aiResult, setAiResult] = useState<LLMAnalysis | null>(null)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiGenerating, setAiGenerating] = useState(false)
  const [rows, setRows] = useState<AttributionFinding[]>([])
  const [loading, setLoading] = useState(false)
  const [runsLoading, setRunsLoading] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [includeGithub, setIncludeGithub] = useState(true)
  const [logText, setLogText] = useState('')

  useEffect(() => {
    listWorkflows()
      .then((items) =>
        setWorkflows(items.map((item) => ({ value: item.id, label: item.workflow_name }))),
      )
      .catch(() => setWorkflows([]))
  }, [])

  useEffect(() => {
    if (!workflowId) {
      setRuns([])
      setRunId(undefined)
      return
    }
    setRunsLoading(true)
    getThirdPartyRuns(workflowId, 50)
      .then((items) => setRuns(items))
      .catch(() => setRuns([]))
      .finally(() => setRunsLoading(false))
    setRunId(undefined)
    setRows([])
  }, [workflowId])

  const load = useCallback(async () => {
    if (!runId) {
      message.warning('请选择构建执行')
      return
    }
    setLoading(true)
    try {
      setRows(await getRunAttribution(runId))
    } catch {
      message.error('查询溯源结果失败')
    } finally {
      setLoading(false)
    }
  }, [runId])

  const handleRecompute = async () => {
    if (!runId) return
    setLoading(true)
    try {
      const result = await recomputeAttribution(runId, {
        include_github: includeGithub,
        log_text: logText.trim() || undefined,
      })
      setRows(result)
      setModalOpen(false)
      message.success(`溯源完成，共 ${result.length} 条`)
    } catch {
      message.error('溯源计算失败')
    } finally {
      setLoading(false)
    }
  }

  const openAI = async (row: AttributionFinding) => {
    setAiAttr(row)
    setAiOpen(true)
    setAiResult(null)
    setAiLoading(true)
    try {
      setAiResult(await getAttributionExplanation(row.id))
    } catch {
      setAiResult(null)
    } finally {
      setAiLoading(false)
    }
  }

  const generateAI = async () => {
    if (!aiAttr) return
    setAiGenerating(true)
    try {
      setAiResult(await explainAttribution(aiAttr.id))
      message.success('AI 解释已生成')
    } catch {
      message.error('生成失败，请检查 LLM Provider 配置或稍后重试')
    } finally {
      setAiGenerating(false)
    }
  }

  const columns: TableColumnsType<AttributionFinding> = [
    {
      title: '结论',
      dataIndex: 'verdict',
      key: 'verdict',
      width: 100,
      render: (value: string) => <VerdictTag value={value} />,
    },
    {
      title: '组件',
      dataIndex: 'component_name',
      key: 'component_name',
      width: 140,
      render: (value: string | null) => (value ? <Tag>{value}</Tag> : '—'),
    },
    {
      title: '置信度',
      dataIndex: 'confidence',
      key: 'confidence',
      width: 90,
      render: (value: number | null) => (value == null ? '—' : value.toFixed(2)),
    },
    {
      title: '原因',
      dataIndex: 'verdict_reason',
      key: 'verdict_reason',
      ellipsis: true,
      render: (value: string | null) => value || '—',
    },
    {
      title: '作者',
      dataIndex: 'authors',
      key: 'authors',
      width: 140,
      render: (value: string[]) => joinNames(value),
    },
    {
      title: '评审人',
      dataIndex: 'reviewers',
      key: 'reviewers',
      width: 140,
      render: (value: string[]) => joinNames(value),
    },
    {
      title: '候选 PR',
      dataIndex: 'candidate_prs',
      key: 'candidate_prs',
      width: 180,
      render: (value: Array<Record<string, unknown>>) =>
        value?.length
          ? value.map((pr, index) => <Tag key={index} color="geekblue">#{String(pr.number)}</Tag>)
          : '—',
    },
    {
      title: 'AI',
      key: 'ai',
      width: 90,
      render: (_, row) => (
        <Button size="small" type="link" icon={<RobotOutlined />} onClick={() => openAI(row)}>
          解释
        </Button>
      ),
    },
    {
      title: '时间',
      dataIndex: 'generated_at',
      key: 'generated_at',
      width: 170,
      render: (value: string | null) => (value ? formatTimezone(value) : '—'),
    },
  ]

  const counts = rows.reduce<Record<string, number>>((acc, row) => {
    acc[row.verdict] = (acc[row.verdict] || 0) + 1
    return acc
  }, {})

  return (
    <Card bordered={false} size="small">
      <Row gutter={[12, 12]} align="middle" style={{ marginBottom: 16 }}>
        <Col>
          <Select
            placeholder="选择工作流"
            style={{ width: 220 }}
            showSearch
            optionFilterProp="label"
            value={workflowId}
            onChange={setWorkflowId}
            options={workflows}
          />
        </Col>
        <Col>
          <Button
            icon={<DownOutlined />}
            loading={runsLoading}
            disabled={!workflowId}
            onClick={() => setRunPickerOpen(true)}
            style={{ width: 360, textAlign: 'left' }}
          >
            {(() => {
              const selected = runs.find((run) => run.id === runId)
              return selected
                ? `#${selected.id} · ${selected.status} · ${(selected.commit_sha || '').slice(0, 8)} · ${selected.branch || ''}`
                : '选择构建执行'
            })()}
          </Button>
        </Col>
        <Col>
          <Space>
            <Button icon={<SearchOutlined />} loading={loading} onClick={load} disabled={!runId}>
              查询
            </Button>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={() => setModalOpen(true)}
              disabled={!runId}
            >
              重新计算
            </Button>
          </Space>
        </Col>
      </Row>

      {rows.length > 0 && (
        <Alert
          type={counts.confirmed || counts.likely ? 'error' : 'info'}
          showIcon
          style={{ marginBottom: 12 }}
          message={
            <Space wrap>
              <Text strong>共 {rows.length} 条</Text>
              {Object.entries(counts).map(([verdict, count]) => (
                <Tag key={verdict} color={VERDICT_META[verdict]?.color || 'default'}>
                  {VERDICT_META[verdict]?.label || verdict} {count}
                </Tag>
              ))}
            </Space>
          }
        />
      )}

      {rows.length === 0 && !loading ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无溯源结果，选择执行后点击“查询”或“重新计算”"
        />
      ) : (
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 1200 }}
          expandable={{
            expandedRowRender: (row) => (
              <Space direction="vertical" size={8} style={{ width: '100%' }}>
                <div>
                  <Text strong>证据</Text>
                  <Paragraph style={{ margin: 0 }}>
                    <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                      {JSON.stringify(row.evidence || {}, null, 2)}
                    </pre>
                  </Paragraph>
                </div>
                <div>
                  <Text strong>反证</Text>
                  <Paragraph style={{ margin: 0 }}>
                    {row.counter_evidence?.length ? row.counter_evidence.join('、') : '无'}
                  </Paragraph>
                </div>
                <div>
                  <Text strong>候选提交</Text>
                  <Paragraph style={{ margin: 0 }}>
                    {row.candidate_commits?.length
                      ? row.candidate_commits
                          .map((commit) => String(commit.sha || '').slice(0, 8))
                          .join('、')
                      : '无'}
                  </Paragraph>
                </div>
              </Space>
            ),
          }}
        />
      )}

      <Modal
        title="重新计算溯源"
        open={modalOpen}
        onOk={handleRecompute}
        confirmLoading={loading}
        onCancel={() => setModalOpen(false)}
        okText="开始计算"
        cancelText="取消"
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space>
            <Text>关联 GitHub（候选 commit / PR / 作者）</Text>
            <Switch checked={includeGithub} onChange={setIncludeGithub} />
          </Space>
          <div>
            <Text type="secondary">失败日志片段（可选，用于识别配套失败特征）</Text>
            <Input.TextArea
              rows={6}
              value={logText}
              onChange={(event) => setLogText(event.target.value)}
              placeholder="粘贴包含 No matching distribution / undefined symbol 等错误的日志片段"
            />
          </div>
        </Space>
      </Modal>
      <Modal
        title={`AI 解释${aiAttr?.component_name ? ` · ${aiAttr.component_name}` : ''}`}
        open={aiOpen}
        onCancel={() => setAiOpen(false)}
        footer={null}
        width={760}
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space>
            <Button
              type="primary"
              icon={<RobotOutlined />}
              loading={aiGenerating}
              onClick={generateAI}
              disabled={aiLoading}
            >
              {aiResult ? '重新生成' : '生成解释'}
            </Button>
            {aiResult?.model && <Text type="secondary">模型：{aiResult.model}</Text>}
          </Space>
          {aiLoading ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="加载中" />
          ) : !aiResult ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="暂无 AI 解释，点击“生成解释”"
            />
          ) : (
            <>
              <Alert
                type={
                  aiResult.content.evidence_sufficiency === 'insufficient'
                    ? 'warning'
                    : aiResult.content.evidence_sufficiency === 'sufficient'
                      ? 'success'
                      : 'info'
                }
                showIcon
                message={
                  <Space wrap>
                    <Text strong>{aiResult.content.summary}</Text>
                    <Tag color="blue">置信度 {aiResult.content.confidence.toFixed(2)}</Tag>
                    <Tag>{aiResult.content.evidence_sufficiency}</Tag>
                  </Space>
                }
                description={aiResult.content.root_cause}
              />
              {aiResult.content.recommendations?.length > 0 && (
                <div>
                  <Text strong>修复建议</Text>
                  <ul style={{ margin: '4px 0 0 20px' }}>
                    {aiResult.content.recommendations.map((item, index) => (
                      <li key={index}>
                        <Tag color="red">{item.priority}</Tag>
                        {item.action}
                        {item.rationale ? <Text type="secondary">（{item.rationale}）</Text> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {aiResult.content.supporting_evidence?.length > 0 && (
                <div>
                  <Text strong>支持证据</Text>
                  <ul style={{ margin: '4px 0 0 20px' }}>
                    {aiResult.content.supporting_evidence.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {aiResult.content.counter_evidence?.length > 0 && (
                <div>
                  <Text strong>反证</Text>
                  <ul style={{ margin: '4px 0 0 20px' }}>
                    {aiResult.content.counter_evidence.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {aiResult.content.missing_evidence?.length > 0 && (
                <div>
                  <Text strong>仍需补充证据</Text>
                  <ul style={{ margin: '4px 0 0 20px' }}>
                    {aiResult.content.missing_evidence.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              <Divider style={{ margin: '4px 0' }} />
              <Text type="secondary">{aiResult.content.disclaimer}</Text>
            </>
          )}
        </Space>
      </Modal>

      <RunPickerModal
        open={runPickerOpen}
        runs={runs}
        loading={runsLoading}
        selectedRunId={runId}
        emptyText={workflowId ? '该工作流暂无可选构建执行' : '请先选择工作流'}
        onClose={() => setRunPickerOpen(false)}
        onSelect={(record) => { setRunId(record.id); setRunPickerOpen(false) }}
        onRefresh={() => {
          if (workflowId) {
            setRunsLoading(true)
            getThirdPartyRuns(workflowId, 50)
              .then((items) => setRuns(items))
              .catch(() => setRuns([]))
              .finally(() => setRunsLoading(false))
          }
        }}
      />

    </Card>
  )
}
