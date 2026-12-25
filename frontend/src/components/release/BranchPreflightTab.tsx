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
  getThirdPartyBranchOverview,
  runThirdPartyBranchPreflight,
  type ThirdPartyBranchInfo,
  type ThirdPartyBranchPreflightResult,
} from '@/services/releaseManagement'
import { formatTimezone } from '@/utils/timezone'
import MarkdownRenderer from '@/components/MarkdownRenderer'
import {
  FindingComponentCell,
  FindingEvidenceView,
  sortPreflightFindings,
} from './PreflightFindingDetail'

const { Text } = Typography

const statusColor: Record<string, string> = {
  pass: 'green',
  warn: 'orange',
  block: 'red',
  unknown: 'default',
}

interface BranchPreflightTabProps {
  workflowId?: number
  branch?: string
  branches: ThirdPartyBranchInfo[]
  branchSource: string
}

export default function BranchPreflightTab({
  workflowId,
  branch,
  branches,
  branchSource,
}: BranchPreflightTabProps) {
  const [loadingOverview, setLoadingOverview] = useState(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<ThirdPartyBranchPreflightResult | null>(null)

  const loadOverview = useCallback(async (wfId: number, targetBranch: string) => {
    setLoadingOverview(true)
    try {
      const data = await getThirdPartyBranchOverview(wfId, targetBranch)
      setResult(data)
    } catch {
      setResult(null)
      message.error('加载分支概览失败')
    } finally {
      setLoadingOverview(false)
    }
  }, [])

  useEffect(() => {
    if (workflowId && branch) {
      loadOverview(workflowId, branch)
    } else {
      setResult(null)
    }
  }, [workflowId, branch, loadOverview])

  const handleRun = async (refresh = false) => {
    if (!workflowId || !branch) return
    setRunning(true)
    try {
      const data = await runThirdPartyBranchPreflight(workflowId, branch, refresh)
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
  const findings = sortPreflightFindings(
    (preflight?.findings || []).filter((f) => f.status !== 'pass' && f.status !== 'not_applicable'),
  )
  const status = preflight?.summary?.status || preflight?.status
  const branchNames = new Set(branches.map((item) => item.name))

  return (
    <div>
      <Card bordered={false} style={{ marginBottom: 16 }}>
        <Space wrap size={12}>
          <Button
            type="primary"
            icon={<ThunderboltOutlined />}
            loading={running}
            disabled={!workflowId || !branch}
            onClick={() => handleRun(false)}
          >
            开始提前预检
          </Button>
          <Button
            icon={<ReloadOutlined />}
            loading={running}
            disabled={!workflowId || !branch}
            onClick={() => handleRun(true)}
          >
            强制重新采集并预检
          </Button>
          <Text type="secondary">
            当前上下文：{workflowId ? `工作流 #${workflowId}` : '未选择工作流'}
            {branch ? ` / ${branch}` : ' / 未选择分支'}
          </Text>
        </Space>
        <div style={{ marginTop: 12 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            切换上方的工作流与分支后会自动加载概览；点击按钮才会读取 GitHub 并采集最新提交。
            {branchSource === 'observed' && ' 当前分支列表来自已同步执行（GitHub 不可用）。'}
            {branch && branches.length > 0 && !branchNames.has(branch) && ' 当前分支不在 GitHub 分支列表中。'}
          </Text>
        </div>
      </Card>

      {!result ? (
        <Card bordered={false} loading={loadingOverview}>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              workflowId && branch
                ? '暂无该分支的概览数据'
                : '请先在上方选择工作流与分支'
            }
          />
        </Card>
      ) : (
        <div>
          {result.notice && (
            <Alert type="warning" showIcon style={{ marginBottom: 16 }} message={result.notice} />
          )}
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
              <Descriptions.Item label="数据来源">
                {result.source === 'observed' ? (
                  <Tag color="orange">已观测层（GitHub 不可用）</Tag>
                ) : (
                  <Tag color="blue">GitHub 分支最新提交</Tag>
                )}
              </Descriptions.Item>
              <Descriptions.Item label="分支">{result.branch}</Descriptions.Item>
              <Descriptions.Item label="提交">
                {result.head ? (
                  <Space size={6}>
                    {result.head.url ? (
                      <a
                        href={result.head.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`在 GitHub 查看提交 ${result.head.sha}`}
                      >
                        <code>{result.head.short_sha}</code>
                      </a>
                    ) : (
                      <code>{result.head.short_sha}</code>
                    )}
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
                {result.head?.message ? (
                  <div
                    style={{
                      maxHeight: 380,
                      overflowY: 'auto',
                      padding: '8px 12px',
                      border: '1px solid #f0f0f0',
                      borderRadius: 8,
                      background: '#fff',
                    }}
                  >
                    <MarkdownRenderer content={result.head.message} />
                  </div>
                ) : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="提交时间">
                {result.head?.date ? formatTimezone(result.head.date) : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="快照">
                {result.snapshots} 个阶段
                {(result.collected ?? 0) > 0 && (
                  <Tag color="green" style={{ marginLeft: 8 }}>本次采集 {result.collected}</Tag>
                )}
              </Descriptions.Item>
            </Descriptions>
            {result.observed_run && (
              <div style={{ marginTop: 8 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  该分支最近一次构建执行 #{result.observed_run.github_run_id}
                  （{result.observed_run.status}，
                  {result.observed_run.created_at ? formatTimezone(result.observed_run.created_at) : '—'}），
                  可到「发布件体检」查看实测结果。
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
                expandable={{
                  rowExpandable: (row) => !!row.evidence && Object.keys(row.evidence).length > 0,
                  expandedRowRender: (row) => <FindingEvidenceView evidence={row.evidence} />,
                }}
                columns={[
                  {
                    title: '组件',
                    width: 240,
                    render: (_: unknown, r) => <FindingComponentCell finding={r} />,
                  },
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
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="该提交尚无预检结论，点击「开始提前预检」生成"
                />
              </Card>
            )
          )}
        </div>
      )}
    </div>
  )
}
