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
  Switch,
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
  scanThirdPartyBranchPrs,
  type ThirdPartyBranchInfo,
  type ThirdPartyPrCandidate,
  type ThirdPartyBranchPreflightResult,
} from '@/services/releaseManagement'
import { formatTimezone } from '@/utils/timezone'
import MarkdownRenderer from '@/components/MarkdownRenderer'
import {
  FindingComponentCell,
  FindingEvidenceView,
  sortPreflightFindings,
} from './PreflightFindingDetail'
import { LoadingState } from '../LoadingFeedback'
import { SegmentedRatioBar } from '../charts/primitives'
import { useChartPalette } from '../../utils/chartPalette'

const { Text } = Typography

const statusColor: Record<string, string> = {
  pass: 'green',
  warn: 'orange',
  block: 'red',
  unknown: 'default',
}

const PR_PREFLIGHT_RANK: Record<string, number> = {
  block: 0,
  warn: 1,
  info: 2,
  pass: 3,
}

function sortPrCandidates(items: ThirdPartyPrCandidate[]): ThirdPartyPrCandidate[] {
  return [...items].sort((a, b) => {
    if (a.error && !b.error) return 1
    if (b.error && !a.error) return -1
    if (a.error && b.error) return 0
    const aRank = a.preflight
      ? (PR_PREFLIGHT_RANK[a.preflight.status] ?? 4)
      : 5
    const bRank = b.preflight
      ? (PR_PREFLIGHT_RANK[b.preflight.status] ?? 4)
      : 5
    if (aRank !== bRank) return aRank - bRank
    return String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
  })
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
  const chartPalette = useChartPalette()
  const [loadingOverview, setLoadingOverview] = useState(false)
  const [running, setRunning] = useState(false)
  const [prScanning, setPrScanning] = useState(false)
  const [includeMerged, setIncludeMerged] = useState(false)
  const [notifyOnScan, setNotifyOnScan] = useState(false)
  const [result, setResult] = useState<ThirdPartyBranchPreflightResult | null>(null)

  const loadOverview = useCallback(async (wfId: number, targetBranch: string) => {
    setLoadingOverview(true)
    setIncludeMerged(false)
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

  const handleScanPrs = async () => {
    if (!workflowId || !branch) return
    setPrScanning(true)
    try {
      const data = await scanThirdPartyBranchPrs(
        workflowId,
        branch,
        includeMerged,
        1,
        notifyOnScan,
        notifyOnScan,
      )
      setResult((prev) => (
        prev ? { ...prev, pr_candidates: data.candidates } : prev
      ))
      if (data.error) {
        message.warning(data.error)
      } else {
        message.success(`已完成 ${data.candidates.length} 个关联 PR 筛查`)
      }
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '关联 PR 筛查失败')
    } finally {
      setPrScanning(false)
    }
  }

  const preflight = result?.preflight
  const findings = sortPreflightFindings(
    (preflight?.findings || []).filter((f) => f.status !== 'pass' && f.status !== 'not_applicable'),
  )
  const status = preflight?.summary?.status || preflight?.status
  const branchNames = new Set(branches.map((item) => item.name))

  return (
    <div className="ws-stack">
      <Card variant="borderless">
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
        <Card variant="borderless">
          {loadingOverview ? (
            <LoadingState label="正在加载分支概览…" layout="section" />
          ) : (
            <div className="ws-empty-state">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  workflowId && branch
                    ? '暂无该分支的概览数据'
                    : '请先在上方选择工作流与分支'
                }
              />
            </div>
          )}
        </Card>
      ) : (
        <div className="ws-stack">
          {result.notice && (
            <Alert type="warning" showIcon message={result.notice} />
          )}
          {result.error && (
            <Alert type="warning" showIcon message={result.error} />
          )}

          <Card
            variant="borderless"
            size="small"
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
                      borderInlineStart: '2px solid var(--hairline, var(--border-subtle))',
                      background: 'transparent',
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

          <Card
            variant="borderless"
            size="small"
            title="分支关联 PR 风险筛查"
            extra={
              <Space>
                <Text type="secondary" style={{ fontSize: 12 }}>包含近 1 天已合入</Text>
                <Switch
                  size="small"
                  checked={includeMerged}
                  onChange={setIncludeMerged}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>生成通知与 Check</Text>
                <Switch
                  size="small"
                  checked={notifyOnScan}
                  onChange={setNotifyOnScan}
                />
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={prScanning}
                  disabled={!workflowId || !branch}
                  onClick={handleScanPrs}
                >
                  筛查 PR
                </Button>
              </Space>
            }
          >
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
              默认只筛查以当前分支为 base 的待合入 PR；开启“包含近 1 天已合入”后追加近 24 小时已合入 PR。筛查会读取对应提交的依赖快照并执行预检。
            </Text>
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="分支关联 PR 风险筛查表">
              <Table
                size="small"
                rowKey={(record) => `${record.number}-${record.target_sha}`}
                dataSource={sortPrCandidates(result.pr_candidates || [])}
                pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                locale={{ emptyText: '暂无关联 PR' }}
                scroll={{ x: 'max-content' }}
                expandable={{
                  rowExpandable: (record) => (record.preflight?.findings?.length || 0) > 0,
                  expandedRowRender: (record) => (
                    <div style={{ width: '100%' }}>
                      {(record.preflight?.findings || []).map((finding, index) => (
                        <div key={index} className="release-hairline-row">
                          <Space wrap size={6}>
                            <Tag
                              color={
                                finding.severity === 'block'
                                  ? 'red'
                                  : finding.severity === 'warn'
                                    ? 'orange'
                                    : 'blue'
                              }
                            >
                              {finding.severity || finding.status || 'info'}
                            </Tag>
                            <FindingComponentCell finding={finding} />
                            <Text style={{ fontSize: 13 }}>{finding.message || '—'}</Text>
                          </Space>
                          <div style={{ marginTop: 6 }}>
                            <FindingEvidenceView evidence={finding.evidence} />
                          </div>
                        </div>
                      ))}
                    </div>
                  ),
                }}
              columns={[
                {
                  title: 'PR',
                  width: 300,
                  render: (_: unknown, record: ThirdPartyPrCandidate) => (
                    <Space direction="vertical" size={2}>
                      <a
                        href={record.url || '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        #{record.number} {record.title}
                      </a>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {record.author || '—'}
                      </Text>
                    </Space>
                  ),
                },
                {
                  title: '状态',
                  width: 80,
                  render: (_: unknown, record: ThirdPartyPrCandidate) => (
                    record.state === 'merged'
                      ? <Tag color="green">已合入</Tag>
                      : <Tag color="orange">待合入</Tag>
                  ),
                },
                {
                  title: '分支',
                  width: 180,
                  render: (_: unknown, record: ThirdPartyPrCandidate) => (
                    <Text style={{ fontSize: 12 }}>
                      {record.head_branch || '—'} → {record.base_branch || result.branch}
                    </Text>
                  ),
                },
                {
                  title: '提交',
                  width: 100,
                  render: (_: unknown, record: ThirdPartyPrCandidate) => (
                    record.commit_url
                      ? (
                        <a href={record.commit_url} target="_blank" rel="noopener noreferrer">
                          <code>{record.target_short_sha || '—'}</code>
                        </a>
                      )
                      : <code>{record.target_short_sha || '—'}</code>
                  ),
                },
                {
                  title: '快照',
                  width: 70,
                  render: (_: unknown, record: ThirdPartyPrCandidate) => record.snapshots,
                },
                {
                  title: '预检',
                  width: 150,
                  render: (_: unknown, record: ThirdPartyPrCandidate) => {
                    if (record.error) {
                      return <Text type="warning" style={{ fontSize: 12 }}>{record.error}</Text>
                    }
                    if (!record.preflight) {
                      return <Text type="secondary">未检测</Text>
                    }
                    const prStatus = record.preflight.status || 'unknown'
                    return (
                      <Space size={4} wrap>
                        <Tag color={statusColor[prStatus] || 'default'}>{prStatus}</Tag>
                        {(record.preflight.summary.warn ?? 0) > 0 && (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            warn {record.preflight.summary.warn}
                          </Text>
                        )}
                        {(record.preflight.summary.block ?? 0) > 0 && (
                          <Text type="danger" style={{ fontSize: 12 }}>
                            block {record.preflight.summary.block}
                          </Text>
                        )}
                      </Space>
                    )
                  },
                },
                {
                  title: '风险项',
                  render: (_: unknown, record: ThirdPartyPrCandidate) => {
                    const findings = record.preflight?.findings || []
                    if (findings.length === 0) {
                      return <Text type="secondary">—</Text>
                    }
                    const first = findings[0]
                    const text = first.message || first.rule_name || '存在预检风险'
                    return (
                      <span title={text} style={{ fontSize: 12 }}>
                        {text}
                        {findings.length > 1 ? ` 等 ${findings.length} 项` : ''}
                      </span>
                    )
                  },
                },
              ]}
            />
            </div>
          </Card>

          {preflight ? (
            <Card
              variant="borderless"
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
              {(() => {
                const blockCount = preflight.summary?.block ?? 0
                const warnCount = preflight.summary?.warn ?? 0
                const infoCount = preflight.summary?.info ?? 0
                const passCount = preflight.summary?.pass ?? 0
                const totalSummaryCount = blockCount + warnCount + infoCount + passCount
                const verdictSegments = [
                  { key: 'pass', label: '通过', value: passCount, color: chartPalette.success, tone: 'success' },
                  { key: 'info', label: '提示', value: infoCount, color: chartPalette.info, tone: 'info' },
                  { key: 'warn', label: '告警', value: warnCount, color: chartPalette.warning, tone: 'warning' },
                  { key: 'block', label: '阻断', value: blockCount, color: chartPalette.danger, tone: 'danger' },
                ]
                return (
                  <>
                    <Row gutter={16} style={{ marginBottom: totalSummaryCount > 0 ? 12 : 16 }}>
                      <Col xs={12} md={6}>
                        <Statistic
                          title="阻断"
                          value={blockCount}
                          valueStyle={{
                            color: blockCount > 0 ? 'var(--danger-fill)' : 'var(--text-primary)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        />
                      </Col>
                      <Col xs={12} md={6}>
                        <Statistic
                          title="告警"
                          value={warnCount}
                          valueStyle={{
                            color: warnCount > 0 ? 'var(--warning-fill)' : 'var(--text-primary)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        />
                      </Col>
                      <Col xs={12} md={6}>
                        <Statistic
                          title="提示"
                          value={infoCount}
                          valueStyle={{ color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}
                        />
                      </Col>
                      <Col xs={12} md={6}>
                        <Statistic
                          title="通过"
                          value={passCount}
                          valueStyle={{
                            color: passCount > 0 && blockCount === 0 ? 'var(--success-fill)' : 'var(--text-primary)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        />
                      </Col>
                    </Row>
                    {totalSummaryCount > 0 && (
                      <div style={{ marginBottom: 16 }}>
                        <SegmentedRatioBar
                          segments={verdictSegments}
                          height={20}
                          ariaLabel="提前预检结果分布"
                        />
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', marginTop: 6, fontSize: 12, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                          <span style={{ color: 'var(--text-tertiary)' }}>共 {totalSummaryCount} 项检查</span>
                          {verdictSegments.filter((seg) => seg.value > 0).map((seg) => (
                            <span key={seg.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <span style={{ width: 8, height: 8, borderRadius: 2, background: seg.color, flex: 'none' }} />
                              <span>{seg.label} {seg.value} ({((seg.value / totalSummaryCount) * 100).toFixed(1)}%)</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )
              })()}
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="提前预检风险项表">
                <Table
                  size="small"
                  rowKey={(_, index) => String(index)}
                  dataSource={findings}
                  pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                  scroll={{ x: 'max-content' }}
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
              </div>
            </Card>
          ) : (
            !result.error && (
              <Card variant="borderless">
                <div className="ws-empty-state">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="该提交尚无预检结论，点击「开始提前预检」生成"
                  />
                </div>
              </Card>
            )
          )}
        </div>
      )}
    </div>
  )
}
