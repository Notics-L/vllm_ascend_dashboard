import { useCallback, useEffect, useState } from 'react'
import {
  Button,
  Card,
  Col,
  Empty,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
  message,
} from 'antd'
import {
  CheckCircleOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
  SafetyOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'
import {
  getThirdPartyModuleOverview,
  type ThirdPartyModuleOverview,
} from '../../services/releaseManagement'
import { formatTimezone } from '../../utils/timezone'

const { Text } = Typography

interface ModuleOverviewTabProps {
  workflowId?: number
  branch?: string
  onNavigate: (key: string) => void
  onOpenAiEvaluation?: () => void
  onOpenRun?: (runId: number) => void
}

function formatBytes(value?: number | null): string {
  if (value == null) return '—'
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

function formatSeconds(value?: number | null): string {
  if (value == null) return '—'
  if (value < 60) return `${Math.round(value)} 秒`
  const minutes = Math.floor(value / 60)
  const seconds = Math.round(value % 60)
  if (minutes < 60) return `${minutes} 分 ${seconds} 秒`
  const hours = Math.floor(minutes / 60)
  return `${hours} 小时 ${minutes % 60} 分`
}

function statusColor(status?: string | null): string {
  const value = (status || '').toLowerCase()
  if (value === 'success' || value === 'pass') return 'success'
  if (value === 'failure' || value === 'block') return 'error'
  if (value === 'warn' || value === 'running') return 'warning'
  return 'default'
}

export default function ModuleOverviewTab({
  workflowId,
  branch,
  onNavigate,
  onOpenAiEvaluation,
  onOpenRun,
}: ModuleOverviewTabProps) {
  const [loading, setLoading] = useState(false)
  const [overview, setOverview] = useState<ThirdPartyModuleOverview | null>(null)
  const [days, setDays] = useState(30)

  const load = useCallback(async () => {
    if (!workflowId) {
      setOverview(null)
      return
    }
    setLoading(true)
    try {
      setOverview(await getThirdPartyModuleOverview(workflowId, branch, days))
    } catch {
      setOverview(null)
      message.error('加载三方件治理总览失败')
    } finally {
      setLoading(false)
    }
  }, [workflowId, branch, days])

  const handleExport = () => {
    if (!overview) return
    const rows: unknown[][] = [
      ['## 治理总览'],
      ['工作流', overview.workflow_name],
      ['分支', overview.branch || '全部'],
      ['统计周期(天)', overview.days],
      ['构建成功率', overview.health.success_rate],
      ['总构建数', overview.health.total_runs],
      ['成功构建', overview.health.success_runs],
      ['失败构建', overview.health.failure_runs],
      ['平均构建时长(秒)', overview.health.avg_duration_seconds],
      ['最新镜像体积(字节)', overview.health.latest_image_size],
      ['历史耗时不一致记录', overview.health.duration_inconsistent_runs],
      ['组件矩阵数', overview.dependency.matrix_total],
      ['超出基线组件', overview.dependency.out_of_baseline],
      ['升级候选数', overview.dependency.upgrade_candidates],
      ['待审批基线', overview.dependency.pending_approvals],
      ['AI 评估评分', overview.ai_evaluation?.trust_score ?? ''],
      ['AI 评估时间', overview.ai_evaluation?.generated_at ?? ''],
      [],
      ['## 待处理事项'],
      ['类型', '级别', '标题', '说明', '目标页'],
      ...(overview.todo_items || []).map((item) => [
        item.type, item.severity, item.title, item.description || '', item.target,
      ]),
    ]
    const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`
    const csv = rows.map((row) => row.map(escape).join(',')).join('\n')
    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `third_party_overview_${branch || 'all'}_${new Date().toISOString().slice(0, 10)}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  useEffect(() => {
    void load()
  }, [load])

  if (!workflowId) {
    return (
      <Card bordered={false}>
        <Empty description="请先在顶部选择工作流" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      </Card>
    )
  }

  const health = overview?.health
  const dependency = overview?.dependency
  const preflight = overview?.latest_preflight
  const ai = overview?.ai_evaluation
  const handleTodoAction = (item: NonNullable<ThirdPartyModuleOverview['todo_items']>[number]) => {
    if (item.type === 'ai_evaluation' || item.target === 'ai-evaluation') {
      onOpenAiEvaluation?.()
      return
    }
    if (item.run_id && onOpenRun) {
      onOpenRun(item.run_id)
      return
    }
    onNavigate(item.target)
  }

  return (
    <div className="ws-stack">
      <Card
        bordered={false}
        size="small"
        loading={loading}
        title={
          <Space>
            <SafetyOutlined />
            <span>{overview?.workflow_name || '三方件治理总览'}</span>
            {branch && <Tag color="blue">{branch}</Tag>}
          </Space>
        }
        extra={
          <Space>
            <Select
              size="small"
              value={days}
              onChange={setDays}
              style={{ width: 100 }}
              options={[
                { value: 7, label: '近 7 天' },
                { value: 30, label: '近 30 天' },
                { value: 90, label: '近 90 天' },
              ]}
            />
            <Button size="small" icon={<DownloadOutlined />} onClick={handleExport}>
              导出总览 CSV
            </Button>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void load()}>
              刷新
            </Button>
          </Space>
        }
      >
        <Row gutter={16}>
          <Col xs={12} md={6}>
            <Statistic
              title="构建成功率"
              value={
                health?.success_rate == null
                  ? '—'
                  : Number((health.success_rate * 100).toFixed(1))
              }
              suffix={health?.success_rate == null ? undefined : '%'}
              valueStyle={{ color: '#389e0d' }}
            />
          </Col>
          <Col xs={12} md={6}>
            <Statistic
              title="平均构建时长"
              value={formatSeconds(health?.avg_duration_seconds)}
            />
          </Col>
          <Col xs={12} md={6}>
            <Statistic
              title="最新镜像体积"
              value={formatBytes(health?.latest_image_size)}
            />
          </Col>
          <Col xs={12} md={6}>
            <Statistic
              title="历史耗时不一致"
              value={health?.duration_inconsistent_runs ?? 0}
              valueStyle={{
                color: (health?.duration_inconsistent_runs ?? 0) > 0 ? '#d46b08' : '#389e0d',
              }}
            />
          </Col>
        </Row>
      </Card>

      <Row gutter={16}>
        <Col xs={24} md={12}>
          <Card
            bordered={false}
            size="small"
            title={<span><ExclamationCircleOutlined /> 分支预检状态</span>}
            extra={
              <Button size="small" type="link" onClick={() => onNavigate('branch')}>
                查看分支预检
              </Button>
            }
          >
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <Space wrap>
                <Text type="secondary">最新预检</Text>
                {preflight ? (
                  <Tag color={statusColor(preflight.status)}>{preflight.status}</Tag>
                ) : (
                  <Tag>暂无</Tag>
                )}
                {preflight?.commit_sha && <Text code>{preflight.commit_sha.slice(0, 8)}</Text>}
              </Space>
              <Space wrap>
                {health && (
                  <>
                    <Tag color="green">通过 {health.preflight_pass}</Tag>
                    <Tag color="orange">告警 {health.preflight_warn}</Tag>
                    <Tag color="red">阻断 {health.preflight_block}</Tag>
                  </>
                )}
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>
                最近预检时间：{formatTimezone(preflight?.created_at)}
                {preflight ? ` · finding ${preflight.findings_count} 项` : ''}
              </Text>
            </Space>
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card
            bordered={false}
            size="small"
            title={<span><ThunderboltOutlined /> 依赖治理</span>}
            extra={
              <Space>
                <Button size="small" type="link" onClick={() => onNavigate('dependency-governance')}>
                  查看依赖治理
                </Button>
                <Button size="small" type="link" onClick={() => onNavigate('governance')}>
                  基线治理
                </Button>
              </Space>
            }
          >
            <Row gutter={12}>
              <Col span={6}><Statistic title="矩阵组件" value={dependency?.matrix_total ?? 0} /></Col>
              <Col span={6}>
                <Statistic
                  title="超出基线"
                  value={dependency?.out_of_baseline ?? 0}
                  valueStyle={{
                    color: (dependency?.out_of_baseline ?? 0) > 0 ? '#cf1322' : '#389e0d',
                  }}
                />
              </Col>
              <Col span={6}><Statistic title="待审批" value={dependency?.pending_approvals ?? 0} /></Col>
              <Col span={6}><Statistic title="启用基线" value={dependency?.baseline_active ?? 0} /></Col>
            </Row>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
              升级候选 {dependency?.upgrade_candidates ?? 0} 个 · 生效豁免{' '}
              {dependency?.exemption_active ?? 0} 条
            </Text>
          </Card>
        </Col>
      </Row>

      <Row gutter={16}>
        <Col xs={24} md={12}>
          <Card
            bordered={false}
            size="small"
            title={<span><ThunderboltOutlined /> 健康趋势</span>}
            extra={
              <Button size="small" type="link" onClick={() => onNavigate('trend')}>
                查看健康趋势
              </Button>
            }
          >
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <Space wrap>
                <Text type="secondary">30 天构建</Text>
                <Tag>总计 {health?.total_runs ?? 0}</Tag>
                <Tag color="green">成功 {health?.success_runs ?? 0}</Tag>
                <Tag color="red">失败 {health?.failure_runs ?? 0}</Tag>
              </Space>
              <Space wrap>
                <Text type="secondary">最新构建</Text>
                {overview?.latest_run ? (
                  <Tag color={statusColor(overview.latest_run.status)}>
                    {overview.latest_run.status}
                  </Tag>
                ) : (
                  <Tag>暂无</Tag>
                )}
                <Text style={{ fontSize: 12 }}>
                  {formatTimezone(overview?.latest_run?.created_at)}
                </Text>
              </Space>
            </Space>
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card
            bordered={false}
            size="small"
            title={<span><CheckCircleOutlined /> AI 评估</span>}
            extra={
              onOpenAiEvaluation ? (
                <Button size="small" type="link" onClick={onOpenAiEvaluation}>
                  打开 AI 评估
                </Button>
              ) : null
            }
          >
            {ai ? (
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                <Space wrap>
                  <Statistic
                    title="可信度评分"
                    value={ai.trust_score ?? '—'}
                    valueStyle={{
                      color: (ai.trust_score ?? 0) >= 80
                        ? '#389e0d'
                        : (ai.trust_score ?? 0) >= 60
                          ? '#d46b08'
                          : '#cf1322',
                    }}
                  />
                  <Tag color={ai.trust_level === 'high' ? 'success' : ai.trust_level === 'medium' ? 'warning' : 'error'}>
                    {ai.trust_level || 'unknown'}
                  </Tag>
                  <Tag color={ai.production_ready ? 'success' : 'error'}>
                    {ai.production_ready ? '可上线' : '不建议上线'}
                  </Tag>
                  {ai.llm_model === 'algorithm_only' && <Tag>仅算法评分</Tag>}
                </Space>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  评估时间：{formatTimezone(ai.generated_at)} · 覆盖 {ai.run_count} 次构建
                </Text>
              </Space>
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 AI 评估" />
            )}
          </Card>
        </Col>
      </Row>

      <Card
        bordered={false}
        size="small"
        title={
          <Space>
            <ExclamationCircleOutlined />
            <span>待处理事项（{overview?.todo_items?.length || 0}）</span>
          </Space>
        }
      >
        {(overview?.todo_items || []).length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前没有待处理事项" />
        ) : (
          <Table
            size="small"
            rowKey={(record, index) => `${record.type}-${record.title}-${index}`}
            dataSource={overview?.todo_items || []}
            pagination={{
              pageSize: 10,
              showSizeChanger: true,
              showTotal: (total) => `共 ${total} 条`,
            }}
            scroll={{ x: 900 }}
            columns={[
              {
                title: '级别',
                dataIndex: 'severity',
                width: 80,
                render: (severity: string) => (
                  <Tag color={severity === 'error' ? 'error' : severity === 'warning' ? 'warning' : 'default'}>
                    {severity === 'error' ? '高' : severity === 'warning' ? '中' : '低'}
                  </Tag>
                ),
              },
              { title: '类型', dataIndex: 'type', width: 130 },
              { title: '事项', dataIndex: 'title', width: 240, ellipsis: true },
              {
                title: '说明',
                dataIndex: 'description',
                ellipsis: true,
                render: (value: string) => value || '—',
              },
              {
                title: '操作',
                width: 110,
                render: (_, record) => (
                  <Button size="small" type="link" onClick={() => handleTodoAction(record)}>
                    去处理
                  </Button>
                ),
              },
            ]}
          />
        )}
      </Card>

      <Card bordered={false} size="small">
        <Space wrap size={24}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            最新构建：{formatTimezone(overview?.latest_run?.created_at)}
          </Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            最新快照：{formatTimezone(overview?.latest_snapshot?.generated_at)}
          </Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            最近预检：{formatTimezone(preflight?.created_at)}
          </Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            总览生成：{formatTimezone(overview?.generated_at)}
          </Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            最近同步：{overview?.latest_sync
              ? `${overview.latest_sync.task_type || '同步'} ${overview.latest_sync.status || '-'} · ${formatTimezone(overview.latest_sync.completed_at || overview.latest_sync.started_at)} · 采集 ${overview.latest_sync.collected_items ?? 0} 条`
              : '暂无同步记录'}
          </Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            快照完整度：{overview?.latest_snapshot?.completeness != null
              ? `${Math.round(overview.latest_snapshot.completeness * 100)}%`
              : '—'}
          </Text>
        </Space>
      </Card>
    </div>
  )
}
