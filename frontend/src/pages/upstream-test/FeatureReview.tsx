import { useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  Row,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd'
import { ArrowLeftOutlined, ExperimentOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'

import {
  getHotFeatures,
  reviewFeature,
  type FeatureReviewCase,
} from '../../services/upstreamTest'
import './upstream-test.css'

const { Text, Title, Paragraph } = Typography

const STATUS_META: Record<string, { label: string; color: string }> = {
  passed: { label: '通过', color: 'success' },
  failed: { label: '失败', color: 'error' },
  skipped: { label: '跳过', color: 'default' },
  unknown: { label: '未知', color: 'warning' },
}

const SEVERITY_META: Record<string, { label: string; color: string }> = {
  high: { label: '高', color: 'error' },
  medium: { label: '中', color: 'warning' },
  low: { label: '低', color: 'processing' },
}

const CONFIDENCE_META: Record<string, { label: string; color: string }> = {
  high: { label: '高置信', color: 'success' },
  medium: { label: '中置信', color: 'warning' },
  low: { label: '低置信', color: 'default' },
}

function statusTag(status?: string | null) {
  if (!status) return <Text type="secondary">未纳入</Text>
  const meta = STATUS_META[status] || { label: status, color: 'default' }
  return <Tag color={meta.color}>{meta.label}</Tag>
}

/**
 * 特性覆盖视察：输入一个特性，由大模型从当前版本全量上游用例中挑出相关用例，
 * 再结合这些用例在 vllm-ascend 上的执行情况与关联 issue 总结问题。
 */
export default function UpstreamFeatureReview() {
  const navigate = useNavigate()
  const [feature, setFeature] = useState('')

  const hotQuery = useQuery({
    queryKey: ['upstream-test', 'hot-features'],
    queryFn: getHotFeatures,
    staleTime: 5 * 60 * 1000,
  })

  const review = useMutation({ mutationFn: reviewFeature })

  const run = (value: string) => {
    const target = value.trim()
    if (!target) return
    setFeature(target)
    review.mutate(target)
  }

  const result = review.data
  const repo = 'vllm-project/vllm'
  const commit = result?.commit_sha

  // 用例多时优先把"失败/跳过/未纳入"排在前面，方便先看问题
  const sortedCases = useMemo(() => {
    const priority = (item: FeatureReviewCase) => {
      const status = item.weekly?.status
      if (status === 'failed') return 0
      if (status === 'unknown' || status === 'skipped') return 1
      if (!status) return 2
      return 3
    }
    return [...(result?.cases ?? [])].sort(
      (left, right) => priority(left) - priority(right) || left.path.localeCompare(right.path),
    )
  }, [result])

  const caseColumns: TableColumnsType<FeatureReviewCase> = [
    {
      title: '用例路径',
      dataIndex: 'path',
      width: 360,
      render: (path: string) => (
        <Tooltip title={path}>
          <a
            href={commit ? `https://github.com/${repo}/blob/${commit}/${path}` : '#'}
            target="_blank"
            rel="noreferrer"
            style={{ fontSize: 12 }}
          >
            {path}
          </a>
        </Tooltip>
      ),
    },
    {
      title: '本周 CI',
      dataIndex: 'weekly',
      width: 90,
      render: (_value, record) => statusTag(record.weekly?.status),
    },
    {
      title: '上游测试情况',
      dataIndex: 'local',
      width: 130,
      render: (_value, record) => {
        const local = record.local
        if (!local) {
          return <Text type="secondary" style={{ fontSize: 12 }}>无记录</Text>
        }
        return (
          <Space direction="vertical" size={0}>
            {statusTag(local.status)}
            <Text type="secondary" style={{ fontSize: 11 }}>
              {local.version || '历史'}
              {local.category ? ` · ${local.category}` : ''}
            </Text>
          </Space>
        )
      },
    },
    {
      title: '原因分类',
      dataIndex: 'weekly',
      width: 130,
      render: (_value, record) =>
        record.weekly?.category ? <Tag color="warning">{record.weekly.category}</Tag> : '-',
    },
    {
      title: '涉及情况（AI）',
      dataIndex: 'involvement',
      width: 320,
      render: (value: string) => (
        <Text style={{ fontSize: 12, whiteSpace: 'normal' }}>{value || '-'}</Text>
      ),
    },
    {
      title: '分析',
      dataIndex: 'weekly',
      width: 260,
      render: (_value, record) =>
        record.weekly?.analysis ? (
          <Tooltip title={record.weekly.analysis}>
            <Text style={{ fontSize: 12 }} ellipsis>
              {record.weekly.analysis}
            </Text>
          </Tooltip>
        ) : (
          <Text type="secondary">-</Text>
        ),
    },
    {
      title: '相关 issue',
      dataIndex: 'issues',
      width: 220,
      render: (_value, record) =>
        record.issues.length ? (
          <Space direction="vertical" size={2}>
            {record.issues.map((issue) => (
              <a
                key={`${record.path}-${issue.number}`}
                href={issue.url || '#'}
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 12 }}
              >
                #{issue.number} <Tag color={issue.state === 'open' ? 'error' : 'default'}>{issue.state}</Tag>
              </a>
            ))}
          </Space>
        ) : (
          <Text type="secondary">-</Text>
        ),
    },
  ]

  return (
    <div className="up-page">
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <Card size="small">
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <div className="up-header-row">
              <div className="up-header-title-line">
                <Button
                  type="text"
                  size="small"
                  icon={<ArrowLeftOutlined />}
                  onClick={() => navigate('/upstream-test/landscape')}
                >
                  返回全景
                </Button>
                <Title level={5} style={{ margin: 0 }}>
                  <ExperimentOutlined className="up-header-icon" /> 特性覆盖视察
                </Title>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  由大模型从当前版本全量上游用例中挑选相关用例，并结合 vllm-ascend 执行情况与 issue 总结问题
                </Text>
              </div>
            </div>
            <div className="up-toolbar">
              <div className="up-toolbar-filters">
                <Input.Search
                  allowClear
                  placeholder="请输入特性，例如 v1/messages"
                  className="up-review-search"
                  enterButton="确认"
                  value={feature}
                  onChange={(event) => setFeature(event.target.value)}
                  onSearch={run}
                  loading={review.isPending}
                />
                <Space size={8} wrap>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    <ThunderboltOutlined /> 热门特性：
                  </Text>
                  {(hotQuery.data?.features || []).map((item) => (
                    <Button key={item} size="small" onClick={() => run(item)} disabled={review.isPending}>
                      {item}
                    </Button>
                  ))}
                </Space>
              </div>
            </div>
          </Space>
        </Card>

        {review.isPending && (
          <Card>
            <div className="up-center-state">
              <Spin size="large" />
              <Text type="secondary">
                大模型正在挑选用例并生成报告（先全量挑选，再结合执行情况分析），通常需要 30–60 秒…
              </Text>
            </div>
          </Card>
        )}

        {review.isError && (
          <Alert
            type="error"
            showIcon
            message="特性视察失败"
            description={review.error instanceof Error ? review.error.message : '请查看后端日志'}
          />
        )}

        {result && !result.available && (
          <Alert type="warning" showIcon message="暂时无法完成特性视察" description={result.reason} />
        )}

        {result?.available && (
          <>
            <Card size="small">
              <Space direction="vertical" size={8} style={{ width: '100%' }}>
                <Space wrap>
                  <Tag color="processing">{result.feature}</Tag>
                  {result.version && <Tag>{result.version}</Tag>}
                  {result.commit_sha && (
                    <Tooltip title={`统计 commit：${result.commit_sha}`}>
                      <Tag>{result.commit_sha.slice(0, 8)}</Tag>
                    </Tooltip>
                  )}
                  {result.confidence && (
                    <Tag color={CONFIDENCE_META[result.confidence]?.color || 'default'}>
                      {CONFIDENCE_META[result.confidence]?.label || result.confidence}
                    </Tag>
                  )}
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {result.model} · {result.matched_total ?? 0} 条相关用例
                    {result.truncated && result.reported_total
                      ? `（模型共识别 ${result.reported_total} 条，展示前 ${result.matched_total} 条）`
                      : ''}{' '}
                    · {result.generated_at ? dayjs(result.generated_at).format('YYYY-MM-DD HH:mm') : '-'}
                  </Text>
                </Space>
                {result.truncated && (
                  <Alert
                    type="warning"
                    showIcon
                    message={`相关用例较多：模型共识别 ${result.reported_total ?? 0} 条，本次只分析了前 ${
                      result.matched_total ?? 0
                    } 条`}
                    description="按相关度保留前 N 条（上限 200）。如需完整清单，可以换更精确的特性名再视察一次。"
                  />
                )}
                {result.interpretation && (
                  <Text style={{ fontSize: 13 }}>特性理解：{result.interpretation}</Text>
                )}
                {result.summary && <Paragraph style={{ marginBottom: 0 }}>{result.summary}</Paragraph>}
                {result.conclusion && (
                  <Text strong style={{ fontSize: 13 }}>
                    结论：{result.conclusion}
                  </Text>
                )}
                {result.local_summary && (
                  <div className="up-caption-strip">
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      上游测试情况：{result.local_summary.recorded} 条有历史执行记录（通过{' '}
                      {result.local_summary.passed} / 失败 {result.local_summary.failed} / 跳过{' '}
                      {result.local_summary.skipped} / 未知 {result.local_summary.unknown}），
                      {result.local_summary.missing} 条无记录。
                    </Text>
                  </div>
                )}
              </Space>
            </Card>

            {result.report_error && (
              <Alert type="warning" showIcon message={result.report_error} />
            )}

            <Row gutter={[16, 16]} className="up-equal-cards">
              <Col xs={24} lg={12}>
                <Card title={`问题（${result.problems?.length ?? 0}）`} size="small">
                  {result.problems?.length ? (
                    <Space direction="vertical" size={10} style={{ width: '100%' }}>
                      {result.problems.map((problem) => (
                        <div key={problem.title} className="up-review-item">
                          <Space direction="vertical" size={4} style={{ width: '100%' }}>
                            <Space size={8} wrap>
                              <Tag color={SEVERITY_META[problem.severity]?.color || 'default'}>
                                {SEVERITY_META[problem.severity]?.label || problem.severity}
                              </Tag>
                              <Text strong style={{ fontSize: 13 }}>
                                {problem.title}
                              </Text>
                            </Space>
                            {problem.detail && (
                              <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'normal' }}>
                                {problem.detail}
                              </Text>
                            )}
                          </Space>
                        </div>
                      ))}
                    </Space>
                  ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未发现问题" className="up-empty-compact" />
                  )}
                </Card>
              </Col>
              <Col xs={24} lg={12}>
                <Card title={`覆盖缺口（${result.gaps?.length ?? 0}）`} size="small">
                  {result.gaps?.length ? (
                    <Space direction="vertical" size={8} style={{ width: '100%' }}>
                      {result.gaps.map((gap) => (
                        <div key={gap} className="up-review-item">
                          <Text style={{ fontSize: 12, whiteSpace: 'normal' }}>
                            · {gap}
                          </Text>
                        </div>
                      ))}
                    </Space>
                  ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未发现明显缺口" className="up-empty-compact" />
                  )}
                </Card>
              </Col>
            </Row>

            <Card title={`相关用例（${result.cases?.length ?? 0}）`} size="small">
              {result.cases?.length ? (
                <Table
                  size="small"
                  rowKey="path"
                  dataSource={sortedCases}
                  columns={caseColumns}
                  pagination={{
                    defaultPageSize: 20,
                    pageSizeOptions: [20, 50, 100],
                    showSizeChanger: true,
                    showTotal: (total) => `共 ${total} 条`,
                  }}
                  scroll={{ x: 1530 }}
                />
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="大模型没有找到与该特性相关的用例"
                  className="up-empty-compact"
                />
              )}
            </Card>
          </>
        )}
      </Space>
    </div>
  )
}
