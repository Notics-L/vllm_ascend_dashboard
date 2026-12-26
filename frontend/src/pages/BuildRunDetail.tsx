import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import {
  Button,
  Card,
  Col,
  Collapse,
  Descriptions,
  Empty,
  Row,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from 'antd'
import { ArrowLeftOutlined } from '@ant-design/icons'
import { useEffect, useState } from 'react'
import {
  type StepData,
  BuildGroup,
  BuildRun,
  fmtDuration,
  getRunDetail,
} from '../services/releaseManagement'

const { Title, Text } = Typography

function statusTagColor(status: string): string {
  const s = status.toLowerCase()
  if (s === 'success' || s === 'completed') return 'success'
  if (s === 'failure') return 'error'
  if (s === 'cancelled') return 'warning'
  if (s === 'skipped') return 'default'
  return 'processing'
}

function StatusTag({ status }: { status: string }) {
  const labelMap: Record<string, string> = {
    success: '成功',
    failure: '失败',
    cancelled: '已取消',
    skipped: '已跳过',
    completed: '已完成',
    in_progress: '进行中',
    running: '运行中',
  }
  return (
    <Tag color={statusTagColor(status)}>
      {labelMap[status.toLowerCase()] || status}
    </Tag>
  )
}

/* ------------------------------------------------------------------ */
/*  Run header – compact timing cards                                */
/* ------------------------------------------------------------------ */

function RunHeader({ run }: { run: BuildRun }) {
  const cards = [
    { label: '排队时间', value: fmtDuration(run.wait_duration) },
    { label: '执行时间', value: fmtDuration(run.exec_duration) },
    { label: '总耗时', value: fmtDuration(run.wall_duration) },
    { label: 'Job 数', value: run.num_jobs },
  ]

  return (
    <Card bordered={false} style={{ marginBottom: 24 }}>
      <Descriptions
        column={{ xs: 1, sm: 2, md: 4, lg: 4 }}
        bordered
        size="small"
        style={{ marginBottom: 16 }}
        contentStyle={{ fontVariantNumeric: 'tabular-nums' }}
      >
        <Descriptions.Item label="状态">
          <StatusTag status={run.status} />
        </Descriptions.Item>
        <Descriptions.Item label="分支">{run.branch}</Descriptions.Item>
        <Descriptions.Item label="事件">{run.event}</Descriptions.Item>
        <Descriptions.Item label="Commit">{run.commit_sha?.slice(0, 8)}</Descriptions.Item>
        <Descriptions.Item label="创建时间">
          {run.created_at ? new Date(run.created_at).toLocaleString('zh-CN') : '-'}
        </Descriptions.Item>
        <Descriptions.Item label="开始时间">
          {run.started_at ? new Date(run.started_at).toLocaleString('zh-CN') : '-'}
        </Descriptions.Item>
        <Descriptions.Item label="结束时间">
          {run.completed_at ? new Date(run.completed_at).toLocaleString('zh-CN') : '-'}
        </Descriptions.Item>
      </Descriptions>

      {/* Timing cards */}
      <Row gutter={[16, 16]}>
        {cards.map((c) => (
          <Col key={c.label} xs={12} sm={6}>
            <Card
              bordered={false}
              style={{
                height: '100%',
                textAlign: 'center',
                borderRadius: 8,
                backgroundColor: 'var(--surface-subtle)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }}>
                {c.value}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 4 }}>
                {c.label}
              </div>
            </Card>
          </Col>
        ))}
      </Row>
    </Card>
  )
}

/* ------------------------------------------------------------------ */
/*  Step table inside each expanded Job panel                        */
/* ------------------------------------------------------------------ */

const stepColumns: import('antd').TableColumnsType<StepData> = [
  {
    title: '步骤名称',
    dataIndex: 'name',
    key: 'name',
    ellipsis: true,
  },
  {
    title: '编号',
    dataIndex: 'number',
    key: 'number',
    width: 80,
    align: 'center',
  },
  {
    title: '状态',
    dataIndex: 'status',
    key: 'status',
    width: 100,
    render: (s: string) => <StatusTag status={s} />,
  },
  {
    title: '耗时',
    dataIndex: 'duration',
    key: 'duration',
    width: 100,
    render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span>,
  },
]

/* ------------------------------------------------------------------ */
/*  Main page component                                              */
/* ------------------------------------------------------------------ */

export default function BuildRunDetail() {
  const { runId: runIdParam } = useParams<{ runId: string }>()

  /* Support both URL param and query string */
  const [searchParams] = useSearchParams()
  const runIdQuery = searchParams.get('runId')
  const runId = runIdParam
    ? parseInt(runIdParam, 10)
    : runIdQuery
      ? parseInt(runIdQuery, 10)
      : null

  const navigate = useNavigate()

  const [loading, setLoading] = useState(false)
  const [run, setRun] = useState<BuildRun | null>(null)
  const [groups, setGroups] = useState<BuildGroup[]>([])

  useEffect(() => {
    if (!runId) return
    setLoading(true)
    getRunDetail(runId)
      .then((data) => {
        setRun(data.run)
        setGroups(data.groups)
      })
      .catch(() => {
        // Handled by antd message inside api layer
      })
      .finally(() => setLoading(false))
  }, [runId])

  /* Invalid ID guard */
  if (!runId) {
    return (
      <div className="stripe-page-container">
        <Card bordered={false}>
          <div style={{ padding: '48px 0', textAlign: 'center' }}>
            <Empty description="无效的 Run ID">
              <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(-1)}>
                返回
              </Button>
            </Empty>
          </div>
        </Card>
      </div>
    )
  }

  /* Collapse items – one per BuildGroup */
  const collapseItems = groups.map((g) => ({
    key: `${g.id}`,
    label: (
      <Space>
        <Text strong>{g.group_name}</Text>
        {g.sub_job_name && <Text type="secondary">·</Text>}
        {g.sub_job_name && <Text>{g.sub_job_name}</Text>}
        <Tag color="processing">{g.phase}</Tag>
        <StatusTag status={g.status} />
        <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(g.total_duration)}</Text>
        {g.architecture && (
          <Tag>{g.architecture}</Tag>
        )}
        {g.target && <Text type="secondary">{g.target}</Text>}
      </Space>
    ),
    children: (
      <Table
        rowKey="number"
        size="small"
        dataSource={g.steps}
        columns={stepColumns}
        pagination={false}
        scroll={{ y: 320 }}
      />
    ),
  }))

  return (
    <div className="stripe-page-container">
      {/* Back + Title */}
      <div style={{ marginBottom: 24 }}>
        <Button
          type="text"
          icon={<ArrowLeftOutlined />}
          onClick={() => navigate(-1)}
        >
          返回
        </Button>
        <Title level={4} style={{ marginTop: 8 }}>
          构建运行详情 #{runId}
        </Title>
      </div>

      <Spin spinning={loading}>
        {run && <RunHeader run={run} />}

        {/* Conclusion summary */}
        {run?.conclusion_summary && Object.keys(run.conclusion_summary).length > 0 && (
          <Card bordered={false} title="结果汇总" style={{ marginBottom: 24 }}>
            <Space wrap>
              {Object.entries(run.conclusion_summary).map(([key, val]) => (
                <Tag key={key} color={statusTagColor(key)} style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {key}: {val}
                </Tag>
              ))}
            </Space>
          </Card>
        )}

        {/* Jobs Collapse */}
        {groups.length > 0 ? (
          <Card bordered={false} title={`Jobs (${groups.length})`}>
            <Collapse
              items={collapseItems}
              defaultActiveKey={[collapseItems[0]?.key]}
            />
          </Card>
        ) : (
          !loading && (
            <Card bordered={false}>
              <div style={{ padding: '48px 0', textAlign: 'center' }}>
                <Empty description="暂无 Job 数据" />
              </div>
            </Card>
          )
        )}
      </Spin>
    </div>
  )
}
