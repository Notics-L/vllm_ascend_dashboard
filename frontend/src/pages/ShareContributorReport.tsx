import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Alert, Button, Card, Col, Descriptions, Divider, Row, Space, Table, Tag, Typography } from 'antd'
import { LoadingState } from '../components/LoadingFeedback'
import { DownloadOutlined, ShareAltOutlined } from '@ant-design/icons'
import MarkdownRenderer from '../components/MarkdownRenderer'
import { BulletTrack } from '../components/charts/primitives'

import type { AIReportDetail } from '@/services/contributorBoard'

const { Title, Text } = Typography

const DIMENSIONS = [
  { key: 'team_health', title: '团队健康度', color: 'var(--info-text, var(--status-info))' },
  { key: 'core_contributors', title: '核心贡献者', color: 'var(--status-success)' },
  { key: 'new_contributors', title: '新晋贡献者', color: 'var(--brand-text, var(--brand-700))' },
  { key: 'improvement_areas', title: '改进方向', color: 'var(--status-warning)' },
] as const

export default function ShareContributorReport() {
  const { token } = useParams<{ token: string }>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [report, setReport] = useState<AIReportDetail | null>(null)

  const load = useCallback(async () => {
    if (!token) return
    setLoading(true)
    setError('')
    setReport(null)
    try {
      const resp = await fetch(`/api/v1/contributor-board/public/contributor-reports/${token}`)
      if (!resp.ok) throw new Error('分享链接不存在或已失效')
      setReport(await resp.json())
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => { void load() }, [load])

  if (loading) return <LoadingState layout="page" label="正在加载报告…" />
  if (error) return <Alert message="无法查看报告" description={error} type="error" showIcon style={{ margin: 40 }} />
  if (!report) return null

  const recommendations = (report.recommendations || []).map((rec) => (
    typeof rec === 'string' ? rec : (rec.description || rec.title || JSON.stringify(rec))
  ))

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', padding: '40px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <Space direction="vertical" size={4}>
          <Title level={3} style={{ margin: 0 }}>{report.report_name}</Title>
          <Text type="secondary">vLLM Ascend 贡献者 AI 综合分析报告</Text>
        </Space>
        <Space>
          {report.allow_download === true && <Button icon={<DownloadOutlined />} onClick={() => { window.location.href = `/api/v1/contributor-board/public/contributor-reports/${token}/pdf` }}>
            下载 PDF
          </Button>}
          <Button icon={<ShareAltOutlined />} onClick={() => void navigator.clipboard.writeText(window.location.href)}>
            复制链接
          </Button>
        </Space>
      </div>

      <Descriptions bordered column={3} size="small" style={{ marginTop: 20 }}>
        <Descriptions.Item label="类型">{report.report_type || 'adhoc'}</Descriptions.Item>
        <Descriptions.Item label="模型">{report.llm_model || 'N/A'}</Descriptions.Item>
        <Descriptions.Item label="操作人">{report.generated_by || 'N/A'}</Descriptions.Item>
        <Descriptions.Item label="生成时间">{report.generated_at ? new Date(report.generated_at).toLocaleString() : 'N/A'}</Descriptions.Item>
        <Descriptions.Item label="置信度">
          {report.confidence_overall != null ? (() => {
            const pct = Math.max(0, Math.min(100, Math.round(report.confidence_overall * 100)))
            return (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: 136, maxWidth: '100%' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <BulletTrack
                    value={pct}
                    max={100}
                    ticks={[60, 80]}
                    tone="auto"
                    height={6}
                    ariaLabel={`报告置信度 ${pct}%`}
                  />
                </div>
                <span style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)', minWidth: 34, textAlign: 'right' }}>
                  {pct}%
                </span>
              </div>
            )
          })() : 'N/A'}
        </Descriptions.Item>
        <Descriptions.Item label="风险等级">
          <Tag color={report.risk_level === 'low' ? 'green' : report.risk_level === 'high' ? 'red' : 'orange'}>
            {report.risk_level === 'low' ? '低' : report.risk_level === 'high' ? '高' : '中'}
          </Tag>
        </Descriptions.Item>
      </Descriptions>

      {report.executive_summary && (
        <Card title="Executive Summary" size="small" style={{ marginTop: 16 }}>
          <Text style={{ lineHeight: 1.8 }}>{report.executive_summary}</Text>
        </Card>
      )}

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        {DIMENSIONS.map(({ key, title, color }) => {
          const dimension = report[key]
          if (!dimension?.content) return null
          return (
            <Col xs={24} xl={12} key={key}>
              <Card title={<span style={{ color }}>{title}</span>} size="small" style={{ height: '100%' }}>
                {dimension.metrics && Object.keys(dimension.metrics).length > 0 && (
                  <Space wrap size={[6, 6]} style={{ marginBottom: 10 }}>
                    {Object.entries(dimension.metrics).map(([metricKey, value]) => (
                      <Tag key={metricKey}>{metricKey}: {String(value)}</Tag>
                    ))}
                  </Space>
                )}
                <div style={{ lineHeight: 1.8, color: 'var(--text-primary)' }}>{dimension.content}</div>
              </Card>
            </Col>
          )
        })}
      </Row>

      {report.top_contributors && report.top_contributors.length > 0 && (
        <Card title={`Top ${report.top_contributors.length} 贡献者明细`} size="small" style={{ marginTop: 16 }}>
          <Table
            dataSource={report.top_contributors}
            rowKey={(r) => String(r.login)}
            size="small"
            pagination={false}
            scroll={{ x: 'max-content' }}
            columns={[
              { title: '排名', width: 60, align: 'center', render: (_v, _r, i) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>#{i + 1}</span> },
              { title: '用户', dataIndex: 'login' },
              { title: '分数', dataIndex: 'score', width: 80, align: 'right', render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{v}</span> },
              { title: '象限', dataIndex: 'quadrant', width: 100 },
              { title: '客观评价', dataIndex: 'evaluation' },
            ]}
          />
        </Card>
      )}

      {recommendations.length > 0 && (
        <Card title="决策建议" size="small" style={{ marginTop: 16 }}>
          <ol style={{ paddingLeft: 20, lineHeight: 1.9, margin: 0 }}>
            {recommendations.map((rec, index) => <li key={index}>{rec}</li>)}
          </ol>
        </Card>
      )}

      {report.report_content && (
        <Card title="完整报告正文" size="small" style={{ marginTop: 16 }}>
          <div style={{ padding: 16, background: 'var(--surface-subtle)', borderRadius: 8 }}>
            <MarkdownRenderer content={report.report_content} />
          </div>
        </Card>
      )}

      <Divider />
      <Text type="secondary" style={{ display: 'block', textAlign: 'center', fontSize: 12 }}>
        本报告由 vLLM Ascend Dashboard 自动生成
      </Text>
    </div>
  )
}
