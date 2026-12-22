import { useMemo } from 'react'
import dayjs from 'dayjs'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Row,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd'
import { ArrowLeftOutlined, ExperimentOutlined, ReloadOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts'

import {
  getUpstreamLandscape,
  type LocalCaseAreaRow,
  type LocalCaseFileRow,
  type LocalCaseSummary,
  type UpstreamLandscapeArea,
  type UpstreamSubArea,
} from '../../services/upstreamTest'

const { Text, Title } = Typography

const AREA_COLORS = [
  '#2563eb',
  '#16a34a',
  '#f59e0b',
  '#dc2626',
  '#7c3aed',
  '#0891b2',
  '#db2777',
  '#65a30d',
  '#64748b',
]

function formatBytes(bytes?: number | null): string {
  if (bytes == null) return '-'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * 重点目录（v1 / models）的二级子目录拆解：图表 + 明细。
 *
 * 只统计「这个目录里的用例构成」，不涉及执行情况。
 */
function SubAreaPanel({ rows }: { rows: UpstreamSubArea[] }) {
  const chartData = useMemo(
    () => rows.slice(0, 12).map((row) => ({ name: row.name, files: row.files })),
    [rows],
  )
  const totals = useMemo(() => {
    const files = rows.reduce((sum, row) => sum + row.files, 0)
    const bytes = rows.reduce((sum, row) => sum + row.bytes, 0)
    return { files, bytes, avg: files ? Math.round(bytes / files) : 0 }
  }, [rows])

  const columns: TableColumnsType<UpstreamSubArea> = [
    {
      title: '子目录',
      dataIndex: 'name',
      width: 220,
      render: (name: string) => <Text style={{ fontSize: 12 }}>{name}</Text>,
    },
    {
      title: '用例数',
      dataIndex: 'files',
      width: 90,
      align: 'right',
      sorter: (a, b) => a.files - b.files,
    },
    {
      title: '平均体积',
      dataIndex: 'avg_bytes',
      width: 110,
      align: 'right',
      render: (value: number) => <Text style={{ fontSize: 12 }}>{formatBytes(value)}</Text>,
    },
    {
      title: '总体积',
      dataIndex: 'bytes',
      width: 110,
      align: 'right',
      sorter: (a, b) => a.bytes - b.bytes,
      render: (value: number) => <Text style={{ fontSize: 12 }}>{formatBytes(value)}</Text>,
    },
  ]

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Space size={24} wrap>
        <Text type="secondary" style={{ fontSize: 12 }}>
          用例 <Text strong>{totals.files}</Text>
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          子目录 <Text strong>{rows.length}</Text>
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          平均体积 <Text strong>{formatBytes(totals.avg)}</Text>
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          总体积 <Text strong>{formatBytes(totals.bytes)}</Text>
        </Text>
      </Space>
      {chartData.length ? (
        <ResponsiveContainer width="100%" height={Math.max(220, chartData.length * 26)}>
          <BarChart data={chartData} layout="vertical" margin={{ left: 8, right: 16 }}>
            <CartesianGrid strokeDasharray="3 3" horizontal={false} />
            <XAxis type="number" tick={{ fontSize: 12 }} allowDecimals={false} />
            <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 12 }} />
            <ChartTooltip />
            <Bar dataKey="files" name="用例数" fill="#0891b2" radius={[0, 4, 4, 0]} />
          </BarChart>
        </ResponsiveContainer>
      ) : (
        <Empty description="暂无数据" />
      )}
      <Table
        size="small"
        rowKey="name"
        dataSource={rows}
        columns={columns}
        pagination={false}
        scroll={{ x: 560 }}
      />
    </Space>
  )
}

/**
 * 上游用例测试情况：汇总 local/ 目录全部 CSV 的执行结果。
 *
 * 口径由后端给出：同一用例只出现在一个文件里；「是否已删除=是」的行
 * 已在统计与展示前排除。
 */
