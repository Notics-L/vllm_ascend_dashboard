import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  message,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd'
import {
  BranchesOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'

import {
  getThirdPartyBranches,
  runThirdPartyBranchPreflight,
  type ThirdPartyBranchInfo,
  type ThirdPartyBranchPreflightResult,
} from '@/services/releaseManagement'
import type { Workflow } from '@/services/releaseManagement'
import { formatTimezone } from '@/utils/timezone'

const { Text } = Typography

const statusColor: Record<string, string> = {
  pass: 'green',
  warn: 'orange',
  block: 'red',
  unknown: 'default',
}

export default function BranchPreflightTab({ workflows }: { workflows: Workflow[] }) {
  const [wfId, setWfId] = useState<number | undefined>()
  const [branches, setBranches] = useState<ThirdPartyBranchInfo[]>([])
  const [branchSource, setBranchSource] = useState<string>('')
  const [branch, setBranch] = useState<string | undefined>()
  const [branchLoading, setBranchLoading] = useState(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<ThirdPartyBranchPreflightResult | null>(null)

  const loadBranches = useCallback(async (workflowId: number) => {
    setBranchLoading(true)
    try {
      const data = await getThirdPartyBranches(workflowId)
      setBranches(data.branches || [])
      setBranchSource(data.source)
      if (data.error && (data.branches || []).length === 0) {
        message.warning(data.error)
      }
      const preferred = (data.branches || []).find((b) => b.name === 'main')
      setBranch(preferred?.name || data.branches?.[0]?.name)
    } catch {
      setBranches([])
      message.error('加载分支失败')
    } finally {
      setBranchLoading(false)
    }
  }, [])

  useEffect(() => {
    if (wfId) {
      setResult(null)
      loadBranches(wfId)
    } else {
      setBranches([])
      setBranch(undefined)
    }
  }, [wfId, loadBranches])

  const handleRun = async (refresh = false) => {
    if (!wfId || !branch) return
    setRunning(true)
    try {
      const data = await runThirdPartyBranchPreflight(wfId, branch, refresh)
      setResult(data)
      if (data.error) {
        message.warning(data.error)
      } else {
        message.success('提前预检完成')
      }
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '提前预检失败')
    } finally {
      setRunning(false)
    }
  }

  const preflight = result?.preflight
  const findings = (preflight?.findings || []).filter((f) => f.status !== 'pass')
  const status = preflight?.summary?.status || preflight?.status

  return (
    <div>
      <Card bordered={false} style={{ marginBottom: 16 }}>
        <Space wrap size={12}>
          <Select
            value={wfId}
            onChange={setWfId}
            style={{ width: 320 }}
            placeholder="选择工作流"
            showSearch
            popupMatchSelectWidth={false}
            filterOption={(input, option) =>
              String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())
            }
            options={workflows.map((w) => ({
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
          <Select
            value={branch}
            onChange={setBranch}
            style={{ width: 220 }}
            placeholder="选择分支"
            showSearch
            loading={branchLoading}
            disabled={!wfId}
            options={branches.map((b) => ({ label: b.name, value: b.name }))}
          />
          <Button
            type="primary"
            icon={<ThunderboltOutlined />}
            loading={running}
            disabled={!wfId || !branch}
            onClick={() => handleRun(false)}
          >
            开始提前预检
          </Button>
          <Button
            icon={<ReloadOutlined />}
            loading={running}
            disabled={!wfId || !branch}
            onClick={() => handleRun(true)}
          >
            强制重新采集并预检
          </Button>
        </Space>
        <div style={{ marginTop: 12 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            不依赖已完成的构建执行：系统直接读取该分支最新提交，采集依赖声明/lock 快照后执行预检。
            {branchSource === 'observed' && ' 当前分支列表来自已同步执行（GitHub 不可用）。'}
          </Text>
        </div>
      </Card>

      {!result ? (
        <Card bordered={false}>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="选择工作流与分支后点击「开始提前预检」"
          />
        </Card>
      ) : (
        <div>
          {result.error && (
            <Alert type="warning" showIcon style={{ marginBottom: 16 }} message={result.error} />
          )}

          <Card
            bordered={false}
            size="small"
            style={{ marginBottom: 16 }}
            title={<span><BranchesOutlined /> 分支最新提交</span>}
          >
            <Descriptions size="small" column={2}>
              <Descriptions.Item label="分支">{result.branch}</Descriptions.Item>
              <Descriptions.Item label="提交">
                {result.head ? (
                  <Space size={6}>
                    <code>{result.head.short_sha}</code>
                    {result.head_is_observed ? (
                      <Tag color="blue">已观测（有构建执行）</Tag>
                    ) : (
                      <Tag color="orange">待检（尚未触发执行）</Tag>
                    )}
                  </Space>
                ) : (
                  '—'
                )}
              </Descriptions.Item>
              <Descriptions.Item label="提交信息" span={2}>
                {result.head?.message || '—'}
              </Descriptions.Item>
              <Descriptions.Item label="提交时间">
                {result.head?.date ? formatTimezone(result.head.date) : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="快照">
                {result.snapshots} 个阶段
                {result.collected > 0 && <Tag color="green" style={{ marginLeft: 8 }}>本次采集 {result.collected}</Tag>}
              </Descriptions.Item>
            </Descriptions>
            {result.observed_run && (
              <div style={{ marginTop: 8 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  该提交已有构建执行 #{result.observed_run.github_run_id}（{result.observed_run.status}，
                  {result.observed_run.created_at ? formatTimezone(result.observed_run.created_at) : '—'}），可到「发布件体检」查看实测结果。
                </Text>
              </div>
            )}
          </Card>

          {preflight ? (
            <Card
              bordered={false}
              size="small"
              title={
                <span>
                  <ThunderboltOutlined /> 提前预检结论
                  <Tag color={statusColor[status || 'unknown'] || 'default'} style={{ marginLeft: 8 }}>
                    {status || 'unknown'}
                  </Tag>
                </span>
              }
              extra={
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {preflight.created_at ? formatTimezone(preflight.created_at) : ''}
                </Text>
              }
            >
              <Row gutter={16} style={{ marginBottom: 16 }}>
                <Col xs={12} md={6}><Statistic title="阻断" value={preflight.summary?.block ?? 0} valueStyle={{ color: '#cf1322' }} /></Col>
                <Col xs={12} md={6}><Statistic title="告警" value={preflight.summary?.warn ?? 0} valueStyle={{ color: '#d46b08' }} /></Col>
                <Col xs={12} md={6}><Statistic title="提示" value={preflight.summary?.info ?? 0} /></Col>
                <Col xs={12} md={6}><Statistic title="通过" value={preflight.summary?.pass ?? 0} valueStyle={{ color: '#389e0d' }} /></Col>
              </Row>
              <Table
                size="small"
                rowKey={(_, index) => String(index)}
                dataSource={findings}
                pagination={false}
                locale={{ emptyText: '未发现阻断/告警项' }}
                columns={[
                  { title: '组件', width: 180, render: (_: unknown, r) => r.left_component || r.right_component || '—' },
                  {
                    title: '级别',
                    width: 90,
                    render: (_: unknown, r) => (
                      <Tag color={r.severity === 'block' || r.status === 'block' ? 'red' : 'orange'}>
                        {r.severity || r.status || 'warn'}
                      </Tag>
                    ),
                  },
                  { title: '说明', render: (_: unknown, r) => r.message || '—' },
                ]}
              />
            </Card>
          ) : (
            !result.error && (
              <Card bordered={false}>
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无预检结论" />
              </Card>
            )
          )}
        </div>
      )}
    </div>
  )
}