function LocalTestsCard({
  summary,
  issues,
}: {
  summary: LocalCaseSummary
  issues?: Record<string, number>
}) {
  const totals = summary.totals
  const notPassed = totals.failed + totals.skipped + totals.unknown
  const passRate = totals.total ? `${((totals.passed / totals.total) * 100).toFixed(1)}%` : '-'
  const reasons = summary.failure_reasons ?? []
  const issueOpen = issues?.open ?? 0
  const issueResolved = issues?.resolved ?? 0
  const issueOther = issues?.other ?? 0
  const issueTotal = issueOpen + issueResolved + issueOther

  const fileColumns: TableColumnsType<LocalCaseFileRow> = [
    {
      title: '文件 / 版本',
      dataIndex: 'version',
      width: 160,
      render: (version: string, record) => (
        <Space direction="vertical" size={0}>
          <Text strong style={{ fontSize: 12 }}>
            {version}
          </Text>
          <Text type="secondary" style={{ fontSize: 11 }}>
            local/{record.file}
          </Text>
        </Space>
      ),
    },
    { title: '用例数', dataIndex: 'total', width: 80, align: 'right' },
    {
      title: '通过',
      dataIndex: 'passed',
      width: 70,
      align: 'right',
      render: (value: number) => <Text style={{ fontSize: 12, color: '#16a34a' }}>{value}</Text>,
    },
    { title: '失败', dataIndex: 'failed', width: 70, align: 'right' },
    { title: '跳过', dataIndex: 'skipped', width: 70, align: 'right' },
    { title: '未知', dataIndex: 'unknown', width: 70, align: 'right' },
    {
      title: '已删除（排除）',
      dataIndex: 'removed_excluded',
      width: 110,
      align: 'right',
      render: (value: number) => <Text type="secondary" style={{ fontSize: 12 }}>{value}</Text>,
    },
  ]

  const areaColumns: TableColumnsType<LocalCaseAreaRow> = [
    {
      title: '目录',
      dataIndex: 'area',
      width: 200,
      render: (area: string) => <Text style={{ fontSize: 12 }}>tests/{area}</Text>,
    },
    { title: '用例数', dataIndex: 'total', width: 80, align: 'right', sorter: (a, b) => a.total - b.total },
    {
      title: '通过',
      dataIndex: 'passed',
      width: 70,
      align: 'right',
      render: (value: number) => <Text style={{ fontSize: 12, color: '#16a34a' }}>{value}</Text>,
    },
    { title: '失败', dataIndex: 'failed', width: 70, align: 'right' },
    { title: '跳过', dataIndex: 'skipped', width: 70, align: 'right' },
    { title: '未知', dataIndex: 'unknown', width: 70, align: 'right' },
  ]

  return (
    <Card title="上游用例测试情况（local 全部 CSV）" size="small">
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Row gutter={16}>
          <Col xs={12} md={6}>
            <Statistic title="执行用例总数" value={totals.total} />
          </Col>
          <Col xs={12} md={6}>
            <Statistic title="通过" value={totals.passed} valueStyle={{ color: '#16a34a' }} />
          </Col>
          <Col xs={12} md={6}>
            <Statistic title="未通过（失败/跳过/未知）" value={notPassed} valueStyle={{ color: '#cf1322' }} />
          </Col>
          <Col xs={12} md={6}>
            <Statistic title="通过率" value={passRate} />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col xs={24} lg={12}>
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              <Text strong style={{ fontSize: 13 }}>
                未通过原因分类
              </Text>
              {reasons.length ? (
                <ResponsiveContainer width="100%" height={260}>
                  <PieChart>
                    <Pie
                      data={reasons}
                      dataKey="count"
                      nameKey="reason"
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={90}
                      paddingAngle={1}
                    >
                      {reasons.map((entry, index) => (
                        <Cell key={entry.reason} fill={AREA_COLORS[index % AREA_COLORS.length]} />
                      ))}
                    </Pie>
                    <Legend />
                    <ChartTooltip formatter={(value: number) => [`${value} 条`, '用例']} />
                  </PieChart>
                </ResponsiveContainer>
              ) : (
                <Empty description="暂无未通过用例" />
              )}
            </Space>
          </Col>
          <Col xs={24} lg={12}>
            <Space direction="vertical" size={10} style={{ width: '100%' }}>
              <Text strong style={{ fontSize: 13 }}>
                相关 issue
              </Text>
              <Row gutter={16}>
                <Col span={6}>
                  <Statistic title="未关闭" value={issueOpen} valueStyle={{ color: '#cf1322' }} />
                </Col>
                <Col span={6}>
                  <Statistic title="已修复" value={issueResolved} valueStyle={{ color: '#16a34a' }} />
                </Col>
                <Col span={6}>
                  <Statistic title="其他" value={issueOther} />
                </Col>
                <Col span={6}>
                  <Statistic title="合计" value={issueTotal} />
                </Col>
              </Row>
              <Text type="secondary" style={{ fontSize: 12 }}>
                汇总 local/ 目录下全部 CSV；「是否已删除=是」的 {summary.removed_excluded} 条已排除，不纳入统计与展示。
              </Text>
            </Space>
          </Col>
        </Row>
        <Tabs
          size="small"
          items={[
            {
              key: 'files',
              label: '按版本',
              children: (
                <Table
                  size="small"
                  rowKey="file"
                  dataSource={summary.files}
                  columns={fileColumns}
                  pagination={false}
                  scroll={{ x: 720 }}
                />
              ),
            },
            {
              key: 'areas',
              label: `按目录（${summary.areas.length}）`,
              children: (
                <Table
                  size="small"
                  rowKey="area"
                  dataSource={summary.areas}
                  columns={areaColumns}
                  pagination={{ defaultPageSize: 10, pageSizeOptions: [10, 20, 50], showSizeChanger: true, showTotal: (total) => `共 ${total} 个目录` }}
                  scroll={{ x: 620 }}
                />
              ),
            },
          ]}
        />
      </Space>
    </Card>
  )
}

/**
 * 上游用例全景：把当前分析版本 tag 下的全部 test_*.py 按目录聚合成
 * 目录分布与体积画像。
 *
 * 只呈现版本内静态结构（用例数、目录、体积），不放「本周已执行」这类
 * 每天变化的数据——那些在首页总览和「本周 CI 执行情况」里。
 * 数据按版本缓存：版本切换后计算一次，之后同步/刷新都复用同一份结果。
 */
export default function UpstreamLandscape() {
  const navigate = useNavigate()

  const landscapeQuery = useQuery({
    queryKey: ['upstream-test', 'landscape'],
    queryFn: getUpstreamLandscape,
  })

  const landscape = landscapeQuery.data
  const areas = useMemo(() => landscape?.areas ?? [], [landscape])
  const totals = landscape?.totals

  // 目录分布饼图：只画前 8 个，其余合并成「其他」，避免标签糊成一团
  const pieData = useMemo(() => {
    const top = areas.slice(0, 8).map((item) => ({ name: item.label, value: item.files }))
    const rest = areas.slice(8).reduce((sum, item) => sum + item.files, 0)
    return rest > 0 ? [...top, { name: '其他', value: rest }] : top
  }, [areas])

  // 各目录用例数：前 12 个目录的横向条形
  const areaBarData = useMemo(
    () => areas.slice(0, 12).map((item) => ({ name: item.label, files: item.files })),
    [areas],
  )

  // 重点目录拆解：v1 / models 各自按二级子目录展开
  const subAreaTabs = useMemo(() => {
    const subAreas = landscape?.sub_areas ?? {}
    return [
      ['v1', 'V1 架构'],
      ['models', '模型'],
    ]
      .filter(([key]) => (subAreas[key]?.length ?? 0) > 0)
      .map(([key, label]) => {
        const rows = subAreas[key] ?? []
        const files = rows.reduce((sum, row) => sum + row.files, 0)
        return {
          key,
          label: `${label}（${files} 用例）`,
          children: <SubAreaPanel rows={rows} />,
        }
      })
  }, [landscape])

  const columns: TableColumnsType<UpstreamLandscapeArea> = [
    {
      title: '目录',
      dataIndex: 'label',
      width: 200,
      render: (label: string, record) => (
        <Space direction="vertical" size={0}>
          <Text strong style={{ fontSize: 13 }}>
            {label}
          </Text>
          <Text type="secondary" style={{ fontSize: 11 }}>
            tests/{record.area}
          </Text>
        </Space>
      ),
    },
    {
      title: '用例数',
      dataIndex: 'files',
      width: 90,
      align: 'right',
      sorter: (a, b) => a.files - b.files,
    },
    {
      title: '平均体积',
      dataIndex: 'avg_bytes',
      width: 100,
      align: 'right',
      render: (value: number) => <Text style={{ fontSize: 12 }}>{formatBytes(value)}</Text>,
    },
    {
      title: '总体积',
      dataIndex: 'bytes',
      width: 100,
      align: 'right',
      sorter: (a, b) => a.bytes - b.bytes,
      render: (value: number) => <Text style={{ fontSize: 12 }}>{formatBytes(value)}</Text>,
    },
  ]

  if (landscapeQuery.isLoading) {
    return <Card loading />
  }

  if (!landscape?.available) {
    const failureText = landscapeQuery.isError
      ? `接口请求失败：${
          landscapeQuery.error instanceof Error ? landscapeQuery.error.message : '请查看后端日志'
        }`
      : '暂时无法生成上游用例全景'
    return (
      <Card>
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate('/upstream-test')}>
            返回
          </Button>
          <Empty description={landscape?.reason || landscape?.message || failureText} />
          <Button
            icon={<ReloadOutlined />}
            loading={landscapeQuery.isFetching}
            onClick={() => landscapeQuery.refetch()}
          >
            重试
          </Button>
        </Space>
      </Card>
    )
  }

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Card size="small">
        <Space direction="vertical" size={10} style={{ width: '100%' }}>
          <Space wrap>
            <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={() => navigate('/upstream-test')}>
              返回
            </Button>
            <Title level={5} style={{ margin: 0 }}>
              上游用例全景
            </Title>
            {landscape.version && <Tag color="blue">{landscape.version}</Tag>}
            {landscape.commit_sha && (
              <Tooltip title={`统计 commit：${landscape.commit_sha}`}>
                <Tag>{landscape.commit_sha.slice(0, 8)}</Tag>
              </Tooltip>
            )}
            {landscape.generated_at && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                生成于 {dayjs(landscape.generated_at).format('YYYY-MM-DD HH:mm')}
                {landscape.cached ? '（缓存）' : '（刚更新）'}
              </Text>
            )}
            <Space size={8}>
              <Button icon={<ReloadOutlined />} size="small" onClick={() => landscapeQuery.refetch()}>
                刷新
              </Button>
              <Button
                type="primary"
                size="small"
                icon={<ExperimentOutlined />}
                onClick={() => navigate('/upstream-test/feature-review')}
              >
                特性覆盖视察
              </Button>
            </Space>
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>
            统计口径：{landscape.source_repo}@{landscape.version} 的 tests 目录下全部 test_*.py（{totals?.files ?? 0} 个），
            按用例所在二级目录聚合；只描述该版本的静态结构，执行情况请见首页与「本周 CI」板块。
          </Text>
          {landscape.truncated && (
            <Alert
              type="warning"
              showIcon
              message="仓库文件树被 API 截断，全景数据不完整"
              description="文件数超过 GitHub 单次返回上限，目录分布与体积统计会偏小。"
            />
          )}
        </Space>
      </Card>

      <Row gutter={16}>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="全量用例" value={totals?.files ?? 0} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="涉及目录" value={totals?.areas ?? 0} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="平均用例体积" value={formatBytes(totals?.avg_bytes)} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="用例总体积" value={formatBytes(totals?.bytes)} />
          </Card>
        </Col>
      </Row>

      <Row gutter={16}>
        <Col xs={24} lg={10}>
          <Card title="目录分布" size="small">
            {pieData.length ? (
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={95}
                    paddingAngle={1}
                  >
                    {pieData.map((entry, index) => (
                      <Cell key={entry.name} fill={AREA_COLORS[index % AREA_COLORS.length]} />
                    ))}
                  </Pie>
                  <Legend />
                  <ChartTooltip formatter={(value: number) => [`${value} 个`, '用例']} />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <Empty description="暂无数据" />
            )}
          </Card>
        </Col>
        <Col xs={24} lg={14}>
          <Card title="各目录用例数（前 12）" size="small">
            {areaBarData.length ? (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={areaBarData} layout="vertical" margin={{ left: 8, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 12 }} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 12 }} />
                  <ChartTooltip />
                  <Bar dataKey="files" name="用例数" fill="#2563eb" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <Empty description="暂无数据" />
            )}
          </Card>
        </Col>
      </Row>

      {subAreaTabs.length > 0 && (
        <Card title="重点目录拆解（V1 架构 / 模型）" size="small">
          <Tabs items={subAreaTabs} />
        </Card>
      )}

      {landscape.local_tests && landscape.local_tests.totals?.total > 0 && (
        <LocalTestsCard summary={landscape.local_tests} issues={landscape.issues_summary} />
      )}

      <Card title="各目录明细" size="small">
        <Table
          size="small"
          rowKey="area"
          dataSource={areas}
          columns={columns}
          pagination={false}
          scroll={{ x: 800 }}
        />
      </Card>

      <Text type="secondary" style={{ fontSize: 11 }}>
        注：全景只在分析版本切换后计算一次；同一版本（如 v0.34.0）无论每天同步、手动同步还是刷新页面，
        都复用同一份结果。切换到新版本后会自动重新计算。
      </Text>
    </Space>
  )
}
